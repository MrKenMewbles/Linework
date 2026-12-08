import { latLonToTile, type CityConfig } from '../core';

export interface CityPreset {
  id: string;
  name: string;
  district: string;
  country: string;
  difficulty: 'Базовый' | 'Средний' | 'Сложный';
  tagline: string;
  lat: number;
  lon: number;
  zoom: number;
  seed: number;
}

export const CITY_PRESETS: CityPreset[] = [
  {
    id: 'berlin-mitte',
    name: 'Берлин',
    district: 'Митте · Унтер-ден-Линден',
    country: 'Германия',
    difficulty: 'Базовый',
    tagline: 'Широкие проспекты, университетские кварталы с внутренними дворами и плотный центр.',
    lat: 52.5179,
    lon: 13.3936,
    zoom: 14,
    seed: 10142,
  },
  {
    id: 'prague-oldtown',
    name: 'Прага',
    district: 'Старе-Место · Влтава',
    country: 'Чехия',
    difficulty: 'Средний',
    tagline: 'Историческая сетка улиц, мосты через реку и контрастные зоны притяжения.',
    lat: 50.0875,
    lon: 14.4213,
    zoom: 14,
    seed: 20488,
  },
  {
    id: 'amsterdam-centrum',
    name: 'Амстердам',
    district: 'Сентрум · Каналы',
    country: 'Нидерланды',
    difficulty: 'Сложный',
    tagline: 'Кольцевые каналы, односторонние набережные и узкие перемычки.',
    lat: 52.3731,
    lon: 4.8926,
    zoom: 14,
    seed: 30911,
  },
  {
    id: 'spb-nevsky',
    name: 'Санкт-Петербург',
    district: 'Невский · Адмиралтейство',
    country: 'Россия',
    difficulty: 'Базовый',
    tagline: 'Прямые магистрали, каналы и крупные кварталы с высоким спросом.',
    lat: 59.9343,
    lon: 30.3351,
    zoom: 14,
    seed: 40771,
  },
  {
    id: 'tokyo-shibuya',
    name: 'Токио',
    district: 'Сибуя · Харадзюку',
    country: 'Япония',
    difficulty: 'Сложный',
    tagline: 'Сверхплотная застройка, многоуровневые развязки и пиковые потоки.',
    lat: 35.6595,
    lon: 139.7004,
    zoom: 14,
    seed: 51209,
  },
];

export function presetToCityConfig(preset: CityPreset): CityConfig {
  return {
    id: preset.id,
    name: preset.name,
    district: preset.district,
    country: preset.country,
    originLat: preset.lat,
    originLon: preset.lon,
    centerTile: latLonToTile(preset.lat, preset.lon, preset.zoom),
    seed: preset.seed,
  };
}

export interface CitySearchResult {
  name: string;
  displayName: string;
  lat: number;
  lon: number;
}

export async function searchWorldCities(query: string): Promise<CitySearchResult[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const res = await fetch(`/api/osm/search?q=${encodeURIComponent(q)}`);
  if (!res.ok) return [];
  const data = (await res.json()) as {
    results?: Array<{ name?: string; displayName?: string; lat: number; lon: number }>;
  };
  return (data.results ?? []).map((r) => ({
    name: r.name || q,
    displayName: r.displayName || r.name || q,
    lat: Number(r.lat),
    lon: Number(r.lon),
  }));
}
