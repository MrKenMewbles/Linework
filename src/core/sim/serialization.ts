import type { StopKind } from '../commands';
import {
  BUS_MODELS,
  DEFAULT_FARE_CENTS,
  ECONOMY_CONFIG,
  type BusState,
  type CompanyState,
  type CompetitorHudInfo,
  type DepotHudInfo,
  type GameHudSnapshot,
  type LineHourlyPoint,
  type LiveBusPose,
  type LiveRuntimeSyncPayload,
  type SerializedSaveData,
  type StopCatchmentSummary,
  type StopPassenger,
  type StopState,
  type TransitLineState,
  type UnlockableNeighborTile,
  type WorldState,
} from '../state';
import { DEPOT_CONFIG, scaleCapexCents } from '../config/balance';
import type { NormalizedTileData, TileKey } from '../types/map';
import { makeTileKey, tileToLocalBounds } from '../map/projection';
import {
  buildStitchedRoadGraph,
  computeNodeLanePlacement,
  projectPointToRoadGraph,
  samplePolyline,
  splitRoadEdgeAtPoint,
} from '../map/roadGraph';
import { createEmptyLinePerformance, type FinanceManager } from '../economy/finance';
import {
  computeTileUnlockCostCents,
  evaluateCompanyMilestones,
} from '../economy/progression';
import {
  assignDemandCellsToStops,
  buildDemandCells,
  getTimeOfDayDemandMultiplier,
} from './demand';
import { STOP_MAX_QUEUE } from './passengers';
import type { SeededRng } from './prng';
import type { TransitRouter } from './transitGraph';
import { recomputeLineGeometry } from './lineGeometry';
import {
  computeLegTrafficDelaySec,
  computeLineBusLaneUpgrade,
  computeRoadGraphTrafficLoads,
  rushHourTrafficCurve,
} from './traffic';
import { isCrisisGrantAvailable } from './handlers/fleetCommands';

export function getUnlockableNeighbors(
  state: WorldState,
  _companyId?: string
): UnlockableNeighborTile[] {
  const unlockedCount = Object.keys(state.tiles).length;
  const candidateMap = new Map<TileKey, UnlockableNeighborTile>();

  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  for (const tile of Object.values(state.tiles)) {
    for (const [dx, dy] of dirs) {
      const nId = {
        z: tile.tileId.z,
        x: tile.tileId.x + dx,
        y: tile.tileId.y + dy,
      };
      const nKey = makeTileKey(nId);
      if (state.tiles[nKey] || candidateMap.has(nKey)) continue;

      if (
        Math.abs(nId.x - state.city.centerTile.x) > 2 ||
        Math.abs(nId.y - state.city.centerTile.y) > 2
      ) {
        continue;
      }

      const boundsMeters = tileToLocalBounds(nId, state.city.originLat, state.city.originLon);
      // Global city unlocked tile count N (fair across all multiplayer companies)
      const costCents = computeTileUnlockCostCents(
        unlockedCount,
        nKey,
        undefined,
        state.city.difficulty
      );
      candidateMap.set(nKey, {
        tileKey: nKey,
        tileId: nId,
        costCents,
        boundsMeters,
      });
    }
  }

  return Array.from(candidateMap.values());
}

function getBusRoadLayer(
  state: WorldState,
  bus: BusState,
  line: TransitLineState | undefined
): number {
  if (!line) return 0;
  const activeLegs =
    bus.direction === 1 || line.isLoop || line.returnLegs.length === 0
      ? line.legs
      : line.returnLegs;
  const leg = activeLegs[bus.legIndex] ?? activeLegs[0];
  if (!leg || leg.edgeIds.length === 0) return 0;
  let accum = 0;
  let lastLayer = 0;
  for (const eid of leg.edgeIds) {
    const edge = state.roadGraph.edges[eid];
    if (!edge) continue;
    lastLayer = edge.layer;
    accum += edge.lengthMeters;
    if (bus.distanceOnLeg <= accum + 0.5) {
      return edge.layer;
    }
  }
  return lastLayer;
}

export function getLiveBusPoses(state: WorldState): LiveBusPose[] {
  const poses: LiveBusPose[] = [];
  for (const bus of Object.values(state.buses)) {
    if (bus.shiftState === 'in_depot') continue;
    const line = state.lines[bus.lineId];
    const spec = BUS_MODELS[bus.modelId];
    const layer = getBusRoadLayer(state, bus, line);
    poses.push({
      id: bus.id,
      companyId: bus.companyId,
      modelId: bus.modelId,
      mode: spec.mode,
      lineId: bus.lineId,
      lineCode: line?.code ?? '—',
      lineColor: line?.color ?? '#38bdf8',
      x: bus.x,
      y: bus.y,
      angle: bus.angle,
      occupancy: bus.passengers.length,
      capacity: spec.capacity,
      speedMps: bus.speedMps,
      dwelling: bus.dwellRemainingSec > 0,
      holding: bus.holdingForHeadway,
      isDwelling: bus.dwellRemainingSec > 0 && !bus.holdingForHeadway,
      layer: layer !== 0 ? layer : undefined,
      shiftState: bus.shiftState,
    });
  }
  return poses;
}

