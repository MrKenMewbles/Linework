import {
  CoreEngine,
  DEFAULT_FARE_CENTS,
  ECONOMY_CONFIG,
  getShortestUndirectedRoadDistanceMeters,
  projectPointToRoadGraph,
} from '../../../src/core';
import {
  computeLineEditDemandOverlay,
  computeOverlayAnalytics,
} from '../../../src/core/sim/demand';
import { TransitRouter } from '../../../src/core/sim/transitGraph';
import { stepBuses } from '../../../src/core/sim/buses';
import { stepCityEvents } from '../../../src/core/sim/events';
import { SeededRng } from '../../../src/core/sim/prng';
import {
  computeLineDetailedAnalytics,
  computeStopDetailedAnalytics,
} from '../../../src/core/sim/analytics';
import { FinanceManager } from '../../../src/core/economy/finance';
import { evaluateCompanyMilestones } from '../../../src/core/economy/progression';
import {
  TEST_CITY,
  makeSyntheticCityTile,
} from '../fixtures';
import { assert, type SuiteRegistrar } from '../runner';

export const simulationSuite: SuiteRegistrar = {
  id: 'simulation',
  label: 'Simulation Lifecycle, HUD, Events, Analytics & Save/Load',
  register(test) {
    // ---------------------------------------------------------------------------
    // 22. Regression: No Same-Tick Transfer Re-Boarding, Direction-Aware Headway & Mid-Leg Bus Dwell
    // ---------------------------------------------------------------------------
    test('Alighting transfer passenger does not re-board same bus; non-loop departures separate directions; mid-leg BUY_BUS has 0 dwell', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();

      const buildStopAt = (x: number, y: number, name: string): string => {
        const p = projectPointToRoadGraph(ws.roadGraph, x, y, 60, false)!;
        return engine.dispatch({
          type: 'BUILD_STOP',
          companyId: 'company-1',
          edgeId: p.edgeId,
          distAlongEdge: p.distAlongEdge,
          snapX: p.snapX,
          snapY: p.snapY,
          name,
        }).createdId!;
      };

      const sA = buildStopAt(-320, 0, 'A');
      const sB = buildStopAt(-60, 0, 'B');
      const sC = buildStopAt(320, 0, 'C');

      const lineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId, stopIds: [sA, sB, sC], isLoop: false });
      const bus1Id = engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId }).createdId!;
      const bus2Id = engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId }).createdId!;

      const bus1 = ws.buses[bus1Id];
      const bus2 = ws.buses[bus2Id];
      assert(bus1.distanceOnLeg === 0 && bus1.dwellRemainingSec > 0, 'Bus spawned at stop starts dwelling');
      assert(bus2.distanceOnLeg > 0 && bus2.dwellRemainingSec === 0, 'Bus spawned mid-leg must start with dwellRemainingSec = 0');

      // Test non-loop direction-aware lastDepartureByLine at shared stop sB
      const router = new TransitRouter();
      const finance = new FinanceManager();
      let seq = 1;
      const nextId = () => `t22_${seq++}`;

      ws.simTimeSec = 30_000;
      bus1.direction = 1;
      bus1.legIndex = 1; // from sB -> sC
      bus1.distanceOnLeg = 0;
      bus1.dwellRemainingSec = 0.01;
      bus2.dwellRemainingSec = 100;
      stepBuses(ws, 1.0, router, finance, nextId, () => {});
      assert(
        ws.stops[sB].lastDepartureByLine[`${lineId}:1`] === 30_000,
        'Outbound departure from sB records direction-keyed timestamp lineId:1'
      );
      assert(
        ws.stops[sB].lastDepartureByLine[`${lineId}:-1`] === undefined,
        'Return direction key lineId:-1 remains independent'
      );

      // Test no same-tick re-boarding: passenger alights at sB with destination sC (re-routing onto same line)
      ws.stops[sB].waiting = [];
      bus1.direction = 1;
      bus1.legIndex = 0; // sA -> sB
      bus1.dwellRemainingSec = 0;
      bus1.distanceOnLeg = ws.lines[lineId].legs[0].lengthMeters - 0.5;
      bus1.passengers = [
        { destinationStopId: sC, alightStopId: sB, paidCompanyId: 'company-1' },
      ];
      stepBuses(ws, 1.0, router, finance, nextId, () => {});
      assert(
        bus1.passengers.length === 0,
        'Transferring passenger alighting at sB must NOT immediately re-board the exact same bus in the same tick'
      );
      assert(
        ws.stops[sB].waiting.length === 1 && ws.stops[sB].waiting[0].destinationStopId === sC,
        'Alighted transfer passenger waits at sB for the next bus'
      );
    });

    // ---------------------------------------------------------------------------
    // 23. Regression: getHudSnapshot Is Read-Only and Does Not Swallow Milestone Visual Events
    // ---------------------------------------------------------------------------
    test('getHudSnapshot does not mutate completedMilestones or swallow milestone visual events', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();
      const company = ws.companies['company-1'];

      // Satisfy 'first_hundred' milestone (>= 150 passengers carried)
      company.totalPassengersCarried = 160;
      assert(company.completedMilestones.length === 0, 'No milestones completed initially');

      // Calling getHudSnapshot repeatedly must NOT mutate completedMilestones or starRating
      const hud = engine.getHudSnapshot('company-1');
      assert(
        company.completedMilestones.length === 0,
        'getHudSnapshot must NOT push into company.completedMilestones'
      );
      assert(company.starRating === 1, 'getHudSnapshot must NOT mutate company.starRating');
      assert(
        hud.milestones.some((m) => m.id === 'first_hundred' && m.completed),
        'HUD still reports accurate milestone progress'
      );

      // Now advance simulation past 30 sim-sec (3.2 real sec at 1x) -> stepFixed MUST award milestone & emit visual event!
      engine.drainVisualEvents();
      for (let i = 0; i < 65; i++) {
        engine.advanceRealTime(0.05);
      }
      const events = engine.drainVisualEvents();
      assert(
        company.completedMilestones.includes('first_hundred') && company.starRating === 2,
        'stepFixed awards milestone and increments starRating'
      );
      assert(
        events.some((ev) => ev.kind === 'milestone'),
        'stepFixed emits visual milestone event without being swallowed by getHudSnapshot'
      );
    });

    // ---------------------------------------------------------------------------
    // 24. Regression: City Events Startup Cooldown Relative to 07:30 Start
    // ---------------------------------------------------------------------------
    test('stepCityEvents enforces 1 sim-hour grace period from 07:30 start', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', true);
      const ws = engine.getState();
      const rng = new SeededRng(42);
      let seq = 1;
      const nextId = () => `ev24_${seq++}`;

      // At 07:45 (27,900 sim-sec, < 27,000 + 3600), even huge dtSimSec (spawnChance > 1) must NOT spawn an event
      ws.simTimeSec = 27_900;
      ws.activeEvents = [];
      stepCityEvents(ws, 50_000, rng, nextId, () => {});
      assert(ws.activeEvents.length === 0, 'No city events may spawn during startup grace period');

      // At 08:35 (30,900 sim-sec, >= 30,600), events can spawn normally
      ws.simTimeSec = 30_900;
      stepCityEvents(ws, 50_000, rng, nextId, () => {});
      assert(ws.activeEvents.length === 1, 'City event spawns cleanly after startup grace period');
    });

    // ---------------------------------------------------------------------------
    // 25. Regression: Analytics (Non-Loop Leg Split, Multiplayer Headway, Active Transfer Filter) & Overlay Accessibility
    // ---------------------------------------------------------------------------
    test('Analytics respects non-loop boundaries, multiplayer stop owner, active transfers, and empty-stop overlay stability', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();
      engine.addCompany('company-2', 'Оператор 2', '#f97316', false);

      const buildStopAt = (companyId: string, x: number, y: number, name: string): string => {
        const p = projectPointToRoadGraph(ws.roadGraph, x, y, 60, false)!;
        return engine.dispatch({
          type: 'BUILD_STOP',
          companyId,
          edgeId: p.edgeId,
          distAlongEdge: p.distAlongEdge,
          snapX: p.snapX,
          snapY: p.snapY,
          name,
        }).createdId!;
      };

      const sA = buildStopAt('company-1', -320, 0, 'A');
      const sB = buildStopAt('company-1', -60, 0, 'B');
      const sC = buildStopAt('company-1', 320, 0, 'C');
      const sD = buildStopAt('company-2', 320, -210, 'D');

      const l1Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId: l1Id, stopIds: [sA, sB, sC], isLoop: false });
      engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: l1Id });

      // Company 2 runs a line using Company 1's stop sC (with NO buses yet -> must NOT count as transfer line!)
      const l2Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-2', mode: 'bus' }).createdId!;
      engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-2', lineId: l2Id, stopIds: [sC, sD], isLoop: false });

      const router = new TransitRouter();
      const analyticsBeforeBus = computeLineDetailedAnalytics(ws, router, l1Id)!;
      assert(
        !analyticsBeforeBus.transferLineCodes.includes(ws.lines[l2Id].code),
        'Unserved connecting line (0 buses) must NOT appear in transferLineCodes'
      );
      assert(
        analyticsBeforeBus.legs.every((l) => l.loadFactorPct >= 0 && l.loadFactorPct <= 100),
        'All leg loadFactorPct values stay within 0..100%'
      );

      // Give Company 2 a bus and set its headwayMin -> computeStopDetailedAnalytics on Company 1's stop sC must read Company 2's headway!
      engine.dispatch({ type: 'BUY_BUS', companyId: 'company-2', modelId: 'diesel', lineId: l2Id });
      ws.companies['company-2'].linePerformance[l2Id].headwayMin = 4.5;
      const stopAnalytics = computeStopDetailedAnalytics(ws, sC)!;
      const co2Serving = stopAnalytics.servingLines.find((sl) => sl.lineId === l2Id);
      assert(
        co2Serving !== undefined && co2Serving.headwayMin === 4.5,
        `Multiplayer stop analytics must read line owner headwayMin=4.5, got ${co2Serving?.headwayMin}`
      );

      // Overlay accessibility stability: adding an empty stop right next to active stop sB must NOT drop accessibilityPct!
      const overlayBefore = computeOverlayAnalytics(ws, router);
      const avgAccessBefore =
        overlayBefore.reduce((acc, c) => acc + c.accessibilityPct, 0) / Math.max(1, overlayBefore.length);

      buildStopAt('company-1', -60, -100, 'Empty Decoy Stop');
      const overlayAfter = computeOverlayAnalytics(ws, router);
      const avgAccessAfter =
        overlayAfter.reduce((acc, c) => acc + c.accessibilityPct, 0) / Math.max(1, overlayAfter.length);

      assert(
        avgAccessAfter >= avgAccessBefore - 0.01,
        `Placing an empty stop must NOT reduce network accessibilityPct (before=${avgAccessBefore.toFixed(2)}, after=${avgAccessAfter.toFixed(2)})`
      );
    });

    // ---------------------------------------------------------------------------
    // 32. Regression (2.4, 2.5): Mid-Day Line pax/h & Actual Bus todayUpkeepCents
    // ---------------------------------------------------------------------------
    test('Mid-day opened line uses activeSinceSimSec for pax/h and newly bought bus starts with 0 todayCostCents', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', true);
      const ws = engine.getState();

      // Advance clock to 14:00 (50,400 sec) and buy a brand new bus
      ws.simTimeSec = 14 * 3600;
      const lineId = Object.keys(ws.lines)[0];
      ws.lines[lineId].activeSinceSimSec = 14 * 3600;
      const newBusId = engine.dispatch({
        type: 'BUY_BUS',
        companyId: 'company-1',
        modelId: 'diesel',
        lineId,
      }).createdId!;

      const hudBefore = engine.getHudSnapshot('company-1');
      const newBusHud = hudBefore.buses.find((b) => b.id === newBusId)!;
      assert(
        newBusHud.todayCostCents === 0,
        `Brand-new bus bought at 14:00 must start with todayCostCents=0 (not prorated), got ${newBusHud.todayCostCents}`
      );

      // Step 1 real second -> todayUpkeepCents accumulates positively
      engine.advanceRealTime(1.0);
      assert(ws.buses[newBusId].todayUpkeepCents > 0, 'Bus accumulates real todayUpkeepCents during stepping');

      // 2.4 Mid-day line elapsed hours: at 15:00 with 80 riders on leg 0, activeSince=14:00 (1h) must yield much higher paxPerHour than activeSince=07:30 (7.5h)
      ws.simTimeSec = 15 * 3600;
      const line = ws.lines[lineId];
      line.legs[0].todayRidersCarried = 80;
      line.activeSinceSimSec = 14 * 3600;
      const detailsMidDay = computeLineDetailedAnalytics(ws, new TransitRouter(), lineId)!;
      line.activeSinceSimSec = 7.5 * 3600;
      const detailsFullDay = computeLineDetailedAnalytics(ws, new TransitRouter(), lineId)!;
      assert(
        detailsMidDay.legs[0].paxPerHour > detailsFullDay.legs[0].paxPerHour * 2,
        `Mid-day opened line (1h active) must compute much higher paxPerHour (${detailsMidDay.legs[0].paxPerHour}) than full-day (${detailsFullDay.legs[0].paxPerHour})`
      );
    });

    // ---------------------------------------------------------------------------
    // 34. Regression (2.8, 2.11, 2.12): Broken Lines, Dynamic Concert Radius & Cross-Company Stop Walk
    // ---------------------------------------------------------------------------
    test('Broken lines excluded from overlay/milestones, concert bonus applies dynamically, and pedestrian walk ignores stop owner', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();
      engine.addCompany('company-2', 'Co2', '#22c55e', false);
      ws.allowInterCompanyTransfers = false;

      const mkStop = (co: string, x: number, y: number, name: string) => {
        const p = projectPointToRoadGraph(ws.roadGraph, x, y, 60, false)!;
        return engine.dispatch({
          type: 'BUILD_STOP',
          companyId: co,
          edgeId: p.edgeId,
          distAlongEdge: p.distAlongEdge,
          snapX: p.snapX,
          snapY: p.snapY,
          name,
        }).createdId!;
      };

      const sA = mkStop('company-1', -320, 0, 'A');
      const sB = mkStop('company-1', -40, 0, 'B');
      const sC = mkStop('company-2', 40, 0, 'C (Co2-owned stop)');
      const sD = mkStop('company-1', 320, 0, 'D');

      const l1Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      const l2Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId: l1Id, stopIds: [sA, sB] });
      engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId: l2Id, stopIds: [sC, sD] });
      engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: l1Id });
      engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: l2Id });

      // 2.12 Even with allowInterCompanyTransfers = false, Company 1 passenger walks sB (Co1) -> sC (Co2) to ride Co1's l2Id!
      const router = new TransitRouter();
      const route = router.findRoute(ws, sA, sD, false);
      assert(
        route !== null && route.reachable && route.transfers === 1,
        'Pedestrian transfer between stops owned by different companies works for same-company lines'
      );

      // 2.8 Broken line excluded from multi_line milestone & overlay served coverage
      ws.lines[l2Id].isBroken = true;
      router.invalidate();
      const { milestones } = evaluateCompanyMilestones(ws, ws.companies['company-1'], false);
      const multiLine = milestones.find((m) => m.id === 'multi_line')!;
      assert(
        multiLine.progressText.startsWith('1/2'),
        `Broken line must not count toward multi_line milestone (got ${multiLine.progressText})`
      );

      ws.lines[l1Id].isBroken = true;
      router.invalidate();
      const overlay = computeOverlayAnalytics(ws, router);
      assert(
        overlay.every((c) => c.coverageStatus !== 'served'),
        'Broken lines must not mark cells as served in computeOverlayAnalytics'
      );

      // 2.8 computeLineEditDemandOverlay ignores other companies when allowInterCompanyTransfers=false
      ws.lines[l1Id].isBroken = false;
      router.invalidate();
      const sFarSE = mkStop('company-2', 315, -420, 'Far SE Competitor Only');
      const l3Co2Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-2', mode: 'bus' }).createdId!;
      engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-2', lineId: l3Co2Id, stopIds: [sB, sFarSE] });
      engine.dispatch({ type: 'BUY_BUS', companyId: 'company-2', modelId: 'diesel', lineId: l3Co2Id });
      router.invalidate();
      const editOverlay = computeLineEditDemandOverlay(ws, router, l1Id);
      const cellsNearFarSE = editOverlay!.cells.filter(
        (c) => Math.hypot(c.x - ws.stops[sFarSE].x, c.y - ws.stops[sFarSE].y) <= 220
      );
      assert(
        editOverlay !== null &&
          cellsNearFarSE.length > 0 &&
          cellsNearFarSE.every((c) => c.status !== 'covered_transfer'),
        'computeLineEditDemandOverlay must not mark competitor-only destination sFarSE as covered_transfer when allowInterCompanyTransfers=false'
      );

      // 2.11 Dynamic concert radius: stop built AFTER concert started still receives +€1.20 bonus fare!
      const sConcert = mkStop('company-1', -105, -210, 'Concert Arena');
      assert(Boolean(sConcert && ws.stops[sConcert]), 'Concert arena stop placed mid-block');
      ws.activeEvents.push({
        id: 'ev_concert_dyn',
        type: 'concert',
        title: 'Концерт',
        description: 'Тест',
        x: ws.stops[sConcert].x,
        y: ws.stops[sConcert].y,
        radiusMeters: 220,
        remainingSec: 3600,
        durationSec: 3600,
        affectedStopIds: [], // intentionally empty to simulate stop built mid-concert
        demandMultiplier: 2.5,
        speedMultiplier: 1.0,
        bonusFareCents: 120,
      });
      const lConcertId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId: lConcertId, stopIds: [sConcert, sA] });
      engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-1', lineId: lConcertId, fareCents: DEFAULT_FARE_CENTS });
      const cBusId = engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: lConcertId }).createdId!;
      const cBus = ws.buses[cBusId];
      ws.stops[sConcert].waiting.push({
        id: 'concert_pax',
        originStopId: sConcert,
        destinationStopId: sA,
        nextLineId: lConcertId,
        nextAlighStopId: sA,
        waitTimeSec: 0,
        maxPatienceSec: 1800,
        fareCents: DEFAULT_FARE_CENTS,
        isTransfer: false,
      });
      const concertFinance = new FinanceManager();
      cBus.direction = -1;
      cBus.legIndex = ws.lines[lConcertId].returnLegs.length - 1;
      cBus.dwellRemainingSec = 0;
      cBus.distanceOnLeg = ws.lines[lConcertId].returnLegs[cBus.legIndex].lengthMeters - 0.5;
      stepBuses(ws, 1.0, router, concertFinance, () => 't34_id', () => {});
      assert(
        cBus.passengers.length === 1 && cBus.passengers[0].boardingEventBonusCents === 120,
        'Boarding inside active concert radius captures +120c bonus'
      );

      // Advance bus to alight at sA -> earns distance ticket + city subsidy + 120c concert bonus
      cBus.dwellRemainingSec = 0;
      cBus.distanceOnLeg = ws.lines[lConcertId].legs[0].lengthMeters - 0.5;
      stepBuses(ws, 1.0, router, concertFinance, () => 't34_id2', () => {});
      const roadMeters = getShortestUndirectedRoadDistanceMeters(
        ws.roadGraph,
        ws.stops[sConcert].roadNodeId,
        ws.stops[sA].roadNodeId
      );
      const distKm =
        roadMeters !== null
          ? roadMeters / 1000
          : Math.hypot(ws.stops[sA].x - ws.stops[sConcert].x, ws.stops[sA].y - ws.stops[sConcert].y) / 1000;
      const expectedTotal =
        Math.round(distKm * DEFAULT_FARE_CENTS) +
        Math.round(distKm * ECONOMY_CONFIG.subsidyPerKmCents) +
        120;
      assert(
        cBus.todayRevenueCents === expectedTotal,
        `Stop built inside active concert radius must earn ticket+subsidy+120c=${expectedTotal}c on alighting, got ${cBus.todayRevenueCents}`
      );
    });

    // ---------------------------------------------------------------------------
    // 35. Regression (2.10, 1.6): Save/Load Preserves Bus Spacing, Line Performance & Active Company
    // ---------------------------------------------------------------------------
    test('Save/load round-trip preserves bus legIndex/distanceOnLeg, linePerformance, stop todayBoardings, and activeCompanyId', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-2', true);
      const ws = engine.getState();
      const lineId = Object.keys(ws.lines)[0];
      const busId = Object.keys(ws.buses)[0];
      const stopId = ws.lines[lineId].stopIds[0];

      const line = ws.lines[lineId];
      if (line.isLoop) {
        engine.dispatch({ type: 'TOGGLE_LINE_LOOP', companyId: 'company-2', lineId });
      }
      const bus = ws.buses[busId];
      bus.direction = -1;
      bus.legIndex = 0;
      bus.distanceOnLeg = 42.5;
      bus.todayRevenueCents = 990;
      bus.todayUpkeepCents = 123.5;
      ws.stops[stopId].todayBoardings = 21;
      ws.stops[stopId].todayAlightings = 14;
      ws.companies['company-2'].todayLedger.subsidyRevenueCents = 4321;
      ws.companies['company-2'].todayLedger.totalPaxKm = 144.2;
      ws.companies['company-2'].linePerformance[lineId] = {
        lineId,
        todayBoardings: 33,
        todayAbandoned: 0,
        todayRevenueCents: 5940,
        todaySubsidyCents: 3100,
        todayPaxKm: 103.3,
        todayCostCents: 1200,
        lastDayRevenueCents: 0,
        lastDayCostCents: 0,
        lastDayBoardings: 0,
        avgOccupancyPct: 48,
        headwayMin: 5.5,
      };

      const save = engine.serialize();
      assert(save.activeCompanyId === 'company-2', 'serialize() records activeCompanyId');

      const restored = new CoreEngine(TEST_CITY, [tile], 'company-2', false);
      restored.loadSerialized(save, [tile]);
      const rws = restored.getState();

      assert(rws.buses[busId].direction === -1, 'Bus direction preserved');
      assert(Math.abs(rws.buses[busId].distanceOnLeg - 42.5) < 0.01, 'Bus distanceOnLeg preserved (no bunching)');
      assert(rws.buses[busId].todayRevenueCents === 990, 'Bus todayRevenueCents preserved');
      assert(Math.abs(rws.buses[busId].todayUpkeepCents - 123.5) < 0.01, 'Bus todayUpkeepCents preserved');
      assert(rws.stops[stopId].todayBoardings === 21 && rws.stops[stopId].todayAlightings === 14, 'Stop daily counters preserved');
      assert(
        rws.companies['company-2'].linePerformance[lineId]?.todayBoardings === 33 &&
          rws.companies['company-2'].todayLedger.subsidyRevenueCents === 4321 &&
          Math.abs(rws.companies['company-2'].todayLedger.totalPaxKm - 144.2) < 0.01,
        'linePerformance, subsidyRevenueCents, and totalPaxKm preserved across save/load'
      );

      // Legacy save migration: old flat fare (> maxFareCents, e.g. 400c) resets to DEFAULT_FARE_CENTS (80c)
      const legacySave = structuredClone(save);
      const legacyLine = legacySave.lines.find((l) => l.id === lineId);
      const legacyCo = legacySave.companies['company-2'];
      assert(legacyLine !== undefined && legacyCo !== undefined, 'Serialized save contains line and company');
      legacyLine!.fareCents = 400;
      delete (legacyCo.todayLedger as Partial<typeof legacyCo.todayLedger>).subsidyRevenueCents;
      delete (legacyCo.todayLedger as Partial<typeof legacyCo.todayLedger>).totalPaxKm;
      delete (legacyCo.todayLedger as Partial<typeof legacyCo.todayLedger>).totalDrivenKm;
      delete (legacyCo.todayLedger as Partial<typeof legacyCo.todayLedger>).seatKmDelivered;
      delete (legacyCo.todayLedger as Partial<typeof legacyCo.todayLedger>).drivenPaxKm;
      const migrated = new CoreEngine(TEST_CITY, [tile], 'company-2', false);
      migrated.loadSerialized(legacySave, [tile]);
      const mws = migrated.getState();
      assert(
        mws.lines[lineId].fareCents === DEFAULT_FARE_CENTS,
        `Legacy out-of-range fare 400c must migrate to DEFAULT_FARE_CENTS (${DEFAULT_FARE_CENTS}c), got ${mws.lines[lineId].fareCents}`
      );
      assert(
        mws.companies['company-2'].todayLedger.subsidyRevenueCents === 0 &&
          mws.companies['company-2'].todayLedger.totalPaxKm === 0 &&
          mws.companies['company-2'].todayLedger.totalDrivenKm === 0 &&
          mws.companies['company-2'].todayLedger.seatKmDelivered === 0 &&
          mws.companies['company-2'].todayLedger.drivenPaxKm === 0,
        'Missing daily ledger metrics in legacy save default cleanly to 0'
      );
    });
  },
};
