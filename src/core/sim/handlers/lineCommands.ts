import type { CommandResult, GameCommand, StopKind, TransitMode } from '../../commands';
import {
  BUS_MODELS,
  DEFAULT_FARE_CENTS,
  ECONOMY_CONFIG,
  LINE_PALETTE,
  MAX_FARE_CENTS,
  MIN_FARE_CENTS,
  STOP_BUILD_COST_CENTS,
  TRAM_STOP_BUILD_COST_CENTS,
  TRANSIT_MODE_LABELS,
  getDifficultyPreset,
  normalizeHexColor,
  scaleCapexCents,
  type CompanyState,
  type StopState,
  type TransitLineState,
} from '../../state';
import {
  cloneRoadGraph,
  computeNodeLanePlacement,
  findShortestRoadPath,
  projectPointToRoadGraph,
  splitRoadEdgeAtPoint,
} from '../../map/roadGraph';
import { createEmptyLinePerformance } from '../../economy/finance';
import { assignDemandCellsToStops, computeBlueprintForecast } from '../demand';
import { STOP_MAX_QUEUE } from '../passengers';
import { computeLineBusLaneUpgrade } from '../traffic';
import {
  applyTramRailCapexOrRollback,
  createStopWithOptionalPair,
  getPolylineEndHeading,
  nextLineCode,
  pruneOrRerouteWaitingPassengers,
  recomputeLineGeometry,
  type CommandContext,
} from '../lineGeometry';

function findSameCurbDuplicateStop(
  stops: Record<string, StopState>,
  expectedStopKind: StopKind,
  proj: { curbX: number; curbY: number; headingRad: number }
): StopState | undefined {
  return Object.values(stops).find((s) => {
    if (s.stopKind !== expectedStopKind) return false;
    const curbDist = Math.hypot(s.curbX - proj.curbX, s.curbY - proj.curbY);
    if (curbDist >= 16) return false;
    const oppositeHeading = Math.cos(s.headingRad - proj.headingRad) < -0.5;
    if (oppositeHeading && curbDist >= 4.0) return false;
    return true;
  });
}

function findOppositeUnpairedStop(
  stops: Record<string, StopState>,
  expectedStopKind: StopKind,
  proj: { snapX: number; snapY: number; curbX: number; curbY: number; headingRad: number }
): StopState | undefined {
  return Object.values(stops).find((s) => {
    if (s.stopKind !== expectedStopKind || s.pairedStopId) return false;
    const curbDist = Math.hypot(s.curbX - proj.curbX, s.curbY - proj.curbY);
    const centerDist = Math.hypot(s.x - proj.snapX, s.y - proj.snapY);
    const oppositeHeading = Math.cos(s.headingRad - proj.headingRad) < -0.5;
    return oppositeHeading && curbDist >= 4.0 && centerDist < 18;
  });
}

function createOppositePairedStop(
  state: CommandContext['state'],
  nextId: CommandContext['nextId'],
  companyId: string,
  expectedStopKind: StopKind,
  existing: StopState
): string {
  const oppHeading = Math.atan2(
    -Math.sin(existing.headingRad),
    -Math.cos(existing.headingRad)
  );
  const oppCurbX = existing.x - (existing.curbX - existing.x);
  const oppCurbY = existing.y - (existing.curbY - existing.y);
  const pairId = nextId('stop');
  state.stops[pairId] = {
    id: pairId,
    companyId,
    stopKind: expectedStopKind,
    roadNodeId: existing.roadNodeId,
    name: `${existing.name} (обр.)`,
    x: existing.x,
    y: existing.y,
    curbX: oppCurbX,
    curbY: oppCurbY,
    headingRad: oppHeading,
    pairedStopId: existing.id,
    tileKey: existing.tileKey,
    waiting: [],
    capacity: STOP_MAX_QUEUE,
    todayBoardings: 0,
    todayAlightings: 0,
    totalBoardings: 0,
    totalAbandoned: 0,
    lastDepartureByLine: {},
  };
  existing.pairedStopId = pairId;
  return pairId;
}

function pickNextLineColor(
  state: CommandContext['state'],
  companyId: string,
  companyLineCount: number
): string {
  const companyIds = Object.keys(state.companies);
  const companyIdx = Math.max(0, companyIds.indexOf(companyId));
  const stride = Math.max(2, Math.floor(LINE_PALETTE.length / 3));
  const startIdx = (companyIdx * stride + companyLineCount) % LINE_PALETTE.length;

  const allUsed = new Set(
    Object.values(state.lines).map((l) => l.color.toLowerCase())
  );
  for (let i = 0; i < LINE_PALETTE.length; i++) {
    const candidate = LINE_PALETTE[(startIdx + i) % LINE_PALETTE.length];
    if (!allUsed.has(candidate.toLowerCase())) {
      return candidate;
    }
  }

  const ownUsed = new Set(
    Object.values(state.lines)
      .filter((l) => l.companyId === companyId)
      .map((l) => l.color.toLowerCase())
  );
  for (let i = 0; i < LINE_PALETTE.length; i++) {
    const candidate = LINE_PALETTE[(startIdx + i) % LINE_PALETTE.length];
    if (!ownUsed.has(candidate.toLowerCase())) {
      return candidate;
    }
  }

  return LINE_PALETTE[startIdx];
}

