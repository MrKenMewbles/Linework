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

function populateDenseUrbanBlocks(
  tilePrefix: string,
  xs: number[],
  ys: number[],
  venuePrefix: string,
  skipBlock?: (cx: number, cy: number) => boolean
): {
  buildings: NormalizedTileData['buildings'];
  pois: NormalizedTileData['pois'];
} {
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

  for (let xi = 0; xi < xs.length - 1; xi++) {
    for (let yi = 0; yi < ys.length - 1; yi++) {
      const bx0 = xs[xi] + 22;
      const by0 = ys[yi] + 22;
      const bw = xs[xi + 1] - xs[xi] - 44;
      const bh = ys[yi + 1] - ys[yi] - 44;
      if (bw < 60 || bh < 60) continue;
      const midX = (xs[xi] + xs[xi + 1]) * 0.5;
      const midY = (ys[yi] + ys[yi + 1]) * 0.5;
      if (skipBlock?.(midX, midY)) continue;

      for (let bi = 0; bi < 10; bi++) {
        const col = bi % 5;
        const row = Math.floor(bi / 5);
        const cx = bx0 + 18 + col * (bw / 5);
        const cy = by0 + 28 + row * (bh * 0.55);
        const halfW = 14;
        const halfH = 22;
        const kind = bKinds[(xi + yi + bi) % bKinds.length];
        const heightMeters = 17 + ((xi * 3 + yi * 5 + bi) % 3) * 3.4;
        buildings.push({
          id: `${tilePrefix}_b_${bSeq++}`,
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
          id: `${tilePrefix}_p_${pSeq++}`,
          name: `${venuePrefix} ${xi}-${yi}-${pi}`,
          kind: spec.kind,
          x: bx0 + 15 + (pi % 4) * (bw / 4),
          y: by0 + 30 + Math.floor(pi / 4) * (bh * 0.52),
          weight: spec.weight,
        });
      }
    }
  }
  return { buildings, pois };
}

/**
 * Berlin-like straight orthogonal grid (wide 50 km/h avenues, minimal circuity ~1.0).
 */
export function makeBerlinGridCityTiles(): { city: CityConfig; tiles: [NormalizedTileData, NormalizedTileData] } {
  const city: CityConfig = {
    id: 'berlin-test',
    name: 'Берлин',
    district: 'Митте',
    country: 'Германия',
    originLat: 52.52,
    originLon: 13.405,
    centerTile: { z: 14, x: 8801, y: 5374 },
    seed: 1001,
  };

  const makeTile = (offsetX: number, tx: number, prefix: string): NormalizedTileData => {
    const xs = [-420, -210, 0, 210, 420].map((v) => v + offsetX);
    const ys = [-420, -210, 0, 210, 420];
    const roads: NormalizedTileData['roads'] = [];
    let rSeq = 1;
    for (let yi = 0; yi < ys.length; yi++) {
      const y = ys[yi];
      for (let xi = 0; xi < xs.length - 1; xi++) {
        roads.push({
          id: `${prefix}_h_${rSeq++}`,
          roadClass: y === 0 ? 'primary' : 'secondary',
          widthMeters: y === 0 ? 13 : 10,
          speedKmh: y === 0 ? 50 : 45,
          oneWay: 'both',
          busAccess: true,
          layer: 0,
          name: `Unter den Linden ${yi + 1}`,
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
          id: `${prefix}_v_${rSeq++}`,
          roadClass: xi === 2 ? 'primary' : 'secondary',
          widthMeters: xi === 2 ? 12 : 9.5,
          speedKmh: xi === 2 ? 50 : 42,
          oneWay: 'both',
          busAccess: true,
          layer: 0,
          name: `Friedrichstraße ${xi + 1}`,
          tramTrack: false,
          points: [
            { x, y: ys[yi] },
            { x, y: (ys[yi] + ys[yi + 1]) * 0.5 },
            { x, y: ys[yi + 1] },
          ],
        });
      }
    }
    const { buildings, pois } = populateDenseUrbanBlocks(prefix, xs, ys, 'Berlin Venue');
    return {
      tileId: { z: 14, x: tx, y: city.centerTile.y },
      tileKey: `14/${tx}/${city.centerTile.y}`,
      originLat: city.originLat,
      originLon: city.originLon,
      boundsMeters: { minX: -520 + offsetX, maxX: 520 + offsetX, minY: -520, maxY: 520 },
      source: 'fallback',
      roads,
      buildings,
      landcover: [],
      pois,
      streetLabels: [],
      densityFactor: 1.45,
    };
  };

  return {
    city,
    tiles: [
      makeTile(0, city.centerTile.x, 'ber1'),
      makeTile(840, city.centerTile.x + 1, 'ber2'),
    ],
  };
}