export function buildLiveRuntimeSync(state: WorldState): LiveRuntimeSyncPayload {
  const legRiders: LiveRuntimeSyncPayload['legRiders'] = {};
  for (const line of Object.values(state.lines)) {
    legRiders[line.id] = {
      outbound: line.legs.map((l) => l.todayRidersCarried ?? 0),
      return: line.returnLegs.map((l) => l.todayRidersCarried ?? 0),
    };
  }

  const stopWaiting: LiveRuntimeSyncPayload['stopWaiting'] = {};
  for (const stop of Object.values(state.stops)) {
    if (stop.waiting.length === 0) continue;
    const grouped = new Map<string, { destId: string; lineId: string; count: number }>();
    for (const pax of stop.waiting) {
      const k = `${pax.destinationStopId}|${pax.nextLineId}`;
      const prev = grouped.get(k);
      if (prev) prev.count += 1;
      else grouped.set(k, { destId: pax.destinationStopId, lineId: pax.nextLineId, count: 1 });
    }
    stopWaiting[stop.id] = Array.from(grouped.values());
  }

  const lineHourlyHistory: Record<string, LineHourlyPoint[]> = {};
  for (const company of Object.values(state.companies)) {
    for (const [lineId, perf] of Object.entries(company.linePerformance)) {
      if (perf.hourlyHistory && perf.hourlyHistory.length > 0) {
        lineHourlyHistory[lineId] = perf.hourlyHistory.map((pt) => ({ ...pt }));
      }
    }
  }

  return {
    simTimeSec: state.simTimeSec,
    legRiders,
    stopWaiting,
    lineHourlyHistory,
  };
}

export function applyLiveRuntimeSync(
  state: WorldState,
  snapshot: GameHudSnapshot,
  busPoses: LiveBusPose[],
  liveRuntime?: LiveRuntimeSyncPayload
): void {
  state.day = snapshot.day;
  state.speed = snapshot.speed;
  state.activeEvents = snapshot.activeEvents.map((e) => ({ ...e }));

  const myCompany = state.companies[snapshot.companyId];
  if (myCompany) {
    myCompany.cashCents = snapshot.cashCents;
    myCompany.operatingSurplusCents = snapshot.operatingSurplusCents;
    myCompany.operatingPerHourCents = snapshot.operatingPerHourCents;
    myCompany.satisfaction = snapshot.satisfaction;
    myCompany.starRating = snapshot.starRating;
    myCompany.totalPassengersCarried = snapshot.totalPassengersCarried;
    myCompany.todayLedger = { ...snapshot.todayLedger };
    myCompany.ledgerHistory = snapshot.ledgerHistory.map((d) => ({ ...d }));
    if (Array.isArray(snapshot.hourlyHistory)) {
      myCompany.hourlyHistory = snapshot.hourlyHistory.map((h) => ({ ...h }));
    }
    myCompany.contracts = (snapshot.contracts ?? []).map((c) => ({ ...c }));
  }

  for (const sHud of snapshot.stops) {
    const st = state.stops[sHud.id];
    if (!st) continue;
    st.todayBoardings = sHud.todayBoardings;
    st.todayAlightings = sHud.todayAlightings;
    st.totalBoardings = sHud.totalBoardings;
    st.totalAbandoned = sHud.totalAbandoned;
  }

  for (const lHud of snapshot.lines) {
    const line = state.lines[lHud.id];
    if (!line) continue;
    line.utilization = lHud.utilization;
    line.fareCents = lHud.fareCents;
    line.isBroken = lHud.isBroken;
    const owner = state.companies[line.companyId];
    if (owner) {
      owner.linePerformance[line.id] = { ...lHud.performance };
    }
  }

  const poseById = new Map<string, LiveBusPose>();
  for (const p of busPoses) poseById.set(p.id, p);

  for (const bHud of snapshot.buses) {
    const bus = state.buses[bHud.id];
    if (!bus) continue;
    bus.odometerMeters = bHud.odometerKm * 1000;
    bus.todayRevenueCents = bHud.todayRevenueCents;
    bus.todayBoardings = bHud.todayBoardings;
    const p = poseById.get(bHud.id);
    if (p) {
      bus.x = p.x;
      bus.y = p.y;
      bus.angle = p.angle;
    }
  }

  if (liveRuntime) {
    state.simTimeSec = liveRuntime.simTimeSec;
    for (const [lineId, counts] of Object.entries(liveRuntime.legRiders)) {
      const line = state.lines[lineId];
      if (!line) continue;
      for (let i = 0; i < line.legs.length; i++) {
        line.legs[i].todayRidersCarried = counts.outbound[i] ?? 0;
      }
      for (let i = 0; i < line.returnLegs.length; i++) {
        line.returnLegs[i].todayRidersCarried = counts.return[i] ?? 0;
      }
    }

    if (liveRuntime.lineHourlyHistory) {
      for (const [lineId, points] of Object.entries(liveRuntime.lineHourlyHistory)) {
        const line = state.lines[lineId];
        if (!line) continue;
        const owner = state.companies[line.companyId];
        if (!owner) continue;
        const perf = owner.linePerformance[lineId] ?? createEmptyLinePerformance(lineId);
        perf.hourlyHistory = points.map((pt) => ({ ...pt }));
        owner.linePerformance[lineId] = perf;
      }
    }

    for (const stop of Object.values(state.stops)) {
      const groups = liveRuntime.stopWaiting[stop.id];
      if (!groups || groups.length === 0) {
        stop.waiting = [];
        continue;
      }
      const rebuilt: StopPassenger[] = [];
      for (const g of groups) {
        const line = state.lines[g.lineId];
        const fare = line?.fareCents ?? DEFAULT_FARE_CENTS;
        for (let i = 0; i < g.count; i++) {
          rebuilt.push({
            id: `m_${stop.id}_${g.destId}_${i}`,
            originStopId: stop.id,
            destinationStopId: g.destId,
            nextLineId: g.lineId,
            nextAlighStopId: g.destId,
            waitTimeSec: 0,
            maxPatienceSec: 1800,
            fareCents: fare,
            isTransfer: false,
          });
        }
      }
      stop.waiting = rebuilt;
    }
  }
}

