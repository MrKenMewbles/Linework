import {
  computeFareDemandFactor,
  type StopPassenger,
  type WorldState,
} from '../state';
import type { FinanceManager } from '../economy/finance';
import {
  computePurposeAffinity,
  computeTransitModeShare,
  getTimeOfDayDemandMultiplier,
  type StopCatchmentProfile,
} from './demand';
import type { TransitRouter } from './transitGraph';
import type { SeededRng } from './prng';

export const STOP_MAX_QUEUE = 120;
const BASE_PATIENCE_SEC = 2200; // Matches physical bus headway scale (~36 sim min, ~2 min real-time at 1x)

/**
 * Generates passengers from urban demand cells using a purpose-segmented Gravity + Logit Mode-Split model
 * (Transit vs Walking vs Private Car) with fractional OD DemandReservoirs, routes them via TransitRouter,
 * and tracks queue patience & abandonment.
 */
export function stepPassengers(
  state: WorldState,
  dtSimSec: number,
  router: TransitRouter,
  finance: FinanceManager,
  rng: SeededRng,
  nextId: () => string
): void {
  const stops = Object.values(state.stops);
  if (stops.length < 2) return;

  const timeCurve = getTimeOfDayDemandMultiplier(state.simTimeSec);

  // Weather / global demand multiplier from active events (e.g. rain)
  let globalDemandMult = 1.0;
  for (const ev of state.activeEvents) {
    if (ev.type === 'rain') {
      globalDemandMult *= ev.demandMultiplier;
    }
  }

  // Identify stops currently served by at least one working line with active vehicles
  const activeLineIds = new Set<string>();
  for (const bus of Object.values(state.buses)) {
    activeLineIds.add(bus.lineId);
  }
  const activeStopIds = new Set<string>();
  for (const line of Object.values(state.lines)) {
    if (!line.isBroken && activeLineIds.has(line.id) && line.stopIds.length >= 2) {
      for (const sid of line.stopIds) activeStopIds.add(sid);
    }
  }
  if (activeStopIds.size < 2) return;

  const activeStops = stops.filter((s) => activeStopIds.has(s.id));

  // Distribute each 120m demand cell's (residential, work, leisure) profile proportionally
  // across active stops within 280m walking catchment without double-counting passengers.
  const CATCHMENT_R = 280;
  const stopProfiles = new Map<string, StopCatchmentProfile>();
  for (const st of activeStops) {
    stopProfiles.set(st.id, { res: 0, work: 0, fun: 0 });
  }

  let totalCityDestWeight = 0;

  for (const cell of state.demandCells) {
    const dstW =
      cell.workWeight * (0.7 + timeCurve.morningCommuteBias * 1.2) +
      cell.residentialWeight * (0.45 + timeCurve.eveningReturnBias * 1.15) +
      cell.funWeight * 0.8;
    totalCityDestWeight += dstW;

    let nearWeightSum = 0;
    const nearStops: Array<{ id: string; w: number }> = [];
    for (const st of activeStops) {
      const d = Math.hypot(st.x - cell.x, st.y - cell.y);
      if (d <= CATCHMENT_R) {
        const w = 1.25 - d / CATCHMENT_R; // 0.25 at edge -> 1.25 right at stop
        nearStops.push({ id: st.id, w });
        nearWeightSum += w;
      }
    }
    if (nearStops.length === 0) continue;

    for (const ns of nearStops) {
      const frac = ns.w / nearWeightSum;
      const prof = stopProfiles.get(ns.id)!;
      prof.res += cell.residentialWeight * frac;
      prof.work += cell.workWeight * frac;
      prof.fun += cell.funWeight * frac;
    }
  }

  // Ensure every active stop has a modest baseline even if placed on an open plaza
  for (const st of activeStops) {
    const prof = stopProfiles.get(st.id)!;
    const sum = prof.res + prof.work + prof.fun;
    if (sum < 4) {
      prof.res = Math.max(prof.res, 1.5);
      prof.work = Math.max(prof.work, 1.5);
      prof.fun = Math.max(prof.fun, 1.0);
    }
  }

  // Boost stops caught in active surge events (e.g., stadium/concert)
  const stopEventBonus = new Map<string, { demandMult: number; bonusFare: number }>();
  for (const ev of state.activeEvents) {
    if (ev.type === 'concert') {
      for (const sid of ev.affectedStopIds) {
        stopEventBonus.set(sid, {
          demandMult: ev.demandMultiplier,
          bonusFare: ev.bonusFareCents,
        });
      }
    }
  }

  // Realistic urban passenger arrival rate calibrated for purpose-segmented gravity + Logit mode split:
  //  - Short hops (<300m): mostly walk
  //  - 1-2 km frequent corridor: ~20-55 pax/hr per stop, ~60-130 pax/hr at busy hubs
  const rateScale = 0.00064 * timeCurve.total * globalDemandMult;
  const cityScale = Math.max(420, Math.min(1800, totalCityDestWeight * 0.16));

  for (const fromStop of activeStops) {
    if (fromStop.waiting.length >= STOP_MAX_QUEUE) continue;
    const fromProf = stopProfiles.get(fromStop.id)!;
    const oWeight =
      fromProf.res * (0.7 + timeCurve.morningCommuteBias * 1.1) +
      fromProf.work * (0.45 + timeCurve.eveningReturnBias * 1.15) +
      fromProf.fun * 0.6;
    const evBoost = stopEventBonus.get(fromStop.id);

    // Collect reachable destination stops scored by Purpose-Segmented Gravity x Logit Mode Split
    const reachableDests: Array<{
      toStopId: string;
      firstLineId: string;
      firstAlightStopId: string;
      effectiveWeight: number;
      modeShare: number;
    }> = [];
    let effectiveReachableDestWeight = 0;

    const normOrigin = Math.max(1, fromProf.res + fromProf.work + fromProf.fun);

    for (const toStop of activeStops) {
      if (fromStop.id === toStop.id) continue;
      const route = router.findRoute(state, fromStop.id, toStop.id);
      if (!route || !route.reachable) continue;

      const toProf = stopProfiles.get(toStop.id)!;
      const distMeters = Math.hypot(toStop.x - fromStop.x, toStop.y - fromStop.y);

      // 1. Purpose-matched directional gravity (Home->Work AM, Work->Home PM, Shop/Leisure)
      const purposePull = computePurposeAffinity(fromProf, toProf, timeCurve) / normOrigin;

      // 2. Logit mode-choice share comparing Transit vs Walking vs Private Car
      const modeShare = computeTransitModeShare(
        distMeters,
        route.totalTravelTimeSec,
        route.transfers,
        route.firstFareCents
      );

      const effectiveWeight = purposePull * modeShare;
      if (effectiveWeight <= 0.01) continue;

      reachableDests.push({
        toStopId: toStop.id,
        firstLineId: route.firstLineId,
        firstAlightStopId: route.firstAlightStopId,
        effectiveWeight,
        modeShare,
      });
      effectiveReachableDestWeight += effectiveWeight;
    }

    if (reachableDests.length === 0 || effectiveReachableDestWeight <= 0) continue;

    // Share of the unlocked city's destinations reachable via competitive transit from this stop
    const networkReachFactor = Math.min(
      1.0,
      Math.pow(effectiveReachableDestWeight / (effectiveReachableDestWeight + cityScale), 0.72)
    );
    // Concave hub scaling so dense downtown blocks stay realistic instead of spawning stadium crowds
    const effectiveOrigin = Math.min(115, Math.pow(Math.max(4, oWeight), 0.66));

    for (const dest of reachableDests) {
      const line = state.lines[dest.firstLineId];
      if (!line) continue;

      // Price elasticity complements Logit fare sensitivity at extreme ticket prices
      const priceFactor = computeFareDemandFactor(line.fareCents);
      const share = dest.effectiveWeight / effectiveReachableDestWeight;
      const destBoost = stopEventBonus.get(dest.toStopId)?.demandMult ?? 1.0;
      const originBoost = evBoost?.demandMult ?? 1.0;

      // Mode-quality lift: corridors where transit strongly beats cars (high modeShare) attract extra riders
      const modeQualityFactor = 0.55 + dest.modeShare * 0.85;

      const flowPerSec =
        effectiveOrigin *
        share *
        networkReachFactor *
        modeQualityFactor *
        rateScale *
        priceFactor *
        line.utilization *
        Math.max(originBoost, destBoost);

      const resKey = `${fromStop.id}>${dest.toStopId}`;
      let res = state.reservoirs[resKey];
      if (!res) {
        res = { fromStopId: fromStop.id, toStopId: dest.toStopId, accumulator: 0 };
        state.reservoirs[resKey] = res;
      }

      res.accumulator += flowPerSec * dtSimSec;
      while (res.accumulator >= 1.0 && fromStop.waiting.length < STOP_MAX_QUEUE) {
        res.accumulator -= 1.0;
        const p: StopPassenger = {
          id: nextId(),
          originStopId: fromStop.id,
          destinationStopId: dest.toStopId,
          nextLineId: dest.firstLineId,
          nextAlighStopId: dest.firstAlightStopId,
          waitTimeSec: 0,
          maxPatienceSec: BASE_PATIENCE_SEC * rng.range(0.85, 1.25),
          fareCents: line.fareCents,
          isTransfer: false,
        };
        fromStop.waiting.push(p);
      }
    }
  }

  // Advance waiting timers and handle abandonment smoothly (attributed to the line's operator in multiplayer)
  for (const stop of stops) {
    if (stop.waiting.length === 0) continue;
    const kept: StopPassenger[] = [];

    for (const pax of stop.waiting) {
      pax.waitTimeSec += dtSimSec;
      if (pax.waitTimeSec >= pax.maxPatienceSec) {
        stop.totalAbandoned += 1;
        const lineOwnerId = state.lines[pax.nextLineId]?.companyId ?? stop.companyId;
        const company = state.companies[lineOwnerId];
        if (company) {
          company.totalPassengersAbandoned += 1;
          company.todayLedger.passengersAbandoned += 1;
          company.satisfaction = Math.max(20, company.satisfaction - 0.35);
          const perf = finance.ensureLinePerf(company, pax.nextLineId);
          perf.todayAbandoned += 1;
        }
      } else {
        kept.push(pax);
      }
    }
    stop.waiting = kept;
  }
}