export function handleCreateLine(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'CREATE_LINE' }>
): CommandResult {
  const { state, nextId } = ctx;
  const mode: TransitMode = cmd.mode ?? 'bus';
  if (!(mode in TRANSIT_MODE_LABELS)) {
    return { ok: false, reason: 'Некорректный вид транспорта' };
  }
  const companyLines = Object.values(state.lines).filter((l) => l.companyId === company.id);
  const code = nextLineCode(state, company.id, mode);
  const lineId = nextId('line');
  const color = normalizeHexColor(cmd.color) ?? pickNextLineColor(state, company.id, companyLines.length);

  state.lines[lineId] = {
    id: lineId,
    companyId: company.id,
    mode,
    code,
    name: cmd.name?.trim() || `${TRANSIT_MODE_LABELS[mode].name} ${code}`,
    color,
    stopIds: [],
    isLoop: false,
    fareCents: DEFAULT_FARE_CENTS,
    headwayHoldEnabled: true,
    legs: [],
    returnLegs: [],
    totalLengthMeters: 0,
    utilization: 0.55,
    activeSinceSimSec: state.simTimeSec,
    issues: [
      {
        code: 'too_few_stops',
        message: 'На линии должно быть минимум 2 остановки.',
      },
    ],
    isBroken: true,
  };
  company.linePerformance[lineId] = createEmptyLinePerformance(lineId);
  return { ok: true, createdId: lineId };
}

