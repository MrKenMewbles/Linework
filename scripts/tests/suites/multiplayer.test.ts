import {
  buildStitchedRoadGraph,
  BUS_MODELS,
  BUS_PHYSICAL_TIME_SCALE,
  CONTRACT_REPLENISH_COOLDOWN_SIM_SEC,
  CoreEngine,
  ECONOMY_CONFIG,
  evaluateCompanyContracts,
  type CityConfig,
  type NormalizedTileData,
} from '../../../src/core';
import { TransitRouter } from '../../../src/core/sim/transitGraph';
import { SeededRng } from '../../../src/core/sim/prng';
import { FinanceManager } from '../../../src/core/economy/finance';
import {
  MultiplayerRoomManager,
  sanitizeCityConfig,
  sanitizePlayerName,
  sanitizeRoomCode,
  validateGameCommand,
} from '../../../src/server/roomManager';
import {
  TEST_CITY,
  makeSyntheticCityTile,
} from '../fixtures';
import { assert, type SuiteRegistrar } from '../runner';

export const multiplayerSuite: SuiteRegistrar = {
  id: 'multiplayer',
  label: 'Multiplayer Engine, Live Sync, Validation & RoomManager',
  register(test) {
    // ---------------------------------------------------------------------------
    // 8. Multi-Company CoreEngine Isolation, Ownership & Shared City Expansion
    // ---------------------------------------------------------------------------
    test('Multi-company CoreEngine enforces ownership, shares unlocked tiles, and builds leaderboard', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', true);
      const ws = engine.getState();
      ws.companies['company-1'].name = 'Альфа Транс';

      const added = engine.addCompany('company-2', 'Бета Экспресс', '#f97316', false);
      assert(
        added.id === 'company-2' && added.cashCents === ECONOMY_CONFIG.startingCashCents,
        `Second company starts with ${ECONOMY_CONFIG.startingCashCents}c`
      );

      const p1Line = Object.values(ws.lines)[0];
      const p1StopId = p1Line.stopIds[0];

      // Company 2 must NOT be able to mutate or delete Company 1's assets
      assert(
        !engine.dispatch({ type: 'DELETE_LINE', companyId: 'company-2', lineId: p1Line.id }).ok,
        'Company 2 cannot delete Company 1 line'
      );
      assert(
        !engine.dispatch({
          type: 'SET_LINE_FARE',
          companyId: 'company-2',
          lineId: p1Line.id,
          fareCents: 100,
        }).ok,
        'Company 2 cannot change Company 1 fare'
      );
      assert(
        !engine.dispatch({
          type: 'SET_LINE_STOPS',
          companyId: 'company-2',
          lineId: p1Line.id,
          stopIds: [...p1Line.stopIds].reverse(),
        }).ok,
        'Company 2 cannot edit Company 1 stops'
      );
      assert(
        !engine.dispatch({ type: 'REMOVE_STOP', companyId: 'company-2', stopId: p1StopId }).ok,
        'Company 2 cannot remove Company 1 stop'
      );

      // Shared city tile expansion unlocks sector for all companies
      const eastTile: NormalizedTileData = {
        ...makeSyntheticCityTile(),
        tileId: { z: 14, x: 8849, y: 5545 },
        tileKey: '14/8849/5545',
      };
      engine.addLoadedTile(eastTile, 'company-1');
      assert(
        ws.companies['company-1'].unlockedTileKeys.includes('14/8849/5545') &&
          ws.companies['company-2'].unlockedTileKeys.includes('14/8849/5545'),
        'Unlocked city tile is shared across all companies in the room'
      );

      const snap1 = engine.getHudSnapshot('company-1');
      const snap2 = engine.getHudSnapshot('company-2');
      assert(snap1.companyName === 'Альфа Транс', 'HUD snapshot includes own company name');
      assert(snap1.competitors.length === 2, 'HUD snapshot includes both companies in leaderboard');
      assert(
        snap1.competitors.some((c) => c.id === 'company-2' && c.name === 'Бета Экспресс'),
        'Competitor entry present in leaderboard'
      );
      assert(
        snap1.unlockableNeighbors.length > 0 &&
          snap2.unlockableNeighbors.length === snap1.unlockableNeighbors.length &&
          snap1.unlockableNeighbors[0].costCents === snap2.unlockableNeighbors[0].costCents,
        'Global city tile unlock pricing stays identical across all companies'
      );
    });

    // ---------------------------------------------------------------------------
    // 9. MultiplayerRoomManager Sanitization & Lifecycle Tests
    // ---------------------------------------------------------------------------
    test('MultiplayerRoomManager sanitization, room creation, host reconnect, private events, and clean disposal', async () => {
      assert(
        sanitizePlayerName('<script>alert(1)</script> Прага Экспресс') === 'scriptalert(1)/script Пр',
        'HTML brackets stripped and length capped at 24 chars'
      );
      assert(sanitizePlayerName('   ') === 'Перевозчик', 'Blank player name falls back safely');
      assert(sanitizeRoomCode('ab-12!cd') === 'AB12CD', 'Room code normalized to uppercase alnum');

      assert(
        sanitizeCityConfig({ originLat: 95, originLon: 14, centerTile: { z: 14, x: 1, y: 1 } }) ===
          null,
        'Out-of-range latitude rejected'
      );
      assert(
        sanitizeCityConfig({ originLat: 50, originLon: 14, centerTile: { z: 20, x: 1, y: 1 } }) ===
          null,
        'Out-of-range zoom rejected'
      );
      assert(sanitizeCityConfig(TEST_CITY) !== null, 'Valid CityConfig accepted');

      const mgr = new MultiplayerRoomManager({
        loadTilePbf: async () => Buffer.alloc(0), // Triggers clean deterministic synthetic fallback
      });
      try {
        const created = await mgr.createRoomDirect(TEST_CITY, 'Прага Транс');
        assert(created.roomCode.length === 6, 'Generated room code is 6 chars');
        assert(created.hostCompanyId === 'company-1', 'Host company initialized');
        assert(
          Object.keys(created.engine.getState().lines).length >= 1,
          'Room engine bootstrapped starter line'
        );

        // 3.3: Host reconnect + stale socket close must NOT transfer host, and milestone events must stay private
        const makeMockWs = () => {
          const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
          const sent: Array<Record<string, unknown>> = [];
          return {
            readyState: 1,
            sent,
            send(payload: string) {
              sent.push(JSON.parse(payload) as Record<string, unknown>);
            },
            close() {
              this.readyState = 3;
            },
            on(ev: string, fn: (...args: unknown[]) => void) {
              (listeners[ev] ??= []).push(fn);
            },
            emit(ev: string, ...args: unknown[]) {
              for (const fn of listeners[ev] ?? []) fn(...args);
            },
          };
        };

        const wsHost1 = makeMockWs();
        const wsGuest = makeMockWs();
        const wsHost2 = makeMockWs();

        mgr.attachSocket(wsHost1 as never);
        wsHost1.emit(
          'message',
          JSON.stringify({
            type: 'room:create',
            reqId: 'rc1',
            city: TEST_CITY,
            playerName: 'Хост',
          })
        );
        await new Promise((r) => setTimeout(r, 35));
        const hostJoined = wsHost1.sent.find((m) => m.type === 'room:joined') as
          | { roomCode?: string; companyId?: string; reconnectToken?: string; isHost?: boolean; liveRuntime?: unknown }
          | undefined;
        assert(
          hostJoined !== undefined && Boolean(hostJoined.roomCode) && Boolean(hostJoined.reconnectToken),
          'Host created room via WS and received reconnectToken'
        );
        assert(hostJoined!.liveRuntime !== undefined, 'room:joined includes liveRuntime payload (1.3)');

        const roomCode = hostJoined!.roomCode!;
        const hostToken = hostJoined!.reconnectToken!;

        mgr.attachSocket(wsGuest as never);
        wsGuest.emit(
          'message',
          JSON.stringify({
            type: 'room:join',
            reqId: 'rj1',
            roomCode,
            playerName: 'Гость',
          })
        );
        await new Promise((r) => setTimeout(r, 35));
        const guestJoined = wsGuest.sent.find((m) => m.type === 'room:joined') as
          | { companyId?: string; isHost?: boolean }
          | undefined;
        assert(guestJoined !== undefined && guestJoined.companyId === 'company-2' && !guestJoined.isHost, 'Guest joined as non-host company-2');

        // Reconnect host on wsHost2 BEFORE stale wsHost1 fires 'close'
        mgr.attachSocket(wsHost2 as never);
        wsHost2.emit(
          'message',
          JSON.stringify({
            type: 'room:join',
            reqId: 'rj2',
            roomCode,
            playerName: 'Хост',
            reconnectToken: hostToken,
          })
        );
        await new Promise((r) => setTimeout(r, 35));

        // Now close stale wsHost1 -> host MUST remain company-1 (not transferred to company-2)!
        wsHost1.emit('close');
        await new Promise((r) => setTimeout(r, 20));
        const playersMsgs = wsGuest.sent.filter((m) => m.type === 'room:players') as Array<{
          players?: Array<{ companyId: string; isHost: boolean }>;
        }>;
        const latestPlayers = playersMsgs[playersMsgs.length - 1]?.players ?? [];
        assert(
          latestPlayers.find((p) => p.companyId === 'company-1')?.isHost === true &&
            latestPlayers.find((p) => p.companyId === 'company-2')?.isHost === false,
          'Stale socket close after host reconnect must NOT transfer host to guest'
        );

        // Personal milestone event for company-1 must be delivered to wsHost2, NOT to wsGuest
        wsHost2.sent.length = 0;
        wsGuest.sent.length = 0;
        const internalRoom = (mgr as unknown as { rooms: Map<string, { engine: CoreEngine }> }).rooms.get(roomCode)!;
        internalRoom.engine.getState().companies['company-1'].totalPassengersCarried = 200;
        for (let i = 0; i < 65; i++) internalRoom.engine.advanceRealTime(0.05);
        // Wait for at least one 200ms broadcast tick
        await new Promise((r) => setTimeout(r, 260));
        const hostEvents = wsHost2.sent
          .filter((m) => m.type === 'world:tick')
          .flatMap((m) => (m.events as Array<{ kind?: string; companyId?: string }>) ?? []);
        const guestEvents = wsGuest.sent
          .filter((m) => m.type === 'world:tick')
          .flatMap((m) => (m.events as Array<{ kind?: string; companyId?: string }>) ?? []);
        assert(
          hostEvents.some((e) => e.kind === 'milestone'),
          'Host receives its own milestone visual event'
        );
        assert(
          !guestEvents.some((e) => e.kind === 'milestone' && e.companyId === 'company-1'),
          'Guest must NOT receive company-1 private milestone visual event'
        );
      } finally {
        mgr.dispose();
      }
    });

    // ---------------------------------------------------------------------------
    // 28. Regression (1.3, 4.2): Live Runtime Mirror Sync & Bridge LiveBusPose.layer
    // ---------------------------------------------------------------------------
    test('applyLiveRuntimeSync hydrates mirror analytics and getLiveBusPoses reports bridge layer > 0', () => {
      const tile = makeSyntheticCityTile();
      // Mark one horizontal road edge as a bridge (layer: 1)
      const bridgeRoad = tile.roads.find((r) => r.points[0].y === 0 && r.points[0].x === -210);
      assert(bridgeRoad !== undefined, 'Found central road for bridge test');
      bridgeRoad!.layer = 1;

      const hostEngine = new CoreEngine(TEST_CITY, [tile], 'company-1', true);
      const mirrorEngine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const hostWs = hostEngine.getState();

      // Run host briefly to generate passengers & boardings
      for (let i = 0; i < 40; i++) hostEngine.advanceRealTime(0.1);

      const lineId = Object.keys(hostWs.lines)[0];
      const stopId = hostWs.lines[lineId].stopIds[0];
      const busId = Object.keys(hostWs.buses)[0];
      hostWs.stops[stopId].todayBoardings = 17;
      hostWs.stops[stopId].waiting.push({
        id: 'sync_pax',
        originStopId: stopId,
        destinationStopId: hostWs.lines[lineId].stopIds[1],
        nextLineId: lineId,
        nextAlighStopId: hostWs.lines[lineId].stopIds[1],
        waitTimeSec: 12,
        maxPatienceSec: 1800,
        fareCents: 180,
        isTransfer: false,
      });

      mirrorEngine.loadSerialized(hostEngine.serialize(), [tile]);
      // Clear mirror stops waiting/boardings to simulate stale mirror before live runtime sync
      mirrorEngine.getState().stops[stopId].waiting = [];
      mirrorEngine.getState().stops[stopId].todayBoardings = 0;

      const snap = hostEngine.getHudSnapshot('company-1');
      const poses = hostEngine.getLiveBusPoses();
      const runtime = hostEngine.getLiveRuntimeSync();
      mirrorEngine.applyLiveRuntimeSync(snap, poses, runtime);

      const mirrorStopAnalytics = mirrorEngine.getStopAnalytics(stopId);
      const mirrorLineAnalytics = mirrorEngine.getLineAnalytics(lineId);
      assert(
        mirrorStopAnalytics !== null &&
          mirrorStopAnalytics.waitingCount >= 1 &&
          mirrorStopAnalytics.todayBoardings === 17,
        'Mirror engine stop analytics reflects live waiting & todayBoardings after applyLiveRuntimeSync'
      );
      assert(
        mirrorLineAnalytics !== null && mirrorLineAnalytics.busCount >= 1,
        'Mirror engine line analytics works after applyLiveRuntimeSync'
      );

      // 4.2 Bridge pose layer > 0
      const bridgeEdge = Object.values(hostWs.roadGraph.edges).find((e) => e.layer > 0);
      assert(bridgeEdge !== undefined, 'Bridge edge exists in roadGraph with layer > 0');
      const bus = hostWs.buses[busId];
      const line = hostWs.lines[lineId];
      const origLeg = line.legs[0];
      line.legs[0] = {
        ...origLeg,
        edgeIds: [bridgeEdge!.id],
        polyline: bridgeEdge!.points,
        lengthMeters: bridgeEdge!.lengthMeters,
      };
      bus.direction = 1;
      bus.legIndex = 0;
      bus.distanceOnLeg = bridgeEdge!.lengthMeters * 0.5;
      const bridgePose = hostEngine.getLiveBusPoses().find((p) => p.id === busId);
      assert(
        bridgePose !== undefined && (bridgePose.layer ?? 0) >= 1,
        `Bus on bridge edge must report layer >= 1, got ${bridgePose?.layer}`
      );
    });

    // ---------------------------------------------------------------------------
    // 29. Regression (1.4): Server validateGameCommand & CoreEngine Defensive Guards
    // ---------------------------------------------------------------------------
    test('validateGameCommand and CoreEngine.dispatch reject NaN, invalid enums, and oversized arrays', () => {
      assert(!validateGameCommand({ type: 'SET_SPEED', speed: 99 }, 'c1').ok, 'Reject speed 99');
      assert(!validateGameCommand({ type: 'SET_SPEED', speed: Number.NaN }, 'c1').ok, 'Reject NaN speed');
      assert(!validateGameCommand({ type: 'SET_LINE_FARE', lineId: 'l1', fareCents: Number.NaN }, 'c1').ok, 'Reject NaN fare');
      assert(!validateGameCommand({ type: 'CREATE_LINE', mode: 'spaceship' }, 'c1').ok, 'Reject invalid mode');
      assert(!validateGameCommand({ type: 'BUILD_STOP', stopKind: 'metro', snapX: 1, snapY: 2 }, 'c1').ok, 'Reject invalid stopKind');
      assert(
        !validateGameCommand(
          { type: 'SET_LINE_STOPS', lineId: 'l1', stopIds: Array.from({ length: 200 }, (_, i) => `s${i}`) },
          'c1'
        ).ok,
        'Reject oversized stopIds array'
      );
      const validSpeed = validateGameCommand({ type: 'SET_SPEED', speed: 2 }, 'c1');
      assert(validSpeed.ok && validSpeed.command.type === 'SET_SPEED', 'Accept valid SET_SPEED');

      // Direct engine guard against NaN poisoning
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', true);
      const ws = engine.getState();
      const lineId = Object.keys(ws.lines)[0];
      const origFare = ws.lines[lineId].fareCents;
      const badSpeed = engine.dispatch({ type: 'SET_SPEED', companyId: 'company-1', speed: Number.NaN as never });
      const badFare = engine.dispatch({
        type: 'SET_LINE_FARE',
        companyId: 'company-1',
        lineId,
        fareCents: Number.NaN,
      });
      assert(!badSpeed.ok && ws.speed === 1, 'CoreEngine rejects NaN SET_SPEED');
      assert(!badFare.ok && ws.lines[lineId].fareCents === origFare, 'CoreEngine rejects NaN fare');
    });

    // ---------------------------------------------------------------------------
    // 35. Multiplayer Contracts Isolation + Cooldown, hourlySeatSupply, Colors & ignoreOneWay
    // ---------------------------------------------------------------------------
    test('Multiplayer contracts isolate rewards/events, enforce 12h cooldown, sync hourlySeatSupply, vary colors, and support ignoreOneWay', () => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', true);
      engine.addCompany('company-2', 'Соперник', '#f43f5e', false);
      const ws = engine.getState();

      // 1) Distinct line colors between companies
      const c1Line = Object.values(ws.lines).find((l) => l.companyId === 'company-1')!;
      const c2Create = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-2', mode: 'bus' });
      assert(c2Create.ok && Boolean(c2Create.createdId), 'Company 2 created a bus line');
      const c2Line = ws.lines[c2Create.createdId!];
      assert(
        c2Line.color.toLowerCase() !== c1Line.color.toLowerCase(),
        `Company 2 first line color (${c2Line.color}) should differ from Company 1 (${c1Line.color})`
      );

      // 2) Contract rewards within €800–€1,800, strict company isolation, and 12h replenish cooldown
      const compA = ws.companies['company-1'];
      const compB = ws.companies['company-2'];
      const router = new TransitRouter();
      const finance = new FinanceManager();
      const rng = new SeededRng(42);
      let seq = 1;
      const nextId = (p = 't') => `${p}_${seq++}`;

      evaluateCompanyContracts(ws, compA, router, finance, rng, nextId);
      evaluateCompanyContracts(ws, compB, router, finance, rng, nextId);
      assert(compA.contracts.length === 3, `Company A starts with 3 contracts (got ${compA.contracts.length})`);
      const minContractReward = ECONOMY_CONFIG.contracts.baseRewardCents;
      const maxContractReward = ECONOMY_CONFIG.contracts.poiLinkMaxRewardCents;
      for (const c of compA.contracts) {
        assert(
          c.rewardCashCents >= minContractReward && c.rewardCashCents <= maxContractReward,
          `Contract ${c.type} reward €${c.rewardCashCents / 100} should be within €${minContractReward / 100}–€${maxContractReward / 100}`
        );
      }

      const rush = compA.contracts.find((c) => c.type === 'rush_hour')!;
      assert(Boolean(rush), 'Company A has a rush_hour contract');
      const cashABefore = compA.cashCents;
      const cashBBefore = compB.cashCents;
      compA.satisfaction = 92;
      compA.totalPassengersCarried = (rush.baselinePassengers ?? 0) + rush.progressTarget + 5;

      const evsA = evaluateCompanyContracts(ws, compA, router, finance, rng, nextId);
      assert(
        evsA.length >= 1 && evsA.every((ev) => ev.companyId === 'company-1'),
        'Contract events belong strictly to company-1'
      );
      const expectedReward = evsA.reduce((s, ev) => s + (ev.revenueCents ?? 0), 0);
      assert(
        expectedReward >= rush.rewardCashCents && compA.cashCents === cashABefore + expectedReward,
        'Company A received exact contract reward(s)'
      );
      assert(
        compB.cashCents === cashBBefore,
        'Company B balance is completely unaffected when Company A completes a contract'
      );
      const expectedRemaining = 3 - evsA.length;
      assert(
        compA.contracts.length === expectedRemaining,
        `Completed contract slot enters cooldown instead of instant refill (expected ${expectedRemaining}, got ${compA.contracts.length})`
      );

      // Advance < 12h: slots stay on cooldown
      ws.simTimeSec += CONTRACT_REPLENISH_COOLDOWN_SIM_SEC - 600;
      evaluateCompanyContracts(ws, compA, router, finance, rng, nextId);
      assert(
        compA.contracts.length === expectedRemaining,
        'Contract slot stays on cooldown before 12h elapses'
      );

      // Advance past 12h: 3rd contract replenishes
      ws.simTimeSec += 1200;
      evaluateCompanyContracts(ws, compA, router, finance, rng, nextId);
      assert(compA.contracts.length === 3, 'Contract slot replenishes after >= 12h cooldown');

      // 3) hourlySeatSupply reflects measured headwayMin in simulated game hours
      const perf = compA.linePerformance[c1Line.id];
      perf.headwayMin = 12.0; // 5 physical trips/h -> 5 * BUS_PHYSICAL_TIME_SCALE sim trips/h
      const lineBuses = Object.values(ws.buses).filter((b) => b.lineId === c1Line.id);
      const avgCap =
        lineBuses.reduce((s, b) => s + (BUS_MODELS[b.modelId]?.capacity ?? 0), 0) /
        Math.max(1, lineBuses.length);
      const expectedSimSeatsPerHour = Math.round(avgCap * 5 * BUS_PHYSICAL_TIME_SCALE);
      const analytics = engine.getLineAnalytics(c1Line.id)!;
      assert(
        analytics.headwayMin === 12 && analytics.hourlySeatSupply === expectedSimSeatsPerHour,
        `hourlySeatSupply (${analytics.hourlySeatSupply}) must match measured headwayMin=12 in sim-hours (${expectedSimSeatsPerHour})`
      );

      // 4) ignoreOneWay forces all stitched edges to oneWay: 'both'
      const simplifiedGraph = buildStitchedRoadGraph([tile], { ignoreOneWay: true });
      const anyOneWay = Object.values(simplifiedGraph.edges).some((e) => e.oneWay !== 'both');
      assert(!anyOneWay, 'buildStitchedRoadGraph({ ignoreOneWay: true }) must produce zero one-way edges');
    });
  },
};
