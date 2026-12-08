import {
  buildStitchedRoadGraph,
  CoreEngine,
  findShortestRoadPath,
  projectPointToRoadGraph,
  searchMapWorld,
  type NormalizedTileData,
  type RoadGraph,
} from '../../../src/core';
import {
  mapPoiKind,
  pickLocalizedName,
} from '../../../src/core/map/mvtParser';
import {
  TEST_CITY,
  makeSyntheticCityTile,
} from '../fixtures';
import { assert, type SuiteRegistrar } from '../runner';

export const mapSuite: SuiteRegistrar = {
  id: 'map',
  label: 'Map, POI, Localization, Road Graph & Search',
  register(test) {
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
  },
};