export function buildHudSnapshot(
  state: WorldState,
  companyId: string,
  getCachedStopCatchment: (stop: StopState) => StopCatchmentSummary
): GameHudSnapshot {
  const company = state.companies[companyId] ?? Object.values(state.companies)[0];
  const tiles = Object.values(state.tiles);
  let buildingCount = 0;
  let mvtCount = 0;
  for (const t of tiles) {
    buildingCount += t.buildings.length;
    if (t.source === 'mvt') mvtCount++;
  }

  const totalSec = Math.floor(((state.simTimeSec % 86400) + 86400) % 86400);
  const hh = String(Math.floor(totalSec / 3600)).padStart(2, '0');
  const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
  const demandCurve = getTimeOfDayDemandMultiplier(state.simTimeSec);

  const servedByStop = new Map<string, string[]>();
  for (const line of Object.values(state.lines)) {
    for (const sid of line.stopIds) {
      const arr = servedByStop.get(sid) ?? [];
      arr.push(line.code);
      servedByStop.set(sid, arr);
    }
  }

  let totalWaiting = 0;
  const stops = Object.values(state.stops).map((st) => {
    totalWaiting += st.waiting.length;
    const catchment = getCachedStopCatchment(st);
    const owner = state.companies[st.companyId];
    return {
      id: st.id,
      companyId: st.companyId,
      ownerCompanyName: owner?.name,
      ownerCompanyColor: owner?.color,
      stopKind: st.stopKind,
      roadNodeId: st.roadNodeId,
      name: st.name,
      x: st.x,
      y: st.y,
      curbX: st.curbX,
      curbY: st.curbY,
      headingRad: st.headingRad,
      pairedStopId: st.pairedStopId,
      tileKey: st.tileKey,
      waitingCount: st.waiting.length,
      capacity: st.capacity,
      todayBoardings: st.todayBoardings,
      todayAlightings: st.todayAlightings,
      totalBoardings: st.totalBoardings,
      totalAbandoned: st.totalAbandoned,
      servedLineCodes: servedByStop.get(st.id) ?? [],
      estimatedResidents: catchment.estimatedResidents,
      estimatedJobs: catchment.estimatedJobs,
      poiCount: catchment.poiCount,
    };
  });

  const busCountByLine = new Map<string, number>();
  const buses = Object.values(state.buses).map((b) => {
    busCountByLine.set(b.lineId, (busCountByLine.get(b.lineId) ?? 0) + 1);
    const line = state.lines[b.lineId];
    const spec = BUS_MODELS[b.modelId];
    const activeLegs =
      line && (b.direction === 1 || line.isLoop || line.returnLegs.length === 0)
        ? line.legs
        : line?.returnLegs ?? [];
    const curLeg = activeLegs[b.legIndex] ?? activeLegs[0];
    const nextStop = curLeg ? state.stops[curLeg.toStopId] : undefined;
    return {
      id: b.id,
      companyId: b.companyId,
      modelId: b.modelId,
      mode: spec.mode,
      lineId: b.lineId,
      lineCode: line?.code ?? '—',
      lineColor: line?.color ?? '#38bdf8',
      occupancy: b.passengers.length,
      capacity: spec.capacity,
      holdingForHeadway: b.holdingForHeadway,
      dwelling: b.dwellRemainingSec > 0,
      speedKmh: Math.round(b.speedMps * 3.6),
      nextStopName: nextStop?.name ?? '—',
      odometerKm: Math.round(b.odometerMeters / 100) / 10,
      avgOccupancyPct:
        b.occupancySamples > 0 ? Math.round(b.occupancySum / b.occupancySamples) : 0,
      todayRevenueCents: Math.round(b.todayRevenueCents),
      todayCostCents: Math.round(b.todayUpkeepCents) + Math.round(b.todayFuelCents),
      todayBoardings: b.todayBoardings,
      shiftState: b.shiftState,
      manualDepotHold: b.manualDepotHold,
      purchasedAtSimSec: b.purchasedAtSimSec,
    };
  });

  const lines = Object.values(state.lines).map((l) => {
    const owner = state.companies[l.companyId];
    const perf = owner?.linePerformance[l.id] ?? createEmptyLinePerformance(l.id);
    const busLaneUpgrade = computeLineBusLaneUpgrade(
      state.roadGraph,
      l,
      undefined,
      state.city.difficulty
    );
    let totalDelaySec = 0;
    const baseEffSpeed = l.mode === 'tram' ? 9.6 : 9.1;
    for (const leg of l.legs) {
      totalDelaySec += computeLegTrafficDelaySec(
        state.roadGraph,
        leg,
        l.mode,
        baseEffSpeed,
        state.simTimeSec
      );
    }
    const avgTrafficDelayMin = Math.round((totalDelaySec / 60) * 10) / 10;
    const lineBusesAll = Object.values(state.buses).filter((b) => b.lineId === l.id);
    const inDepotBusCount = lineBusesAll.filter((b) => b.shiftState === 'in_depot').length;
    const activeBusCount = lineBusesAll.length - inDepotBusCount;
    return {
      id: l.id,
      companyId: l.companyId,
      ownerCompanyName: owner?.name,
      ownerCompanyColor: owner?.color,
      mode: l.mode,
      code: l.code,
      name: l.name,
      color: l.color,
      stopIds: [...l.stopIds],
      isLoop: l.isLoop,
      fareCents: l.fareCents,
      headwayHoldEnabled: l.headwayHoldEnabled,
      busCount: busCountByLine.get(l.id) ?? 0,
      totalLengthMeters: Math.round(l.totalLengthMeters),
      utilization: l.utilization,
      performance: {
        ...perf,
        headwayMin: Math.round(perf.headwayMin * 10) / 10,
      },
      issues: l.issues.map((iss) => ({ ...iss })),
      isBroken: l.isBroken,
      busLaneCostCents: busLaneUpgrade.costCents,
      avgTrafficDelayMin,
      schedule: l.schedule ? { ...l.schedule } : undefined,
      activeBusCount,
      inDepotBusCount,
    };
  });

  const depots: DepotHudInfo[] = Object.values(state.depots ?? {}).map((d) => {
    const capIdx = Math.max(0, Math.min(d.level - 1, DEPOT_CONFIG.capacityByLevel.length - 1));
    const capacity = DEPOT_CONFIG.capacityByLevel[capIdx] ?? 8;
    const parkedCount = Object.values(state.buses).filter(
      (b) => b.companyId === d.companyId && b.shiftState === 'in_depot' && (!b.depotId || b.depotId === d.id)
    ).length;
    const maintIdx = Math.max(
      0,
      Math.min(d.maintenanceLevel, DEPOT_CONFIG.maintenanceDiscountByLevel.length - 1)
    );
    const dispIdx = Math.max(
      0,
      Math.min(d.dispatchLevel, DEPOT_CONFIG.dispatchSpeedMultByLevel.length - 1)
    );
    const nextCapBase =
      d.level < DEPOT_CONFIG.capacityByLevel.length
        ? DEPOT_CONFIG.capacityUpgradeCostsCents[d.level - 1]
        : null;
    const nextMaintBase =
      d.maintenanceLevel < DEPOT_CONFIG.maintenanceDiscountByLevel.length - 1
        ? DEPOT_CONFIG.maintenanceUpgradeCostsCents[d.maintenanceLevel]
        : null;
    const nextDispBase =
      d.dispatchLevel < DEPOT_CONFIG.dispatchSpeedMultByLevel.length - 1
        ? DEPOT_CONFIG.dispatchUpgradeCostsCents[d.dispatchLevel]
        : null;
    return {
      id: d.id,
      companyId: d.companyId,
      name: d.name,
      x: d.x,
      y: d.y,
      buildingId: d.buildingId,
      footprint: d.footprint ? d.footprint.map((p) => ({ ...p })) : undefined,
      heightMeters: d.heightMeters,
      level: d.level,
      capacity,
      parkedCount,
      maintenanceLevel: d.maintenanceLevel,
      maintenanceDiscountPct: Math.round((DEPOT_CONFIG.maintenanceDiscountByLevel[maintIdx] ?? 0) * 100),
      dispatchLevel: d.dispatchLevel,
      dispatchSpeedMult: DEPOT_CONFIG.dispatchSpeedMultByLevel[dispIdx] ?? 1.0,
      nextCapacityCostCents:
        nextCapBase !== null ? scaleCapexCents(nextCapBase, state.city.difficulty) : null,
      nextMaintenanceCostCents:
        nextMaintBase !== null ? scaleCapexCents(nextMaintBase, state.city.difficulty) : null,
      nextDispatchCostCents:
        nextDispBase !== null ? scaleCapexCents(nextDispBase, state.city.difficulty) : null,
    };
  });

  const competitors: CompetitorHudInfo[] = Object.values(state.companies)
    .map((c) => ({
      id: c.id,
      name: c.name,
      color: c.color,
      cashCents: c.cashCents,
      operatingSurplusCents: c.operatingSurplusCents,
      starRating: c.starRating,
      satisfaction: Math.round(c.satisfaction),
      totalPassengersCarried: c.totalPassengersCarried,
      lineCount: Object.values(state.lines).filter((l) => l.companyId === c.id).length,
      busCount: Object.values(state.buses).filter((b) => b.companyId === c.id).length,
      stopCount: Object.values(state.stops).filter((s) => s.companyId === c.id).length,
    }))
    .sort(
      (a, b) =>
        b.totalPassengersCarried - a.totalPassengersCarried || b.cashCents - a.cashCents
    );

  const { milestones } = evaluateCompanyMilestones(state, company, false);
  const unlockableNeighbors = getUnlockableNeighbors(state, company.id);

  return {
    cityName: state.city.name,
    district: state.city.district,
    difficulty: state.city.difficulty ?? 'normal',
    tileCount: tiles.length,
    buildingCount,
    sourceLabel: mvtCount > 0 ? 'MVT OSM' : 'Генерация',
    day: state.day,
    simTimeSec: state.simTimeSec,
    timeOfDayLabel: `${hh}:${mm}`,
    demandMultiplier: Math.round(demandCurve.total * 100) / 100,
    rushHourLevel: Math.round(rushHourTrafficCurve(state.simTimeSec) * 100) / 100,
    speed: state.speed,
    hideCompetitorAnalytics: Boolean(state.hideCompetitorAnalytics),
    companyId: company.id,
    companyName: company.name,
    companyColor: company.color,
    cashCents: company.cashCents,
    operatingSurplusCents: company.operatingSurplusCents,
    operatingPerHourCents: company.operatingPerHourCents,
    satisfaction: Math.round(company.satisfaction),
    starRating: company.starRating,
    totalPassengersCarried: company.totalPassengersCarried,
    totalWaiting,
    stops,
    lines,
    buses,
    depots,
    competitors,
    loans: company.loans.map((l) => ({ ...l })),
    todayLedger: { ...company.todayLedger },
    ledgerHistory: company.ledgerHistory.map((d) => ({ ...d })),
    hourlyHistory: (company.hourlyHistory ?? []).map((h) => ({ ...h })),
    milestones,
    contracts: (company.contracts ?? []).map((c) => ({ ...c })),
    crisisGrantAvailable: isCrisisGrantAvailable(company, state.city.difficulty),
    activeEvents: state.activeEvents.map((e) => ({ ...e })),
    unlockableNeighbors,
    unlockedTileKeys: [...company.unlockedTileKeys],
    nextTileBaseCostCents: computeTileUnlockCostCents(
      tiles.length,
      'preview',
      1.0,
      state.city.difficulty
    ),
  };
}

