import type { CommandResult, GameCommand, StopKind } from '../../commands';
import {
  STOP_BUILD_COST_CENTS,
  STOP_REFUND_RATIO,
  TRAM_STOP_BUILD_COST_CENTS,
  getDifficultyPreset,
  scaleCapexCents,
  type CompanyState,
  type StopState,
} from '../../state';
import {
  computeNodeLanePlacement,
  projectPointToRoadGraph,
  splitRoadEdgeAtPoint,
} from '../../map/roadGraph';
import { assignDemandCellsToStops } from '../demand';
import { STOP_MAX_QUEUE } from '../passengers';
import {
  deriveStopName,
  findTileKeyForPoint,
  pruneOrRerouteWaitingPassengers,
  recomputeLineGeometry,
  type CommandContext,
} from '../lineGeometry';

export function handleBuildStop(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'BUILD_STOP' }>
): CommandResult {
  const { state, finance, router, nextId } = ctx;
  const stopKind: StopKind = cmd.stopKind ?? 'bus';
  if (stopKind !== 'bus' && stopKind !== 'tram') {
    return { ok: false, reason: 'Некорректный тип остановки' };
  }
  const preset = getDifficultyPreset(state.city.difficulty);
  const buildCost = scaleCapexCents(
    stopKind === 'tram' ? TRAM_STOP_BUILD_COST_CENTS : STOP_BUILD_COST_CENTS,
    state.city.difficulty
  );

  if (!preset.infiniteCash && company.cashCents < buildCost) {
    return { ok: false, reason: 'Недостаточно средств на постройку остановки' };
  }

  // Resolve placement point & check spacing BEFORE mutating the road graph
  let targetX = 0;
  let targetY = 0;
  let curbX = 0;
  let curbY = 0;
  let headingRad = 0;
  let resolvedNodeId: string | null = null;
  let splitEdgeId: string | null = null;
  let splitDistAlongEdge: number | undefined;

  const hasProjCoords =
    (cmd.cursorX !== undefined &&
      cmd.cursorY !== undefined &&
      Number.isFinite(cmd.cursorX) &&
      Number.isFinite(cmd.cursorY)) ||
    (cmd.snapX !== undefined &&
      cmd.snapY !== undefined &&
      Number.isFinite(cmd.snapX) &&
      Number.isFinite(cmd.snapY));

  if (
    hasProjCoords &&
    (cmd.edgeId !== undefined || !cmd.roadNodeId || !state.roadGraph.nodes[cmd.roadNodeId])
  ) {
    const queryX =
      cmd.cursorX !== undefined && Number.isFinite(cmd.cursorX) ? cmd.cursorX : cmd.snapX!;
    const queryY =
      cmd.cursorY !== undefined && Number.isFinite(cmd.cursorY) ? cmd.cursorY : cmd.snapY!;
    const proj = projectPointToRoadGraph(
      state.roadGraph,
      queryX,
      queryY,
      52,
      stopKind === 'tram'
    );
    if (!proj) {
      return { ok: false, reason: 'Выберите прямой участок дороги для остановки' };
    }
    if (!proj.isValidStopSpot) {
      return {
        ok: false,
        reason: proj.invalidReason ?? 'Нельзя ставить остановку на перекрёстке или повороте',
      };
    }
    targetX = proj.snapX;
    targetY = proj.snapY;
    curbX = proj.curbX;
    curbY = proj.curbY;
    headingRad = proj.headingRad;
    if (proj.nearNodeId && state.roadGraph.nodes[proj.nearNodeId]) {
      resolvedNodeId = proj.nearNodeId;
    } else {
      splitEdgeId = proj.edgeId;
      splitDistAlongEdge = proj.distAlongEdge;
    }
  } else if (cmd.roadNodeId && state.roadGraph.nodes[cmd.roadNodeId]) {
    const existing = state.roadGraph.nodes[cmd.roadNodeId];
    if (existing.degree >= 3) {
      return { ok: false, reason: 'Нельзя ставить остановку на перекрёстке' };
    }
    const placement = computeNodeLanePlacement(
      state.roadGraph,
      existing.id,
      cmd.cursorX,
      cmd.cursorY
    );
    targetX = existing.x;
    targetY = existing.y;
    curbX = placement.curbX;
    curbY = placement.curbY;
    headingRad = placement.headingRad;
    resolvedNodeId = existing.id;
  } else {
    return { ok: false, reason: 'Выберите прямой участок дороги для остановки' };
  }

  // Allow opposite-side paired stop across a two-way street (different curb, opposite heading);
  // reject same-side overlaps (<18m) or curb collisions (<4.0m)
  let pairedTargetStop: StopState | undefined;
  for (const s of Object.values(state.stops)) {
    const curbDist = Math.hypot(s.curbX - curbX, s.curbY - curbY);
    const centerDist = Math.hypot(s.x - targetX, s.y - targetY);
    const oppositeHeading = Math.cos(s.headingRad - headingRad) < -0.5;
    if (
      oppositeHeading &&
      s.stopKind === stopKind &&
      curbDist >= 4.0 &&
      centerDist < 18 &&
      !s.pairedStopId
    ) {
      pairedTargetStop = s;
      continue;
    }
    if (curbDist < 17 || (centerDist < 16 && !oppositeHeading)) {
      return { ok: false, reason: `Слишком близко к остановке «${s.name}»` };
    }
  }

  // Perform mid-segment edge split if placing between intersections
  if (pairedTargetStop) {
    resolvedNodeId = pairedTargetStop.roadNodeId;
    curbX = pairedTargetStop.x - (pairedTargetStop.curbX - pairedTargetStop.x);
    curbY = pairedTargetStop.y - (pairedTargetStop.curbY - pairedTargetStop.y);
    headingRad = Math.atan2(
      -Math.sin(pairedTargetStop.headingRad),
      -Math.cos(pairedTargetStop.headingRad)
    );
  } else if (splitEdgeId && splitDistAlongEdge !== undefined) {
    resolvedNodeId = splitRoadEdgeAtPoint(
      state.roadGraph,
      splitEdgeId,
      targetX,
      targetY,
      splitDistAlongEdge
    );
    if (!resolvedNodeId) {
      return { ok: false, reason: 'Не удалось привязать остановку к сегменту дороги' };
    }
    const placement = computeNodeLanePlacement(
      state.roadGraph,
      resolvedNodeId,
      cmd.cursorX ?? curbX,
      cmd.cursorY ?? curbY
    );
    curbX = placement.curbX;
    curbY = placement.curbY;
    headingRad = placement.headingRad;

    for (const line of Object.values(state.lines)) {
      const usesSplit =
        line.legs.some((leg) => leg.edgeIds.includes(splitEdgeId!)) ||
        line.returnLegs.some((leg) => leg.edgeIds.includes(splitEdgeId!));
      if (usesSplit) {
        recomputeLineGeometry(state, line);
      }
    }
  }

  const node = resolvedNodeId ? state.roadGraph.nodes[resolvedNodeId] : undefined;
  if (!node) return { ok: false, reason: 'Узел дороги не найден' };

  const stopId = nextId('stop');
  const stopCount = Object.keys(state.stops).length + 1;
  const name =
    cmd.name?.trim() ||
    (pairedTargetStop
      ? `${pairedTargetStop.name} (обр.)`
      : deriveStopName(state, node.id, stopCount));

  if (!preset.infiniteCash) {
    finance.recordTransaction(company, 'capexStop', buildCost);
  }
  state.stops[stopId] = {
    id: stopId,
    companyId: company.id,
    stopKind,
    roadNodeId: node.id,
    name,
    x: node.x,
    y: node.y,
    curbX,
    curbY,
    headingRad,
    pairedStopId: pairedTargetStop?.id,
    tileKey: findTileKeyForPoint(state, node.x, node.y),
    waiting: [],
    capacity: STOP_MAX_QUEUE,
    todayBoardings: 0,
    todayAlightings: 0,
    totalBoardings: 0,
    totalAbandoned: 0,
    lastDepartureByLine: {},
  };
  if (pairedTargetStop) {
    pairedTargetStop.pairedStopId = stopId;
  }
  assignDemandCellsToStops(state);
  router.invalidate();
  return { ok: true, createdId: stopId };
}

