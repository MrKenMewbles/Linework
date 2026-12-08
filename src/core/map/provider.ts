import type {
  BuildingFootprint,
  BuildingKind,
  LandcoverPolygon,
  NormalizedTileData,
  PoiKind,
  PoiPoint,
  RawRoadSegment,
  RoadClass,
  StreetLabelAnchor,
  TileId,
} from '../types/map';
import { mulberry32 } from '../sim/prng';
import { parseMvtTile, pickLocalizedName } from './mvtParser';
import {
  hashString32,
  latLonToLocalMeters,
  makeTileKey,
  tileToGeoBounds,
  tileToLocalBounds,
} from './projection';

export interface MapTileProvider {
  loadTile(tileId: TileId, originLat: number, originLon: number): Promise<NormalizedTileData>;
}

const FALLBACK_AVENUES = [
  'Центральный проспект',
  'Северный бульвар',
  'Университетская ул.',
  'Парковая набережная',
  'Вокзальная магистраль',
  'Торговый проезд',
  'Театральная ул.',
  'Западный проспект',
];

/**
 * Deterministic fallback tile generator aligned strictly to the tile's local-meter bounds.
 * Used only if both OpenFreeMap MVT and Overpass proxies are unreachable.
 */
export function generateFallbackTile(
  tileId: TileId,
  originLat: number,
  originLon: number
): NormalizedTileData {
  const key = makeTileKey(tileId);
  const bounds = tileToLocalBounds(tileId, originLat, originLon);
  const rng = mulberry32(hashString32(key));

  const w = bounds.maxX - bounds.minX;
  const h = bounds.maxY - bounds.minY;
  const cols = 6;
  const rows = 6;
  const stepX = w / cols;
  const stepY = h / rows;

  const roads: RawRoadSegment[] = [];
  const buildings: BuildingFootprint[] = [];
  const landcover: LandcoverPolygon[] = [];
  const pois: PoiPoint[] = [];
  const streetLabels: StreetLabelAnchor[] = [];

  let rIdx = 0;
  for (let r = 0; r <= rows; r++) {
    const y = bounds.minY + r * stepY;
    const isMain = r === 2 || r === 4;
    const cls: RoadClass = isMain ? 'primary' : r % 2 === 0 ? 'secondary' : 'tertiary';
    const name = FALLBACK_AVENUES[r % FALLBACK_AVENUES.length];
    roads.push({
      id: `${key}_fb_h_${rIdx++}`,
      name,
      roadClass: cls,
      widthMeters: isMain ? 8.8 : 6.4,
      speedKmh: isMain ? 50 : 38,
      oneWay: 'both',
      busAccess: true,
      layer: 0,
      points: [
        { x: bounds.minX, y },
        { x: bounds.minX + w * 0.5, y },
        { x: bounds.maxX, y },
      ],
    });
    if (r > 0 && r < rows) {
      streetLabels.push({ name, roadClass: cls, x: bounds.minX + w * 0.5, y });
    }
  }

  for (let c = 0; c <= cols; c++) {
    const x = bounds.minX + c * stepX;
    const isMain = c === 2 || c === 4;
    const cls: RoadClass = isMain ? 'primary' : c % 2 === 0 ? 'secondary' : 'tertiary';
    const name = FALLBACK_AVENUES[(c + 3) % FALLBACK_AVENUES.length];
    roads.push({
      id: `${key}_fb_v_${rIdx++}`,
      name,
      roadClass: cls,
      widthMeters: isMain ? 8.8 : 6.4,
      speedKmh: isMain ? 50 : 38,
      oneWay: 'both',
      busAccess: true,
      layer: 0,
      points: [
        { x, y: bounds.minY },
        { x, y: bounds.minY + h * 0.5 },
        { x, y: bounds.maxY },
      ],
    });
  }

  let bIdx = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const bx0 = bounds.minX + c * stepX + 12;
      const bx1 = bounds.minX + (c + 1) * stepX - 12;
      const by0 = bounds.minY + r * stepY + 12;
      const by1 = bounds.minY + (r + 1) * stepY - 12;

      if (r === 1 && c === 1) {
        landcover.push({
          id: `${key}_fb_park`,
          kind: 'park',
          points: [
            { x: bx0, y: by0 },
            { x: bx1, y: by0 },
            { x: bx1, y: by1 },
            { x: bx0, y: by1 },
          ],
        });
        pois.push({
          id: `${key}_fb_poi_park`,
          name: 'Городской парк',
          kind: 'park',
          x: (bx0 + bx1) * 0.5,
          y: (by0 + by1) * 0.5,
          weight: 2.0,
        });
        continue;
      }

      const kinds: BuildingKind[] = ['commercial', 'residential', 'civic', 'generic'];
      const kind = kinds[(r + c) % kinds.length];
      buildings.push({
        id: `${key}_fb_b_${bIdx++}`,
        points: [
          { x: bx0, y: by0 },
          { x: bx1, y: by0 },
          { x: bx1, y: by1 },
          { x: bx0, y: by1 },
        ],
        heightMeters: 10 + rng() * 20,
        kind,
      });
    }
  }

  pois.push({
    id: `${key}_fb_station`,
    name: 'Центральная станция',
    kind: 'station',
    x: bounds.minX + w * 0.5,
    y: bounds.minY + h * 0.5,
    weight: 3.0,
  });

  return {
    tileId,
    tileKey: key,
    originLat,
    originLon,
    boundsMeters: bounds,
    source: 'fallback',
    roads,
    buildings,
    landcover,
    pois,
    streetLabels,
    densityFactor: 1.0,
  };
}

