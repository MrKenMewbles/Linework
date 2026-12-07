import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { WebSocketServer } from 'ws';
import { MultiplayerRoomManager } from './src/server/roomManager';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const CACHE_TTL_MS = 1000 * 60 * 60 * 6;
const MAX_CACHE_ENTRIES = 256;
const USER_AGENT = 'LineworkTransitWebGame/2.0 (OpenFreeMap MVT & OSM 3D Engine)';

function setBoundedCache<V>(
  cache: Map<string, V>,
  key: string,
  value: V,
  maxSize = MAX_CACHE_ENTRIES
): void {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= maxSize) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, value);
}

function validateBbox(
  south: number,
  west: number,
  north: number,
  east: number,
  maxLatSpan: number,
  maxLonSpan: number
): string | null {
  if (
    !Number.isFinite(south) ||
    !Number.isFinite(west) ||
    !Number.isFinite(north) ||
    !Number.isFinite(east) ||
    south < -90 ||
    north > 90 ||
    west < -180 ||
    east > 180 ||
    south >= north ||
    west >= east
  ) {
    return 'Invalid bounding box coordinates';
  }
  const latSpan = north - south;
  const lonSpan = east - west;
  if (latSpan <= 0 || lonSpan <= 0 || latSpan > maxLatSpan || lonSpan > maxLonSpan) {
    return 'Bounding box span out of bounds';
  }
  return null;
}

// In-memory binary cache for MVT vector tiles (6-hour TTL, max 256 tiles)
const tileCache = new Map<string, { timestamp: number; buf: Buffer }>();
let tileTemplateCache: { timestamp: number; template: string } | null = null;

// Secondary Overpass cache for fallback queries (bounded to MAX_CACHE_ENTRIES)
const osmCache = new Map<string, { timestamp: number; data: unknown }>();

