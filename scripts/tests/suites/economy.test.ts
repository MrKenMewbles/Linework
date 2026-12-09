import {
  ACTION_COST_CENTS,
  BUS_MODELS,
  BUS_PHYSICAL_TIME_SCALE,
  CoreEngine,
  CRISIS_GRANT_CENTS,
  DIFFICULTY_PRESETS,
  ECONOMY_CONFIG,
  STOP_BUILD_COST_CENTS,
  STOP_REFUND_RATIO,
  TIME_CONFIG,
  VEHICLE_ECONOMICS,
  computeVehiclePower,
  deriveOpexMult,
  kmPerRealMinAt2x,
  projectPointToRoadGraph,
  type BusModelId,
  type NormalizedTileData,
  type PlannedStopDraft,
} from '../../../src/core';
import { getTimeOfDayDemandMultiplier } from '../../../src/core/sim/demand';
import { TransitRouter } from '../../../src/core/sim/transitGraph';
import { getCachedPassengerFlows } from '../../../src/core/sim/passengers';
import {
  FinanceManager,
  computeLedgerOperatingSurplusCents,
} from '../../../src/core/economy/finance';
import {
  processDailyLoanPayments,
  takeCompanyLoan,
} from '../../../src/core/economy/loans';
import { sanitizeCityConfig } from '../../../src/server/roomManager';
import {
  TEST_CITY,
  makeSyntheticCityTile,
  makeDenseEuropeanCityTile,
  makeBerlinGridCityTiles,
  makePragueRiverCityTiles,
  makeAmsterdamCanalCityTiles,
} from '../fixtures';
import { assert, type SuiteRegistrar } from '../runner';

