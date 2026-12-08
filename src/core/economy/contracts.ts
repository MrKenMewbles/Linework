import {
  CONTRACT_CONFIG,
  getDifficultyPreset,
  type CityContract,
  type CityContractType,
  type CompanyState,
  type VisualEvent,
  type WorldState,
} from '../state';
import type { FinanceManager } from './finance';
import type { SeededRng } from '../sim/prng';
import type { TransitRouter } from '../sim/transitGraph';
import { STOP_CATCHMENT_RADIUS_M } from '../sim/demand';
import { getUnlockableNeighbors } from '../sim/serialization';

const MAX_ACTIVE_CONTRACTS = CONTRACT_CONFIG.maxActiveContracts;
/** Cooldown (12 in-game hours) before a completed contract slot spawns a replacement */
export const CONTRACT_REPLENISH_COOLDOWN_SIM_SEC = CONTRACT_CONFIG.replenishCooldownSimSec;

function scaleContractReward(baseCents: number, state: WorldState): number {
  const mult = getDifficultyPreset(state.city.difficulty).contractRewardMult;
  return Math.max(5_000, Math.round((baseCents * mult) / 5_000) * 5_000);
}

interface NamedAnchor {
  name: string;
  x: number;
  y: number;
  weight: number;
}

function collectCityAnchors(state: WorldState): NamedAnchor[] {
  const byName = new Map<string, NamedAnchor>();
  for (const tile of Object.values(state.tiles)) {
    for (const poi of tile.pois) {
      const rawName = poi.name?.trim();
      if (!rawName || rawName.length < 2) continue;
      const key = rawName.toLowerCase();
      const prev = byName.get(key);
      const w = poi.weight + (poi.kind === 'station' || poi.kind === 'hospital' ? 4 : poi.kind === 'school' || poi.kind === 'culture' ? 2 : 0);
      if (!prev || w > prev.weight) {
        byName.set(key, { name: rawName, x: poi.x, y: poi.y, weight: w });
      }
    }
  }

  const anchors = Array.from(byName.values()).sort((a, b) => b.weight - a.weight);
  if (anchors.length >= 2) {
    return anchors.slice(0, 32);
  }

  // Fallback for synthetic or sparse OSM tiles without named POIs: use top demand cells
  const fallback: NamedAnchor[] = [...anchors];
  const sortedCells = [...state.demandCells].sort((a, b) => b.totalWeight - a.totalWeight);
  const labels = ['Центральная площадь', 'Деловой квартал', 'Северный район', 'Южный квартал', 'Восточный парк'];
  for (const cell of sortedCells) {
    if (fallback.length >= 5) break;
    if (fallback.some((a) => Math.hypot(a.x - cell.x, a.y - cell.y) < 380)) continue;
    fallback.push({
      name: cell.poiLabel || labels[fallback.length % labels.length],
      x: cell.x,
      y: cell.y,
      weight: cell.totalWeight,
    });
  }
  return fallback;
}

function computeCompanyCoveragePct(state: WorldState, companyId: string): number {
  if (state.demandCells.length === 0) return 0;
  const activeLineIds = new Set<string>();
  for (const bus of Object.values(state.buses)) {
    if (bus.companyId === companyId) activeLineIds.add(bus.lineId);
  }
  const activeStopIds = new Set<string>();
  for (const line of Object.values(state.lines)) {
    if (line.companyId === companyId && !line.isBroken && activeLineIds.has(line.id)) {
      for (const sid of line.stopIds) activeStopIds.add(sid);
    }
  }
  const activeStops = Array.from(activeStopIds)
    .map((id) => state.stops[id])
    .filter((s): s is NonNullable<typeof s> => Boolean(s));
  if (activeStops.length === 0) return 0;

  let totalWeight = 0;
  let coveredWeight = 0;
  for (const cell of state.demandCells) {
    totalWeight += cell.totalWeight;
    if (activeStops.some((st) => Math.hypot(st.x - cell.x, st.y - cell.y) <= STOP_CATCHMENT_RADIUS_M)) {
      coveredWeight += cell.totalWeight;
    }
  }
  return totalWeight > 0 ? Math.min(100, Math.round((coveredWeight / totalWeight) * 100)) : 0;
}