interface RawOverpassPoi {
  id: string;
  name: string;
  lat: number;
  lon: number;
  shop?: string;
  amenity?: string;
  office?: string;
  building?: string;
  railway?: string;
  tourism?: string;
}

function classifyOverpassPoi(raw: RawOverpassPoi): { kind: PoiKind; weight: number } {
  const shop = (raw.shop || '').toLowerCase();
  const amenity = (raw.amenity || '').toLowerCase();
  const office = (raw.office || '').toLowerCase();
  const building = (raw.building || '').toLowerCase();
  const railway = (raw.railway || '').toLowerCase();
  const tourism = (raw.tourism || '').toLowerCase();

  if (railway) {
    return { kind: 'station', weight: railway.includes('tram') ? 2.4 : 3.5 };
  }
  if (
    amenity === 'university' ||
    amenity === 'college' ||
    building === 'university' ||
    building === 'college'
  ) {
    return { kind: 'school', weight: 3.2 };
  }
  if (
    amenity === 'school' ||
    amenity === 'kindergarten' ||
    amenity === 'library' ||
    building === 'school'
  ) {
    return { kind: 'school', weight: 2.1 };
  }
  if (amenity === 'hospital' || amenity === 'clinic' || building === 'hospital') {
    return { kind: 'hospital', weight: 2.8 };
  }
  if (amenity === 'pharmacy') {
    return { kind: 'hospital', weight: 1.45 };
  }
  if (shop === 'supermarket' || shop === 'mall' || shop === 'department_store') {
    return { kind: 'shop', weight: shop === 'mall' ? 3.2 : 2.65 };
  }
  if (shop || building === 'retail') {
    return { kind: 'shop', weight: 1.55 };
  }
  if (amenity === 'marketplace') {
    return { kind: 'shop', weight: 2.3 };
  }
  if (
    amenity === 'theatre' ||
    amenity === 'cinema' ||
    amenity === 'arts_centre' ||
    tourism === 'museum' ||
    tourism === 'gallery'
  ) {
    return { kind: 'culture', weight: 2.35 };
  }
  if (tourism === 'hotel') {
    return { kind: 'hotel', weight: 1.9 };
  }
  if (
    amenity === 'cafe' ||
    amenity === 'restaurant' ||
    amenity === 'fast_food' ||
    amenity === 'pub' ||
    amenity === 'bar'
  ) {
    return { kind: 'food', weight: 1.45 };
  }
  if (
    office ||
    amenity === 'bank' ||
    amenity === 'post_office' ||
    amenity === 'townhall' ||
    building === 'office' ||
    building === 'commercial'
  ) {
    return { kind: 'office', weight: building === 'office' ? 2.0 : 1.55 };
  }
  return { kind: 'culture', weight: 1.6 };
}