export function handleBuildPlannedLine(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'BUILD_PLANNED_LINE' }>
): CommandResult {
  const { state, finance, router, nextId } = ctx;
  if (!Array.isArray(cmd.stops) || cmd.stops.length < 2) {
    return { ok: false, reason: 'Поставьте минимум 2 станции на маршруте' };
  }
  if (!(cmd.mode in TRANSIT_MODE_LABELS)) {
    return { ok: false, reason: 'Некорректный вид транспорта' };
  }
  const preset = getDifficultyPreset(state.city.difficulty);
  const forecast = computeBlueprintForecast(state, cmd.stops, cmd.mode, cmd.isLoop);
  if (!preset.infiniteCash && company.cashCents < forecast.totalBuildCostCents) {
    return {
      ok: false,
      reason: `Недостаточно средств (нужно €${Math.round(forecast.totalBuildCostCents / 100)})`,
    };
  }

  const expectedStopKind: StopKind = cmd.mode === 'tram' ? 'tram' : 'bus';
  const stopCost = scaleCapexCents(
    expectedStopKind === 'tram' ? TRAM_STOP_BUILD_COST_CENTS : STOP_BUILD_COST_CENTS,
    state.city.difficulty
  );

  // Phase 1: pre-validate every draft and verify >= 2 distinct stops + stop capex BEFORE mutating world state
  interface SimDraftEntry {
    fwdKey: string;
    revKey?: string;
  }
  const simEntries: SimDraftEntry[] = [];
  const plannedNewCurbs: Array<{
    key: string;
    snapX: number;
    snapY: number;
    curbX: number;
    curbY: number;
    headingRad: number;
    revKey?: string;
  }> = [];
  const plannedNewPairForExisting = new Set<string>();
  let plannedStopCapexCents = 0;

  for (let di = 0; di < cmd.stops.length; di++) {
    const draft = cmd.stops[di];
    if (draft.existingStopId && state.stops[draft.existingStopId]) {
      const ex = state.stops[draft.existingStopId];
      if (ex.stopKind !== expectedStopKind) {
        return {
          ok: false,
          reason:
            expectedStopKind === 'tram'
              ? `Остановка «${ex.name}» автобусная — для трамвая нужна трамвайная`
              : `Станция «${ex.name}» трамвайная — выберите автобусную`,
        };
      }
      const exPlacement = computeNodeLanePlacement(
        state.roadGraph,
        ex.roadNodeId,
        ex.curbX,
        ex.curbY
      );
      const isExOneWay = draft.isOneWay || exPlacement.isOneWay;
      let revKey: string | undefined;
      if (draft.bidirectional && !isExOneWay) {
        if (ex.pairedStopId && state.stops[ex.pairedStopId]) {
          revKey = ex.pairedStopId;
        } else {
          revKey = `pair:${ex.id}`;
          if (!plannedNewPairForExisting.has(ex.id)) {
            plannedNewPairForExisting.add(ex.id);
            plannedStopCapexCents += stopCost;
          }
        }
      }
      simEntries.push({ fwdKey: ex.id, revKey });
      continue;
    }

    const proj = projectPointToRoadGraph(
      state.roadGraph,
      draft.cursorX ?? draft.snapX,
      draft.cursorY ?? draft.snapY,
      56,
      expectedStopKind === 'tram'
    );
    if (!proj) {
      return { ok: false, reason: 'Не удалось привязать запланированную станцию к дороге' };
    }
    if (!proj.isValidStopSpot) {
      return {
        ok: false,
        reason: proj.invalidReason ?? 'Нельзя ставить остановку на перекрёстке или повороте',
      };
    }

    const veryCloseExisting = findSameCurbDuplicateStop(state.stops, expectedStopKind, proj);
    if (veryCloseExisting) {
      simEntries.push({
        fwdKey: veryCloseExisting.id,
        revKey:
          draft.bidirectional && veryCloseExisting.pairedStopId
            ? veryCloseExisting.pairedStopId
            : undefined,
      });
      continue;
    }

    const oppositeUnpairedExisting = findOppositeUnpairedStop(state.stops, expectedStopKind, proj);
    if (oppositeUnpairedExisting) {
      const pairKey = `pair:${oppositeUnpairedExisting.id}`;
      if (!plannedNewPairForExisting.has(oppositeUnpairedExisting.id)) {
        plannedNewPairForExisting.add(oppositeUnpairedExisting.id);
        plannedStopCapexCents += stopCost;
      }
      simEntries.push({
        fwdKey: pairKey,
        revKey: draft.bidirectional && !proj.isOneWay ? oppositeUnpairedExisting.id : undefined,
      });
      continue;
    }

    const veryClosePlanned = plannedNewCurbs.find((p) => {
      const curbDist = Math.hypot(p.curbX - proj.curbX, p.curbY - proj.curbY);
      if (curbDist >= 16) return false;
      const oppositeHeading = Math.cos(p.headingRad - proj.headingRad) < -0.5;
      if (oppositeHeading && curbDist >= 4.0) return false;
      return true;
    });
    if (veryClosePlanned) {
      simEntries.push({
        fwdKey: veryClosePlanned.key,
        revKey: draft.bidirectional ? veryClosePlanned.revKey : undefined,
      });
      continue;
    }

    const oppositePlanned = plannedNewCurbs.find((p) => {
      if (p.revKey) return false;
      const curbDist = Math.hypot(p.curbX - proj.curbX, p.curbY - proj.curbY);
      const centerDist = Math.hypot(p.snapX - proj.snapX, p.snapY - proj.snapY);
      const oppositeHeading = Math.cos(p.headingRad - proj.headingRad) < -0.5;
      return oppositeHeading && curbDist >= 4.0 && centerDist < 18;
    });
    if (oppositePlanned) {
      const pairKey = `pair_planned:${oppositePlanned.key}`;
      oppositePlanned.revKey = pairKey;
      plannedStopCapexCents += stopCost;
      simEntries.push({
        fwdKey: pairKey,
        revKey: draft.bidirectional && !proj.isOneWay ? oppositePlanned.key : undefined,
      });
      continue;
    }

    const fwdKey = `new:${di}`;
    const revKey = draft.bidirectional && !proj.isOneWay ? `new_rev:${di}` : undefined;
    plannedStopCapexCents += revKey ? stopCost * 2 : stopCost;
    plannedNewCurbs.push({
      key: fwdKey,
      snapX: proj.snapX,
      snapY: proj.snapY,
      curbX: proj.curbX,
      curbY: proj.curbY,
      headingRad: proj.headingRad,
      revKey,
    });
    simEntries.push({ fwdKey, revKey });
  }

  const simHasBidirectional = simEntries.some((e) => Boolean(e.revKey));
  const simResolved: string[] = [];
  const pushSimSeq = (k: string) => {
    if (simResolved[simResolved.length - 1] !== k) simResolved.push(k);
  };
  if (simHasBidirectional && !cmd.isLoop) {
    for (const e of simEntries) pushSimSeq(e.fwdKey);
    const last = simEntries[simEntries.length - 1];
    if (last?.revKey) pushSimSeq(last.revKey);
    for (let i = simEntries.length - 2; i >= 1; i--) {
      pushSimSeq(simEntries[i].revKey ?? simEntries[i].fwdKey);
    }
    const first = simEntries[0];
    if (first?.revKey) pushSimSeq(first.revKey);
  } else {
    for (const e of simEntries) {
      if (!simResolved.includes(e.fwdKey)) simResolved.push(e.fwdKey);
    }
  }
  if (simResolved.length < 2) {
    return { ok: false, reason: 'Нужно минимум 2 разные станции для создания линии' };
  }
  if (!preset.infiniteCash && company.cashCents < plannedStopCapexCents) {
    return {
      ok: false,
      reason: `Недостаточно средств (нужно €${Math.round(plannedStopCapexCents / 100)})`,
    };
  }

  // Phase 2: materialize stops & line with full rollback protection (including roadGraph splits)
  interface DraftResolved {
    fwdId: string;
    revId?: string;
  }
  const roadGraphSnapshot = cloneRoadGraph(state.roadGraph);
  let didSplitRoadGraph = false;
  const entries: DraftResolved[] = [];
  const createdStopIds: string[] = [];
  const modifiedPairedStops: Array<{ stopId: string; prevPairedStopId?: string }> = [];
  let pendingStopCostCents = 0;

  const rollbackCreated = (createdLineId?: string) => {
    if (createdLineId) {
      delete state.lines[createdLineId];
      delete company.linePerformance[createdLineId];
    }
    for (const sid of createdStopIds) {
      delete state.stops[sid];
    }
    for (const m of modifiedPairedStops) {
      const st = state.stops[m.stopId];
      if (st) st.pairedStopId = m.prevPairedStopId;
    }
    if (didSplitRoadGraph) {
      state.roadGraph = roadGraphSnapshot;
      for (const existingLine of Object.values(state.lines)) {
        recomputeLineGeometry(state, existingLine);
      }
    }
  };

  for (const draft of cmd.stops) {
    if (draft.existingStopId && state.stops[draft.existingStopId]) {
      const ex = state.stops[draft.existingStopId];
      const exPlacement = computeNodeLanePlacement(
        state.roadGraph,
        ex.roadNodeId,
        ex.curbX,
        ex.curbY
      );
      const isExOneWay = draft.isOneWay || exPlacement.isOneWay;
      let revId: string | undefined;
      if (draft.bidirectional && !isExOneWay) {
        if (ex.pairedStopId && state.stops[ex.pairedStopId]) {
          revId = ex.pairedStopId;
        } else {
          modifiedPairedStops.push({ stopId: ex.id, prevPairedStopId: ex.pairedStopId });
          const pairId = createOppositePairedStop(state, nextId, company.id, expectedStopKind, ex);
          pendingStopCostCents += stopCost;
          createdStopIds.push(pairId);
          revId = pairId;
        }
      }
      entries.push({ fwdId: ex.id, revId });
      continue;
    }

    const proj = projectPointToRoadGraph(
      state.roadGraph,
      draft.cursorX ?? draft.snapX,
      draft.cursorY ?? draft.snapY,
      56,
      expectedStopKind === 'tram'
    );
    if (!proj || !proj.isValidStopSpot) {
      rollbackCreated();
      return {
        ok: false,
        reason: proj?.invalidReason ?? 'Не удалось привязать запланированную станцию к дороге',
      };
    }

    const veryClose = findSameCurbDuplicateStop(state.stops, expectedStopKind, proj);
    if (veryClose) {
      entries.push({
        fwdId: veryClose.id,
        revId: draft.bidirectional && veryClose.pairedStopId ? veryClose.pairedStopId : undefined,
      });
      continue;
    }

    const oppositeUnpaired = findOppositeUnpairedStop(state.stops, expectedStopKind, proj);
    if (oppositeUnpaired) {
      modifiedPairedStops.push({
        stopId: oppositeUnpaired.id,
        prevPairedStopId: oppositeUnpaired.pairedStopId,
      });
      const pairId = createOppositePairedStop(
        state,
        nextId,
        company.id,
        expectedStopKind,
        oppositeUnpaired
      );
      pendingStopCostCents += stopCost;
      createdStopIds.push(pairId);
      entries.push({
        fwdId: pairId,
        revId: draft.bidirectional && !proj.isOneWay ? oppositeUnpaired.id : undefined,
      });
      continue;
    }

    let nodeId = proj.nearNodeId;
    if (!nodeId) {
      const splitId = splitRoadEdgeAtPoint(
        state.roadGraph,
        proj.edgeId,
        proj.snapX,
        proj.snapY,
        proj.distAlongEdge
      );
      if (!splitId) {
        rollbackCreated();
        return { ok: false, reason: 'Не удалось встроить станцию в сегмент дороги' };
      }
      didSplitRoadGraph = true;
      nodeId = splitId;
      for (const existingLine of Object.values(state.lines)) {
        const usesSplit =
          existingLine.legs.some((leg) => leg.edgeIds.includes(proj.edgeId)) ||
          existingLine.returnLegs.some((leg) => leg.edgeIds.includes(proj.edgeId));
        if (usesSplit) recomputeLineGeometry(state, existingLine);
      }
    }

    const created = createStopWithOptionalPair(state, nextId, {
      companyId: company.id,
      stopKind: expectedStopKind,
      nodeId,
      proj,
      label: draft.label,
      bidirectional: Boolean(draft.bidirectional),
      stopCostCents: stopCost,
    });
    if (!created) continue;
    pendingStopCostCents += created.costCents;
    createdStopIds.push(...created.createdIds);
    entries.push({ fwdId: created.fwdId, revId: created.revId });
  }

  const hasBidirectional = entries.some((e) => Boolean(e.revId));
  const resolvedStopIds: string[] = [];
  const pushUniqueSeq = (sid: string) => {
    if (resolvedStopIds[resolvedStopIds.length - 1] !== sid) {
      resolvedStopIds.push(sid);
    }
  };

  if (hasBidirectional && !cmd.isLoop) {
    for (const e of entries) pushUniqueSeq(e.fwdId);
    const last = entries[entries.length - 1];
    if (last?.revId) pushUniqueSeq(last.revId);
    for (let i = entries.length - 2; i >= 1; i--) {
      pushUniqueSeq(entries[i].revId ?? entries[i].fwdId);
    }
    const first = entries[0];
    if (first?.revId) pushUniqueSeq(first.revId);
  } else {
    for (const e of entries) {
      if (!resolvedStopIds.includes(e.fwdId)) {
        resolvedStopIds.push(e.fwdId);
      }
    }
  }

  if (resolvedStopIds.length < 2) {
    rollbackCreated();
    return { ok: false, reason: 'Нужно минимум 2 разные станции для создания линии' };
  }

  const companyLines = Object.values(state.lines).filter((l) => l.companyId === company.id);
  const code = nextLineCode(state, company.id, cmd.mode);
  const lineId = nextId('line');
  const color = normalizeHexColor(cmd.color) ?? pickNextLineColor(state, company.id, companyLines.length);

  const finalIsLoop =
    (hasBidirectional && resolvedStopIds.length >= 3) ||
    (cmd.isLoop && resolvedStopIds.length >= 3);

  const line: TransitLineState = {
    id: lineId,
    companyId: company.id,
    mode: cmd.mode,
    code,
    name: cmd.name?.trim() || `${TRANSIT_MODE_LABELS[cmd.mode].name} ${code}`,
    color,
    stopIds: resolvedStopIds,
    isLoop: finalIsLoop,
    fareCents: DEFAULT_FARE_CENTS,
    headwayHoldEnabled: true,
    legs: [],
    returnLegs: [],
    totalLengthMeters: 0,
    utilization: 0.65,
    activeSinceSimSec: state.simTimeSec,
    issues: [],
    isBroken: false,
  };
  state.lines[lineId] = line;
  company.linePerformance[lineId] = createEmptyLinePerformance(lineId);
  recomputeLineGeometry(state, line);

  const railErr = applyTramRailCapexOrRollback(state, finance, company, line, {
    pendingStopCostCents,
    requireNotBroken: false,
    onRollback: () => rollbackCreated(lineId),
    insufficientReason: (totalCostCents) =>
      `Недостаточно средств (нужно €${Math.round(totalCostCents / 100)})`,
  });
  if (railErr) return railErr;

  assignDemandCellsToStops(state);
  router.invalidate();
  return { ok: true, createdId: lineId };
}

