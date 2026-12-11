import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import type {
  BuildingFootprint,
  BuildingKind,
  FootpathSegment,
  LandcoverKind,
  LandcoverPolygon,
  NormalizedTileData,
  OneWayRule,
  PlaceLabelAnchor,
  PoiKind,
  PoiPoint,
  RailwaySegment,
  RawRoadSegment,
  RoadClass,
  StreetLabelAnchor,
  TileId,
  Vec2,
  WaterwaySegment,
} from '../types/map';
import {
  hashString32,
  makeTileKey,
  tilePixelToLocalMeters,
  tileToLocalBounds,
} from './projection';

const NON_LATIN_CYRILLIC_RE =
  /[\u3040-\u30FF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\u0600-\u06FF\u0E00-\u0E7F\u0900-\u097F\uF900-\uFAFF]/;

const JP_COMMON_BRANDS: Array<[string, string]> = [
  ['セブン-イレブン', '7-Eleven'],
  ['セブンイレブン', '7-Eleven'],
  ['ファミリーマート', 'FamilyMart'],
  ['ローソン', 'Lawson'],
  ['ミニストップ', 'Ministop'],
  ['スターバックス', 'Starbucks'],
  ['マクドナルド', "McDonald's"],
  ['ドトールコーヒー', 'Doutor Coffee'],
  ['ドトール', 'Doutor'],
  ['タリーズコーヒー', "Tully's Coffee"],
  ['タリーズ', "Tully's"],
  ['サンマルクカフェ', 'Saint Marc Cafe'],
  ['ベローチェ', 'Caffe Veloce'],
  ['マツモトキヨシ', 'Matsumoto Kiyoshi'],
  ['ドン・キホーテ', 'Don Quijote'],
  ['ユニクロ', 'UNIQLO'],
  ['無印良品', 'MUJI'],
  ['サイゼリヤ', 'Saizeriya'],
  ['吉野家', 'Yoshinoya'],
  ['松屋', 'Matsuya'],
  ['すき家', 'Sukiya'],
  ['モスバーガー', 'MOS Burger'],
  ['ケンタッキー', 'KFC'],
  ['ミスタードーナツ', 'Mister Donut'],
  ['ココイチ', 'CoCo Ichibanya'],
  ['ガスト', 'Gusto'],
  ['バーミヤン', 'Bamiyan'],
  ['ビッグエコー', 'Big Echo'],
  ['イオン', 'AEON'],
  ['まいばすけっと', 'My Basket'],
  ['マルエツ', 'Maruetsu'],
  ['成城石井', 'Seijo Ishii'],
  ['東急ストア', 'Tokyu Store'],
  ['サミット', 'Summit'],
  ['ライフ', 'Life'],
  ['ビックカメラ', 'Bic Camera'],
  ['ヨドバシカメラ', 'Yodobashi Camera'],
  ['ヤマダ電機', 'Yamada Denki'],
];

const JP_COMMON_SUFFIXES: Array<[string, string]> = [
  ['小学校', ' Elementary School'],
  ['中学校', ' Junior High'],
  ['高等学校', ' High School'],
  ['高校', ' High School'],
  ['大学', ' University'],
  ['保育園', ' Nursery'],
  ['幼稚園', ' Kindergarten'],
  ['図書館', ' Library'],
  ['美術館', ' Art Museum'],
  ['博物館', ' Museum'],
  ['総合病院', ' General Hospital'],
  ['病院', ' Hospital'],
  ['医院', ' Clinic'],
  ['診療所', ' Clinic'],
  ['歯科', ' Dental'],
  ['薬局', ' Pharmacy'],
  ['郵便局', ' Post Office'],
  ['銀行', ' Bank'],
  ['公園', ' Park'],
  ['神社', ' Shrine'],
  ['寺院', ' Temple'],
  ['駅', ' Station'],
  ['通り', ' St'],
  ['大通り', ' Ave'],
  ['商店街', ' Shopping St'],
  ['支店', ' Branch'],
  ['本店', ' Main Store'],
  ['駅前店', ' Station Store'],
  ['店', ''],
];

const KANA_DIGRAPHS: Record<string, string> = {
  きゃ: 'kya', きゅ: 'kyu', きょ: 'kyo',
  しゃ: 'sha', しゅ: 'shu', しょ: 'sho',
  ちゃ: 'cha', ちゅ: 'chu', ちょ: 'cho',
  にゃ: 'nya', にゅ: 'nyu', にょ: 'nyo',
  ひゃ: 'hya', ひゅ: 'hyu', ひょ: 'hyo',
  みゃ: 'mya', みゅ: 'myu', みょ: 'myo',
  りゃ: 'rya', りゅ: 'ryu', りょ: 'ryo',
  ぎゃ: 'gya', ぎゅ: 'gyu', ぎょ: 'gyo',
  じゃ: 'ja', じゅ: 'ju', じょ: 'jo',
  びゃ: 'bya', びゅ: 'byu', びょ: 'byo',
  ぴゃ: 'pya', ぴゅ: 'pyu', ぴょ: 'pyo',
  ふぁ: 'fa', ふぃ: 'fi', ふぇ: 'fe', ふぉ: 'fo',
  てぃ: 'ti', でぃ: 'di', ゔぁ: 'va', ゔぃ: 'vi', ゔぇ: 've', ゔぉ: 'vo',
  しぇ: 'she', ちぇ: 'che', じぇ: 'je', うぃ: 'wi', うぇ: 'we', うぉ: 'wo',
};