const OVERPASS_ENDPOINTS = [
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

async function resolveOpenFreeMapTileTemplate(): Promise<string> {
  if (tileTemplateCache && Date.now() - tileTemplateCache.timestamp < CACHE_TTL_MS) {
    return tileTemplateCache.template;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch('https://tiles.openfreemap.org/planet', {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`OpenFreeMap TileJSON HTTP ${res.status}`);
    const json = (await res.json()) as { tiles?: string[] };
    const template = json.tiles?.[0];
    if (!template || !template.includes('{z}')) {
      throw new Error('OpenFreeMap TileJSON missing valid tiles template');
    }
    tileTemplateCache = { timestamp: Date.now(), template };
    return template;
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

async function fetchVectorTilePbf(z: number, x: number, y: number): Promise<Buffer> {
  const key = `${z}/${x}/${y}`;
  const cached = tileCache.get(key);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return cached.buf;
  }

  const template = await resolveOpenFreeMapTileTemplate();
  const url = template
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/x-protobuf,*/*' },
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (res.status === 204 || res.status === 404) {
      // Empty ocean/rural tile
      const empty = Buffer.alloc(0);
      setBoundedCache(tileCache, key, { timestamp: Date.now(), buf: empty });
      return empty;
    }
    if (!res.ok) {
      throw new Error(`Upstream tile HTTP ${res.status}`);
    }

    const arrBuf = await res.arrayBuffer();
    const buf = Buffer.from(arrBuf);
    setBoundedCache(tileCache, key, { timestamp: Date.now(), buf });
    return buf;
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

function buildOverpassQuery(south: number, west: number, north: number, east: number): string {
  const bbox = `${south},${west},${north},${east}`;
  return `
[out:json][timeout:18];
(
  way["highway"~"^(trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|residential|unclassified|living_street|pedestrian)$"](${bbox});
  way["building"](${bbox});
  relation["building"](${bbox});
  way["natural"="water"](${bbox});
  way["waterway"="riverbank"](${bbox});
  way["leisure"="park"](${bbox});
  relation["leisure"="park"](${bbox});
  node["public_transport"~"^(station|stop_position)$"](${bbox});
  node["amenity"~"^(hospital|university|school|theatre|cinema)$"](${bbox});
);
out body;
>;
out skel qt;
`.trim();
}

interface OsmPayload {
  elements?: unknown[];
}

async function fetchFromOverpass(
  south: number,
  west: number,
  north: number,
  east: number
): Promise<OsmPayload> {
  const query = buildOverpassQuery(south, west, north, east);
  let lastError: Error | null = null;

  for (const endpoint of OVERPASS_ENDPOINTS) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (!response.ok) {
        lastError = new Error(`Overpass ${endpoint} HTTP ${response.status}`);
        continue;
      }
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('json')) {
        lastError = new Error(`Overpass ${endpoint} non-JSON`);
        continue;
      }
      const json = (await response.json()) as OsmPayload;
      if (json && Array.isArray(json.elements) && json.elements.length > 20) {
        return json;
      }
    } catch (err) {
      clearTimeout(timeoutId);
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw lastError ?? new Error('All Overpass endpoints failed');
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  const server = http.createServer(app);

  const roomManager = new MultiplayerRoomManager({
    loadTilePbf: fetchVectorTilePbf,
  });

  app.use(express.json({ limit: '128kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      mode: IS_PROD ? 'production' : 'development',
      activeRooms: roomManager.getPublicRooms().length,
    });
  });

  app.get('/api/rooms', (_req, res) => {
    res.json({ rooms: roomManager.getPublicRooms() });
  });

  // Primary high-speed OpenFreeMap Vector Tile (MVT) proxy with 6-hour caching
  app.get('/api/tiles/:z/:x/:y.pbf', async (req, res) => {
    const z = Number(req.params.z);
    const x = Number(req.params.x);
    const y = Number(req.params.y);

    if (
      !Number.isInteger(z) ||
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      z < 12 ||
      z > 15 ||
      x < 0 ||
      y < 0 ||
      x >= 1 << z ||
      y >= 1 << z
    ) {
      res.status(400).json({ error: 'Invalid tile coordinates (allowed z = 12..15)' });
      return;
    }

    try {
      const buf = await fetchVectorTilePbf(z, x, y);
      res.setHeader('Content-Type', 'application/x-protobuf');
      res.setHeader('Cache-Control', 'public, max-age=21600');
      res.send(buf);
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Tile fetch failed';
      res.status(502).json({ error: 'Vector tile provider unavailable', detail });
    }
  });

  // Secondary Overpass OSM JSON proxy (fallback when MVT is unreachable)
  app.get('/api/osm/city', async (req, res) => {
    const south = Number(req.query.south);
    const west = Number(req.query.west);
    const north = Number(req.query.north);
    const east = Number(req.query.east);

    const bboxError = validateBbox(south, west, north, east, 0.05, 0.08);
    if (bboxError) {
      res.status(400).json({ error: bboxError });
      return;
    }

    const cacheKey = `${south.toFixed(4)}_${west.toFixed(4)}_${north.toFixed(4)}_${east.toFixed(4)}`;
    const cached = osmCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
      res.json({ source: 'cache', payload: cached.data });
      return;
    }

    try {
      const data = await fetchFromOverpass(south, west, north, east);
      setBoundedCache(osmCache, cacheKey, { timestamp: Date.now(), data });
      res.json({ source: 'overpass', payload: data });
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Unknown OSM error';
      res.status(502).json({ error: 'OpenStreetMap Overpass unavailable', detail });
    }
  });

  // Rich OSM POI enrichment proxy: returns real named supermarkets (Billa, Lidl, Albert...),
  // shops, universities, schools, hospitals, pharmacies, cafes, and transit hubs with 6h caching.
  app.get('/api/osm/pois', async (req, res) => {
    const south = Number(req.query.south);
    const west = Number(req.query.west);
    const north = Number(req.query.north);
    const east = Number(req.query.east);

    const bboxError = validateBbox(south, west, north, east, 0.04, 0.06);
    if (bboxError) {
      res.status(400).json({ error: bboxError });
      return;
    }

    const cacheKey = `pois_v2_${south.toFixed(4)}_${west.toFixed(4)}_${north.toFixed(4)}_${east.toFixed(4)}`;
    const cached = osmCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
      res.setHeader('Cache-Control', 'public, max-age=21600');
      res.json({ source: 'cache', pois: cached.data });
      return;
    }

    const bbox = `${south},${west},${north},${east}`;
    const query = `
[out:json][timeout:10];
(
  nwr["shop"]["name"](${bbox});
  nwr["amenity"~"^(university|college|school|kindergarten|hospital|clinic|pharmacy|library|theatre|cinema|marketplace|cafe|restaurant|fast_food|pub|bar|bank|post_office|townhall|community_centre|arts_centre)$"]["name"](${bbox});
  nwr["building"~"^(university|college|school|hospital|commercial|retail|office)$"]["name"](${bbox});
  nwr["office"]["name"](${bbox});
  nwr["railway"~"^(station|halt)$"]["name"](${bbox});
  nwr["public_transport"="station"]["name"](${bbox});
  nwr["tourism"~"^(museum|hotel|attraction|gallery)$"]["name"](${bbox});
);
out center 650;
`.trim();

    const nonLatinCyrillicRe =
      /[\u3040-\u30FF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\u0600-\u06FF\u0E00-\u0E7F\u0900-\u097F\uF900-\uFAFF]/;

    const pickOsmPoiName = (tags: Record<string, string>): string => {
      const local = (tags.name || '').trim();
      const latinCandidates = [
        tags['name:en'],
        tags['name:latin'],
        tags['name:ja-Latn'],
        tags['name:ja_rm'],
        tags['int_name'],
        tags['brand:en'],
        tags['name:ru'],
      ];
      if (!local || nonLatinCyrillicRe.test(local)) {
        for (const c of latinCandidates) {
          const t = (c || '').trim();
          if (t && !nonLatinCyrillicRe.test(t)) return t;
        }
      }
      return local || (tags['name:en'] || '').trim();
    };

    for (const endpoint of OVERPASS_ENDPOINTS) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7500);
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            'User-Agent': USER_AGENT,
            Accept: 'application/json',
          },
          body: `data=${encodeURIComponent(query)}`,
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!response.ok) continue;
        const ct = response.headers.get('content-type') || '';
        if (!ct.includes('json')) continue;
        const json = (await response.json()) as {
          elements?: Array<{
            id: number;
            lat?: number;
            lon?: number;
            center?: { lat: number; lon: number };
            tags?: Record<string, string>;
          }>;
        };
        const elements = Array.isArray(json.elements) ? json.elements : [];
        const pois = elements
          .map((el) => {
            const lat = el.lat ?? el.center?.lat;
            const lon = el.lon ?? el.center?.lon;
            const tags = el.tags ?? {};
            const name = pickOsmPoiName(tags);
            if (lat === undefined || lon === undefined || !name) return null;
            return {
              id: `osm_${el.id}`,
              name,
              lat,
              lon,
              shop: tags.shop || '',
              amenity: tags.amenity || '',
              office: tags.office || '',
              building: tags.building || '',
              railway: tags.railway || tags.public_transport || '',
              tourism: tags.tourism || '',
            };
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x));

        if (pois.length > 0) {
          setBoundedCache(osmCache, cacheKey, { timestamp: Date.now(), data: pois });
          res.setHeader('Cache-Control', 'public, max-age=21600');
        }
        res.json({ source: 'overpass', pois });
        return;
      } catch {
        clearTimeout(timer);
      }
    }

    // Graceful empty fallback if Overpass mirrors are busy
    res.json({ source: 'empty', pois: [] });
  });

  // Nominatim global city geocoding proxy
  app.get('/api/osm/search', async (req, res) => {
    const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (rawQuery.length < 2 || rawQuery.length > 80) {
      res.status(400).json({ error: 'Search query must be 2–80 characters' });
      return;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&featuretype=city&q=${encodeURIComponent(rawQuery)}`;
      const response = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          'Accept-Language': 'ru,en',
        },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!response.ok) {
        res.status(502).json({ error: `Nominatim returned ${response.status}` });
        return;
      }

      const items = (await response.json()) as Array<{
        display_name: string;
        lat: string;
        lon: string;
        name?: string;
      }>;

      const results = items.map((item) => {
        const lat = Number(item.lat);
        const lon = Number(item.lon);
        return {
          name: item.name || item.display_name.split(',')[0],
          displayName: item.display_name,
          lat,
          lon,
          center: { lat, lon },
        };
      });

      res.json({ results });
    } catch (err) {
      clearTimeout(timeoutId);
      const detail = err instanceof Error ? err.message : 'Nominatim request failed';
      res.status(502).json({ error: 'Geocoding unavailable', detail });
    }
  });

  // Server-authoritative WebSocket multiplayer room server on /ws (same HTTP port for Railway/Render/Cloud Run)
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 64 * 1024,
  });
  wss.on('connection', (ws) => {
    roomManager.attachSocket(ws);
  });

  if (IS_PROD) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[Linework] MVT & Transit Server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[Linework] Failed to start server:', err);
  process.exit(1);
});
