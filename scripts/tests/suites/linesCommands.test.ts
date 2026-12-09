import {
  CoreEngine,
  MAX_FARE_CENTS,
  MIN_FARE_CENTS,
  projectPointToRoadGraph,
  splitRoadEdgeAtPoint,
  type CityConfig,
  type PlannedStopDraft,
} from '../../../src/core';
import { TransitRouter } from '../../../src/core/sim/transitGraph';
import { stepBuses } from '../../../src/core/sim/buses';
import { FinanceManager } from '../../../src/core/economy/finance';
import {
  sanitizeCityConfig,
  sanitizeHexColor,
  validateGameCommand,
} from '../../../src/server/roomManager';
import {
  TEST_CITY,
  makeSyntheticCityTile,
} from '../fixtures';
import { assert, assertFinite, type SuiteRegistrar } from '../runner';

export const linesCommandsSuite: SuiteRegistrar = {
  id: 'lines-commands',
  label: 'Line Editing, Stop Management, Commands & Colors',
  register(test) {
    // ---------------------------------------------------------------------------
    // 3. Full CoreEngine Simulation, Blueprint, Fleet, Finance & Analytics Tests
    // ---------------------------------------------------------------------------
    test('CoreEngine bootstrap, blueprint line creation, simulation ticks, and analytics invariants', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'player-1', true);
      const ws = engine.getState();

      // Starter network should bootstrap cleanly
      const initialLines = Object.values(ws.lines);
      assert(initialLines.length >= 1, 'Starter line should be bootstrapped');
      const starterLine = initialLines[0];
      assert(starterLine.stopIds.length >= 2, 'Starter line has >= 2 stops');
      assert(Object.keys(ws.buses).length >= 1, 'Starter bus deployed');

      // Plan and build a second non-loop bus line with 3 stops (middle stop bidirectional)
      const sampleCoords = [
        { x: -315, y: -210 },
        { x: -105, y: 0 },
        { x: 315, y: 0 },
      ];
      const plannedStops: PlannedStopDraft[] = sampleCoords.map((pt, i) => {
        const proj = projectPointToRoadGraph(ws.roadGraph, pt.x, pt.y, 60, false);
        assert(proj !== null && proj.isValidStopSpot, `Valid road spot for planned stop ${i}`);
        return {
          tempId: `d_${i}`,
          stopKind: 'bus',
          edgeId: proj!.edgeId,
          distAlongEdge: proj!.distAlongEdge,
          snapX: proj!.snapX,
          snapY: proj!.snapY,
          curbX: proj!.curbX,
          curbY: proj!.curbY,
          headingRad: proj!.headingRad,
          bidirectional: i === 1 && !proj!.isOneWay,
          isOneWay: proj!.isOneWay,
          oppositeCurbX: proj!.oppositeCurbX,
          oppositeCurbY: proj!.oppositeCurbY,
          oppositeHeadingRad: proj!.oppositeHeadingRad,
          label: `Test Stop ${i + 1}`,
        };
      });

      const forecast = engine.getBlueprintForecast(plannedStops, 'bus', false);
      assert(forecast.totalLengthMeters > 200, 'Blueprint forecast computes non-trivial route length');
      assert(forecast.totalBuildCostCents > 0, 'Blueprint forecast computes positive build cost');

      const cashBefore = ws.companies['player-1'].cashCents;
      const buildRes = engine.dispatch({
        type: 'BUILD_PLANNED_LINE',
        companyId: 'player-1',
        mode: 'bus',
        isLoop: false,
        stops: plannedStops,
      });
      assert(buildRes.ok && Boolean(buildRes.createdId), `BUILD_PLANNED_LINE failed: ${buildRes.reason}`);
      const line2Id = buildRes.createdId!;
      assert(ws.companies['player-1'].cashCents < cashBefore, 'Cash deducted after building planned line');

      const line2 = ws.lines[line2Id];
      assert(line2 && line2.isLoop, 'Bidirectional paired-stop corridor closes into a full circuit');
      assert(line2.legs.length >= 4, 'Paired corridor has full outbound + return legs');

      // Also build a pure non-loop 1-sided line (outbound legs + returnLegs)
      const nonLoopStops: PlannedStopDraft[] = [
        { x: -315, y: -420 },
        { x: 105, y: -420 },
        { x: 315, y: -210 },
      ].map((pt, i) => {
        const proj = projectPointToRoadGraph(ws.roadGraph, pt.x, pt.y, 60, false);
        assert(proj !== null && proj.isValidStopSpot, `Valid road spot for non-loop stop ${i}`);
        return {
          tempId: `nl_${i}`,
          stopKind: 'bus',
          edgeId: proj!.edgeId,
          distAlongEdge: proj!.distAlongEdge,
          snapX: proj!.snapX,
          snapY: proj!.snapY,
          curbX: proj!.curbX,
          curbY: proj!.curbY,
          headingRad: proj!.headingRad,
          bidirectional: false,
          isOneWay: proj!.isOneWay,
          oppositeCurbX: proj!.oppositeCurbX,
          oppositeCurbY: proj!.oppositeCurbY,
          oppositeHeadingRad: proj!.oppositeHeadingRad,
          label: `NonLoop ${i + 1}`,
        };
      });
      const nonLoopRes = engine.dispatch({
        type: 'BUILD_PLANNED_LINE',
        companyId: 'player-1',
        mode: 'bus',
        isLoop: false,
        stops: nonLoopStops,
      });
      assert(nonLoopRes.ok && Boolean(nonLoopRes.createdId), `Non-loop line failed: ${nonLoopRes.reason}`);
      const line3Id = nonLoopRes.createdId!;
      const line3 = ws.lines[line3Id];
      assert(line3 && !line3.isLoop, 'Line 3 created as non-loop');
      assert(line3.legs.length >= 2 && line3.returnLegs.length >= 2, 'Line 3 has outbound & return legs');

      // Buy buses for line 2 and line 3
      const buyRes = engine.dispatch({
        type: 'BUY_BUS',
        companyId: 'player-1',
        modelId: 'diesel',
        lineId: line2Id,
      });
      assert(buyRes.ok, `BUY_BUS failed: ${buyRes.reason}`);
      const buyRes3 = engine.dispatch({
        type: 'BUY_BUS',
        companyId: 'player-1',
        modelId: 'minibus',
        lineId: line3Id,
      });
      assert(buyRes3.ok, `BUY_BUS line 3 failed: ${buyRes3.reason}`);

      // Fare bounds validation
      const fareLow = engine.dispatch({
        type: 'SET_LINE_FARE',
        companyId: 'player-1',
        lineId: line2Id,
        fareCents: MIN_FARE_CENTS,
      });
      assert(fareLow.ok && ws.lines[line2Id].fareCents === MIN_FARE_CENTS, 'Min fare accepted');
      const fareHigh = engine.dispatch({
        type: 'SET_LINE_FARE',
        companyId: 'player-1',
        lineId: line2Id,
        fareCents: MAX_FARE_CENTS,
      });
      assert(fareHigh.ok && ws.lines[line2Id].fareCents === MAX_FARE_CENTS, 'Max fare accepted');
      engine.dispatch({
        type: 'SET_LINE_FARE',
        companyId: 'player-1',
        lineId: line2Id,
        fareCents: 180,
      });

      // Step simulation forward 240 real seconds (~40 in-game minutes at 1x speed)
      for (let step = 0; step < 240; step++) {
        engine.advanceRealTime(1.0);
      }

      const snap = engine.getHudSnapshot('player-1');
      assertFinite(snap.cashCents, 'cashCents');
      assertFinite(snap.satisfaction, 'satisfaction');
      assert(snap.satisfaction >= 0 && snap.satisfaction <= 100, 'Satisfaction in [0, 100]');
      assert(snap.buses.length >= 2, 'Both starter and purchased buses active');

      // Verify live bus poses are valid and finite
      const poses = engine.getLiveBusPoses();
      assert(poses.length === snap.buses.length, 'Live bus pose count matches snapshot');
      for (const p of poses) {
        assertFinite(p.x, 'bus pose x');
        assertFinite(p.y, 'bus pose y');
        assertFinite(p.angle, 'bus pose angle');
        assert(p.occupancy >= 0 && p.occupancy <= p.capacity, 'Bus occupancy within [0, capacity]');
      }

      // Verify Line & Stop detailed analytics for starter (loop), line 2 (paired corridor), and line 3 (non-loop)
      for (const lid of [starterLine.id, line2Id, line3Id]) {
        const la = engine.getLineAnalytics(lid);
        assert(la !== null, `Line analytics available for ${lid}`);
        assertFinite(la!.totalPaxPerHour, 'totalPaxPerHour');
        assertFinite(la!.peakLegPaxPerHour, 'peakLegPaxPerHour');
        assert(la!.legs.length >= 2, `Line ${lid} has >= 2 legs`);
        if (lid === line3Id) {
          assert(
            la!.legs.some((l) => l.direction === 'outbound') &&
              la!.legs.some((l) => l.direction === 'return'),
            'Non-loop line analytics includes both outbound and return legs'
          );
        }
        for (const leg of la!.legs) {
          assert(leg.polyline.length >= 2, 'Leg has valid polyline');
          assert(leg.paxPerHour >= 0, 'Leg pax/h >= 0');
          assert(leg.loadFactorPct >= 0 && leg.loadFactorPct <= 100, 'Leg load factor in [0, 100]');
          assertFinite(leg.travelTimeMin, 'leg.travelTimeMin');
        }
        for (const st of la!.stops) {
          const sa = engine.getStopAnalytics(st.stopId);
          assert(sa !== null, `Stop analytics available for ${st.stopId}`);
          assertFinite(sa!.paxPerHour, 'stop paxPerHour');
        }
      }

      // Verify Save & Load round-trip integrity
      const serialized = engine.serialize();
      const restored = new CoreEngine(TEST_CITY, [tile], 'player-1', false);
      restored.loadSerialized(serialized, [tile]);
      const restoredSnap = restored.getHudSnapshot('player-1');
      assert(restoredSnap.cashCents === snap.cashCents, 'Save/load preserves cash');
      assert(restoredSnap.lines.length === snap.lines.length, 'Save/load preserves line count');
      assert(restoredSnap.buses.length === snap.buses.length, 'Save/load preserves bus count');
      assert(restoredSnap.stops.length === snap.stops.length, 'Save/load preserves stop count');

      // Verify safe deletion of line 2 and null analytics lookup
      const delRes = engine.dispatch({
        type: 'DELETE_LINE',
        companyId: 'player-1',
        lineId: line2Id,
      });
      assert(delRes.ok, 'DELETE_LINE succeeds');
      assert(engine.getLineAnalytics(line2Id) === null, 'Deleted line returns null analytics safely');
    });

    // ---------------------------------------------------------------------------
    // 6. TF3 Line Editor, Conflict Detection, Suspended Service & Catchment Stats
    // ---------------------------------------------------------------------------
    test('TF3 line editing: reorder, insert-anywhere, conflict detection pauses vehicles, and catchment/demand overlay', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'player-1', true);
      const ws = engine.getState();

      const starterLine = Object.values(ws.lines)[0];
      assert(starterLine && starterLine.stopIds.length >= 2, 'Starter line ready');
      assert(!starterLine.isBroken && starterLine.issues.length === 0, 'Starter line initially healthy');

      // Reorder stops via SET_LINE_STOPS
      const reversed = [...starterLine.stopIds].reverse();
      const reorderRes = engine.dispatch({
        type: 'SET_LINE_STOPS',
        companyId: 'player-1',
        lineId: starterLine.id,
        stopIds: reversed,
      });
      assert(reorderRes.ok, `SET_LINE_STOPS reorder failed: ${reorderRes.reason}`);
      assert(!starterLine.isBroken, 'Reordered line remains valid');
      assert(starterLine.stopIds[0] === reversed[0], 'Stop order updated');

      // Introduce a duplicate stop conflict -> line pauses cleanly with explicit issue
      const dupStops = [reversed[0], reversed[1], reversed[0]];
      const dupRes = engine.dispatch({
        type: 'SET_LINE_STOPS',
        companyId: 'player-1',
        lineId: starterLine.id,
        stopIds: dupStops,
      });
      assert(dupRes.ok, 'SET_LINE_STOPS allows editing into a conflict state like TF3');
      assert(starterLine.isBroken === true, 'Duplicate stop marks line as broken');
      assert(
        starterLine.issues.some((i) => i.code === 'duplicate_stop'),
        'Issues list reports duplicate_stop'
      );

      // Advance simulation while broken -> buses on broken line stay paused (speedMps === 0)
      engine.advanceRealTime(2.0);
      for (const bus of Object.values(ws.buses)) {
        if (bus.lineId === starterLine.id) {
          assert(bus.speedMps === 0, 'Vehicles on broken line must stay paused');
        }
      }

      // Fix conflict by restoring clean stops -> line resumes immediately
      const fixRes = engine.dispatch({
        type: 'SET_LINE_STOPS',
        companyId: 'player-1',
        lineId: starterLine.id,
        stopIds: reversed,
      });
      assert(fixRes.ok && !starterLine.isBroken && starterLine.issues.length === 0, 'Conflict cleared');

      // Insert a brand-new road-snapped stop at position 0 (beginning of line)
      const proj = projectPointToRoadGraph(ws.roadGraph, -315, -420, 60, false);
      assert(proj !== null && proj.isValidStopSpot, 'Valid spot for INSERT_STOP_INTO_LINE');
      const prevCount = starterLine.stopIds.length;
      const insRes = engine.dispatch({
        type: 'INSERT_STOP_INTO_LINE',
        companyId: 'player-1',
        lineId: starterLine.id,
        insertIndex: 0,
        roadDraft: {
          tempId: 'ins_test_0',
          stopKind: 'bus',
          edgeId: proj!.edgeId,
          distAlongEdge: proj!.distAlongEdge,
          snapX: proj!.snapX,
          snapY: proj!.snapY,
          curbX: proj!.curbX,
          curbY: proj!.curbY,
          headingRad: proj!.headingRad,
          bidirectional: false,
          isOneWay: proj!.isOneWay,
          oppositeCurbX: proj!.oppositeCurbX,
          oppositeCurbY: proj!.oppositeCurbY,
          oppositeHeadingRad: proj!.oppositeHeadingRad,
          cursorX: proj!.snapX,
          cursorY: proj!.snapY,
          label: 'Inserted Stop',
        },
      });
      assert(insRes.ok && Boolean(insRes.createdId), `INSERT_STOP_INTO_LINE failed: ${insRes.reason}`);
      assert(starterLine.stopIds.length === prevCount + 1, 'Stop count incremented');
      assert(starterLine.stopIds[0] === insRes.createdId, 'Inserted at exact index 0');

      // Transfer-aware demand overlay for line editing
      const overlay = engine.getLineEditDemandOverlay(starterLine.id);
      assert(overlay !== null && overlay.cells.length > 0, 'Line edit demand overlay has cells');
      assert(
        overlay!.coveredDirectPct >= 0 && overlay!.coveredDirectPct <= 100,
        'coveredDirectPct in [0, 100]'
      );
      assert(
        overlay!.coveredTransferPct >= 0 && overlay!.coveredTransferPct <= 100,
        'coveredTransferPct in [0, 100]'
      );
      assert(
        overlay!.cells.some((c) => c.status === 'covered_direct'),
        'Overlay marks cells around line stops as covered_direct'
      );

      // Stop & Line catchment demographics
      const snap = engine.getHudSnapshot('player-1');
      const firstStop = snap.stops[0];
      assert(firstStop !== undefined, 'At least one stop in snapshot');
      assert(
        firstStop.estimatedResidents > 0 || firstStop.estimatedJobs > 0,
        'Stop HUD snapshot reports non-zero catchment residents or jobs'
      );
      assert(firstStop.poiCount > 0, 'Stop HUD snapshot reports nearby POI count');

      const stopStats = engine.getStopAnalytics(firstStop.id);
      assert(stopStats !== null && stopStats.poiCountsByKind.length > 0, 'Stop analytics reports POI breakdown');

      const lineStats = engine.getLineAnalytics(starterLine.id);
      assert(
        lineStats !== null && lineStats.totalCatchmentResidents + lineStats.totalCatchmentJobs > 0,
        'Line analytics reports combined catchment demographics'
      );
    });

    // ---------------------------------------------------------------------------
    // 18. Regression: BUILD_PLANNED_LINE Atomicity & Tram Rail Cost / Track Reuse
    // ---------------------------------------------------------------------------
    test('BUILD_PLANNED_LINE is atomic on draft errors/low cash, and tram rails mark tramTrack without double-charge', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();
      const company = ws.companies['company-1'];

      const mkDraft = (x: number, y: number, idx: number, stopKind: 'bus' | 'tram' = 'bus'): PlannedStopDraft => {
        const proj = projectPointToRoadGraph(ws.roadGraph, x, y, 60, stopKind === 'tram');
        assert(proj !== null && proj.isValidStopSpot, `Valid spot at (${x},${y})`);
        return {
          tempId: `d18_${idx}`,
          stopKind,
          edgeId: proj!.edgeId,
          distAlongEdge: proj!.distAlongEdge,
          snapX: proj!.snapX,
          snapY: proj!.snapY,
          curbX: proj!.curbX,
          curbY: proj!.curbY,
          headingRad: proj!.headingRad,
          bidirectional: false,
          isOneWay: proj!.isOneWay,
          oppositeCurbX: proj!.oppositeCurbX,
          oppositeCurbY: proj!.oppositeCurbY,
          oppositeHeadingRad: proj!.oppositeHeadingRad,
          label: `Stop ${idx}`,
        };
      };

      // 1) Draft #1 valid, draft #2 at intersection (0, 0) -> MUST fail atomically with 0 stops & 0 cash spent
      const cashBeforeFail = company.cashCents;
      const badDraft2: PlannedStopDraft = {
        ...mkDraft(-320, 0, 1),
        tempId: 'd18_bad',
        snapX: 0,
        snapY: 0,
        cursorX: 0,
        cursorY: 0,
      };
      const failRes = engine.dispatch({
        type: 'BUILD_PLANNED_LINE',
        companyId: 'company-1',
        mode: 'bus',
        isLoop: false,
        stops: [mkDraft(-320, 0, 0), badDraft2],
      });
      assert(!failRes.ok, 'BUILD_PLANNED_LINE must fail when draft #2 is on an intersection');
      assert(Object.keys(ws.stops).length === 0, 'Failed BUILD_PLANNED_LINE must not leak draft #1 stop');
      assert(Object.keys(ws.lines).length === 0, 'Failed BUILD_PLANNED_LINE must not create a line');
      assert(company.cashCents === cashBeforeFail, 'Failed BUILD_PLANNED_LINE must not deduct cash');

      // 2) Tram rail affordability check & edge.tramTrack reuse in APPEND_STOP_TO_LINE and SET_LINE_STOPS
      const tramStopA = engine.dispatch({
        type: 'BUILD_STOP',
        companyId: 'company-1',
        stopKind: 'tram',
        ...(() => {
          const p = projectPointToRoadGraph(ws.roadGraph, -320, 0, 60, true)!;
          return { edgeId: p.edgeId, distAlongEdge: p.distAlongEdge, snapX: p.snapX, snapY: p.snapY };
        })(),
        name: 'Tram A',
      }).createdId!;
      const tramStopB = engine.dispatch({
        type: 'BUILD_STOP',
        companyId: 'company-1',
        stopKind: 'tram',
        ...(() => {
          const p = projectPointToRoadGraph(ws.roadGraph, 320, 0, 60, true)!;
          return { edgeId: p.edgeId, distAlongEdge: p.distAlongEdge, snapX: p.snapX, snapY: p.snapY };
        })(),
        name: 'Tram B',
      }).createdId!;

      const t1Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'tram' }).createdId!;
      assert(
        engine.dispatch({ type: 'APPEND_STOP_TO_LINE', companyId: 'company-1', lineId: t1Id, stopId: tramStopA }).ok,
        'Append first tram stop'
      );

      // Set cash too low for rail laying -> APPEND_STOP_TO_LINE and SET_LINE_STOPS must reject without negative balance
      company.cashCents = 100;
      const lowCashAppend = engine.dispatch({
        type: 'APPEND_STOP_TO_LINE',
        companyId: 'company-1',
        lineId: t1Id,
        stopId: tramStopB,
      });
      assert(!lowCashAppend.ok, 'APPEND_STOP_TO_LINE must reject tram rails when cash is insufficient');
      assert(company.cashCents === 100, 'Rejected APPEND_STOP_TO_LINE leaves cash untouched');
      assert(ws.lines[t1Id].stopIds.length === 1, 'Rejected APPEND_STOP_TO_LINE reverts stopIds');

      const lowCashSet = engine.dispatch({
        type: 'SET_LINE_STOPS',
        companyId: 'company-1',
        lineId: t1Id,
        stopIds: [tramStopA, tramStopB],
      });
      assert(!lowCashSet.ok, 'SET_LINE_STOPS must reject tram rails when cash is insufficient');
      assert(company.cashCents === 100, 'Rejected SET_LINE_STOPS leaves cash untouched');

      // Give sufficient funds: APPEND_STOP_TO_LINE charges rail once and marks edges tramTrack = true
      company.cashCents = 2_000_000;
      const okAppend = engine.dispatch({
        type: 'APPEND_STOP_TO_LINE',
        companyId: 'company-1',
        lineId: t1Id,
        stopId: tramStopB,
      });
      assert(okAppend.ok, `APPEND_STOP_TO_LINE with sufficient funds should succeed: ${okAppend.reason}`);
      assert(company.cashCents < 2_000_000, 'Laying new tram rails deducts rail CAPEX');
      const allMarked = ws.lines[t1Id].legs.every((leg) =>
        leg.edgeIds.every((eid) => Boolean(ws.roadGraph.edges[eid]?.tramTrack))
      );
      assert(allMarked, 'APPEND_STOP_TO_LINE must mark traversed edges with tramTrack = true');

      // Building a second tram line along the exact same rails must cost €0 in rail CAPEX
      const cashBeforeSecondTram = company.cashCents;
      const t2Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'tram' }).createdId!;
      assert(
        engine.dispatch({
          type: 'SET_LINE_STOPS',
          companyId: 'company-1',
          lineId: t2Id,
          stopIds: [tramStopA, tramStopB],
        }).ok,
        'Second tram line on existing tracks succeeds'
      );
      assert(
        company.cashCents === cashBeforeSecondTram,
        'Second tram line reusing already-laid tramTrack edges must not be charged again'
      );
    });

    // ---------------------------------------------------------------------------
    // 19. Regression: 2-Stop Loop Reset, Waiting Cleanup on Delete & Unique Line Codes
    // ---------------------------------------------------------------------------
    test('REMOVE_STOP resets 2-stop loop with returnLegs, cleans waiting passengers, and line codes stay unique', () => {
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
      const sB = buildStopAt(0, -110, 'B');
      const sC = buildStopAt(320, 0, 'C');

      const l1Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      const l2Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      assert(ws.lines[l1Id].code === 'M1' && ws.lines[l2Id].code === 'M2', 'Initial codes M1 and M2');

      assert(
        engine.dispatch({
          type: 'SET_LINE_STOPS',
          companyId: 'company-1',
          lineId: l1Id,
          stopIds: [sA, sB, sC],
          isLoop: true,
        }).ok,
        '3-stop loop created'
      );
      assert(ws.lines[l1Id].isLoop === true && ws.lines[l1Id].legs.length === 3, 'Loop has 3 legs');

      // Seed waiting passenger for l2Id at sA -> DELETE_LINE l2Id must clean them up without abandonment
      ws.stops[sA].waiting.push({
        id: 'orphan_pax',
        originStopId: sA,
        destinationStopId: sC,
        nextLineId: l2Id,
        nextAlighStopId: sC,
        waitTimeSec: 0,
        maxPatienceSec: 1800,
        fareCents: 180,
        isTransfer: false,
      });
      ws.reservoirs[`${sA}>${sC}>${l2Id}`] = { fromStopId: sA, toStopId: sC, accumulator: 0.7 };

      assert(engine.dispatch({ type: 'DELETE_LINE', companyId: 'company-1', lineId: l1Id }).ok, 'Delete M1');
      const l3Id = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      assert(
        ws.lines[l3Id].code === 'M1',
        `New line after deleting M1 while M2 exists must get unused code M1 (not duplicate M2), got ${ws.lines[l3Id].code}`
      );

      assert(engine.dispatch({ type: 'DELETE_LINE', companyId: 'company-1', lineId: l2Id }).ok, 'Delete M2');
      assert(ws.stops[sA].waiting.length === 0, 'DELETE_LINE clears waiting passengers for deleted line');
      assert(
        ws.reservoirs[`${sA}>${sC}>${l2Id}`] === undefined,
        'DELETE_LINE removes stale reservoir entries for deleted line'
      );

      // Now put 3-stop loop on l3Id and REMOVE_STOP sB -> must reset isLoop=false and build returnLegs!
      assert(
        engine.dispatch({
          type: 'SET_LINE_STOPS',
          companyId: 'company-1',
          lineId: l3Id,
          stopIds: [sA, sB, sC],
          isLoop: true,
        }).ok,
        'Set 3-stop loop on l3'
      );
      assert(engine.dispatch({ type: 'REMOVE_STOP', companyId: 'company-1', stopId: sB }).ok, 'Remove sB');
      assert(
        ws.lines[l3Id].isLoop === false && ws.lines[l3Id].returnLegs.length > 0,
        'REMOVE_STOP dropping loop below 3 stops must set isLoop=false and generate returnLegs'
      );
    });

    // ---------------------------------------------------------------------------
    // 20. Regression: UNLOCK_TILE Pending Guard/Refund, addLoadedTile Tram Sync & Save/Load Broken Line Buses
    // ---------------------------------------------------------------------------
    test('UNLOCK_TILE prevents double-charge and refunds on cancel; loadSerialized keeps buses on broken lines', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();
      const company = ws.companies['company-1'];

      const neighbors = engine.getUnlockableNeighbors('company-1');
      assert(neighbors.length > 0, 'Has unlockable neighbor tiles');
      const target = neighbors[0];
      const cashStart = company.cashCents;

      const unlock1 = engine.dispatch({ type: 'UNLOCK_TILE', companyId: 'company-1', tileKey: target.tileKey });
      assert(unlock1.ok && unlock1.tileKeyToLoad === target.tileKey, 'First UNLOCK_TILE succeeds');
      assert(company.cashCents === cashStart - target.costCents, 'First UNLOCK_TILE charges once');

      const unlock2 = engine.dispatch({ type: 'UNLOCK_TILE', companyId: 'company-1', tileKey: target.tileKey });
      assert(!unlock2.ok, 'Duplicate UNLOCK_TILE while pending must be rejected');
      assert(company.cashCents === cashStart - target.costCents, 'Duplicate UNLOCK_TILE must not double-charge');

      engine.cancelPendingTileUnlock(target.tileKey);
      assert(company.cashCents === cashStart, 'cancelPendingTileUnlock refunds full tile cost');

      // Save/load must preserve a bus attached to a temporarily broken line (legs.length === 0)
      const pA = projectPointToRoadGraph(ws.roadGraph, -320, 0, 60, false)!;
      const pB = projectPointToRoadGraph(ws.roadGraph, 320, 0, 60, false)!;
      const sA = engine.dispatch({
        type: 'BUILD_STOP',
        companyId: 'company-1',
        edgeId: pA.edgeId,
        distAlongEdge: pA.distAlongEdge,
        snapX: pA.snapX,
        snapY: pA.snapY,
        name: 'West',
      }).createdId!;
      const sB = engine.dispatch({
        type: 'BUILD_STOP',
        companyId: 'company-1',
        edgeId: pB.edgeId,
        distAlongEdge: pB.distAlongEdge,
        snapX: pB.snapX,
        snapY: pB.snapY,
        name: 'East',
      }).createdId!;
      const lineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
      engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId, stopIds: [sA, sB] });
      const busId = engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId }).createdId!;

      // Temporarily break line by removing sB
      engine.dispatch({ type: 'REMOVE_STOP', companyId: 'company-1', stopId: sB });
      assert(ws.lines[lineId].isBroken && ws.lines[lineId].legs.length === 0, 'Line is temporarily broken');

      const saved = engine.serialize();
      const engine2 = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      engine2.loadSerialized(saved, [tile]);
      assert(
        Boolean(engine2.getState().buses[busId]),
        'loadSerialized must preserve buses on temporarily broken lines instead of deleting them'
      );
    });

    // ---------------------------------------------------------------------------
    // 30. Regression (2.1, 2.9, 4.5): Stale edgeId Recovery, Manual Pairing & Spatial Grid Updates
    // ---------------------------------------------------------------------------
    test('BUILD_STOP recovers stale split edgeId, manual pairing mirrors across node, and spatial grid updates after splits', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();

      // Project two stops onto the EXACT SAME road edge before either is built
      const p1 = projectPointToRoadGraph(ws.roadGraph, -340, 0, 60, false)!;
      const p2 = projectPointToRoadGraph(ws.roadGraph, -280, 0, 60, false)!;
      assert(p1.edgeId === p2.edgeId, 'Both projections initially reference the same unsplit edge');

      const r1 = engine.dispatch({
        type: 'BUILD_STOP',
        companyId: 'company-1',
        edgeId: p1.edgeId,
        distAlongEdge: p1.distAlongEdge,
        snapX: p1.snapX,
        snapY: p1.snapY,
        name: 'Split Stop 1',
      });
      assert(r1.ok && Boolean(r1.createdId), 'First stop builds and splits edge');
      assert(!ws.roadGraph.edges[p1.edgeId], 'Original edgeId is now gone after split');

      // Second BUILD_STOP still passes stale p2.edgeId -> must recover via snapX/snapY!
      const r2 = engine.dispatch({
        type: 'BUILD_STOP',
        companyId: 'company-1',
        edgeId: p2.edgeId,
        distAlongEdge: p2.distAlongEdge,
        snapX: p2.snapX,
        snapY: p2.snapY,
        name: 'Split Stop 2',
      });
      assert(r2.ok && Boolean(r2.createdId), `Second stop with stale edgeId must succeed: ${r2.reason}`);

      // 4.5 Spatial grid reflects newly split sub-edges immediately
      const edgeToSplit = Object.values(ws.roadGraph.edges).find((e) => e.lengthMeters > 80)!;
      const midPt = {
        x: (edgeToSplit.points[0].x + edgeToSplit.points[edgeToSplit.points.length - 1].x) * 0.5,
        y: (edgeToSplit.points[0].y + edgeToSplit.points[edgeToSplit.points.length - 1].y) * 0.5,
      };
      const splitNodeId = splitRoadEdgeAtPoint(
        ws.roadGraph,
        edgeToSplit.id,
        midPt.x,
        midPt.y,
        edgeToSplit.lengthMeters * 0.5
      );
      assert(splitNodeId !== null && Boolean(ws.roadGraph.nodes[splitNodeId]), 'Manual splitRoadEdgeAtPoint succeeded');
      const nodeNew = ws.roadGraph.nodes[splitNodeId!];
      const postSplitProj = projectPointToRoadGraph(ws.roadGraph, nodeNew.x + 15, nodeNew.y, 40, false);
      assert(
        postSplitProj !== null && ws.roadGraph.edges[postSplitProj.edgeId] !== undefined,
        'projectPointToRoadGraph resolves live edge after splitRoadEdgeAtPoint'
      );

      // 2.9 Manual paired stop mirrors curb & heading opposite pairedTargetStop
      const primaryStop = ws.stops[r1.createdId!];
      const rPair = engine.dispatch({
        type: 'BUILD_STOP',
        companyId: 'company-1',
        roadNodeId: primaryStop.roadNodeId,
        snapX: primaryStop.x,
        snapY: primaryStop.y,
        name: 'Paired Opposite',
      });
      assert(rPair.ok && Boolean(rPair.createdId), `Manual paired BUILD_STOP failed: ${rPair.reason}`);
      const oppStop = ws.stops[rPair.createdId!];
      assert(oppStop.pairedStopId === primaryStop.id, 'Paired stop links back to primary');
      const dotCurb =
        (oppStop.curbX - primaryStop.x) * (primaryStop.curbX - primaryStop.x) +
        (oppStop.curbY - primaryStop.y) * (primaryStop.curbY - primaryStop.y);
      assert(dotCurb < 0, 'Manual paired stop curb must sit on opposite side of road center');
      const headDot =
        Math.cos(oppStop.headingRad) * Math.cos(primaryStop.headingRad) +
        Math.sin(oppStop.headingRad) * Math.sin(primaryStop.headingRad);
      assert(headDot < -0.95, `Paired stop heading must point opposite (dot=${headDot.toFixed(3)})`);
    });

    // ---------------------------------------------------------------------------
    // 31. Regression (2.2, 2.3): TOGGLE_LINE_LOOP Tram Cost & SET_LINE_STOPS Waiting Cleanup
    // ---------------------------------------------------------------------------
    test('TOGGLE_LINE_LOOP charges/reverts tram rails and SET_LINE_STOPS cleans stranded waiting passengers', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();
      const company = ws.companies['company-1'];

      const mkStop = (x: number, y: number, kind: 'bus' | 'tram', name: string) => {
        const p = projectPointToRoadGraph(ws.roadGraph, x, y, 60, kind === 'tram')!;
        return engine.dispatch({
          type: 'BUILD_STOP',
          companyId: 'company-1',
          stopKind: kind,
          edgeId: p.edgeId,
          distAlongEdge: p.distAlongEdge,
          snapX: p.snapX,
          snapY: p.snapY,
          name,
        }).createdId!;
      };

      // Place t1=(-105,-420) [S], t2=(420,-105) [E], t3=(-420,105) [W]:
      // Non-loop legs t1->t2->t3 and returnLegs t3->t2->t1 pass through the center/east, leaving the SW perimeter
      // unrailed so closing the loop t3->t1 requires laying fresh tram rails.
      const t1 = mkStop(-105, -420, 'tram', 'T-South');
      const t2 = mkStop(420, -105, 'tram', 'T-East');
      const t3 = mkStop(-420, 105, 'tram', 'T-West');
      const tramLineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'tram' }).createdId!;
      company.cashCents = 5_000_000;
      assert(
        engine.dispatch({
          type: 'SET_LINE_STOPS',
          companyId: 'company-1',
          lineId: tramLineId,
          stopIds: [t1, t2, t3],
          isLoop: false,
        }).ok && !ws.lines[tramLineId].isBroken,
        'Non-loop tram line built cleanly'
      );

      // Closing the loop t3 -> t1 around unrailed SW perimeter must charge rails!
      company.cashCents = 50;
      const failLoop = engine.dispatch({ type: 'TOGGLE_LINE_LOOP', companyId: 'company-1', lineId: tramLineId });
      assert(!failLoop.ok, 'TOGGLE_LINE_LOOP must reject tram closing rail when cash is insufficient');
      assert(ws.lines[tramLineId].isLoop === false, 'Failed TOGGLE_LINE_LOOP reverts isLoop to false');
      assert(company.cashCents === 50, 'Failed TOGGLE_LINE_LOOP leaves cash untouched');

      company.cashCents = 5_000_000;
      const okLoop = engine.dispatch({ type: 'TOGGLE_LINE_LOOP', companyId: 'company-1', lineId: tramLineId });
      assert(okLoop.ok && ws.lines[tramLineId].isLoop === true, 'TOGGLE_LINE_LOOP succeeds with sufficient cash');
      assert(company.cashCents < 5_000_000, 'TOGGLE_LINE_LOOP deducts tram rail cost for closing leg');

      // 2.3 Stranded waiting passenger removed when destination stop is dropped via SET_LINE_STOPS
      const tA = mkStop(-320, 0, 'tram', 'T-A');
      const tB = mkStop(0, -110, 'tram', 'T-B');
      const tC = mkStop(320, 0, 'tram', 'T-C');
      const tD = t3;
      ws.stops[t1].waiting.push({
        id: 'stranded_to_tD',
        originStopId: t1,
        destinationStopId: tD,
        nextLineId: tramLineId,
        nextAlighStopId: tD,
        waitTimeSec: 0,
        maxPatienceSec: 1800,
        fareCents: 180,
        isTransfer: false,
      });
      assert(
        engine.dispatch({
          type: 'SET_LINE_STOPS',
          companyId: 'company-1',
          lineId: tramLineId,
          stopIds: [tA, tB, tC],
          isLoop: true,
        }).ok,
        'Replaced stops (removing t1 and tD) on loop line'
      );
      assert(
        ws.stops[t1].waiting.every((p) => p.id !== 'stranded_to_tD'),
        'SET_LINE_STOPS cleans stranded waiting passenger targeting removed stop tD'
      );

      // 2.3 Loop bus must NOT board passenger whose nextAlighStopId is not on the loop
      const tramBusId = engine.dispatch({
        type: 'BUY_BUS',
        companyId: 'company-1',
        modelId: 'tram_classic',
        lineId: tramLineId,
      }).createdId!;
      const tramBus = ws.buses[tramBusId];
      ws.stops[tA].waiting.push({
        id: 'stale_loop_pax',
        originStopId: tA,
        destinationStopId: tD,
        nextLineId: tramLineId,
        nextAlighStopId: tD,
        waitTimeSec: 0,
        maxPatienceSec: 1800,
        fareCents: 180,
        isTransfer: false,
      });
      const arriveIdx = ws.lines[tramLineId].legs.findIndex((l) => l.toStopId === tA);
      tramBus.direction = 1;
      tramBus.legIndex = arriveIdx;
      tramBus.dwellRemainingSec = 0;
      tramBus.distanceOnLeg = ws.lines[tramLineId].legs[arriveIdx].lengthMeters - 0.5;
      stepBuses(ws, 1.0, new TransitRouter(), new FinanceManager(), () => 't31_id', () => {});
      assert(tramBus.passengers.length === 0, 'Loop bus must NOT board passenger for stop not on loop');
    });

    // ---------------------------------------------------------------------------
    // 33. Regression (2.6, 2.7): BUILD_PLANNED_LINE Graph Rollback & One-Way Existing Stop Guard
    // ---------------------------------------------------------------------------
    test('BUILD_PLANNED_LINE rolls back roadGraph splits on Phase 2 failure and blocks bidirectional existing stop on one-way street', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();
      const company = ws.companies['company-1'];

      // 2.6 Phase 2 insufficient funds for tram rails must restore roadGraph node/edge counts cleanly
      const nodesBefore = Object.keys(ws.roadGraph.nodes).length;
      const edgesBefore = Object.keys(ws.roadGraph.edges).length;

      const pA = projectPointToRoadGraph(ws.roadGraph, -320, 0, 60, true)!;
      const pB = projectPointToRoadGraph(ws.roadGraph, 320, 0, 60, true)!;
      // Enough cash for 2 tram stops (2 * 60_000 = 120_000) but NOT enough for ~640m of tram rails
      company.cashCents = 130_000;
      const failTram = engine.dispatch({
        type: 'BUILD_PLANNED_LINE',
        companyId: 'company-1',
        mode: 'tram',
        isLoop: false,
        stops: [
          {
            tempId: 'rb_a',
            stopKind: 'tram',
            edgeId: pA.edgeId,
            distAlongEdge: pA.distAlongEdge,
            snapX: pA.snapX,
            snapY: pA.snapY,
            curbX: pA.curbX,
            curbY: pA.curbY,
            headingRad: pA.headingRad,
            bidirectional: false,
            isOneWay: pA.isOneWay,
            oppositeCurbX: pA.oppositeCurbX,
            oppositeCurbY: pA.oppositeCurbY,
            oppositeHeadingRad: pA.oppositeHeadingRad,
            label: 'RB A',
          },
          {
            tempId: 'rb_b',
            stopKind: 'tram',
            edgeId: pB.edgeId,
            distAlongEdge: pB.distAlongEdge,
            snapX: pB.snapX,
            snapY: pB.snapY,
            curbX: pB.curbX,
            curbY: pB.curbY,
            headingRad: pB.headingRad,
            bidirectional: false,
            isOneWay: pB.isOneWay,
            oppositeCurbX: pB.oppositeCurbX,
            oppositeCurbY: pB.oppositeCurbY,
            oppositeHeadingRad: pB.oppositeHeadingRad,
            label: 'RB B',
          },
        ],
      });
      assert(!failTram.ok, 'Tram BUILD_PLANNED_LINE fails on Phase 2 rail cost');
      assert(
        Object.keys(ws.roadGraph.nodes).length === nodesBefore &&
          Object.keys(ws.roadGraph.edges).length === edgesBefore,
        'Failed Phase 2 BUILD_PLANNED_LINE rolls back roadGraph node & edge counts atomically'
      );
      assert(company.cashCents === 130_000, 'Cash restored on rollback');

      // 2.7 Existing stop on one-way street (y = 210) cannot become bidirectional in BUILD_PLANNED_LINE
      company.cashCents = 5_000_000;
      const pOneWay = projectPointToRoadGraph(ws.roadGraph, -105, 210, 60, false)!;
      assert(pOneWay.isOneWay, 'y=210 street is one-way in synthetic tile');
      const owStopId = engine.dispatch({
        type: 'BUILD_STOP',
        companyId: 'company-1',
        edgeId: pOneWay.edgeId,
        distAlongEdge: pOneWay.distAlongEdge,
        snapX: pOneWay.snapX,
        snapY: pOneWay.snapY,
        name: 'OneWay Stop',
      }).createdId!;
      const pTwoWay = projectPointToRoadGraph(ws.roadGraph, 105, 0, 60, false)!;
      const twStopId = engine.dispatch({
        type: 'BUILD_STOP',
        companyId: 'company-1',
        edgeId: pTwoWay.edgeId,
        distAlongEdge: pTwoWay.distAlongEdge,
        snapX: pTwoWay.snapX,
        snapY: pTwoWay.snapY,
        name: 'TwoWay Stop',
      }).createdId!;

      const stOw = ws.stops[owStopId];
      const stTw = ws.stops[twStopId];
      const resOw = engine.dispatch({
        type: 'BUILD_PLANNED_LINE',
        companyId: 'company-1',
        mode: 'bus',
        isLoop: false,
        stops: [
          {
            tempId: 'ex_ow',
            existingStopId: owStopId,
            stopKind: 'bus',
            roadNodeId: stOw.roadNodeId,
            snapX: stOw.x,
            snapY: stOw.y,
            curbX: stOw.curbX,
            curbY: stOw.curbY,
            headingRad: stOw.headingRad,
            bidirectional: true, // malicious/stale true flag on a one-way stop
            isOneWay: false,
            oppositeCurbX: stOw.x,
            oppositeCurbY: stOw.y,
            oppositeHeadingRad: 0,
            label: stOw.name,
          },
          {
            tempId: 'ex_tw',
            existingStopId: twStopId,
            stopKind: 'bus',
            roadNodeId: stTw.roadNodeId,
            snapX: stTw.x,
            snapY: stTw.y,
            curbX: stTw.curbX,
            curbY: stTw.curbY,
            headingRad: stTw.headingRad,
            bidirectional: false,
            isOneWay: false,
            oppositeCurbX: stTw.x,
            oppositeCurbY: stTw.y,
            oppositeHeadingRad: 0,
            label: stTw.name,
          },
        ],
      });
      assert(resOw.ok, `BUILD_PLANNED_LINE with one-way existing stop succeeds: ${resOw.reason}`);
      assert(
        ws.stops[owStopId].pairedStopId === undefined,
        'Existing stop on one-way street must NOT gain a paired opposite stop'
      );
    });

    // ---------------------------------------------------------------------------
    // 50. Custom Arbitrary RGB/HEX Colors for Lines & Companies (Core + Server Validation)
    // ---------------------------------------------------------------------------
    test('Custom HEX colors work for starter network, BUILD_PLANNED_LINE, SET_LINE_COLOR, SET_COMPANY_COLOR, and strict server validation', () => {
      const tile = makeSyntheticCityTile();
      const customCity: CityConfig = {
        ...TEST_CITY,
        playerName: 'МетроПлюс',
        playerColor: '#00A562',
      };
      const engine = new CoreEngine(customCity, [tile], 'company-1', true);
      const ws = engine.getState();

      // 1) Starter company & starter line M1 inherit normalized city.playerColor
      assert(
        ws.companies['company-1'].color === '#00a562',
        `Expected starter company color #00a562, got ${ws.companies['company-1'].color}`
      );
      assert(
        ws.companies['company-1'].name === 'МетроПлюс',
        `Expected starter company name МетроПлюс, got ${ws.companies['company-1'].name}`
      );
      const starterLines = Object.values(ws.lines).filter((l) => l.companyId === 'company-1');
      assert(starterLines.length >= 1, 'Expected starter line M1 to exist');
      assert(
        starterLines[0].color === '#00a562',
        `Expected starter line M1 to inherit company color #00a562, got ${starterLines[0].color}`
      );

      // 2) BUILD_PLANNED_LINE persists exact custom HEX color
      const pA = projectPointToRoadGraph(ws.roadGraph, -260, 0, 60, false)!;
      const pB = projectPointToRoadGraph(ws.roadGraph, 260, 0, 60, false)!;
      const plannedStops: PlannedStopDraft[] = [
        {
          tempId: 'c1',
          stopKind: 'bus',
          edgeId: pA.edgeId,
          distAlongEdge: pA.distAlongEdge,
          snapX: pA.snapX,
          snapY: pA.snapY,
          curbX: pA.snapX,
          curbY: pA.snapY + 3,
          headingRad: 0,
          label: 'Запад',
        },
        {
          tempId: 'c2',
          stopKind: 'bus',
          edgeId: pB.edgeId,
          distAlongEdge: pB.distAlongEdge,
          snapX: pB.snapX,
          snapY: pB.snapY,
          curbX: pB.snapX,
          curbY: pB.snapY + 3,
          headingRad: 0,
          label: 'Восток',
        },
      ];
      const buildRes = engine.dispatch({
        type: 'BUILD_PLANNED_LINE',
        companyId: 'company-1',
        mode: 'bus',
        isLoop: false,
        stops: plannedStops,
        color: '#9B2242',
      });
      assert(buildRes.ok && buildRes.createdId, `BUILD_PLANNED_LINE failed: ${buildRes.reason}`);
      const customLineId = buildRes.createdId!;
      assert(
        ws.lines[customLineId].color === '#9b2242',
        `Expected planned line color #9b2242, got ${ws.lines[customLineId].color}`
      );

      // 3) SET_LINE_COLOR & SET_COMPANY_COLOR succeed for owner, reject invalid colors & cross-company hijack
      const setLineOk = engine.dispatch({
        type: 'SET_LINE_COLOR',
        companyId: 'company-1',
        lineId: customLineId,
        color: '#FF55AA',
      });
      assert(setLineOk.ok, `SET_LINE_COLOR should succeed: ${setLineOk.reason}`);
      assert(
        ws.lines[customLineId].color === '#ff55aa',
        `Expected normalized line color #ff55aa, got ${ws.lines[customLineId].color}`
      );

      const setCompOk = engine.dispatch({
        type: 'SET_COMPANY_COLOR',
        companyId: 'company-1',
        color: '#1234AB',
      });
      assert(setCompOk.ok, `SET_COMPANY_COLOR should succeed: ${setCompOk.reason}`);
      assert(
        engine.getHudSnapshot('company-1').companyColor === '#1234ab',
        `Expected HUD companyColor #1234ab, got ${engine.getHudSnapshot('company-1').companyColor}`
      );

      const badColors = ['red', '#123', '#zzzzzz', '#123456;background:url(x)', '', 'rgb(1,2,3)'];
      for (const bad of badColors) {
        const rLine = engine.dispatch({
          type: 'SET_LINE_COLOR',
          companyId: 'company-1',
          lineId: customLineId,
          color: bad,
        });
        assert(!rLine.ok, `SET_LINE_COLOR must reject invalid color "${bad}"`);
        const rComp = engine.dispatch({
          type: 'SET_COMPANY_COLOR',
          companyId: 'company-1',
          color: bad,
        });
        assert(!rComp.ok, `SET_COMPANY_COLOR must reject invalid color "${bad}"`);
      }

      engine.addCompany('company-2', 'Соперник', '#f97316', false);
      const hijack = engine.dispatch({
        type: 'SET_LINE_COLOR',
        companyId: 'company-2',
        lineId: customLineId,
        color: '#00ff00',
      });
      assert(!hijack.ok, 'SET_LINE_COLOR must reject cross-company recolor attempt');
      assert(
        ws.lines[customLineId].color === '#ff55aa',
        'Line color must remain unchanged after rejected cross-company attempt'
      );

      // 4) Server sanitizeHexColor, sanitizeCityConfig, and validateGameCommand
      assert(sanitizeHexColor('#00A562') === '#00a562', 'sanitizeHexColor normalizes valid hex');
      assert(sanitizeHexColor('javascript:alert(1)') === null, 'sanitizeHexColor rejects injection');
      assert(sanitizeHexColor('#12345') === null, 'sanitizeHexColor rejects short hex');

      const cleanCityValid = sanitizeCityConfig({ ...TEST_CITY, playerColor: '#ABCDEF' });
      assert(cleanCityValid?.playerColor === '#abcdef', 'sanitizeCityConfig preserves valid playerColor');
      const cleanCityBad = sanitizeCityConfig({ ...TEST_CITY, playerColor: 'red;color:blue' });
      assert(cleanCityBad?.playerColor === undefined, 'sanitizeCityConfig strips invalid playerColor');

      const vLineOk = validateGameCommand(
        { type: 'SET_LINE_COLOR', companyId: 'spoofed', lineId: customLineId, color: '#00A562' },
        'company-1'
      );
      assert(
        vLineOk.ok &&
          vLineOk.command.type === 'SET_LINE_COLOR' &&
          vLineOk.command.companyId === 'company-1' &&
          vLineOk.command.color === '#00a562',
        'validateGameCommand accepts valid SET_LINE_COLOR and enforces session companyId'
      );

      const vCompOk = validateGameCommand(
        { type: 'SET_COMPANY_COLOR', companyId: 'spoofed', color: '#E11D48' },
        'company-1'
      );
      assert(
        vCompOk.ok &&
          vCompOk.command.type === 'SET_COMPANY_COLOR' &&
          vCompOk.command.companyId === 'company-1' &&
          vCompOk.command.color === '#e11d48',
        'validateGameCommand accepts valid SET_COMPANY_COLOR'
      );

      const vPlanOk = validateGameCommand(
        {
          type: 'BUILD_PLANNED_LINE',
          companyId: 'company-1',
          mode: 'bus',
          isLoop: false,
          stops: plannedStops,
          color: '#00A562',
        },
        'company-1'
      );
      assert(
        vPlanOk.ok &&
          vPlanOk.command.type === 'BUILD_PLANNED_LINE' &&
          vPlanOk.command.color === '#00a562',
        'validateGameCommand preserves valid color on BUILD_PLANNED_LINE'
      );

      for (const bad of badColors) {
        assert(
          !validateGameCommand({ type: 'SET_LINE_COLOR', lineId: customLineId, color: bad }, 'company-1').ok,
          `validateGameCommand must reject bad SET_LINE_COLOR "${bad}"`
        );
        assert(
          !validateGameCommand({ type: 'SET_COMPANY_COLOR', color: bad }, 'company-1').ok,
          `validateGameCommand must reject bad SET_COMPANY_COLOR "${bad}"`
        );
        assert(
          !validateGameCommand(
            {
              type: 'BUILD_PLANNED_LINE',
              mode: 'bus',
              isLoop: false,
              stops: plannedStops,
              color: bad,
            },
            'company-1'
          ).ok,
          `validateGameCommand must reject bad BUILD_PLANNED_LINE color "${bad}"`
        );
      }
    });

    // ---------------------------------------------------------------------------
    // 55. Regression: Opposite-Curb Pairing in INSERT_STOP_INTO_LINE & BUILD_PLANNED_LINE
    // ---------------------------------------------------------------------------
    test('Opposite-curb placement across from unpaired stop creates & pairs reverse stop in INSERT_STOP_INTO_LINE and BUILD_PLANNED_LINE', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();
      ws.companies['company-1'].cashCents = 5_000_000;

      const makeDraft = (
        x: number,
        y: number,
        label: string,
        bidirectional: boolean,
        tempId: string
      ): PlannedStopDraft => {
        const proj = projectPointToRoadGraph(ws.roadGraph, x, y, 60, false)!;
        assert(proj !== null && proj.isValidStopSpot, `Valid stop spot for ${label}`);
        return {
          tempId,
          stopKind: 'bus',
          edgeId: proj.edgeId,
          distAlongEdge: proj.distAlongEdge,
          snapX: proj.snapX,
          snapY: proj.snapY,
          cursorX: x,
          cursorY: y,
          curbX: proj.curbX,
          curbY: proj.curbY,
          headingRad: proj.headingRad,
          bidirectional: bidirectional && !proj.isOneWay,
          isOneWay: proj.isOneWay,
          oppositeCurbX: proj.oppositeCurbX,
          oppositeCurbY: proj.oppositeCurbY,
          oppositeHeadingRad: proj.oppositeHeadingRad,
          label,
        };
      };

      // 1) Build line [A, B, C, B_rev] where C is a one-sided terminal stop (no pair yet)
      const initialBuild = engine.dispatch({
        type: 'BUILD_PLANNED_LINE',
        companyId: 'company-1',
        mode: 'bus',
        isLoop: false,
        stops: [
          makeDraft(-320, 4, 'Stop A', false, 'a'),
          makeDraft(-105, 4, 'Stop B', true, 'b'),
          makeDraft(105, 4, 'Stop C', false, 'c'),
        ],
      });
      assert(initialBuild.ok && initialBuild.createdId, `Initial line failed: ${initialBuild.reason}`);
      const lineId = initialBuild.createdId!;
      const line = ws.lines[lineId];
      assert(line.stopIds.length === 4, `Expected [A, B, C, B_rev], got ${line.stopIds.length} stops`);
      const [stopAId, stopBId, stopCId, stopBRevId] = line.stopIds;
      const stopC = ws.stops[stopCId];
      assert(!stopC.pairedStopId, 'Terminal Stop C starts unpaired');

      // 2) Extend line past C by inserting D at index 3 (between C and B_rev)
      const draftD = makeDraft(320, 4, 'Stop D', false, 'd');
      const insD = engine.dispatch({
        type: 'INSERT_STOP_INTO_LINE',
        companyId: 'company-1',
        lineId,
        insertIndex: 3,
        roadDraft: draftD,
      });
      assert(insD.ok && insD.createdId, `Insert Stop D failed: ${insD.reason}`);
      const stopDId = insD.createdId!;
      assert(
        JSON.stringify(line.stopIds) === JSON.stringify([stopAId, stopBId, stopCId, stopDId, stopBRevId]),
        'Line stopIds should be [A, B, C, D, B_rev] after inserting D'
      );

      // 3) Click on the OPPOSITE curb across from unpaired Stop C and insert at index 4 (between D and B_rev)
      const oppCursorX = stopC.x - (stopC.curbX - stopC.x) * 1.4;
      const oppCursorY = stopC.y - (stopC.curbY - stopC.y) * 1.4;
      const oppProj = projectPointToRoadGraph(ws.roadGraph, oppCursorX, oppCursorY, 56, false)!;
      assert(oppProj !== null && oppProj.isValidStopSpot, 'Opposite curb projection is valid');
      assert(
        Math.cos(stopC.headingRad - oppProj.headingRad) < -0.5,
        'Opposite curb projection must have opposite heading'
      );
      const curbDistToC = Math.hypot(stopC.curbX - oppProj.curbX, stopC.curbY - oppProj.curbY);
      assert(
        curbDistToC >= 5.5 && curbDistToC < 16,
        `Expected opposite curb distance in [5.5, 16)m, got ${curbDistToC.toFixed(2)}m`
      );

      const insCRev = engine.dispatch({
        type: 'INSERT_STOP_INTO_LINE',
        companyId: 'company-1',
        lineId,
        insertIndex: 4,
        roadDraft: {
          tempId: 'c_rev',
          stopKind: 'bus',
          edgeId: oppProj.edgeId,
          distAlongEdge: oppProj.distAlongEdge,
          snapX: oppProj.snapX,
          snapY: oppProj.snapY,
          cursorX: oppCursorX,
          cursorY: oppCursorY,
          curbX: oppProj.curbX,
          curbY: oppProj.curbY,
          headingRad: oppProj.headingRad,
          bidirectional: false,
          isOneWay: oppProj.isOneWay,
          oppositeCurbX: oppProj.oppositeCurbX,
          oppositeCurbY: oppProj.oppositeCurbY,
          oppositeHeadingRad: oppProj.oppositeHeadingRad,
          label: 'Should become Stop C (обр.)',
        },
      });
      assert(insCRev.ok && insCRev.createdId, `Insert C (обр.) failed: ${insCRev.reason}`);
      const stopCRevId = insCRev.createdId!;
      assert(stopCRevId !== stopCId, 'Opposite curb click must NOT substitute existing Stop C');

      const stopCRev = ws.stops[stopCRevId];
      assert(stopCRev !== undefined, 'New reverse stop exists in state');
      assert(stopCRev.roadNodeId === stopC.roadNodeId, 'C (обр.) shares exact roadNodeId with C');
      assert(
        stopCRev.name === `${stopC.name} (обр.)`,
        `Expected reverse stop name "${stopC.name} (обр.)", got "${stopCRev.name}"`
      );
      assert(
        stopC.pairedStopId === stopCRevId && stopCRev.pairedStopId === stopCId,
        'C and C (обр.) must be mutually linked via pairedStopId'
      );
      assert(
        Math.cos(stopC.headingRad - stopCRev.headingRad) < -0.9,
        'C (обр.) must face opposite direction from C'
      );
      assert(
        JSON.stringify(line.stopIds) ===
          JSON.stringify([stopAId, stopBId, stopCId, stopDId, stopCRevId, stopBRevId]),
        'Line stopIds should be [A, B, C, D, C(обр.), B_rev]'
      );
      assert(!line.isBroken, 'Extended paired line must remain valid and unbroken');

      // 4) Clicking on the SAME curb as Stop C still deduplicates and reuses Stop C (no duplicate stop)
      const stopCountBeforeSameCurb = Object.keys(ws.stops).length;
      const sameProj = projectPointToRoadGraph(ws.roadGraph, stopC.curbX, stopC.curbY, 56, false)!;
      const insSameCurb = engine.dispatch({
        type: 'INSERT_STOP_INTO_LINE',
        companyId: 'company-1',
        lineId,
        insertIndex: 2,
        roadDraft: {
          tempId: 'c_same',
          stopKind: 'bus',
          edgeId: sameProj.edgeId,
          distAlongEdge: sameProj.distAlongEdge,
          snapX: sameProj.snapX,
          snapY: sameProj.snapY,
          cursorX: stopC.curbX,
          cursorY: stopC.curbY,
          curbX: sameProj.curbX,
          curbY: sameProj.curbY,
          headingRad: sameProj.headingRad,
          bidirectional: false,
          isOneWay: sameProj.isOneWay,
          oppositeCurbX: sameProj.oppositeCurbX,
          oppositeCurbY: sameProj.oppositeCurbY,
          oppositeHeadingRad: sameProj.oppositeHeadingRad,
          label: 'Dup C',
        },
      });
      assert(insSameCurb.ok && insSameCurb.createdId === stopCId, 'Same-curb click must reuse Stop C');
      assert(
        Object.keys(ws.stops).length === stopCountBeforeSameCurb,
        'Same-curb click must not create a new stop'
      );

      // 5) BUILD_PLANNED_LINE: placing a new blueprint point opposite an existing unpaired stop creates & pairs reverse stop
      const soloProj = projectPointToRoadGraph(ws.roadGraph, -105, -206, 56, false)!;
      const soloBuild = engine.dispatch({
        type: 'BUILD_STOP',
        companyId: 'company-1',
        name: 'Северная',
        edgeId: soloProj.edgeId,
        distAlongEdge: soloProj.distAlongEdge,
        snapX: soloProj.snapX,
        snapY: soloProj.snapY,
        cursorX: -105,
        cursorY: -206,
      });
      assert(soloBuild.ok && soloBuild.createdId, `Build solo stop failed: ${soloBuild.reason}`);
      const soloStop = ws.stops[soloBuild.createdId!];
      assert(!soloStop.pairedStopId, 'Solo stop starts unpaired');

      const soloOppX = soloStop.x - (soloStop.curbX - soloStop.x) * 1.4;
      const soloOppY = soloStop.y - (soloStop.curbY - soloStop.y) * 1.4;
      const soloOppDraft = makeDraft(soloOppX, soloOppY, 'Ignored Name', false, 'solo_opp');
      const eastDraft = makeDraft(105, -214, 'Восточная', false, 'east');

      const planRes = engine.dispatch({
        type: 'BUILD_PLANNED_LINE',
        companyId: 'company-1',
        mode: 'bus',
        isLoop: false,
        stops: [eastDraft, soloOppDraft],
      });
      assert(planRes.ok && planRes.createdId, `BUILD_PLANNED_LINE opposite curb failed: ${planRes.reason}`);
      assert(Boolean(soloStop.pairedStopId), 'Solo stop must now be paired after BUILD_PLANNED_LINE');
      const soloRev = ws.stops[soloStop.pairedStopId!];
      assert(soloRev !== undefined, 'Created reverse stop exists');
      assert(soloRev.roadNodeId === soloStop.roadNodeId, 'Planned reverse stop shares roadNodeId');
      assert(
        soloRev.name === 'Северная (обр.)',
        `Expected planned reverse stop name "Северная (обр.)", got "${soloRev.name}"`
      );
      assert(soloRev.pairedStopId === soloStop.id, 'Mutual pairedStopId link set by BUILD_PLANNED_LINE');
      const plannedLine = ws.lines[planRes.createdId!];
      assert(
        plannedLine.stopIds.includes(soloRev.id) && !plannedLine.stopIds.includes(soloStop.id),
        'Planned line must use newly created opposite-curb reverse stop, not old stop'
      );
    });
  },
};
