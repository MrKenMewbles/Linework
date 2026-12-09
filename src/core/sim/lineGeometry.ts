import type { CommandResult, StopKind, TransitMode } from '../commands';
import {
  DEFAULT_FARE_CENTS,
  LINE_PALETTE,
  TRAM_TRACK_COST_PER_100M_CENTS,
  TRANSIT_MODE_LABELS,
  getDifficultyPreset,
  normalizeHexColor,
  scaleCapexCents,
  type CompanyState,
  type LineLeg,
  type LineValidationIssue,
  type StopState,
  type TransitLineState,
  type WorldState,
} from '../state';
import type { TileKey, Vec2 } from '../types/map';
import {
  findShortestRoadPath,
  findValidMidSegmentStopPoint,
  projectPointToRoadGraph,
  samplePolyline,
  splitRoadEdgeAtPoint,
  type RoadProjectionResult,
} from '../map/roadGraph';
import { createEmptyLinePerformance, type FinanceManager } from '../economy/finance';
import { assignDemandCellsToStops } from './demand';
import { STOP_MAX_QUEUE } from './passengers';
import type { TransitRouter } from './transitGraph';

export interface CommandContext {
  state: WorldState;
  finance: FinanceManager;
  router: TransitRouter;
  nextId: (prefix?: string) => string;
  pendingTileUnlocks: Map<TileKey, { companyId: string; costCents: number }>;
}

export function getPolylineEndHeading(pts: Vec2[]): number | undefined {
  if (pts.length < 2) return undefined;
  const last = pts[pts.length - 1];
  for (let i = pts.length - 2; i >= 0; i--) {
    const dx = last.x - pts[i].x;
    const dy = last.y - pts[i].y;
    if (Math.hypot(dx, dy) > 0.5) {
      return Math.atan2(dy, dx);
    }
  }
  return undefined;
}

export function findTileKeyForPoint(state: WorldState, x: number, y: number): TileKey {
  for (const tile of Object.values(state.tiles)) {
    const b = tile.boundsMeters;
    if (x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY) {
      return tile.tileKey;
    }
  }
  return Object.keys(state.tiles)[0] as TileKey;
}

export function deriveStopName(
  state: WorldState,
  roadNodeId: string,
  fallbackIdx: number
): string {
  const node = state.roadGraph.nodes[roadNodeId];
  if (!node) return `Остановка #${fallbackIdx}`;

  // 1. Prefer a named nearby POI (station/university/hospital) within 95m
  let bestPoi: { name: string; d: number } | null = null;
  for (const tile of Object.values(state.tiles)) {
    for (const poi of tile.pois) {
      if (!poi.name) continue;
      const d = Math.hypot(poi.x - node.x, poi.y - node.y);
      if (d < 95 && (!bestPoi || d < bestPoi.d)) {
        bestPoi = { name: poi.name, d };
      }
    }
  }
  if (bestPoi) return bestPoi.name;

  // 2. Collect real street names from incident road edges
  const streetNames = new Set<string>();
  if (node.streetName) streetNames.add(node.streetName);
  for (const eid of state.roadGraph.adjacency[roadNodeId] ?? []) {
    const e = state.roadGraph.edges[eid];
    if (e?.name) streetNames.add(e.name);
  }

  const list = Array.from(streetNames);
  if (list.length >= 2) {
    return `${list[0]} / ${list[1]}`;
  }
  if (list.length === 1) {
    return list[0];
  }

  // 3. Nearest street label in tile
  let nearestLabel: { name: string; d: number } | null = null;
  for (const tile of Object.values(state.tiles)) {
    for (const lbl of tile.streetLabels) {
      const d = Math.hypot(lbl.x - node.x, lbl.y - node.y);
      if (d < 180 && (!nearestLabel || d < nearestLabel.d)) {
        nearestLabel = { name: lbl.name, d };
      }
    }
  }
  if (nearestLabel) return nearestLabel.name;

  return `Узел ${fallbackIdx}`;
}

