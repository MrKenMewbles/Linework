import type { GeoBounds, GeoPoint, LocalBounds, TileId, TileKey, Vec2 } from '../types/map';

const EARTH_RADIUS_M = 6378137;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/**
 * Projects WGS84 (lat, lon) into local city meters around (originLat, originLon).
 * Local +X = East, Local +Y = South (maps directly to Three.js +Z).
 */
export function latLonToLocalMeters(
  lat: number,
  lon: number,
  originLat: number,
  originLon: number
): Vec2 {
  const cosLat0 = Math.cos(originLat * DEG2RAD);
  return {
    x: (lon - originLon) * DEG2RAD * EARTH_RADIUS_M * cosLat0,
    y: -(lat - originLat) * DEG2RAD * EARTH_RADIUS_M,
  };
}

export function localMetersToLatLon(
  x: number,
  y: number,
  originLat: number,
  originLon: number
): GeoPoint {
  const cosLat0 = Math.cos(originLat * DEG2RAD);
  return {
    lat: originLat - (y / EARTH_RADIUS_M) * RAD2DEG,
    lon: originLon + (x / (EARTH_RADIUS_M * Math.max(0.05, cosLat0))) * RAD2DEG,
  };
}

export function makeTileKey(id: TileId): TileKey {
  return `${id.z}/${id.x}/${id.y}`;
}

export function parseTileKey(key: TileKey): TileId {
  const [z, x, y] = key.split('/').map(Number);
  return { z, x, y };
}

/**
 * Web Mercator slippy-map tile coordinates for (lat, lon) at zoom `z`.
 */
export function latLonToTile(lat: number, lon: number, z: number): TileId {
  const n = Math.pow(2, z);
  const latRad = lat * DEG2RAD;
  const x = Math.floor(((lon + 180) / 360) * n);
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return { z, x, y };
}

export function tileToGeoBounds(id: TileId): GeoBounds {
  const n = Math.pow(2, id.z);
  const west = (id.x / n) * 360 - 180;
  const east = ((id.x + 1) / n) * 360 - 180;
  const northRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * id.y) / n)));
  const southRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * (id.y + 1)) / n)));
  return {
    south: southRad * RAD2DEG,
    west,
    north: northRad * RAD2DEG,
    east,
  };
}

export function tileToLocalBounds(
  id: TileId,
  originLat: number,
  originLon: number
): LocalBounds {
  const geo = tileToGeoBounds(id);
  const nw = latLonToLocalMeters(geo.north, geo.west, originLat, originLon);
  const se = latLonToLocalMeters(geo.south, geo.east, originLat, originLon);
  return {
    minX: Math.min(nw.x, se.x),
    maxX: Math.max(nw.x, se.x),
    minY: Math.min(nw.y, se.y),
    maxY: Math.max(nw.y, se.y),
  };
}

/**
 * Converts MVT integer tile pixel coordinates (0..extent) into local city meters.
 */
export function tilePixelToLocalMeters(
  px: number,
  py: number,
  extent: number,
  tileId: TileId,
  originLat: number,
  originLon: number
): Vec2 {
  const n = Math.pow(2, tileId.z);
  const fx = tileId.x + px / extent;
  const fy = tileId.y + py / extent;
  const lon = (fx / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * fy) / n)));
  const lat = latRad * RAD2DEG;
  return latLonToLocalMeters(lat, lon, originLat, originLon);
}

export function dist2D(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function hashString32(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
