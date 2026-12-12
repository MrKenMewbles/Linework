import {
  BUS_DWELL_TIME_SCALE,
  BUS_MODELS,
  BUS_PHYSICAL_TIME_SCALE,
  DEMAND_CONFIG,
  ECONOMY_CONFIG,
  getDifficultyPreset,
  scaleOpexCents,
  type BusState,
  type LineLeg,
  type StopPassenger,
  type TransitLineState,
  type VisualEvent,
  type WorldState,
} from '../state';
import type { BusModelId } from '../commands';
import { DEPOT_CONFIG, getDesiredScheduledBusCount } from '../config/balance';
import {
  getShortestUndirectedRoadDistanceMeters,
  sampleCornerSwingAndApex,
  samplePolyline,
  samplePolylineChassisPose,
  sampleUpcomingTurnSeverity,
  type CornerApexInfo,
} from '../map/roadGraph';
import type { FinanceManager } from '../economy/finance';
import type { TransitRouter } from './transitGraph';
import { STOP_MAX_QUEUE } from './passengers';
import {
  evaluateLegTraffic,
  findRoadEdgeAtLegDistance,
  getVehicleTrafficSpeedMultiplier,
} from './traffic';

interface VehicleDynamicsProfile {
  accelMps2: number;
  brakeMps2: number;
  cornerGripFactor: number;
  wheelbaseMeters: number;
}

const VEHICLE_DYNAMICS: Record<BusModelId, VehicleDynamicsProfile> = {
  minibus: { accelMps2: 2.35, brakeMps2: 3.4, cornerGripFactor: 1.12, wheelbaseMeters: 4.5 },
  diesel: { accelMps2: 1.65, brakeMps2: 2.95, cornerGripFactor: 1.0, wheelbaseMeters: 6.8 },
  articulated: { accelMps2: 1.32, brakeMps2: 2.65, cornerGripFactor: 0.9, wheelbaseMeters: 9.2 },
  electric: { accelMps2: 2.05, brakeMps2: 3.15, cornerGripFactor: 1.05, wheelbaseMeters: 7.0 },
  trolleybus: { accelMps2: 1.95, brakeMps2: 3.05, cornerGripFactor: 1.0, wheelbaseMeters: 6.9 },
  trolleybus_artic: { accelMps2: 1.45, brakeMps2: 2.7, cornerGripFactor: 0.92, wheelbaseMeters: 9.4 },
  tram_classic: { accelMps2: 1.45, brakeMps2: 2.55, cornerGripFactor: 0.95, wheelbaseMeters: 8.6 },
  tram_modern: { accelMps2: 1.58, brakeMps2: 2.65, cornerGripFactor: 0.96, wheelbaseMeters: 10.4 },
};

interface IntersectionTurnReservation {
  busId: string;
  apexX: number;
  apexY: number;
  radiusMeters: number;
  distToApex: number;
}

function isLongVehicleModel(modelId: BusModelId): boolean {
  return modelId === 'articulated' || modelId === 'trolleybus_artic' || modelId === 'tram_modern';
}

function isWideSwingRoadModel(modelId: BusModelId): boolean {
  return modelId === 'articulated' || modelId === 'trolleybus_artic';
}

/**
 * Computes a smooth outward wide-swing lateral offset ("замах") for long/articulated road buses
 * on standard and wide streets (width >= 7.5m) so the rear axle clears the inner curb naturally.
 */