const KANA_MONOGRAPHS: Record<string, string> = {
  あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o',
  か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko',
  さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so',
  た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to',
  な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no',
  は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho',
  ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo',
  や: 'ya', ゆ: 'yu', よ: 'yo',
  ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro',
  わ: 'wa', を: 'o', ん: 'n',
  が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go',
  ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo',
  だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do',
  ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo',
  ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ペ: 'pe', ぺ: 'pe', ぽ: 'po',
  ゔ: 'v', ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o',
  ゃ: 'ya', ゅ: 'yu', ょ: 'yo',
};

function katakanaToHiragana(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0x30a1 && code <= 0x30f6) {
      out += String.fromCharCode(code - 0x60);
    } else {
      out += input[i];
    }
  }
  return out;
}

/**
 * Cleanly romanizes pure-Kana / known Japanese brand + suffix names when OSM lacks `name:en`.
 * Returns null if unromanized Kanji remain so we never produce garbled mixed output.
 */
function tryRomanizeJapaneseName(raw: string): string | null {
  let text = raw.replace(/・/g, ' ').replace(/　/g, ' ').trim();
  for (const [jp, en] of JP_COMMON_BRANDS) {
    if (text.includes(jp)) {
      text = text.split(jp).join(` ${en} `);
    }
  }
  for (const [suf, en] of JP_COMMON_SUFFIXES) {
    if (text.endsWith(suf)) {
      text = text.slice(0, -suf.length) + en;
    }
  }

  // Convert Katakana -> Hiragana, then check if any Kanji remain
  const hira = katakanaToHiragana(text);
  if (/[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/.test(hira)) {
    return null;
  }

  let out = '';
  for (let i = 0; i < hira.length; i++) {
    const ch = hira[i];
    if (ch === 'っ' && i + 1 < hira.length) {
      const nextTwo = hira.slice(i + 1, i + 3);
      const nextRom = KANA_DIGRAPHS[nextTwo] ?? KANA_MONOGRAPHS[hira[i + 1]];
      if (nextRom && /^[a-z]/.test(nextRom)) {
        out += nextRom[0];
        continue;
      }
    }
    if (ch === 'ー') {
      continue;
    }
    const pair = hira.slice(i, i + 2);
    if (KANA_DIGRAPHS[pair]) {
      out += KANA_DIGRAPHS[pair];
      i += 1;
      continue;
    }
    if (KANA_MONOGRAPHS[ch]) {
      out += KANA_MONOGRAPHS[ch];
      continue;
    }
    out += ch;
  }

  const cleaned = out.replace(/\s+/g, ' ').trim();
  if (!cleaned || NON_LATIN_CYRILLIC_RE.test(cleaned)) return null;
  // Title-case lowercased romanized tokens while preserving intentional uppercase brands (KFC, MUJI, UNIQLO)
  return cleaned
    .split(' ')
    .map((w) => (w.length > 0 && w === w.toLowerCase() ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}

/**
 * Selects a readable label for streets and POIs.
 * For cities using Latin or Cyrillic scripts (Prague, Paris, Kyiv, etc.), keeps the authentic local name.
 * For non-Latin/non-Cyrillic scripts (Japanese, Chinese, Korean, Arabic, Thai, etc.), strongly prefers
 * English/Latin tags (`name:en`, `name:latin`, `name:ja-Latn`, `int_name`, `brand:en`) and clean Kana romanization.
 */
export function pickLocalizedName(
  props: Record<string, string | number | boolean | undefined | null>
): string {
  const readStr = (key: string): string => {
    const v = props[key];
    return v === undefined || v === null ? '' : String(v).trim();
  };

  const localName = readStr('name');
  const preferredLatinKeys = [
    'name:en',
    'name:latin',
    'name:ja-Latn',
    'name:ja_rm',
    'int_name',
    'name:int',
    'name_en',
    'name_int',
    'brand:en',
    'name:ru',
  ];

  // If local name is missing or contains non-Latin/non-Cyrillic script (e.g. Japanese/Chinese/Korean/Arabic)
  if (!localName || NON_LATIN_CYRILLIC_RE.test(localName)) {
    for (const key of preferredLatinKeys) {
      const candidate = readStr(key);
      if (candidate && !NON_LATIN_CYRILLIC_RE.test(candidate)) {
        return candidate;
      }
    }
    if (localName) {
      const romanized = tryRomanizeJapaneseName(localName);
      if (romanized) return romanized;
    }
  }

  if (localName) return localName;
  for (const key of preferredLatinKeys) {
    const candidate = readStr(key);
    if (candidate) return candidate;
  }
  return '';
}

/**
 * Signed twice-area in MVT pixel space (x right, y down).
 * Per Mapbox Vector Tile spec: >0 is clockwise (outer ring), <0 is counter-clockwise (hole ring).
 */
function mvtRingSignedArea(ring: Array<{ x: number; y: number }>): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum;
}

function polygonAreaMeters(pts: Vec2[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

/**
 * Classifies MVT rings into outer polygons with attached inner courtyard/island holes.
 */
function extractPolygonsWithHoles(
  geom: Array<Array<{ x: number; y: number }>>,
  extent: number,
  tileId: TileId,
  originLat: number,
  originLon: number
): Array<{ outer: Vec2[]; holes: Vec2[][] }> {
  const results: Array<{ outer: Vec2[]; holes: Vec2[][] }> = [];
  let current: { outer: Vec2[]; holes: Vec2[][] } | null = null;

  for (const ring of geom) {
    if (ring.length < 4) continue;
    const area = mvtRingSignedArea(ring);
    if (Math.abs(area) < 2) continue;

    const pts: Vec2[] = [];
    for (let i = 0; i < ring.length - 1; i++) {
      const m = tilePixelToLocalMeters(
        ring[i].x,
        ring[i].y,
        extent,
        tileId,
        originLat,
        originLon
      );
      const prev = pts[pts.length - 1];
      if (!prev || Math.hypot(m.x - prev.x, m.y - prev.y) > 0.25) {
        pts.push(m);
      }
    }
    if (pts.length > 2 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 0.25) {
      pts.pop();
    }
    if (pts.length < 3) continue;

    if (area > 0) {
      // New outer ring
      current = { outer: pts, holes: [] };
      results.push(current);
    } else if (current) {
      // Inner hole ring (e.g., building courtyard or lake island)
      current.holes.push(pts);
    }
  }

  return results;
}

function mapMvtRoadClass(rawClass: string): RoadClass | null {
  const normalized = rawClass.endsWith('_construction')
    ? rawClass.slice(0, -'_construction'.length)
    : rawClass;

  switch (normalized) {
    case 'motorway':
      return 'motorway';
    case 'trunk':
    case 'primary':
      return 'primary';
    case 'secondary':
      return 'secondary';
    case 'tertiary':
    case 'busway':
      return 'tertiary';
    case 'minor':
    case 'residential':
    case 'unclassified':
      return 'minor';
    case 'service':
      return 'service';
    case 'path':
    case 'track':
    case 'pedestrian':
      return 'pedestrian';
    default:
      return null;
  }
}

function roadClassMeta(cls: RoadClass): { width: number; speedKmh: number; busAccess: boolean } {
  switch (cls) {
    case 'motorway':
      return { width: 10.6, speedKmh: 65, busAccess: true };
    case 'primary':
      return { width: 9.0, speedKmh: 50, busAccess: true };
    case 'secondary':
      return { width: 7.4, speedKmh: 44, busAccess: true };
    case 'tertiary':
      return { width: 6.0, speedKmh: 38, busAccess: true };
    case 'minor':
      return { width: 4.8, speedKmh: 30, busAccess: true };
    case 'tram':
      return { width: 3.4, speedKmh: 36, busAccess: true };
    case 'service':
      return { width: 2.7, speedKmh: 20, busAccess: false };
    case 'pedestrian':
      return { width: 1.9, speedKmh: 12, busAccess: false };
  }
}

function inferBuildingKindFromProps(
  props: Record<string, string | number | boolean>,
  areaSqM: number,
  heightMeters: number
): BuildingKind {
  const cls = String(props.class ?? props.building ?? '').toLowerCase();
  if (
    cls.includes('commercial') ||
    cls.includes('office') ||
    cls.includes('retail') ||
    cls.includes('hotel') ||
    cls.includes('industrial')
  ) {
    return 'commercial';
  }
  if (
    cls.includes('civic') ||
    cls.includes('public') ||
    cls.includes('university') ||
    cls.includes('school') ||
    cls.includes('hospital') ||
    cls.includes('museum') ||
    cls.includes('church') ||
    cls.includes('cathedral') ||
    cls.includes('train')
  ) {
    return 'civic';
  }
  if (cls.includes('residential') || cls.includes('apartments') || cls.includes('house')) {
    return 'residential';
  }
  if (heightMeters >= 24 || areaSqM >= 1400) return 'commercial';
  if (areaSqM >= 600) return 'civic';
  return 'residential';
}

function deterministicFallbackHeight(id: string, kind: BuildingKind, areaSqM: number): number {
  const h = hashString32(id);
  const t = (h % 1000) / 1000;
  if (kind === 'commercial') {
    const base = areaSqM > 1100 ? 18 : 13;
    return Number((base + t * 18).toFixed(1));
  }
  if (kind === 'civic') {
    return Number((12 + t * 11).toFixed(1));
  }
  if (kind === 'residential') {
    const base = areaSqM > 500 ? 11 : 8;
    return Number((base + t * 10).toFixed(1));
  }
  return Number((7.5 + t * 9.5).toFixed(1));
}

const EXCLUDED_POI_TOKENS = new Set([
  'parking',
  'bicycle_parking',
  'motorcycle_parking',
  'parking_entrance',
  'parking_space',
  'car_park',
  'park_and_ride',
  'bicycle_rental',
  'bicycle_repair_station',
  'car_sharing',
  'car_wash',
  'charging_station',
  'fuel',
  'post_box',
  'atm',
  'vending_machine',
  'toilets',
  'waste_basket',
  'bench',
  'recycling',
  'drinking_water',
  'telephone',
  'fire_station',
  'subway_entrance',
  'tram_stop',
  'bus_stop',
  'platform',
  'stop_position',
  'picnic_table',
  'picnic_site',
  'bbq',
  'barbecue',
  'public_bookcase',
  'parcel_locker',
  'shelter',
  'fountain',
  'clock',
  'bollard',
  'gate',
  'lift_gate',
  'entrance',
]);

const STATION_TOKENS = new Set([
  'railway',
  'station',
  'subway',
  'metro',
  'bus_station',
  'ferry_terminal',
  'ferry',
  'halt',
  'airport',
  'aerodrome',
  'transit',
]);

const HOSPITAL_TOKENS = new Set([
  'hospital',
  'clinic',
  'doctors',
  'dentist',
  'pharmacy',
  'veterinary',
]);

const SCHOOL_TOKENS = new Set([
  'university',
  'college',
  'school',
  'kindergarten',
  'library',
]);

const SHOP_TOKENS = new Set([
  'shop',
  'supermarket',
  'grocery',
  'mall',
  'department_store',
  'marketplace',
  'butcher',
  'clothes',
  'clothing',
  'convenience',
  'books',
  'electronics',
  'shoes',
  'gift',
  'florist',
  'jewelry',
  'jewellery',
  'hairdresser',
  'beauty',
  'optician',
  'hardware',
  'chemist',
  'retail',
  'shopping_centre',
  'greengrocer',
  'furniture',
  'cosmetics',
  'toys',
  'stationery',
  'wine',
  'alcohol',
  'beverages',
  'perfumery',
  'watches',
  'boutique',
  'confectionery',
  'chocolate',
  'deli',
  'tea',
  'tobacco',
  'newsagent',
  'souvenir',
  'souvenirs',
  'antiques',
  'art',
  'musical_instrument',
  'pet',
  'garden_centre',
  'doityourself',
  'mobile_phone',
  'computer',
  'laundry',
  'dry_cleaning',
  'travel_agency',
]);

const FOOD_TOKENS = new Set([
  'cafe',
  'restaurant',
  'fast_food',
  'bar',
  'pub',
  'biergarten',
  'ice_cream',
  'food_court',
  'coffee',
  'bakery',
  'pastry',
  'bistro',
  'nightclub',
]);

const CULTURE_TOKENS = new Set([
  'stadium',
  'theatre',
  'theater',
  'museum',
  'cinema',
  'attraction',
  'monument',
  'castle',
  'cathedral',
  'church',
  'zoo',
  'arts_centre',
  'gallery',
  'memorial',
  'place_of_worship',
  'aquarium',
  'planetarium',
  'opera',
  'concert_hall',
]);

const HOTEL_TOKENS = new Set([
  'hotel',
  'lodging',
  'hostel',
  'motel',
  'guest_house',
  'apartment',
  'resort',
]);

const OFFICE_TOKENS = new Set([
  'office',
  'townhall',
  'town_hall',
  'courthouse',
  'embassy',
  'bank',
  'post_office',
  'police',
  'commercial',
  'government',
  'company',
  'insurance',
  'lawyer',
  'estate_agent',
  'community_centre',
  'public_building',
]);

const PARK_TOKENS = new Set([
  'park',
  'garden',
  'botanical_garden',
  'playground',
  'sports_centre',
  'swimming_pool',
  'fitness_centre',
  'theme_park',
  'water_park',
]);

export function mapPoiKind(cls: string, subclass: string): { kind: PoiKind; weight: number } | null {
  const c = cls.trim().toLowerCase();
  const sc = subclass.trim().toLowerCase();
  if (!c && !sc) return null;

  // Reject parking lots, bike racks/rentals, mailboxes, EV chargers, street stops, etc.
  if (EXCLUDED_POI_TOKENS.has(c) || EXCLUDED_POI_TOKENS.has(sc)) {
    return null;
  }
  if (
    c.includes('parking') ||
    sc.includes('parking') ||
    sc.includes('rental') ||
    sc.includes('charging') ||
    sc === 'post_box'
  ) {
    return null;
  }

  const has = (set: Set<string>) => set.has(c) || set.has(sc);

  if (has(STATION_TOKENS)) {
    return { kind: 'station', weight: 3.4 };
  }
  if (has(HOSPITAL_TOKENS)) {
    const isMajor = c === 'hospital' || sc === 'hospital' || c === 'clinic' || sc === 'clinic';
    return { kind: 'hospital', weight: isMajor ? 2.7 : 1.35 };
  }
  if (has(SCHOOL_TOKENS)) {
    const isMajor =
      c === 'university' || sc === 'university' || c === 'college' || sc === 'college';
    return { kind: 'school', weight: isMajor ? 2.8 : 1.9 };
  }
  if (has(FOOD_TOKENS)) {
    return { kind: 'food', weight: 1.2 };
  }
  if (has(SHOP_TOKENS) || (c === 'shop' && sc === 'bicycle')) {
    const isMajor =
      sc === 'mall' ||
      sc === 'department_store' ||
      sc === 'supermarket' ||
      sc === 'marketplace' ||
      sc === 'shopping_centre' ||
      c === 'mall' ||
      c === 'supermarket';
    return { kind: 'shop', weight: isMajor ? 2.2 : 1.15 };
  }
  if (has(CULTURE_TOKENS)) {
    return { kind: 'culture', weight: 2.35 };
  }
  if (has(HOTEL_TOKENS)) {
    return { kind: 'hotel', weight: 1.75 };
  }
  if (has(OFFICE_TOKENS)) {
    return { kind: 'office', weight: 1.85 };
  }
  if (has(PARK_TOKENS)) {
    return { kind: 'park', weight: 1.5 };
  }
  return null;
}

/**
 * Parses an OpenFreeMap / OpenMapTiles binary MVT tile (`.pbf`) into normalized local-meter
 * roads, buildings (with courtyard holes!), landcover polygons, POIs, and street label anchors.
 * Pure TypeScript — zero DOM or Three.js dependencies.
 */
export function parseMvtTile(
  pbfData: Uint8Array,
  tileId: TileId,
  originLat: number,
  originLon: number
): NormalizedTileData {
  const key = makeTileKey(tileId);
  const boundsMeters = tileToLocalBounds(tileId, originLat, originLon);

  const roads: RawRoadSegment[] = [];
  const buildings: BuildingFootprint[] = [];
  const landcover: LandcoverPolygon[] = [];
  const pois: PoiPoint[] = [];
  const streetLabels: StreetLabelAnchor[] = [];
  const waterways: WaterwaySegment[] = [];
  const footpaths: FootpathSegment[] = [];
  const railways: RailwaySegment[] = [];
  const placeLabels: PlaceLabelAnchor[] = [];

  if (pbfData.byteLength === 0) {
    return {
      tileId,
      tileKey: key,
      originLat,
      originLon,
      boundsMeters,
      source: 'mvt',
      roads,
      buildings,
      landcover,
      pois,
      streetLabels,
      waterways,
      footpaths,
      railways,
      placeLabels,
      densityFactor: 0.7,
    };
  }

  const tile = new VectorTile(new PbfReader(pbfData));

  // 1. Transportation Name layer -> collect named street labels with exact road tangent angle
  const nameLayer = tile.layers.transportation_name;
  const namedSamples: Array<{ name: string; roadClass: RoadClass; x: number; y: number }> = [];
  if (nameLayer) {
    const ext = nameLayer.extent || 4096;
    for (let i = 0; i < nameLayer.length; i++) {
      const f = nameLayer.feature(i);
      if (f.properties.indoor === 1 || f.properties.indoor === true) continue;
      const rawName = pickLocalizedName(f.properties);
      if (!rawName) continue;
      const cls = mapMvtRoadClass(String(f.properties.class ?? '')) ?? 'minor';
      const geom = f.loadGeometry();
      for (const line of geom) {
        if (line.length === 0) continue;
        const pts: Vec2[] = line.map((pt) =>
          tilePixelToLocalMeters(pt.x, pt.y, ext, tileId, originLat, originLon)
        );
        if (pts.length === 1) {
          namedSamples.push({ name: rawName, roadClass: cls, x: pts[0].x, y: pts[0].y });
          streetLabels.push({ name: rawName, roadClass: cls, x: pts[0].x, y: pts[0].y });
          continue;
        }
        // Compute cumulative distances along polyline so we sample true geometric midpoints + tangent angle
        const cumDist: number[] = [0];
        let totalLen = 0;
        for (let k = 1; k < pts.length; k++) {
          totalLen += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
          cumDist.push(totalLen);
        }
        const sampleAt = (targetDist: number) => {
          for (let k = 1; k < pts.length; k++) {
            if (cumDist[k] >= targetDist || k === pts.length - 1) {
              const a = pts[k - 1];
              const b = pts[k];
              const segLen = Math.max(0.001, cumDist[k] - cumDist[k - 1]);
              const t = Math.min(1, Math.max(0, (targetDist - cumDist[k - 1]) / segLen));
              return {
                x: a.x + (b.x - a.x) * t,
                y: a.y + (b.y - a.y) * t,
                angleRad: Math.atan2(b.y - a.y, b.x - a.x),
              };
            }
          }
          return { x: pts[0].x, y: pts[0].y, angleRad: 0 };
        };

        // Add spatial samples along the line so unnamed road segments inherit street names accurately
        const sampleCount = Math.max(1, Math.min(4, Math.ceil(totalLen / 160)));
        for (let s = 0; s < sampleCount; s++) {
          const frac = (s + 0.5) / sampleCount;
          const sp = sampleAt(totalLen * frac);
          namedSamples.push({ name: rawName, roadClass: cls, x: sp.x, y: sp.y });
        }

        // Emit 1 or 2 road-aligned label anchors for long streets
        const labelFracs = totalLen > 280 ? [0.3, 0.7] : [0.5];
        for (const frac of labelFracs) {
          const sp = sampleAt(totalLen * frac);
          streetLabels.push({
            name: rawName,
            roadClass: cls,
            x: sp.x,
            y: sp.y,
            angleRad: sp.angleRad,
          });
        }
      }
    }
  }

  // Build spatial grid of street names so unnamed transportation edges can inherit nearby street names
  const NAME_CELL = 35;
  const nameGrid = new Map<string, Array<{ name: string; x: number; y: number }>>();
  for (const ns of namedSamples) {
    const ck = `${Math.floor(ns.x / NAME_CELL)}_${Math.floor(ns.y / NAME_CELL)}`;
    let bucket = nameGrid.get(ck);
    if (!bucket) {
      bucket = [];
      nameGrid.set(ck, bucket);
    }
    bucket.push({ name: ns.name, x: ns.x, y: ns.y });
  }

  const lookupStreetName = (x: number, y: number): string | undefined => {
    const cx = Math.floor(x / NAME_CELL);
    const cy = Math.floor(y / NAME_CELL);
    let best: string | undefined;
    let bestDist = 42;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = nameGrid.get(`${cx + dx}_${cy + dy}`);
        if (!list) continue;
        for (const item of list) {
          const d = Math.hypot(item.x - x, item.y - y);
          if (d < bestDist) {
            bestDist = d;
            best = item.name;
          }
        }
      }
    }
    return best;
  };

  // 2. Transportation layer -> drivable + visual roads with oneway & bridge/tunnel layer
  const roadLayer = tile.layers.transportation;
  let roadSeq = 0;
  if (roadLayer) {
    const ext = roadLayer.extent || 4096;
    for (let i = 0; i < roadLayer.length; i++) {
      const f = roadLayer.feature(i);
      if (f.type !== 2) continue; // LineString only

      const rawClass = String(f.properties.class ?? '');
      const rawSubclass = String(f.properties.subclass ?? '');
      const isOsmTramTrack =
        rawClass === 'transit' && (rawSubclass === 'tram' || rawSubclass === 'light_rail');

      const brunnel = String(f.properties.brunnel ?? '');
      const rawLayer = Number(f.properties.layer ?? 0);
      const layer =
        brunnel === 'bridge'
          ? Math.max(1, Number.isFinite(rawLayer) ? rawLayer : 1)
          : brunnel === 'tunnel'
            ? Math.min(-1, Number.isFinite(rawLayer) ? rawLayer : -1)
            : Number.isFinite(rawLayer)
              ? rawLayer
              : 0;

      const isIndoor = f.properties.indoor === 1 || f.properties.indoor === true;
      const isNoAccess = String(f.properties.access ?? '') === 'no';

      // Heavy railway corridors (surface & elevated) -> visual tracks leading into real train stations
      if (rawClass === 'rail' && !isIndoor && brunnel !== 'tunnel' && layer >= 0) {
        const geom = f.loadGeometry();
        for (const line of geom) {
          if (line.length < 2) continue;
          const pts: Vec2[] = [];
          for (const p of line) {
            const m = tilePixelToLocalMeters(p.x, p.y, ext, tileId, originLat, originLon);
            const prev = pts[pts.length - 1];
            if (!prev || Math.hypot(m.x - prev.x, m.y - prev.y) > 0.6) {
              pts.push(m);
            }
          }
          if (pts.length >= 2) {
            railways.push({ layer, points: pts });
          }
        }
        continue;
      }

      // Skip subway/ferry and indoor/stair/platform micro-paths in street network
      if (!isOsmTramTrack && (rawClass === 'rail' || rawClass === 'transit' || rawClass === 'ferry')) {
        continue;
      }
      if (
        rawSubclass === 'steps' ||
        rawSubclass === 'platform' ||
        rawSubclass === 'corridor' ||
        rawSubclass === 'escalator'
      ) {
        continue;
      }

      // Wide European urban pedestrian plazas & transit corridors (e.g. Wenceslas Square / Jindřišská-Vodičkova)
      // carry `class=path, subclass=pedestrian` in OpenMapTiles, unlike narrow footpaths (`footway`/`path`/`cycleway`).
      // Promote open-air urban pedestrian streets to slow transit-accessible minor streets so squares don't sever routes.
      const isUrbanTransitPedestrian =
        (rawClass === 'path' || rawClass === 'pedestrian') &&
        rawSubclass === 'pedestrian' &&
        !isIndoor &&
        !isNoAccess &&
        layer >= 0 &&
        brunnel !== 'tunnel';

      // Park walkways & cycleways -> baked cleanly onto ground CanvasTexture (0 extra draw calls)
      if (
        !isUrbanTransitPedestrian &&
        rawClass === 'path' &&
        !isIndoor &&
        brunnel !== 'tunnel' &&
        layer >= 0 &&
        (rawSubclass === 'footway' || rawSubclass === 'cycleway' || rawSubclass === 'path' || rawSubclass === '')
      ) {
        const geom = f.loadGeometry();
        const fpKind: 'footway' | 'cycleway' = rawSubclass === 'cycleway' ? 'cycleway' : 'footway';
        for (const line of geom) {
          if (line.length < 2) continue;
          const pts: Vec2[] = [];
          for (const p of line) {
            const m = tilePixelToLocalMeters(p.x, p.y, ext, tileId, originLat, originLon);
            const prev = pts[pts.length - 1];
            if (!prev || Math.hypot(m.x - prev.x, m.y - prev.y) > 1.2) {
              pts.push(m);
            }
          }
          if (pts.length >= 2) {
            footpaths.push({ kind: fpKind, points: pts });
          }
        }
        continue;
      }

      const baseRoadClass = isOsmTramTrack ? 'tram' : mapMvtRoadClass(rawClass);
      if (!baseRoadClass) continue;

      const roadClass: RoadClass = isUrbanTransitPedestrian ? 'minor' : baseRoadClass;

      const rawOneway = f.properties.oneway;
      const oneWay: OneWayRule =
        rawOneway === 1 || rawOneway === '1' || rawOneway === 'yes' || rawOneway === true
          ? 'forward'
          : rawOneway === -1 || rawOneway === '-1'
            ? 'reverse'
            : 'both';

      const meta = roadClassMeta(roadClass);
      const widthMeters = isUrbanTransitPedestrian ? 4.4 : meta.width;
      const speedKmh = isUrbanTransitPedestrian ? 22 : meta.speedKmh;
      // Allow real road underpasses, archways, road tunnels, and tram corridors to stay routable
      const busAccess = meta.busAccess && !isIndoor;
      const geom = f.loadGeometry();

      for (const line of geom) {
        if (line.length < 2) continue;
        const pts: Vec2[] = [];
        for (const p of line) {
          const m = tilePixelToLocalMeters(p.x, p.y, ext, tileId, originLat, originLon);
          const prev = pts[pts.length - 1];
          if (!prev || Math.hypot(m.x - prev.x, m.y - prev.y) > 0.35) {
            pts.push(m);
          }
        }
        if (pts.length < 2) continue;

        const mid = pts[Math.floor(pts.length / 2)];
        const name = lookupStreetName(mid.x, mid.y);

        roads.push({
          id: `${key}_r_${roadSeq++}`,
          name,
          roadClass,
          widthMeters,
          speedKmh,
          oneWay,
          busAccess,
          tramTrack: isOsmTramTrack || undefined,
          layer,
          points: pts,
        });
      }
    }
  }

  // 3. Building layer -> ALL real OSM buildings including multipolygons with courtyard holes & upper spires/setbacks!
  const buildingLayer = tile.layers.building;
  let bSeq = 0;
  let totalBuildingArea = 0;
  if (buildingLayer) {
    const ext = buildingLayer.extent || 4096;
    for (let i = 0; i < buildingLayer.length; i++) {
      const f = buildingLayer.feature(i);
      if (f.type !== 3) continue; // Polygon only
      if (f.properties.hide_3d === true || f.properties.hide_3d === 1) continue;
      const rawMinH = Number(f.properties.render_min_height ?? 0);
      const minHeightMeters =
        Number.isFinite(rawMinH) && rawMinH > 0.5 && rawMinH <= 140 ? rawMinH : undefined;

      const geom = f.loadGeometry();
      const polys = extractPolygonsWithHoles(geom, ext, tileId, originLat, originLon);

      for (const poly of polys) {
        const area = polygonAreaMeters(poly.outer);
        if (area < 18 || area > 120000) continue;

        const id = `${key}_b_${f.id ?? 'x'}_${bSeq++}`;
        const rawH = Number(f.properties.render_height ?? f.properties.height ?? 0);
        const rawLevels = Number(f.properties.levels ?? f.properties['building:levels'] ?? 0);

        let heightMeters: number;
        const provisionalKind = inferBuildingKindFromProps(
          f.properties,
          area,
          Number.isFinite(rawH) && rawH > 0 ? rawH : 12
        );

        if (Number.isFinite(rawH) && rawH >= 3 && rawH <= 180) {
          heightMeters = rawH;
        } else if (Number.isFinite(rawLevels) && rawLevels >= 1 && rawLevels <= 50) {
          heightMeters = rawLevels * 3.5 + 1.0;
        } else {
          heightMeters = deterministicFallbackHeight(id, provisionalKind, area);
        }

        if (minHeightMeters !== undefined && heightMeters <= minHeightMeters + 1.2) {
          continue;
        }

        const kind = inferBuildingKindFromProps(f.properties, area, heightMeters);
        if (minHeightMeters === undefined) {
          totalBuildingArea += area;
        }

        buildings.push({
          id,
          points: poly.outer,
          holes: poly.holes.length > 0 ? poly.holes : undefined,
          heightMeters,
          minHeightMeters,
          kind,
        });
      }
    }
  }

  // 4. Water, Park, Landcover, and Landuse layers -> baked cleanly onto tile CanvasTexture
  let lcSeq = 0;
  const addPolyLayer = (
    layerName: string,
    resolveKind: (props: Record<string, string | number | boolean>) => LandcoverKind | null
  ) => {
    const layer = tile.layers[layerName];
    if (!layer) return;
    const ext = layer.extent || 4096;
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i);
      if (f.type !== 3) continue;
      const kind = resolveKind(f.properties);
      if (!kind) continue;
      const polys = extractPolygonsWithHoles(f.loadGeometry(), ext, tileId, originLat, originLon);
      for (const poly of polys) {
        if (polygonAreaMeters(poly.outer) < 60) continue;
        landcover.push({
          id: `${key}_lc_${lcSeq++}`,
          kind,
          points: poly.outer,
          holes: poly.holes.length > 0 ? poly.holes : undefined,
        });
      }
    }
  };

  addPolyLayer('landuse', (p) => {
    const c = String(p.class ?? '').toLowerCase();
    if (c === 'pitch' || c === 'stadium' || c === 'playground') return 'pitch';
    if (c === 'parking') return 'parking';
    if (c === 'pedestrian' || c === 'plaza' || c === 'square') return 'plaza';
    if (c === 'park' || c === 'cemetery') return 'park';
    if (c === 'residential') return 'residential';
    if (c === 'commercial' || c === 'retail') return 'commercial';
    if (c === 'industrial' || c === 'railway') return 'industrial';
    return null;
  });

  addPolyLayer('landcover', (p) => {
    const c = String(p.class ?? '').toLowerCase();
    if (c === 'wood') return 'forest';
    if (c === 'grass' || c === 'farmland' || c === 'wetland') return 'grass';
    return null;
  });

  addPolyLayer('park', () => 'park');
  addPolyLayer('water', () => 'water');

  // 4b. Waterway layer -> rivers, canals, streams baked onto tile CanvasTexture
  const waterwayLayer = tile.layers.waterway;
  if (waterwayLayer) {
    const ext = waterwayLayer.extent || 4096;
    for (let i = 0; i < waterwayLayer.length; i++) {
      const f = waterwayLayer.feature(i);
      if (f.type !== 2) continue;
      if (String(f.properties.brunnel ?? '') === 'tunnel') continue;
      const cls = String(f.properties.class ?? '').toLowerCase();
      const widthMeters =
        cls === 'river' ? 10.5 : cls === 'canal' ? 7.0 : cls === 'stream' ? 3.2 : 2.4;
      const geom = f.loadGeometry();
      for (const line of geom) {
        if (line.length < 2) continue;
        const pts: Vec2[] = [];
        for (const p of line) {
          const m = tilePixelToLocalMeters(p.x, p.y, ext, tileId, originLat, originLon);
          const prev = pts[pts.length - 1];
          if (!prev || Math.hypot(m.x - prev.x, m.y - prev.y) > 1.2) {
            pts.push(m);
          }
        }
        if (pts.length >= 2) {
          waterways.push({ widthMeters, points: pts });
        }
      }
    }
  }

  // 4c. Place & Water Name layers -> subtle district / river labels on mid-to-far zoom
  const seenPlaceKeys = new Set<string>();
  const addPlacePointLayer = (
    layerName: 'place' | 'water_name',
    kind: 'district' | 'water',
    allowClass?: (cls: string) => boolean
  ) => {
    const layer = tile.layers[layerName];
    if (!layer) return;
    const ext = layer.extent || 4096;
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i);
      if (f.type !== 1 && f.type !== 2) continue;
      if (allowClass && !allowClass(String(f.properties.class ?? '').toLowerCase())) continue;
      const rawName = pickLocalizedName(f.properties);
      if (!rawName || rawName.length < 2) continue;
      const geom = f.loadGeometry();
      const ring = geom[0];
      if (!ring || ring.length === 0) continue;
      const pt = ring[Math.floor(ring.length / 2)];
      if (pt.x < 0 || pt.x > ext || pt.y < 0 || pt.y > ext) continue;
      const m = tilePixelToLocalMeters(pt.x, pt.y, ext, tileId, originLat, originLon);
      const dedupeKey = `${kind}:${rawName.toLowerCase()}`;
      if (seenPlaceKeys.has(dedupeKey)) continue;
      seenPlaceKeys.add(dedupeKey);
      placeLabels.push({ name: rawName, kind, x: m.x, y: m.y });
    }
  };

  addPlacePointLayer('place', 'district', (c) =>
    c === 'suburb' ||
    c === 'quarter' ||
    c === 'neighbourhood' ||
    c === 'borough' ||
    c === 'city_block' ||
    c === 'square'
  );
  addPlacePointLayer('water_name', 'water');

  // 5. POI layer -> real stations, universities, hospitals, cultural venues for demand grid & 3D icons
  const poiLayer = tile.layers.poi;
  let poiSeq = 0;
  if (poiLayer) {
    const ext = poiLayer.extent || 4096;
    const rawPois: PoiPoint[] = [];
    for (let i = 0; i < poiLayer.length; i++) {
      const f = poiLayer.feature(i);
      if (f.type !== 1) continue; // Point only
      const mapped = mapPoiKind(String(f.properties.class ?? ''), String(f.properties.subclass ?? ''));
      if (!mapped) continue;
      const geom = f.loadGeometry();
      if (!geom[0]?.[0]) continue;
      const px = geom[0][0].x;
      const py = geom[0][0].y;
      if (px < 0 || px > ext || py < 0 || py > ext) continue;
      const m = tilePixelToLocalMeters(px, py, ext, tileId, originLat, originLon);
      const rawName = pickLocalizedName(f.properties);
      rawPois.push({
        id: `${key}_poi_${poiSeq++}`,
        name: rawName || undefined,
        kind: mapped.kind,
        x: m.x,
        y: m.y,
        weight: rawName ? mapped.weight * 1.15 : mapped.weight,
      });
    }
    // Sort highest-priority named POIs first and deduplicate only exact overlapping duplicates (<7m)
    // so spatial category clustering in the 3D scene can display accurate group counts (×4, ×12, etc.)
    rawPois.sort((a, b) => (b.name ? 10 : 0) + b.weight - ((a.name ? 10 : 0) + a.weight));
    for (const p of rawPois) {
      if (
        pois.some(
          (other) =>
            other.kind === p.kind &&
            Math.hypot(other.x - p.x, other.y - p.y) < 7 &&
            (other.name === p.name || !p.name)
        )
      ) {
        continue;
      }
      pois.push(p);
    }
  }

  // Compute tile urban density factor (0.65..2.0) from building coverage
  const tileArea =
    Math.max(1, boundsMeters.maxX - boundsMeters.minX) *
    Math.max(1, boundsMeters.maxY - boundsMeters.minY);
  const coverage = totalBuildingArea / tileArea;
  const densityFactor = Number(Math.max(0.65, Math.min(2.0, 0.7 + coverage * 3.8)).toFixed(2));

  return {
    tileId,
    tileKey: key,
    originLat,
    originLon,
    boundsMeters,
    source: 'mvt',
    roads,
    buildings,
    landcover,
    pois,
    streetLabels,
    waterways,
    footpaths,
    railways,
    placeLabels,
    densityFactor,
  };
}
