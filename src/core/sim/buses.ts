import {
  BUS_DWELL_TIME_SCALE,
  BUS_MODELS,
  BUS_PHYSICAL_TIME_SCALE,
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
  const stop = state.stops[stopId];
  for (const ev of state.activeEvents) {
    if (ev.type !== 'concert') continue;
    if (
      ev.affectedStopIds.includes(stopId) ||
      (stop && Math.hypot(stop.x - ev.x, stop.y - ev.y) <= ev.radiusMeters)
    ) {
      return ev.bonusFareCents;
    }
  }
  return 0;
}

/**
 * Advances all buses along smoothed road polylines, handles realistic passenger boarding/alighting/transfers,
 * per-km fuel costs, headway recording, and optional anti-bunching spacing hold.
 */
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
        const depKey =
          line.isLoop || line.returnLegs.length === 0 ? line.id : `${line.id}:${bus.direction}`;

        if (line.headwayHoldEnabled && lineBusCount >= 2 && currentStop) {
          const cycleLength = line.isLoop ? line.totalLengthMeters : line.totalLengthMeters * 2;
          const targetHeadwaySec = Math.max(
            60,
            cycleLength / (9.2 * BUS_PHYSICAL_TIME_SCALE) / lineBusCount
          );
          const lastDep = currentStop.lastDepartureByLine[depKey] ?? -Infinity;
          const gapSec = state.simTimeSec - lastDep;
          if (gapSec < targetHeadwaySec * 0.55) {
            bus.holdingForHeadway = true;
            bus.dwellRemainingSec = Math.min(10, (targetHeadwaySec * 0.55 - gapSec) * BUS_DWELL_TIME_SCALE);
            continue;
          }
        }

        bus.holdingForHeadway = false;
        if (currentStop) {
          const prevDep = currentStop.lastDepartureByLine[depKey];
          if (prevDep !== undefined && company) {
            const actualHeadwayMin = Math.max(0.5, (state.simTimeSec - prevDep) / 60);
            const perf = finance.ensureLinePerf(company, line.id);
            const smoothed =
              perf.headwayMin === 0
                ? actualHeadwayMin
                : perf.headwayMin * 0.75 + actualHeadwayMin * 0.25;
            perf.headwayMin = Math.round(smoothed * 10) / 10;
          }
          currentStop.lastDepartureByLine[depKey] = state.simTimeSec;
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

  const lineStopSet = new Set(line.stopIds);

  // 1. Alight passengers whose alightStopId === stopId (or whose alight stop was removed during line editing)
  let alightedCount = 0;
  const remainingOnBus = [];
  const newlyTransferredHere: StopPassenger[] = [];
  for (const pax of bus.passengers) {
    if (pax.alightStopId === stopId || !lineStopSet.has(pax.alightStopId)) {
      alightedCount += 1;
      // If passenger has not reached final destination yet, route them to their next leg (including <=150m walk transfers)
      if (pax.destinationStopId !== stopId) {
        const nextRoute = router.findRoute(
          state,
          stopId,
          pax.destinationStopId,
          true,
          state.allowInterCompanyTransfers ? undefined : line.companyId
        );
        // If only a short walk remains (walkOnly), the passenger finishes on foot without queuing anywhere
        if (nextRoute && nextRoute.reachable && !nextRoute.walkOnly && nextRoute.firstLineId) {
          const boardStop = state.stops[nextRoute.firstBoardStopId];
          if (boardStop) {
            const transferPax: StopPassenger = {
              id: nextId(),
              originStopId: nextRoute.firstBoardStopId,
              destinationStopId: pax.destinationStopId,
              nextLineId: nextRoute.firstLineId,
              nextAlighStopId: nextRoute.firstAlightStopId,
              waitTimeSec: 0,
              maxPatienceSec: 1800,
              fareCents: nextRoute.firstFareCents,
              isTransfer: true,
              paidCompanyId: pax.paidCompanyId,
            };
            if (boardStop.id === stopId) {
              // Defer queuing at the current stop until after boarding so the passenger cannot immediately re-board this same bus
              newlyTransferredHere.push(transferPax);
            } else if (boardStop.waiting.length < STOP_MAX_QUEUE) {
              boardStop.waiting.push(transferPax);
            }
          }
        }
      }
    } else {
      remainingOnBus.push(pax);
    }
  }
  bus.passengers = remainingOnBus;

  // Build map of downstream stops reachable from this stop along this bus's upcoming path with estimated ride time
  const modeReliabilityBonus =
    line.mode === 'tram' ? 1.12 : line.mode === 'trolleybus' ? 1.04 : 1.0;
  const cruiseMps = (spec.maxSpeedKmh / 3.6) * 0.72;
  const effectiveSpeedMps = Math.max(
    1.8,
    cruiseMps * modeReliabilityBonus * BUS_PHYSICAL_TIME_SCALE
  );

  let upcomingToStopIds: Set<string> | null = null;
  const upcomingRideSecByStop = new Map<string, number>();

  if (line.isLoop) {
    const n = line.legs.length;
    let accDist = 0;
    for (let step = 0; step < n; step++) {
      const uLeg = line.legs[(bus.legIndex + 1 + step) % n];
      if (uLeg.toStopId === stopId) break;
      accDist += uLeg.lengthMeters;
      const rideSec = accDist / effectiveSpeedMps + step * 10;
      const prev = upcomingRideSecByStop.get(uLeg.toStopId);
      if (prev === undefined || rideSec < prev) {
        upcomingRideSecByStop.set(uLeg.toStopId, rideSec);
      }
    }
  } else {
    const currentLegs = getActiveLegs(line, bus.direction);
    let upcomingLegs: LineLeg[];
    if (bus.legIndex + 1 < currentLegs.length) {
      upcomingLegs = currentLegs.slice(bus.legIndex + 1);
    } else {
      const nextDir: 1 | -1 = bus.direction === 1 ? -1 : 1;
      upcomingLegs = getActiveLegs(line, nextDir);
    }
    if (line.returnLegs.length > 0) {
      upcomingToStopIds = new Set<string>();
    }
    let accDist = 0;
    for (let step = 0; step < upcomingLegs.length; step++) {
      const uLeg = upcomingLegs[step];
      if (upcomingToStopIds) {
        upcomingToStopIds.add(uLeg.toStopId);
      }
      if (uLeg.toStopId === stopId) break;
      accDist += uLeg.lengthMeters;
      const rideSec = accDist / effectiveSpeedMps + step * 10;
      const prev = upcomingRideSecByStop.get(uLeg.toStopId);
      if (prev === undefined || rideSec < prev) {
        upcomingRideSecByStop.set(uLeg.toStopId, rideSec);
      }
    }
  }

  // 2. Board passengers waiting for this line OR any parallel same-direction line reaching their target
  let boardedCount = 0;
  let fareSumCents = 0;
  let bonusSumCents = 0;
  const bonusPerPax = getEventBonusFareAt(state, stopId);
  const stillWaiting: StopPassenger[] = [];

  for (const pax of stop.waiting) {
    if (bus.passengers.length >= spec.capacity) {
      stillWaiting.push(pax);
      continue;
    }

    let canBoard = false;
    let chosenAlightStopId = pax.nextAlighStopId;

    if (pax.nextLineId === line.id) {
      // Planned line: verify target alight stop is actually reachable ahead on this bus (both loop and non-loop)
      const directionMatches =
        upcomingToStopIds === null
          ? upcomingRideSecByStop.has(pax.nextAlighStopId)
          : upcomingToStopIds.has(pax.nextAlighStopId);
      if (directionMatches) {
        canBoard = true;
        chosenAlightStopId = pax.nextAlighStopId;
      }
    } else {
      // Parallel / duplicate line at a shared stop:
      // 1) protect free intra-company transfer: do not switch from an active free same-company line to a paid competitor
      // 2) respect allowInterCompanyTransfers if passenger already paid another company
      // 3) fare is within +25% of planned line's fare
      // 4) ride time on this arriving bus (0 wait) is <= planned route's total travel time (wait + ride)
      const plannedLine = state.lines[pax.nextLineId];
      const preservesFreeTransfer =
        Boolean(pax.isTransfer && pax.paidCompanyId) &&
        Boolean(plannedLine && !plannedLine.isBroken && plannedLine.companyId === pax.paidCompanyId) &&
        line.companyId !== pax.paidCompanyId;

      const companyAllowed =
        state.allowInterCompanyTransfers ||
        !pax.paidCompanyId ||
        pax.paidCompanyId === line.companyId;
      const fareAcceptable = line.fareCents <= pax.fareCents * 1.25;

      if (!preservesFreeTransfer && companyAllowed && fareAcceptable) {
        const isParallelCompetitive = (targetStopId: string): boolean => {
          if (targetStopId === stopId) return false;
          const thisBusRideSec = upcomingRideSecByStop.get(targetStopId);
          if (thisBusRideSec === undefined) return false;
          const routes = router.findRoutes(state, stopId, targetStopId, false);
          const plannedRoute =
            routes.find((r) => r.firstLineId === pax.nextLineId) ?? routes[0];
          return !plannedRoute || thisBusRideSec <= plannedRoute.totalTravelTimeSec;
        };

        if (isParallelCompetitive(pax.destinationStopId)) {
          canBoard = true;
          chosenAlightStopId = pax.destinationStopId;
        } else if (
          pax.nextAlighStopId !== pax.destinationStopId &&
          isParallelCompetitive(pax.nextAlighStopId)
        ) {
          canBoard = true;
          chosenAlightStopId = pax.nextAlighStopId;
        }
      }
    }

    if (canBoard) {
      // Intra-company transfers are included in the ticket; transferring to another company requires paying their fare
      const mustPayFare = !pax.isTransfer || pax.paidCompanyId !== line.companyId;
      bus.passengers.push({
        destinationStopId: pax.destinationStopId,
        alightStopId: chosenAlightStopId,
        paidCompanyId: mustPayFare ? line.companyId : pax.paidCompanyId,
      });
      boardedCount += 1;
      if (mustPayFare) {
        fareSumCents += line.fareCents;
        if (bonusPerPax > 0) bonusSumCents += bonusPerPax;
      }
    } else {
      stillWaiting.push(pax);
    }
  }
  stop.waiting = stillWaiting;
  for (const transferPax of newlyTransferredHere) {
    if (stop.waiting.length < STOP_MAX_QUEUE) {
      stop.waiting.push(transferPax);
    }
  }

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