export function handleAppendStopToLine(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'APPEND_STOP_TO_LINE' }>
): CommandResult {
  const { state, finance, router } = ctx;
  const line = state.lines[cmd.lineId];
  const stop = state.stops[cmd.stopId];
  if (!line || line.companyId !== company.id) {
    return { ok: false, reason: 'Линия не найдена' };
  }
  if (!stop) return { ok: false, reason: 'Остановка не найдена' };

  if (line.mode === 'tram' && stop.stopKind !== 'tram') {
    return {
      ok: false,
      reason: 'Трамвайная линия подключается только к трамвайным станциям (жёлтым)',
    };
  }
  if (line.mode !== 'tram' && stop.stopKind === 'tram') {
    return {
      ok: false,
      reason: 'Автобусы и троллейбусы используют автобусные остановки (синие)',
    };
  }

  if (line.stopIds[line.stopIds.length - 1] === stop.id) {
    return { ok: false, reason: 'Эта остановка уже последняя на линии' };
  }
  if (line.stopIds.includes(stop.id)) {
    if (line.stopIds[0] === stop.id && line.stopIds.length >= 3) {
      const prevIsLoop = line.isLoop;
      line.isLoop = true;
      recomputeLineGeometry(state, line);
      const railErr = applyTramRailCapexOrRollback(state, finance, company, line, {
        requireNotBroken: true,
        onRollback: () => {
          line.isLoop = prevIsLoop;
          recomputeLineGeometry(state, line);
        },
      });
      if (railErr) return railErr;
      router.invalidate();
      return { ok: true };
    }
    return { ok: false, reason: 'Остановка уже входит в эту линию' };
  }

  if (line.stopIds.length > 0) {
    const prevStop = state.stops[line.stopIds[line.stopIds.length - 1]];
    if (prevStop) {
      const lastLeg = line.legs[line.legs.length - 1];
      const startHeading = lastLeg
        ? getPolylineEndHeading(lastLeg.polyline) ?? prevStop.headingRad
        : prevStop.headingRad;
      const test = findShortestRoadPath(state.roadGraph, prevStop.roadNodeId, stop.roadNodeId, {
        startHeadingRad: startHeading,
        endHeadingRad: stop.headingRad,
        preferTramTracks: line.mode === 'tram',
      });
      if (!test.found) {
        return { ok: false, reason: 'Нет дорожного проезда между остановками' };
      }
    }
  }

  const prevStopIds = [...line.stopIds];
  const prevIsLoop = line.isLoop;
  line.stopIds.push(stop.id);
  recomputeLineGeometry(state, line);

  const railErr = applyTramRailCapexOrRollback(state, finance, company, line, {
    requireNotBroken: false,
    onRollback: () => {
      line.stopIds = prevStopIds;
      line.isLoop = prevIsLoop;
      recomputeLineGeometry(state, line);
    },
  });
  if (railErr) return railErr;

  router.invalidate();
  return { ok: true };
}

