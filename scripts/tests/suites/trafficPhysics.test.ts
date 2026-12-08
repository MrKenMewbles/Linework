import {
  CoreEngine,
  projectPointToRoadGraph,
  samplePolylineChassisPose,
  sampleUpcomingTurnSeverity,
  type Vec2,
} from '../../../src/core';
import {
  computeLineBusLaneUpgrade,
  getVehicleTrafficSpeedMultiplier,
  rushHourTrafficCurve,
} from '../../../src/core/sim/traffic';
import { TransitRouter } from '../../../src/core/sim/transitGraph';
import { computeLineDetailedAnalytics } from '../../../src/core/sim/analytics';
import {
  TEST_CITY,
  makeSyntheticCityTile,
} from '../fixtures';
import { assert, type SuiteRegistrar } from '../runner';

export const trafficPhysicsSuite: SuiteRegistrar = {
  id: 'traffic-physics',
  label: 'Traffic Congestion, Vehicle Kinematics & OSM Contracts',
  register(test) {
    // ---------------------------------------------------------------------------
    // 40. Traffic Congestion, Rush Hour Speed Hierarchy & Dedicated Bus Lanes (08:30)
    // ---------------------------------------------------------------------------
    test('Traffic at 08:30 slows mixed-traffic buses, bus lanes restore 80% drag, trams stay immune', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();
      ws.companies['company-1'].cashCents = 5_000_000;
      ws.simTimeSec = 8.5 * 3600; // 08:30 morning rush peak

      const rushIntensity = rushHourTrafficCurve(ws.simTimeSec);
      assert(rushIntensity > 0.85, `Expected high rush-hour intensity at 08:30, got ${rushIntensity.toFixed(2)}`);
      assert(
        rushHourTrafficCurve(3 * 3600) < 0.15,
        `Expected near-free flow at 03:00, got ${rushHourTrafficCurve(3 * 3600).toFixed(2)}`
      );

      // Build bus line along busy primary arterial (y = 0, Avenue 3 with tramTrack=true)
      const mkStop = (x: number, y: number, kind: 'bus' | 'tram', name: string) => {
        const p = projectPointToRoadGraph(ws.roadGraph, x, y, 60, kind === 'tram')!;
        const res = engine.dispatch({
          type: 'BUILD_STOP',
          companyId: 'company-1',
          edgeId: p.edgeId,
          distAlongEdge: p.distAlongEdge,
          snapX: p.snapX,
          snapY: p.snapY,
          name,
          stopKind: kind,
        });
        assert(res.ok && res.createdId, `Failed to build ${kind} stop ${name}: ${res.reason}`);
        return res.createdId!;
      };

      const b1 = mkStop(-320, 0, 'bus', 'Запад');
      const b2 = mkStop(-105, 0, 'bus', 'Центр');
      const b3 = mkStop(320, 0, 'bus', 'Восток');

      const busLineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      const setRes = engine.dispatch({
        type: 'SET_LINE_STOPS',
        companyId: 'company-1',
        lineId: busLineId,
        stopIds: [b1, b2, b3],
      });
      assert(setRes.ok, `SET_LINE_STOPS failed: ${setRes.reason}`);
      engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: busLineId });

      const busLine = ws.lines[busLineId];
      const sampleEdgeId = busLine.legs[0].edgeIds[0];
      const sampleEdge = ws.roadGraph.edges[sampleEdgeId];
      assert(sampleEdge && (sampleEdge.baseTrafficLoad ?? 0) > 0.4, 'Primary arterial must have high baseTrafficLoad');

      const busSpeedMixed = getVehicleTrafficSpeedMultiplier('bus', sampleEdge, ws.simTimeSec);
      const tramSpeed = getVehicleTrafficSpeedMultiplier('tram', sampleEdge, ws.simTimeSec);
      assert(tramSpeed === 1.0, `Tram must be 100% immune to car traffic, got ${tramSpeed}`);
      assert(busSpeedMixed < 0.72, `Mixed-traffic bus at 08:30 must experience meaningful congestion, got ${busSpeedMixed.toFixed(3)}`);

      const analyticsBefore = computeLineDetailedAnalytics(ws, new TransitRouter(), busLineId)!;
      const delayBeforeMin = analyticsBefore.legs.reduce((s, l) => s + l.trafficDelayMin, 0);
      assert(delayBeforeMin > 0.2, `Expected noticeable rush-hour delay before bus lane, got ${delayBeforeMin.toFixed(2)}`);

      // Build dedicated bus lane along the bus corridor
      const upgradePreview = computeLineBusLaneUpgrade(ws.roadGraph, busLine);
      assert(upgradePreview.edgeIds.length > 0 && upgradePreview.costCents > 0, 'Bus lane upgrade preview must find eligible edges');
      const cashBefore = ws.companies['company-1'].cashCents;
      const blRes = engine.dispatch({ type: 'BUILD_BUS_LANE', companyId: 'company-1', lineId: busLineId });
      assert(blRes.ok, `BUILD_BUS_LANE failed: ${blRes.reason}`);
      assert(
        ws.companies['company-1'].cashCents === cashBefore - upgradePreview.costCents,
        'BUILD_BUS_LANE must charge exact CAPEX'
      );
      assert(sampleEdge.busLane === true, 'Traversed road edge must now be marked busLane=true');

      const busSpeedDedicated = getVehicleTrafficSpeedMultiplier('bus', sampleEdge, ws.simTimeSec);
      assert(
        busSpeedMixed < busSpeedDedicated && busSpeedDedicated < tramSpeed,
        `Expected speed order: mixed (${busSpeedMixed.toFixed(3)}) < busLane (${busSpeedDedicated.toFixed(3)}) < tram (${tramSpeed.toFixed(3)})`
      );

      const analyticsAfter = computeLineDetailedAnalytics(ws, new TransitRouter(), busLineId)!;
      const delayAfterMin = analyticsAfter.legs.reduce((s, l) => s + l.trafficDelayMin, 0);
      assert(
        delayAfterMin < delayBeforeMin * 0.35,
        `Dedicated bus lane must slash delay (${delayBeforeMin.toFixed(2)}m -> ${delayAfterMin.toFixed(2)}m)`
      );

      // Second BUILD_BUS_LANE on the same fully upgraded corridor must reject and not double-charge
      const cashAfterFirst = ws.companies['company-1'].cashCents;
      const dupRes = engine.dispatch({ type: 'BUILD_BUS_LANE', companyId: 'company-1', lineId: busLineId });
      assert(!dupRes.ok && ws.companies['company-1'].cashCents === cashAfterFirst, 'Duplicate BUILD_BUS_LANE must fail without charging');
    });

    // ---------------------------------------------------------------------------
    // 41. Live Municipal OSM POI Contracts & Save/Load Round-Trip
    // ---------------------------------------------------------------------------
    test('Live OSM POI contracts generate deterministically, pay rewards + stars, and survive save/load', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', true);
      const ws = engine.getState();
      const co = ws.companies['company-1'];

      // Initial contracts are generated immediately on engine construction
      assert(co.contracts.length === 3, `Expected 3 active municipal contracts, got ${co.contracts.length}`);

      const poiContract = co.contracts.find((c) => c.type === 'poi_link');
      assert(Boolean(poiContract && poiContract.poiAName && poiContract.poiBName), 'poi_link contract must name two real POIs from tile');
      assert(poiContract!.rewardStars === 1, 'poi_link contract should reward +1 star');

      // Satisfy rush_hour & poi_link contracts and verify payout + star boost + replenishment
      const rushContract = co.contracts.find((c) => c.type === 'rush_hour')!;
      assert(Boolean(rushContract), 'Expected rush_hour contract in initial active set');
      const cashBefore = co.cashCents;
      const completedBefore = co.completedContractCount;
      co.satisfaction = 92;
      co.totalPassengersCarried =
        Math.max(
          (rushContract.baselinePassengers ?? 0) + rushContract.progressTarget,
          (poiContract!.baselinePassengers ?? 0) + poiContract!.progressTarget
        ) + 25;

      // Connect poiContract focus -> target with a direct line
      const pA = projectPointToRoadGraph(ws.roadGraph, poiContract!.focusX, poiContract!.focusY, 200, false)!;
      const pB = projectPointToRoadGraph(ws.roadGraph, poiContract!.targetX!, poiContract!.targetY!, 200, false)!;
      const stA = engine.dispatch({
        type: 'BUILD_STOP',
        companyId: 'company-1',
        edgeId: pA.edgeId,
        distAlongEdge: pA.distAlongEdge,
        snapX: pA.snapX,
        snapY: pA.snapY,
        name: 'POI A',
      }).createdId!;
      const stB = engine.dispatch({
        type: 'BUILD_STOP',
        companyId: 'company-1',
        edgeId: pB.edgeId,
        distAlongEdge: pB.distAlongEdge,
        snapX: pB.snapX,
        snapY: pB.snapY,
        name: 'POI B',
      }).createdId!;
      const linkLineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId: linkLineId, stopIds: [stA, stB] });
      engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'minibus', lineId: linkLineId });

      const firstEdge = Object.values(ws.roadGraph.edges).find((e) => e.roadClass !== 'tram')!;
      firstEdge.busLane = true;

      // Advance >30 sim seconds to trigger contract evaluation tick (at speed 3, 0.15 real sec = 7.2 sim sec)
      engine.dispatch({ type: 'SET_SPEED', companyId: 'company-1', speed: 3 });
      for (let i = 0; i < 5; i++) engine.advanceRealTime(0.15);

      assert(
        co.completedContractCount === completedBefore + 2,
        `Expected exactly 2 contracts completed (rush_hour + poi_link), got ${co.completedContractCount}`
      );
      // Advancing another ~36s without new passengers must NOT re-complete replenished rush_hour
      for (let i = 0; i < 5; i++) engine.advanceRealTime(0.15);
      assert(
        co.completedContractCount === completedBefore + 2,
        `Replenished contracts must not auto-complete immediately, got ${co.completedContractCount}`
      );
      assert(co.contractBonusStars >= 1, `Expected contractBonusStars >= 1, got ${co.contractBonusStars}`);
      assert(co.starRating >= 2, `Expected starRating boosted by contract star, got ${co.starRating}`);
      assert(co.cashCents > cashBefore, 'Contract completion must pay out cash reward');
      // Advance past the 12h contract replenish cooldown so completed slots respawn back to 3
      ws.simTimeSec += 12 * 3600 + 60;
      for (let i = 0; i < 5; i++) engine.advanceRealTime(0.15);
      assert(co.contracts.length === 3, 'Active contracts must replenish back to 3 after 12h cooldown');

      // Verify save/load round-trip preserves contracts, contractBonusStars, crisisGrantUsed, and busLaneEdgeIds
      co.crisisGrantUsed = true;
      const saved = engine.serialize();
      assert(saved.busLaneEdgeIds?.includes(firstEdge.id), 'Serialized save must include busLaneEdgeIds');

      const restored = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      restored.loadSerialized(saved, [tile]);
      const rws = restored.getState();
      const rco = rws.companies['company-1'];
      assert(rco.contracts.length === 3, 'Contracts must be preserved across save/load');
      assert(rco.contractBonusStars === co.contractBonusStars, 'contractBonusStars must be preserved across save/load');
      assert(rco.crisisGrantUsed === true, 'crisisGrantUsed must be preserved across save/load');
      assert(rws.roadGraph.edges[firstEdge.id]?.busLane === true, 'busLane road flag must be restored on loadSerialized');
    });

    // ---------------------------------------------------------------------------
    // 44. Realistic Vehicle Physics: Launch Acceleration, 90-Degree Cornering Slowdown & Smooth Two-Axle Arc
    // ---------------------------------------------------------------------------
    test('Bus accelerates smoothly from stops, slows down before 90-degree turns, and arcs smoothly via two-axle kinematics', () => {
      // 1. Direct geometry checks on a sharp 90-degree L-corner
      const lCorner: Vec2[] = [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ];
      const turnFar = sampleUpcomingTurnSeverity(lCorner, 20, 32);
      assert(turnFar.maxTurnRad < 0.05, `Straight far from corner should have ~0 turn, got ${turnFar.maxTurnRad}`);
      const turnApproach = sampleUpcomingTurnSeverity(lCorner, 84, 32);
      assert(
        turnApproach.maxTurnRad > 1.4 && turnApproach.distToTurnMeters <= 18,
        `Approaching 90-deg corner must detect ~1.57 rad turn ahead, got ${turnApproach.maxTurnRad.toFixed(2)} at ${turnApproach.distToTurnMeters.toFixed(1)}m`
      );
      // Two-axle chassis right at the vertex (dist = 100) must smoothly rotate to ~45 deg (PI/4) instead of snapping 0->90
      const apexPose = samplePolylineChassisPose(lCorner, 100, 7.0);
      assert(
        Math.abs(apexPose.angle - Math.PI / 4) < 0.08,
        `Two-axle chassis at 90-deg corner apex should bisect smoothly (~0.785 rad), got ${apexPose.angle.toFixed(3)}`
      );
      // Corner fillet: chassis center cuts slightly inside the sharp vertex (x < 100, y > 0)
      assert(
        apexPose.x < 99.5 && apexPose.y > 0.5,
        `Two-axle chassis must arc smoothly inside sharp vertex, got (${apexPose.x.toFixed(2)}, ${apexPose.y.toFixed(2)})`
      );

      // 2. Full CoreEngine physics check on a route with a straightaway and a 90-degree intersection
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();
      // Set midday off-peak so traffic doesn't obscure cornering speed drop
      ws.simTimeSec = 13 * 3600;

      const pWest = projectPointToRoadGraph(ws.roadGraph, -260, 0, 60, false)!;
      const pSouth = projectPointToRoadGraph(ws.roadGraph, 0, 260, 60, false)!;
      const sA = engine.dispatch({
        type: 'BUILD_STOP',
        companyId: 'company-1',
        edgeId: pWest.edgeId,
        distAlongEdge: pWest.distAlongEdge,
        snapX: pWest.snapX,
        snapY: pWest.snapY,
        name: 'West Ave',
      }).createdId!;
      const sB = engine.dispatch({
        type: 'BUILD_STOP',
        companyId: 'company-1',
        edgeId: pSouth.edgeId,
        distAlongEdge: pSouth.distAlongEdge,
        snapX: pSouth.snapX,
        snapY: pSouth.snapY,
        name: 'South Ave',
      }).createdId!;

      const lineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId, stopIds: [sA, sB] });
      const busId = engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId }).createdId!;
      const bus = ws.buses[busId];
      bus.dwellRemainingSec = 0;
      bus.speedMps = 0;
      bus.distanceOnLeg = 0;

      // Advance ~0.1s real time -> must launch smoothly (not teleport instantaneously to cruise speed)
      engine.advanceRealTime(0.05);
      engine.advanceRealTime(0.05);
      const launchSpeedKmh = bus.speedMps * 3.6;
      assert(
        launchSpeedKmh > 1 && launchSpeedKmh < 18,
        `Bus should launch smoothly instead of instant cruise snap, got ${launchSpeedKmh.toFixed(1)} km/h`
      );

      // Sample speeds along the entire leg until arrival at sB
      let maxStraightKmh = 0;
      let minCornerKmh = Infinity;
      let sawCorner = false;
      for (let i = 0; i < 400; i++) {
        engine.advanceRealTime(0.1);
        if (bus.dwellRemainingSec > 0 || bus.direction !== 1) break;
        const kmh = bus.speedMps * 3.6;
        const distFromOriginCorner = Math.hypot(bus.x, bus.y);
        if (distFromOriginCorner > 75 && bus.distanceOnLeg > 50 && bus.distanceOnLeg < 210) {
          maxStraightKmh = Math.max(maxStraightKmh, kmh);
        }
        if (distFromOriginCorner < 28) {
          sawCorner = true;
          minCornerKmh = Math.min(minCornerKmh, kmh);
        }
      }

      assert(
        maxStraightKmh >= 30,
        `Bus should accelerate to realistic straight cruise (>=30 km/h), got ${maxStraightKmh.toFixed(1)} km/h`
      );
      assert(
        sawCorner && minCornerKmh < maxStraightKmh * 0.72,
        `Bus must noticeably slow down in 90-degree intersection (corner=${minCornerKmh.toFixed(1)} km/h vs straight=${maxStraightKmh.toFixed(1)} km/h)`
      );
    });
  },
};
