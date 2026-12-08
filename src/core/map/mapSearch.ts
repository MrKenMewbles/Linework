import type { PoiKind, RoadClass } from '../types/map';
import type { WorldState } from '../state';

export type MapSearchResultKind = 'street' | 'poi' | 'stop';

export interface MapSearchResult {
  id: string;
  kind: MapSearchResultKind;
  name: string;
  subtitle: string;
  x: number;
  y: number;
  stopId?: string;
  poiKind?: PoiKind;
  roadClass?: RoadClass;
}

const POI_KIND_LABELS: Record<PoiKind, string> = {
  station: 'Станция / вокзал',
  shop: 'Магазин / ТЦ',
  food: 'Кафе / ресторан',
  school: 'Учебное заведение',
  hospital: 'Медицина',
  office: 'Офис / бизнес-центр',
  culture: 'Культура / музей',
  hotel: 'Отель',
  park: 'Парк / сквер',
  generic: 'Объект',
};

const ROAD_CLASS_LABELS: Record<RoadClass, string> = {
  motorway: 'Магистраль',
  primary: 'Проспект / главная',
  secondary: 'Городская улица',
  tertiary: 'Районная улица',
  minor: 'Улица',
  service: 'Проезд',
  pedestrian: 'Пешеходная улица',
  tram: 'Трамвайная линия',
};

const ROAD_CLASS_RANK: Record<RoadClass, number> = {
  motorway: 7,
  primary: 6,
  secondary: 5,
  tertiary: 4,
  minor: 3,
  tram: 2,
  service: 1,
  pedestrian: 0,
};

