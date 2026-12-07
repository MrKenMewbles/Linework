import {
  BUS_MODELS,
  type BusState,
  type LineLeg,
  type StopPassenger,
  type TransitLineState,
  type VisualEvent,
  type WorldState,
} from '../state';
import { samplePolyline } from '../map/roadGraph';
import type { FinanceManager } from '../economy/finance';
import type { TransitRouter } from './transitGraph';
import { STOP_MAX_QUEUE } from './passengers';

function getActiveLegs(line: TransitLineState, direction: 1 | -1): LineLeg[] {
  if (direction === 1 || line.isLoop || line.returnLegs.length === 0) {
    return line.legs;
  }
  return line.returnLegs;
}

function getBusSpeedMultiplierAt(state: WorldState, x: number, y: number): number {
  let mult = 1.0;
  for (const ev of state.activeEvents) {
    if (ev.type === 'rain') {
      mult *= ev.speedMultiplier;
    } else if (ev.type === 'roadwork') {
      const d = Math.hypot(x - ev.x, y - ev.y);
      if (d <= ev.radiusMeters) {
        mult *= ev.speedMultiplier;
      }
    }
  }
  return mult;
}

function getEventBonusFareAt(state: WorldState, stopId: string): number {
  for (const ev of state.activeEvents) {
    if (ev.type === 'concert' && ev.affectedStopIds.includes(stopId)) {
      return ev.bonusFareCents;
    }
  }
  return 0;
}

/**
 * Advances all buses along smoothed road polylines, handles realistic passenger boarding/alighting/transfers,
 * per-km fuel costs, headway recording, and optional anti-bunching spacing hold.
 */
/**
 * Decouples visual street travel speed from macro 24h clock speed:
 * at 1x (10 sim-sec/real-sec), a city bus cruises ~28 m/real-sec (~11s per 300m block)
 * while maintaining realistic in-game headways (~6-10 min on a 1 km line with 1 bus).
 */
const BUS_PHYSICAL_TIME_SCALE = 0.34;
const BUS_DWELL_TIME_SCALE = 0.42;

