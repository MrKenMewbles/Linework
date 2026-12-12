import type { RoadEdge } from '../types/map';

/** Right-side lane offset (meters) for buses & trolleybuses riding the right half of a roadway. */
export const BUS_LANE_OFFSET_M = 1.05;

/** Right-side lane offset (meters) for trams on a two-way street wide enough to host two tracks. */
export const TRAM_DOUBLE_TRACK_LANE_OFFSET_M = 1.55;

/** Minimum roadway width (meters) required before a street is treated as a double-track tram corridor. */
export const TRAM_DOUBLE_TRACK_MIN_WIDTH_M = 5.5;

/**
 * A road edge hosts two opposing tram tracks when it is bidirectional, is not itself a tram
 * corridor, and is wide enough for a double-track layout.
 */
export function isDoubleTramTrack(edge?: RoadEdge): boolean {
  return (
    !!edge &&
    edge.oneWay === 'both' &&
    edge.roadClass !== 'tram' &&
    edge.widthMeters >= TRAM_DOUBLE_TRACK_MIN_WIDTH_M
  );
}