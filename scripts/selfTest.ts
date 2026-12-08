/**
 * Linework Automated Self-Test Suite
 * Run via: npm test  (or: npx tsx scripts/selfTest.ts)
 *
 * Verifies:
 *  1. POI classification (no parking/bicycle/utility leaks, valid landmarks/shops/cafes/parks)
 *  2. Directional edge orientation & right-hand lane separation (loops & bidirectional corridors)
 *  3. Directional V-chevron geometry (+Y normals, non-NaN buffers, exact opposite-lane offset)
 *  4. 2D polyline hit-testing accuracy for clicking transit lines
 *  5. CoreEngine full lifecycle: bootstrap, blueprint line creation (loop & non-loop), fleet ops,
 *     multi-minute simulation stepping, finance/occupancy/analytics invariants, save/load round-trip,
 *     and safe deletion without stale errors.
 */

import * as THREE from 'three';
import {
  buildStitchedRoadGraph,
  CONTRACT_REPLENISH_COOLDOWN_SIM_SEC,
  CoreEngine,
  evaluateCompanyContracts,
  findShortestRoadPath,
  BUS_MODELS,
  CRISIS_GRANT_CENTS,
  ECONOMY_CONFIG,
  MAX_FARE_CENTS,
  MIN_FARE_CENTS,
  OPEX_CALIBRATION,
  STOP_BUILD_COST_CENTS,
  STOP_REFUND_RATIO,
  TIME_CONFIG,
  VEHICLE_ECONOMICS,
  deriveVehicleEconomics,
  ensureActiveContracts,
  projectPointToRoadGraph,
  samplePolylineChassisPose,
  sampleUpcomingTurnSeverity,
  searchMapWorld,
  splitRoadEdgeAtPoint,
  type CityConfig,
  type NormalizedTileData,
  type PlannedStopDraft,
  type RoadGraph,
  type Vec2,
} from '../src/core';
import { mapPoiKind, pickLocalizedName } from '../src/core/map/mvtParser';
import {
  buildDirectionalChevronGeometry,
  buildDoubleTramRailsGeometry,
  buildFlatTransitRibbonGeometry,
  buildOverheadCatenaryGeometry,
  buildSmoothTransitRibbonGeometry,
  distancePointToPolylineSq,
  resolveLegEdgeDirections,
  type SmoothRibbonSample,
} from '../src/scene/builders/buildRoads';
import { buildTileBuildingsGroup } from '../src/scene/builders/buildBuildings';
import {
  computeLineEditDemandOverlay,
  computeModeSplitBreakdown,
  computeNetworkReachFactor,
  computeOverlayAnalytics,
  computePurposeAffinity,
  computeTransitModeShare,
  getTimeOfDayDemandMultiplier,
  integrateDemandCurveSec,
} from '../src/core/sim/demand';
import {
  computeLineBusLaneUpgrade,
  getVehicleTrafficSpeedMultiplier,
  rushHourTrafficCurve,
} from '../src/core/sim/traffic';
import { TransitRouter } from '../src/core/sim/transitGraph';
import { getCachedPassengerFlows } from '../src/core/sim/passengers';
import { stepBuses } from '../src/core/sim/buses';
import { stepCityEvents } from '../src/core/sim/events';
import { SeededRng } from '../src/core/sim/prng';
import {
  computeLineDetailedAnalytics,
  computeStopDetailedAnalytics,
} from '../src/core/sim/analytics';
import { FinanceManager } from '../src/core/economy/finance';
import { processDailyLoanPayments, takeCompanyLoan } from '../src/core/economy/loans';
import { evaluateCompanyMilestones } from '../src/core/economy/progression';
import {
  MultiplayerRoomManager,
  sanitizeCityConfig,
  sanitizeHexColor,
  sanitizePlayerName,
  sanitizeRoomCode,
  validateGameCommand,
} from '../src/server/roomManager';

let passed = 0;
let failed = 0;

function assert(cond: unknown, message: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertFinite(n: number, label: string): void {
  if (!Number.isFinite(n)) {
    throw new Error(`Expected finite number for ${label}, got ${n}`);
  }
}

function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  }
}

function makeSyntheticCityTile(): NormalizedTileData {
  // 5x5 urban street grid spanning [-500..500]m with a realistic mix of two-way avenues and one-way streets
  const roads: NormalizedTileData['roads'] = [];
  const xs = [-420, -210, 0, 210, 420];
  const ys = [-420, -210, 0, 210, 420];
  let rSeq = 1;

  // Horizontal avenues (all two-way except y = 210 which is one-way eastbound)
  for (let yi = 0; yi < ys.length; yi++) {
    const y = ys[yi];
    const isOneWay = yi === 3;
    for (let xi = 0; xi < xs.length - 1; xi++) {
      roads.push({
        id: `hr_${rSeq++}`,
        roadClass: yi === 2 ? 'primary' : 'secondary',
        widthMeters: yi === 2 ? 12 : 9.5,
        speedKmh: yi === 2 ? 50 : 40,
        oneWay: isOneWay ? 'forward' : 'both',
        busAccess: true,
        layer: 0,
        name: `Avenue ${yi + 1}`,
        tramTrack: yi === 2,
        points: [
          { x: xs[xi], y },
          { x: (xs[xi] + xs[xi + 1]) * 0.5, y },
          { x: xs[xi + 1], y },
        ],
      });
    }
  }

  // Vertical streets (two-way)
  for (let xi = 0; xi < xs.length; xi++) {
    const x = xs[xi];
    for (let yi = 0; yi < ys.length - 1; yi++) {
      roads.push({
        id: `vr_${rSeq++}`,
        roadClass: xi === 2 ? 'primary' : 'tertiary',
        widthMeters: xi === 2 ? 12 : 8.5,
        speedKmh: xi === 2 ? 50 : 35,
        oneWay: 'both',
        busAccess: true,
        layer: 0,
        name: `Street ${xi + 1}`,
        tramTrack: false,
        points: [
          { x, y: ys[yi] },
          { x, y: (ys[yi] + ys[yi + 1]) * 0.5 },
          { x, y: ys[yi + 1] },
        ],
      });
    }
  }

  // City blocks of buildings cleanly off roads
  const buildings: NormalizedTileData['buildings'] = [];
  const pois: NormalizedTileData['pois'] = [];
  let bSeq = 1;
  let pSeq = 1;

  for (let xi = 0; xi < xs.length - 1; xi++) {
    for (let yi = 0; yi < ys.length - 1; yi++) {
      const cx = (xs[xi] + xs[xi + 1]) * 0.5;
      const cy = (ys[yi] + ys[yi + 1]) * 0.5;
      const half = 55;
      const isCommercial = (xi + yi) % 2 === 0;
      buildings.push({
        id: `b_${bSeq++}`,
        kind: isCommercial ? 'commercial' : 'residential',
        heightMeters: isCommercial ? 24 : 15,
        points: [
          { x: cx - half, y: cy - half },
          { x: cx + half, y: cy - half },
          { x: cx + half, y: cy + half },
          { x: cx - half, y: cy + half },
        ],
      });
      pois.push({
        id: `poi_${pSeq++}`,
        name: isCommercial ? `Central Mall ${xi}-${yi}` : `Residence Cafe ${xi}-${yi}`,
        kind: isCommercial ? 'shop' : 'food',
        x: cx,
        y: cy,
        weight: isCommercial ? 2.4 : 1.5,
      });
    }
  }

  return {
    tileId: { z: 14, x: 8848, y: 5545 },
    tileKey: '14/8848/5545',
    originLat: 50.0875,
    originLon: 14.4213,
    boundsMeters: { minX: -520, maxX: 520, minY: -520, maxY: 520 },
    source: 'fallback',
    roads,
    buildings,
    landcover: [],
    pois,
    streetLabels: [],
    densityFactor: 1.35,
  };
}

const TEST_CITY: CityConfig = {
  id: 'test-city',
  name: 'Тестград',
  district: 'Центр',
  country: 'Тест',
  originLat: 50.0875,
  originLon: 14.4213,
  centerTile: { z: 14, x: 8848, y: 5545 },
  seed: 4242,
};

console.log('Running Linework automated self-tests...\n');

// ---------------------------------------------------------------------------
// 1. POI Classification Regression Tests
// ---------------------------------------------------------------------------
test('POI classifier rejects parking, bicycle rentals, post boxes, and utilities', () => {
  const rejected: Array<[string, string]> = [
    ['parking', 'parking'],
    ['amenity', 'bicycle_parking'],
    ['amenity', 'bicycle_rental'],
    ['amenity', 'charging_station'],
    ['amenity', 'post_box'],
    ['amenity', 'atm'],
    ['amenity', 'toilets'],
    ['amenity', 'waste_basket'],
    ['railway', 'tram_stop'],
    ['bus', 'bus_stop'],
  ];
  for (const [cls, sub] of rejected) {
    assert(
      mapPoiKind(cls, sub) === null,
      `Expected (${cls}, ${sub}) to be excluded, got ${JSON.stringify(mapPoiKind(cls, sub))}`
    );
  }
});

test('POI classifier maps genuine venues to expected categories', () => {
  assert(mapPoiKind('shop', 'supermarket')?.kind === 'shop', 'supermarket -> shop');
  assert(mapPoiKind('cafe', 'cafe')?.kind === 'food', 'cafe -> food');
  assert(mapPoiKind('restaurant', 'restaurant')?.kind === 'food', 'restaurant -> food');
  assert(mapPoiKind('museum', 'museum')?.kind === 'culture', 'museum -> culture');
  assert(mapPoiKind('park', 'park')?.kind === 'park', 'park -> park');
  assert(mapPoiKind('railway', 'station')?.kind === 'station', 'station -> station');
  assert(mapPoiKind('hospital', 'hospital')?.kind === 'hospital', 'hospital -> hospital');
  assert(mapPoiKind('university', 'university')?.kind === 'school', 'university -> school');
});

