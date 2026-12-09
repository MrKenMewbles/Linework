import {
  CoreEngine,
  DEFAULT_FARE_CENTS,
  ECONOMY_CONFIG,
  getShortestUndirectedRoadDistanceMeters,
  projectPointToRoadGraph,
  splitRoadEdgeAtPoint,
  type PlannedStopDraft,
} from '../../../src/core';
import {
  computeModeSplitBreakdown,
  computePurposeAffinity,
  computeTransitModeShare,
} from '../../../src/core/sim/demand';
import { TransitRouter } from '../../../src/core/sim/transitGraph';
import { getCachedPassengerFlows } from '../../../src/core/sim/passengers';
import { stepBuses } from '../../../src/core/sim/buses';
import { computeStopDetailedAnalytics } from '../../../src/core/sim/analytics';
import { FinanceManager } from '../../../src/core/economy/finance';
import {
  TEST_CITY,
  makeSyntheticCityTile,
  makeDenseEuropeanCityTile,
} from '../fixtures';
import { assert, type SuiteRegistrar } from '../runner';

export const routingSuite: SuiteRegistrar = {
  id: 'routing',
  label: 'Passenger Routing, Transfers, Boarding & Logit Mode Split',
  register(test) {
    // ---------------------------------------------------------------------------
    // 7. Upgraded Gravity Model (Purpose Affinity + Logit Mode Split + Competition)
    // ---------------------------------------------------------------------------
    test('Gravity purpose affinity shifts by time of day and Logit mode split responds to distance, transfers, and fare', () => {
      const homeDistrict = { res: 80, work: 6, fun: 8 };
      const officeDistrict = { res: 6, work: 85, fun: 12 };

      const morningH2W = computePurposeAffinity(homeDistrict, officeDistrict, {
        morningCommuteBias: 0.95,
        eveningReturnBias: 0.05,
      });
      const morningW2H = computePurposeAffinity(officeDistrict, homeDistrict, {
        morningCommuteBias: 0.95,
        eveningReturnBias: 0.05,
      });
      assert(morningH2W > morningW2H * 1.4, 'Morning rush strongly favors Home -> Work');

      const eveningH2W = computePurposeAffinity(homeDistrict, officeDistrict, {
        morningCommuteBias: 0.05,
        eveningReturnBias: 0.95,
      });
      const eveningW2H = computePurposeAffinity(officeDistrict, homeDistrict, {
        morningCommuteBias: 0.05,
        eveningReturnBias: 0.95,
      });
      assert(eveningW2H > eveningH2W * 1.35, 'Evening rush flips to favor Work -> Home');

      // Multinomial Logit mode split: Walk vs Private Car vs Public Transit (per-km fares: €0.80 base)
      const shortWalkHop = computeTransitModeShare(120, 260, 0, 80);
      const fastDirectTransit = computeTransitModeShare(1200, 320, 0, 80);
      const slowTransferExpensive = computeTransitModeShare(1200, 1250, 2, 220);
      const cheapDirect = computeTransitModeShare(1200, 320, 0, 40);

      assert(shortWalkHop < 0.25, `120m trip should mostly walk, got transit share ${shortWalkHop}`);
      assert(
        fastDirectTransit > 0.4,
        `1200m fast direct transit should win strong share, got ${fastDirectTransit}`
      );
      assert(
        fastDirectTransit > slowTransferExpensive * 3,
        `Fast direct transit (${fastDirectTransit}) must strongly beat slow 2-transfer expensive trip (${slowTransferExpensive})`
      );
      assert(
        cheapDirect > fastDirectTransit,
        `Lower fare (${cheapDirect}) should attract slightly more transit share than standard fare (${fastDirectTransit})`
      );

      // Competitive routing: cheaper/faster line beats slower/pricier line on same corridor
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'player-1', true);
      const ws = engine.getState();
      const baseLine = Object.values(ws.lines)[0];
      assert(baseLine && baseLine.stopIds.length >= 2, 'Base line present');
      const sA = baseLine.stopIds[0];
      const sB = baseLine.stopIds[1];

      // Add second company with an express cheaper competing line between the exact same two stops
      engine.addCompany('company-2', 'ЭкспрессТранс', '#f97316', false);
      const compLineRes = engine.dispatch({
        type: 'CREATE_LINE',
        companyId: 'company-2',
        mode: 'bus',
      });
      assert(compLineRes.ok && Boolean(compLineRes.createdId), 'Competitor line created');
      const compLineId = compLineRes.createdId!;
      const setCompStops = engine.dispatch({
        type: 'SET_LINE_STOPS',
        companyId: 'company-2',
        lineId: compLineId,
        stopIds: [sA, sB],
      });
      assert(setCompStops.ok, `Competitor SET_LINE_STOPS failed: ${setCompStops.reason}`);
      assert(
        engine.dispatch({
          type: 'BUY_BUS',
          companyId: 'company-2',
          modelId: 'diesel',
          lineId: compLineId,
        }).ok,
        'Competitor diesel bus bought'
      );
      assert(
        engine.dispatch({
          type: 'BUY_BUS',
          companyId: 'company-2',
          modelId: 'diesel',
          lineId: compLineId,
        }).ok,
        'Second competitor diesel bus bought for tighter headway'
      );
      engine.dispatch({
        type: 'SET_LINE_FARE',
        companyId: 'player-1',
        lineId: baseLine.id,
        fareCents: 220,
      });
      engine.dispatch({
        type: 'SET_LINE_FARE',
        companyId: 'company-2',
        lineId: compLineId,
        fareCents: 40,
      });

      const router = new TransitRouter();
      router.invalidate();
      const bestRoute = router.findRoute(ws, sA, sB);
      assert(bestRoute !== null && bestRoute.reachable, 'Corridor route exists');
      assert(
        bestRoute!.firstLineId === compLineId,
        `Passengers should pick cheaper frequent competitor line (${compLineId}), got ${bestRoute!.firstLineId}`
      );
    });

    // ---------------------------------------------------------------------------
    // 10. Regression: Pedestrian Transfer Between Distinct Stops <= 150m
    // ---------------------------------------------------------------------------
    test('Pedestrian transfer (<=150m): alighting at B moves passenger to stop C queue and boards Line 2 to D', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();

      const buildStopAt = (x: number, y: number, name: string): string => {
        const proj = projectPointToRoadGraph(ws.roadGraph, x, y, 60, false);
        assert(proj !== null && proj.isValidStopSpot, `Valid road spot for ${name}`);
        const res = engine.dispatch({
          type: 'BUILD_STOP',
          companyId: 'company-1',
          edgeId: proj!.edgeId,
          distAlongEdge: proj!.distAlongEdge,
          snapX: proj!.snapX,
          snapY: proj!.snapY,
          name,
        });
        assert(res.ok && Boolean(res.createdId), `BUILD_STOP ${name} failed: ${res.reason}`);
        return res.createdId!;
      };

      // Line 1: A (-400, 0) <-> B (-40, 0); Walk 80m across to C (+40, 0); Line 2: C <-> D (+400, 0)
      const stopA = buildStopAt(-400, 0, 'Stop A');
      const stopB = buildStopAt(-40, 0, 'Stop B');
      const stopC = buildStopAt(40, 0, 'Stop C');
      const stopD = buildStopAt(400, 0, 'Stop D');
      const walkDistBC = Math.hypot(
        ws.stops[stopC].x - ws.stops[stopB].x,
        ws.stops[stopC].y - ws.stops[stopB].y
      );
      assert(walkDistBC > 20 && walkDistBC <= 150, `Expected B-C walk <= 150m, got ${walkDistBC}`);

      const l1Res = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' });
      const l2Res = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' });
      assert(l1Res.ok && l2Res.ok, 'Both lines created');
      const line1Id = l1Res.createdId!;
      const line2Id = l2Res.createdId!;

      assert(
        engine.dispatch({
          type: 'SET_LINE_STOPS',
          companyId: 'company-1',
          lineId: line1Id,
          stopIds: [stopA, stopB],
          isLoop: false,
        }).ok,
        'Line 1 stops set'
      );
      assert(
        engine.dispatch({
          type: 'SET_LINE_STOPS',
          companyId: 'company-1',
          lineId: line2Id,
          stopIds: [stopC, stopD],
          isLoop: false,
        }).ok,
        'Line 2 stops set'
      );

      const b1Res = engine.dispatch({
        type: 'BUY_BUS',
        companyId: 'company-1',
        modelId: 'diesel',
        lineId: line1Id,
      });
      const b2Res = engine.dispatch({
        type: 'BUY_BUS',
        companyId: 'company-1',
        modelId: 'diesel',
        lineId: line2Id,
      });
      assert(b1Res.ok && b2Res.ok, 'Both buses bought');
      const bus1 = ws.buses[b1Res.createdId!];
      const bus2 = ws.buses[b2Res.createdId!];

      const router = new TransitRouter();
      const finance = new FinanceManager();
      let seq = 1;
      const nextId = () => `t10_${seq++}`;

      // Primary spawn route from A -> D (allowInitialWalk=false)
      const routeAD = router.findRoute(ws, stopA, stopD, false);
      assert(routeAD !== null && routeAD.reachable, 'A -> D reachable via B-C walk transfer');
      assert(routeAD!.firstLineId === line1Id, 'First leg uses Line 1');
      assert(routeAD!.firstBoardStopId === stopA, 'First board stop is A');
      assert(routeAD!.firstAlightStopId === stopB, 'First alight stop is B');
      assert(routeAD!.transfers === 1, 'A -> D has 1 transfer');

      // Alight-time continuation from B -> D (allowInitialWalk=true)
      const routeBD = router.findRoute(ws, stopB, stopD, true);
      assert(routeBD !== null && routeBD.reachable && !routeBD.walkOnly, 'B -> D continuation found');
      assert(routeBD!.firstLineId === line2Id, 'Continuation uses Line 2');
      assert(routeBD!.firstBoardStopId === stopC, 'Continuation boards at stop C after walking');
      assert(routeBD!.firstAlightStopId === stopD, 'Continuation alights at D');
      assert(routeBD!.transfers === 0, 'Initial walk from B to C does not count as an extra transfer');

      // Pure walk continuation B -> C (allowInitialWalk=true)
      const routeBC = router.findRoute(ws, stopB, stopC, true);
      assert(routeBC !== null && routeBC.reachable && routeBC.walkOnly === true, 'B -> C is walk-only');

      // Place passenger on Bus 1 approaching B (headed to final destination D)
      for (const st of Object.values(ws.stops)) st.waiting = [];
      bus1.direction = 1;
      bus1.legIndex = 0;
      bus1.dwellRemainingSec = 0;
      bus1.distanceOnLeg = ws.lines[line1Id].legs[0].lengthMeters - 0.5;
      bus1.passengers = [
        { destinationStopId: stopD, alightStopId: stopB, paidCompanyId: 'company-1' },
      ];
      // Keep Bus 2 dwelling so we can inspect stop C queue cleanly right after Bus 1 alights
      bus2.dwellRemainingSec = 100;

      stepBuses(ws, 1.0, router, finance, nextId, () => {});

      assert(bus1.passengers.length === 0, 'Passenger alighted from Bus 1 at B');
      assert(ws.stops[stopB].waiting.length === 0, 'Passenger did not remain stuck at B');
      assert(ws.stops[stopC].waiting.length === 1, 'Passenger walked to stop C queue');
      const transferred = ws.stops[stopC].waiting[0];
      assert(transferred.originStopId === stopC, 'Queued passenger originStopId is C');
      assert(transferred.nextLineId === line2Id, 'Queued passenger waits for Line 2');
      assert(transferred.nextAlighStopId === stopD, 'Queued passenger alight target is D');
      assert(transferred.isTransfer === true, 'Queued passenger marked as transfer');

      // Now bring Bus 2 into terminal C (finishing return leg D -> C so it reverses to C -> D)
      bus2.direction = -1;
      bus2.legIndex = ws.lines[line2Id].returnLegs.length - 1;
      bus2.dwellRemainingSec = 0;
      bus2.distanceOnLeg = ws.lines[line2Id].returnLegs[bus2.legIndex].lengthMeters - 0.5;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});

      assert(ws.stops[stopC].waiting.length === 0, 'Bus 2 boarded transferred passenger at C');
      assert(
        bus2.passengers.length === 1 && bus2.passengers[0].destinationStopId === stopD,
        'Transferred passenger is now onboard Bus 2 toward D'
      );

      // Deliver passenger to D
      bus2.dwellRemainingSec = 0;
      bus2.distanceOnLeg = ws.lines[line2Id].legs[0].lengthMeters - 0.5;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});
      assert(bus2.passengers.length === 0, 'Passenger completed trip at D');
      assert(ws.stops[stopD].waiting.length === 0, 'No leftover transfer queued at final destination D');
    });

    // ---------------------------------------------------------------------------
    // 11. Regression: Non-Loop A <-> B <-> C Direction-Aware Boarding & Stale Alight Guard
    // ---------------------------------------------------------------------------
    test('Non-loop A <-> B <-> C only boards passengers matching bus travel direction and alights stale alightStopId', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();

      const buildStopAt = (x: number, y: number, name: string): string => {
        const proj = projectPointToRoadGraph(ws.roadGraph, x, y, 60, false);
        assert(proj !== null && proj.isValidStopSpot, `Valid road spot for ${name}`);
        const res = engine.dispatch({
          type: 'BUILD_STOP',
          companyId: 'company-1',
          edgeId: proj!.edgeId,
          distAlongEdge: proj!.distAlongEdge,
          snapX: proj!.snapX,
          snapY: proj!.snapY,
          name,
        });
        assert(res.ok && Boolean(res.createdId), `BUILD_STOP ${name} failed`);
        return res.createdId!;
      };

      const stopA = buildStopAt(-320, 0, 'Stop A');
      const stopB = buildStopAt(-60, 0, 'Stop B');
      const stopC = buildStopAt(320, 0, 'Stop C');

      const lineRes = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' });
      assert(lineRes.ok, 'Line created');
      const lineId = lineRes.createdId!;
      assert(
        engine.dispatch({
          type: 'SET_LINE_STOPS',
          companyId: 'company-1',
          lineId,
          stopIds: [stopA, stopB, stopC],
          isLoop: false,
        }).ok,
        'Non-loop A-B-C stops set'
      );
      const busRes = engine.dispatch({
        type: 'BUY_BUS',
        companyId: 'company-1',
        modelId: 'diesel',
        lineId,
      });
      assert(busRes.ok, 'Bus bought');
      const bus = ws.buses[busRes.createdId!];
      const line = ws.lines[lineId];
      assert(!line.isLoop && line.legs.length === 2 && line.returnLegs.length === 2, '2 outbound + 2 return legs');

      const router = new TransitRouter();
      const finance = new FinanceManager();
      let seq = 1;
      const nextId = () => `t11_${seq++}`;

      // Place two passengers waiting at middle stop B: one heading west to A, one heading east to C
      for (const st of Object.values(ws.stops)) st.waiting = [];
      ws.stops[stopB].waiting.push(
        {
          id: 'pax_to_A',
          originStopId: stopB,
          destinationStopId: stopA,
          nextLineId: lineId,
          nextAlighStopId: stopA,
          waitTimeSec: 0,
          maxPatienceSec: 1800,
          fareCents: line.fareCents,
          isTransfer: false,
        },
        {
          id: 'pax_to_C',
          originStopId: stopB,
          destinationStopId: stopC,
          nextLineId: lineId,
          nextAlighStopId: stopC,
          waitTimeSec: 0,
          maxPatienceSec: 1800,
          fareCents: line.fareCents,
          isTransfer: false,
        }
      );

      // Bus arrives at B heading EAST (A -> B, upcoming leg is B -> C), carrying a passenger with a removed/stale alightStopId
      bus.direction = 1;
      bus.legIndex = 0;
      bus.dwellRemainingSec = 0;
      bus.distanceOnLeg = line.legs[0].lengthMeters - 0.5;
      bus.passengers = [
        { destinationStopId: 'deleted_stop_999', alightStopId: 'deleted_stop_999', paidCompanyId: 'company-1' },
      ];

      stepBuses(ws, 1.0, router, finance, nextId, () => {});

      // Stale passenger must be evicted, ONLY pax_to_C boards, pax_to_A stays waiting at B!
      assert(
        bus.passengers.length === 1 && bus.passengers[0].alightStopId === stopC,
        'Eastbound bus at B must board only passenger headed to C and drop stale passenger'
      );
      assert(
        ws.stops[stopB].waiting.length === 1 && ws.stops[stopB].waiting[0].id === 'pax_to_A',
        'Passenger headed to A must NOT board eastbound bus toward C'
      );

      // Advance bus to terminal C -> pax_to_C alights, bus reverses to direction = -1
      bus.dwellRemainingSec = 0;
      bus.distanceOnLeg = line.legs[1].lengthMeters - 0.5;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});
      assert((bus.direction as number) === -1 && bus.legIndex === 0, 'Bus reversed at terminal C');
      assert(bus.passengers.length === 0, 'pax_to_C alighted at C');

      // Now bus returns west C -> B (upcoming leg is B -> A)
      bus.dwellRemainingSec = 0;
      bus.distanceOnLeg = line.returnLegs[0].lengthMeters - 0.5;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});

      assert(
        bus.passengers.length === 1 && bus.passengers[0].alightStopId === stopA,
        'Westbound bus at B must board passenger headed to A'
      );
      assert(ws.stops[stopB].waiting.length === 0, 'Stop B queue cleared after westbound pickup');
    });

    // ---------------------------------------------------------------------------
    // 12. Regression: Inter-Company Transfer Fare Collection & allowInterCompanyTransfers
    // ---------------------------------------------------------------------------
    test('Inter-company transfer pays second company fare, intra-company transfer stays free, and allowInterCompanyTransfers=false blocks cross-company routing', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();
      engine.addCompany('company-2', 'ЕвроТранс', '#f97316', false);

      const buildStopAt = (companyId: string, x: number, y: number, name: string): string => {
        const proj = projectPointToRoadGraph(ws.roadGraph, x, y, 60, false);
        assert(proj !== null && proj.isValidStopSpot, `Valid road spot for ${name}`);
        const res = engine.dispatch({
          type: 'BUILD_STOP',
          companyId,
          edgeId: proj!.edgeId,
          distAlongEdge: proj!.distAlongEdge,
          snapX: proj!.snapX,
          snapY: proj!.snapY,
          name,
        });
        assert(res.ok && Boolean(res.createdId), `BUILD_STOP ${name} failed`);
        return res.createdId!;
      };

      const stopA = buildStopAt('company-1', -320, 0, 'Hub West');
      const stopB = buildStopAt('company-1', -60, 0, 'Central Transfer');
      const stopD = buildStopAt('company-2', 320, 0, 'East Terminal');
      const stopE = buildStopAt('company-1', 0, -320, 'South Park');

      // Company 1: Line 1 (A <-> B, €1.80) and Line 1b (B <-> E, €1.80)
      const l1Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      const l1bId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      // Company 2: Line 2 (B <-> D, €2.20) sharing stopB
      const l2Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-2', mode: 'bus' }).createdId!;

      assert(
        engine.dispatch({
          type: 'SET_LINE_STOPS',
          companyId: 'company-1',
          lineId: l1Id,
          stopIds: [stopA, stopB],
          isLoop: false,
        }).ok &&
          engine.dispatch({
            type: 'SET_LINE_STOPS',
            companyId: 'company-1',
            lineId: l1bId,
            stopIds: [stopB, stopE],
            isLoop: false,
          }).ok &&
          engine.dispatch({
            type: 'SET_LINE_STOPS',
            companyId: 'company-2',
            lineId: l2Id,
            stopIds: [stopB, stopD],
            isLoop: false,
          }).ok,
        'All three lines configured'
      );

      engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-1', lineId: l1Id, fareCents: 80 });
      engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-1', lineId: l1bId, fareCents: 80 });
      engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-2', lineId: l2Id, fareCents: 120 });

      const bus1 = ws.buses[
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: l1Id }).createdId!
      ];
      const bus1b = ws.buses[
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: l1bId }).createdId!
      ];
      const bus2 = ws.buses[
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-2', modelId: 'diesel', lineId: l2Id }).createdId!
      ];

      const router = new TransitRouter();
      const finance = new FinanceManager();
      let seq = 1;
      const nextId = () => `t12_${seq++}`;

      // 1. When allowInterCompanyTransfers = false, same-stop transfer to Company 2 must be blocked
      ws.allowInterCompanyTransfers = false;
      assert(
        router.findRoute(ws, stopA, stopD, false) === null,
        'Same-stop inter-company transfer must be blocked when allowInterCompanyTransfers=false'
      );
      const sameCoRoute = router.findRoute(ws, stopA, stopE, false);
      assert(
        sameCoRoute !== null && sameCoRoute.reachable,
        'Intra-company transfer still works when allowInterCompanyTransfers=false'
      );

      // 2. When allowInterCompanyTransfers = true, cross-company route works and both companies earn distance fare + subsidy on alighting
      ws.allowInterCompanyTransfers = true;
      const crossRoute = router.findRoute(ws, stopA, stopD, false);
      assert(
        crossRoute !== null &&
          crossRoute.reachable &&
          crossRoute.firstLineId === l1Id &&
          crossRoute.firstAlightStopId === stopB,
        'Cross-company transfer route found when allowInterCompanyTransfers=true'
      );

      for (const st of Object.values(ws.stops)) st.waiting = [];
      const rev1Start = ws.companies['company-1'].todayLedger.fareRevenueCents;
      const sub1Start = ws.companies['company-1'].todayLedger.subsidyRevenueCents;
      const rev2Start = ws.companies['company-2'].todayLedger.fareRevenueCents;
      const sub2Start = ws.companies['company-2'].todayLedger.subsidyRevenueCents;

      // Put passenger at A heading to D via Line 1 -> Line 2
      ws.stops[stopA].waiting.push({
        id: 'cross_pax',
        originStopId: stopA,
        destinationStopId: stopD,
        nextLineId: l1Id,
        nextAlighStopId: stopB,
        waitTimeSec: 0,
        maxPatienceSec: 1800,
        fareCents: 80,
        isTransfer: false,
      });

      // Bus 1 finishes return leg B -> A and boards at A (reversing to A -> B)
      bus1.direction = -1;
      bus1.legIndex = ws.lines[l1Id].returnLegs.length - 1;
      bus1.dwellRemainingSec = 0;
      bus1.distanceOnLeg = ws.lines[l1Id].returnLegs[bus1.legIndex].lengthMeters - 0.5;
      bus1b.dwellRemainingSec = 100;
      bus2.dwellRemainingSec = 100;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});

      assert(
        ws.companies['company-1'].todayLedger.fareRevenueCents === rev1Start,
        'No flat fare collected at boarding under distance-based alighting model'
      );
      assert(
        bus1.passengers.length === 1 && bus1.passengers[0].paidCompanyId === 'company-1',
        'Onboard passenger tracks paidCompanyId = company-1'
      );

      // Bus 1 arrives at B -> passenger alights, pays Company 1 for A->B distance, and queues for Company 2's Line 2
      bus1.dwellRemainingSec = 0;
      bus1.distanceOnLeg = ws.lines[l1Id].legs[0].lengthMeters - 0.5;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});

      const distABKm =
        (getShortestUndirectedRoadDistanceMeters(
          ws.roadGraph,
          ws.stops[stopA].roadNodeId,
          ws.stops[stopB].roadNodeId
        ) ?? Math.hypot(ws.stops[stopB].x - ws.stops[stopA].x, ws.stops[stopB].y - ws.stops[stopA].y)) /
        1000;
      const expectedFare1 = Math.round(distABKm * 80);
      const expectedSub1 = Math.round(distABKm * ECONOMY_CONFIG.subsidyPerKmCents);
      assert(
        ws.companies['company-1'].todayLedger.fareRevenueCents === rev1Start + expectedFare1 &&
          ws.companies['company-1'].todayLedger.subsidyRevenueCents === sub1Start + expectedSub1,
        `Company 1 collected distance fare (${expectedFare1}c) + subsidy (${expectedSub1}c) on alighting at B`
      );
      assert(ws.stops[stopB].waiting.length === 1, 'Transferred passenger queued at B');
      assert(ws.stops[stopB].waiting[0].nextLineId === l2Id, 'Queued for Company 2 Line 2');
      assert(
        ws.stops[stopB].waiting[0].paidCompanyId === 'company-1',
        'Queued transfer preserves paidCompanyId = company-1'
      );

      // Company 2 Bus 2 arrives at B (reversing to B -> D) and boards the transferring passenger
      bus2.direction = -1;
      bus2.legIndex = ws.lines[l2Id].returnLegs.length - 1;
      bus2.dwellRemainingSec = 0;
      bus2.distanceOnLeg = ws.lines[l2Id].returnLegs[bus2.legIndex].lengthMeters - 0.5;
      bus1.dwellRemainingSec = 100;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});

      assert(
        bus2.passengers.length === 1 && bus2.passengers[0].paidCompanyId === 'company-2',
        'Passenger boarded Company 2 bus and updated paidCompanyId = company-2'
      );

      // Company 2 Bus 2 arrives at D -> pays Company 2 for B->D shortest road distance!
      bus2.dwellRemainingSec = 0;
      bus2.distanceOnLeg = ws.lines[l2Id].legs[0].lengthMeters - 0.5;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});

      const distBDKm =
        (getShortestUndirectedRoadDistanceMeters(
          ws.roadGraph,
          ws.stops[stopB].roadNodeId,
          ws.stops[stopD].roadNodeId
        ) ?? Math.hypot(ws.stops[stopD].x - ws.stops[stopB].x, ws.stops[stopD].y - ws.stops[stopB].y)) /
        1000;
      const expectedFare2 = Math.round(distBDKm * 120);
      const expectedSub2 = Math.round(distBDKm * ECONOMY_CONFIG.subsidyPerKmCents);
      assert(
        ws.companies['company-2'].todayLedger.fareRevenueCents === rev2Start + expectedFare2 &&
          ws.companies['company-2'].todayLedger.subsidyRevenueCents === sub2Start + expectedSub2,
        `Company 2 must collect distance fare (${expectedFare2}c) + subsidy (${expectedSub2}c) on inter-company transfer alighting`
      );

      // 3. Verify intra-company transfer pays ONLY incremental shortest-road deltaKm (no double-charge on boarding)
      const rev1BeforeIntra = ws.companies['company-1'].todayLedger.fareRevenueCents;
      ws.stops[stopB].waiting.push({
        id: 'intra_pax',
        originStopId: stopB,
        destinationStopId: stopE,
        nextLineId: l1bId,
        nextAlighStopId: stopE,
        waitTimeSec: 0,
        maxPatienceSec: 1800,
        fareCents: 80,
        isTransfer: true,
        paidCompanyId: 'company-1',
        journeyOriginNodeId: ws.stops[stopA].roadNodeId,
        journeyOriginX: ws.stops[stopA].x,
        journeyOriginY: ws.stops[stopA].y,
        paidStraightKm: distABKm,
      });
      bus1b.direction = -1;
      bus1b.legIndex = ws.lines[l1bId].returnLegs.length - 1;
      bus1b.dwellRemainingSec = 0;
      bus1b.distanceOnLeg = ws.lines[l1bId].returnLegs[bus1b.legIndex].lengthMeters - 0.5;
      bus2.dwellRemainingSec = 100;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});

      assert(bus1b.passengers.length === 1, 'Intra-company transfer boarded Line 1b');
      assert(
        ws.companies['company-1'].todayLedger.fareRevenueCents === rev1BeforeIntra,
        'Intra-company transfer does not charge fare on boarding'
      );

      bus1b.dwellRemainingSec = 0;
      bus1b.distanceOnLeg = ws.lines[l1bId].legs[0].lengthMeters - 0.5;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});
      const distAEKm =
        (getShortestUndirectedRoadDistanceMeters(
          ws.roadGraph,
          ws.stops[stopA].roadNodeId,
          ws.stops[stopE].roadNodeId
        ) ?? Math.hypot(ws.stops[stopE].x - ws.stops[stopA].x, ws.stops[stopE].y - ws.stops[stopA].y)) /
        1000;
      const expectedDeltaFare = Math.round(Math.max(0, distAEKm - distABKm) * 80);
      assert(
        ws.companies['company-1'].todayLedger.fareRevenueCents === rev1BeforeIntra + expectedDeltaFare,
        `Intra-company transfer must only charge incremental deltaKm (${expectedDeltaFare}c), got ${ws.companies['company-1'].todayLedger.fareRevenueCents - rev1BeforeIntra}c`
      );
    });

    // ---------------------------------------------------------------------------
    // 13. Regression: Paired / Neighboring Stops Pick Correct Side Without Terminal Detour
    // ---------------------------------------------------------------------------
    test('Cell-level Logit chooses the direct side of a paired opposite-curb stop without terminal detour', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();

      // Build paired corridor along y = 0: West (-320, 0) <-> Mid (-60, 0, bidirectional!) <-> East (320, 0)
      const coords = [
        { x: -320, y: 0, bidir: false, label: 'West' },
        { x: -60, y: 0, bidir: true, label: 'Mid' },
        { x: 320, y: 0, bidir: false, label: 'East' },
      ];
      const drafts: PlannedStopDraft[] = coords.map((c, i) => {
        const proj = projectPointToRoadGraph(ws.roadGraph, c.x, c.y, 60, false);
        assert(proj !== null && proj.isValidStopSpot, `Valid spot for ${c.label}`);
        return {
          tempId: `p13_${i}`,
          stopKind: 'bus',
          edgeId: proj!.edgeId,
          distAlongEdge: proj!.distAlongEdge,
          snapX: proj!.snapX,
          snapY: proj!.snapY,
          curbX: proj!.curbX,
          curbY: proj!.curbY,
          headingRad: proj!.headingRad,
          bidirectional: c.bidir && !proj!.isOneWay,
          isOneWay: proj!.isOneWay,
          oppositeCurbX: proj!.oppositeCurbX,
          oppositeCurbY: proj!.oppositeCurbY,
          oppositeHeadingRad: proj!.oppositeHeadingRad,
          label: c.label,
        };
      });

      const buildRes = engine.dispatch({
        type: 'BUILD_PLANNED_LINE',
        companyId: 'company-1',
        mode: 'bus',
        isLoop: false,
        stops: drafts,
      });
      assert(buildRes.ok && Boolean(buildRes.createdId), `BUILD_PLANNED_LINE failed: ${buildRes.reason}`);
      const lineId = buildRes.createdId!;
      assert(
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId }).ok,
        'Bus bought for paired corridor'
      );

      const line = ws.lines[lineId];
      // Circuit order is [West, MidEastbound, East, MidWestbound]
      assert(line.stopIds.length === 4, `Expected 4 stops on paired corridor, got ${line.stopIds.length}`);
      const [westId, midEastId, eastId, midWestId] = line.stopIds;
      assert(
        ws.stops[midEastId].pairedStopId === midWestId,
        'Mid stops are paired across the street'
      );

      const router = new TransitRouter();
      const flows = getCachedPassengerFlows(ws, router);
      const flowOf = (from: string, to: string): number =>
        flows
          .filter((f) => f.fromStopId === from && f.toStopId === to)
          .reduce((acc, f) => acc + f.flowPerSec, 0);

      const directToEast = flowOf(midEastId, eastId);
      const detourToEast = flowOf(midWestId, eastId);
      assert(directToEast > 0, 'Direct eastbound mid-stop should have positive flow to East');
      assert(
        directToEast / (directToEast + detourToEast) > 0.85,
        `Expected >85% of East-bound flow to use MidEastbound, got ${(
          (directToEast / Math.max(1e-9, directToEast + detourToEast)) *
          100
        ).toFixed(1)}%`
      );

      const directToWest = flowOf(midWestId, westId);
      const detourToWest = flowOf(midEastId, westId);
      assert(directToWest > 0, 'Direct westbound mid-stop should have positive flow to West');
      assert(
        directToWest / (directToWest + detourToWest) > 0.85,
        `Expected >85% of West-bound flow to use MidWestbound, got ${(
          (directToWest / Math.max(1e-9, directToWest + detourToWest)) *
          100
        ).toFixed(1)}%`
      );
    });

    // ---------------------------------------------------------------------------
    // 14. Regression: Two Competing Lines With Close Headways Split Flow (Not 100/0)
    // ---------------------------------------------------------------------------
    test('Top-3 TransitRouter + Logit splits demand between two competing lines with close headways', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();

      const buildStopAt = (x: number, y: number, name: string): string => {
        const proj = projectPointToRoadGraph(ws.roadGraph, x, y, 60, false);
        assert(proj !== null && proj.isValidStopSpot, `Valid spot for ${name}`);
        const res = engine.dispatch({
          type: 'BUILD_STOP',
          companyId: 'company-1',
          edgeId: proj!.edgeId,
          distAlongEdge: proj!.distAlongEdge,
          snapX: proj!.snapX,
          snapY: proj!.snapY,
          name,
        });
        assert(res.ok && Boolean(res.createdId), `BUILD_STOP ${name} failed`);
        return res.createdId!;
      };

      const stopA = buildStopAt(-320, 0, 'West Plaza');
      const stopB = buildStopAt(320, 0, 'East Station');

      const l1Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      const l2Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      assert(
        engine.dispatch({
          type: 'SET_LINE_STOPS',
          companyId: 'company-1',
          lineId: l1Id,
          stopIds: [stopA, stopB],
          isLoop: false,
        }).ok &&
          engine.dispatch({
            type: 'SET_LINE_STOPS',
            companyId: 'company-1',
            lineId: l2Id,
            stopIds: [stopA, stopB],
            isLoop: false,
          }).ok,
        'Both parallel lines configured'
      );

      // Line 1: 2 minibuses (slightly faster), Line 2: 2 diesel buses (close headway)
      assert(
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'minibus', lineId: l1Id }).ok &&
          engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'minibus', lineId: l1Id }).ok &&
          engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: l2Id }).ok &&
          engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: l2Id }).ok,
        'Fleet purchased for both competing lines'
      );

      const router = new TransitRouter();
      const v0 = router.getVersion();
      router.invalidate();
      assert(router.getVersion() === v0 + 1, 'TransitRouter.invalidate() increments version');

      const alts = router.findRoutes(ws, stopA, stopB, false);
      assert(alts.length === 2, `Expected 2 competing alternatives, got ${alts.length}`);
      assert(alts[0].firstLineId !== alts[1].firstLineId, 'Alternatives have distinct firstLineId');
      assert(
        alts[0].generalizedCostSec <= alts[1].generalizedCostSec,
        'Alternatives sorted by ascending generalizedCostSec'
      );

      const flows = getCachedPassengerFlows(ws, router);
      const f1 = flows.find((f) => f.fromStopId === stopA && f.toStopId === stopB && f.firstLineId === l1Id);
      const f2 = flows.find((f) => f.fromStopId === stopA && f.toStopId === stopB && f.firstLineId === l2Id);
      assert(f1 !== undefined && f1.flowPerSec > 0, 'Line 1 receives positive flow');
      assert(f2 !== undefined && f2.flowPerSec > 0, 'Line 2 receives positive flow');
      const share1 = f1!.flowPerSec / (f1!.flowPerSec + f2!.flowPerSec);
      assert(
        share1 > 0.3 && share1 < 0.7,
        `Expected balanced Logit split between close competing lines (30-70%), got ${(share1 * 100).toFixed(1)}%`
      );
    });

    // ---------------------------------------------------------------------------
    // 15. Regression: Boarding Parallel Same-Direction Line at a Shared Stop
    // ---------------------------------------------------------------------------
    test('Waiting passenger boards arriving parallel bus if direction, inter-company rule, and fare (<=1.25x) match', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();
      engine.addCompany('company-2', 'ПремиумТранс', '#f97316', false);

      const buildStopAt = (x: number, y: number, name: string): string => {
        const proj = projectPointToRoadGraph(ws.roadGraph, x, y, 60, false);
        assert(proj !== null && proj.isValidStopSpot, `Valid spot for ${name}`);
        const res = engine.dispatch({
          type: 'BUILD_STOP',
          companyId: 'company-1',
          edgeId: proj!.edgeId,
          distAlongEdge: proj!.distAlongEdge,
          snapX: proj!.snapX,
          snapY: proj!.snapY,
          name,
        });
        assert(res.ok && Boolean(res.createdId), `BUILD_STOP ${name} failed`);
        return res.createdId!;
      };

      const stopA = buildStopAt(-320, 0, 'Stop A');
      const stopB = buildStopAt(-60, 0, 'Stop B');
      const stopC = buildStopAt(320, 0, 'Stop C');

      const l1Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      const l2Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      const l3Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      const l4Co2Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-2', mode: 'bus' }).createdId!;

      assert(
        engine.dispatch({
          type: 'SET_LINE_STOPS',
          companyId: 'company-1',
          lineId: l1Id,
          stopIds: [stopA, stopB],
          isLoop: false,
        }).ok &&
          engine.dispatch({
            type: 'SET_LINE_STOPS',
            companyId: 'company-1',
            lineId: l2Id,
            stopIds: [stopA, stopB, stopC],
            isLoop: false,
          }).ok &&
          engine.dispatch({
            type: 'SET_LINE_STOPS',
            companyId: 'company-1',
            lineId: l3Id,
            stopIds: [stopA, stopB],
            isLoop: false,
          }).ok &&
          engine.dispatch({
            type: 'SET_LINE_STOPS',
            companyId: 'company-2',
            lineId: l4Co2Id,
            stopIds: [stopA, stopB],
            isLoop: false,
          }).ok,
        'Parallel test lines configured'
      );

      engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-1', lineId: l1Id, fareCents: 80 });
      engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-1', lineId: l2Id, fareCents: 95 }); // <= 80 * 1.25 (100)
      engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-1', lineId: l3Id, fareCents: 130 }); // > 100 (too pricey)
      engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-2', lineId: l4Co2Id, fareCents: 80 });

      const bus1 = ws.buses[
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: l1Id }).createdId!
      ];
      const bus2 = ws.buses[
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: l2Id }).createdId!
      ];
      const bus3 = ws.buses[
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: l3Id }).createdId!
      ];
      const bus4 = ws.buses[
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-2', modelId: 'diesel', lineId: l4Co2Id }).createdId!
      ];

      const router = new TransitRouter();
      const finance = new FinanceManager();
      let seq = 1;
      const nextId = () => `t15_${seq++}`;

      for (const st of Object.values(ws.stops)) st.waiting = [];
      ws.stops[stopA].waiting.push(
        {
          id: 'pax_to_B',
          originStopId: stopA,
          destinationStopId: stopB,
          nextLineId: l1Id,
          nextAlighStopId: stopB,
          waitTimeSec: 0,
          maxPatienceSec: 1800,
          fareCents: 80,
          isTransfer: false,
        },
        {
          id: 'pax_to_C_via_B',
          originStopId: stopA,
          destinationStopId: stopC,
          nextLineId: l1Id,
          nextAlighStopId: stopB,
          waitTimeSec: 0,
          maxPatienceSec: 1800,
          fareCents: 80,
          isTransfer: true,
          paidCompanyId: 'company-1',
        }
      );

      // 1. Expensive parallel line 3 (€1.30 > €1.00) arrives at A -> nobody boards
      bus1.dwellRemainingSec = 100;
      bus2.dwellRemainingSec = 100;
      bus4.dwellRemainingSec = 100;
      bus3.direction = -1;
      bus3.legIndex = ws.lines[l3Id].returnLegs.length - 1;
      bus3.dwellRemainingSec = 0;
      bus3.distanceOnLeg = ws.lines[l3Id].returnLegs[bus3.legIndex].lengthMeters - 0.5;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});
      assert(bus3.passengers.length === 0, 'Passengers must reject parallel line with fare > 1.25x');
      assert(ws.stops[stopA].waiting.length === 2, 'Both passengers remain waiting');

      // 2. With allowInterCompanyTransfers = false, Company 2 parallel bus must NOT board passenger who already paid Company 1
      ws.allowInterCompanyTransfers = false;
      bus3.dwellRemainingSec = 100;
      bus4.direction = -1;
      bus4.legIndex = ws.lines[l4Co2Id].returnLegs.length - 1;
      bus4.dwellRemainingSec = 0;
      bus4.distanceOnLeg = ws.lines[l4Co2Id].returnLegs[bus4.legIndex].lengthMeters - 0.5;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});
      assert(
        bus4.passengers.length === 1 && bus4.passengers[0].destinationStopId === stopB,
        'Unpaid pax_to_B can board Company 2 parallel line, but paid Company 1 transfer pax must stay'
      );
      assert(
        ws.stops[stopA].waiting.length === 1 && ws.stops[stopA].waiting[0].id === 'pax_to_C_via_B',
        'Company 1 transfer passenger respects allowInterCompanyTransfers=false'
      );

      // Re-add pax_to_B to also verify normal parallel boarding + direct-to-destination upgrade on Line 2
      ws.stops[stopA].waiting.push({
        id: 'pax_to_B_2',
        originStopId: stopA,
        destinationStopId: stopB,
        nextLineId: l1Id,
        nextAlighStopId: stopB,
        waitTimeSec: 0,
        maxPatienceSec: 1800,
        fareCents: 80,
        isTransfer: false,
      });

      // 3. Affordable same-company parallel Line 2 (€2.00 <= €2.25, A -> B -> C) arrives at A
      bus4.dwellRemainingSec = 100;
      bus2.direction = -1;
      bus2.legIndex = ws.lines[l2Id].returnLegs.length - 1;
      bus2.dwellRemainingSec = 0;
      bus2.distanceOnLeg = ws.lines[l2Id].returnLegs[bus2.legIndex].lengthMeters - 0.5;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});

      assert(ws.stops[stopA].waiting.length === 0, 'Both passengers boarded parallel Line 2');
      assert(bus2.passengers.length === 2, 'Bus 2 now carries both passengers');
      const upgraded = bus2.passengers.find((p) => p.destinationStopId === stopC);
      const directB = bus2.passengers.find((p) => p.destinationStopId === stopB);
      assert(
        upgraded !== undefined && upgraded.alightStopId === stopC,
        'Passenger boarding parallel line that reaches final destination upgrades alightStopId to destinationStopId (C)'
      );
      assert(
        directB !== undefined && directB.alightStopId === stopB,
        'Parallel passenger headed to B keeps alightStopId = B'
      );
    });

    // ---------------------------------------------------------------------------
    // 16. Regression: Opposite-Direction Loop Line Detour Rejected on Parallel Boarding
    // ---------------------------------------------------------------------------
    test('Passenger waiting for short clockwise loop leg does not board counter-clockwise detour loop bus', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();

      const buildStopAt = (x: number, y: number, name: string): string => {
        const proj = projectPointToRoadGraph(ws.roadGraph, x, y, 60, false);
        assert(proj !== null && proj.isValidStopSpot, `Valid spot for ${name}`);
        const res = engine.dispatch({
          type: 'BUILD_STOP',
          companyId: 'company-1',
          edgeId: proj!.edgeId,
          distAlongEdge: proj!.distAlongEdge,
          snapX: proj!.snapX,
          snapY: proj!.snapY,
          name,
        });
        assert(res.ok && Boolean(res.createdId), `BUILD_STOP ${name} failed`);
        return res.createdId!;
      };

      // 4 mid-block stops on two-way roads forming a wide square loop
      const s0 = buildStopAt(-105, 0, 'Loop N');
      const s1 = buildStopAt(210, -105, 'Loop E');
      const s2 = buildStopAt(-105, -420, 'Loop S');
      const s3 = buildStopAt(-420, -105, 'Loop W');

      const cwLineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      const ccwLineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;

      assert(
        engine.dispatch({
          type: 'SET_LINE_STOPS',
          companyId: 'company-1',
          lineId: cwLineId,
          stopIds: [s0, s1, s2, s3],
          isLoop: true,
        }).ok &&
          engine.dispatch({
            type: 'SET_LINE_STOPS',
            companyId: 'company-1',
            lineId: ccwLineId,
            stopIds: [s0, s3, s2, s1],
            isLoop: true,
          }).ok,
        'CW and CCW loop lines created'
      );

      engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-1', lineId: cwLineId, fareCents: 180 });
      engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-1', lineId: ccwLineId, fareCents: 180 });

      // 2 buses on CW line so planned CW travel time (wait + 1 leg) is much faster than CCW 3-leg detour
      const cwBus1 = ws.buses[
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: cwLineId }).createdId!
      ];
      const cwBus2 = ws.buses[
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: cwLineId }).createdId!
      ];
      const ccwBus = ws.buses[
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: ccwLineId }).createdId!
      ];

      const router = new TransitRouter();
      const finance = new FinanceManager();
      let seq = 1;
      const nextId = () => `t16_${seq++}`;

      const routes = router.findRoutes(ws, s0, s1, false);
      const cwRoute = routes.find((r) => r.firstLineId === cwLineId);
      assert(cwRoute !== undefined && cwRoute.reachable, 'CW route from s0 to s1 is reachable');

      for (const st of Object.values(ws.stops)) st.waiting = [];
      ws.stops[s0].waiting.push({
        id: 'pax_cw_1hop',
        originStopId: s0,
        destinationStopId: s1,
        nextLineId: cwLineId,
        nextAlighStopId: s1,
        waitTimeSec: 0,
        maxPatienceSec: 1800,
        fareCents: 180,
        isTransfer: false,
      });

      // Bring CCW bus into s0 (leg whose toStopId === s0)
      const ccwLine = ws.lines[ccwLineId];
      const ccwArriveIdx = ccwLine.legs.findIndex((l) => l.toStopId === s0);
      assert(ccwArriveIdx >= 0, 'Found CCW leg arriving at s0');
      cwBus1.dwellRemainingSec = 100;
      cwBus2.dwellRemainingSec = 100;
      ccwBus.direction = 1;
      ccwBus.legIndex = ccwArriveIdx;
      ccwBus.dwellRemainingSec = 0;
      ccwBus.distanceOnLeg = ccwLine.legs[ccwArriveIdx].lengthMeters - 0.5;

      stepBuses(ws, 1.0, router, finance, nextId, () => {});
      assert(
        ccwBus.passengers.length === 0,
        'Passenger must NOT board counter-clockwise loop bus that takes a long 3-leg detour around the loop'
      );
      assert(ws.stops[s0].waiting.length === 1, 'Passenger remains waiting at s0 for CW loop bus');

      // Now bring planned CW bus into s0 -> passenger boards it directly
      const cwLine = ws.lines[cwLineId];
      const cwArriveIdx = cwLine.legs.findIndex((l) => l.toStopId === s0);
      assert(cwArriveIdx >= 0, 'Found CW leg arriving at s0');
      ccwBus.dwellRemainingSec = 100;
      cwBus1.direction = 1;
      cwBus1.legIndex = cwArriveIdx;
      cwBus1.dwellRemainingSec = 0;
      cwBus1.distanceOnLeg = cwLine.legs[cwArriveIdx].lengthMeters - 0.5;

      stepBuses(ws, 1.0, router, finance, nextId, () => {});
      assert(
        cwBus1.passengers.length === 1 && cwBus1.passengers[0].alightStopId === s1,
        'Passenger boards planned clockwise loop bus heading directly to s1'
      );
      assert(ws.stops[s0].waiting.length === 0, 'Stop queue cleared after CW bus picks up passenger');
    });

    // ---------------------------------------------------------------------------
    // 17. Regression: Free Intra-Company Transfer Protected Against Paid Parallel Competitor
    // ---------------------------------------------------------------------------
    test('Transferring passenger waiting for free own-company line skips paid parallel competitor even when inter-company transfers are allowed', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();
      engine.addCompany('company-2', 'КонкурентЭкспресс', '#22c55e', false);
      ws.allowInterCompanyTransfers = true;

      const buildStopAt = (x: number, y: number, name: string): string => {
        const proj = projectPointToRoadGraph(ws.roadGraph, x, y, 60, false);
        assert(proj !== null && proj.isValidStopSpot, `Valid spot for ${name}`);
        const res = engine.dispatch({
          type: 'BUILD_STOP',
          companyId: 'company-1',
          edgeId: proj!.edgeId,
          distAlongEdge: proj!.distAlongEdge,
          snapX: proj!.snapX,
          snapY: proj!.snapY,
          name,
        });
        assert(res.ok && Boolean(res.createdId), `BUILD_STOP ${name} failed`);
        return res.createdId!;
      };

      const stopA = buildStopAt(-320, 0, 'Hub West');
      const stopB = buildStopAt(-60, 0, 'Transfer Hub');
      const stopC = buildStopAt(320, 0, 'Hub East');

      const line1bId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      const line2Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-2', mode: 'bus' }).createdId!;

      assert(
        engine.dispatch({
          type: 'SET_LINE_STOPS',
          companyId: 'company-1',
          lineId: line1bId,
          stopIds: [stopB, stopC],
          isLoop: false,
        }).ok &&
          engine.dispatch({
            type: 'SET_LINE_STOPS',
            companyId: 'company-2',
            lineId: line2Id,
            stopIds: [stopB, stopC],
            isLoop: false,
          }).ok,
        'Parallel Company 1 and Company 2 transfer legs configured'
      );

      engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-1', lineId: line1bId, fareCents: 180 });
      engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-2', lineId: line2Id, fareCents: 180 });

      const bus1b = ws.buses[
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: line1bId }).createdId!
      ];
      const bus2 = ws.buses[
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-2', modelId: 'diesel', lineId: line2Id }).createdId!
      ];

      const router = new TransitRouter();
      const finance = new FinanceManager();
      let seq = 1;
      const nextId = () => `t17_${seq++}`;

      for (const st of Object.values(ws.stops)) st.waiting = [];
      ws.stops[stopB].waiting.push({
        id: 'pax_free_c1_transfer',
        originStopId: stopA,
        destinationStopId: stopC,
        nextLineId: line1bId,
        nextAlighStopId: stopC,
        waitTimeSec: 0,
        maxPatienceSec: 1800,
        fareCents: 180,
        isTransfer: true,
        paidCompanyId: 'company-1',
      });

      // Company 2's parallel bus arrives at stopB heading to stopC -> must NOT steal Company 1's free transfer
      bus1b.dwellRemainingSec = 100;
      bus2.direction = -1;
      bus2.legIndex = ws.lines[line2Id].returnLegs.length - 1;
      bus2.dwellRemainingSec = 0;
      bus2.distanceOnLeg = ws.lines[line2Id].returnLegs[bus2.legIndex].lengthMeters - 0.5;

      stepBuses(ws, 1.0, router, finance, nextId, () => {});
      assert(
        bus2.passengers.length === 0 && bus2.todayRevenueCents === 0,
        'Free intra-company transfer passenger must NOT board paid competitor parallel bus'
      );
      assert(
        ws.stops[stopB].waiting.length === 1 && ws.stops[stopB].waiting[0].id === 'pax_free_c1_transfer',
        'Transferring passenger remains waiting for their free Company 1 line'
      );

      // Company 1's planned line arrives -> passenger boards free
      bus2.dwellRemainingSec = 100;
      bus1b.direction = -1;
      bus1b.legIndex = ws.lines[line1bId].returnLegs.length - 1;
      bus1b.dwellRemainingSec = 0;
      bus1b.distanceOnLeg = ws.lines[line1bId].returnLegs[bus1b.legIndex].lengthMeters - 0.5;

      stepBuses(ws, 1.0, router, finance, nextId, () => {});
      assert(
        bus1b.passengers.length === 1 && bus1b.passengers[0].alightStopId === stopC,
        'Passenger boards Company 1 planned line'
      );
      assert(bus1b.todayRevenueCents === 0, 'Intra-company transfer remains free (0 additional fare)');
      assert(ws.stops[stopB].waiting.length === 0, 'Stop queue empty after boarding Company 1 line');
    });

    // ---------------------------------------------------------------------------
    // 42. Explainable Logit Mode-Split Breakdown & Stop X-Ray Diagnosis
    // ---------------------------------------------------------------------------
    test('Logit mode-split sums strictly to 100% and responds monotonically to fare, wait time, and congestion', () => {
      const cases: Array<[number, number, number, number, number]> = [
        [250, 220, 0, 25, 0],
        [850, 420, 0, 25, 0],
        [1400, 620, 1, 45, 180],
        [2600, 900, 2, 75, 320],
        [1200, 350, 0, 15, 0],
      ];
      for (const [dist, tSec, tr, fare, delay] of cases) {
        const split = computeModeSplitBreakdown(dist, tSec, tr, fare, delay);
        assert(
          split.transitPct + split.carPct + split.walkPct === 100,
          `Mode split must sum to 100, got ${split.transitPct}+${split.carPct}+${split.walkPct}`
        );
        assert(
          split.transitPct >= 0 && split.carPct >= 0 && split.walkPct >= 0,
          'Mode split percentages must be non-negative'
        );
      }

      const base = computeModeSplitBreakdown(1200, 480, 0, 80, 0);
      const fasterWait = computeModeSplitBreakdown(1200, 260, 0, 80, 0);
      const congested = computeModeSplitBreakdown(1200, 480, 0, 80, 240);
      const pricey = computeModeSplitBreakdown(1200, 480, 0, 220, 0);

      assert(
        fasterWait.transitPct > base.transitPct,
        `Shorter wait/ride must boost transitPct (${base.transitPct}% -> ${fasterWait.transitPct}%)`
      );
      assert(
        congested.transitPct < base.transitPct,
        `Traffic congestion must reduce transitPct (${base.transitPct}% -> ${congested.transitPct}%)`
      );
      assert(
        pricey.transitPct < base.transitPct,
        `Raising fare €0.80/km -> €2.20/km must reduce transitPct (${base.transitPct}% -> ${pricey.transitPct}%)`
      );

      // Stop X-Ray analytics must expose modeSplit + non-empty Russian diagnosis
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', true);
      const ws = engine.getState();
      const stopId = Object.keys(ws.stops)[0];
      const stopAnalytics = computeStopDetailedAnalytics(ws, stopId)!;
      assert(
        stopAnalytics.modeSplit.transitPct +
          stopAnalytics.modeSplit.carPct +
          stopAnalytics.modeSplit.walkPct ===
          100,
        'StopDetailedAnalytics modeSplit must sum to 100%'
      );
      assert(stopAnalytics.modeSplitDiagnosis.length > 10, 'StopDetailedAnalytics must include explainable modeSplitDiagnosis');
    });

    // ---------------------------------------------------------------------------
    // 51. Regression: Prompt Per-Stop Passenger Spawning & Bidirectional Terminal Stops
    // ---------------------------------------------------------------------------
    test('Multi-stop lines spawn passengers promptly via per-stop reservoirs and bidirectional terminal stops stay valid', () => {
      const tile = makeDenseEuropeanCityTile();

      // 1) Multi-stop (6 stops, 30 OD pairs) line must spawn passengers promptly at 1x speed
      //    instead of starving for minutes behind 30 cold-start zero-initialized OD reservoirs.
      const runMultiStop = () => {
        const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
        const ws = engine.getState();
        const coords = [
          { x: -360, y: -210 },
          { x: -120, y: -210 },
          { x: 120, y: -210 },
          { x: 360, y: 0 },
          { x: 120, y: 210 },
          { x: -360, y: 210 },
        ];
        const stopIds = coords.map((c, idx) => {
          const p = projectPointToRoadGraph(ws.roadGraph, c.x, c.y, 80, false)!;
          assert(p !== null && p.isValidStopSpot, `Valid stop spot #${idx}`);
          const r = engine.dispatch({
            type: 'BUILD_STOP',
            companyId: 'company-1',
            edgeId: p.edgeId,
            distAlongEdge: p.distAlongEdge,
            snapX: p.snapX,
            snapY: p.snapY,
            name: `Multi-${idx}`,
          });
          assert(r.ok && Boolean(r.createdId), `BUILD_STOP Multi-${idx} failed`);
          return r.createdId!;
        });

        const lineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
        assert(
          engine.dispatch({
            type: 'SET_LINE_STOPS',
            companyId: 'company-1',
            lineId,
            stopIds,
            isLoop: false,
          }).ok,
          '6-stop line configured'
        );
        assert(
          engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId }).ok,
          'Bus purchased for 6-stop line'
        );

        let firstPaxRealSec = Infinity;
        for (let tick = 1; tick <= 600; tick++) {
          engine.advanceRealTime(0.05); // 30 real seconds at 1x speed
          const snap = engine.getHudSnapshot('company-1');
          if (firstPaxRealSec === Infinity && (snap.totalWaiting > 0 || snap.totalPassengersCarried > 0)) {
            firstPaxRealSec = tick * 0.05;
          }
        }
        const snap = engine.getHudSnapshot('company-1');
        const resKeys = Object.keys(ws.reservoirs);
        return {
          firstPaxRealSec,
          totalWaiting: snap.totalWaiting,
          totalCarried: snap.totalPassengersCarried,
          resKeys,
          stopIds,
          engine,
          ws,
        };
      };

      const runA = runMultiStop();
      const runB = runMultiStop();
      assert(
        runA.firstPaxRealSec <= 25,
        `Expected first passenger on 6-stop line within 25 real sec at 1x, got ${runA.firstPaxRealSec}s`
      );
      assert(
        runA.totalWaiting + runA.totalCarried >= 2,
        `Expected >= 2 passengers spawned within 30 real sec, got ${runA.totalWaiting + runA.totalCarried}`
      );
      assert(
        runA.resKeys.length <= runA.stopIds.length && runA.resKeys.every((k) => k.startsWith('stop:')),
        `Expected O(stops) per-stop reservoirs, got ${runA.resKeys.length} keys`
      );
      assert(
        runA.firstPaxRealSec === runB.firstPaxRealSec &&
          runA.totalWaiting === runB.totalWaiting &&
          runA.totalCarried === runB.totalCarried,
        'Per-stop reservoir weighted sampling must remain bit-for-bit deterministic for identical seeds'
      );

      // Removing a stop must prune its `stop:<id>` reservoir
      const removedStopId = runA.stopIds[0];
      assert(
        runA.engine.dispatch({ type: 'REMOVE_STOP', companyId: 'company-1', stopId: removedStopId }).ok,
        'REMOVE_STOP succeeds'
      );
      assert(
        runA.ws.reservoirs[`stop:${removedStopId}`] === undefined,
        'REMOVE_STOP must prune per-stop reservoir key'
      );

      // 2) BUILD_PLANNED_LINE with bidirectional=true on ALL stops (including terminals) must NOT be broken
      const engine2 = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws2 = engine2.getState();
      const bidirCoords = [
        { x: -360, y: 0, label: 'West Term' },
        { x: -120, y: 0, label: 'Mid' },
        { x: 360, y: 0, label: 'East Term' },
      ];
      const bidirDrafts: PlannedStopDraft[] = bidirCoords.map((c, idx) => {
        const p = projectPointToRoadGraph(ws2.roadGraph, c.x, c.y, 80, false)!;
        assert(p !== null && p.isValidStopSpot && !p.isOneWay, `Valid two-way spot for ${c.label}`);
        return {
          tempId: `bd_${idx}`,
          stopKind: 'bus',
          edgeId: p.edgeId,
          distAlongEdge: p.distAlongEdge,
          snapX: p.snapX,
          snapY: p.snapY,
          curbX: p.curbX,
          curbY: p.curbY,
          headingRad: p.headingRad,
          bidirectional: true,
          isOneWay: p.isOneWay,
          oppositeCurbX: p.oppositeCurbX,
          oppositeCurbY: p.oppositeCurbY,
          oppositeHeadingRad: p.oppositeHeadingRad,
          label: c.label,
        };
      });

      const buildRes = engine2.dispatch({
        type: 'BUILD_PLANNED_LINE',
        companyId: 'company-1',
        mode: 'bus',
        isLoop: false,
        stops: bidirDrafts,
      });
      assert(buildRes.ok && Boolean(buildRes.createdId), `Bidirectional BUILD_PLANNED_LINE failed: ${buildRes.reason}`);
      const bidirLine = ws2.lines[buildRes.createdId!];
      assert(
        !bidirLine.isBroken && bidirLine.issues.length === 0,
        `Bidirectional terminal stops must NOT break line: ${JSON.stringify(bidirLine.issues)}`
      );
      assert(
        engine2.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: bidirLine.id }).ok,
        'Buy bus on bidirectional terminal line'
      );

      for (let tick = 0; tick < 2400; tick++) {
        engine2.advanceRealTime(0.05); // 2 real min at 1x
      }
      const snap2 = engine2.getHudSnapshot('company-1');
      assert(
        snap2.totalPassengersCarried > 0 && snap2.todayLedger.fareRevenueCents > 0,
        `Bidirectional terminal line must spawn, board, and carry passengers (carried=${snap2.totalPassengersCarried}, waiting=${snap2.totalWaiting})`
      );
    });

    // ---------------------------------------------------------------------------
    // 52. Distance-Based Alighting Fare, City Subsidy, <150m Exemption & Triangle Transfer Anti-Exploit
    // ---------------------------------------------------------------------------
    test('Distance-based alighting pays (fare + subsidy) * deltaKm, skips <150m hops, and blocks triangle transfer exploit', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();

      const buildStopAt = (x: number, y: number, name: string): string => {
        const proj = projectPointToRoadGraph(ws.roadGraph, x, y, 60, false);
        assert(proj !== null && proj.isValidStopSpot, `Valid road spot for ${name}`);
        const res = engine.dispatch({
          type: 'BUILD_STOP',
          companyId: 'company-1',
          edgeId: proj!.edgeId,
          distAlongEdge: proj!.distAlongEdge,
          snapX: proj!.snapX,
          snapY: proj!.snapY,
          name,
        });
        assert(res.ok && Boolean(res.createdId), `BUILD_STOP ${name} failed`);
        return res.createdId!;
      };

      const sA = buildStopAt(-360, 0, 'Origin West');
      const sNear = buildStopAt(-260, 0, 'Too Close Hop'); // ~100 m (< 150 m minPaidDistanceKm)
      const sMid = buildStopAt(-60, 0, 'Backtrack Mid'); // ~300 m from sA
      const sFar = buildStopAt(320, 0, 'Far East'); // ~680 m from sA

      const distANearKm =
        Math.hypot(ws.stops[sNear].x - ws.stops[sA].x, ws.stops[sNear].y - ws.stops[sA].y) / 1000;
      const distAMidKm =
        Math.hypot(ws.stops[sMid].x - ws.stops[sA].x, ws.stops[sMid].y - ws.stops[sA].y) / 1000;
      const distAFarKm =
        Math.hypot(ws.stops[sFar].x - ws.stops[sA].x, ws.stops[sFar].y - ws.stops[sA].y) / 1000;

      assert(
        distANearKm < ECONOMY_CONFIG.minPaidDistanceKm,
        `sA->sNear must be < minPaidDistanceKm (${distANearKm.toFixed(3)} km)`
      );
      assert(
        distAFarKm > distAMidKm + 0.2,
        `sFar must be further from sA than sMid (${distAFarKm.toFixed(3)} > ${distAMidKm.toFixed(3)})`
      );

      // Line 1: sA -> sNear -> sFar
      const l1Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      assert(
        engine.dispatch({
          type: 'SET_LINE_STOPS',
          companyId: 'company-1',
          lineId: l1Id,
          stopIds: [sA, sNear, sFar],
          isLoop: false,
        }).ok,
        'Configure Line 1 (sA -> sNear -> sFar)'
      );
      // Line 2: sFar -> sMid (backtracking leg within the same company)
      const l2Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      assert(
        engine.dispatch({
          type: 'SET_LINE_STOPS',
          companyId: 'company-1',
          lineId: l2Id,
          stopIds: [sFar, sMid],
          isLoop: false,
        }).ok,
        'Configure Line 2 (sFar -> sMid)'
      );

      const bus1 = ws.buses[
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: l1Id }).createdId!
      ];
      const bus2 = ws.buses[
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: l2Id }).createdId!
      ];

      const router = new TransitRouter();
      const finance = new FinanceManager();
      let seq = 1;
      const nextId = () => `t52_${seq++}`;

      for (const st of Object.values(ws.stops)) st.waiting = [];
      const company = ws.companies['company-1'];
      company.todayLedger.fareRevenueCents = 0;
      company.todayLedger.subsidyRevenueCents = 0;
      company.todayLedger.totalPaxKm = 0;

      // 1) Short hop < 150 m (sA -> sNear): must earn 0 fare and 0 subsidy
      ws.stops[sA].waiting.push({
        id: 'pax_short',
        originStopId: sA,
        destinationStopId: sNear,
        nextLineId: l1Id,
        nextAlighStopId: sNear,
        waitTimeSec: 0,
        maxPatienceSec: 1800,
        fareCents: DEFAULT_FARE_CENTS,
        isTransfer: false,
      });

      // 2) Triangle trip: sA -> sFar on Line 1, then backtrack sFar -> sMid on Line 2
      ws.stops[sA].waiting.push({
        id: 'pax_triangle',
        originStopId: sA,
        destinationStopId: sMid,
        nextLineId: l1Id,
        nextAlighStopId: sFar,
        waitTimeSec: 0,
        maxPatienceSec: 1800,
        fareCents: DEFAULT_FARE_CENTS,
        isTransfer: false,
      });

      // Position bus1 to finish return leg at sA, reverse to forward, and board both passengers
      const l1 = ws.lines[l1Id];
      bus1.direction = -1;
      bus1.legIndex = l1.returnLegs.length - 1;
      bus1.dwellRemainingSec = 0;
      bus1.distanceOnLeg = l1.returnLegs[bus1.legIndex].lengthMeters - 0.5;
      bus2.dwellRemainingSec = 100;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});

      assert(bus1.passengers.length === 2, `Both passengers should board at sA (got ${bus1.passengers.length})`);
      assert(
        company.todayLedger.fareRevenueCents === 0 && company.todayLedger.subsidyRevenueCents === 0,
        'No revenue collected on boarding'
      );

      // Advance bus1 to sNear -> pax_short alights (<150m => 0 revenue)
      bus1.dwellRemainingSec = 0;
      bus1.distanceOnLeg = l1.legs[0].lengthMeters - 0.5;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});

      assert(bus1.passengers.length === 1, 'Short-hop passenger alighted at sNear');
      assert(
        company.todayLedger.fareRevenueCents === 0 &&
          company.todayLedger.subsidyRevenueCents === 0 &&
          company.todayLedger.totalPaxKm === 0,
        `<150m hop must pay 0 fare and 0 subsidy (fare=${company.todayLedger.fareRevenueCents}, sub=${company.todayLedger.subsidyRevenueCents}, km=${company.todayLedger.totalPaxKm})`
      );

      // Advance bus1 to sFar -> pax_triangle alights and queues for transfer on Line 2 to sMid
      bus1.dwellRemainingSec = 0;
      bus1.distanceOnLeg = l1.legs[1].lengthMeters - 0.5;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});

      const roadDistAFarKm =
        (getShortestUndirectedRoadDistanceMeters(
          ws.roadGraph,
          ws.stops[sA].roadNodeId,
          ws.stops[sFar].roadNodeId
        ) ?? distAFarKm * 1000) / 1000;
      const expectedFareAFar = Math.round(roadDistAFarKm * DEFAULT_FARE_CENTS);
      const expectedSubAFar = Math.round(roadDistAFarKm * ECONOMY_CONFIG.subsidyPerKmCents);
      assert(
        company.todayLedger.fareRevenueCents === expectedFareAFar &&
          company.todayLedger.subsidyRevenueCents === expectedSubAFar,
        `sA->sFar alighting must pay exact fare=${expectedFareAFar} & sub=${expectedSubAFar}, got fare=${company.todayLedger.fareRevenueCents} & sub=${company.todayLedger.subsidyRevenueCents}`
      );
      assert(
        Math.abs(company.todayLedger.totalPaxKm - roadDistAFarKm) < 1e-4,
        `totalPaxKm must equal roadDist(sA, sFar)=${roadDistAFarKm.toFixed(4)}, got ${company.todayLedger.totalPaxKm.toFixed(4)}`
      );

      // Verify transfer passenger at sFar retains journeyOriginNodeId=sA.roadNodeId and paidStraightKm=roadDistAFarKm
      const transferPax = ws.stops[sFar].waiting.find((p) => p.destinationStopId === sMid);
      assert(transferPax !== undefined, 'Triangle passenger must queue at sFar for transfer to sMid');
      assert(
        transferPax!.isTransfer === true &&
          transferPax!.paidCompanyId === 'company-1' &&
          Math.abs((transferPax!.paidStraightKm ?? 0) - roadDistAFarKm) < 1e-4 &&
          transferPax!.journeyOriginNodeId === ws.stops[sA].roadNodeId &&
          transferPax!.journeyOriginX === ws.stops[sA].x &&
          transferPax!.journeyOriginY === ws.stops[sA].y,
        `Transfer passenger must preserve origin sA node and paidStraightKm=${roadDistAFarKm.toFixed(4)}`
      );
      // Force next leg onto Line 2 (sFar -> sMid)
      transferPax!.nextLineId = l2Id;
      transferPax!.nextAlighStopId = sMid;

      // Bus 2 finishes return leg at sFar, boards transferPax, then delivers to sMid (backtracking closer to sA!)
      const l2 = ws.lines[l2Id];
      bus1.dwellRemainingSec = 100;
      bus2.direction = -1;
      bus2.legIndex = l2.returnLegs.length - 1;
      bus2.dwellRemainingSec = 0;
      bus2.distanceOnLeg = l2.returnLegs[bus2.legIndex].lengthMeters - 0.5;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});
      assert(bus2.passengers.length === 1, 'Bus 2 boarded transfer passenger at sFar');

      bus2.dwellRemainingSec = 0;
      bus2.distanceOnLeg = l2.legs[0].lengthMeters - 0.5;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});
      assert(bus2.passengers.length === 0, 'Transfer passenger alighted at sMid');

      // Backtrack sFar -> sMid moves CLOSER to origin sA => deltaKm = max(0, distAMidKm - roadDistAFarKm) = 0 => ZERO extra payment!
      assert(
        company.todayLedger.fareRevenueCents === expectedFareAFar &&
          company.todayLedger.subsidyRevenueCents === expectedSubAFar &&
          Math.abs(company.todayLedger.totalPaxKm - roadDistAFarKm) < 1e-4,
        `Triangle backtrack transfer must earn 0 extra fare/subsidy (fare=${company.todayLedger.fareRevenueCents} vs ${expectedFareAFar}, sub=${company.todayLedger.subsidyRevenueCents} vs ${expectedSubAFar})`
      );
    });

    // ---------------------------------------------------------------------------
    // 53. OSM Shortest-Road Distance Symmetry & Cache Invalidation + Paired-Stop Anti-Loop
    // ---------------------------------------------------------------------------
    test('OSM shortest road distance is symmetric, invalidates on edge split, and paired-stop loops never create circular riders', () => {
      const tile = makeDenseEuropeanCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();

      const coords = [
        { x: -320, y: 0, bidir: false, label: 'Stop A' },
        { x: -60, y: 0, bidir: true, label: 'Stop B' },
        { x: 320, y: 0, bidir: false, label: 'Stop C' },
      ];
      const drafts: PlannedStopDraft[] = coords.map((c, i) => {
        const proj = projectPointToRoadGraph(ws.roadGraph, c.x, c.y, 80, false)!;
        assert(proj !== null && proj.isValidStopSpot, `Projection failed for ${c.label}`);
        return {
          tempId: `t53_${i}`,
          stopKind: 'bus',
          edgeId: proj.edgeId,
          distAlongEdge: proj.distAlongEdge,
          snapX: proj.snapX,
          snapY: proj.snapY,
          curbX: proj.curbX,
          curbY: proj.curbY,
          headingRad: proj.headingRad,
          bidirectional: c.bidir && !proj.isOneWay,
          isOneWay: proj.isOneWay,
          oppositeCurbX: proj.oppositeCurbX,
          oppositeCurbY: proj.oppositeCurbY,
          oppositeHeadingRad: proj.oppositeHeadingRad,
          label: c.label,
        };
      });
      const buildRes = engine.dispatch({
        type: 'BUILD_PLANNED_LINE',
        companyId: 'company-1',
        mode: 'bus',
        isLoop: false,
        stops: drafts,
      });
      assert(buildRes.ok && Boolean(buildRes.createdId), `BUILD_PLANNED_LINE failed: ${buildRes.reason}`);
      const lineId = buildRes.createdId!;
      const line = ws.lines[lineId];
      assert(line.stopIds.length === 4, `Expected 4 stops [A, B, C, B_rev], got ${line.stopIds.length}`);
      const [stopA, stopB, stopC, stopBRev] = line.stopIds;
      assert(ws.stops[stopB].pairedStopId === stopBRev, 'Stop B must be paired with B_rev');

      // 1) Shortest undirected road distance symmetry & self-distance == 0
      const nA = ws.stops[stopA].roadNodeId;
      const nC = ws.stops[stopC].roadNodeId;
      assert(getShortestUndirectedRoadDistanceMeters(ws.roadGraph, nA, nA) === 0, 'Self road distance must be 0');
      const dAC = getShortestUndirectedRoadDistanceMeters(ws.roadGraph, nA, nC);
      const dCA = getShortestUndirectedRoadDistanceMeters(ws.roadGraph, nC, nA);
      assert(dAC !== null && dAC > 500 && dAC === dCA, `Road distance must be symmetric (A->C=${dAC}, C->A=${dCA})`);

      // Splitting an edge invalidates cache cleanly without breaking distances
      const projSplit = projectPointToRoadGraph(ws.roadGraph, 120, 0, 60, false)!;
      const newNode = splitRoadEdgeAtPoint(
        ws.roadGraph,
        projSplit.edgeId,
        projSplit.snapX,
        projSplit.snapY,
        projSplit.distAlongEdge
      );
      assert(newNode !== null, 'splitRoadEdgeAtPoint succeeded');
      const dACAfter = getShortestUndirectedRoadDistanceMeters(ws.roadGraph, nA, nC);
      assert(
        dACAfter !== null && Math.abs(dACAfter - dAC!) < 2.0,
        `Road distance after split (${dACAfter}) must match pre-split (${dAC})`
      );

      // 2) Loop [A, B, C, B_rev]: riders from A to district B MUST alight at B, NEVER loop via C to B_rev
      const buyRes = engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId });
      assert(buyRes.ok, `BUY_BUS failed: ${buyRes.reason}`);

      const router = new TransitRouter();
      const routesAB = router.findRoutes(ws, stopA, stopB, false);
      const routesABRev = router.findRoutes(ws, stopA, stopBRev, false);
      assert(routesAB.length > 0 && routesAB[0].firstAlightStopId === stopB, 'A -> B direct route must exist');
      // Any route A -> B_rev must NOT be a direct circular ride on the same line (must alight at B and walk, or not ride past C)
      for (const r of routesABRev) {
        assert(
          r.firstAlightStopId !== stopBRev,
          `Direct circular ride A -> C -> B_rev must be forbidden, got firstAlightStopId=${r.firstAlightStopId}`
        );
      }

      // Check recomputePassengerFlows: flows starting at A must never target B_rev!
      const flows = getCachedPassengerFlows(ws, router);
      const circularFlows = flows.filter((f) => f.fromStopId === stopA && f.toStopId === stopBRev);
      assert(
        circularFlows.length === 0,
        `Expected 0 circular flows A -> B_rev, got ${circularFlows.length}`
      );
      const directFlowsToB = flows.filter((f) => f.fromStopId === stopA && f.toStopId === stopB);
      assert(directFlowsToB.length > 0, 'Expected healthy direct flows A -> B');
    });
  },
};