export function handleSetLineStops(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'SET_LINE_STOPS' }>
): CommandResult {
  const { state, finance, router } = ctx;
  const line = state.lines[cmd.lineId];
  if (!line || line.companyId !== company.id) {
    return { ok: false, reason: 'Линия не найдена' };
  }
  if (!Array.isArray(cmd.stopIds)) {
    return { ok: false, reason: 'Некорректный список остановок' };
  }
  const prevStopIds = [...line.stopIds];
  const prevIsLoop = line.isLoop;
  const cleanedIds = cmd.stopIds.filter((sid) => Boolean(state.stops[sid]));
  line.stopIds = cleanedIds;
  if (cmd.isLoop !== undefined) {
    line.isLoop = cmd.isLoop && cleanedIds.length >= 3;
  } else if (cleanedIds.length < 3) {
    line.isLoop = false;
  }
  recomputeLineGeometry(state, line);

  const railErr = applyTramRailCapexOrRollback(state, finance, company, line, {
    requireNotBroken: true,
    onRollback: () => {
      line.stopIds = prevStopIds;
      line.isLoop = prevIsLoop;
      recomputeLineGeometry(state, line);
    },
  });
  if (railErr) return railErr;

  router.invalidate();
  pruneOrRerouteWaitingPassengers(state, router, undefined, undefined, line.id);
  return { ok: true };
}