export function stepBuses(
  state: WorldState,
  dtSimSec: number,
  router: TransitRouter,
  finance: FinanceManager,
  nextId: () => string,
  emitVisualEvent: (ev: VisualEvent) => void
): void {
  const dtMoveSec = dtSimSec * BUS_PHYSICAL_TIME_SCALE;
  const dtDwellSec = dtSimSec * BUS_DWELL_TIME_SCALE;

  // Count buses per line for anti-bunching target headway
  const busesPerLine = new Map<string, number>();
  for (const bus of Object.values(state.buses)) {
    busesPerLine.set(bus.lineId, (busesPerLine.get(bus.lineId) ?? 0) + 1);
  }

  for (const bus of Object.values(state.buses)) {
    const line = state.lines[bus.lineId];
    if (!line || line.isBroken || line.legs.length === 0) {
      bus.speedMps = 0;
      continue;
    }
    const company = state.companies[bus.companyId];
    const spec = BUS_MODELS[bus.modelId];

    // Currently dwelling or holding at a stop
    if (bus.dwellRemainingSec > 0) {
      bus.dwellRemainingSec = Math.max(0, bus.dwellRemainingSec - dtDwellSec);
      bus.speedMps = 0;

      if (bus.dwellRemainingSec === 0) {
        // Optional anti-bunching headway hold if another bus on this line just departed too recently
        const legs = getActiveLegs(line, bus.direction);
        const leg = legs[bus.legIndex];
        const currentStop = leg ? state.stops[leg.fromStopId] : undefined;
        const lineBusCount = busesPerLine.get(line.id) ?? 1;

        if (line.headwayHoldEnabled && lineBusCount >= 2 && currentStop) {
          const cycleLength = line.isLoop ? line.totalLengthMeters : line.totalLengthMeters * 2;
          const targetHeadwaySec = Math.max(
            60,
            cycleLength / (9.2 * BUS_PHYSICAL_TIME_SCALE) / lineBusCount
          );
          const lastDep = currentStop.lastDepartureByLine[line.id] ?? -Infinity;
          const gapSec = state.simTimeSec - lastDep;
          if (gapSec < targetHeadwaySec * 0.55) {
            bus.holdingForHeadway = true;
            bus.dwellRemainingSec = Math.min(10, (targetHeadwaySec * 0.55 - gapSec) * BUS_DWELL_TIME_SCALE);
            continue;
          }
        }

        bus.holdingForHeadway = false;
        if (currentStop) {
          const prevDep = currentStop.lastDepartureByLine[line.id];
          if (prevDep !== undefined && company) {
            const actualHeadwayMin = Math.max(0.5, (state.simTimeSec - prevDep) / 60);
            const perf = finance.ensureLinePerf(company, line.id);
            const smoothed =
              perf.headwayMin === 0
                ? actualHeadwayMin
                : perf.headwayMin * 0.75 + actualHeadwayMin * 0.25;
            perf.headwayMin = Math.round(smoothed * 10) / 10;
          }
          currentStop.lastDepartureByLine[line.id] = state.simTimeSec;
        }
      }
      continue;
    }

    const legs = getActiveLegs(line, bus.direction);
    if (legs.length === 0) continue;
    if (bus.legIndex >= legs.length) bus.legIndex = 0;
    const leg = legs[bus.legIndex];

    const speedMult = getBusSpeedMultiplierAt(state, bus.x, bus.y);
    const cruiseMps = (spec.maxSpeedKmh / 3.6) * 0.72 * speedMult;
    bus.speedMps = cruiseMps;
    const stepDist = cruiseMps * dtMoveSec;
    bus.distanceOnLeg += stepDist;
    bus.odometerMeters += stepDist;

    // Fuel / energy cost per km driven (accumulated fractionally so 1x speed never drops sub-cent costs)
    if (company && stepDist > 0) {
      const fuelCents = (stepDist / 1000) * spec.perKmCostCents;
      if (fuelCents > 0) {
        bus.todayFuelCents += fuelCents;
        finance.recordFractionalTransaction(company, 'busFuel', fuelCents, line.id);
      }
    }

    if (bus.distanceOnLeg >= leg.lengthMeters) {
      // Record how many passengers this bus carried across the completed segment
      leg.todayRidersCarried = (leg.todayRidersCarried ?? 0) + bus.passengers.length;
      // Arrived at leg.toStopId
      const arrivedStopId = leg.toStopId;
      handleBusStopArrival(
        state,
        bus,
        line,
        arrivedStopId,
        router,
        finance,
        nextId,
        emitVisualEvent
      );

      // Advance to next leg (or reverse direction at terminal if non-loop)
      bus.distanceOnLeg = 0;
      if (bus.legIndex + 1 < legs.length) {
        bus.legIndex += 1;
      } else if (line.isLoop) {
        bus.legIndex = 0;
      } else {
        bus.direction = bus.direction === 1 ? -1 : 1;
        bus.legIndex = 0;
      }

      const nextLegs = getActiveLegs(line, bus.direction);
      const nextLeg = nextLegs[bus.legIndex];
      const laneOffset = line.mode === 'tram' ? 0 : 1.05;
      if (nextLeg && nextLeg.polyline.length > 0) {
        const pose = samplePolyline(nextLeg.polyline, 0);
        const rx = -Math.sin(pose.angle);
        const ry = Math.cos(pose.angle);
        bus.x = pose.x + rx * laneOffset;
        bus.y = pose.y + ry * laneOffset;
        bus.angle = pose.angle;
      }
    } else {
      const pose = samplePolyline(leg.polyline, bus.distanceOnLeg);
      const laneOffset = line.mode === 'tram' ? 0 : 1.05;
      const rx = -Math.sin(pose.angle);
      const ry = Math.cos(pose.angle);
      bus.x = pose.x + rx * laneOffset;
      bus.y = pose.y + ry * laneOffset;
      bus.angle = pose.angle;
    }
  }
}