/**
 * Prague-like historic city split by the Vltava river with only 2 bridges (at y=-210 and y=+210,
 * NO bridge at y=0) plus winding curved streets — producing realistic bridge detours & high circuity.
 */
export function makePragueRiverCityTiles(): { city: CityConfig; tiles: [NormalizedTileData, NormalizedTileData] } {
  const city: CityConfig = {
    id: 'prague-test',
    name: 'Прага',
    district: 'Старе-Место',
    country: 'Чехия',
    originLat: 50.0875,
    originLon: 14.4213,
    centerTile: { z: 14, x: 8848, y: 5545 },
    seed: 2002,
  };

  // River corridor sits between x=210 and x=420 (in tile 1's eastern side); only y=-210 and y=+210 have bridges!
  const makeTile = (offsetX: number, tx: number, prefix: string, hasRiver: boolean): NormalizedTileData => {
    const xs = [-420, -210, 0, 210, 420].map((v) => v + offsetX);
    const ys = [-420, -210, 0, 210, 420];
    const roads: NormalizedTileData['roads'] = [];
    let rSeq = 1;

    for (let yi = 0; yi < ys.length; yi++) {
      const y = ys[yi];
      for (let xi = 0; xi < xs.length - 1; xi++) {
        const isRiverSpan = hasRiver && xi === 3; // span x=210 -> x=420
        // Only bridges at y=-210 and y=+210 cross the river
        if (isRiverSpan && y !== -210 && y !== 210) continue;
        const x0 = xs[xi];
        const x1 = xs[xi + 1];
        const midX = (x0 + x1) * 0.5;
        // Subtle historic curvature on non-bridge segments
        const bendY = isRiverSpan ? 0 : (xi % 2 === 0 ? 18 : -18);
        roads.push({
          id: `${prefix}_h_${rSeq++}`,
          roadClass: y === 0 || isRiverSpan ? 'primary' : 'secondary',
          widthMeters: y === 0 || isRiverSpan ? 11 : 8.8,
          speedKmh: isRiverSpan ? 42 : y === 0 ? 44 : 36,
          oneWay: 'both',
          busAccess: true,
          layer: 0,
          name: isRiverSpan ? `Karlův Most ${yi + 1}` : `Národní ${yi + 1}`,
          tramTrack: y === -210 || y === 0,
          points: [
            { x: x0, y },
            { x: x0 + (x1 - x0) * 0.33, y: y + bendY * 0.85 },
            { x: midX, y: y + bendY },
            { x: x0 + (x1 - x0) * 0.67, y: y + bendY * 0.85 },
            { x: x1, y },
          ],
        });
      }
    }

    for (let xi = 0; xi < xs.length; xi++) {
      const x = xs[xi];
      for (let yi = 0; yi < ys.length - 1; yi++) {
        const y0 = ys[yi];
        const y1 = ys[yi + 1];
        const bendX = xi === 3 || xi === 4 ? 0 : (yi % 2 === 0 ? 14 : -14);
        roads.push({
          id: `${prefix}_v_${rSeq++}`,
          roadClass: xi === 3 || xi === 4 ? 'primary' : 'secondary',
          widthMeters: xi === 3 || xi === 4 ? 11 : 8.5,
          speedKmh: xi === 3 || xi === 4 ? 44 : 36,
          oneWay: 'both',
          busAccess: true,
          layer: 0,
          name: `Nábřeží ${xi + 1}`,
          tramTrack: xi === 3,
          points: [
            { x, y: y0 },
            { x: x + bendX, y: (y0 + y1) * 0.5 },
            { x, y: y1 },
          ],
        });
      }
    }

    const { buildings, pois } = populateDenseUrbanBlocks(
      prefix,
      xs,
      ys,
      'Praha Venue',
      hasRiver ? (cx) => cx > 210 && cx < 420 : undefined
    );
    return {
      tileId: { z: 14, x: tx, y: city.centerTile.y },
      tileKey: `14/${tx}/${city.centerTile.y}`,
      originLat: city.originLat,
      originLon: city.originLon,
      boundsMeters: { minX: -520 + offsetX, maxX: 520 + offsetX, minY: -520, maxY: 520 },
      source: 'fallback',
      roads,
      buildings,
      landcover: [],
      pois,
      streetLabels: [],
      densityFactor: 1.45,
    };
  };

  return {
    city,
    tiles: [
      makeTile(0, city.centerTile.x, 'prg1', true),
      makeTile(840, city.centerTile.x + 1, 'prg2', false),
    ],
  };
}