export function handleInsertStopIntoLine(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'INSERT_STOP_INTO_LINE' }>
): CommandResult {
  const { state, finance, router, nextId } = ctx;
  const line = state.lines[cmd.lineId];
  if (!line || line.companyId !== company.id) {
    return { ok: false, reason: 'Линия не найдена' };
  }
  const insertAt = Math.max(0, Math.min(line.stopIds.length, Math.round(cmd.insertIndex)));
  const preset = getDifficultyPreset(state.city.difficulty);
  const expectedStopKind: StopKind = line.mode === 'tram' ? 'tram' : 'bus';
  const stopCost = scaleCapexCents(
    expectedStopKind === 'tram' ? TRAM_STOP_BUILD_COST_CENTS : STOP_BUILD_COST_CENTS,
    state.city.difficulty
  );

  let insertedStopId: string | null = null;
  let pendingStopCostCents = 0;
  const createdStopIds: string[] = [];
  let modifiedPairedStop: { stopId: string; prevPairedStopId?: string } | null = null;
  let roadGraphSnapshot: typeof state.roadGraph | null = null;

  if (cmd.existingStopId) {
    const ex = state.stops[cmd.existingStopId];
    if (!ex) return { ok: false, reason: 'Остановка не найдена' };
    if (ex.stopKind !== expectedStopKind) {
      return {
        ok: false,
        reason:
          expectedStopKind === 'tram'
            ? `Остановка «${ex.name}» автобусная — для трамвая нужна трамвайная`
            : `Станция «${ex.name}» трамвайная — выберите автобусную`,
      };
    }
    insertedStopId = ex.id;
  } else if (cmd.roadDraft) {
    const draft = cmd.roadDraft;
    if (draft.existingStopId && state.stops[draft.existingStopId]) {
      const ex = state.stops[draft.existingStopId];
      if (ex.stopKind !== expectedStopKind) {
        return {
          ok: false,
          reason:
            expectedStopKind === 'tram'
              ? `Остановка «${ex.name}» автобусная — для трамвая нужна трамвайная`
              : `Станция «${ex.name}» трамвайная — выберите автобусную`,
        };
      }
      insertedStopId = ex.id;
    } else {
      const proj = projectPointToRoadGraph(
        state.roadGraph,
        draft.cursorX ?? draft.snapX,
        draft.cursorY ?? draft.snapY,
        56,
        expectedStopKind === 'tram'
      );
      if (!proj) {
        return { ok: false, reason: 'Кликните ближе к дороге' };
      }
      if (!proj.isValidStopSpot) {
        return {
          ok: false,
          reason: proj.invalidReason ?? 'Нельзя ставить остановку на перекрёстке или повороте',
        };
      }

      const veryClose = findSameCurbDuplicateStop(state.stops, expectedStopKind, proj);
      const oppositeUnpaired = veryClose
        ? undefined
        : findOppositeUnpairedStop(state.stops, expectedStopKind, proj);

      if (veryClose) {
        insertedStopId = veryClose.id;
      } else if (oppositeUnpaired) {
        if (!preset.infiniteCash && company.cashCents < stopCost) {
          return {
            ok: false,
            reason: `Недостаточно средств (нужно €${Math.round(stopCost / 100)})`,
          };
        }
        modifiedPairedStop = {
          stopId: oppositeUnpaired.id,
          prevPairedStopId: oppositeUnpaired.pairedStopId,
        };
        const pairId = createOppositePairedStop(
          state,
          nextId,
          company.id,
          expectedStopKind,
          oppositeUnpaired
        );
        pendingStopCostCents += stopCost;
        createdStopIds.push(pairId);
        insertedStopId = pairId;
      } else {
        const pairNeeded = Boolean(draft.bidirectional && !proj.isOneWay);
        const totalStopCost = stopCost * (pairNeeded ? 2 : 1);
        if (!preset.infiniteCash && company.cashCents < totalStopCost) {
          return {
            ok: false,
            reason: `Недостаточно средств (нужно €${Math.round(totalStopCost / 100)})`,
          };
        }

        let nodeId = proj.nearNodeId;
        if (!nodeId) {
          // Snapshot roadGraph before splitting so a tram rail budget failure cleanly rolls back graph splits
          roadGraphSnapshot = cloneRoadGraph(state.roadGraph);
          const splitId = splitRoadEdgeAtPoint(
            state.roadGraph,
            proj.edgeId,
            proj.snapX,
            proj.snapY,
            proj.distAlongEdge
          );
          if (!splitId) {
            state.roadGraph = roadGraphSnapshot;
            return { ok: false, reason: 'Не удалось встроить остановку в сегмент дороги' };
          }
          nodeId = splitId;
          for (const existingLine of Object.values(state.lines)) {
            if (existingLine.id === line.id) continue;
            const usesSplit =
              existingLine.legs.some((leg) => leg.edgeIds.includes(proj.edgeId)) ||
              existingLine.returnLegs.some((leg) => leg.edgeIds.includes(proj.edgeId));
            if (usesSplit) recomputeLineGeometry(state, existingLine);
          }
        }

        const created = createStopWithOptionalPair(state, nextId, {
          companyId: company.id,
          stopKind: expectedStopKind,
          nodeId,
          proj,
          label: draft.label,
          bidirectional: pairNeeded,
          stopCostCents: stopCost,
        });
        if (!created) {
          if (roadGraphSnapshot) {
            state.roadGraph = roadGraphSnapshot;
            for (const existingLine of Object.values(state.lines)) {
              recomputeLineGeometry(state, existingLine);
            }
          }
          return { ok: false, reason: 'Узел дороги не найден' };
        }
        pendingStopCostCents += created.costCents;
        createdStopIds.push(...created.createdIds);
        insertedStopId = created.fwdId;
      }
    }
  }

  if (!insertedStopId) {
    return { ok: false, reason: 'Не указана остановка для вставки' };
  }

  const prevStopIds = [...line.stopIds];
  const prevIsLoop = line.isLoop;
  const nextStops = [...line.stopIds];
  nextStops.splice(insertAt, 0, insertedStopId);
  line.stopIds = nextStops;
  recomputeLineGeometry(state, line);

  const railErr = applyTramRailCapexOrRollback(state, finance, company, line, {
    pendingStopCostCents,
    requireNotBroken: true,
    onRollback: () => {
      line.stopIds = prevStopIds;
      line.isLoop = prevIsLoop;
      for (const sid of createdStopIds) {
        delete state.stops[sid];
      }
      if (modifiedPairedStop) {
        const st = state.stops[modifiedPairedStop.stopId];
        if (st) st.pairedStopId = modifiedPairedStop.prevPairedStopId;
      }
      if (roadGraphSnapshot) {
        state.roadGraph = roadGraphSnapshot;
        for (const existingLine of Object.values(state.lines)) {
          recomputeLineGeometry(state, existingLine);
        }
      } else {
        recomputeLineGeometry(state, line);
      }
    },
    insufficientReason: (totalCostCents) =>
      `Недостаточно средств (нужно €${Math.round(totalCostCents / 100)})`,
  });
  if (railErr) return railErr;

  if (createdStopIds.length > 0) {
    assignDemandCellsToStops(state);
  }

  router.invalidate();
  pruneOrRerouteWaitingPassengers(state, router, undefined, undefined, line.id);
  return { ok: true, createdId: insertedStopId };
}