function handleBusStopArrival(
  state: WorldState,
  bus: BusState,
  line: TransitLineState,
  stopId: string,
  router: TransitRouter,
  finance: FinanceManager,
  nextId: () => string,
  emitVisualEvent: (ev: VisualEvent) => void
): void {
  const stop = state.stops[stopId];
  if (!stop) return;
  const company = state.companies[bus.companyId];
  const spec = BUS_MODELS[bus.modelId];

  // 1. Alight passengers whose alightStopId === stopId
  let alightedCount = 0;
  const remainingOnBus = [];
  for (const pax of bus.passengers) {
    if (pax.alightStopId === stopId) {
      alightedCount += 1;
      // If passenger has not reached final destination yet, transfer them to next leg!
      if (pax.destinationStopId !== stopId && stop.waiting.length < STOP_MAX_QUEUE) {
        const nextRoute = router.findRoute(state, stopId, pax.destinationStopId);
        if (nextRoute && nextRoute.reachable) {
          const transferPax: StopPassenger = {
            id: nextId(),
            originStopId: stopId,
            destinationStopId: pax.destinationStopId,
            nextLineId: nextRoute.firstLineId,
            nextAlighStopId: nextRoute.firstAlightStopId,
            waitTimeSec: 0,
            maxPatienceSec: 1800,
            fareCents: nextRoute.firstFareCents,
            isTransfer: true,
          };
          stop.waiting.push(transferPax);
        }
      }
    } else {
      remainingOnBus.push(pax);
    }
  }
  bus.passengers = remainingOnBus;

  // 2. Board passengers waiting for this line
  let boardedCount = 0;
  let fareSumCents = 0;
  let bonusSumCents = 0;
  const bonusPerPax = getEventBonusFareAt(state, stopId);
  const stillWaiting: StopPassenger[] = [];

  for (const pax of stop.waiting) {
    if (pax.nextLineId === line.id && bus.passengers.length < spec.capacity) {
      bus.passengers.push({
        destinationStopId: pax.destinationStopId,
        alightStopId: pax.nextAlighStopId,
      });
      boardedCount += 1;
      // Each passenger pays their ticket once per trip (transfers between lines are included in the ticket)
      if (!pax.isTransfer) {
        fareSumCents += line.fareCents;
        if (bonusPerPax > 0) bonusSumCents += bonusPerPax;
      }
    } else {
      stillWaiting.push(pax);
    }
  }
  stop.waiting = stillWaiting;

  if (alightedCount > 0) {
    stop.todayAlightings += alightedCount;
  }

  if (boardedCount > 0) {
    stop.todayBoardings += boardedCount;
    stop.totalBoardings += boardedCount;
    bus.todayBoardings += boardedCount;
    bus.todayRevenueCents += fareSumCents + bonusSumCents;
    if (company) {
      company.totalPassengersCarried += boardedCount;
      company.todayLedger.passengersCarried += boardedCount;
      company.satisfaction = Math.min(100, company.satisfaction + boardedCount * 0.14);
      if (fareSumCents > 0) {
        finance.recordTransaction(company, 'fareRevenue', fareSumCents, line.id);
      }
      if (bonusSumCents > 0) {
        finance.recordTransaction(company, 'eventBonus', bonusSumCents, line.id);
      }
      const perf = finance.ensureLinePerf(company, line.id);
      perf.todayBoardings += boardedCount;
    }
  }

  // Always emit a crisp 3D popup event when passengers alight or board at a stop
  if (alightedCount > 0 || boardedCount > 0) {
    const revTotal = fareSumCents + bonusSumCents;
    const parts: string[] = [];
    if (alightedCount > 0) parts.push(`-${alightedCount}`);
    if (boardedCount > 0) parts.push(`+${boardedCount}`);
    if (revTotal > 0) parts.push(`+€${(revTotal / 100).toFixed(2)}`);
    emitVisualEvent({
      id: nextId(),
      kind: 'boarding',
      text: parts.join(' · '),
      x: stop.curbX,
      y: stop.curbY,
      color: line.color,
      alighted: alightedCount,
      boarded: boardedCount,
      revenueCents: revTotal,
    });
  }

  // Record occupancy sample for line analytics
  bus.occupancySamples += 1;
  bus.occupancySum += (bus.passengers.length / spec.capacity) * 100;
  if (company && bus.occupancySamples > 0) {
    const perf = finance.ensureLinePerf(company, line.id);
    const samplePct = (bus.passengers.length / spec.capacity) * 100;
    perf.avgOccupancyPct =
      perf.avgOccupancyPct === 0
        ? Math.round(samplePct)
        : Math.round(perf.avgOccupancyPct * 0.85 + samplePct * 0.15);
  }

  // Realistic dwell time formula: 3.0 + (alighted + boarded) * 0.45 sec
  bus.dwellRemainingSec = 3.0 + (alightedCount + boardedCount) * 0.45;
}
