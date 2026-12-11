export interface Vec2 {
  x: number;
  y: number;
}

export interface GeoPoint {
  lat: number;
  lon: number;
}

export interface GeoBounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

export interface LocalBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface TileId {
  z: number;
  x: number;
  y: number;
}

export type TileKey = `${number}/${number}/${number}`;

export type RoadClass =
  | 'motorway'
  | 'primary'
  | 'secondary'
  | 'tertiary'
  | 'minor'
  | 'service'
  | 'pedestrian'
  | 'tram';

export type OneWayRule = 'forward' | 'reverse' | 'both';

export interface RawRoadSegment {
  id: string;
  name?: string;
  roadClass: RoadClass;
  widthMeters: number;
  speedKmh: number;
  oneWay: OneWayRule;
  busAccess: boolean;
  tramTrack?: boolean;
  /** >0 bridge, <0 tunnel, 0 ground level */
  layer: number;
  points: Vec2[];
}

export type BuildingKind = 'commercial' | 'residential' | 'civic' | 'generic';

export interface BuildingFootprint {
  id: string;
  points: Vec2[];
  /** Inner courtyard hole rings for OSM multipolygon buildings */
  holes?: Vec2[][];
  heightMeters: number;
  /** Optional base elevation for upper building parts / spires / tower setbacks */
  minHeightMeters?: number;
  kind: BuildingKind;
}

export type LandcoverKind =
  | 'water'
  | 'park'
  | 'forest'
  | 'grass'
  | 'pitch'
  | 'plaza'
  | 'parking'
  | 'residential'
  | 'commercial'
  | 'industrial';

export interface LandcoverPolygon {
  id: string;
  kind: LandcoverKind;
  points: Vec2[];
  holes?: Vec2[][];
}

export interface WaterwaySegment {
  widthMeters: number;
  points: Vec2[];
}

export interface FootpathSegment {
  kind: 'footway' | 'cycleway';
  points: Vec2[];
}

export interface RailwaySegment {
  layer: number;
  points: Vec2[];
}

export interface PlaceLabelAnchor {
  name: string;
  kind: 'district' | 'water';
  x: number;
  y: number;
}

export type PoiKind =
  | 'station'
  | 'shop'
  | 'food'
  | 'school'
  | 'hospital'
  | 'office'
  | 'culture'
  | 'hotel'
  | 'park'
  | 'generic';

export interface PoiPoint {
  id: string;
  name?: string;
  kind: PoiKind;
  x: number;
  y: number;
  weight: number;
}

export interface StreetLabelAnchor {
  name: string;
  roadClass: RoadClass;
  x: number;
  y: number;
  /** Tangent direction (radians in world XZ) along the road centerline */
  angleRad?: number;
}

export interface NormalizedTileData {
  tileId: TileId;
  tileKey: TileKey;
  originLat: number;
  originLon: number;
  boundsMeters: LocalBounds;
  source: 'mvt' | 'overpass' | 'fallback';
  roads: RawRoadSegment[];
  buildings: BuildingFootprint[];
  landcover: LandcoverPolygon[];
  pois: PoiPoint[];
  streetLabels: StreetLabelAnchor[];
  /** Narrow rivers/canals/streams from MVT waterway layer */
  waterways?: WaterwaySegment[];
  /** Park footpaths & cycleways from MVT transportation layer */
  footpaths?: FootpathSegment[];
  /** Heavy rail corridors from MVT transportation layer (visual immersion) */
  railways?: RailwaySegment[];
  /** District/neighbourhood and river/lake labels from MVT place & water_name layers */
  placeLabels?: PlaceLabelAnchor[];
  /** Relative urban density factor (0.6..2.0) used for progressive tile unlock pricing */
  densityFactor: number;
}

export interface RoadNode {
  id: string;
  x: number;
  y: number;
  degree: number;
  maxRoadWidth: number;
  maxLayer: number;
  streetName?: string;
  isStopCandidate: boolean;
}

export interface RoadEdge {
  id: string;
  from: string;
  to: string;
  tileKey: TileKey;
  roadClass: RoadClass;
  widthMeters: number;
  lengthMeters: number;
  speedKmh: number;
  oneWay: OneWayRule;
  busAccess: boolean;
  tramTrack?: boolean;
  /** Dedicated bus/trolleybus lane cutting congestion drag by ~80% */
  busLane?: boolean;
  /** Static road-class + urban density traffic pressure (0..1) */
  baseTrafficLoad?: number;
  layer: number;
  name?: string;
  /** Smoothed world-space polyline from `from` to `to` */
  points: Vec2[];
}

export interface RoadGraph {
  nodes: Record<string, RoadNode>;
  edges: Record<string, RoadEdge>;
  adjacency: Record<string, string[]>;
  stopCandidateIds: string[];
  worldBounds: LocalBounds;
}