function findMostCongestedArterialPoint(state: WorldState): { x: number; y: number; streetName: string } {
  let bestLoad = -1;
  let bestX = 0;
  let bestY = 0;
  let streetName = 'Центральный проспект';
  for (const edge of Object.values(state.roadGraph.edges)) {
    if (edge.roadClass === 'tram' || edge.busLane) continue;
    const load = edge.baseTrafficLoad ?? 0;
    if (load > bestLoad && edge.points.length >= 2) {
      bestLoad = load;
      const mid = edge.points[Math.floor(edge.points.length / 2)];
      bestX = mid.x;
      bestY = mid.y;
      if (edge.name) streetName = edge.name;
    }
  }
  return { x: bestX, y: bestY, streetName };
}

function isPoiPairConnected(
  state: WorldState,
  companyId: string,
  router: TransitRouter,
  ax: number,
  ay: number,
  bx: number,
  by: number
): boolean {
  const companyStops = Object.values(state.stops).filter((s) => s.companyId === companyId);
  const nearA = companyStops.filter((s) => Math.hypot(s.x - ax, s.y - ay) <= STOP_CATCHMENT_RADIUS_M);
  const nearB = companyStops.filter((s) => Math.hypot(s.x - bx, s.y - by) <= STOP_CATCHMENT_RADIUS_M);
  if (nearA.length === 0 || nearB.length === 0) return false;

  for (const sa of nearA) {
    for (const sb of nearB) {
      if (sa.id === sb.id) continue;
      const route = router.findRoute(state, sa.id, sb.id, true, companyId);
      if (route && route.reachable && !route.walkOnly && route.transfers <= 1) {
        return true;
      }
    }
  }
  return false;
}

function getBestAntiTrafficLinePax(state: WorldState, companyId: string): number {
  let best = 0;
  for (const line of Object.values(state.lines)) {
    if (line.companyId !== companyId || line.isBroken) continue;
    const allLegs = line.isLoop ? line.legs : [...line.legs, ...line.returnLegs];
    const hasAntiTraffic =
      line.mode === 'tram' ||
      allLegs.some((leg) =>
        leg.edgeIds.some((eid) => Boolean(state.roadGraph.edges[eid]?.busLane))
      );
    if (!hasAntiTraffic) continue;
    const perf = state.companies[companyId]?.linePerformance[line.id];
    const riders = Math.max(perf?.todayBoardings ?? 0, perf?.lastDayBoardings ?? 0);
    if (riders > best) best = riders;
  }
  return best;
}