// ---------------------------------------------------------------------------
// 2. Directional Geometry, Right-Hand Lane Separation & V-Chevrons
// ---------------------------------------------------------------------------
test('Opposite travel directions separate strictly to opposite right-hand lanes', () => {
  const eastbound: Vec2[] = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
  ];
  const westbound: Vec2[] = [
    { x: 100, y: 0 },
    { x: 0, y: 0 },
  ];

  const ribEast = buildFlatTransitRibbonGeometry(eastbound, 3.0, 0.3, 3.0);
  const ribWest = buildFlatTransitRibbonGeometry(westbound, 3.0, 0.3, 3.0);
  assert(ribEast !== null && ribWest !== null, 'Both ribbons should build');

  const avgZ = (geo: THREE.BufferGeometry): number => {
    const pos = geo.getAttribute('position');
    let sum = 0;
    for (let i = 0; i < pos.count; i++) {
      const z = pos.getZ(i);
      assertFinite(z, 'ribbon vertex Z');
      sum += z;
    }
    return sum / pos.count;
  };

  const zEast = avgZ(ribEast!);
  const zWest = avgZ(ribWest!);
  assert(zEast > 2.5, `Eastbound right-hand lane should sit at +Z (~+3), got ${zEast}`);
  assert(zWest < -2.5, `Westbound right-hand lane should sit at -Z (~-3), got ${zWest}`);

  ribEast!.dispose();
  ribWest!.dispose();
});

test('Directional V-chevrons have finite buffers, valid indices, and upward +Y winding', () => {
  const pts: Vec2[] = [
    { x: 0, y: 0 },
    { x: 80, y: 0 },
    { x: 80, y: 80 },
  ];
  const geo = buildDirectionalChevronGeometry(pts, 0.35, 2.5, 22, 1.0, 2.4);
  assert(geo !== null, 'Chevron geometry should be generated');
  const pos = geo!.getAttribute('position');
  const idx = geo!.getIndex();
  assert(pos.count >= 6 && idx !== null && idx.count >= 12, 'At least one full chevron');

  for (let i = 0; i < pos.count; i++) {
    assertFinite(pos.getX(i), 'chevron X');
    assertFinite(pos.getY(i), 'chevron Y');
    assertFinite(pos.getZ(i), 'chevron Z');
  }

  // Verify every triangle's geometric cross product points strictly UP (+Y > 0)
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const cross = new THREE.Vector3();

  for (let t = 0; t < idx!.count; t += 3) {
    const a = idx!.getX(t);
    const b = idx!.getX(t + 1);
    const c = idx!.getX(t + 2);
    assert(a < pos.count && b < pos.count && c < pos.count, 'Index in bounds');
    v0.fromBufferAttribute(pos, a);
    v1.fromBufferAttribute(pos, b);
    v2.fromBufferAttribute(pos, c);
    e1.subVectors(v1, v0);
    e2.subVectors(v2, v0);
    cross.crossVectors(e1, e2);
    assert(cross.y > 0, `Chevron triangle ${t / 3} normal should face +Y, got ${cross.y}`);
  }
  geo!.dispose();
});

test('resolveLegEdgeDirections resolves multi-edge forward and reverse chains accurately', () => {
  const graph: RoadGraph = {
    nodes: {
      n0: { id: 'n0', x: 0, y: 0, degree: 1, maxRoadWidth: 9, maxLayer: 0, isStopCandidate: true },
      n1: { id: 'n1', x: 100, y: 0, degree: 2, maxRoadWidth: 9, maxLayer: 0, isStopCandidate: true },
      n2: { id: 'n2', x: 200, y: 0, degree: 1, maxRoadWidth: 9, maxLayer: 0, isStopCandidate: true },
    },
    edges: {
      e1: {
        id: 'e1',
        from: 'n0',
        to: 'n1',
        tileKey: '14/8848/5545',
        points: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
        ],
        widthMeters: 9,
        lengthMeters: 100,
        roadClass: 'secondary',
        oneWay: 'both',
        busAccess: true,
        speedKmh: 40,
        layer: 0,
        tramTrack: false,
      },
      e2: {
        id: 'e2',
        from: 'n2',
        to: 'n1', // Intentionally stored reversed in graph!
        tileKey: '14/8848/5545',
        points: [
          { x: 200, y: 0 },
          { x: 100, y: 0 },
        ],
        widthMeters: 9,
        lengthMeters: 100,
        roadClass: 'secondary',
        oneWay: 'both',
        busAccess: true,
        speedKmh: 40,
        layer: 0,
        tramTrack: false,
      },
    },
    adjacency: { n0: ['e1'], n1: ['e1', 'e2'], n2: ['e2'] },
    stopCandidateIds: ['n0', 'n1', 'n2'],
    worldBounds: { minX: -50, maxX: 250, minY: -50, maxY: 50 },
  };

  // Leg going n0 -> n1 -> n2 traverses e1 forward, e2 reverse
  const fwdSteps = resolveLegEdgeDirections(
    {
      edgeIds: ['e1', 'e2'],
      polyline: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 200, y: 0 },
      ],
    },
    graph
  );
  assert(fwdSteps.length === 2, '2 edge steps');
  assert(fwdSteps[0].forward === true, 'e1 forward from n0->n1');
  assert(fwdSteps[1].forward === false, 'e2 reverse from n1->n2');

  // Return leg going n2 -> n1 -> n0 traverses e2 forward, e1 reverse
  const revSteps = resolveLegEdgeDirections(
    {
      edgeIds: ['e2', 'e1'],
      polyline: [
        { x: 200, y: 0 },
        { x: 100, y: 0 },
        { x: 0, y: 0 },
      ],
    },
    graph
  );
  assert(revSteps.length === 2, '2 reverse edge steps');
  assert(revSteps[0].forward === true, 'e2 forward from n2->n1');
  assert(revSteps[1].forward === false, 'e1 reverse from n1->n0');
});

test('distancePointToPolylineSq accurately measures 2D click distance to transit lines', () => {
  const pl: Vec2[] = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
  ];
  assert(Math.abs(distancePointToPolylineSq(50, 0, pl)) < 1e-6, 'Point on segment has 0 distance');
  assert(Math.abs(distancePointToPolylineSq(50, 6, pl) - 36) < 1e-6, 'Perpendicular distance 6m -> 36');
  assert(Math.abs(distancePointToPolylineSq(-3, 4, pl) - 25) < 1e-6, 'Endpoint distance 5m -> 25');
});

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
// 4. English/Latin Localization for Non-Latin Cities (Tokyo, etc.)
// ---------------------------------------------------------------------------
test('pickLocalizedName prefers English/Latin tags for non-Latin scripts and romanizes Japanese brands/kana', () => {
  assert(
    pickLocalizedName({ name: '渋谷駅', 'name:en': 'Shibuya Station' }) === 'Shibuya Station',
    'Kanji name with name:en should pick English'
  );
  assert(
    pickLocalizedName({ name: '表参道', 'name:latin': 'Omotesando' }) === 'Omotesando',
    'Kanji name with name:latin should pick Latin'
  );
  assert(
    pickLocalizedName({ name: 'スターバックス' }) === 'Starbucks',
    'Known Japanese Katakana brand should map to English brand'
  );
  assert(
    pickLocalizedName({ name: 'ラーメン' }) === 'Ramen',
    'Pure Katakana should romanize cleanly'
  );
  assert(
    pickLocalizedName({ name: 'Staroměstské náměstí', 'name:en': 'Old Town Square' }) ===
      'Staroměstské náměstí',
    'Already-Latin local name should be preserved'
  );
  assert(
    pickLocalizedName({ name: 'Невский проспект', 'name:en': 'Nevsky Prospekt' }) ===
      'Невский проспект',
    'Already-Cyrillic local name should be preserved'
  );
});