export function nextLineCode(
  state: WorldState,
  companyId: string,
  mode: TransitMode
): string {
  const used = new Set<string>();
  for (const l of Object.values(state.lines)) {
    if (l.companyId === companyId) used.add(l.code);
  }
  const prefix = TRANSIT_MODE_LABELS[mode].prefix;
  let n = 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

export function computeNewTramRailCost(
  state: WorldState,
  legs: LineLeg[]
): { costCents: number; edgeIds: string[] } {
  let newRailMeters = 0;
  const seen = new Set<string>();
  const edgeIds: string[] = [];
  for (const leg of legs) {
    for (const eid of leg.edgeIds) {
      if (seen.has(eid)) continue;
      seen.add(eid);
      const e = state.roadGraph.edges[eid];
      if (e && !e.tramTrack && e.roadClass !== 'tram') {
        newRailMeters += e.lengthMeters;
        edgeIds.push(eid);
      }
    }
  }
  const baseCostCents = Math.round((newRailMeters / 100) * TRAM_TRACK_COST_PER_100M_CENTS);
  const costCents = scaleCapexCents(baseCostCents, state.city.difficulty);
  return { costCents, edgeIds };
}

export function markTramTrackEdges(state: WorldState, edgeIds: string[]): void {
  for (const eid of edgeIds) {
    const e = state.roadGraph.edges[eid];
    if (e) e.tramTrack = true;
  }
}

/**
 * Shared helper for line commands: computes new tram rail capex (when applicable),
 * validates budget against `pendingStopCostCents + rail.costCents`, rolls back on shortage,
 * or charges capex and marks newly laid tramTrack edges.
 */
export function applyTramRailCapexOrRollback(
  state: WorldState,
  finance: FinanceManager,
  company: CompanyState,
  line: TransitLineState,
  options: {
    pendingStopCostCents?: number;
    requireNotBroken?: boolean;
    onRollback: () => void;
    insufficientReason?: (totalCostCents: number, railCostCents: number) => string;
  }
): CommandResult | null {
  const preset = getDifficultyPreset(state.city.difficulty);
  const pendingStopCostCents = options.pendingStopCostCents ?? 0;
  const checkRail =
    line.mode === 'tram' && (options.requireNotBroken ? !line.isBroken : true);
  const rail = checkRail
    ? computeNewTramRailCost(state, [...line.legs, ...line.returnLegs])
    : { costCents: 0, edgeIds: [] };

  const totalCostCents = pendingStopCostCents + rail.costCents;
  if (!preset.infiniteCash && totalCostCents > 0 && company.cashCents < totalCostCents) {
    options.onRollback();
    const reason = options.insufficientReason
      ? options.insufficientReason(totalCostCents, rail.costCents)
      : `Нужно €${Math.round(totalCostCents / 100)} на укладку трамвайных рельсов`;
    return { ok: false, reason };
  }

  if (!preset.infiniteCash) {
    if (pendingStopCostCents > 0) {
      finance.recordTransaction(company, 'capexStop', pendingStopCostCents);
    }
    if (rail.costCents > 0) {
      finance.recordTransaction(company, 'capexStop', rail.costCents);
    }
  }
  if (rail.edgeIds.length > 0) {
    markTramTrackEdges(state, rail.edgeIds);
  }
  return null;
}

/**
 * Shared stop creation helper (primary + optional opposite-curb paired stop) used by
 * BUILD_PLANNED_LINE and INSERT_STOP_INTO_LINE.
 */
export function createStopWithOptionalPair(
  state: WorldState,
  nextId: (prefix?: string) => string,
  params: {
    companyId: string;
    stopKind: StopKind;
    nodeId: string;
    proj: Pick<
      RoadProjectionResult,
      'curbX' | 'curbY' | 'headingRad' | 'oppositeCurbX' | 'oppositeCurbY' | 'oppositeHeadingRad' | 'isOneWay'
    >;
    label?: string;
    bidirectional: boolean;
    stopCostCents: number;
  }
): { fwdId: string; revId?: string; createdIds: string[]; costCents: number } | null {
  const node = state.roadGraph.nodes[params.nodeId];
  if (!node) return null;

  const createdIds: string[] = [];
  let costCents = params.stopCostCents;
  const fwdId = nextId('stop');
  createdIds.push(fwdId);

  const stopCount = Object.keys(state.stops).length + 1;
  const baseName = params.label || deriveStopName(state, node.id, stopCount);
  const tileKey = findTileKeyForPoint(state, node.x, node.y);

  const baseStop: StopState = {
    id: fwdId,
    companyId: params.companyId,
    stopKind: params.stopKind,
    roadNodeId: node.id,
    name: baseName,
    x: node.x,
    y: node.y,
    curbX: params.proj.curbX,
    curbY: params.proj.curbY,
    headingRad: params.proj.headingRad,
    tileKey,
    waiting: [],
    capacity: STOP_MAX_QUEUE,
    todayBoardings: 0,
    todayAlightings: 0,
    totalBoardings: 0,
    totalAbandoned: 0,
    lastDepartureByLine: {},
  };
  state.stops[fwdId] = baseStop;

  let revId: string | undefined;
  if (params.bidirectional && !params.proj.isOneWay) {
    costCents += params.stopCostCents;
    revId = nextId('stop');
    createdIds.push(revId);
    baseStop.pairedStopId = revId;
    state.stops[revId] = {
      id: revId,
      companyId: params.companyId,
      stopKind: params.stopKind,
      roadNodeId: node.id,
      name: `${baseName} (обр.)`,
      x: node.x,
      y: node.y,
      curbX: params.proj.oppositeCurbX,
      curbY: params.proj.oppositeCurbY,
      headingRad: params.proj.oppositeHeadingRad,
      pairedStopId: fwdId,
      tileKey,
      waiting: [],
      capacity: STOP_MAX_QUEUE,
      todayBoardings: 0,
      todayAlightings: 0,
      totalBoardings: 0,
      totalAbandoned: 0,
      lastDepartureByLine: {},
    };
  }

  return { fwdId, revId, createdIds, costCents };
}

export function syncBusesToLineGeometry(state: WorldState, line: TransitLineState): void {
  for (const bus of Object.values(state.buses)) {
    if (bus.lineId !== line.id) continue;
    if (line.isBroken || line.legs.length === 0) {
      bus.speedMps = 0;
      continue;
    }
    const activeLegs =
      bus.direction === 1 || line.isLoop || line.returnLegs.length === 0
        ? line.legs
        : line.returnLegs;
    if (activeLegs.length === 0) continue;
    if (bus.legIndex >= activeLegs.length) {
      bus.legIndex = 0;
      bus.distanceOnLeg = 0;
    }
    const leg = activeLegs[bus.legIndex];
    if (leg && bus.distanceOnLeg > leg.lengthMeters) {
      bus.distanceOnLeg = Math.max(0, leg.lengthMeters * 0.5);
      const pose = samplePolyline(leg.polyline, bus.distanceOnLeg);
      bus.x = pose.x;
      bus.y = pose.y;
      bus.angle = pose.angle;
    }
  }
}

export function recomputeLineGeometry(state: WorldState, line: TransitLineState): void {
  line.legs = [];
  line.returnLegs = [];
  line.totalLengthMeters = 0;
  const issues: LineValidationIssue[] = [];

  if (line.isLoop && line.stopIds.length < 3) {
    line.isLoop = false;
  }

  if (line.stopIds.length < 2) {
    issues.push({
      code: 'too_few_stops',
      message: 'На линии должно быть минимум 2 остановки.',
    });
    line.issues = issues;
    line.isBroken = true;
    syncBusesToLineGeometry(state, line);
    return;
  }

  const expectedStopKind: StopKind = line.mode === 'tram' ? 'tram' : 'bus';
  const seenIndex = new Map<string, number>();

  for (let i = 0; i < line.stopIds.length; i++) {
    const sid = line.stopIds[i];
    const st = state.stops[sid];
    const label = st?.name ?? sid;

    if (st && st.stopKind !== expectedStopKind) {
      issues.push({
        code: 'incompatible_stop_kind',
        stopIndex: i,
        stopId: sid,
        message:
          expectedStopKind === 'tram'
            ? `Остановка #${i + 1} «${label}» автобусная — для трамвая нужна трамвайная.`
            : `Станция #${i + 1} «${label}» трамвайная — для автобуса/троллейбуса нужна автобусная.`,
      });
    }

    if (i > 0 && line.stopIds[i - 1] === sid) {
      issues.push({
        code: 'consecutive_duplicate',
        stopIndex: i - 1,
        secondStopIndex: i,
        stopId: sid,
        message: `Остановка «${label}» указана дважды подряд (#${i} и #${i + 1}).`,
      });
    } else if (seenIndex.has(sid)) {
      const firstIdx = seenIndex.get(sid)!;
      issues.push({
        code: 'duplicate_stop',
        stopIndex: firstIdx,
        secondStopIndex: i,
        stopId: sid,
        message: `Остановка «${label}» повторяется (#${firstIdx + 1} и #${i + 1}) — уберите дубль или выберите парную остановку напротив.`,
      });
    } else {
      seenIndex.set(sid, i);
    }
  }

  if (line.isLoop && line.stopIds.length >= 2) {
    const lastIdx = line.stopIds.length - 1;
    if (line.stopIds[lastIdx] === line.stopIds[0]) {
      const label = state.stops[line.stopIds[0]]?.name ?? line.stopIds[0];
      if (!issues.some((iss) => iss.code === 'duplicate_stop' && iss.stopId === line.stopIds[0])) {
        issues.push({
          code: 'consecutive_duplicate',
          stopIndex: lastIdx,
          secondStopIndex: 0,
          stopId: line.stopIds[0],
          message: `В кольцевой линии «${label}» замыкается сама на себя — не дублируйте первую остановку в конце.`,
        });
      }
    }
  }

  const preferTramTracks = line.mode === 'tram';

  const buildPair = (
    fromStopId: string,
    toStopId: string,
    startHeadingRad?: number,
    endHeadingRad?: number
  ): LineLeg | null => {
    const a = state.stops[fromStopId];
    const b = state.stops[toStopId];
    if (!a || !b || fromStopId === toStopId) return null;
    if (a.roadNodeId === b.roadNodeId) {
      // Opposite-curb turnaround on the same road node (e.g. bidirectional terminal stop pair)
      const startPt: Vec2 = { x: a.curbX, y: a.curbY };
      const midPt: Vec2 = { x: a.x, y: a.y };
      const endPt: Vec2 = { x: b.curbX, y: b.curbY };
      const d1 = Math.hypot(midPt.x - startPt.x, midPt.y - startPt.y);
      const d2 = Math.hypot(endPt.x - midPt.x, endPt.y - midPt.y);
      let polyline: Vec2[];
      if (d1 > 0.4 && d2 > 0.4) {
        polyline = [startPt, midPt, endPt];
      } else if (Math.hypot(endPt.x - startPt.x, endPt.y - startPt.y) > 0.4) {
        polyline = [startPt, endPt];
      } else {
        const dx = Math.cos(a.headingRad) * 2.5;
        const dy = Math.sin(a.headingRad) * 2.5;
        polyline = [
          { x: a.x - dx, y: a.y - dy },
          { x: b.x + dx, y: b.y + dy },
        ];
      }
      let len = 0;
      for (let k = 1; k < polyline.length; k++) {
        len += Math.hypot(polyline[k].x - polyline[k - 1].x, polyline[k].y - polyline[k - 1].y);
      }
      return {
        fromStopId,
        toStopId,
        edgeIds: [],
        polyline,
        lengthMeters: Math.max(8, len),
      };
    }
    const path = findShortestRoadPath(state.roadGraph, a.roadNodeId, b.roadNodeId, {
      startHeadingRad,
      endHeadingRad,
      preferTramTracks,
    });
    if (!path.found || path.polyline.length < 2) return null;
    return {
      fromStopId,
      toStopId,
      edgeIds: path.edgeIds,
      polyline: path.polyline,
      lengthMeters: Math.max(5, path.lengthMeters),
    };
  };

  let prevArriveHeading: number | undefined = state.stops[line.stopIds[0]]?.headingRad;

  for (let i = 0; i < line.stopIds.length - 1; i++) {
    const fromId = line.stopIds[i];
    const toId = line.stopIds[i + 1];
    if (fromId === toId) continue;
    const toStop = state.stops[toId];
    const leg = buildPair(fromId, toId, prevArriveHeading, toStop?.headingRad);
    if (leg) {
      line.legs.push(leg);
      line.totalLengthMeters += leg.lengthMeters;
      prevArriveHeading = getPolylineEndHeading(leg.polyline) ?? toStop?.headingRad;
    } else {
      const fromName = state.stops[fromId]?.name ?? fromId;
      const toName = toStop?.name ?? toId;
      issues.push({
        code: 'unreachable_segment',
        stopIndex: i,
        secondStopIndex: i + 1,
        stopId: fromId,
        message: `Нет дорожного проезда от #${i + 1} «${fromName}» к #${i + 2} «${toName}».`,
      });
    }
  }

  if (line.isLoop && line.stopIds.length >= 3) {
    const firstId = line.stopIds[0];
    const lastId = line.stopIds[line.stopIds.length - 1];
    if (firstId !== lastId) {
      const firstStop = state.stops[firstId];
      const closeLeg = buildPair(lastId, firstId, prevArriveHeading, firstStop?.headingRad);
      if (closeLeg) {
        line.legs.push(closeLeg);
        line.totalLengthMeters += closeLeg.lengthMeters;
      } else {
        const fromName = state.stops[lastId]?.name ?? lastId;
        const toName = firstStop?.name ?? firstId;
        issues.push({
          code: 'unreachable_segment',
          stopIndex: line.stopIds.length - 1,
          secondStopIndex: 0,
          stopId: lastId,
          message: `Нет проезда на замыкающем участке кольца «${fromName}» → «${toName}».`,
        });
      }
    }
  } else if (!line.isLoop) {
    let returnHeading: number | undefined = prevArriveHeading;
    for (let i = line.stopIds.length - 1; i > 0; i--) {
      const fromId = line.stopIds[i];
      const toId = line.stopIds[i - 1];
      if (fromId === toId) continue;
      const leg = buildPair(fromId, toId, returnHeading, undefined);
      if (leg) {
        line.returnLegs.push(leg);
        returnHeading = getPolylineEndHeading(leg.polyline);
      } else {
        const fromName = state.stops[fromId]?.name ?? fromId;
        const toName = state.stops[toId]?.name ?? toId;
        issues.push({
          code: 'unreachable_segment',
          stopIndex: i,
          secondStopIndex: i - 1,
          stopId: fromId,
          message: `Нет обратного проезда от «${fromName}» к «${toName}» (проверьте односторонние улицы).`,
        });
      }
    }
  }

  line.issues = issues;
  line.isBroken = issues.length > 0 || line.legs.length === 0;
  syncBusesToLineGeometry(state, line);
}

export function pruneOrRerouteWaitingPassengers(
  state: WorldState,
  router: TransitRouter,
  deletedLineId?: string,
  deletedStopId?: string,
  modifiedLineId?: string
): void {
  const modLine = modifiedLineId ? state.lines[modifiedLineId] : undefined;
  const modStopSet = modLine ? new Set(modLine.stopIds) : null;

  for (const stop of Object.values(state.stops)) {
    if (stop.waiting.length === 0) continue;
    const kept = [];
    for (const pax of stop.waiting) {
      if (
        deletedStopId &&
        (pax.destinationStopId === deletedStopId || pax.originStopId === deletedStopId)
      ) {
        continue;
      }
      let needsReroute =
        (deletedLineId !== undefined && pax.nextLineId === deletedLineId) ||
        !state.lines[pax.nextLineId] ||
        (deletedStopId !== undefined && pax.nextAlighStopId === deletedStopId);

      if (!needsReroute && modifiedLineId !== undefined && pax.nextLineId === modifiedLineId) {
        if (
          !modLine ||
          modLine.isBroken ||
          !modStopSet!.has(stop.id) ||
          !modStopSet!.has(pax.nextAlighStopId)
        ) {
          needsReroute = true;
        } else {
          const routes = router.findRoutes(
            state,
            stop.id,
            pax.nextAlighStopId,
            false,
            state.allowInterCompanyTransfers ? undefined : pax.paidCompanyId
          );
          const stillValid = routes.some(
            (r) =>
              r.firstLineId === modifiedLineId &&
              r.firstBoardStopId === stop.id &&
              r.firstAlightStopId === pax.nextAlighStopId
          );
          if (!stillValid) needsReroute = true;
        }
      }

      if (!needsReroute) {
        kept.push(pax);
        continue;
      }
      const alt = router.findRoute(
        state,
        stop.id,
        pax.destinationStopId,
        false,
        state.allowInterCompanyTransfers ? undefined : pax.paidCompanyId
      );
      if (alt && !alt.walkOnly && alt.firstLineId && alt.firstBoardStopId === stop.id) {
        pax.nextLineId = alt.firstLineId;
        pax.nextAlighStopId = alt.firstAlightStopId;
        pax.fareCents = alt.firstFareCents;
        kept.push(pax);
      }
    }
    stop.waiting = kept;
  }

  for (const key of Object.keys(state.reservoirs)) {
    if (deletedStopId && key === `stop:${deletedStopId}`) {
      delete state.reservoirs[key];
      continue;
    }
    const parts = key.split('>');
    if (
      (deletedStopId && (parts[0] === deletedStopId || parts[1] === deletedStopId)) ||
      (deletedLineId && parts[2] === deletedLineId) ||
      (modifiedLineId && parts[2] === modifiedLineId)
    ) {
      delete state.reservoirs[key];
    }
  }
}

/**
 * Builds a showcase starter line A → B → C → B (обр.) → A on strictly validated mid-segment
 * street spots (never on intersections or sharp turns).
 */
export function bootstrapStarterLine(
  state: WorldState,
  router: TransitRouter,
  companyId: string,
  nextId: (prefix?: string) => string
): void {
  const graph = state.roadGraph;

  interface MidSpot {
    edgeId: string;
    snapX: number;
    snapY: number;
    isOneWay: boolean;
    roadClass: string;
    hasName: boolean;
    refNodeId: string;
    centerDist: number;
  }

  const spots: MidSpot[] = [];
  for (const edge of Object.values(graph.edges)) {
    if (!edge.busAccess || edge.roadClass === 'tram' || edge.roadClass === 'service') continue;
    if (edge.lengthMeters < 32) continue;
    const proj = findValidMidSegmentStopPoint(graph, edge.id, 0.5);
    if (!proj) continue;
    spots.push({
      edgeId: edge.id,
      snapX: proj.snapX,
      snapY: proj.snapY,
      isOneWay: proj.isOneWay,
      roadClass: edge.roadClass,
      hasName: Boolean(proj.streetName),
      refNodeId: edge.from,
      centerDist: Math.hypot(proj.snapX, proj.snapY),
    });
  }

  if (spots.length < 2) return;

  const classBonus = (cls: string): number =>
    cls === 'primary' || cls === 'secondary' ? 140 : cls === 'tertiary' ? 80 : 0;

  spots.sort(
    (a, b) =>
      a.centerDist -
      (a.hasName ? 110 : 0) -
      classBonus(a.roadClass) -
      (b.centerDist - (b.hasName ? 110 : 0) - classBonus(b.roadClass))
  );

  const twoWaySpots = spots.filter((s) => !s.isOneWay);
  const spotB = twoWaySpots[0] ?? spots[0];

  const pickPartner = (
    minDist: number,
    maxDist: number,
    exclude: MidSpot[],
    forwardFrom?: MidSpot
  ): MidSpot | null => {
    for (const cand of spots) {
      if (exclude.some((e) => e.edgeId === cand.edgeId)) continue;
      const d = Math.hypot(cand.snapX - spotB.snapX, cand.snapY - spotB.snapY);
      if (d < minDist || d > maxDist) continue;
      if (
        exclude.some(
          (e) => Math.hypot(cand.snapX - e.snapX, cand.snapY - e.snapY) < minDist * 0.85
        )
      ) {
        continue;
      }
      if (forwardFrom) {
        const v1x = spotB.snapX - forwardFrom.snapX;
        const v1y = spotB.snapY - forwardFrom.snapY;
        const v2x = cand.snapX - spotB.snapX;
        const v2y = cand.snapY - spotB.snapY;
        const mag = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
        if (mag > 1 && (v1x * v2x + v1y * v2y) / mag < 0.05) {
          continue;
        }
      }
      const p1 = findShortestRoadPath(graph, spotB.refNodeId, cand.refNodeId);
      const p2 = findShortestRoadPath(graph, cand.refNodeId, spotB.refNodeId);
      if (
        p1.found &&
        p2.found &&
        p1.lengthMeters <= maxDist * 2.1 &&
        p2.lengthMeters <= maxDist * 2.1
      ) {
        return cand;
      }
    }
    return null;
  };

  const spotA = pickPartner(340, 680, [spotB]) ?? pickPartner(220, 820, [spotB]);
  if (!spotA) return;

  const spotC =
    pickPartner(340, 680, [spotB, spotA], spotA) ??
    pickPartner(220, 840, [spotB, spotA], spotA) ??
    pickPartner(220, 860, [spotB, spotA]);

  const materializeSpot = (
    spot: MidSpot,
    desiredDx: number,
    desiredDy: number,
    createPair: boolean,
    fallbackIdx: number
  ): { fwdId: string; revId?: string } | null => {
    const proj = projectPointToRoadGraph(graph, spot.snapX, spot.snapY, 18, false);
    if (!proj) return null;
    const nodeId =
      proj.nearNodeId ??
      splitRoadEdgeAtPoint(graph, proj.edgeId, proj.snapX, proj.snapY, proj.distAlongEdge);
    if (!nodeId || !graph.nodes[nodeId]) return null;

    let headingRad = proj.headingRad;
    let curbX = proj.curbX;
    let curbY = proj.curbY;
    let oppHeadingRad = proj.oppositeHeadingRad;
    let oppCurbX = proj.oppositeCurbX;
    let oppCurbY = proj.oppositeCurbY;

    if (!proj.isOneWay) {
      const dotFwd = Math.cos(headingRad) * desiredDx + Math.sin(headingRad) * desiredDy;
      if (dotFwd < 0) {
        headingRad = proj.oppositeHeadingRad;
        curbX = proj.oppositeCurbX;
        curbY = proj.oppositeCurbY;
        oppHeadingRad = proj.headingRad;
        oppCurbX = proj.curbX;
        oppCurbY = proj.curbY;
      }
    }

    const baseName = deriveStopName(state, nodeId, fallbackIdx);
    const created = createStopWithOptionalPair(state, nextId, {
      companyId,
      stopKind: 'bus',
      nodeId,
      proj: {
        curbX,
        curbY,
        headingRad,
        oppositeCurbX: oppCurbX,
        oppositeCurbY: oppCurbY,
        oppositeHeadingRad: oppHeadingRad,
        isOneWay: proj.isOneWay,
      },
      label: baseName,
      bidirectional: createPair,
      stopCostCents: 0,
    });
    return created ? { fwdId: created.fwdId, revId: created.revId } : null;
  };

  const resA = materializeSpot(
    spotA,
    spotB.snapX - spotA.snapX,
    spotB.snapY - spotA.snapY,
    false,
    1
  );
  const resB = materializeSpot(
    spotB,
    (spotC?.snapX ?? spotB.snapX + (spotB.snapX - spotA.snapX)) - spotA.snapX,
    (spotC?.snapY ?? spotB.snapY + (spotB.snapY - spotA.snapY)) - spotA.snapY,
    Boolean(spotC && !spotB.isOneWay),
    2
  );
  const resC = spotC
    ? materializeSpot(
        spotC,
        spotC.snapX - spotB.snapX,
        spotC.snapY - spotB.snapY,
        false,
        3
      )
    : null;

  if (!resA || !resB) return;

  const stopIds: string[] = [resA.fwdId, resB.fwdId];
  let isLoop = false;
  if (resC) {
    stopIds.push(resC.fwdId);
    if (resB.revId) {
      stopIds.push(resB.revId);
      isLoop = true;
    }
  }

  const company = state.companies[companyId];
  const lineId = nextId('line');
  const line: TransitLineState = {
    id: lineId,
    companyId,
    mode: 'bus',
    code: 'M1',
    name: 'Линия M1',
    color: normalizeHexColor(company?.color) ?? LINE_PALETTE[0],
    stopIds,
    isLoop,
    fareCents: DEFAULT_FARE_CENTS,
    headwayHoldEnabled: true,
    legs: [],
    returnLegs: [],
    totalLengthMeters: 0,
    utilization: 0.78,
    activeSinceSimSec: state.simTimeSec,
    issues: [],
    isBroken: false,
  };
  recomputeLineGeometry(state, line);
  state.lines[lineId] = line;

  if (company) {
    company.linePerformance[lineId] = createEmptyLinePerformance(lineId);
  }

  if (line.legs.length > 0) {
    const busId = nextId('bus');
    const startPose = samplePolyline(line.legs[0].polyline, 0);
    state.buses[busId] = {
      id: busId,
      companyId,
      modelId: 'minibus',
      lineId,
      direction: 1,
      legIndex: 0,
      distanceOnLeg: 0,
      x: startPose.x,
      y: startPose.y,
      angle: startPose.angle,
      speedMps: 0,
      dwellRemainingSec: 2,
      holdingForHeadway: false,
      passengers: [],
      odometerMeters: 0,
      occupancySamples: 0,
      occupancySum: 0,
      todayRevenueCents: 0,
      todayFuelCents: 0,
      todayUpkeepCents: 0,
      todayBoardings: 0,
    };
  }

  assignDemandCellsToStops(state);
  router.invalidate();
}