function generateContractOfType(
  type: CityContractType,
  state: WorldState,
  company: CompanyState,
  rng: SeededRng,
  nextId: (prefix?: string) => string
): CityContract | null {
  const scale = 1 + Math.min(2.5, company.completedContractCount * 0.35);

  if (type === 'poi_link') {
    const anchors = collectCityAnchors(state);
    if (anchors.length < 2) return null;

    // Pick a deterministic well-separated pair of real OSM POIs
    const pairs: Array<{ a: NamedAnchor; b: NamedAnchor; dist: number }> = [];
    for (let i = 0; i < Math.min(anchors.length, 16); i++) {
      for (let j = i + 1; j < Math.min(anchors.length, 16); j++) {
        const d = Math.hypot(anchors[i].x - anchors[j].x, anchors[i].y - anchors[j].y);
        if (d >= CONTRACT_CONFIG.poiLinkMinDistMeters) {
          pairs.push({ a: anchors[i], b: anchors[j], dist: d });
        }
      }
    }
    const chosen =
      pairs.length > 0
        ? pairs[rng.int(0, Math.min(pairs.length - 1, 7))]
        : { a: anchors[0], b: anchors[1], dist: Math.hypot(anchors[0].x - anchors[1].x, anchors[0].y - anchors[1].y) };

    const paxTarget = Math.round((CONTRACT_CONFIG.poiLinkBasePax * scale) / 10) * 10;
    const baseReward = Math.min(
      CONTRACT_CONFIG.poiLinkMaxRewardCents,
      Math.round((CONTRACT_CONFIG.poiLinkBaseRewardCents + Math.min(80_000, chosen.dist * 55)) / 5_000) * 5_000
    );
    const rewardCash = scaleContractReward(baseReward, state);

    return {
      id: nextId('ctr'),
      type: 'poi_link',
      title: `Связать: ${chosen.a.name} ↔ ${chosen.b.name}`,
      description: `Соедините оба объекта (≤ 1 пересадки) и перевезите ${paxTarget} пасс.`,
      rewardCashCents: rewardCash,
      rewardStars: 1,
      progressCurrent: 0,
      progressTarget: paxTarget,
      unitLabel: 'пасс.',
      createdDay: state.day,
      expiresDay: state.day + CONTRACT_CONFIG.poiLinkDurationDays,
      focusX: chosen.a.x,
      focusY: chosen.a.y,
      targetX: chosen.b.x,
      targetY: chosen.b.y,
      poiAName: chosen.a.name,
      poiBName: chosen.b.name,
      baselinePassengers: company.totalPassengersCarried,
    };
  }

  if (type === 'rush_hour') {
    const paxTarget = Math.round((CONTRACT_CONFIG.rushHourBasePax * scale) / 10) * 10;
    const center = state.roadGraph.worldBounds;
    return {
      id: nextId('ctr'),
      type: 'rush_hour',
      title: 'Выдержать час пик',
      description: `Удержите рейтинг ≥ ${CONTRACT_CONFIG.rushHourMinSatisfaction}% и перевезите ещё ${paxTarget} пасс.`,
      rewardCashCents: scaleContractReward(CONTRACT_CONFIG.rushHourRewardCents, state),
      rewardStars: 0,
      progressCurrent: 0,
      progressTarget: paxTarget,
      unitLabel: 'пасс.',
      createdDay: state.day,
      expiresDay: state.day + CONTRACT_CONFIG.rushHourDurationDays,
      focusX: (center.minX + center.maxX) * 0.5,
      focusY: (center.minY + center.maxY) * 0.5,
      minSatisfaction: CONTRACT_CONFIG.rushHourMinSatisfaction,
      baselinePassengers: company.totalPassengersCarried,
    };
  }

  if (type === 'beat_traffic') {
    const art = findMostCongestedArterialPoint(state);
    const currentBest = getBestAntiTrafficLinePax(state, company.id);
    const paxTarget = Math.max(
      Math.round((CONTRACT_CONFIG.beatTrafficBasePax * scale) / 10) * 10,
      Math.ceil((currentBest + 180) / 10) * 10
    );
    return {
      id: nextId('ctr'),
      type: 'beat_traffic',
      title: `Победить пробки: ${art.streetName}`,
      description: `Запустите трамвай или выделенную полосу и достигните ${paxTarget} пасс./день на такой линии.`,
      rewardCashCents: scaleContractReward(CONTRACT_CONFIG.beatTrafficRewardCents, state),
      rewardStars: 0,
      progressCurrent: Math.min(paxTarget, currentBest),
      progressTarget: paxTarget,
      unitLabel: 'пасс./д',
      createdDay: state.day,
      expiresDay: state.day + CONTRACT_CONFIG.beatTrafficDurationDays,
      focusX: art.x,
      focusY: art.y,
    };
  }

  // expansion
  const currentCov = computeCompanyCoveragePct(state, company.id);
  const targetCov = Math.min(82, Math.max(35, currentCov + 12));
  const neighbors = getUnlockableNeighbors(state, company.id);
  const targetNeighbor = neighbors.length > 0 ? neighbors[rng.int(0, neighbors.length - 1)] : null;
  const fx = targetNeighbor
    ? (targetNeighbor.boundsMeters.minX + targetNeighbor.boundsMeters.maxX) * 0.5
    : 0;
  const fy = targetNeighbor
    ? (targetNeighbor.boundsMeters.minY + targetNeighbor.boundsMeters.maxY) * 0.5
    : 0;

  return {
    id: nextId('ctr'),
    type: 'expansion',
    title: 'Новые горизонты района',
    description: `Откройте новый сектор города и доведите охват сети до ${targetCov}%.`,
    rewardCashCents: scaleContractReward(CONTRACT_CONFIG.expansionRewardCents, state),
    rewardStars: 1,
    progressCurrent: currentCov,
    progressTarget: targetCov,
    unitLabel: '%',
    createdDay: state.day,
    expiresDay: state.day + CONTRACT_CONFIG.expansionDurationDays,
    focusX: fx,
    focusY: fy,
    targetCoveragePct: targetCov,
    baselineTiles: company.unlockedTileKeys.length,
  };
}

/**
 * Ensures a company always has up to 3 active, non-duplicate municipal contracts generated from real OSM POIs.
 */