export const economySuite: SuiteRegistrar = {
  id: 'economy',
  label: 'Economy, Loans, Balance, Difficulty Presets & Dense Cities',
  register(test) {
    // ---------------------------------------------------------------------------
    // 26. Regression: Even Loan Principal Amortization & Stale Reservoir Pruning
    // ---------------------------------------------------------------------------
    test('Loan daily amortization spans the full term evenly and passenger flow cache prunes stale reservoirs', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', true);
      const ws = engine.getState();
      const company = ws.companies['company-1'];
      const finance = new FinanceManager();

      // Take a 20-day starter loan (€5,000 = 500,000 cents)
      const loanRes = takeCompanyLoan(company, 'starter', 1, () => 'loan_test');
      assert(loanRes.ok, 'Loan granted');
      const loan = company.loans[0];
      const expectedDailyPrincipal = Math.ceil(loan.originalPrincipalCents / loan.daysRemaining);

      for (let d = 1; d <= 10; d++) {
        const before = loan.remainingPrincipalCents;
        processDailyLoanPayments(company, finance);
        const paid = before - loan.remainingPrincipalCents;
        assert(
          paid === expectedDailyPrincipal,
          `Day ${d} principal payment must stay constant (${expectedDailyPrincipal}), got ${paid}`
        );
      }
      assert(
        company.loans.length === 1 &&
          company.loans[0].daysRemaining === 10 &&
          company.loans[0].remainingPrincipalCents === loan.originalPrincipalCents - expectedDailyPrincipal * 10,
        'After 10 of 20 days, exactly half the principal and 10 days remain'
      );

      // Stale reservoir pruning in getCachedPassengerFlows
      ws.reservoirs['stale_from>stale_to>stale_line'] = {
        fromStopId: 'stale_from',
        toStopId: 'stale_to',
        accumulator: 0.9,
      };
      const router = new TransitRouter();
      getCachedPassengerFlows(ws, router);
      assert(
        ws.reservoirs['stale_from>stale_to>stale_line'] === undefined,
        'getCachedPassengerFlows must prune obsolete keys from state.reservoirs'
      );
    });

    // ---------------------------------------------------------------------------
    // 43. 3-Day Headless Economy Audit (Starter M1 + Bus/Trolleybus/Tram Payback + Anti-Softlock)
    // ---------------------------------------------------------------------------
    test('3-day headless economy simulation stays solvent with healthy vehicle payback + stop refund & crisis grant', () => {
      // --- Part A: Anti-softlock safeguards (50% stop refund + one-time €2,500 crisis grant) ---
      {
        const tile = makeSyntheticCityTile();
        const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
        const ws = engine.getState();
        const co = ws.companies['company-1'];

        const p = projectPointToRoadGraph(ws.roadGraph, -180, 0, 60, false)!;
        const cash0 = co.cashCents;
        const buildRes = engine.dispatch({
          type: 'BUILD_STOP',
          companyId: 'company-1',
          edgeId: p.edgeId,
          distAlongEdge: p.distAlongEdge,
          snapX: p.snapX,
          snapY: p.snapY,
          name: 'Temp Stop',
        });
        assert(buildRes.ok && buildRes.createdId, 'Temp stop built');
        assert(co.cashCents === cash0 - STOP_BUILD_COST_CENTS, 'Stop build cost deducted');

        const cashBeforeRemove = co.cashCents;
        const remRes = engine.dispatch({
          type: 'REMOVE_STOP',
          companyId: 'company-1',
          stopId: buildRes.createdId!,
        });
        assert(remRes.ok, `REMOVE_STOP failed: ${remRes.reason}`);
        const expectedRefund = Math.round(STOP_BUILD_COST_CENTS * STOP_REFUND_RATIO);
        assert(
          co.cashCents === cashBeforeRemove + expectedRefund,
          `REMOVE_STOP must refund 50% (${expectedRefund}c), got ${co.cashCents - cashBeforeRemove}c`
        );

        // Crisis grant ineligible while rich
        const denyRich = engine.dispatch({ type: 'CLAIM_CRISIS_GRANT', companyId: 'company-1' });
        assert(!denyRich.ok, 'Crisis grant must be rejected when company has healthy cash');

        // Push into true crisis state: max 3 loans taken, cash < €1,000, negative operating surplus
        engine.dispatch({ type: 'TAKE_LOAN', companyId: 'company-1', tierId: 'starter' });
        engine.dispatch({ type: 'TAKE_LOAN', companyId: 'company-1', tierId: 'starter' });
        engine.dispatch({ type: 'TAKE_LOAN', companyId: 'company-1', tierId: 'starter' });
        co.cashCents = 40_000;
        co.operatingSurplusCents = -25_000;
        const grantRes = engine.dispatch({ type: 'CLAIM_CRISIS_GRANT', companyId: 'company-1' });
        assert(grantRes.ok, `Crisis grant should succeed in crisis state: ${grantRes.reason}`);
        assert(
          co.cashCents === 40_000 + CRISIS_GRANT_CENTS,
          `Crisis grant must add ${CRISIS_GRANT_CENTS}c, got ${co.cashCents}`
        );
        assert(co.crisisGrantUsed === true, 'crisisGrantUsed must be set true');

        // Second crisis grant must be rejected
        co.cashCents = 20_000;
        const grantSecond = engine.dispatch({ type: 'CLAIM_CRISIS_GRANT', companyId: 'company-1' });
        assert(!grantSecond.ok, 'Second crisis grant must be rejected');
      }

      // Helper: advance N full simulated days using CoreEngine.advanceRealTime at 3x speed (10.8 sim sec / call)
      const advanceSimDays = (engine: CoreEngine, days: number, onNewDay?: (completedDay: number) => void) => {
        const ws = engine.getState();
        engine.dispatch({ type: 'SET_SPEED', companyId: 'company-1', speed: 3 });
        let lastDay = ws.day;
        const targetDay = ws.day + days;
        let guard = 0;
        while (ws.day < targetDay && guard < days * 12_000) {
          engine.advanceRealTime(0.15);
          guard++;
          if (ws.day > lastDay) {
            onNewDay?.(lastDay);
            lastDay = ws.day;
          }
        }
      };

      // Helper: build a realistic 2-tile Prague-scale urban corridor (~1.52 km) matching real z14 tile width
      const makeDenseCorridorTiles = (): NormalizedTileData[] => {
        const t1 = makeDenseEuropeanCityTile();
        const t2 = makeDenseEuropeanCityTile();
        t2.tileId = { z: t1.tileId.z, x: t1.tileId.x + 1, y: t1.tileId.y };
        t2.tileKey = `${t2.tileId.z}/${t2.tileId.x}/${t2.tileId.y}`;
        for (const r of t2.roads) {
          r.id = `t2_${r.id}`;
          r.points = r.points.map((pt) => ({ x: pt.x + 840, y: pt.y }));
        }
        for (const b of t2.buildings) {
          b.id = `t2_${b.id}`;
          b.points = b.points.map((pt) => ({ x: pt.x + 840, y: pt.y }));
        }
        for (const p of t2.pois) {
          p.id = `t2_${p.id}`;
          p.x += 840;
        }
        t2.boundsMeters = { minX: 420, maxX: 1360, minY: -520, maxY: 520 };
        return [t1, t2];
      };

      // --- Part B: 3-day headless simulation of Starter M1 (tracks fare + city subsidy) ---
      let starterM1Pax = 0;
      let starterM1Fare = 0;
      let starterM1Sub = 0;
      {
        const tile = makeDenseEuropeanCityTile();
        const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', true);
        const ws = engine.getState();
        const co = ws.companies['company-1'];

        const starterBus = Object.values(ws.buses)[0];
        assert(starterBus?.modelId === 'minibus', `Starter line M1 must spawn a minibus, got ${starterBus?.modelId}`);

        advanceSimDays(engine, 3);

        const starterLineId = Object.keys(ws.lines)[0];
        const starterAnalytics = engine.getLineAnalytics(starterLineId);
        assert(starterAnalytics !== null && starterAnalytics.headwayMin > 0, 'Starter M1 analytics must report headway');
        const expectedSimSeatsPerHour = Math.round(
          BUS_MODELS.minibus.capacity * ((60 / starterAnalytics!.headwayMin) * BUS_PHYSICAL_TIME_SCALE)
        );
        assert(
          Math.abs(starterAnalytics!.hourlySeatSupply - expectedSimSeatsPerHour) <= 2,
          `hourlySeatSupply (${starterAnalytics!.hourlySeatSupply}) must be in sim-hours (~${expectedSimSeatsPerHour}), not physical hours`
        );

        const hist = co.ledgerHistory.slice(-3);
        assert(hist.length >= 2, `Expected >= 2 completed daily ledgers after 3 days, got ${hist.length}`);
        const fullDays = hist.length >= 3 ? hist.slice(1) : hist;
        const avgPax = fullDays.reduce((s, d) => s + d.passengersCarried, 0) / fullDays.length;
        const avgFare = fullDays.reduce((s, d) => s + d.fareRevenueCents, 0) / fullDays.length;
        const avgSub = fullDays.reduce((s, d) => s + (d.subsidyRevenueCents ?? 0), 0) / fullDays.length;
        const avgRev = avgFare + avgSub;
        const avgUpkeep = fullDays.reduce((s, d) => s + d.busUpkeepCents, 0) / fullDays.length;
        const avgFuel = fullDays.reduce((s, d) => s + d.busFuelCents, 0) / fullDays.length;
        const avgStop = fullDays.reduce((s, d) => s + d.stopUpkeepCents, 0) / fullDays.length;
        const avgCost = avgUpkeep + avgFuel + avgStop;
        const avgNet = avgRev - avgCost;

        console.log(
          `        [Economy 3d Starter M1] avgPax=${avgPax.toFixed(0)}/d | rev=€${(avgRev / 100).toFixed(0)}/d (fare €${(avgFare / 100).toFixed(0)} + sub €${(avgSub / 100).toFixed(0)}) | cost=€${(avgCost / 100).toFixed(0)}/d | net=€${(avgNet / 100).toFixed(0)}/d | cash=€${(co.cashCents / 100).toFixed(0)}`
        );
        assert(avgNet > 0, `Starter M1 with minibus must run profitably on a dense starter tile, got net=€${(avgNet / 100).toFixed(0)}/d`);
        starterM1Pax = avgPax;
        starterM1Fare = avgFare;
        starterM1Sub = avgSub;
      }

      // --- Part C: 3-day apples-to-apples payback benchmark for Minibus, Diesel, Trolleybus, and Tram T3 on a realistic 1.5km dense corridor ---
      {
        const runModeBenchmark = (
          mode: 'bus' | 'trolleybus' | 'tram',
          modelId: 'minibus' | 'diesel' | 'trolleybus' | 'tram_classic'
        ) => {
          const [t1, t2] = makeDenseCorridorTiles();
          const engine = new CoreEngine(TEST_CITY, [t1], 'company-1', false);
          engine.addLoadedTile(t2, 'company-1');
          const ws = engine.getState();
          const co = ws.companies['company-1'];
          co.cashCents = 10_000_000;

          const stopKind = mode === 'tram' ? 'tram' : 'bus';
          const coords: Array<[number, number, string]> = [
            [-360, 0, 'Smíchov'],
            [-60, 0, 'Národní'],
            [260, 0, 'Můstek'],
            [560, 0, 'Florenc'],
            [880, 0, 'Karlín'],
            [1160, 0, 'Palmovka'],
          ];
          const stopIds = coords.map(([x, y, name]) => {
            const p = projectPointToRoadGraph(ws.roadGraph, x, y, 80, stopKind === 'tram')!;
            return engine.dispatch({
              type: 'BUILD_STOP',
              companyId: 'company-1',
              edgeId: p.edgeId,
              distAlongEdge: p.distAlongEdge,
              snapX: p.snapX,
              snapY: p.snapY,
              name,
              stopKind,
            }).createdId!;
          });

          const lineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode }).createdId!;
          engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId, stopIds });
          engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId, lineId });

          const samples: Array<{ pax: number; rev: number; cost: number }> = [];
          advanceSimDays(engine, 3, () => {
            const perf = co.linePerformance[lineId];
            if (perf) {
              samples.push({
                pax: perf.lastDayBoardings,
                rev: perf.lastDayRevenueCents,
                cost: perf.lastDayCostCents,
              });
            }
          });

          const full = samples.length >= 3 ? samples.slice(1) : samples;
          const avgPax = full.reduce((s, d) => s + d.pax, 0) / full.length;
          const avgRev = full.reduce((s, d) => s + d.rev, 0) / full.length;
          const avgCost = full.reduce((s, d) => s + d.cost, 0) / full.length;
          const net = avgRev - avgCost;
          const paybackDays = net > 0 ? BUS_MODELS[modelId].purchaseCostCents / net : Infinity;
          return { avgPax, avgRev, avgCost, net, paybackDays };
        };

        const miniBench = runModeBenchmark('bus', 'minibus');
        const busBench = runModeBenchmark('bus', 'diesel');
        const tbBench = runModeBenchmark('trolleybus', 'trolleybus');
        const tramBench = runModeBenchmark('tram', 'tram_classic');

        console.log(
          `        [Economy 3d Arterial Benchmark] Minibus:     ${miniBench.avgPax.toFixed(0)} pax/d, rev=€${(miniBench.avgRev / 100).toFixed(0)}, cost=€${(miniBench.avgCost / 100).toFixed(0)}, net=€${(miniBench.net / 100).toFixed(0)}/d, payback=${miniBench.paybackDays.toFixed(1)}d`
        );
        console.log(
          `        [Economy 3d Arterial Benchmark] Bus(diesel): ${busBench.avgPax.toFixed(0)} pax/d, rev=€${(busBench.avgRev / 100).toFixed(0)}, cost=€${(busBench.avgCost / 100).toFixed(0)}, net=€${(busBench.net / 100).toFixed(0)}/d, payback=${busBench.paybackDays.toFixed(1)}d`
        );
        console.log(
          `        [Economy 3d Arterial Benchmark] Trolleybus:  ${tbBench.avgPax.toFixed(0)} pax/d, rev=€${(tbBench.avgRev / 100).toFixed(0)}, cost=€${(tbBench.avgCost / 100).toFixed(0)}, net=€${(tbBench.net / 100).toFixed(0)}/d, payback=${tbBench.paybackDays.toFixed(1)}d`
        );
        console.log(
          `        [Economy 3d Arterial Benchmark] Tram(T3):    ${tramBench.avgPax.toFixed(0)} pax/d, rev=€${(tramBench.avgRev / 100).toFixed(0)}, cost=€${(tramBench.avgCost / 100).toFixed(0)}, net=€${(tramBench.net / 100).toFixed(0)}/d, payback=${tramBench.paybackDays.toFixed(1)}d`
        );

        assert(starterM1Pax >= 200, `Starter M1 should carry >= 200 pax/day, got ${starterM1Pax.toFixed(1)}`);
        assert(starterM1Fare > 0 && starterM1Sub > 0, 'Starter M1 must collect both passenger fares and city subsidy');
        assert(miniBench.net > 0 && miniBench.paybackDays <= 3.0, `Minibus payback out of healthy range: ${miniBench.paybackDays.toFixed(1)}d`);
        assert(busBench.net > 0 && busBench.paybackDays >= 0.7 && busBench.paybackDays <= 4.5, `Diesel bus payback out of healthy ECONOMY_DESIGN.md range (~0.7-4.5d): ${busBench.paybackDays.toFixed(1)}d`);
        assert(tbBench.net > 0 && tbBench.paybackDays <= 6.5, `Trolleybus payback out of healthy range: ${tbBench.paybackDays.toFixed(1)}d`);
        assert(
          tramBench.avgPax >= busBench.avgPax,
          `Traffic-immune tram should carry at least as many pax as mixed-traffic bus on congested primary arterial (${tramBench.avgPax.toFixed(0)} vs ${busBench.avgPax.toFixed(0)})`
        );
      }
    });

    // ---------------------------------------------------------------------------
    // 48. Centralized Balance, Break-Even Calibration, Network Effect, Anti-Spam & 5 Difficulty Presets
    // ---------------------------------------------------------------------------
    test('Centralized balance: short stub & broken line lose money, network effect boosts profit/bus, anti-spam punishes over-fleeting, and 5 difficulty presets behave as specified', () => {
      const advanceDays = (engine: CoreEngine, days: number, onDayEnd?: () => void) => {
        const ws = engine.getState();
        engine.dispatch({ type: 'SET_SPEED', companyId: 'company-1', speed: 3 });
        let lastDay = ws.day;
        const targetDay = ws.day + days;
        let guard = 0;
        while (ws.day < targetDay && guard < days * 12_000) {
          engine.advanceRealTime(0.15);
          guard++;
          if (ws.day > lastDay) {
            onDayEnd?.();
            lastDay = ws.day;
          }
        }
      };

      const buildStopAt = (engine: CoreEngine, x: number, y: number, name: string, stopKind: 'bus' | 'tram' = 'bus'): string => {
        const ws = engine.getState();
        const p = projectPointToRoadGraph(ws.roadGraph, x, y, 60, stopKind === 'tram')!;
        const res = engine.dispatch({
          type: 'BUILD_STOP',
          companyId: 'company-1',
          edgeId: p.edgeId,
          distAlongEdge: p.distAlongEdge,
          snapX: p.snapX,
          snapY: p.snapY,
          name,
          stopKind,
        });
        assert(res.ok && res.createdId, `Failed to build stop ${name}: ${res.reason}`);
        return res.createdId!;
      };

      // --- 0) Speed validation: 0..3 allowed, 5 and 10 rejected; sanitizeCityConfig validates difficulty ---
      {
        const tile = makeSyntheticCityTile();
        const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
        for (const sp of [0, 1, 2, 3] as const) {
          assert(engine.dispatch({ type: 'SET_SPEED', companyId: 'company-1', speed: sp }).ok, `Speed ${sp} must be accepted`);
        }
        assert(
          !engine.dispatch({ type: 'SET_SPEED', companyId: 'company-1', speed: 5 as unknown as 3 }).ok,
          'Speed 5 must be rejected'
        );
        assert(
          !engine.dispatch({ type: 'SET_SPEED', companyId: 'company-1', speed: 10 as unknown as 3 }).ok,
          'Speed 10 must be rejected'
        );
        const sanValid = sanitizeCityConfig({ ...TEST_CITY, difficulty: 'very_hard' });
        assert(sanValid?.difficulty === 'very_hard', 'sanitizeCityConfig preserves valid difficulty');
        const sanInvalid = sanitizeCityConfig({ ...TEST_CITY, difficulty: 'nightmare' as unknown as 'normal' });
        assert(sanInvalid?.difficulty === 'normal', 'sanitizeCityConfig falls back to normal on invalid difficulty');
      }

      // --- 1) Short stub (< 180m) must be strictly unprofitable (net < 0) ---
      {
        const tile = makeSyntheticCityTile();
        const engine = new CoreEngine({ ...TEST_CITY, difficulty: 'normal' }, [tile], 'company-1', false);
        const ws = engine.getState();
        const co = ws.companies['company-1'];
        co.cashCents = 5_000_000;
        const s1 = buildStopAt(engine, -60, 0, 'Огрызок А');
        const s2 = buildStopAt(engine, 60, 0, 'Огрызок Б');
        const lineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
        engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId, stopIds: [s1, s2] });
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId });

        const nets: number[] = [];
        advanceDays(engine, 2, () => {
          const perf = co.linePerformance[lineId];
          if (perf) nets.push(perf.lastDayRevenueCents - perf.lastDayCostCents);
        });
        const fullDayNet = nets[nets.length - 1] ?? 0;
        console.log(`        [Balance 1: Short stub 120m] net=€${(fullDayNet / 100).toFixed(0)}/d`);
        assert(fullDayNet < 0, `Short 120m stub line must lose money (net < 0), got €${(fullDayNet / 100).toFixed(0)}/d`);
      }

      // --- 2) Broken line (isBroken) must earn 0 revenue while upkeep drains cash (net < 0) ---
      {
        const tile = makeSyntheticCityTile();
        const engine = new CoreEngine({ ...TEST_CITY, difficulty: 'normal' }, [tile], 'company-1', false);
        const ws = engine.getState();
        const co = ws.companies['company-1'];
        co.cashCents = 5_000_000;
        const s1 = buildStopAt(engine, -300, 0, 'Блок А');
        const s2 = buildStopAt(engine, 300, 0, 'Блок Б');
        const lineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
        engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId, stopIds: [s1, s2] });
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId });
        ws.lines[lineId].isBroken = true;

        const samples: Array<{ rev: number; cost: number }> = [];
        advanceDays(engine, 2, () => {
          const perf = co.linePerformance[lineId];
          if (perf) samples.push({ rev: perf.lastDayRevenueCents, cost: perf.lastDayCostCents });
        });
        const last = samples[samples.length - 1];
        console.log(`        [Balance 2: Broken line] rev=€${(last.rev / 100).toFixed(0)}/d, cost=€${(last.cost / 100).toFixed(0)}/d`);
        assert(last.rev === 0 && last.cost > 0, `Broken line must have 0 revenue and positive upkeep cost, got rev=${last.rev}, cost=${last.cost}`);
      }

      const makeDensePair = (): NormalizedTileData[] => {
        const t1 = makeDenseEuropeanCityTile();
        const t2 = makeDenseEuropeanCityTile();
        t2.tileId = { z: t1.tileId.z, x: t1.tileId.x + 1, y: t1.tileId.y };
        t2.tileKey = `${t2.tileId.z}/${t2.tileId.x}/${t2.tileId.y}`;
        for (const r of t2.roads) {
          r.id = `t2_${r.id}`;
          r.points = r.points.map((pt) => ({ x: pt.x + 840, y: pt.y }));
        }
        for (const b of t2.buildings) {
          b.id = `t2_${b.id}`;
          b.points = b.points.map((pt) => ({ x: pt.x + 840, y: pt.y }));
        }
        for (const p of t2.pois) {
          p.id = `t2_${p.id}`;
          p.x += 840;
        }
        t2.boundsMeters = { minX: 420, maxX: 1360, minY: -520, maxY: 520 };
        return [t1, t2];
      };

      // --- 3 & 4) 1 normal isolated line vs 2-line connected transfer network + tile unlock invariance ---
      let isolatedNetPerBus = 0;
      let isolatedPaxPerBus = 0;
      {
        const [t1, t2] = makeDensePair();
        const engine = new CoreEngine({ ...TEST_CITY, difficulty: 'normal' }, [t1], 'company-1', false);
        engine.addLoadedTile(t2, 'company-1');
        const ws = engine.getState();
        const co = ws.companies['company-1'];
        co.cashCents = 10_000_000;
        const sIds = [
          buildStopAt(engine, -360, 0, 'Запад'),
          buildStopAt(engine, -60, 0, 'Центр-З'),
          buildStopAt(engine, 260, 0, 'Центр-В'),
          buildStopAt(engine, 560, 0, 'Восток-1'),
          buildStopAt(engine, 880, 0, 'Восток-2'),
          buildStopAt(engine, 1160, 0, 'Восток-3'),
        ];
        const lineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
        engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId, stopIds: sIds });
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId });
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId });
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId });

        const samples: Array<{ pax: number; rev: number; cost: number }> = [];
        advanceDays(engine, 3, () => {
          const perf = co.linePerformance[lineId];
          if (perf) samples.push({ pax: perf.lastDayBoardings, rev: perf.lastDayRevenueCents, cost: perf.lastDayCostCents });
        });
        const full = samples.slice(1);
        isolatedPaxPerBus = full.reduce((s, d) => s + d.pax, 0) / full.length / 3;
        isolatedNetPerBus = full.reduce((s, d) => s + (d.rev - d.cost), 0) / full.length / 3;
        const payback = BUS_MODELS.diesel.purchaseCostCents / isolatedNetPerBus;
        console.log(
          `        [Balance 3: 1 Isolated Line (3 buses)] pax/bus=${isolatedPaxPerBus.toFixed(0)}/d, net/bus=€${(isolatedNetPerBus / 100).toFixed(0)}/d, payback=${payback.toFixed(2)}d`
        );
        assert(
          isolatedNetPerBus > 0 && payback >= 1.4 && payback <= 4.5,
          `1 isolated normal bus line payback should be in ~1.4-4.5d window, got ${payback.toFixed(2)}d`
        );

        // Unlock a 2nd neighbor tile on a 1-tile city and verify Tile-1 line passenger flow does NOT drop!
        const tile1 = makeSyntheticCityTile();
        const invEngine = new CoreEngine({ ...TEST_CITY, difficulty: 'normal' }, [tile1], 'company-1', false);
        const invWs = invEngine.getState();
        invWs.companies['company-1'].cashCents = 5_000_000;
        const invStops = [
          buildStopAt(invEngine, -320, 0, 'Запад'),
          buildStopAt(invEngine, -105, 0, 'Центр-З'),
          buildStopAt(invEngine, 105, 0, 'Центр-В'),
          buildStopAt(invEngine, 320, 0, 'Восток'),
        ];
        const invLine = invEngine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
        invEngine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId: invLine, stopIds: invStops });
        invEngine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: invLine });
        invWs.activeEvents = [];
        const flowBeforeUnlock = getCachedPassengerFlows(invWs, new TransitRouter()).reduce(
          (s, e) => s + e.flowPerSec,
          0
        );
        const tile2 = makeSyntheticCityTile();
        tile2.tileId = { z: tile1.tileId.z, x: tile1.tileId.x + 1, y: tile1.tileId.y };
        tile2.tileKey = `${tile2.tileId.z}/${tile2.tileId.x}/${tile2.tileId.y}`;
        for (const r of tile2.roads) {
          r.id = `t2_${r.id}`;
          r.points = r.points.map((pt) => ({ x: pt.x + 1000, y: pt.y }));
        }
        for (const b of tile2.buildings) {
          b.id = `t2_${b.id}`;
          b.points = b.points.map((pt) => ({ x: pt.x + 1000, y: pt.y }));
        }
        for (const p of tile2.pois) {
          p.id = `t2_${p.id}`;
          p.x += 1000;
        }
        tile2.boundsMeters = { minX: 500, maxX: 1500, minY: -500, maxY: 500 };
        invEngine.addLoadedTile(tile2, 'company-1');

        const flowAfterUnlock = getCachedPassengerFlows(invWs, new TransitRouter()).reduce(
          (s, e) => s + e.flowPerSec,
          0
        );
        console.log(
          `        [Balance 4a: Tile-2 Unlock Invariance] flow before=${(flowBeforeUnlock * 3600).toFixed(1)} pax/h -> after=${(flowAfterUnlock * 3600).toFixed(1)} pax/h`
        );
        assert(
          flowAfterUnlock >= flowBeforeUnlock * 0.98,
          `Unlocking a new tile must not shrink existing Tile-1 passenger flow (${(flowBeforeUnlock * 3600).toFixed(1)} -> ${(flowAfterUnlock * 3600).toFixed(1)} pax/h)`
        );
      }

      // --- 4b) Connected 2-line transfer network (E-W + N-S sharing central transfer hub): higher profit/bus on Line 1 ---
      {
        const [t1, t2] = makeDensePair();
        const engine = new CoreEngine({ ...TEST_CITY, difficulty: 'normal' }, [t1], 'company-1', false);
        engine.addLoadedTile(t2, 'company-1');
        const ws = engine.getState();
        const co = ws.companies['company-1'];
        co.cashCents = 10_000_000;

        // Line 1: West <-> East (identical corridor to Balance 3)
        const l1Stops = [
          buildStopAt(engine, -360, 0, 'Запад'),
          buildStopAt(engine, -60, 0, 'Центр-З'),
          buildStopAt(engine, 260, 0, 'Центр-В'),
          buildStopAt(engine, 560, 0, 'Восток-1'),
          buildStopAt(engine, 880, 0, 'Восток-2'),
          buildStopAt(engine, 1160, 0, 'Восток-3'),
        ];
        const line1 = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
        engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId: line1, stopIds: l1Stops });
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: line1 });
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: line1 });
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: line1 });

        // Line 2: North <-> Center-West (shared transfer stop!) <-> South (2 buses for fast transfer headway)
        const l2Stops = [
          buildStopAt(engine, 0, -360, 'Север'),
          l1Stops[1], // Direct same-stop transfer hub with Line 1
          buildStopAt(engine, 0, 360, 'Юг'),
        ];
        const line2 = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
        engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId: line2, stopIds: l2Stops });
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: line2 });
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: line2 });

        const samples: Array<{ l1Pax: number; l1Net: number; avgNet: number }> = [];
        advanceDays(engine, 3, () => {
          const p1 = co.linePerformance[line1];
          const p2 = co.linePerformance[line2];
          if (p1 && p2) {
            const n1 = p1.lastDayRevenueCents - p1.lastDayCostCents;
            const n2 = p2.lastDayRevenueCents - p2.lastDayCostCents;
            samples.push({
              l1Pax: p1.lastDayBoardings / 3,
              l1Net: n1 / 3,
              avgNet: (n1 + n2) / 5,
            });
          }
        });
        const full = samples.slice(1);
        const l1ConnectedNet = full.reduce((s, d) => s + d.l1Net, 0) / full.length;
        const l1ConnectedPax = full.reduce((s, d) => s + d.l1Pax, 0) / full.length;
        const avgNetPerBus = full.reduce((s, d) => s + d.avgNet, 0) / full.length;
        const l1Payback = BUS_MODELS.diesel.purchaseCostCents / l1ConnectedNet;
        console.log(
          `        [Balance 4b: 2-Line Transfer Network] L1 pax/bus=${l1ConnectedPax.toFixed(0)}/d (was ${isolatedPaxPerBus.toFixed(0)}), L1 net/bus=€${(l1ConnectedNet / 100).toFixed(0)}/d (was €${(isolatedNetPerBus / 100).toFixed(0)}), avgNet/bus=€${(avgNetPerBus / 100).toFixed(0)}/d, L1 payback=${l1Payback.toFixed(2)}d`
        );
        assert(
          l1ConnectedPax > isolatedPaxPerBus && l1ConnectedNet > isolatedNetPerBus,
          `Connected 2-line transfer network must boost Line 1 pax/net (${l1ConnectedPax.toFixed(0)} pax/bus, €${(l1ConnectedNet / 100).toFixed(0)}) over isolated Line 1 (${isolatedPaxPerBus.toFixed(0)} pax/bus, €${(isolatedNetPerBus / 100).toFixed(0)})`
        );
      }

      // --- 5) Anti-spam: flooding a corridor with 8 diesel buses hurts total net profit / goes negative ---
      {
        const [t1, t2] = makeDensePair();
        const engine = new CoreEngine({ ...TEST_CITY, difficulty: 'normal' }, [t1], 'company-1', false);
        engine.addLoadedTile(t2, 'company-1');
        const ws = engine.getState();
        const co = ws.companies['company-1'];
        co.cashCents = 10_000_000;

        const sIds = [
          buildStopAt(engine, -360, 0, 'Запад'),
          buildStopAt(engine, -60, 0, 'Центр-З'),
          buildStopAt(engine, 260, 0, 'Центр-В'),
          buildStopAt(engine, 560, 0, 'Восток-1'),
          buildStopAt(engine, 880, 0, 'Восток-2'),
          buildStopAt(engine, 1160, 0, 'Восток-3'),
        ];
        const lineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
        engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId, stopIds: sIds });
        for (let i = 0; i < 8; i++) {
          engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId });
        }

        const nets: number[] = [];
        advanceDays(engine, 3, () => {
          const perf = co.linePerformance[lineId];
          if (perf) nets.push(perf.lastDayRevenueCents - perf.lastDayCostCents);
        });
        const full = nets.slice(1);
        const spamNet = full.reduce((s, v) => s + v, 0) / full.length;
        console.log(`        [Balance 5: Anti-spam 8 buses on 1 line] totalNet=€${(spamNet / 100).toFixed(0)}/d vs 1-bus €${(isolatedNetPerBus / 100).toFixed(0)}/d`);
        assert(
          spamNet < isolatedNetPerBus && spamNet < 0,
          `Over-fleeting 8 diesel buses on a corridor must reduce total net profit below 0, got €${(spamNet / 100).toFixed(0)}/d`
        );
      }

      // --- 6) Difficulty comparison: easy > normal > very_hard + sandbox unlockAllVehicles & infiniteCash ---
      {
        const runDifficultyNet = (difficulty: 'easy' | 'normal' | 'very_hard') => {
          const tile = makeSyntheticCityTile();
          const engine = new CoreEngine({ ...TEST_CITY, difficulty }, [tile], 'company-1', false);
          const ws = engine.getState();
          const co = ws.companies['company-1'];
          const startingCash = co.cashCents;
          co.cashCents = 5_000_000;
          const sIds = [
            buildStopAt(engine, -320, 0, 'З'),
            buildStopAt(engine, -105, 0, 'ЦЗ'),
            buildStopAt(engine, 105, 0, 'ЦВ'),
            buildStopAt(engine, 320, 0, 'В'),
          ];
          const lineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
          engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId, stopIds: sIds });
          engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId });

          const nets: number[] = [];
          advanceDays(engine, 2, () => {
            const perf = co.linePerformance[lineId];
            if (perf) nets.push(perf.lastDayRevenueCents - perf.lastDayCostCents);
          });
          return { startingCash, net: nets[nets.length - 1] ?? 0, engine };
        };

        const easyRes = runDifficultyNet('easy');
        const normRes = runDifficultyNet('normal');
        const vhRes = runDifficultyNet('very_hard');

        console.log(
          `        [Balance 6: Difficulties] easy=€${(easyRes.net / 100).toFixed(0)}/d | normal=€${(normRes.net / 100).toFixed(0)}/d | very_hard=€${(vhRes.net / 100).toFixed(0)}/d`
        );
        assert(
          easyRes.startingCash > normRes.startingCash && normRes.startingCash > vhRes.startingCash,
          'Starting cash must strictly decrease from easy -> normal -> very_hard'
        );
        assert(
          easyRes.net > normRes.net && normRes.net > vhRes.net,
          `Net profit must strictly decrease easy (${easyRes.net}) > normal (${normRes.net}) > very_hard (${vhRes.net})`
        );

        // Very hard disables crisis grant
        const vhCo = vhRes.engine.getState().companies['company-1'];
        vhCo.cashCents = 10_000;
        vhCo.operatingSurplusCents = -50_000;
        vhCo.loans = [
          { id: 'l1', tierId: 'starter', name: 'x', originalPrincipalCents: 1, remainingPrincipalCents: 1, dailyInterestRate: 0.01, dailyPaymentCents: 1, daysRemaining: 10, takenOnDay: 1 },
          { id: 'l2', tierId: 'starter', name: 'x', originalPrincipalCents: 1, remainingPrincipalCents: 1, dailyInterestRate: 0.01, dailyPaymentCents: 1, daysRemaining: 10, takenOnDay: 1 },
          { id: 'l3', tierId: 'starter', name: 'x', originalPrincipalCents: 1, remainingPrincipalCents: 1, dailyInterestRate: 0.01, dailyPaymentCents: 1, daysRemaining: 10, takenOnDay: 1 },
        ];
        assert(
          !vhRes.engine.dispatch({ type: 'CLAIM_CRISIS_GRANT', companyId: 'company-1' }).ok,
          'Crisis grant must be disabled on very_hard difficulty'
        );

        // Sandbox: all models unlocked at 1 star & building/buying works with 0 cash
        const tile = makeSyntheticCityTile();
        const sbEngine = new CoreEngine({ ...TEST_CITY, difficulty: 'sandbox' }, [tile], 'company-1', false);
        const sbCo = sbEngine.getState().companies['company-1'];
        sbCo.cashCents = 0;
        const sb1 = buildStopAt(sbEngine, -320, 0, 'Сэндбокс А');
        const sb2 = buildStopAt(sbEngine, 320, 0, 'Сэндбокс Б');
        const sbLine = sbEngine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
        sbEngine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId: sbLine, stopIds: [sb1, sb2] });
        // Electric bus requires 3 stars on normal, must succeed at 1 star with 0 cash in sandbox!
        const buyElectric = sbEngine.dispatch({
          type: 'BUY_BUS',
          companyId: 'company-1',
          modelId: 'electric',
          lineId: sbLine,
        });
        assert(buyElectric.ok, `Sandbox must allow buying 3★ electric bus at 1★ with 0 cash: ${buyElectric.reason}`);
        assert(sbEngine.getHudSnapshot().difficulty === 'sandbox', 'HUD snapshot must expose sandbox difficulty');
      }
    });

    test('Dense European city balance, ACTION_COST linear model, 60-min TIME_CONFIG, 3km loop, and crowding penalties', () => {
      // 1) Transparent TIME_CONFIG (60 min/day at 1x, 30 min at 2x) & normalized 24h time curve
      assert(TIME_CONFIG.gameDayRealMinutesAt1x === 60, `Expected 60 real min/day at 1x, got ${TIME_CONFIG.gameDayRealMinutesAt1x}`);
      assert(TIME_CONFIG.gameDayRealMinutesAt2x === 30, `Expected 30 real min/day at 2x, got ${TIME_CONFIG.gameDayRealMinutesAt2x}`);
      assert(Math.abs(TIME_CONFIG.simSecondsPerRealSec - 24) < 0.01, `Expected simSecondsPerRealSec=24, got ${TIME_CONFIG.simSecondsPerRealSec}`);
      assert(Math.abs(TIME_CONFIG.busPhysicalTimeScale - 5.6 / 24) < 0.001, `Expected busPhysicalTimeScale=5.6/24, got ${TIME_CONFIG.busPhysicalTimeScale}`);
      assert(Math.abs(TIME_CONFIG.busDwellTimeScale - 6.0 / 24) < 0.001, `Expected busDwellTimeScale=0.25, got ${TIME_CONFIG.busDwellTimeScale}`);
      assert(
        JSON.stringify(TIME_CONFIG.allowedSpeeds) === JSON.stringify([0, 1, 2, 3]),
        `Expected allowedSpeeds [0,1,2,3], got ${JSON.stringify(TIME_CONFIG.allowedSpeeds)}`
      );

      let curveSum = 0;
      let curveMin = Infinity;
      let curveMax = -Infinity;
      const curveSamples = 288;
      for (let i = 0; i < curveSamples; i++) {
        const v = getTimeOfDayDemandMultiplier((i / curveSamples) * 86400).total;
        curveSum += v;
        if (v < curveMin) curveMin = v;
        if (v > curveMax) curveMax = v;
      }
      const curveMean = curveSum / curveSamples;
      const nightVal = getTimeOfDayDemandMultiplier(3 * 3600).total;
      assert(
        Math.abs(curveMean - 1.0) <= 0.01,
        `24h time-of-day demand curve mean must be 1.0 ± 0.01, got ${curveMean.toFixed(4)}`
      );
      assert(
        nightVal >= 0.45 && nightVal <= 0.65 && curveMin >= 0.45,
        `Night demand floor should be ~0.48-0.62x with nightFloor=0.3, got 03:00=${nightVal.toFixed(2)}x, min=${curveMin.toFixed(2)}x`
      );
      assert(
        curveMax >= 1.50 && curveMax <= 1.90,
        `Peak demand should be ~1.60-1.85x with nightFloor=0.3, got max=${curveMax.toFixed(2)}x`
      );

      // 2) ACTION_COST, unified 50 km/h ground limit, 92%/8% BE split, linear power(v) scaling & DIFFICULTY_PRESETS
      const expectedActionCost = Math.round(
        (55 *
          kmPerRealMinAt2x(50) *
          VEHICLE_ECONOMICS.yieldPerDrivenPaxKmCents *
          (VEHICLE_ECONOMICS.goodLoad24h - VEHICLE_ECONOMICS.beLoad24h)) /
          VEHICLE_ECONOMICS.actionsPerRealMinRefBus
      );
      assert(
        ACTION_COST_CENTS === expectedActionCost,
        `Expected ACTION_COST_CENTS=${expectedActionCost}, got ${ACTION_COST_CENTS}`
      );
      assert(ECONOMY_CONFIG.defaultFarePerKmCents === 80, 'Default fare must be €0.80/km');
      assert(
        ECONOMY_CONFIG.minFareCents === 30 && ECONOMY_CONFIG.maxFareCents === 250,
        'Fare bounds must be €0.30..€2.50/km'
      );
      assert(ECONOMY_CONFIG.subsidyPerKmCents === 70, 'City subsidy must be €0.70/km');
      assert(
        VEHICLE_ECONOMICS.yieldPerDrivenPaxKmCents === 150,
        `Expected YIELD_PER_DRIVEN_PAX_KM_CENTS=150 (no CIRCUITY), got ${VEHICLE_ECONOMICS.yieldPerDrivenPaxKmCents}`
      );
      assert(
        DIFFICULTY_PRESETS.easy.opexMult === 0.73 &&
          DIFFICULTY_PRESETS.normal.opexMult === 1.0 &&
          DIFFICULTY_PRESETS.hard.opexMult === 1.25 &&
          DIFFICULTY_PRESETS.very_hard.opexMult === 1.5 &&
          deriveOpexMult(0.4, 1.25) === 1.5,
        `DIFFICULTY_PRESETS opexMult must match pace derivation (0.73/1.00/1.25/1.50), got ${DIFFICULTY_PRESETS.easy.opexMult}/${DIFFICULTY_PRESETS.normal.opexMult}/${DIFFICULTY_PRESETS.hard.opexMult}/${DIFFICULTY_PRESETS.very_hard.opexMult}`
      );

      const dieselRefDailyOpex =
        BUS_MODELS.diesel.dailyUpkeepCents +
        BUS_MODELS.diesel.perKmCostCents *
          kmPerRealMinAt2x(BUS_MODELS.diesel.maxSpeedKmh) *
          TIME_CONFIG.gameDayRealMinutesAt2x;
      for (const id of Object.keys(BUS_MODELS) as BusModelId[]) {
        const m = BUS_MODELS[id];
        assert(m.maxSpeedKmh === 50, `Ground vehicle ${id} must have unified city maxSpeedKmh=50, got ${m.maxSpeedKmh}`);
        const power = computeVehiclePower(m.capacity, m.maxSpeedKmh);
        const dailyOpex =
          m.dailyUpkeepCents +
          m.perKmCostCents * kmPerRealMinAt2x(m.maxSpeedKmh) * TIME_CONFIG.gameDayRealMinutesAt2x;
        const normalizedOpex = dailyOpex / power;
        assert(
          Math.abs(normalizedOpex - dieselRefDailyOpex) / dieselRefDailyOpex < 0.02,
          `Vehicle ${id} OPEX/power (€${(normalizedOpex / 100).toFixed(0)}) must equal diesel reference (€${(dieselRefDailyOpex / 100).toFixed(0)}) within 2%`
        );
        const expectedCapex = Math.round((5.0 * power * ACTION_COST_CENTS) / 5_000) * 5_000;
        assert(
          m.purchaseCostCents === expectedCapex,
          `Vehicle ${id} purchaseCostCents (${m.purchaseCostCents}) must match linear 5.0*power*ACTION_COST (${expectedCapex})`
        );
      }

      // Minibus 4-stop line combined BE load (92% vehicle + ~8% stops) must stay right at 20%
      const minibusDailyTotalOpex =
        BUS_MODELS.minibus.dailyOpexCents + 4 * ECONOMY_CONFIG.stopDailyUpkeepCents;
      const minibusDailyFullRev =
        BUS_MODELS.minibus.capacity *
        kmPerRealMinAt2x(BUS_MODELS.minibus.maxSpeedKmh) *
        TIME_CONFIG.gameDayRealMinutesAt2x *
        VEHICLE_ECONOMICS.yieldPerDrivenPaxKmCents;
      const minibus4StopBeLoad = minibusDailyTotalOpex / minibusDailyFullRev;
      assert(
        Math.abs(minibus4StopBeLoad - VEHICLE_ECONOMICS.beLoad24h) <= 0.005,
        `Minibus 4-stop line BE load must stay at ~20% (0.20 ± 0.005), got ${(minibus4StopBeLoad * 100).toFixed(2)}%`
      );

      const buildStop = (engine: CoreEngine, x: number, y: number, name: string, stopKind: 'bus' | 'tram' = 'bus'): string => {
        const ws = engine.getState();
        const proj = projectPointToRoadGraph(ws.roadGraph, x, y, 80, stopKind === 'tram');
        assert(proj !== null, `Dense city projection failed at (${x},${y})`);
        const res = engine.dispatch({
          type: 'BUILD_STOP',
          companyId: 'company-1',
          name,
          stopKind,
          edgeId: proj!.edgeId,
          distAlongEdge: proj!.distAlongEdge,
          snapX: proj!.snapX,
          snapY: proj!.snapY,
        });
        assert(res.ok && res.createdId, `Dense city stop failed: ${res.reason}`);
        return res.createdId!;
      };

      // 3) Dense Prague-like city on very_hard: starter 1-bus line revenue / OPEX <= 2.4
      {
        const tile = makeDenseEuropeanCityTile();
        assert(tile.buildings.length >= 150 && tile.pois.length >= 120, 'Dense city tile must have >=150 buildings and >=120 POIs');
        const engine = new CoreEngine({ ...TEST_CITY, difficulty: 'very_hard' }, [tile], 'company-1', false);
        const ws = engine.getState();
        const co = ws.companies['company-1'];
        co.cashCents = 5_000_000;

        const sIds = [
          buildStop(engine, -360, 0, 'Smíchov'),
          buildStop(engine, -120, 0, 'Národní'),
          buildStop(engine, 120, 0, 'Můstek'),
          buildStop(engine, 360, 0, 'Florenc'),
        ];
        const lineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
        const setRes = engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId, stopIds: sIds });
        assert(setRes.ok, `Dense Prague SET_LINE_STOPS failed: ${setRes.reason}`);
        const buyRes = engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId });
        assert(buyRes.ok, `Dense Prague BUY_BUS failed: ${buyRes.reason}`);

        engine.dispatch({ type: 'SET_SPEED', companyId: 'company-1', speed: 3 });
        let prevDay = ws.day;
        let daysDone = 0;
        const ratios: number[] = [];
        let lastPax = 0;
        let lastRev = 0;
        let lastCost = 0;
        while (daysDone < 3) {
          ws.activeEvents = [];
          engine.advanceRealTime(0.15);
          if (ws.day > prevDay) {
            prevDay = ws.day;
            daysDone += 1;
            const perf = co.linePerformance[lineId];
            if (perf && perf.lastDayCostCents > 0) {
              ratios.push(perf.lastDayRevenueCents / perf.lastDayCostCents);
              lastPax = perf.lastDayBoardings;
              lastRev = perf.lastDayRevenueCents;
              lastCost = perf.lastDayCostCents;
            }
          }
        }
        const fullDayRatios = ratios.slice(1);
        const avgRatio = fullDayRatios.reduce((s, r) => s + r, 0) / fullDayRatios.length;
        console.log(
          `        [Dense Prague very_hard 1-bus] pax=${lastPax}/d, rev=€${(lastRev / 100).toFixed(0)}, opex=€${(lastCost / 100).toFixed(0)}, rev/opex=${avgRatio.toFixed(2)}`
        );
        assert(
          avgRatio <= 2.4,
          `Dense European city on very_hard must not exploit revenue/OPEX (> 2.4), got ${avgRatio.toFixed(2)}`
        );
      }

      // 4) ~3 km loop takes < 25 in-game minutes on clock
      {
        const tile = makeDenseEuropeanCityTile();
        const engine = new CoreEngine({ ...TEST_CITY, difficulty: 'normal' }, [tile], 'company-1', false);
        const ws = engine.getState();
        const co = ws.companies['company-1'];
        co.cashCents = 5_000_000;

        // 4-stop mid-block loop around [-420..420] x [-420..210]: ~2940m (~3 km)
        const loopStops = [
          buildStop(engine, -420, -105, 'Loop-1'),
          buildStop(engine, 105, -420, 'Loop-2'),
          buildStop(engine, 420, 105, 'Loop-3'),
          buildStop(engine, -105, 210, 'Loop-4'),
        ];
        const lineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
        const loopSetRes = engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId, stopIds: loopStops, isLoop: true });
        assert(loopSetRes.ok, `3km loop SET_LINE_STOPS failed: ${loopSetRes.reason}`);
        const loopBuyRes = engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId });
        assert(loopBuyRes.ok && loopBuyRes.createdId, `3km loop BUY_BUS failed: ${loopBuyRes.reason}`);
        const busId = loopBuyRes.createdId!;
        const line = ws.lines[lineId];
        assert(line.isLoop && line.totalLengthMeters >= 2400 && line.totalLengthMeters <= 3600, `Expected ~3 km loop, got ${line.totalLengthMeters.toFixed(0)}m`);

        // Measure 1 complete lap after bus leaves stop 0 on leg 0
        engine.dispatch({ type: 'SET_SPEED', companyId: 'company-1', speed: 1 });
        ws.simTimeSec = 11 * 3600; // Off-peak 11:00 for clean nominal lap timing
        const bus = ws.buses[busId];
        let lapStartSimSec = -1;
        let sawMidLoop = false;
        let lapEndSimSec = -1;
        for (let tick = 0; tick < 8000; tick++) {
          ws.activeEvents = [];
          engine.advanceRealTime(0.15);
          if (lapStartSimSec < 0 && bus.legIndex === 0 && bus.distanceOnLeg > 5) {
            lapStartSimSec = ws.simTimeSec;
          } else if (lapStartSimSec >= 0 && bus.legIndex >= 2) {
            sawMidLoop = true;
          } else if (sawMidLoop && bus.legIndex === 0) {
            lapEndSimSec = ws.simTimeSec;
            break;
          }
        }
        assert(lapStartSimSec >= 0 && lapEndSimSec > lapStartSimSec, 'Bus failed to complete a 3 km loop');
        const lapMinutes = (lapEndSimSec - lapStartSimSec) / 60;
        const physicalLapMin = lapMinutes * BUS_PHYSICAL_TIME_SCALE;
        console.log(
          `        [3km Loop Clock Test] length=${Math.round(line.totalLengthMeters)}m, lapTime=${lapMinutes.toFixed(1)} sim-min (${physicalLapMin.toFixed(1)} physical-min)`
        );
        assert(
          physicalLapMin > 3 && physicalLapMin < 15 && lapMinutes < 40,
          `~3 km loop must complete in realistic physical time (< 15 min) and < 40 sim-min, got ${physicalLapMin.toFixed(1)} phys-min (${lapMinutes.toFixed(1)} sim-min)`
        );

        // 5) Crowding & queue-denial penalties in TransitRouter
        const router = new TransitRouter();
        const baseRoute = router.findRoute(ws, loopStops[0], loopStops[2]);
        assert(baseRoute !== null && baseRoute.reachable, 'Base route must be reachable');

        // Set avgOccupancyPct = 100 without manual invalidate() to test automatic crowding invalidation
        co.linePerformance[lineId] = {
          lineId,
          todayBoardings: 100,
          todayAbandoned: 0,
          todayRevenueCents: 18000,
          todayCostCents: 10000,
          lastDayBoardings: 100,
          lastDayRevenueCents: 18000,
          lastDayCostCents: 10000,
          avgOccupancyPct: 100,
          headwayMin: 12,
        };
        const crowdedRoute = router.findRoute(ws, loopStops[0], loopStops[2]);
        assert(crowdedRoute !== null && crowdedRoute.reachable, 'Crowded route must still be reachable');
        assert(
          crowdedRoute!.generalizedCostSec > baseRoute!.generalizedCostSec * 1.15,
          `100% occupancy must substantially raise generalizedCostSec (${baseRoute!.generalizedCostSec.toFixed(0)}s -> ${crowdedRoute!.generalizedCostSec.toFixed(0)}s)`
        );

        // Add stop queue exceeding vehicle capacity (80 waiting > 55 diesel capacity)
        const originStop = ws.stops[loopStops[0]];
        for (let i = 0; i < 80; i++) {
          originStop.waiting.push({
            id: `crowd_pax_${i}`,
            originStopId: loopStops[0],
            destinationStopId: loopStops[2],
            nextLineId: lineId,
            nextAlighStopId: loopStops[2],
            waitTimeSec: 0,
            maxPatienceSec: 1800,
            fareCents: 80,
            isTransfer: false,
          });
        }
        const queueRoute = router.findRoute(ws, loopStops[0], loopStops[2]);
        assert(queueRoute !== null && queueRoute.reachable, 'Queue-crowded route must be reachable');
        assert(
          queueRoute!.generalizedCostSec > crowdedRoute!.generalizedCostSec,
          `Overflowing stop queue (>capacity) must further raise generalizedCostSec (${crowdedRoute!.generalizedCostSec.toFixed(0)}s -> ${queueRoute!.generalizedCostSec.toFixed(0)}s)`
        );
        console.log(
          `        [Crowding Feedback] base=${baseRoute!.generalizedCostSec.toFixed(0)}s -> occ100%=${crowdedRoute!.generalizedCostSec.toFixed(0)}s -> queue80=${queueRoute!.generalizedCostSec.toFixed(0)}s`
        );
      }
    });

    test('eventBonusCents does not inflate operatingSurplusCents, and daily ledger tracks mileage, seat-km, and alighted passengers', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', true);
      const ws = engine.getState();
      const company = ws.companies['company-1'];
      const finance = new FinanceManager();

      // Advance simulation slightly so day 1 has elapsed time and non-zero driven metrics
      ws.simTimeSec = TIME_CONFIG.startOfDaySec + 3600;
      company.todayLedger.fareRevenueCents = 12_000;
      company.todayLedger.subsidyRevenueCents = 10_000;
      company.todayLedger.busUpkeepCents = 8_000;
      company.todayLedger.busFuelCents = 2_000;
      company.todayLedger.stopUpkeepCents = 1_000;
      company.todayLedger.eventBonusCents = 0;

      const baseLedgerSurplus = computeLedgerOperatingSurplusCents(company.todayLedger);
      company.operatingSurplusCents = 0;
      finance.updateRollingSurplus(ws, company);
      const baseRollingSurplus = company.operatingSurplusCents;

      // Credit a huge one-time contract / grant bonus via eventBonus
      const cashBefore = company.cashCents;
      finance.recordTransaction(company, 'eventBonus', 500_000);
      assert(
        company.cashCents === cashBefore + 500_000 &&
          company.todayLedger.eventBonusCents === 500_000,
        'eventBonus must still credit company cash and todayLedger.eventBonusCents'
      );

      const bonusLedgerSurplus = computeLedgerOperatingSurplusCents(company.todayLedger);
      assert(
        bonusLedgerSurplus === baseLedgerSurplus,
        `eventBonusCents must NOT inflate computeLedgerOperatingSurplusCents (${baseLedgerSurplus} vs ${bonusLedgerSurplus})`
      );

      company.operatingSurplusCents = 0;
      finance.updateRollingSurplus(ws, company);
      assert(
        company.operatingSurplusCents === baseRollingSurplus,
        `eventBonusCents must NOT inflate company.operatingSurplusCents (${baseRollingSurplus} vs ${company.operatingSurplusCents})`
      );

      // Also verify multi-day history path excludes eventBonusCents
      company.ledgerHistory.push({ ...company.todayLedger });
      company.operatingSurplusCents = 0;
      ws.day = 2;
      ws.simTimeSec = 86400 + 10_800;
      finance.updateRollingSurplus(ws, company);
      const day2WithBonus = company.operatingSurplusCents;

      company.todayLedger.eventBonusCents = 0;
      company.ledgerHistory[company.ledgerHistory.length - 1].eventBonusCents = 0;
      company.operatingSurplusCents = 0;
      finance.updateRollingSurplus(ws, company);
      assert(
        day2WithBonus === company.operatingSurplusCents,
        `Multi-day updateRollingSurplus must ignore eventBonusCents (${day2WithBonus} vs ${company.operatingSurplusCents})`
      );

      // Verify real mileage, seatKmDelivered, drivenPaxKm, and alighting-based passengersCarried
      const simEngine = new CoreEngine(TEST_CITY, [makeDenseEuropeanCityTile()], 'company-1', true);
      simEngine.dispatch({ type: 'SET_SPEED', companyId: 'company-1', speed: 3 });
      for (let i = 0; i < 600; i++) {
        simEngine.advanceRealTime(0.15);
      }
      const simLedger = simEngine.getState().companies['company-1'].todayLedger;
      assert(simLedger.totalDrivenKm > 0.5, `Expected positive totalDrivenKm, got ${simLedger.totalDrivenKm}`);
      assert(
        simLedger.seatKmDelivered > simLedger.totalDrivenKm * 10,
        `Expected seatKmDelivered >= 10x driven km, got ${simLedger.seatKmDelivered}`
      );
      assert(
        simLedger.drivenPaxKm >= 0 && simLedger.drivenPaxKm <= simLedger.seatKmDelivered + 1e-6,
        `drivenPaxKm (${simLedger.drivenPaxKm}) must be in [0, seatKmDelivered (${simLedger.seatKmDelivered})]`
      );
      assert(
        simLedger.passengersCarried > 0 && simLedger.fareRevenueCents > 0,
        `Alighted passengersCarried (${simLedger.passengersCarried}) and fareRevenueCents (${simLedger.fareRevenueCents}) must both be positive`
      );

      // Verify Day 1 HUD forecast warmup: positive actual cashflow during first 2h must NOT show false deep deficit
      {
        const warmWs = new CoreEngine(TEST_CITY, [makeSyntheticCityTile()], 'company-1', false).getState();
        const warmCo = warmWs.companies['company-1'];
        warmWs.day = 1;
        warmWs.simTimeSec = TIME_CONFIG.startOfDaySec + 2700; // 45 min into Day 1 morning peak (08:15)
        warmCo.todayLedger.fareRevenueCents = 8_000;
        warmCo.todayLedger.subsidyRevenueCents = 7_000;
        warmCo.todayLedger.busUpkeepCents = 6_000;
        warmCo.todayLedger.busFuelCents = 4_000;
        warmCo.todayLedger.stopUpkeepCents = 1_000; // Actual operating surplus = +€40
        warmCo.operatingSurplusCents = 0;
        finance.updateRollingSurplus(warmWs, warmCo);
        assert(
          warmCo.operatingSurplusCents > 0,
          `Day 1 warmup (45m) with positive actual ledger surplus (+€40) must NOT show negative HUD forecast, got €${(warmCo.operatingSurplusCents / 100).toFixed(0)}/d`
        );
      }
    });

    // ---------------------------------------------------------------------------
    // 54. 3-City OSM Shortest-Road Calibration & Economy Verification (Berlin, Prague, Amsterdam)
    // ---------------------------------------------------------------------------
    test('3-city OSM shortest-road calibration (Berlin, Prague, Amsterdam): consistent yield, no circular riders, healthy M1 & trunk, losing empty routes', () => {
      const advanceSimDays = (engine: CoreEngine, days: number, onDayEnd?: () => void) => {
        const ws = engine.getState();
        engine.dispatch({ type: 'SET_SPEED', companyId: 'company-1', speed: 3 });
        let lastDay = ws.day;
        const targetDay = ws.day + days;
        let guard = 0;
        while (ws.day < targetDay && guard < days * 14_000) {
          ws.activeEvents = [];
          engine.advanceRealTime(0.15);
          guard++;
          if (ws.day > lastDay) {
            onDayEnd?.();
            lastDay = ws.day;
          }
        }
      };

      const buildStopAt = (engine: CoreEngine, x: number, y: number, name: string): string => {
        const ws = engine.getState();
        const p = projectPointToRoadGraph(ws.roadGraph, x, y, 90, false)!;
        assert(p !== null, `Could not snap stop ${name} at (${x}, ${y})`);
        const res = engine.dispatch({
          type: 'BUILD_STOP',
          companyId: 'company-1',
          edgeId: p.edgeId,
          distAlongEdge: p.distAlongEdge,
          snapX: p.snapX,
          snapY: p.snapY,
          name,
          stopKind: 'bus',
        });
        assert(res.ok && res.createdId, `Failed to build stop ${name}: ${res.reason}`);
        return res.createdId!;
      };

      interface CityScenario {
        label: string;
        build: () => { city: typeof TEST_CITY; tiles: [NormalizedTileData, NormalizedTileData] };
        trunkCoords: Array<[number, number, string]>;
      }

      const scenarios: CityScenario[] = [
        {
          label: 'Berlin (Grid)',
          build: makeBerlinGridCityTiles,
          trunkCoords: [
            [-320, 0, 'Tiergarten'],
            [-105, 0, 'Brandenburger Tor'],
            [105, 0, 'Friedrichstraße'],
            [320, 0, 'Alexanderplatz'],
            [735, 0, 'Strausberger Platz'],
            [1155, 0, 'Frankfurter Tor'],
          ],
        },
        {
          label: 'Prague (River + 2 Bridges)',
          build: makePragueRiverCityTiles,
          trunkCoords: [
            [-320, 0, 'Smíchov'],
            [-105, 0, 'Národní'],
            [210, -105, 'Staroměstská'],
            [420, -105, 'Náměstí Republiky'],
            [735, 0, 'Karlín'],
            [1155, 0, 'Palmovka'],
          ],
        },
        {
          label: 'Amsterdam (Canals + One-Way)',
          build: makeAmsterdamCanalCityTiles,
          trunkCoords: [
            [-320, 0, 'Jordaan'],
            [-210, -105, 'Westermarkt'],
            [105, 0, 'Dam'],
            [315, 0, 'Waterlooplein'],
            [630, -105, 'Artis'],
            [1155, 0, 'Oosterpark'],
          ],
        },
      ];

      const measuredCsrs: number[] = [];
      const paidYieldsPerKm: number[] = [];

      for (const sc of scenarios) {
        // A) Starter M1 on Tile 1 (Normal)
        {
          const { city, tiles } = sc.build();
          const engine = new CoreEngine({ ...city, difficulty: 'normal' }, [tiles[0]], 'company-1', true);
          const ws = engine.getState();
          const co = ws.companies['company-1'];
          const busCount = Object.keys(ws.buses).length;

          const dayMetrics: Array<{
            drivenKm: number;
            drivenPaxKm: number;
            paidPaxKm: number;
            revCents: number;
            opexCents: number;
          }> = [];

          advanceSimDays(engine, 3, () => {
            const led = co.ledgerHistory[co.ledgerHistory.length - 1];
            if (!led) return;
            dayMetrics.push({
              drivenKm: led.totalDrivenKm,
              drivenPaxKm: led.drivenPaxKm,
              paidPaxKm: led.totalPaxKm,
              revCents: led.fareRevenueCents + led.subsidyRevenueCents,
              opexCents: led.busUpkeepCents + led.busFuelCents + led.stopUpkeepCents,
            });
          });

          const full = dayMetrics.slice(1);
          const avgKmPerBus = full.reduce((s, d) => s + d.drivenKm, 0) / full.length / Math.max(1, busCount);
          const csr = avgKmPerBus / (50 * TIME_CONFIG.visualBusSpeedupAt1x);
          const sumDrivenPaxKm = full.reduce((s, d) => s + d.drivenPaxKm, 0);
          const sumPaidPaxKm = full.reduce((s, d) => s + d.paidPaxKm, 0);
          const ratio = sumPaidPaxKm > 0 ? sumDrivenPaxKm / sumPaidPaxKm : 1;
          const avgNet = full.reduce((s, d) => s + (d.revCents - d.opexCents), 0) / full.length;
          measuredCsrs.push(csr);

          console.log(
            `        [3-City M1 | ${sc.label}] buses=${busCount}, km/bus=${avgKmPerBus.toFixed(1)}, CSR=${csr.toFixed(3)}, driven/paid=${ratio.toFixed(2)}, net=€${(avgNet / 100).toFixed(0)}/d`
          );

          assert(
            ratio <= 1.50,
            `${sc.label} drivenPaxKm/totalPaxKm must be <= 1.50 (no 2.4x circular riders), got ${ratio.toFixed(2)}`
          );
          assert(
            avgNet > 0,
            `${sc.label} starter M1 on normal must stay profitable, got €${(avgNet / 100).toFixed(0)}/d`
          );
        }

        // B) Trunk line 1.2+ km across 2 tiles with paired stops (Normal, 2 diesel buses)
        {
          const { city, tiles } = sc.build();
          const engine = new CoreEngine({ ...city, difficulty: 'normal' }, [tiles[0]], 'company-1', false);
          engine.addLoadedTile(tiles[1], 'company-1');
          const ws = engine.getState();
          const co = ws.companies['company-1'];
          co.cashCents = 10_000_000;

          const drafts: PlannedStopDraft[] = sc.trunkCoords.map(([x, y, name], i) => {
            const p = projectPointToRoadGraph(ws.roadGraph, x, y, 90, false)!;
            assert(p !== null, `Could not snap trunk stop ${name} at (${x}, ${y})`);
            const isIntermediate = i > 0 && i < sc.trunkCoords.length - 1;
            return {
              tempId: `trunk_${i}`,
              stopKind: 'bus',
              edgeId: p.edgeId,
              distAlongEdge: p.distAlongEdge,
              snapX: p.snapX,
              snapY: p.snapY,
              curbX: p.curbX,
              curbY: p.curbY,
              headingRad: p.headingRad,
              bidirectional: isIntermediate && !p.isOneWay,
              isOneWay: p.isOneWay,
              oppositeCurbX: p.oppositeCurbX,
              oppositeCurbY: p.oppositeCurbY,
              oppositeHeadingRad: p.oppositeHeadingRad,
              label: name,
            };
          });
          const buildRes = engine.dispatch({
            type: 'BUILD_PLANNED_LINE',
            companyId: 'company-1',
            mode: 'bus',
            isLoop: false,
            stops: drafts,
          });
          assert(buildRes.ok && Boolean(buildRes.createdId), `${sc.label} trunk BUILD_PLANNED_LINE failed: ${buildRes.reason}`);
          const lineId = buildRes.createdId!;
          const line = ws.lines[lineId];
          const oneWayMeters = line.isLoop ? line.totalLengthMeters * 0.5 : line.totalLengthMeters;
          assert(oneWayMeters >= 1200, `${sc.label} trunk one-way length should be >= 1.2km, got ${oneWayMeters.toFixed(0)}m`);

          engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId });
          engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId });

          const dayMetrics: Array<{
            drivenKm: number;
            drivenPaxKm: number;
            paidPaxKm: number;
            revCents: number;
            opexCents: number;
          }> = [];

          advanceSimDays(engine, 3, () => {
            const led = co.ledgerHistory[co.ledgerHistory.length - 1];
            if (!led) return;
            dayMetrics.push({
              drivenKm: led.totalDrivenKm,
              drivenPaxKm: led.drivenPaxKm,
              paidPaxKm: led.totalPaxKm,
              revCents: led.fareRevenueCents + led.subsidyRevenueCents,
              opexCents: led.busUpkeepCents + led.busFuelCents + led.stopUpkeepCents,
            });
          });

          const full = dayMetrics.slice(1);
          const avgKmPerBus = full.reduce((s, d) => s + d.drivenKm, 0) / full.length / 2;
          const csr = avgKmPerBus / (50 * TIME_CONFIG.visualBusSpeedupAt1x);
          const sumDrivenPaxKm = full.reduce((s, d) => s + d.drivenPaxKm, 0);
          const sumPaidPaxKm = full.reduce((s, d) => s + d.paidPaxKm, 0);
          const sumRev = full.reduce((s, d) => s + d.revCents, 0);
          const ratio = sumPaidPaxKm > 0 ? sumDrivenPaxKm / sumPaidPaxKm : 1;
          const yieldPaid = sumPaidPaxKm > 0 ? sumRev / sumPaidPaxKm : 0;
          const yieldDriven = sumDrivenPaxKm > 0 ? sumRev / sumDrivenPaxKm : 0;
          const avgNet = full.reduce((s, d) => s + (d.revCents - d.opexCents), 0) / full.length;
          measuredCsrs.push(csr);
          paidYieldsPerKm.push(yieldPaid);

          console.log(
            `        [3-City Trunk | ${sc.label}] oneWay=${(oneWayMeters / 1000).toFixed(2)}km, km/bus=${avgKmPerBus.toFixed(1)}, CSR=${csr.toFixed(3)}, driven/paid=${ratio.toFixed(2)}, yieldPaid=€${(yieldPaid / 100).toFixed(2)}/km, yieldDriven=€${(yieldDriven / 100).toFixed(2)}/km, net=€${(avgNet / 100).toFixed(0)}/d`
          );

          assert(
            ratio <= 1.25,
            `${sc.label} trunk drivenPaxKm/totalPaxKm must be <= 1.25, got ${ratio.toFixed(2)}`
          );
          assert(
            avgNet > 0,
            `${sc.label} 1.2+ km trunk line on normal must be profitable, got €${(avgNet / 100).toFixed(0)}/d`
          );
        }
      }

      const avgCsr = measuredCsrs.reduce((s, v) => s + v, 0) / measuredCsrs.length;
      const minYield = Math.min(...paidYieldsPerKm);
      const maxYield = Math.max(...paidYieldsPerKm);
      console.log(
        `        [3-City Summary] avgMeasuredCSR=${avgCsr.toFixed(3)} (configured=${VEHICLE_ECONOMICS.commercialSpeedRatio}), yieldPaid spread=€${(minYield / 100).toFixed(2)}..€${(maxYield / 100).toFixed(2)}/km`
      );

      assert(
        Math.abs(avgCsr - VEHICLE_ECONOMICS.commercialSpeedRatio) <= 0.05,
        `Configured COMMERCIAL_SPEED_RATIO (${VEHICLE_ECONOMICS.commercialSpeedRatio}) must stay calibrated within 0.05 of 3-city empirical mean (${avgCsr.toFixed(3)})`
      );
      assert(
        maxYield / Math.max(1, minYield) <= 1.15,
        `OSM shortest-road yield/paid-pax-km must be consistent across Berlin/Prague/Amsterdam (spread <= 15%), got €${(minYield / 100).toFixed(2)}..€${(maxYield / 100).toFixed(2)}`
      );

      // C) Empty / unpaid stub route must lose money on normal, hard, and very_hard
      for (const difficulty of ['normal', 'hard', 'very_hard'] as const) {
        const { city, tiles } = makeBerlinGridCityTiles();
        const engine = new CoreEngine({ ...city, difficulty }, [tiles[0]], 'company-1', false);
        const ws = engine.getState();
        const co = ws.companies['company-1'];
        co.cashCents = 5_000_000;
        const s1 = buildStopAt(engine, -60, 0, 'Empty-A');
        const s2 = buildStopAt(engine, 60, 0, 'Empty-B');
        const lineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
        engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId, stopIds: [s1, s2] });
        engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId });

        const nets: number[] = [];
        advanceSimDays(engine, 2, () => {
          const perf = co.linePerformance[lineId];
          if (perf) nets.push(perf.lastDayRevenueCents - perf.lastDayCostCents);
        });
        const fullDayNet = nets[nets.length - 1] ?? 0;
        assert(
          fullDayNet < 0,
          `Empty/stub route on ${difficulty} must be strictly unprofitable (net < 0), got €${(fullDayNet / 100).toFixed(0)}/d`
        );
      }
    });
  },
};