// ---------------------------------------------------------------------------
// 5. 3D Overhead Electric Catenary Geometry (Trolleybus & Tram)
// ---------------------------------------------------------------------------
test('buildOverheadCatenaryGeometry generates finite poles, arms, and wires for trolleybus and tram', () => {
  const pts: Vec2[] = [
    { x: 0, y: 0 },
    { x: 120, y: 0 },
    { x: 240, y: 40 },
  ];

  for (const mode of ['trolleybus', 'tram'] as const) {
    const res = buildOverheadCatenaryGeometry(pts, 0.2, mode, {
      roadWidth: 10,
      bidirectional: mode === 'trolleybus',
    });
    assert(res !== null, `Catenary should build for ${mode}`);
    for (const [label, geo] of [
      ['poles', res!.polesGeo],
      ['arms', res!.armsGeo],
      ['wires', res!.wiresGeo],
    ] as const) {
      assert(geo !== null, `${mode} ${label} geometry should exist`);
      const pos = geo!.getAttribute('position');
      assert(pos.count > 0, `${mode} ${label} should have vertices`);
      for (let i = 0; i < pos.count; i++) {
        assertFinite(pos.getX(i), `${mode} ${label} X`);
        assertFinite(pos.getY(i), `${mode} ${label} Y`);
        assertFinite(pos.getZ(i), `${mode} ${label} Z`);
      }
      geo!.dispose();
    }
  }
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

  // Multinomial Logit mode split: Walk vs Private Car vs Public Transit
  const shortWalkHop = computeTransitModeShare(120, 260, 0, 180);
  const fastDirectTransit = computeTransitModeShare(1200, 320, 0, 180);
  const slowTransferExpensive = computeTransitModeShare(1200, 1250, 2, 400);
  const cheapDirect = computeTransitModeShare(1200, 320, 0, 100);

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
    fareCents: 380,
  });
  engine.dispatch({
    type: 'SET_LINE_FARE',
    companyId: 'company-2',
    lineId: compLineId,
    fareCents: 120,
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
// 8. Multi-Company CoreEngine Isolation, Ownership & Shared City Expansion
// ---------------------------------------------------------------------------
test('Multi-company CoreEngine enforces ownership, shares unlocked tiles, and builds leaderboard', () => {
  const tile = makeSyntheticCityTile();
  const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', true);
  const ws = engine.getState();
  ws.companies['company-1'].name = 'Альфа Транс';

  const added = engine.addCompany('company-2', 'Бета Экспресс', '#f97316', false);
  assert(added.id === 'company-2' && added.cashCents === 1500000, 'Second company starts with €15,000');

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
  assert(snap1.companyName === 'Альфа Транс', 'HUD snapshot includes own company name');
  assert(snap1.competitors.length === 2, 'HUD snapshot includes both companies in leaderboard');
  assert(
    snap1.competitors.some((c) => c.id === 'company-2' && c.name === 'Бета Экспресс'),
    'Competitor entry present in leaderboard'
  );
});

// ---------------------------------------------------------------------------
// 9. MultiplayerRoomManager Sanitization & Lifecycle Tests
// ---------------------------------------------------------------------------
async function runAsyncTests(): Promise<void> {
  try {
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

    passed++;
    console.log('  PASS  MultiplayerRoomManager sanitization, room creation, host reconnect, private events, and clean disposal');
  } catch (err) {
    failed++;
    console.error('  FAIL  MultiplayerRoomManager sanitization, room creation, host reconnect, private events, and clean disposal');
    console.error(`        ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  }
}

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

  engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-1', lineId: l1Id, fareCents: 180 });
  engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-1', lineId: l1bId, fareCents: 180 });
  engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-2', lineId: l2Id, fareCents: 220 });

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

  // 2. When allowInterCompanyTransfers = true, cross-company route works and Company 2 gets paid!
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
  const rev2Start = ws.companies['company-2'].todayLedger.fareRevenueCents;

  // Put passenger at A heading to D via Line 1 -> Line 2
  ws.stops[stopA].waiting.push({
    id: 'cross_pax',
    originStopId: stopA,
    destinationStopId: stopD,
    nextLineId: l1Id,
    nextAlighStopId: stopB,
    waitTimeSec: 0,
    maxPatienceSec: 1800,
    fareCents: 180,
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
    ws.companies['company-1'].todayLedger.fareRevenueCents === rev1Start + 180,
    'Company 1 collected €1.80 on initial boarding'
  );
  assert(
    bus1.passengers.length === 1 && bus1.passengers[0].paidCompanyId === 'company-1',
    'Onboard passenger tracks paidCompanyId = company-1'
  );

  // Bus 1 arrives at B -> passenger alights and queues for Company 2's Line 2
  bus1.dwellRemainingSec = 0;
  bus1.distanceOnLeg = ws.lines[l1Id].legs[0].lengthMeters - 0.5;
  stepBuses(ws, 1.0, router, finance, nextId, () => {});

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
  assert(
    ws.companies['company-2'].todayLedger.fareRevenueCents === rev2Start + 220,
    `Company 2 must collect €2.20 on inter-company transfer, got +${ws.companies['company-2'].todayLedger.fareRevenueCents - rev2Start}`
  );

  // 3. Verify intra-company transfer stays FREE (Company 1 -> Company 1 Line 1b)
  const rev1BeforeFree = ws.companies['company-1'].todayLedger.fareRevenueCents;
  ws.stops[stopB].waiting.push({
    id: 'intra_pax',
    originStopId: stopB,
    destinationStopId: stopE,
    nextLineId: l1bId,
    nextAlighStopId: stopE,
    waitTimeSec: 0,
    maxPatienceSec: 1800,
    fareCents: 180,
    isTransfer: true,
    paidCompanyId: 'company-1',
  });
  bus1b.direction = -1;
  bus1b.legIndex = ws.lines[l1bId].returnLegs.length - 1;
  bus1b.dwellRemainingSec = 0;
  bus1b.distanceOnLeg = ws.lines[l1bId].returnLegs[bus1b.legIndex].lengthMeters - 0.5;
  bus2.dwellRemainingSec = 100;
  stepBuses(ws, 1.0, router, finance, nextId, () => {});

  assert(bus1b.passengers.length === 1, 'Intra-company transfer boarded Line 1b');
  assert(
    ws.companies['company-1'].todayLedger.fareRevenueCents === rev1BeforeFree,
    'Intra-company transfer must NOT charge fare twice'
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

  engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-1', lineId: l1Id, fareCents: 180 });
  engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-1', lineId: l2Id, fareCents: 200 }); // <= 180 * 1.25 (225)
  engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-1', lineId: l3Id, fareCents: 260 }); // > 225 (too pricey)
  engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-2', lineId: l4Co2Id, fareCents: 180 });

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
      fareCents: 180,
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
      fareCents: 180,
      isTransfer: true,
      paidCompanyId: 'company-1',
    }
  );

  // 1. Expensive parallel line 3 (€2.60 > €2.25) arrives at A -> nobody boards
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
    fareCents: 180,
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
  company.cashCents = 500_000;
  const okAppend = engine.dispatch({
    type: 'APPEND_STOP_TO_LINE',
    companyId: 'company-1',
    lineId: t1Id,
    stopId: tramStopB,
  });
  assert(okAppend.ok, `APPEND_STOP_TO_LINE with sufficient funds should succeed: ${okAppend.reason}`);
  assert(company.cashCents < 500_000, 'Laying new tram rails deducts rail CAPEX');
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
// 21. Regression: RoadGraph Layer Isolation (Bridge Over Ground Road) + Portal Stitching
// ---------------------------------------------------------------------------
test('buildStitchedRoadGraph isolates mid-span bridge vertices from ground road underneath while connecting portals', () => {
  const tile: NormalizedTileData = {
    tileKey: '14/8845/5564',
    tileId: { z: 14, x: 8845, y: 5564 },
    originLat: 50.0875,
    originLon: 14.4213,
    source: 'fallback',
    boundsMeters: { minX: -200, maxX: 200, minY: -200, maxY: 200 },
    roads: [
      // Ground north-south road with explicit vertex at (0, 0) passing under bridge
      {
        id: 'ground_ns',
        roadClass: 'primary',
        widthMeters: 10,
        speedKmh: 50,
        oneWay: 'both',
        busAccess: true,
        layer: 0,
        name: 'Underpass St',
        points: [
          { x: 0, y: -150 },
          { x: 0, y: 0 },
          { x: 0, y: 150 },
        ],
      },
      // Ground east-west approaches at (-150..-100) and (100..150) connecting to bridge portals
      {
        id: 'ground_w',
        roadClass: 'primary',
        widthMeters: 10,
        speedKmh: 50,
        oneWay: 'both',
        busAccess: true,
        layer: 0,
        name: 'West Approach',
        points: [
          { x: -150, y: 0 },
          { x: -100, y: 0 },
        ],
      },
      {
        id: 'ground_e',
        roadClass: 'primary',
        widthMeters: 10,
        speedKmh: 50,
        oneWay: 'both',
        busAccess: true,
        layer: 0,
        name: 'East Approach',
        points: [
          { x: 100, y: 0 },
          { x: 150, y: 0 },
        ],
      },
      // Ground perimeter connector at y = -150 so both ground roads share one component
      {
        id: 'ground_south_link',
        roadClass: 'secondary',
        widthMeters: 8,
        speedKmh: 40,
        oneWay: 'both',
        busAccess: true,
        layer: 0,
        name: 'South Ring',
        points: [
          { x: -150, y: 0 },
          { x: -150, y: -150 },
          { x: 0, y: -150 },
          { x: 150, y: -150 },
          { x: 150, y: 0 },
        ],
      },
      // Bridge (layer = 1) from (-100, 0) -> (0, 0) -> (100, 0) sharing (0, 0) XY with ground_ns!
      {
        id: 'bridge_ew',
        roadClass: 'primary',
        widthMeters: 10,
        speedKmh: 50,
        oneWay: 'both',
        busAccess: true,
        layer: 1,
        name: 'Overpass Bridge',
        points: [
          { x: -100, y: 0 },
          { x: 0, y: 0 },
          { x: 100, y: 0 },
        ],
      },
    ],
    buildings: [],
    landcover: [],
    pois: [],
    streetLabels: [],
    densityFactor: 1,
  };

  const graph = buildStitchedRoadGraph([tile]);
  const groundMid = graph.nodes['n_0_0'];
  const bridgeMid = graph.nodes['n_0_0_l1'];
  assert(Boolean(groundMid), 'Ground node n_0_0 exists');
  assert(
    !bridgeMid || groundMid.id !== bridgeMid.id,
    'Bridge mid-span must NOT merge into ground node n_0_0'
  );
  // All edges incident to ground n_0_0 must have layer === 0
  const groundIncidentLayers = (graph.adjacency['n_0_0'] ?? []).map((eid) => graph.edges[eid]?.layer);
  assert(
    groundIncidentLayers.length > 0 && groundIncidentLayers.every((l) => l === 0),
    `Ground node n_0_0 must only connect to layer 0 edges, got layers: ${groundIncidentLayers.join(',')}`
  );

  // Portals at (-100, 0) and (100, 0) MUST remain connected so routing across the bridge works!
  const acrossBridge = findShortestRoadPath(graph, 'n_-300_0', 'n_300_0');
  assert(
    acrossBridge.found && acrossBridge.lengthMeters < 350,
    `Routing across bridge portals (-150,0 -> 150,0) must succeed directly (~300m), got found=${acrossBridge.found} len=${acrossBridge.lengthMeters}`
  );
});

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
    company.loans.length === 1 && company.loans[0].daysRemaining === 10 && company.loans[0].remainingPrincipalCents === 250_000,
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
// 27. Regression (1.1, 1.2, 4.1): Building Wall Normals, Tram Sleeper Winding & Catenary Clearance
// ---------------------------------------------------------------------------
test('Building wall normals face outward, tram sleepers face +Y upward, and catenary wires clear vehicles (>=11m)', () => {
  // 1.1 Building wall normals (both outer perimeter and inner courtyard hole)
  const dummyMat = new THREE.MeshStandardMaterial();
  const fakeMaterials = {
    buildingFacades: {
      commercial: dummyMat,
      residential: dummyMat,
      civic: dummyMat,
      generic: dummyMat,
    },
    buildingRoofs: {
      commercial: dummyMat,
      residential: dummyMat,
      civic: dummyMat,
      generic: dummyMat,
    },
  };
  const bldgRes = buildTileBuildingsGroup(
    [
      {
        id: 'b_courtyard',
        kind: 'civic',
        heightMeters: 18,
        points: [
          { x: -20, y: -20 },
          { x: 20, y: -20 },
          { x: 20, y: 20 },
          { x: -20, y: 20 },
        ],
        holes: [
          [
            { x: -6, y: -6 },
            { x: 6, y: -6 },
            { x: 6, y: 6 },
            { x: -6, y: 6 },
          ],
        ],
      },
    ],
    fakeMaterials as never
  );
  // First mesh in group for 'civic' is walls (added before roofs)
  const wallMesh = bldgRes.group.children[0] as THREE.Mesh;
  const pos = wallMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
  const norm = wallMesh.geometry.getAttribute('normal') as THREE.BufferAttribute;
  assert(pos.count > 0 && pos.count % 3 === 0, 'Wall mesh has non-empty triangle list');
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const faceN = new THREE.Vector3();
  const attrN = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 3) {
    v0.fromBufferAttribute(pos, i);
    v1.fromBufferAttribute(pos, i + 1);
    v2.fromBufferAttribute(pos, i + 2);
    e1.subVectors(v1, v0);
    e2.subVectors(v2, v0);
    faceN.crossVectors(e1, e2).normalize();
    attrN.fromBufferAttribute(norm, i).normalize();
    assert(
      faceN.dot(attrN) > 0.99,
      `Building wall normal must match geometric outward face winding (dot=${faceN.dot(attrN).toFixed(3)})`
    );
  }
  bldgRes.dispose();
  dummyMat.dispose();

  // 1.2 Tram sleepers triangle winding faces +Y upward
  const tramGeo = buildDoubleTramRailsGeometry(
    [
      { x: 0, y: 0 },
      { x: 60, y: 0 },
    ],
    0.2
  );
  assert(tramGeo.sleepersGeo !== null, 'Tram sleepers geometry built');
  const sPos = tramGeo.sleepersGeo!.getAttribute('position') as THREE.BufferAttribute;
  const sIdx = tramGeo.sleepersGeo!.getIndex()!;
  assert(sIdx.count >= 6, 'Sleepers have triangles');
  for (let i = 0; i < sIdx.count; i += 3) {
    v0.fromBufferAttribute(sPos, sIdx.getX(i));
    v1.fromBufferAttribute(sPos, sIdx.getX(i + 1));
    v2.fromBufferAttribute(sPos, sIdx.getX(i + 2));
    e1.subVectors(v1, v0);
    e2.subVectors(v2, v0);
    faceN.crossVectors(e1, e2);
    assert(
      faceN.y > 0,
      `Tram sleeper triangle winding must face +Y upward (got faceN.y=${faceN.y.toFixed(4)})`
    );
  }
  tramGeo.railsGeo?.dispose();
  tramGeo.sleepersGeo?.dispose();

  // 4.1 Overhead catenary wires >= 11m above ground for both trolleybus and tram
  for (const mode of ['trolleybus', 'tram'] as const) {
    const cat = buildOverheadCatenaryGeometry(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      0.2,
      mode
    );
    assert(cat.wiresGeo !== null, `Catenary wires built for ${mode}`);
    const wPos = cat.wiresGeo!.getAttribute('position') as THREE.BufferAttribute;
    let minY = Infinity;
    for (let i = 0; i < wPos.count; i++) {
      minY = Math.min(minY, wPos.getY(i));
    }
    assert(minY >= 11.0, `${mode} catenary wire Y must be >= 11.0m, got ${minY.toFixed(2)}m`);
    cat.wiresGeo?.dispose();
    cat.polesGeo?.dispose();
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
  engine.dispatch({ type: 'SET_LINE_FARE', companyId: 'company-1', lineId: lConcertId, fareCents: 180 });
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
    fareCents: 180,
    isTransfer: false,
  });
  cBus.direction = -1;
  cBus.legIndex = ws.lines[lConcertId].returnLegs.length - 1;
  cBus.dwellRemainingSec = 0;
  cBus.distanceOnLeg = ws.lines[lConcertId].returnLegs[cBus.legIndex].lengthMeters - 0.5;
  stepBuses(ws, 1.0, router, new FinanceManager(), () => 't34_id', () => {});
  assert(
    cBus.todayRevenueCents === 300,
    `Stop built inside active concert radius must earn 180+120=300c fare, got ${cBus.todayRevenueCents}`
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
  ws.companies['company-2'].linePerformance[lineId] = {
    lineId,
    todayBoardings: 33,
    todayAbandoned: 0,
    todayRevenueCents: 5940,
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
    rws.companies['company-2'].linePerformance[lineId]?.todayBoardings === 33,
    'linePerformance preserved across save/load'
  );
});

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
// 42. Explainable Logit Mode-Split Breakdown & Stop X-Ray Diagnosis
// ---------------------------------------------------------------------------
test('Logit mode-split sums strictly to 100% and responds monotonically to fare, wait time, and congestion', () => {
  const cases: Array<[number, number, number, number, number]> = [
    [250, 220, 0, 180, 0],
    [850, 420, 0, 180, 0],
    [1400, 620, 1, 240, 180],
    [2600, 900, 2, 420, 320],
    [1200, 350, 0, 50, 0],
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

  const base = computeModeSplitBreakdown(1200, 480, 0, 180, 0);
  const fasterWait = computeModeSplitBreakdown(1200, 260, 0, 180, 0);
  const congested = computeModeSplitBreakdown(1200, 480, 0, 180, 240);
  const pricey = computeModeSplitBreakdown(1200, 480, 0, 420, 0);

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
    `Raising fare €1.80 -> €4.20 must reduce transitPct (${base.transitPct}% -> ${pricey.transitPct}%)`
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

  // --- Part B: 3-day headless simulation of Starter M1 ---
  let starterM1Net = 0;
  let starterM1Pax = 0;
  {
    const tile = makeSyntheticCityTile();
    const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', true);
    const ws = engine.getState();
    const co = ws.companies['company-1'];

    advanceSimDays(engine, 3);

    const hist = co.ledgerHistory.slice(-3);
    assert(hist.length >= 2, `Expected >= 2 completed daily ledgers after 3 days, got ${hist.length}`);
    // Skip partial Day 1 (which starts at 07:30) for clean full-day operating average
    const fullDays = hist.length >= 3 ? hist.slice(1) : hist;
    const avgPax = fullDays.reduce((s, d) => s + d.passengersCarried, 0) / fullDays.length;
    const avgRev = fullDays.reduce((s, d) => s + d.fareRevenueCents, 0) / fullDays.length;
    const avgUpkeep = fullDays.reduce((s, d) => s + d.busUpkeepCents, 0) / fullDays.length;
    const avgFuel = fullDays.reduce((s, d) => s + d.busFuelCents, 0) / fullDays.length;
    const avgStop = fullDays.reduce((s, d) => s + d.stopUpkeepCents, 0) / fullDays.length;
    const avgCost = avgUpkeep + avgFuel + avgStop;
    const avgNet = avgRev - avgCost;

    console.log(
      `        [Economy 3d Starter M1] avgPax=${avgPax.toFixed(0)}/d | rev=€${(avgRev / 100).toFixed(0)}/d | cost=€${(avgCost / 100).toFixed(0)}/d (upkeep €${(avgUpkeep / 100).toFixed(0)} + fuel €${(avgFuel / 100).toFixed(0)} + stops €${(avgStop / 100).toFixed(0)}) | net=€${(avgNet / 100).toFixed(0)}/d | cash=€${(co.cashCents / 100).toFixed(0)}`
    );
    starterM1Net = avgNet;
    starterM1Pax = avgPax;
  }

  // --- Part C: 3-day apples-to-apples payback benchmark for Bus, Trolleybus, and Tram T3 ---
  {
    const runModeBenchmark = (
      mode: 'bus' | 'trolleybus' | 'tram',
      modelId: 'diesel' | 'trolleybus' | 'tram_classic'
    ) => {
      const tile = makeSyntheticCityTile();
      const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
      const ws = engine.getState();
      const co = ws.companies['company-1'];
      co.cashCents = 5_000_000;

      const stopKind = mode === 'tram' ? 'tram' : 'bus';
      const coords: Array<[number, number, string]> = [
        [-320, 0, 'Запад'],
        [-105, 0, 'Центр-З'],
        [105, 0, 'Центр-В'],
        [320, 0, 'Восток'],
      ];
      const stopIds = coords.map(([x, y, name]) => {
        const p = projectPointToRoadGraph(ws.roadGraph, x, y, 60, stopKind === 'tram')!;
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

    const busBench = runModeBenchmark('bus', 'diesel');
    const tbBench = runModeBenchmark('trolleybus', 'trolleybus');
    const tramBench = runModeBenchmark('tram', 'tram_classic');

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
    assert(starterM1Net > 0, `Starter M1 must be operating-profitable on average, got €${(starterM1Net / 100).toFixed(0)}/d`);
    assert(busBench.net > 0 && busBench.paybackDays <= 6.5, `Diesel bus payback out of healthy range: ${busBench.paybackDays.toFixed(1)}d`);
    assert(tbBench.net > 0 && tbBench.paybackDays <= 6.5, `Trolleybus payback out of healthy range: ${tbBench.paybackDays.toFixed(1)}d`);
    assert(tramBench.net > 0 && tramBench.paybackDays <= 9.0, `Tram T3 payback out of healthy range: ${tramBench.paybackDays.toFixed(1)}d`);
    assert(
      tramBench.avgPax >= busBench.avgPax,
      `Traffic-immune tram should carry at least as many pax as mixed-traffic bus on congested primary arterial (${tramBench.avgPax.toFixed(0)} vs ${busBench.avgPax.toFixed(0)})`
    );
  }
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

// ---------------------------------------------------------------------------
// 45. Google Maps-Style In-Game Search (Streets, POIs, Transit Stops)
// ---------------------------------------------------------------------------
test('searchMapWorld finds and ranks streets, POIs, and transit stops with prefix priority and ё/е normalization', () => {
  const tile = makeSyntheticCityTile();
  tile.streetLabels.push(
    { name: 'Тверская улица', roadClass: 'primary', x: 120, y: -40, angleRad: 0.25 },
    { name: 'Улица Королёва', roadClass: 'secondary', x: -80, y: 110, angleRad: 1.57 }
  );
  tile.pois.push(
    { id: 'poi_test_1', name: 'Тверской сквер', kind: 'park', x: 130, y: -25, weight: 2.0 },
    { id: 'poi_test_2', name: 'Центральный вокзал', kind: 'station', x: 0, y: 0, weight: 3.5 }
  );

  const engine = new CoreEngine(TEST_CITY, [tile], 'company-1', false);
  const ws = engine.getState();
  const pStop = projectPointToRoadGraph(ws.roadGraph, -140, 0, 60, false)!;
  const stopRes = engine.dispatch({
    type: 'BUILD_STOP',
    companyId: 'company-1',
    edgeId: pStop.edgeId,
    distAlongEdge: pStop.distAlongEdge,
    snapX: pStop.snapX,
    snapY: pStop.snapY,
    name: 'Тверская площадь',
  });
  assert(stopRes.ok && Boolean(stopRes.createdId), 'Mid-block stop builds cleanly');
  if (stopRes.createdId && ws.stops[stopRes.createdId]) {
    ws.stops[stopRes.createdId].name = 'Тверская площадь';
  }

  // Search "тверск" -> should find stop, street, and POI
  const resTversk = searchMapWorld(ws, 'тверск');
  assert(resTversk.length >= 3, `Expected >=3 results for "тверск", got ${resTversk.length}`);
  const kinds = new Set(resTversk.map((r) => r.kind));
  assert(
    kinds.has('stop') && kinds.has('street') && kinds.has('poi'),
    `Search should return stop, street, and poi results, got ${Array.from(kinds).join(',')}`
  );

  // ё/е normalization check: "королева" matches "Улица Королёва"
  const resKorolev = searchMapWorld(ws, 'королева');
  assert(
    resKorolev.some((r) => r.kind === 'street' && r.name === 'Улица Королёва'),
    'Search must normalize ё/е so "королева" matches "Улица Королёва"'
  );

  // Exact POI check: "вокзал" matches "Центральный вокзал"
  const resStation = searchMapWorld(ws, 'вокзал');
  assert(
    resStation.length > 0 && resStation[0].kind === 'poi' && resStation[0].name === 'Центральный вокзал',
    `Expected top result "Центральный вокзал", got ${resStation[0]?.name}`
  );
});

// ---------------------------------------------------------------------------
// 46. Smooth Transit Ribbon Geometry (90° Turns, Large Offsets & Roundabouts)
// ---------------------------------------------------------------------------
test('buildSmoothTransitRibbonGeometry produces finite, strictly +Y upward triangles on 90° offset turns and 10-segment roundabouts', () => {
  const verifyRibbonGeometry = (geo: THREE.BufferGeometry | null, label: string) => {
    assert(geo !== null, `${label}: expected non-null BufferGeometry`);
    const pos = geo!.getAttribute('position');
    const norm = geo!.getAttribute('normal');
    const uv = geo!.getAttribute('uv');
    const idx = geo!.getIndex();
    assert(pos && pos.count >= 3, `${label}: expected >= 3 vertices`);
    assert(idx && idx.count >= 3 && idx.count % 3 === 0, `${label}: expected valid triangle index buffer`);

    for (let i = 0; i < pos.array.length; i++) {
      assertFinite(pos.array[i] as number, `${label} position[${i}]`);
    }
    if (norm) {
      for (let i = 0; i < norm.array.length; i++) {
        assertFinite(norm.array[i] as number, `${label} normal[${i}]`);
      }
    }
    if (uv) {
      for (let i = 0; i < uv.array.length; i++) {
        assertFinite(uv.array[i] as number, `${label} uv[${i}]`);
      }
    }

    const triCount = idx!.count / 3;
    for (let t = 0; t < triCount; t++) {
      const a = idx!.getX(t * 3);
      const b = idx!.getX(t * 3 + 1);
      const c = idx!.getX(t * 3 + 2);
      const ax = pos.getX(a);
      const az = pos.getZ(a);
      const bx = pos.getX(b);
      const bz = pos.getZ(b);
      const cx = pos.getX(c);
      const cz = pos.getZ(c);
      // (e1 x e2).y where e1 = B - A, e2 = C - A
      const crossY = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      assert(
        Number.isFinite(crossY) && crossY > 0,
        `${label}: triangle ${t} must have strictly +Y normal (crossY=${crossY})`
      );
    }
    geo!.dispose();
  };

  // 1) 90° right and left turns with large inward & outward lateral offsets and varying widths
  const rightTurnPts: Vec2[] = [
    { x: 0, y: 0 },
    { x: 25, y: 0 },
    { x: 25, y: 25 },
  ];
  const leftTurnPts: Vec2[] = [
    { x: 0, y: 0 },
    { x: 25, y: 0 },
    { x: 25, y: -25 },
  ];

  const turnConfigs: Array<{ name: string; pts: Vec2[]; offset: number; widths: [number, number, number] }> = [
    { name: '90° right turn (inward offset +4.5, narrow)', pts: rightTurnPts, offset: 4.5, widths: [2.4, 2.4, 2.4] },
    { name: '90° right turn (inward offset +6.0, wide)', pts: rightTurnPts, offset: 6.0, widths: [4.8, 5.2, 4.4] },
    { name: '90° right turn (outward offset -4.5)', pts: rightTurnPts, offset: -4.5, widths: [3.2, 3.8, 2.9] },
    { name: '90° left turn (inward offset -4.5, narrow)', pts: leftTurnPts, offset: -4.5, widths: [2.4, 2.4, 2.4] },
    { name: '90° left turn (inward offset -6.0, wide)', pts: leftTurnPts, offset: -6.0, widths: [4.8, 5.2, 4.4] },
    { name: '90° left turn (outward offset +4.5)', pts: leftTurnPts, offset: 4.5, widths: [3.2, 3.8, 2.9] },
  ];

  for (const cfg of turnConfigs) {
    const samples: SmoothRibbonSample[] = cfg.pts.map((p, idx) => ({
      x: p.x,
      y: p.y,
      width: cfg.widths[idx],
      elevY: 0.28,
      offset: cfg.offset,
    }));
    verifyRibbonGeometry(
      buildSmoothTransitRibbonGeometry(samples, { closed: false, startCap: true, endCap: false, filletCorners: true }),
      cfg.name
    );
  }

  // 2) Closed 10-segment roundabout loop with short segments (center, inward offset, outward offset)
  const ringSegs = 10;
  const ringRadius = 11.5;
  for (const ringOffset of [0, 3.5, -3.5]) {
    const ringSamples: SmoothRibbonSample[] = [];
    for (let i = 0; i < ringSegs; i++) {
      const a = (i / ringSegs) * Math.PI * 2;
      ringSamples.push({
        x: Math.cos(a) * ringRadius,
        y: Math.sin(a) * ringRadius,
        width: 3.1,
        elevY: 0.28,
        offset: ringOffset,
      });
    }
    verifyRibbonGeometry(
      buildSmoothTransitRibbonGeometry(ringSamples, { closed: true, roundCaps: false, filletCorners: true }),
      `10-segment roundabout (offset=${ringOffset})`
    );
  }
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
  for (const c of compA.contracts) {
    assert(
      c.rewardCashCents >= 80_000 && c.rewardCashCents <= 180_000,
      `Contract ${c.type} reward €${c.rewardCashCents / 100} should be within €800–€1,800`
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

  // 3) hourlySeatSupply reflects measured headwayMin
  const perf = compA.linePerformance[c1Line.id];
  perf.headwayMin = 12.0; // 5 trips/hour
  const lineBuses = Object.values(ws.buses).filter((b) => b.lineId === c1Line.id);
  const avgCap =
    lineBuses.reduce((s, b) => s + (BUS_MODELS[b.modelId]?.capacity ?? 0), 0) /
    Math.max(1, lineBuses.length);
  const analytics = engine.getLineAnalytics(c1Line.id)!;
  assert(
    analytics.headwayMin === 12 && analytics.hourlySeatSupply === Math.round(avgCap * 5),
    `hourlySeatSupply (${analytics.hourlySeatSupply}) must match measured headwayMin=12 (${Math.round(avgCap * 5)})`
  );

  // 4) ignoreOneWay forces all stitched edges to oneWay: 'both'
  const simplifiedGraph = buildStitchedRoadGraph([tile], { ignoreOneWay: true });
  const anyOneWay = Object.values(simplifiedGraph.edges).some((e) => e.oneWay !== 'both');
  assert(!anyOneWay, 'buildStitchedRoadGraph({ ignoreOneWay: true }) must produce zero one-way edges');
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

  // --- 3 & 4) 1 normal isolated line vs 2-line connected transfer network + tile unlock invariance ---
  let isolatedNetPerBus = 0;
  let isolatedPaxPerBus = 0;
  let isolatedLine1TileCount1Pax = 0;
  {
    const tile = makeSyntheticCityTile();
    const engine = new CoreEngine({ ...TEST_CITY, difficulty: 'normal' }, [tile], 'company-1', false);
    const ws = engine.getState();
    const co = ws.companies['company-1'];
    co.cashCents = 5_000_000;
    const sIds = [
      buildStopAt(engine, -320, 0, 'Запад'),
      buildStopAt(engine, -105, 0, 'Центр-З'),
      buildStopAt(engine, 105, 0, 'Центр-В'),
      buildStopAt(engine, 320, 0, 'Восток'),
    ];
    const lineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
    engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId, stopIds: sIds });
    engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId });

    const samples: Array<{ pax: number; rev: number; cost: number }> = [];
    advanceDays(engine, 3, () => {
      const perf = co.linePerformance[lineId];
      if (perf) samples.push({ pax: perf.lastDayBoardings, rev: perf.lastDayRevenueCents, cost: perf.lastDayCostCents });
    });
    const full = samples.slice(1);
    isolatedPaxPerBus = full.reduce((s, d) => s + d.pax, 0) / full.length;
    isolatedNetPerBus = full.reduce((s, d) => s + (d.rev - d.cost), 0) / full.length;
    isolatedLine1TileCount1Pax = isolatedPaxPerBus;
    const payback = BUS_MODELS.diesel.purchaseCostCents / isolatedNetPerBus;
    console.log(
      `        [Balance 3: 1 Isolated Line] pax/bus=${isolatedPaxPerBus.toFixed(0)}/d, net/bus=€${(isolatedNetPerBus / 100).toFixed(0)}/d, payback=${payback.toFixed(2)}d`
    );
    assert(
      isolatedNetPerBus > 0 && payback >= 1.1 && payback <= 1.9,
      `1 isolated normal bus line payback should be in ~1.2-1.8d window, got ${payback.toFixed(2)}d`
    );

    // Unlock a 2nd neighbor tile and verify Tile-1 line passenger flow does NOT drop!
    ws.activeEvents = [];
    const flowBeforeUnlock = getCachedPassengerFlows(ws, new TransitRouter()).reduce(
      (s, e) => s + e.flowPerSec,
      0
    );
    const tile2 = makeSyntheticCityTile();
    tile2.tileId = { z: tile.tileId.z, x: tile.tileId.x + 1, y: tile.tileId.y };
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
    engine.addLoadedTile(tile2, 'company-1');

    const flowAfterUnlock = getCachedPassengerFlows(ws, new TransitRouter()).reduce(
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

  // --- 4b) Connected 2-line transfer network (E-W + N-S sharing central transfer hub): higher profit/bus on Line 1 & faster payback ---
  {
    const tile = makeSyntheticCityTile();
    const engine = new CoreEngine({ ...TEST_CITY, difficulty: 'normal' }, [tile], 'company-1', false);
    const ws = engine.getState();
    const co = ws.companies['company-1'];
    co.cashCents = 5_000_000;

    // Line 1: West <-> East (identical corridor to Balance 3)
    const l1Stops = [
      buildStopAt(engine, -320, 0, 'Запад'),
      buildStopAt(engine, -105, 0, 'Центр-З'),
      buildStopAt(engine, 105, 0, 'Центр-В'),
      buildStopAt(engine, 320, 0, 'Восток'),
    ];
    const line1 = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
    engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId: line1, stopIds: l1Stops });
    engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: line1 });

    // Line 2: North <-> Center-West (shared transfer stop!) <-> South (2 buses for fast transfer headway)
    const l2Stops = [
      buildStopAt(engine, 0, -320, 'Север'),
      l1Stops[1], // Direct same-stop transfer hub with Line 1
      buildStopAt(engine, 0, 320, 'Юг'),
    ];
    const line2 = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
    engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId: line2, stopIds: l2Stops });
    engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: line2 });
    engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: line2 });

    const transferFlowPerDay = getCachedPassengerFlows(ws, new TransitRouter())
      .filter((f) => f.firstAlightStopId !== f.toStopId)
      .reduce((s, f) => s + f.flowPerSec * 86400, 0);

    const samples: Array<{ l1Pax: number; l2Pax: number; l1Net: number; l2Net: number; avgNet: number }> = [];
    advanceDays(engine, 3, () => {
      const p1 = co.linePerformance[line1];
      const p2 = co.linePerformance[line2];
      if (p1 && p2) {
        const n1 = p1.lastDayRevenueCents - p1.lastDayCostCents;
        const n2 = p2.lastDayRevenueCents - p2.lastDayCostCents;
        samples.push({
          l1Pax: p1.lastDayBoardings,
          l2Pax: p2.lastDayBoardings,
          l1Net: n1,
          l2Net: n2,
          avgNet: (n1 + n2) / 3,
        });
      }
    });
    const full = samples.slice(1);
    const l1ConnectedNet = full.reduce((s, d) => s + d.l1Net, 0) / full.length;
    const l2ConnectedNet = full.reduce((s, d) => s + d.l2Net, 0) / full.length;
    const l1ConnectedPax = full.reduce((s, d) => s + d.l1Pax, 0) / full.length;
    const l2ConnectedPax = full.reduce((s, d) => s + d.l2Pax, 0) / full.length;
    const totalConnectedPax = l1ConnectedPax + l2ConnectedPax;
    const totalConnectedNet = l1ConnectedNet + l2ConnectedNet;
    const avgNetPerBus = full.reduce((s, d) => s + d.avgNet, 0) / full.length;
    const l1Payback = BUS_MODELS.diesel.purchaseCostCents / l1ConnectedNet;
    console.log(
      `        [Balance 4b: 2-Line Transfer Network] totalPax=${totalConnectedPax.toFixed(0)}/d (was ${isolatedPaxPerBus.toFixed(0)}), totalNet=€${(totalConnectedNet / 100).toFixed(0)}/d (was €${(isolatedNetPerBus / 100).toFixed(0)}), L1 net=€${(l1ConnectedNet / 100).toFixed(0)}/d, L2 net=€${(l2ConnectedNet / 100).toFixed(0)}/d, xfer=${transferFlowPerDay.toFixed(0)}/d, avgNet/bus=€${(avgNetPerBus / 100).toFixed(0)}/d, L1 payback=${l1Payback.toFixed(2)}d`
    );
    assert(
      transferFlowPerDay > 20,
      `Connected 2-line transfer network must generate cross-line transfers, got ${transferFlowPerDay.toFixed(1)}/d`
    );
    assert(
      l1ConnectedNet > 0 && l2ConnectedNet > 0,
      `Both lines in a connected 2-line network must be profitable (L1=€${(l1ConnectedNet / 100).toFixed(0)}/d, L2=€${(l2ConnectedNet / 100).toFixed(0)}/d)`
    );
    assert(
      totalConnectedPax > isolatedPaxPerBus * 1.5 && totalConnectedNet > isolatedNetPerBus,
      `Connected 2-line network must grow total ridership (${totalConnectedPax.toFixed(0)} vs ${isolatedPaxPerBus.toFixed(0)}) and net profit (€${(totalConnectedNet / 100).toFixed(0)} vs €${(isolatedNetPerBus / 100).toFixed(0)})`
    );
    assert(
      l1Payback <= 2.5,
      `Connected Line 1 payback should remain healthy (<= 2.5d), got ${l1Payback.toFixed(2)}d`
    );
  }

  // --- 5) Anti-spam: flooding a medium line with 8 diesel buses hurts total net profit / goes negative ---
  {
    const tile = makeSyntheticCityTile();
    const engine = new CoreEngine({ ...TEST_CITY, difficulty: 'normal' }, [tile], 'company-1', false);
    const ws = engine.getState();
    const co = ws.companies['company-1'];
    co.cashCents = 10_000_000;

    const sIds = [
      buildStopAt(engine, -320, 0, 'Запад'),
      buildStopAt(engine, -105, 0, 'Центр-З'),
      buildStopAt(engine, 105, 0, 'Центр-В'),
      buildStopAt(engine, 320, 0, 'Восток'),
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
      `Over-fleeting 8 diesel buses on a medium line must reduce total net profit below 0, got €${(spamNet / 100).toFixed(0)}/d`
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

// ---------------------------------------------------------------------------
// 49. Dense European City (Prague-like), Transparent Time, 3 km Loop, Crowding & Tram vs Articulated
// ---------------------------------------------------------------------------
function makeDenseEuropeanCityTile(): NormalizedTileData {
  const roads: NormalizedTileData['roads'] = [];
  const xs = [-420, -210, 0, 210, 420];
  const ys = [-420, -210, 0, 210, 420];
  let rSeq = 1;

  for (let yi = 0; yi < ys.length; yi++) {
    const y = ys[yi];
    for (let xi = 0; xi < xs.length - 1; xi++) {
      roads.push({
        id: `dr_h_${rSeq++}`,
        roadClass: y === 0 ? 'primary' : 'secondary',
        widthMeters: y === 0 ? 12 : 9.5,
        speedKmh: y === 0 ? 50 : 40,
        oneWay: 'both',
        busAccess: true,
        layer: 0,
        name: `Národní ${yi + 1}`,
        tramTrack: y === 0,
        points: [
          { x: xs[xi], y },
          { x: (xs[xi] + xs[xi + 1]) * 0.5, y },
          { x: xs[xi + 1], y },
        ],
      });
    }
  }
  for (let xi = 0; xi < xs.length; xi++) {
    const x = xs[xi];
    for (let yi = 0; yi < ys.length - 1; yi++) {
      roads.push({
        id: `dr_v_${rSeq++}`,
        roadClass: x === 0 ? 'primary' : 'secondary',
        widthMeters: x === 0 ? 12 : 9.5,
        speedKmh: x === 0 ? 50 : 40,
        oneWay: 'both',
        busAccess: true,
        layer: 0,
        name: `Václavská ${xi + 1}`,
        tramTrack: x === 0,
        points: [
          { x, y: ys[yi] },
          { x, y: (ys[yi] + ys[yi + 1]) * 0.5 },
          { x, y: ys[yi + 1] },
        ],
      });
    }
  }

  const buildings: NormalizedTileData['buildings'] = [];
  const pois: NormalizedTileData['pois'] = [];
  let bSeq = 1;
  let pSeq = 1;
  const bKinds: Array<'residential' | 'commercial' | 'generic' | 'civic'> = [
    'generic',
    'residential',
    'commercial',
    'generic',
    'residential',
    'commercial',
    'generic',
    'residential',
    'civic',
    'commercial',
  ];
  const poiKinds: Array<{ kind: NormalizedTileData['pois'][number]['kind']; weight: number }> = [
    { kind: 'shop', weight: 2.2 },
    { kind: 'food', weight: 1.8 },
    { kind: 'office', weight: 2.6 },
    { kind: 'culture', weight: 2.4 },
    { kind: 'hotel', weight: 2.1 },
    { kind: 'shop', weight: 1.9 },
    { kind: 'food', weight: 1.7 },
    { kind: 'station', weight: 3.4 },
  ];

  // 16 urban blocks x 10 multi-story buildings = 160 buildings, x 8 POIs = 128 POIs
  for (let xi = 0; xi < xs.length - 1; xi++) {
    for (let yi = 0; yi < ys.length - 1; yi++) {
      const bx0 = xs[xi] + 22;
      const by0 = ys[yi] + 22;
      const span = 166;
      for (let bi = 0; bi < 10; bi++) {
        const col = bi % 5;
        const row = Math.floor(bi / 5);
        const cx = bx0 + 18 + col * (span / 5);
        const cy = by0 + 28 + row * 95;
        const halfW = 14;
        const halfH = 22;
        const kind = bKinds[(xi + yi + bi) % bKinds.length];
        const heightMeters = 17 + ((xi * 3 + yi * 5 + bi) % 3) * 3.4; // 5-7 floors
        buildings.push({
          id: `db_${bSeq++}`,
          kind,
          heightMeters,
          points: [
            { x: cx - halfW, y: cy - halfH },
            { x: cx + halfW, y: cy - halfH },
            { x: cx + halfW, y: cy + halfH },
            { x: cx - halfW, y: cy + halfH },
          ],
        });
      }
      for (let pi = 0; pi < 8; pi++) {
        const spec = poiKinds[(xi + yi + pi) % poiKinds.length];
        pois.push({
          id: `dp_${pSeq++}`,
          name: `Praha Venue ${xi}-${yi}-${pi}`,
          kind: spec.kind,
          x: bx0 + 15 + (pi % 4) * 44,
          y: by0 + 30 + Math.floor(pi / 4) * 90,
          weight: spec.weight,
        });
      }
    }
  }

  return {
    tileId: { z: 14, x: 8848, y: 5545 },
    tileKey: '14/8848/5545',
    originLat: 50.0875,
    originLon: 14.4213,
    boundsMeters: { minX: -520, maxX: 520, minY: -520, maxY: 520 },
    source: 'fallback',
    roads,
    buildings,
    landcover: [],
    pois,
    streetLabels: [],
    densityFactor: 1.45,
  };
}

test('Dense European city balance, transparent time & 3km loop, crowding penalties, and Articulated vs Tram T3 roles', () => {
  // 1) Transparent TIME_CONFIG & normalized 24h time curve
  assert(TIME_CONFIG.gameDayRealMinutesAt1x === 90, `Expected 90 real min/day at 1x, got ${TIME_CONFIG.gameDayRealMinutesAt1x}`);
  assert(Math.abs(TIME_CONFIG.simSecondsPerRealSec - 16) < 0.01, `Expected simSecondsPerRealSec=16, got ${TIME_CONFIG.simSecondsPerRealSec}`);
  assert(Math.abs(TIME_CONFIG.busPhysicalTimeScale - 0.35) < 0.005, `Expected busPhysicalTimeScale=0.35, got ${TIME_CONFIG.busPhysicalTimeScale}`);
  assert(Math.abs(TIME_CONFIG.busDwellTimeScale - 0.375) < 0.005, `Expected busDwellTimeScale=0.375, got ${TIME_CONFIG.busDwellTimeScale}`);
  assert(
    JSON.stringify(TIME_CONFIG.allowedSpeeds) === JSON.stringify([0, 1, 2, 3]),
    `Expected allowedSpeeds [0,1,2,3], got ${JSON.stringify(TIME_CONFIG.allowedSpeeds)}`
  );

  let curveSum = 0;
  const curveSamples = 288;
  for (let i = 0; i < curveSamples; i++) {
    curveSum += getTimeOfDayDemandMultiplier((i / curveSamples) * 86400).total;
  }
  const curveMean = curveSum / curveSamples;
  assert(
    Math.abs(curveMean - 1.0) <= 0.01,
    `24h time-of-day demand curve mean must be 1.0 ± 0.01, got ${curveMean.toFixed(4)}`
  );

  // 2) Formula-derived vehicle economics & Articulated Bus vs Tram T3 roles
  assert(OPEX_CALIBRATION === VEHICLE_ECONOMICS, 'OPEX_CALIBRATION must remain aliased to VEHICLE_ECONOMICS');
  assert(
    BUS_MODELS.diesel.dailyUpkeepCents >= 60_000,
    `BUS_MODELS.diesel fixed daily upkeep must be >= €600/day (60_000c), got €${(BUS_MODELS.diesel.dailyUpkeepCents / 100).toFixed(2)}`
  );
  assert(
    BUS_MODELS.diesel.purchaseCostCents >= 180_000,
    `BUS_MODELS.diesel purchase price must be >= €1,800 (180_000c), got €${(BUS_MODELS.diesel.purchaseCostCents / 100).toFixed(2)}`
  );
  assert(
    ECONOMY_CONFIG.startingCashCents === 1_500_000,
    `Starting cash derived from diesel price must be €15,000, got €${(ECONOMY_CONFIG.startingCashCents / 100).toFixed(0)}`
  );
  for (const model of Object.values(BUS_MODELS)) {
    const derived = deriveVehicleEconomics(
      model.capacity,
      model.perSeatEfficiency,
      model.fuelShare,
      model.capexModeMult
    );
    assert(
      model.purchaseCostCents === derived.purchaseCostCents &&
        model.dailyUpkeepCents === derived.dailyUpkeepCents &&
        model.perKmCostCents === derived.perKmCostCents,
      `Model ${model.id} prices must match deriveVehicleEconomics()`
    );
  }
  assert(BUS_MODELS.articulated.capacity === 95, `Expected articulated capacity 95, got ${BUS_MODELS.articulated.capacity}`);
  assert(BUS_MODELS.articulated.unlockStars === 2, `Expected articulated unlockStars 2, got ${BUS_MODELS.articulated.unlockStars}`);
  assert(BUS_MODELS.tram_classic.capacity === 150, `Expected tram_classic capacity 150, got ${BUS_MODELS.tram_classic.capacity}`);
  const articUpkeepPerSeat = BUS_MODELS.articulated.dailyUpkeepCents / BUS_MODELS.articulated.capacity;
  const tramUpkeepPerSeat = BUS_MODELS.tram_classic.dailyUpkeepCents / BUS_MODELS.tram_classic.capacity;
  assert(
    tramUpkeepPerSeat < articUpkeepPerSeat * 0.75,
    `Tram T3 OPEX/seat (€${(tramUpkeepPerSeat / 100).toFixed(2)}) must be substantially lower than Articulated (€${(articUpkeepPerSeat / 100).toFixed(2)})`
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

  // 3) Dense Prague-like city on normal & very_hard: active spawning (never empty stops) + rev/OPEX <= 2.4 on very_hard
  const runDensePrague = (difficulty: 'normal' | 'very_hard') => {
    const tile = makeDenseEuropeanCityTile();
    assert(tile.buildings.length >= 150 && tile.pois.length >= 120, 'Dense city tile must have >=150 buildings and >=120 POIs');
    const engine = new CoreEngine({ ...TEST_CITY, difficulty }, [tile], 'company-1', false);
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
    assert(setRes.ok, `Dense Prague (${difficulty}) SET_LINE_STOPS failed: ${setRes.reason}`);
    const buyRes = engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId });
    assert(buyRes.ok, `Dense Prague (${difficulty}) BUY_BUS failed: ${buyRes.reason}`);

    engine.dispatch({ type: 'SET_SPEED', companyId: 'company-1', speed: 3 });
    let prevDay = ws.day;
    let daysDone = 0;
    const ratios: number[] = [];
    let lastPax = 0;
    let lastRev = 0;
    let lastCost = 0;
    let peakWaiting = 0;
    while (daysDone < 3) {
      ws.activeEvents = [];
      engine.advanceRealTime(0.15);
      const curWaiting = Object.values(ws.stops).reduce((s, st) => s + st.waiting.length, 0);
      if (curWaiting > peakWaiting) peakWaiting = curWaiting;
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
      `        [Dense Prague ${difficulty} 1-bus] pax=${lastPax}/d, peakWait=${peakWaiting}, rev=€${(lastRev / 100).toFixed(0)}, opex=€${(lastCost / 100).toFixed(0)}, rev/opex=${avgRatio.toFixed(2)}`
    );
    return { avgRatio, lastPax, lastRev, lastCost, peakWaiting };
  };

  {
    const normalRes = runDensePrague('normal');
    assert(
      normalRes.lastPax >= 200 && normalRes.peakWaiting >= 5,
      `Dense city on normal must actively spawn passengers (got pax=${normalRes.lastPax}/d, peakWait=${normalRes.peakWaiting})`
    );
    const vhRes = runDensePrague('very_hard');
    assert(
      vhRes.lastPax >= 150 && vhRes.peakWaiting >= 4,
      `Dense city on very_hard must actively spawn passengers (got pax=${vhRes.lastPax}/d, peakWait=${vhRes.peakWaiting})`
    );
    assert(
      vhRes.avgRatio <= 2.4,
      `Dense European city on very_hard must not exploit revenue/OPEX (> 2.4), got ${vhRes.avgRatio.toFixed(2)}`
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
    console.log(
      `        [3km Loop Clock Test] length=${Math.round(line.totalLengthMeters)}m, lapTime=${lapMinutes.toFixed(1)} sim-min`
    );
    assert(
      lapMinutes > 4 && lapMinutes < 25,
      `~3 km loop must complete in < 25 in-game minutes, got ${lapMinutes.toFixed(1)} min`
    );

    // 5) Crowding, queue-denial, bang-bang immunity & foreign-queue isolation in TransitRouter
    // Create a parallel free Line B sharing loopStops[0] -> loopStops[2]
    const lineBId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
    assert(
      engine.dispatch({
        type: 'SET_LINE_STOPS',
        companyId: 'company-1',
        lineId: lineBId,
        stopIds: [loopStops[0], loopStops[1], loopStops[2]],
        isLoop: false,
      }).ok,
      'Parallel free Line B configured'
    );
    assert(
      engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: lineBId }).ok,
      'Parallel free Line B bus purchased'
    );

    // Clear queues and occupancy before measuring clean baselines
    for (const st of Object.values(ws.stops)) st.waiting = [];
    if (co.linePerformance[lineId]) co.linePerformance[lineId].avgOccupancyPct = 0;
    if (co.linePerformance[lineBId]) co.linePerformance[lineBId].avgOccupancyPct = 0;

    const router = new TransitRouter();
    const baseRoutes = router.findRoutes(ws, loopStops[0], loopStops[2]);
    const baseRoute = baseRoutes.find((r) => r.firstLineId === lineId);
    const baseRouteB = baseRoutes.find((r) => r.firstLineId === lineBId);
    assert(baseRoute !== undefined && baseRoute.reachable, 'Base Line A route must be reachable');
    assert(baseRouteB !== undefined && baseRouteB.reachable, 'Base Line B route must be reachable');

    // Instantaneous full cabin on 1 bus while smoothed avgOccupancyPct = 0 must NOT trigger bang-bang crowding penalty
    const savedPax = bus.passengers;
    bus.passengers = Array.from({ length: BUS_MODELS.diesel.capacity }, () => ({
      destinationStopId: loopStops[2],
      alightStopId: loopStops[2],
    }));
    const liveOnlyRoutes = router.findRoutes(ws, loopStops[0], loopStops[2]);
    const liveOnlyA = liveOnlyRoutes.find((r) => r.firstLineId === lineId);
    assert(
      liveOnlyA !== undefined && Math.abs(liveOnlyA.generalizedCostSec - baseRoute!.generalizedCostSec) < 0.01,
      `Instantaneous cabin load alone must not trigger bang-bang crowding penalty (${baseRoute!.generalizedCostSec.toFixed(1)}s vs ${liveOnlyA?.generalizedCostSec.toFixed(1)}s)`
    );
    bus.passengers = savedPax;

    // Set smoothed avgOccupancyPct = 100 without manual invalidate() to test automatic crowding invalidation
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
    const crowdedRoutes = router.findRoutes(ws, loopStops[0], loopStops[2]);
    const crowdedRoute = crowdedRoutes.find((r) => r.firstLineId === lineId);
    assert(crowdedRoute !== undefined && crowdedRoute.reachable, 'Crowded Line A route must still be reachable');
    assert(
      crowdedRoute!.generalizedCostSec > baseRoute!.generalizedCostSec * 1.15,
      `100% smoothed occupancy must substantially raise generalizedCostSec (${baseRoute!.generalizedCostSec.toFixed(0)}s -> ${crowdedRoute!.generalizedCostSec.toFixed(0)}s)`
    );
    assert(
      crowdedRoute!.generalizedCostSec - baseRoute!.generalizedCostSec <= 420.5,
      `Crowding wait penalty must be capped at maxCrowdingWaitSec=420s (got +${(crowdedRoute!.generalizedCostSec - baseRoute!.generalizedCostSec).toFixed(1)}s)`
    );

    // Foreign-queue isolation: 80 waiting passengers for Line A must raise Line A cost
    // and MUST NOT change parallel free Line B's generalizedCostSec at the shared stop!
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
        fareCents: 180,
        isTransfer: false,
      });
    }
    const queueRoutes = router.findRoutes(ws, loopStops[0], loopStops[2]);
    const queueRouteA = queueRoutes.find((r) => r.firstLineId === lineId);
    const queueRouteB = queueRoutes.find((r) => r.firstLineId === lineBId);
    assert(queueRouteA !== undefined && queueRouteA.reachable, 'Queue-crowded Line A route must be reachable');
    assert(queueRouteB !== undefined && queueRouteB.reachable, 'Parallel free Line B route must be reachable');
    assert(
      queueRouteA!.generalizedCostSec > crowdedRoute!.generalizedCostSec,
      `Overflowing Line A queue (>capacity) must further raise Line A generalizedCostSec (${crowdedRoute!.generalizedCostSec.toFixed(0)}s -> ${queueRouteA!.generalizedCostSec.toFixed(0)}s)`
    );
    assert(
      Math.abs(queueRouteB!.generalizedCostSec - baseRouteB!.generalizedCostSec) < 0.01,
      `Foreign-queue bug: 80 waiting pax for Line A must NOT raise parallel free Line B generalizedCostSec (${baseRouteB!.generalizedCostSec.toFixed(1)}s -> ${queueRouteB!.generalizedCostSec.toFixed(1)}s)`
    );
    console.log(
      `        [Crowding Feedback] LineA: base=${baseRoute!.generalizedCostSec.toFixed(0)}s -> occ100%=${crowdedRoute!.generalizedCostSec.toFixed(0)}s -> queue80=${queueRouteA!.generalizedCostSec.toFixed(0)}s | LineB: ${baseRouteB!.generalizedCostSec.toFixed(0)}s -> ${queueRouteB!.generalizedCostSec.toFixed(0)}s`
    );
  }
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
// 52. Day 1 Demand-Curve Revenue Projection, Reach Saturation & Edge Cases
// ---------------------------------------------------------------------------
test('Day 1 revenue projection integrates demand curve, reach factor saturates smoothly, and sim edge cases are handled', () => {
  // 1) Demand curve integral equals 86400 over any full 24h day
  const fullDayIntegral = integrateDemandCurveSec(0, 86400);
  assert(
    Math.abs(fullDayIntegral - 86400) < 1e-3,
    `Full 24h demand curve integral must equal 86400, got ${fullDayIntegral}`
  );

  // Michaelis-Menten network reach factor: f = 0.18 => exact 0.50; monotonic & <= 1
  const halfReach = computeNetworkReachFactor(18, 100, 1);
  assert(
    Math.abs(halfReach - 0.5) < 1e-6,
    `computeNetworkReachFactor at f=0.18 must be 0.50, got ${halfReach}`
  );
  assert(computeNetworkReachFactor(0, 100) === 0, 'Zero reachable attraction must yield 0 reach factor');

  // Day 1 morning rush revenue projection (1 hour after 07:30 -> 08:30):
  // If a bus earns revenue at an exact €1,200/day rate shaped by the demand curve,
  // updateRollingSurplus must project ~€1,200/day (not 4x lower under old 4h denominator).
  const tile = makeDenseEuropeanCityTile();
  const engine = new CoreEngine({ ...TEST_CITY, difficulty: 'normal' }, [tile], 'company-1', false);
  const ws = engine.getState();
  const co = ws.companies['company-1'];
  const fm = new FinanceManager();

  ws.day = 1;
  ws.simTimeSec = TIME_CONFIG.startOfDaySec + 3600; // 08:30 (1h into Day 1)
  const expectedDailyRev = 120_000; // €1,200/day
  const rushWeightedSec = integrateDemandCurveSec(TIME_CONFIG.startOfDaySec, ws.simTimeSec);
  co.todayLedger.fareRevenueCents = Math.round(expectedDailyRev * (rushWeightedSec / 86400));
  co.todayLedger.busFuelCents = 0;
  co.operatingSurplusCents = 0;
  // Converge EMA over several ticks
  for (let i = 0; i < 40; i++) {
    fm.updateRollingSurplus(ws, co);
  }
  assert(
    Math.abs(co.operatingSurplusCents - expectedDailyRev) <= 1_500,
    `Day 1 1-hour morning projection must converge near €1,200/day, got €${(co.operatingSurplusCents / 100).toFixed(2)}/day`
  );

  // 2) Selling the last bus on a line must prune/reroute waiting passengers instead of stranding them
  const pA = projectPointToRoadGraph(ws.roadGraph, -240, 0, 80, false)!;
  const pB = projectPointToRoadGraph(ws.roadGraph, 240, 0, 80, false)!;
  const stopA = engine.dispatch({
    type: 'BUILD_STOP',
    companyId: 'company-1',
    edgeId: pA.edgeId,
    distAlongEdge: pA.distAlongEdge,
    snapX: pA.snapX,
    snapY: pA.snapY,
    name: 'EdgeA',
  }).createdId!;
  const stopB = engine.dispatch({
    type: 'BUILD_STOP',
    companyId: 'company-1',
    edgeId: pB.edgeId,
    distAlongEdge: pB.distAlongEdge,
    snapX: pB.snapX,
    snapY: pB.snapY,
    name: 'EdgeB',
  }).createdId!;
  const busLineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'bus' }).createdId!;
  assert(
    engine.dispatch({ type: 'SET_LINE_STOPS', companyId: 'company-1', lineId: busLineId, stopIds: [stopA, stopB] }).ok,
    'Edge bus line configured'
  );
  const onlyBusId = engine.dispatch({ type: 'BUY_BUS', companyId: 'company-1', modelId: 'diesel', lineId: busLineId }).createdId!;
  ws.stops[stopA].waiting.push({
    id: 'stranded_test_1',
    originStopId: stopA,
    destinationStopId: stopB,
    nextLineId: busLineId,
    nextAlighStopId: stopB,
    waitTimeSec: 0,
    maxPatienceSec: 1800,
    fareCents: 180,
    isTransfer: false,
  });
  assert(
    engine.dispatch({ type: 'SELL_BUS', companyId: 'company-1', busId: onlyBusId }).ok,
    'Selling last bus succeeds'
  );
  assert(
    ws.stops[stopA].waiting.length === 0,
    `Selling last bus on a line with no alternative must clear stranded queue (remaining=${ws.stops[stopA].waiting.length})`
  );

  // 3) INSERT_STOP_INTO_LINE must reject inserting an incompatible stop kind (bus stop into tram line)
  const tramLineId = engine.dispatch({ type: 'CREATE_LINE', companyId: 'company-1', mode: 'tram' }).createdId!;
  const badInsert = engine.dispatch({
    type: 'INSERT_STOP_INTO_LINE',
    companyId: 'company-1',
    lineId: tramLineId,
    insertIndex: 0,
    existingStopId: stopA,
  });
  assert(!badInsert.ok, 'INSERT_STOP_INTO_LINE must reject bus stop on tram line');

  // 4) ensureActiveContracts on a sparse tile (0 POIs, 0 demand cells) must not break early with 0 contracts
  const emptyTile: NormalizedTileData = {
    ...tile,
    pois: [],
    buildings: [],
  };
  const sparseEngine = new CoreEngine(TEST_CITY, [emptyTile], 'company-1', false);
  const sparseWs = sparseEngine.getState();
  const sparseCo = sparseWs.companies['company-1'];
  sparseCo.contracts = [];
  sparseWs.demandCells = [];
  ensureActiveContracts(sparseWs, sparseCo, new SeededRng(42), (p = 'id') => `${p}_${sparseWs.nextSeq++}`);
  assert(
    sparseCo.contracts.length === 3,
    `Sparse tile with 0 anchors must still generate 3 non-poi_link contracts, got ${sparseCo.contracts.length}`
  );
});

runAsyncTests().then(() => {
  console.log(`\nSelf-test summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exitCode = 1;
  }
});