/**
 * Primary browser/server tile provider backed by OpenFreeMap MVT proxy (`/api/tiles/:z/:x/:y.pbf`)
 * enriched in parallel with real named OSM POIs (`/api/osm/pois`: supermarkets like Billa/Lidl/Albert,
 * universities, local shops, cafes, hospitals) with fast timeout fallback so loading never blocks.
 */
export class HttpMvtTileProvider implements MapTileProvider {
  private cache = new Map<string, NormalizedTileData>();
  private baseUrl: string;

  constructor(baseUrl = '') {
    this.baseUrl = baseUrl;
  }

  private async fetchOsmPoisForTile(
    tileId: TileId,
    originLat: number,
    originLon: number
  ): Promise<PoiPoint[]> {
    const geo = tileToGeoBounds(tileId);
    const url = `${this.baseUrl}/api/osm/pois?south=${geo.south.toFixed(5)}&west=${geo.west.toFixed(5)}&north=${geo.north.toFixed(5)}&east=${geo.east.toFixed(5)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    try {
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return [];
      const json = (await res.json()) as { pois?: RawOverpassPoi[] };
      if (!Array.isArray(json.pois)) return [];
      const out: PoiPoint[] = [];
      for (const raw of json.pois) {
        const pt = latLonToLocalMeters(raw.lat, raw.lon, originLat, originLon);
        const { kind, weight } = classifyOverpassPoi(raw);
        const localized = pickLocalizedName({ name: raw.name }) || raw.name;
        out.push({
          id: raw.id,
          name: localized,
          kind,
          x: pt.x,
          y: pt.y,
          weight,
        });
      }
      return out;
    } catch {
      clearTimeout(timer);
      return [];
    }
  }

  async loadTile(
    tileId: TileId,
    originLat: number,
    originLon: number
  ): Promise<NormalizedTileData> {
    const cacheKey = `${makeTileKey(tileId)}@${originLat.toFixed(4)},${originLon.toFixed(4)}`;
    const hit = this.cache.get(cacheKey);
    if (hit) return hit;

    try {
      const url = `${this.baseUrl}/api/tiles/${tileId.z}/${tileId.x}/${tileId.y}.pbf`;
      const [mvtRes, extraPois] = await Promise.all([
        fetch(url),
        this.fetchOsmPoisForTile(tileId, originLat, originLon),
      ]);
      if (!mvtRes.ok) {
        throw new Error(`MVT proxy returned HTTP ${mvtRes.status}`);
      }
      const buf = new Uint8Array(await mvtRes.arrayBuffer());
      const parsed = parseMvtTile(buf, tileId, originLat, originLon);
      if (parsed.roads.length === 0 && parsed.buildings.length === 0) {
        throw new Error('Empty vector tile returned');
      }

      // Merge real named OSM POIs (Billa, Lidl, Albert, Charles University, local shops & cafes)
      if (extraPois.length > 0) {
        const merged = [...parsed.pois];
        for (const p of extraPois) {
          const dup = merged.some(
            (existing) =>
              existing.kind === p.kind &&
              Math.hypot(existing.x - p.x, existing.y - p.y) < 12 &&
              existing.name?.toLowerCase() === p.name?.toLowerCase()
          );
          if (!dup) merged.push(p);
        }
        parsed.pois = merged;
      }

      this.cache.set(cacheKey, parsed);
      return parsed;
    } catch {
      return generateFallbackTile(tileId, originLat, originLon);
    }
  }
}