export function handleToggleLineLoop(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'TOGGLE_LINE_LOOP' }>
): CommandResult {
  const { state, finance, router } = ctx;
  const line = state.lines[cmd.lineId];
  if (!line || line.companyId !== company.id) {
    return { ok: false, reason: 'Линия не найдена' };
  }
  if (line.stopIds.length < 3 && !line.isLoop) {
    return { ok: false, reason: 'Для кольца нужно минимум 3 остановки' };
  }
  const prevIsLoop = line.isLoop;
  line.isLoop = !line.isLoop;
  recomputeLineGeometry(state, line);

  const railErr = applyTramRailCapexOrRollback(state, finance, company, line, {
    requireNotBroken: true,
    onRollback: () => {
      line.isLoop = prevIsLoop;
      recomputeLineGeometry(state, line);
    },
  });
  if (railErr) return railErr;

  router.invalidate();
  pruneOrRerouteWaitingPassengers(state, router, undefined, undefined, line.id);
  return { ok: true };
}

export function handleSetLineFare(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'SET_LINE_FARE' }>
): CommandResult {
  const { state, router } = ctx;
  const line = state.lines[cmd.lineId];
  if (!line || line.companyId !== company.id) {
    return { ok: false, reason: 'Линия не найдена' };
  }
  if (typeof cmd.fareCents !== 'number' || !Number.isFinite(cmd.fareCents)) {
    return { ok: false, reason: 'Некорректная цена билета' };
  }
  line.fareCents = Math.max(MIN_FARE_CENTS, Math.min(MAX_FARE_CENTS, Math.round(cmd.fareCents)));
  router.invalidate();
  return { ok: true };
}