export function serializeWorld(
  state: WorldState,
  rng: SeededRng,
  activeCompanyId: string
): SerializedSaveData {
  const companies: SerializedSaveData['companies'] = {};
  for (const [cid, c] of Object.entries(state.companies)) {
    const linePerformance: Record<string, ReturnType<typeof createEmptyLinePerformance>> = {};
    for (const [lid, perf] of Object.entries(c.linePerformance)) {
      linePerformance[lid] = {
        ...perf,
        hourlyHistory: Array.isArray(perf.hourlyHistory)
          ? perf.hourlyHistory.map((pt) => ({ ...pt }))
          : [],
      };
    }
    companies[cid] = {
      id: c.id,
      name: c.name,
      color: c.color,
      cashCents: c.cashCents,
      unlockedTileKeys: [...c.unlockedTileKeys],
      loans: c.loans.map((l) => ({ ...l })),
      ledgerHistory: c.ledgerHistory.map((d) => ({ ...d })),
      todayLedger: { ...c.todayLedger },
      completedMilestones: [...c.completedMilestones],
      starRating: c.starRating,
      satisfaction: c.satisfaction,
      totalPassengersCarried: c.totalPassengersCarried,
      totalPassengersAbandoned: c.totalPassengersAbandoned,
      operatingSurplusCents: c.operatingSurplusCents,
      operatingPerHourCents: c.operatingPerHourCents,
      linePerformance,
      contracts: (c.contracts ?? []).map((ct) => ({ ...ct })),
      contractSlotCooldowns: Array.isArray(c.contractSlotCooldowns)
        ? [...c.contractSlotCooldowns]
        : undefined,
      completedContractCount: c.completedContractCount ?? 0,
      contractBonusStars: c.contractBonusStars ?? 0,
      crisisGrantUsed: Boolean(c.crisisGrantUsed),
      hourlyHistory: Array.isArray(c.hourlyHistory)
        ? c.hourlyHistory.map((h) => ({ ...h }))
        : [],
      lastRecordedSimHour: c.lastRecordedSimHour,
    };
  }

  const busLaneEdgeIds: string[] = [];
  for (const edge of Object.values(state.roadGraph.edges)) {
    if (edge.busLane) busLaneEdgeIds.push(edge.id);
  }

  return {
    version: 2,
    savedAtIso: new Date().toISOString(),
    activeCompanyId,
    city: { ...state.city },
    simTimeSec: state.simTimeSec,
    day: state.day,
    rngState: rng.getState(),
    nextSeq: state.nextSeq,
    unlockedTileKeys: Object.keys(state.tiles) as TileKey[],
    busLaneEdgeIds,
    depots: state.depots ? { ...state.depots } : undefined,
    companies,
    stops: Object.values(state.stops).map((s) => ({
      id: s.id,
      companyId: s.companyId,
      stopKind: s.stopKind,
      roadNodeId: s.roadNodeId,
      name: s.name,
      x: s.x,
      y: s.y,
      tileKey: s.tileKey,
      curbX: s.curbX,
      curbY: s.curbY,
      headingRad: s.headingRad,
      pairedStopId: s.pairedStopId,
      todayBoardings: s.todayBoardings,
      todayAlightings: s.todayAlightings,
      totalBoardings: s.totalBoardings,
      totalAbandoned: s.totalAbandoned,
    })),
    lines: Object.values(state.lines).map((l) => ({
      id: l.id,
      companyId: l.companyId,
      mode: l.mode,
      code: l.code,
      name: l.name,
      color: l.color,
      stopIds: [...l.stopIds],
      isLoop: l.isLoop,
      fareCents: l.fareCents,
      headwayHoldEnabled: l.headwayHoldEnabled,
      utilization: l.utilization,
      activeSinceSimSec: l.activeSinceSimSec,
      schedule: l.schedule ? { ...l.schedule } : undefined,
    })),
    buses: Object.values(state.buses).map((b) => ({
      id: b.id,
      companyId: b.companyId,
      modelId: b.modelId,
      lineId: b.lineId,
      odometerMeters: b.odometerMeters,
      direction: b.direction,
      legIndex: b.legIndex,
      distanceOnLeg: b.distanceOnLeg,
      todayRevenueCents: b.todayRevenueCents,
      todayFuelCents: b.todayFuelCents,
      todayUpkeepCents: b.todayUpkeepCents,
      todayBoardings: b.todayBoardings,
    })),
  };
}