export function handleRemoveStop(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'REMOVE_STOP' }>
): CommandResult {
  const { state, finance, router } = ctx;
  const stop = state.stops[cmd.stopId];
  if (!stop || stop.companyId !== company.id) {
    return { ok: false, reason: 'Можно сносить только свои остановки' };
  }
  const preset = getDifficultyPreset(state.city.difficulty);
  if (!preset.infiniteCash) {
    const buildCost = scaleCapexCents(
      stop.stopKind === 'tram' ? TRAM_STOP_BUILD_COST_CENTS : STOP_BUILD_COST_CENTS,
      state.city.difficulty
    );
    const refund = Math.round(buildCost * STOP_REFUND_RATIO);
    if (refund > 0) {
      finance.recordTransaction(company, 'busSale', refund);
    }
  }
  if (stop.pairedStopId && state.stops[stop.pairedStopId]) {
    state.stops[stop.pairedStopId].pairedStopId = undefined;
  }
  delete state.stops[cmd.stopId];

  for (const line of Object.values(state.lines)) {
    if (line.stopIds.includes(cmd.stopId)) {
      line.stopIds = line.stopIds.filter((id) => id !== cmd.stopId);
      recomputeLineGeometry(state, line);
    }
  }
  assignDemandCellsToStops(state);
  router.invalidate();
  pruneOrRerouteWaitingPassengers(state, router, undefined, cmd.stopId);
  return { ok: true };
}