export function handleSetAllFares(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'SET_ALL_FARES' }>
): CommandResult {
  const { state, router } = ctx;
  if (typeof cmd.fareCents !== 'number' || !Number.isFinite(cmd.fareCents)) {
    return { ok: false, reason: 'Некорректная цена билета' };
  }
  const clamped = Math.max(MIN_FARE_CENTS, Math.min(MAX_FARE_CENTS, Math.round(cmd.fareCents)));
  for (const line of Object.values(state.lines)) {
    if (line.companyId === company.id) {
      line.fareCents = clamped;
    }
  }
  router.invalidate();
  return { ok: true };
}

export function handleToggleHeadwayHold(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'TOGGLE_HEADWAY_HOLD' }>
): CommandResult {
  const line = ctx.state.lines[cmd.lineId];
  if (!line || line.companyId !== company.id) {
    return { ok: false, reason: 'Линия не найдена' };
  }
  line.headwayHoldEnabled = !line.headwayHoldEnabled;
  return { ok: true };
}

export function handleDeleteLine(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'DELETE_LINE' }>
): CommandResult {
  const { state, finance, router } = ctx;
  const line = state.lines[cmd.lineId];
  if (!line || line.companyId !== company.id) {
    return { ok: false, reason: 'Линия не найдена' };
  }
  const preset = getDifficultyPreset(state.city.difficulty);
  for (const bus of Object.values(state.buses)) {
    if (bus.lineId === line.id) {
      if (!preset.infiniteCash) {
        const purchaseCost = scaleCapexCents(
          BUS_MODELS[bus.modelId].purchaseCostCents,
          state.city.difficulty
        );
        const refund = Math.round(purchaseCost * ECONOMY_CONFIG.busSaleRefundRatio);
        finance.recordTransaction(company, 'busSale', refund);
      }
      delete state.buses[bus.id];
    }
  }
  delete state.lines[cmd.lineId];
  delete company.linePerformance[cmd.lineId];
  router.invalidate();
  pruneOrRerouteWaitingPassengers(state, router, cmd.lineId, undefined);
  return { ok: true };
}

export function handleBuildBusLane(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'BUILD_BUS_LANE' }>
): CommandResult {
  const { state, finance, router } = ctx;
  const line = state.lines[cmd.lineId];
  if (!line || line.companyId !== company.id) {
    return { ok: false, reason: 'Линия не найдена' };
  }
  if (line.mode === 'tram') {
    return { ok: false, reason: 'Трамвай уже не зависит от автомобильных пробок' };
  }
  if (line.legs.length === 0) {
    return { ok: false, reason: 'У линии нет готовых перегонов' };
  }

  const preset = getDifficultyPreset(state.city.difficulty);
  const upgrade = computeLineBusLaneUpgrade(
    state.roadGraph,
    line,
    cmd.edgeIds,
    state.city.difficulty
  );
  if (upgrade.edgeIds.length === 0 || upgrade.costCents <= 0) {
    return { ok: false, reason: 'Вся трасса этой линии уже оборудована выделенной полосой' };
  }
  if (!preset.infiniteCash && company.cashCents < upgrade.costCents) {
    return {
      ok: false,
      reason: `Недостаточно средств (нужно €${Math.round(upgrade.costCents / 100)})`,
    };
  }

  if (!preset.infiniteCash) {
    finance.recordTransaction(company, 'capexStop', upgrade.costCents, line.id);
  }
  for (const eid of upgrade.edgeIds) {
    const edge = state.roadGraph.edges[eid];
    if (edge) edge.busLane = true;
  }
  router.invalidate();
  return { ok: true };
}

export function handleSetLineColor(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'SET_LINE_COLOR' }>
): CommandResult {
  const { state } = ctx;
  const line = state.lines[cmd.lineId];
  if (!line || line.companyId !== company.id) {
    return { ok: false, reason: 'Линия не найдена' };
  }
  const normalized = normalizeHexColor(cmd.color);
  if (!normalized) {
    return { ok: false, reason: 'Некорректный HEX-цвет линии (ожидается #RRGGBB)' };
  }
  line.color = normalized;
  return { ok: true };
}