export function loadSerializedWorld(
  save: SerializedSaveData,
  loadedTiles: NormalizedTileData[],
  rng: SeededRng,
  finance: FinanceManager,
  router: TransitRouter
): WorldState {
  finance.reset();
  const tileMap: Record<TileKey, NormalizedTileData> = {};
  for (const t of loadedTiles) {
    tileMap[t.tileKey] = t;
  }

  const roadGraph = buildStitchedRoadGraph(loadedTiles, {
    ignoreOneWay: save.city.ignoreOneWay,
  });
  const demandCells = buildDemandCells(loadedTiles);
  computeRoadGraphTrafficLoads(roadGraph, demandCells);
  if (Array.isArray(save.busLaneEdgeIds)) {
    for (const eid of save.busLaneEdgeIds) {
      const e = roadGraph.edges[eid];
      if (e) e.busLane = true;
    }
  }
  rng.setState(save.rngState);

  const normalizeLedger = (l: CompanyState['todayLedger']): CompanyState['todayLedger'] => ({
    ...l,
    subsidyRevenueCents: l.subsidyRevenueCents ?? 0,
    totalPaxKm: l.totalPaxKm ?? 0,
    totalDrivenKm: l.totalDrivenKm ?? 0,
    seatKmDelivered: l.seatKmDelivered ?? 0,
    drivenPaxKm: l.drivenPaxKm ?? 0,
  });

  const companies: Record<string, CompanyState> = {};
  for (const [cid, c] of Object.entries(save.companies)) {
    const restoredPerf: CompanyState['linePerformance'] = {};
    if (c.linePerformance) {
      for (const [lid, perf] of Object.entries(c.linePerformance)) {
        restoredPerf[lid] = {
          ...perf,
          todaySubsidyCents: perf.todaySubsidyCents ?? 0,
          todayPaxKm: perf.todayPaxKm ?? 0,
          hourlyHistory: Array.isArray(perf.hourlyHistory)
            ? perf.hourlyHistory.map((pt) => ({ ...pt }))
            : [],
        };
      }
    }
    companies[cid] = {
      ...c,
      todayLedger: normalizeLedger(c.todayLedger),
      ledgerHistory: Array.isArray(c.ledgerHistory) ? c.ledgerHistory.map(normalizeLedger) : [],
      linePerformance: restoredPerf,
      contracts: Array.isArray(c.contracts) ? c.contracts.map((ct) => ({ ...ct })) : [],
      contractSlotCooldowns: Array.isArray(c.contractSlotCooldowns)
        ? [...c.contractSlotCooldowns]
        : [],
      completedContractCount: c.completedContractCount ?? 0,
      contractBonusStars: c.contractBonusStars ?? 0,
      crisisGrantUsed: Boolean(c.crisisGrantUsed),
      hourlyHistory: Array.isArray(c.hourlyHistory)
        ? c.hourlyHistory.map((h) => ({ ...h }))
        : [],
      lastRecordedSimHour: typeof c.lastRecordedSimHour === 'number' ? c.lastRecordedSimHour : undefined,
    };
  }

  const stops: Record<string, StopState> = {};
  for (const st of save.stops) {
    const stopKind: StopKind = st.stopKind ?? 'bus';
    let node = roadGraph.nodes[st.roadNodeId];
    if (!node && st.x !== undefined && st.y !== undefined) {
      const proj = projectPointToRoadGraph(roadGraph, st.x, st.y, 60, false);
      if (proj) {
        const nid =
          proj.nearNodeId ??
          splitRoadEdgeAtPoint(roadGraph, proj.edgeId, proj.snapX, proj.snapY, proj.distAlongEdge);
        if (nid) node = roadGraph.nodes[nid];
      }
    }
    if (!node) continue;
    const placement = computeNodeLanePlacement(roadGraph, node.id, st.curbX, st.curbY);
    stops[st.id] = {
      id: st.id,
      companyId: st.companyId,
      stopKind,
      roadNodeId: node.id,
      name: st.name,
      x: node.x,
      y: node.y,
      curbX: st.curbX ?? placement.curbX,
      curbY: st.curbY ?? placement.curbY,
      headingRad: st.headingRad ?? placement.headingRad,
      pairedStopId: st.pairedStopId,
      tileKey: st.tileKey,
      waiting: [],
      capacity: STOP_MAX_QUEUE,
      todayBoardings: st.todayBoardings ?? 0,
      todayAlightings: st.todayAlightings ?? 0,
      totalBoardings: st.totalBoardings,
      totalAbandoned: st.totalAbandoned,
      lastDepartureByLine: {},
    };
  }

  // Re-apply saved busLaneEdgeIds after stop-induced edge splits so split IDs (e.g. e_12_a) also restore
  if (Array.isArray(save.busLaneEdgeIds)) {
    for (const eid of save.busLaneEdgeIds) {
      const e = roadGraph.edges[eid];
      if (e) e.busLane = true;
    }
  }

  const state: WorldState = {
    city: save.city,
    simTimeSec: save.simTimeSec,
    day: save.day,
    speed: 1,
    allowInterCompanyTransfers: true,
    tiles: tileMap,
    roadGraph,
    demandCells,
    stops,
    lines: {},
    buses: {},
    depots: save.depots ? { ...save.depots } : {},
    companies,
    activeEvents: [],
    reservoirs: {},
    rngState: save.rngState,
    nextSeq: save.nextSeq,
  };

  for (const l of save.lines) {
    const validStops = l.stopIds.filter((sid) => Boolean(state.stops[sid]));
    const migratedFareCents =
      !Number.isFinite(l.fareCents) || l.fareCents > ECONOMY_CONFIG.maxFareCents
        ? DEFAULT_FARE_CENTS
        : Math.max(ECONOMY_CONFIG.minFareCents, Math.round(l.fareCents));
    const line: TransitLineState = {
      ...l,
      fareCents: migratedFareCents,
      mode: l.mode ?? 'bus',
      stopIds: validStops,
      legs: [],
      returnLegs: [],
      totalLengthMeters: 0,
      issues: [],
      isBroken: false,
    };
    recomputeLineGeometry(state, line);
    if (line.mode === 'tram') {
      for (const leg of [...line.legs, ...line.returnLegs]) {
        for (const eid of leg.edgeIds) {
          const e = state.roadGraph.edges[eid];
          if (e) e.tramTrack = true;
        }
      }
    }
    state.lines[l.id] = line;
    const comp = state.companies[l.companyId];
    if (comp && !comp.linePerformance[l.id]) {
      comp.linePerformance[l.id] = createEmptyLinePerformance(l.id);
    }
  }

  const legacySpreadIdxByLine = new Map<string, number>();
  for (const b of save.buses) {
    const line = state.lines[b.lineId];
    if (!line) continue;

    let direction: 1 | -1 =
      b.direction === -1 && !line.isLoop && line.returnLegs.length > 0 ? -1 : 1;
    const activeLegs =
      direction === 1 || line.isLoop || line.returnLegs.length === 0
        ? line.legs
        : line.returnLegs;

    let legIndex = 0;
    let distanceOnLeg = 0;
    let pose: { x: number; y: number; angle: number };

    if (activeLegs.length > 0) {
      if (b.legIndex !== undefined && Number.isFinite(b.legIndex)) {
        legIndex = Math.max(0, Math.min(activeLegs.length - 1, Math.floor(b.legIndex)));
        const leg = activeLegs[legIndex];
        distanceOnLeg =
          b.distanceOnLeg !== undefined && Number.isFinite(b.distanceOnLeg)
            ? Math.max(0, Math.min(leg.lengthMeters, b.distanceOnLeg))
            : 0;
        pose = samplePolyline(leg.polyline, distanceOnLeg);
      } else {
        const seq = legacySpreadIdxByLine.get(line.id) ?? 0;
        legacySpreadIdxByLine.set(line.id, seq + 1);
        legIndex = seq % activeLegs.length;
        const leg = activeLegs[legIndex];
        distanceOnLeg = Math.min(
          leg.lengthMeters * 0.4,
          (seq * 45) % Math.max(1, leg.lengthMeters)
        );
        pose = samplePolyline(leg.polyline, distanceOnLeg);
      }
    } else {
      direction = 1;
      const firstStop = line.stopIds[0] ? state.stops[line.stopIds[0]] : undefined;
      pose = firstStop
        ? { x: firstStop.x, y: firstStop.y, angle: firstStop.headingRad }
        : { x: 0, y: 0, angle: 0 };
    }

    state.buses[b.id] = {
      id: b.id,
      companyId: b.companyId,
      modelId: b.modelId,
      lineId: b.lineId,
      direction,
      legIndex,
      distanceOnLeg,
      x: pose.x,
      y: pose.y,
      angle: pose.angle,
      speedMps: 0,
      dwellRemainingSec: activeLegs.length > 0 && distanceOnLeg === 0 ? 1 : 0,
      holdingForHeadway: false,
      passengers: [],
      odometerMeters: b.odometerMeters,
      occupancySamples: 0,
      occupancySum: 0,
      todayRevenueCents: b.todayRevenueCents ?? 0,
      todayFuelCents: b.todayFuelCents ?? 0,
      todayUpkeepCents: b.todayUpkeepCents ?? 0,
      todayBoardings: b.todayBoardings ?? 0,
    };
  }

  assignDemandCellsToStops(state);
  router.invalidate();
  finance.syncHourlyBaselines(state);
  return state;
}
