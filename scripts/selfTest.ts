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
  CoreEngine,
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
  computePurposeAffinity,
  computeTransitModeShare,
} from '../src/core/sim/demand';
import { TransitRouter } from '../src/core/sim/transitGraph';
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

runAsyncTests().then(() => {
  console.log(`\nSelf-test summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exitCode = 1;
  }
});
