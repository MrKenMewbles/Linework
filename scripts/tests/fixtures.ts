import type { CityConfig, NormalizedTileData } from '../../src/core';

export const TEST_CITY: CityConfig = {
  id: 'test-city',
  name: 'Тестград',
  district: 'Центр',
  country: 'Тест',
  originLat: 50.0875,
  originLon: 14.4213,
  centerTile: { z: 14, x: 8848, y: 5545 },
  seed: 4242,
};

export function makeSyntheticCityTile(): NormalizedTileData {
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

export function makeDenseEuropeanCityTile(): NormalizedTileData {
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