function computeWideSwingLaneOffset(
  baseLaneOffset: number,
  roadWidthMeters: number,
  corner: CornerApexInfo | null
): number {
  if (!corner || roadWidthMeters < 7.5 || corner.absTurnRad < 0.45) {
    return baseLaneOffset;
  }
  const d = corner.distToApexMeters;
  // Bell window: starts swinging 14m before apex, peaks near apex, settles 12m past apex
  if (d > 14 || d < -12) return baseLaneOffset;

  const u = (d + 12) / 26;
  const bell = 0.5 - 0.5 * Math.cos(2 * Math.PI * u);
  const turnStrength = Math.min(1, (corner.absTurnRad - 0.45) / 1.05);

  if (corner.signedTurnRad > 0) {
    // Right turn: inside curb is on the right (+laneOffset) -> swing left (outward toward center/opposing lane)
    const maxOutwardSwing = Math.min(2.15, roadWidthMeters * 0.24);
    return baseLaneOffset - maxOutwardSwing * turnStrength * bell;
  }
  // Left turn: already on outer right lane -> gentle outward arc within road half-width
  const maxRightSwing = Math.min(0.95, Math.max(0, roadWidthMeters * 0.42 - baseLaneOffset));
  return baseLaneOffset + maxRightSwing * turnStrength * bell;
}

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
 * Advances all buses along smoothed road polylines with realistic acceleration, curvature-based cornering
 * deceleration, smooth stop braking, two-axle cornering paths, passenger boarding/alighting/transfers,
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

  // Group buses per line and reconcile time-of-day fleet schedules
  const busesByLine = new Map<string, BusState[]>();
  const busesPerLine = new Map<string, number>();
  for (const bus of Object.values(state.buses)) {
    const arr = busesByLine.get(bus.lineId);
    if (arr) arr.push(bus);
    else busesByLine.set(bus.lineId, [bus]);
  }

  const findNearestDepot = (companyId: string, x: number, y: number) => {
    if (!state.depots) return null;
    let best = null;
    let bestD2 = Infinity;
    for (const d of Object.values(state.depots)) {
      if (d.companyId !== companyId) continue;
      const d2 = (d.x - x) * (d.x - x) + (d.y - y) * (d.y - y);
      if (d2 < bestD2) {
        bestD2 = d2;
        best = d;
      }
    }
    return best;
  };

  for (const [lineId, lineBuses] of busesByLine.entries()) {
    const line = state.lines[lineId];
    if (!line) continue;
    if (line.schedule?.enabled) {
      const desired = getDesiredScheduledBusCount(line.schedule, lineBuses.length, state.simTimeSec);
      const activeList = lineBuses.filter(
        (b) => !b.shiftState || b.shiftState === 'in_service' || b.shiftState === 'deploying_from_depot'
      );
      if (activeList.length > desired) {
        // Send excess buses (fewest onboard passengers first) back to depot
        const candidates = activeList
          .slice()
          .sort((a, b) => a.passengers.length - b.passengers.length);
        let toPark = activeList.length - desired;
        for (const b of candidates) {
          if (toPark <= 0) break;
          const depot = findNearestDepot(b.companyId, b.x, b.y);
          b.depotId = depot?.id;
          b.shiftState = depot ? 'returning_to_depot' : 'in_depot';
          if (!depot) {
            b.speedMps = 0;
            b.passengers = [];
          }
          toPark -= 1;
        }
      } else if (activeList.length < desired) {
        // Deploy parked or returning buses back onto the line (respecting manual depot hold)
        let toDeploy = desired - activeList.length;
        for (const b of lineBuses) {
          if (toDeploy <= 0) break;
          if (b.manualDepotHold) continue;
          if (b.shiftState === 'in_depot' || b.shiftState === 'returning_to_depot') {
            const depot = (b.depotId && state.depots?.[b.depotId]) || findNearestDepot(b.companyId, b.x, b.y);
            if (b.shiftState === 'in_depot' && depot) {
              b.x = depot.x;
              b.y = depot.y;
              b.depotId = depot.id;
              b.shiftState = 'deploying_from_depot';
            } else {
              b.shiftState = 'in_service';
            }
            toDeploy -= 1;
          }
        }
      }
    } else {
      // Schedule disabled: return auto-parked buses to active service (keep manually parked buses in depot)
      for (const b of lineBuses) {
        if (b.manualDepotHold) continue;
        if (b.shiftState && b.shiftState !== 'in_service') {
          b.shiftState = 'in_service';
        }
      }
    }

    const activeCount = lineBuses.filter(
      (b) => !b.shiftState || b.shiftState === 'in_service'
    ).length;
    busesPerLine.set(lineId, Math.max(1, activeCount));
  }

  // Pre-pass: long/articulated vehicles actively negotiating a sharp intersection reserve
  // a conflict zone so opposing & perpendicular vehicles yield at shifted stop-lines.
  const activeTurnReservations: IntersectionTurnReservation[] = [];
  const longVehicleCorners = new Map<string, CornerApexInfo>();
  for (const bus of Object.values(state.buses)) {
    if (!isLongVehicleModel(bus.modelId)) continue;
    if (bus.shiftState && bus.shiftState !== 'in_service') continue;
    if (bus.dwellRemainingSec > 0) continue;
    const line = state.lines[bus.lineId];
    if (!line || line.isBroken || line.legs.length === 0) continue;
    const legs = getActiveLegs(line, bus.direction);
    const leg = legs[bus.legIndex < legs.length ? bus.legIndex : 0];
    if (!leg || leg.polyline.length < 3) continue;

    const corner = sampleCornerSwingAndApex(leg.polyline, bus.distanceOnLeg, 18, 12);
    if (!corner) continue;
    longVehicleCorners.set(bus.id, corner);

    if (corner.absTurnRad >= 0.52 && corner.distToApexMeters >= -11 && corner.distToApexMeters <= 16) {
      const existingIdx = activeTurnReservations.findIndex(
        (r) => Math.hypot(r.apexX - corner.apexX, r.apexY - corner.apexY) < 18
      );
      const candidate: IntersectionTurnReservation = {
        busId: bus.id,
        apexX: corner.apexX,
        apexY: corner.apexY,
        radiusMeters: 15.5,
        distToApex: corner.distToApexMeters,
      };
      if (existingIdx >= 0) {
        const cur = activeTurnReservations[existingIdx];
        // Deterministic anti-deadlock priority: vehicle deeper into turn (smaller distToApex), then id
        if (
          candidate.distToApex < cur.distToApex - 0.5 ||
          (Math.abs(candidate.distToApex - cur.distToApex) <= 0.5 && candidate.busId < cur.busId)
        ) {
          activeTurnReservations[existingIdx] = candidate;
        }
      } else {
        activeTurnReservations.push(candidate);
      }
    }
  }

  for (const bus of Object.values(state.buses)) {
    const line = state.lines[bus.lineId];
    if (!line || line.isBroken || line.legs.length === 0) {
      bus.speedMps = 0;
      continue;
    }
    const company = state.companies[bus.companyId];
    const spec = BUS_MODELS[bus.modelId];
    if (!spec) continue;

    // Handle depot shift states cleanly before regular route movement
    if (bus.shiftState === 'in_depot') {
      bus.speedMps = 0;
      bus.holdingForHeadway = false;
      bus.dwellRemainingSec = 0;
      continue;
    }
    if (bus.shiftState === 'returning_to_depot') {
      const depot = (bus.depotId && state.depots?.[bus.depotId]) || findNearestDepot(bus.companyId, bus.x, bus.y);
      if (!depot) {
        bus.shiftState = 'in_depot';
        bus.speedMps = 0;
        bus.passengers = [];
        continue;
      }
      const dispatchMult =
        DEPOT_CONFIG.dispatchSpeedMultByLevel[
          Math.min(depot.dispatchLevel, DEPOT_CONFIG.dispatchSpeedMultByLevel.length - 1)
        ] ?? 1.0;
      const dx = depot.x - bus.x;
      const dy = depot.y - bus.y;
      const dist = Math.hypot(dx, dy);
      const speed = (spec.maxSpeedKmh / 3.6) * 0.85 * dispatchMult;
      const step = speed * dtMoveSec;
      if (dist <= Math.max(14, step)) {
        bus.x = depot.x;
        bus.y = depot.y;
        bus.speedMps = 0;
        bus.passengers = [];
        bus.shiftState = 'in_depot';
      } else {
        bus.x += (dx / dist) * step;
        bus.y += (dy / dist) * step;
        bus.angle = Math.atan2(dy, dx);
        bus.speedMps = speed;
      }
      continue;
    }
    if (bus.shiftState === 'deploying_from_depot') {
      const firstStop = line.stopIds.length > 0 ? state.stops[line.stopIds[0]] : undefined;
      if (!firstStop) {
        bus.shiftState = 'in_service';
        continue;
      }
      const depot = bus.depotId ? state.depots?.[bus.depotId] : undefined;
      const dispatchMult = depot
        ? DEPOT_CONFIG.dispatchSpeedMultByLevel[
            Math.min(depot.dispatchLevel, DEPOT_CONFIG.dispatchSpeedMultByLevel.length - 1)
          ] ?? 1.0
        : 1.0;
      const dx = firstStop.curbX - bus.x;
      const dy = firstStop.curbY - bus.y;
      const dist = Math.hypot(dx, dy);
      const speed = (spec.maxSpeedKmh / 3.6) * 0.85 * dispatchMult;
      const step = speed * dtMoveSec;
      if (dist <= Math.max(14, step)) {
        bus.x = firstStop.curbX;
        bus.y = firstStop.curbY;
        bus.legIndex = 0;
        bus.distanceOnLeg = 0;
        bus.direction = 1;
        bus.shiftState = 'in_service';
      } else {
        bus.x += (dx / dist) * step;
        bus.y += (dy / dist) * step;
        bus.angle = Math.atan2(dy, dx);
        bus.speedMps = speed;
      }
      continue;
    }

    const dyn = VEHICLE_DYNAMICS[bus.modelId] ?? VEHICLE_DYNAMICS.diesel;

    const legs = getActiveLegs(line, bus.direction);
    if (legs.length === 0) {
      bus.speedMps = 0;
      continue;
    }
    if (bus.legIndex >= legs.length) {
      bus.legIndex = 0;
      bus.distanceOnLeg = 0;
    }

    // Currently dwelling or holding at a stop
    if (bus.dwellRemainingSec > 0) {
      bus.dwellRemainingSec = Math.max(0, bus.dwellRemainingSec - dtDwellSec);
      bus.speedMps = 0;

      if (bus.dwellRemainingSec === 0) {
        // Optional anti-bunching headway hold if another bus on this line just departed too recently
        const leg = legs[bus.legIndex];
        const currentStop = leg ? state.stops[leg.fromStopId] : undefined;
        const lineBusCount = busesPerLine.get(line.id) ?? 1;
        const depKey =
          line.isLoop || line.returnLegs.length === 0 ? line.id : `${line.id}:${bus.direction}`;

        if (line.headwayHoldEnabled && lineBusCount >= 2 && currentStop) {
          const returnLen =
            !line.isLoop && line.returnLegs.length > 0
              ? line.returnLegs.reduce((sum, l) => sum + l.lengthMeters, 0)
              : line.totalLengthMeters;
          const cycleLength = line.isLoop
            ? line.totalLengthMeters
            : line.totalLengthMeters + returnLen;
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
            const actualHeadwayMin = Math.max(
              0.5,
              ((state.simTimeSec - prevDep) * BUS_PHYSICAL_TIME_SCALE) / 60
            );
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

    const leg = legs[bus.legIndex];

    const speedMult = getBusSpeedMultiplierAt(state, bus.x, bus.y);
    const currentEdge = findRoadEdgeAtLegDistance(state.roadGraph, leg, bus.distanceOnLeg);
    const trafficMult = getVehicleTrafficSpeedMultiplier(spec.mode, currentEdge, state.simTimeSec);
    const roadSpeedCapKmh = currentEdge ? Math.max(26, currentEdge.speedKmh * 1.04) : spec.maxSpeedKmh;
    const straightCruiseMps =
      (Math.min(spec.maxSpeedKmh, roadSpeedCapKmh) / 3.6) * 0.92 * speedMult * trafficMult;

    // 1. Curvature-dependent cornering speed limit (gentle bend vs 90-degree intersection vs hairpin)
    const prevSpeed = Number.isFinite(bus.speedMps) ? Math.max(0, bus.speedMps) : 0;
    const lookaheadMeters = Math.max(22, prevSpeed * 2.5 + 10);
    const turnInfo = sampleUpcomingTurnSeverity(leg.polyline, bus.distanceOnLeg, lookaheadMeters);
    let cornerApproachMps = Infinity;
    if (turnInfo.maxTurnRad > 0.16) {
      const clampedTurn = Math.min(Math.PI, turnInfo.maxTurnRad);
      const cornerApexMps =
        (2.4 + 8.6 * Math.exp(-1.24 * (clampedTurn - 0.16))) * dyn.cornerGripFactor * speedMult;
      if (turnInfo.distToTurnMeters <= 4.5) {
        cornerApproachMps = cornerApexMps;
      } else {
        const brakeMarginDist = Math.max(0, turnInfo.distToTurnMeters - 4.5);
        cornerApproachMps = Math.sqrt(
          cornerApexMps * cornerApexMps + 2 * (dyn.brakeMps2 * 0.72) * brakeMarginDist
        );
      }
    }

    // 2. Smooth deceleration approaching the next stop
    const distToStop = Math.max(0, leg.lengthMeters - bus.distanceOnLeg);
    const stopApproachMps =
      distToStop < 38
        ? Math.sqrt(Math.max(2.6, 2 * (dyn.brakeMps2 * 0.65) * distToStop))
        : Infinity;

    // 2b. Shifted stop-line yielding when a long/articulated vehicle holds the intersection conflict zone
    let yieldApproachMps = Infinity;
    if (activeTurnReservations.length > 0) {
      const cosA = Math.cos(bus.angle);
      const sinA = Math.sin(bus.angle);
      const busHalfLen = dyn.wheelbaseMeters * 0.65 + 2.0;
      for (const res of activeTurnReservations) {
        if (res.busId === bus.id) continue;
        const dx = res.apexX - bus.x;
        const dy = res.apexY - bus.y;
        const dist = Math.hypot(dx, dy);
        const stopLineDist = res.radiusMeters + busHalfLen;
        // Only yield if approaching the shifted stop-line (never freeze vehicles already inside the junction)
        if (dist >= stopLineDist - 3.5 && dist <= stopLineDist + 26) {
          const forwardDot = (dx * cosA + dy * sinA) / Math.max(0.1, dist);
          if (forwardDot > 0.35) {
            const distToStopLine = Math.max(0, dist - stopLineDist);
            const cap =
              distToStopLine <= 1.2
                ? 0
                : Math.sqrt(2 * (dyn.brakeMps2 * 0.78) * distToStopLine);
            if (cap < yieldApproachMps) {
              yieldApproachMps = cap;
            }
          }
        }
      }
    }

    const rawTargetSpeed = Math.min(
      straightCruiseMps,
      cornerApproachMps,
      stopApproachMps,
      yieldApproachMps
    );
    const targetSpeedMps =
      yieldApproachMps < 1.5 ? Math.max(0, rawTargetSpeed) : Math.max(1.5, rawTargetSpeed);

    // 3. Integrate velocity smoothly with responsive real-time vehicle launch torque & braking
    const dtVelSec = dtSimSec * 0.88;
    let nextSpeed = prevSpeed;
    if (targetSpeedMps > prevSpeed) {
      const speedRatio = Math.min(1, prevSpeed / Math.max(4, straightCruiseMps));
      const torqueFactor = 1.2 - 0.38 * speedRatio;
      nextSpeed = Math.min(targetSpeedMps, prevSpeed + dyn.accelMps2 * torqueFactor * dtVelSec);
    } else {
      nextSpeed = Math.max(targetSpeedMps, prevSpeed - dyn.brakeMps2 * dtVelSec);
    }

    const avgSpeed = (prevSpeed + nextSpeed) * 0.5;
    bus.speedMps = nextSpeed;
    const stepDist = avgSpeed * dtMoveSec;
    bus.distanceOnLeg += stepDist;
    bus.odometerMeters += stepDist;

    // Daily fleet mileage, seat-km supply, actual driven pax-km, and per-km fuel cost
    if (company && stepDist > 0) {
      const stepKm = stepDist / 1000;
      company.todayLedger.totalDrivenKm = (company.todayLedger.totalDrivenKm ?? 0) + stepKm;
      company.todayLedger.seatKmDelivered =
        (company.todayLedger.seatKmDelivered ?? 0) + stepKm * spec.capacity;
      company.todayLedger.drivenPaxKm =
        (company.todayLedger.drivenPaxKm ?? 0) + stepKm * bus.passengers.length;

      const fuelCents =
        stepKm * scaleOpexCents(spec.perKmCostCents, state.city.difficulty);
      if (fuelCents > 0) {
        bus.todayFuelCents += fuelCents;
        finance.recordFractionalTransaction(company, 'busFuel', fuelCents, line.id);
      }
    }

    if (bus.distanceOnLeg >= leg.lengthMeters - 0.35) {
      // Record how many passengers this bus carried across the completed segment
      leg.todayRidersCarried = (leg.todayRidersCarried ?? 0) + bus.passengers.length;
      // Arrived at leg.toStopId
      const arrivedStopId = leg.toStopId;
      bus.speedMps = 0;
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
      const nextEdge =
        nextLeg && nextLeg.edgeIds.length > 0 ? state.roadGraph.edges[nextLeg.edgeIds[0]] : undefined;
      const laneOffset =
        line.mode === 'tram'
          ? nextEdge &&
            nextEdge.oneWay === 'both' &&
            nextEdge.roadClass !== 'tram' &&
            nextEdge.widthMeters >= 5.5
            ? 1.55
            : 0
          : 1.05;
      if (nextLeg && nextLeg.polyline.length > 0) {
        const pose = samplePolyline(nextLeg.polyline, 0);
        const rx = -Math.sin(pose.angle);
        const ry = Math.cos(pose.angle);
        bus.x = pose.x + rx * laneOffset;
        bus.y = pose.y + ry * laneOffset;
        bus.angle = pose.angle;
      }
    } else {
      const pose = samplePolylineChassisPose(leg.polyline, bus.distanceOnLeg, dyn.wheelbaseMeters);
      const baseLaneOffset =
        line.mode === 'tram'
          ? currentEdge &&
            currentEdge.oneWay === 'both' &&
            currentEdge.roadClass !== 'tram' &&
            currentEdge.widthMeters >= 5.5
            ? 1.55
            : 0
          : 1.05;
      const laneOffset =
        isWideSwingRoadModel(bus.modelId) && currentEdge
          ? computeWideSwingLaneOffset(
              baseLaneOffset,
              currentEdge.widthMeters,
              longVehicleCorners.get(bus.id) ?? null
            )
          : baseLaneOffset;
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
  const spec = BUS_MODELS[bus.modelId];
  if (!stop || !spec) return;
  const company = state.companies[bus.companyId];

  const lineStopSet = new Set(line.stopIds);

  // 1. Alight passengers whose alightStopId === stopId (or whose alight stop was removed during line editing)
  //    Pay distance-based fare + city subsidy strictly for positive shortest-road progress (`deltaKm`)
  let alightedCount = 0;
  let fareSumCents = 0;
  let subsidySumCents = 0;
  let bonusSumCents = 0;
  const alightBonusPerPax = getEventBonusFareAt(state, stopId);
  const remainingOnBus = [];
  const newlyTransferredHere: StopPassenger[] = [];
  for (const pax of bus.passengers) {
    if (pax.alightStopId === stopId || !lineStopSet.has(pax.alightStopId)) {
      alightedCount += 1;

      const originX = pax.journeyOriginX ?? stop.x;
      const originY = pax.journeyOriginY ?? stop.y;
      const originNodeId = pax.journeyOriginNodeId;
      const roadDistMeters =
        originNodeId !== undefined
          ? getShortestUndirectedRoadDistanceMeters(state.roadGraph, originNodeId, stop.roadNodeId)
          : null;
      const totalDistKm =
        roadDistMeters !== null
          ? roadDistMeters / 1000
          : Math.hypot(stop.x - originX, stop.y - originY) / 1000;
      const prevPaidKm = pax.paidStraightKm ?? 0;
      const deltaKm = Math.max(0, totalDistKm - prevPaidKm);
      let updatedPaidKm = prevPaidKm;

      if (totalDistKm >= ECONOMY_CONFIG.minPaidDistanceKm && deltaKm > 0) {
        const ticketCents = Math.round(deltaKm * line.fareCents);
        const subsidyCents = Math.round(deltaKm * ECONOMY_CONFIG.subsidyPerKmCents);
        fareSumCents += ticketCents;
        subsidySumCents += subsidyCents;
        const paxBonus = Math.max(pax.boardingEventBonusCents ?? 0, alightBonusPerPax);
        if (paxBonus > 0 && prevPaidKm === 0) {
          bonusSumCents += paxBonus;
        }
        if (company) {
          finance.recordSubsidy(company, line.id, subsidyCents, deltaKm);
        }
        updatedPaidKm = prevPaidKm + deltaKm;
      }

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
              maxPatienceSec:
                DEMAND_CONFIG.transferPatienceSec *
                getDifficultyPreset(state.city.difficulty).patienceMult,
              fareCents: nextRoute.firstFareCents,
              isTransfer: true,
              paidCompanyId: pax.paidCompanyId,
              journeyOriginNodeId: originNodeId,
              journeyOriginX: originX,
              journeyOriginY: originY,
              paidStraightKm: updatedPaidKm,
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
    cruiseMps * modeReliabilityBonus
  );

  let upcomingToStopIds: Set<string> | null = null;
  const upcomingRideSecByStop = new Map<string, number>();

  if (line.isLoop) {
    const n = line.legs.length;
    let accRideSec = 0;
    for (let step = 0; step < n; step++) {
      const uLeg = line.legs[(bus.legIndex + 1 + step) % n];
      if (uLeg.toStopId === stopId) break;
      const legTraffic = evaluateLegTraffic(state.roadGraph, uLeg, line.mode, state.simTimeSec);
      accRideSec += uLeg.lengthMeters / Math.max(1.2, effectiveSpeedMps * legTraffic.speedMultiplier);
      const rideSec = accRideSec + step * 10;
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
    let accRideSec = 0;
    for (let step = 0; step < upcomingLegs.length; step++) {
      const uLeg = upcomingLegs[step];
      if (upcomingToStopIds) {
        upcomingToStopIds.add(uLeg.toStopId);
      }
      if (uLeg.toStopId === stopId) break;
      const legTraffic = evaluateLegTraffic(state.roadGraph, uLeg, line.mode, state.simTimeSec);
      accRideSec += uLeg.lengthMeters / Math.max(1.2, effectiveSpeedMps * legTraffic.speedMultiplier);
      const rideSec = accRideSec + step * 10;
      const prev = upcomingRideSecByStop.get(uLeg.toStopId);
      if (prev === undefined || rideSec < prev) {
        upcomingRideSecByStop.set(uLeg.toStopId, rideSec);
      }
    }
  }

  // 2. Board passengers waiting for this line OR any parallel same-direction line reaching their target
  let boardedCount = 0;
  const boardBonusPerPax = getEventBonusFareAt(state, stopId);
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
      // Intra-company transfers carry forward journeyOrigin & paidStraightKm; new company journeys reset origin
      const isNewCompanyJourney = !pax.isTransfer || pax.paidCompanyId !== line.companyId;
      const hasOrigin =
        pax.journeyOriginNodeId !== undefined ||
        (pax.journeyOriginX !== undefined && pax.journeyOriginY !== undefined);
      const journeyOriginNodeId =
        isNewCompanyJourney || !hasOrigin ? stop.roadNodeId : pax.journeyOriginNodeId;
      const journeyOriginX =
        isNewCompanyJourney || !hasOrigin ? stop.x : (pax.journeyOriginX ?? stop.x);
      const journeyOriginY =
        isNewCompanyJourney || !hasOrigin ? stop.y : (pax.journeyOriginY ?? stop.y);
      const paidStraightKm = isNewCompanyJourney || !hasOrigin ? 0 : (pax.paidStraightKm ?? 0);
      bus.passengers.push({
        destinationStopId: pax.destinationStopId,
        alightStopId: chosenAlightStopId,
        paidCompanyId: isNewCompanyJourney ? line.companyId : pax.paidCompanyId,
        journeyOriginNodeId,
        journeyOriginX,
        journeyOriginY,
        paidStraightKm,
        boardingEventBonusCents:
          isNewCompanyJourney && boardBonusPerPax > 0 ? boardBonusPerPax : undefined,
      });
      boardedCount += 1;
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

  const revTotal = fareSumCents + subsidySumCents + bonusSumCents;
  if (revTotal > 0) {
    bus.todayRevenueCents += revTotal;
    if (company) {
      if (fareSumCents > 0) {
        finance.recordTransaction(company, 'fareRevenue', fareSumCents, line.id);
      }
      if (bonusSumCents > 0) {
        finance.recordTransaction(company, 'eventBonus', bonusSumCents, line.id);
      }
    }
  }

  if (alightedCount > 0) {
    stop.todayAlightings += alightedCount;
    if (company) {
      // Increment daily ledger passengersCarried on alighting so FinancePanel count matches paid fares
      company.todayLedger.passengersCarried += alightedCount;
    }
  }

  if (boardedCount > 0) {
    stop.todayBoardings += boardedCount;
    stop.totalBoardings += boardedCount;
    bus.todayBoardings += boardedCount;
    if (company) {
      company.totalPassengersCarried += boardedCount;
      // Quiet electric trolleybuses and electric buses earn +15% rider comfort / satisfaction gain
      const satisfactionGainMult =
        spec.mode === 'trolleybus' || spec.id === 'electric' ? 1.15 : 1.0;
      company.satisfaction = Math.min(
        100,
        company.satisfaction + boardedCount * 0.14 * satisfactionGainMult
      );
      const perf = finance.ensureLinePerf(company, line.id);
      perf.todayBoardings += boardedCount;
    }
  }

  // Always emit a crisp 3D popup event when passengers alight or board at a stop
  if (alightedCount > 0 || boardedCount > 0) {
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

  // Record occupancy sample for line analytics (unrounded EMA: rounding every step would freeze
  // the average a few % away from the true value, and seeding from the first sample made one full
  // bus at the first stop flip the whole line into "overloaded" instantly)
  const cap = Math.max(1, spec.capacity);
  bus.occupancySamples += 1;
  bus.occupancySum += (bus.passengers.length / cap) * 100;
  if (company) {
    const perf = finance.ensureLinePerf(company, line.id);
    const samplePct = (bus.passengers.length / cap) * 100;
    const next = perf.avgOccupancyPct * 0.85 + samplePct * 0.15;
    perf.avgOccupancyPct = Math.round(next * 100) / 100;
  }

  // Realistic dwell time formula: 3.0 + (alighted + boarded) * 0.45 sec
  bus.dwellRemainingSec = 3.0 + (alightedCount + boardedCount) * 0.45;
}
