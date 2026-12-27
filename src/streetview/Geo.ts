import { STREET_VIEW } from "../config";
import osmData from "./beco-do-batman.json";

const DEG_TO_RAD = Math.PI / 180;
const EARTH_RADIUS_M = 6378137;

export type LatLng = { lat: number; lng: number };

export type FacadeSpec = {
  id: string;
  centerX: number;
  centerY: number;
  centerZ: number;
  width: number;
  height: number;
  rotationY: number;
  /** Open barrier ways have no knowable outward side, so they render double-sided. */
  doubleSided: boolean;
};

type OsmWay = {
  type: string;
  id: number;
  tags?: Record<string, string>;
  geometry?: { lat: number; lon: number }[];
};

const ORIGIN_LAT_RAD = STREET_VIEW.ORIGIN.lat * DEG_TO_RAD;
const COS_ORIGIN_LAT = Math.cos(ORIGIN_LAT_RAD);

/**
 * Converts WGS84 lat/lng to local meters relative to STREET_VIEW.ORIGIN.
 * +X = East, -Z = North, matching Three.js camera heading = 0° along -Z.
 */
export function latLngToLocal(point: LatLng): { x: number; z: number } {
  const dLat = (point.lat - STREET_VIEW.ORIGIN.lat) * DEG_TO_RAD;
  const dLng = (point.lng - STREET_VIEW.ORIGIN.lng) * DEG_TO_RAD;
  return {
    x: dLng * EARTH_RADIUS_M * COS_ORIGIN_LAT,
    z: -dLat * EARTH_RADIUS_M,
  };
}

function parseHeight(
  tags?: Record<string, string>,
  isBarrier = false,
): number {
  const fallback = isBarrier
    ? STREET_VIEW.DEFAULT_WALL_HEIGHT_M
    : STREET_VIEW.DEFAULT_BUILDING_HEIGHT_M;
  if (!tags) return fallback;
  if (tags.height) {
    const parsed = parseFloat(tags.height);
    if (Number.isFinite(parsed) && parsed > 1) return parsed;
  }
  if (tags["building:levels"]) {
    const levels = parseFloat(tags["building:levels"]);
    if (Number.isFinite(levels) && levels > 0) {
      return levels * STREET_VIEW.METERS_PER_LEVEL;
    }
  }
  return fallback;
}

/** Signed area in (x, z) plane; positive means clockwise when viewed from +Y. */
function signedAreaXZ(pts: { x: number; z: number }[]): number {
  let area = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    area += pts[i].x * pts[i + 1].z - pts[i + 1].x * pts[i].z;
  }
  return area * 0.5;
}

type Point = { x: number; z: number };

function isInBounds(p: Point): boolean {
  const { MIN_X, MAX_X, MIN_Z, MAX_Z } = STREET_VIEW.BOUNDS;
  return p.x >= MIN_X && p.x <= MAX_X && p.z >= MIN_Z && p.z <= MAX_Z;
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const t = ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz);
  const clamped = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - a.x - clamped * dx, p.z - a.z - clamped * dz);
}

/** Whether segments p -> q and a -> b cross. */
function segmentsCross(p: Point, q: Point, a: Point, b: Point): boolean {
  const side = (o: Point, s: Point, t: Point) =>
    (s.x - o.x) * (t.z - o.z) - (s.z - o.z) * (t.x - o.x);
  return (
    side(p, q, a) * side(p, q, b) < 0 && side(a, b, p) * side(a, b, q) < 0
  );
}

/** Builds the facade standing on edge a -> b, cut to the height of BOUNDS. */
function facadeFromEdge(
  id: string,
  a: Point,
  b: Point,
  rawHeight: number,
  doubleSided: boolean,
): FacadeSpec {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const width = Math.hypot(dx, dz);
  const height = Math.min(rawHeight, STREET_VIEW.BOUNDS.MAX_Y);
  // The outward normal of edge (dx, dz) is (dz, -dx) normalized. PlaneGeometry
  // faces +Z; rotating by atan2(nx, nz) aims it along (nx, nz).
  const rotationY = Math.atan2(dz / width, -dx / width);
  return {
    id,
    centerX: (a.x + b.x) * 0.5,
    centerY: height * 0.5,
    centerZ: (a.z + b.z) * 0.5,
    width,
    height,
    rotationY,
    doubleSided,
  };
}

const CUSTOM_WALLS = STREET_VIEW.CUSTOM_WALLS.map((wall) => ({
  id: `custom-${wall.ID}`,
  a: { x: wall.FROM[0], z: wall.FROM[1] },
  b: { x: wall.TO[0], z: wall.TO[1] },
  height: wall.HEIGHT,
}));

/** ORIGIN in local meters: a point in the open street, clear of every wall. */
const STREET_POINT: Point = { x: 0, z: 0 };

/** Whether an OSM edge duplicates a custom wall or is hidden behind one. */
function isSuperseded(middle: Point): boolean {
  return CUSTOM_WALLS.some(
    (wall) =>
      distanceToSegment(middle, wall.a, wall.b) <
        STREET_VIEW.CUSTOM_WALL_CLEARANCE_M ||
      segmentsCross(STREET_POINT, middle, wall.a, wall.b),
  );
}

/** Every paintable facade: the traced mural walls plus the OSM edges around them. */
export function buildFacades(): FacadeSpec[] {
  const custom = CUSTOM_WALLS.filter(
    (wall) => isInBounds(wall.a) && isInBounds(wall.b),
  ).map((wall) => facadeFromEdge(wall.id, wall.a, wall.b, wall.height, false));
  return [...custom, ...buildFacadesFromOsm()];
}

/**
 * Builds paintable facade specs from the static OSM buildings and walls that
 * sit inside BOUNDS and are not superseded by a custom wall.
 * Closed building outlines get an outward normal; open barrier ways are
 * double-sided because the painted side is not recorded in the data.
 */
function buildFacadesFromOsm(): FacadeSpec[] {
  const elements = (osmData as unknown as { elements: OsmWay[] }).elements;
  const facades: FacadeSpec[] = [];

  for (const el of elements) {
    if (el.type !== "way" || !el.geometry) continue;
    const isBarrier = Boolean(el.tags?.barrier);
    if (el.geometry.length < (isBarrier ? 2 : 3)) continue;

    const pts = el.geometry.map((node) =>
      latLngToLocal({ lat: node.lat, lng: node.lon }),
    );
    if (!isBarrier) {
      const area = signedAreaXZ(pts);
      // Flip winding if needed so the outward normal of edge (p0 -> p1) is consistent.
      if (area < 0) pts.reverse();
    }

    const height = parseHeight(el.tags, isBarrier);

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (!isInBounds(a) || !isInBounds(b)) continue;
      if (Math.hypot(b.x - a.x, b.z - a.z) < STREET_VIEW.MIN_FACADE_LENGTH_M) {
        continue;
      }
      const middle = { x: (a.x + b.x) * 0.5, z: (a.z + b.z) * 0.5 };
      if (isSuperseded(middle)) continue;

      facades.push(
        facadeFromEdge(`osm-${el.id}-${i}`, a, b, height, isBarrier),
      );
    }
  }

  return facades;
}