export function ensureActiveContracts(
  state: WorldState,
  company: CompanyState,
  rng: SeededRng,
  nextId: (prefix?: string) => string
): void {
  if (!Array.isArray(company.contracts)) {
    company.contracts = [];
  }
  company.contractSlotCooldowns = (company.contractSlotCooldowns ?? []).filter(
    (readyAtSec) => state.simTimeSec < readyAtSec
  );
  const maxAllowedNow = Math.max(
    0,
    MAX_ACTIVE_CONTRACTS - company.contractSlotCooldowns.length
  );
  const typeOrder: CityContractType[] = ['poi_link', 'rush_hour', 'beat_traffic', 'expansion'];
  let guard = 0;
  while (company.contracts.length < maxAllowedNow && guard < 8) {
    guard += 1;
    const existingTypes = new Set(company.contracts.map((c) => c.type));
    const missing = typeOrder.filter((t) => !existingTypes.has(t));
    if (missing.length === 0) break;
    let added = false;
    for (const pick of missing) {
      const created = generateContractOfType(pick, state, company, rng, nextId);
      if (created) {
        company.contracts.push(created);
        added = true;
        break;
      }
    }
    if (!added) break;
  }
}

/**
 * Evaluates live progress, pays out cash + star bonuses on completion, expires overdue contracts,
 * and replenishes active municipal contracts up to 3.
 */
export function evaluateCompanyContracts(
  state: WorldState,
  company: CompanyState,
  router: TransitRouter,
  finance: FinanceManager,
  rng: SeededRng,
  nextId: (prefix?: string) => string
): VisualEvent[] {
  ensureActiveContracts(state, company, rng, nextId);
  const events: VisualEvent[] = [];
  const remaining: CityContract[] = [];

  for (const c of company.contracts) {
    let completed = false;

    if (c.type === 'poi_link') {
      const linked =
        c.targetX !== undefined &&
        c.targetY !== undefined &&
        isPoiPairConnected(state, company.id, router, c.focusX, c.focusY, c.targetX, c.targetY);
      const deltaPax = Math.max(0, company.totalPassengersCarried - (c.baselinePassengers ?? 0));
      c.progressCurrent = linked ? Math.min(c.progressTarget, deltaPax) : 0;
      completed = linked && deltaPax >= c.progressTarget;
    } else if (c.type === 'rush_hour') {
      const deltaPax = Math.max(0, company.totalPassengersCarried - (c.baselinePassengers ?? 0));
      const satOk = company.satisfaction >= (c.minSatisfaction ?? 80);
      c.progressCurrent = Math.min(c.progressTarget, deltaPax);
      completed = satOk && deltaPax >= c.progressTarget;
    } else if (c.type === 'beat_traffic') {
      const bestAntiTrafficPax = getBestAntiTrafficLinePax(state, company.id);
      c.progressCurrent = Math.min(c.progressTarget, bestAntiTrafficPax);
      completed = bestAntiTrafficPax >= c.progressTarget;
    } else if (c.type === 'expansion') {
      const cov = computeCompanyCoveragePct(state, company.id);
      const unlockedNew = company.unlockedTileKeys.length > (c.baselineTiles ?? 1);
      c.progressCurrent = cov;
      completed = unlockedNew && cov >= (c.targetCoveragePct ?? c.progressTarget);
    }

    if (completed) {
      finance.recordTransaction(company, 'eventBonus', c.rewardCashCents);
      company.completedContractCount = (company.completedContractCount ?? 0) + 1;
      if (!Array.isArray(company.contractSlotCooldowns)) {
        company.contractSlotCooldowns = [];
      }
      company.contractSlotCooldowns.push(state.simTimeSec + CONTRACT_REPLENISH_COOLDOWN_SIM_SEC);
      if (c.rewardStars > 0) {
        company.contractBonusStars = (company.contractBonusStars ?? 0) + c.rewardStars;
        company.starRating = Math.min(
          5,
          1 + company.completedMilestones.length + company.contractBonusStars
        );
      }
      events.push({
        id: nextId('ctr_ev'),
        kind: 'contract',
        companyId: company.id,
        x: c.focusX,
        y: c.focusY,
        color: '#10b981',
        revenueCents: c.rewardCashCents,
        text: `Контракт выполнен: ${c.title} (+€${Math.round(c.rewardCashCents / 100)}${c.rewardStars > 0 ? ` +${c.rewardStars}★` : ''})`,
      });
    } else if (state.day <= c.expiresDay) {
      remaining.push(c);
    }
  }

  company.contracts = remaining;
  ensureActiveContracts(state, company, rng, nextId);
  return events;
}