/**
 * Amsterdam-like canal city with staggered canal bridges and alternating one-way embankments.
 */
export function makeAmsterdamCanalCityTiles(): { city: CityConfig; tiles: [NormalizedTileData, NormalizedTileData] } {
  const city: CityConfig = {
    id: 'amsterdam-test',
    name: 'Амстердам',
    district: 'Центрум',
    country: 'Нидерланды',
    originLat: 52.3676,
    originLon: 4.9041,
    centerTile: { z: 14, x: 8414, y: 5383 },
    seed: 3003,
  };

  const makeTile = (offsetX: number, tx: number, prefix: string): NormalizedTileData => {
    const xs = [-420, -210, 0, 210, 420].map((v) => v + offsetX);
    const ys = [-420, -210, 0, 210, 420];
    const roads: NormalizedTileData['roads'] = [];
    let rSeq = 1;

    for (let yi = 0; yi < ys.length; yi++) {
      const y = ys[yi];
      for (let xi = 0; xi < xs.length - 1; xi++) {
        // Canal barriers on xi=1 (x=-210..0) and xi=3 (x=210..420): staggered bridges only!
        if (xi === 1 && y === 0) continue; // canal 1 has bridges at y=-210, +210, ±420 (not y=0)
        if (xi === 3 && (y === -210 || y === 210)) continue; // canal 2 has bridges at y=0 and ±420
        const oneWay: 'both' | 'forward' | 'reverse' =
          y === -210 ? 'forward' : y === 210 ? 'reverse' : 'both';
        roads.push({
          id: `${prefix}_h_${rSeq++}`,
          roadClass: y === 0 ? 'primary' : 'secondary',
          widthMeters: y === 0 ? 10.5 : 8.5,
          speedKmh: y === 0 ? 44 : 38,
          oneWay,
          busAccess: true,
          layer: 0,
          name: `Herengracht ${yi + 1}`,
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
          id: `${prefix}_v_${rSeq++}`,
          roadClass: xi === 2 ? 'primary' : 'secondary',
          widthMeters: xi === 2 ? 10.5 : 8.5,
          speedKmh: xi === 2 ? 44 : 38,
          oneWay: 'both',
          busAccess: true,
          layer: 0,
          name: `Prinsengracht ${xi + 1}`,
          tramTrack: false,
          points: [
            { x, y: ys[yi] },
            { x, y: (ys[yi] + ys[yi + 1]) * 0.5 },
            { x, y: ys[yi + 1] },
          ],
        });
      }
    }

    const { buildings, pois } = populateDenseUrbanBlocks(prefix, xs, ys, 'Amsterdam Venue');
    return {
      tileId: { z: 14, x: tx, y: city.centerTile.y },
      tileKey: `14/${tx}/${city.centerTile.y}`,
      originLat: city.originLat,
      originLon: city.originLon,
      boundsMeters: { minX: -520 + offsetX, maxX: 520 + offsetX, minY: -520, maxY: 520 },
      source: 'fallback',
      roads,
      buildings,
      landcover: [],
      pois,
      streetLabels: [],
      densityFactor: 1.45,
    };
  };

  return {
    city,
    tiles: [
      makeTile(0, city.centerTile.x, 'ams1'),
      makeTile(840, city.centerTile.x + 1, 'ams2'),
    ],
  };
}