function normalizeQueryText(input: string): string {
  return input
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreNameMatch(name: string, queryNorm: string, queryTokens: string[]): number {
  const norm = normalizeQueryText(name);
  if (!norm) return -1;

  if (norm === queryNorm) return 1000;
  if (norm.startsWith(queryNorm)) return 820 - Math.min(120, norm.length);

  // Word-boundary prefix match (e.g., searching "арбат" matches "улица Арбат" or "Новый Арбат")
  const words = norm.split(/[\s\-.,/«»"()]+/).filter(Boolean);
  if (words.some((w) => w.startsWith(queryNorm))) {
    return 680 - Math.min(120, norm.length);
  }

  if (norm.includes(queryNorm)) {
    return 520 - Math.min(120, norm.length);
  }

  // Multi-token AND match (every query word appears somewhere in the name)
  if (queryTokens.length > 1 && queryTokens.every((tok) => norm.includes(tok))) {
    const prefixHits = queryTokens.filter((tok) => words.some((w) => w.startsWith(tok))).length;
    return 400 + prefixHits * 45 - Math.min(100, norm.length);
  }

  return -1;
}

/**
 * Pure, deterministic Google Maps-style search across all unlocked tiles in WorldState:
 * searches player/competitor stops, named OSM POIs, and deduplicated named streets.
 */
export function searchMapWorld(
  state: WorldState,
  rawQuery: string,
  limit = 10
): MapSearchResult[] {
  const queryNorm = normalizeQueryText(rawQuery);
  if (queryNorm.length < 1) return [];
  const queryTokens = queryNorm.split(' ').filter(Boolean);

  const scored: Array<{ score: number; result: MapSearchResult }> = [];

  // 1. Transit stops (player + competitor stops)
  const linesByStop = new Map<string, string[]>();
  for (const line of Object.values(state.lines)) {
    for (const sid of line.stopIds) {
      let arr = linesByStop.get(sid);
      if (!arr) {
        arr = [];
        linesByStop.set(sid, arr);
      }
      if (!arr.includes(line.code)) arr.push(line.code);
    }
  }

  for (const stop of Object.values(state.stops)) {
    const baseScore = scoreNameMatch(stop.name, queryNorm, queryTokens);
    if (baseScore < 0) continue;
    const codes = linesByStop.get(stop.id);
    const kindLabel = stop.stopKind === 'tram' ? 'Трамвайная станция' : 'Остановка';
    const subtitle = codes && codes.length > 0 ? `${kindLabel} · ${codes.join(', ')}` : kindLabel;
    scored.push({
      score: baseScore + 45,
      result: {
        id: `stop:${stop.id}`,
        kind: 'stop',
        name: stop.name,
        subtitle,
        x: stop.x,
        y: stop.y,
        stopId: stop.id,
      },
    });
  }

  // 2. Named OSM POIs (deduplicated by lowercase name + proximity)
  const seenPois = new Map<string, Array<{ x: number; y: number }>>();
  for (const tile of Object.values(state.tiles)) {
    for (const poi of tile.pois) {
      if (!poi.name || poi.name.trim().length < 2) continue;
      const cleanName = poi.name.trim();
      const baseScore = scoreNameMatch(cleanName, queryNorm, queryTokens);
      if (baseScore < 0) continue;

      const key = `${normalizeQueryText(cleanName)}:${poi.kind}`;
      const existing = seenPois.get(key);
      if (existing && existing.some((p) => Math.hypot(p.x - poi.x, p.y - poi.y) < 120)) {
        continue;
      }
      if (existing) existing.push({ x: poi.x, y: poi.y });
      else seenPois.set(key, [{ x: poi.x, y: poi.y }]);

      const weightBoost = Math.min(35, Math.round(poi.weight * 8));
      scored.push({
        score: baseScore + 20 + weightBoost,
        result: {
          id: `poi:${poi.id}`,
          kind: 'poi',
          name: cleanName,
          subtitle: POI_KIND_LABELS[poi.kind] ?? 'Объект',
          x: poi.x,
          y: poi.y,
          poiKind: poi.kind,
        },
      });
    }
  }

  // 3. Deduplicated named streets across all unlocked tiles (roads + streetLabels)
  const streetAgg = new Map<
    string,
    {
      name: string;
      roadClass: RoadClass;
      sumX: number;
      sumY: number;
      count: number;
    }
  >();

  const addStreetSample = (name: string, roadClass: RoadClass, x: number, y: number) => {
    const clean = name.trim();
    if (clean.length < 2) return;
    const key = normalizeQueryText(clean);
    const prev = streetAgg.get(key);
    if (!prev) {
      streetAgg.set(key, { name: clean, roadClass, sumX: x, sumY: y, count: 1 });
    } else {
      prev.sumX += x;
      prev.sumY += y;
      prev.count += 1;
      if (ROAD_CLASS_RANK[roadClass] > ROAD_CLASS_RANK[prev.roadClass]) {
        prev.roadClass = roadClass;
      }
    }
  };

  for (const tile of Object.values(state.tiles)) {
    for (const lbl of tile.streetLabels) {
      addStreetSample(lbl.name, lbl.roadClass, lbl.x, lbl.y);
    }
    for (const road of tile.roads) {
      if (!road.name || road.points.length === 0) continue;
      const mid = road.points[Math.floor(road.points.length / 2)];
      addStreetSample(road.name, road.roadClass, mid.x, mid.y);
    }
  }

  for (const [key, st] of streetAgg.entries()) {
    const baseScore = scoreNameMatch(st.name, queryNorm, queryTokens);
    if (baseScore < 0) continue;
    const classBoost = ROAD_CLASS_RANK[st.roadClass] * 5;
    scored.push({
      score: baseScore + classBoost,
      result: {
        id: `street:${key}`,
        kind: 'street',
        name: st.name,
        subtitle: ROAD_CLASS_LABELS[st.roadClass] ?? 'Улица',
        x: st.sumX / st.count,
        y: st.sumY / st.count,
        roadClass: st.roadClass,
      },
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.result.name.localeCompare(b.result.name, 'ru');
  });

  return scored.slice(0, Math.max(1, limit)).map((s) => s.result);
}
