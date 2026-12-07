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
  CoreEngine,
  findShortestRoadPath,
  MAX_FARE_CENTS,
  MIN_FARE_CENTS,
  projectPointToRoadGraph,
  type CityConfig,
  type NormalizedTileData,
  type PlannedStopDraft,
  type RoadGraph,
  type Vec2,
} from '../src/core';
import { mapPoiKind, pickLocalizedName } from '../src/core/map/mvtParser';
import {
  buildDirectionalChevronGeometry,
  buildFlatTransitRibbonGeometry,
  buildOverheadCatenaryGeometry,
  distancePointToPolylineSq,
  resolveLegEdgeDirections,
} from '../src/scene/builders/buildRoads';
import {
  computeOverlayAnalytics,
  computePurposeAffinity,
  computeTransitModeShare,
} from '../src/core/sim/demand';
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
import {
  MultiplayerRoomManager,
  sanitizeCityConfig,
  sanitizePlayerName,
  sanitizeRoomCode,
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
    } finally {
      mgr.dispose();
    }

    passed++;
    console.log('  PASS  MultiplayerRoomManager sanitization, room creation, and clean disposal');
  } catch (err) {
    failed++;
    console.error('  FAIL  MultiplayerRoomManager sanitization, room creation, and clean disposal');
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

runAsyncTests().then(() => {
  console.log(`\nSelf-test summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exitCode = 1;
  }
});
