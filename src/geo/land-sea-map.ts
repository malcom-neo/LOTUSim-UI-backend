/*
 * Copyright (c) 2025 Naval Group
 *
 * This program and the accompanying materials are made available under the
 * terms of the Eclipse Public License 2.0 which is available at
 * https://www.eclipse.org/legal/epl-2.0.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

/**
 * ************************************************************************************
 * *****************************   LAND / SEA MAP   ***********************************
 * ************************************************************************************
 *
 * Tells sea from land using OpenStreetMap coastline data fetched through the Overpass API.
 *
 * Features:
 * - `classifySurface`: sea or land for one GPS coordinate.
 * - `generateLandSeaGrid`: a land/sea occupancy grid centred on a coordinate, in the
 *   nav_msgs/OccupancyGrid value convention (0 = sea, 100 = land or coastline).
 *
 * Notes:
 * - OSM coastlines are drawn with land on the left and water on the right, so the side
 *   of the nearest coastline segment tells sea from land. Inland lakes and rivers are not
 *   coastline, so they count as land.
 * - Coastlines come from the Overpass API through ../services/overpass.
 * - Grids crossing the antimeridian (±180° longitude) or a pole are not supported.
 */

import { OverpassWay, queryOverpass } from "../services/overpass";

// ─── Types ───────────────────────────────────────────────────

export interface GpsCoordinate {
  lat: number;
  lon: number;
}

export type SurfaceType = "sea" | "land";

export interface SurfaceClassification {
  type: SurfaceType;
  /** How the answer was found: the side of a coastline, or, with no coastline near,
   * whether the point lies inside a country boundary. */
  method: "coastline" | "country-boundary";
  /** Distance in metres to the nearest coastline, when one was found. */
  distanceToCoastlineM?: number;
}

export interface GridBounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

export interface LandSeaGrid {
  bounds: GridBounds;
  /** Cell edge length in metres. */
  resolutionM: number;
  /** Cells along x (east). */
  width: number;
  /** Cells along y (north). */
  height: number;
  /** Row-major, row 0 at the south edge, column 0 at the west edge:
   * the cell at (col, row) is data[row * width + col]. Values are OCCUPANCY_*. */
  data: Int8Array;
  /** Coastline ways Overpass returned for the box. */
  coastlineWayCount: number;
}

/** nav_msgs/OccupancyGrid values. */
export const OCCUPANCY_FREE = 0;
export const OCCUPANCY_OCCUPIED = 100;
export const OCCUPANCY_UNKNOWN = -1;

// ─── Configuration ───────────────────────────────────────────

/** Coastline search radii in metres, tried in order until a coastline is found. */
const COASTLINE_SEARCH_RADII_M = [2_000, 20_000, 50_000];
const POINT_QUERY_TIMEOUT_S = 25;
const GRID_QUERY_TIMEOUT_S = 120;
/** Caps memory and work per grid: 4 M cells is 4 MB of map data plus 32 MB of scratch. */
export const MAX_GRID_CELLS = 4_000_000;

const METRES_PER_DEGREE_LAT = 110_540;
const METRES_PER_DEGREE_LON_AT_EQUATOR = 111_320;

// ─── Coastline side test ─────────────────────────────────────

interface Segment {
  a: { x: number; y: number };
  b: { x: number; y: number };
  aId: number;
  bId: number;
}

const cross = (ux: number, uy: number, vx: number, vy: number): number => ux * vy - uy * vx;

/**
 * Decides sea or land from coastline ways around the point. Coordinates are projected
 * to local metres (equirectangular, centred on the point), which is accurate enough
 * over the distances used here.
 */
const classifyFromCoastlines = (
  point: GpsCoordinate,
  ways: OverpassWay[],
): { type: SurfaceType; distanceM: number } | null => {
  const cosLat = Math.cos((point.lat * Math.PI) / 180);
  const project = (c: GpsCoordinate) => ({
    x: (c.lon - point.lon) * METRES_PER_DEGREE_LON_AT_EQUATOR * cosLat,
    y: (c.lat - point.lat) * METRES_PER_DEGREE_LAT,
  });

  const segments: Segment[] = [];
  for (const way of ways) {
    for (let i = 0; i + 1 < way.geometry.length; i++) {
      const a = way.geometry[i];
      const b = way.geometry[i + 1];
      if (!a || !b) continue;
      segments.push({ a: project(a), b: project(b), aId: way.nodes[i], bId: way.nodes[i + 1] });
    }
  }
  if (segments.length === 0) return null;

  // Nearest segment to the point, which sits at the origin.
  let best = { segment: segments[0], t: 0, distance: Infinity };
  for (const segment of segments) {
    const dx = segment.b.x - segment.a.x;
    const dy = segment.b.y - segment.a.y;
    const lengthSq = dx * dx + dy * dy;
    const t =
      lengthSq === 0
        ? 0
        : Math.max(0, Math.min(1, (-segment.a.x * dx - segment.a.y * dy) / lengthSq));
    const distance = Math.hypot(segment.a.x + t * dx, segment.a.y + t * dy);
    if (distance < best.distance) best = { segment, t, distance };
  }

  // Positive when the origin lies to the left of the segment, i.e. on land.
  const leftOf = (s: Segment): boolean => cross(s.b.x - s.a.x, s.b.y - s.a.y, -s.a.x, -s.a.y) > 0;

  const { segment, t, distance } = best;
  let isLand = leftOf(segment);

  // Nearest point is a vertex: the side of a single segment is ambiguous there, so use
  // the segments entering and leaving that vertex.
  if (t <= 0 || t >= 1) {
    const vertexId = t <= 0 ? segment.aId : segment.bId;
    const incoming = segments.find((s) => s.bId === vertexId);
    const outgoing = segments.find((s) => s.aId === vertexId);
    if (incoming && outgoing) {
      const turn = cross(
        incoming.b.x - incoming.a.x,
        incoming.b.y - incoming.a.y,
        outgoing.b.x - outgoing.a.x,
        outgoing.b.y - outgoing.a.y,
      );
      // A left turn makes the land wedge convex: land only if left of both segments.
      // A right turn makes it reflex: land if left of either.
      isLand =
        turn > 0 ? leftOf(incoming) && leftOf(outgoing) : leftOf(incoming) || leftOf(outgoing);
    }
  }

  return { type: isLand ? "land" : "sea", distanceM: Math.round(distance) };
};

/** Sea or land for a point far from any coastline: country boundaries reach only 12
 * nautical miles (~22 km) offshore, so being inside one means land. */
const classifyByCountryBoundary = async (point: GpsCoordinate): Promise<SurfaceType> => {
  const countries = await queryOverpass<unknown>(
    `is_in(${point.lat},${point.lon})->.a;area.a["boundary"="administrative"]["admin_level"="2"];out ids;`,
    POINT_QUERY_TIMEOUT_S,
  );
  return countries.length > 0 ? "land" : "sea";
};

// ─── Single point ────────────────────────────────────────────

/** Sea or land for one coordinate. */
export const classifySurface = async (point: GpsCoordinate): Promise<SurfaceClassification> => {
  for (const radius of COASTLINE_SEARCH_RADII_M) {
    const ways = await queryOverpass<OverpassWay>(
      `way["natural"="coastline"](around:${radius},${point.lat},${point.lon});out geom;`,
      POINT_QUERY_TIMEOUT_S,
    );
    const result = classifyFromCoastlines(point, ways);
    if (result)
      return { type: result.type, method: "coastline", distanceToCoastlineM: result.distanceM };
  }

  // No coastline within the largest radius, which is wider than territorial waters.
  return { type: await classifyByCountryBoundary(point), method: "country-boundary" };
};

// ─── Grid ────────────────────────────────────────────────────

const validateGridRequest = (
  center: GpsCoordinate,
  resolutionM: number,
  width: number,
  height: number,
): void => {
  if (![center.lat, center.lon, resolutionM].every(Number.isFinite))
    throw new Error("Grid centre and resolution must be finite numbers");
  if (Math.abs(center.lat) > 90 || Math.abs(center.lon) > 180)
    throw new Error("Grid centre must lie within lat [-90, 90] and lon [-180, 180]");
  if (resolutionM <= 0) throw new Error("Grid resolution must be positive");
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1)
    throw new Error("Grid width and height must be whole numbers of cells, at least 1");
  if (width * height > MAX_GRID_CELLS)
    throw new Error(
      `Grid of ${width} x ${height} cells exceeds ${MAX_GRID_CELLS}: use fewer, larger cells`,
    );
};

/** The bounding box of a width x height grid of square cells centred on `center`. */
const boundsAround = (
  center: GpsCoordinate,
  resolutionM: number,
  width: number,
  height: number,
): GridBounds => {
  const halfLat = (height * resolutionM) / 2 / METRES_PER_DEGREE_LAT;
  const metresPerDegreeLon =
    METRES_PER_DEGREE_LON_AT_EQUATOR * Math.cos((center.lat * Math.PI) / 180);
  const halfLon = (width * resolutionM) / 2 / metresPerDegreeLon;
  const bounds = {
    south: center.lat - halfLat,
    west: center.lon - halfLon,
    north: center.lat + halfLat,
    east: center.lon + halfLon,
  };
  if (bounds.south < -90 || bounds.north > 90)
    throw new Error("Grid reaches past a pole: use a smaller grid");
  if (bounds.west < -180 || bounds.east > 180)
    throw new Error("Grid crosses the antimeridian (±180° longitude), which is not supported");
  return bounds;
};

/**
 * Maps between GPS coordinates and the cells of a grid over `bounds`: a local
 * equirectangular projection centred on the box, so cells are square in metres.
 * Grid x counts cells east of `west`, grid y cells north of `south`.
 */
export const gridProjection = (bounds: GridBounds, resolutionM: number) => {
  const { south, west, north } = bounds;
  const cosLat0 = Math.cos((((south + north) / 2) * Math.PI) / 180);
  const metresPerDegreeLon = METRES_PER_DEGREE_LON_AT_EQUATOR * cosLat0;
  return {
    metresPerDegreeLon,
    toGridX: (lon: number) => ((lon - west) * metresPerDegreeLon) / resolutionM,
    toGridY: (lat: number) => ((lat - south) * METRES_PER_DEGREE_LAT) / resolutionM,
    cellCentre: (col: number, row: number): GpsCoordinate => ({
      lat: south + ((row + 0.5) * resolutionM) / METRES_PER_DEGREE_LAT,
      lon: west + ((col + 0.5) * resolutionM) / metresPerDegreeLon,
    }),
  };
};

/**
 * Builds a land/sea occupancy grid of width x height square cells, resolutionM metres
 * each, centred on `center`.
 *
 * 1. Fetches every coastline way crossing the box (plus a margin) from Overpass.
 * 2. Marks every cell a coastline passes through as occupied.
 * 3. Flood-fills the remaining cells into connected regions. Coastline cells separate
 *    land from sea, so each region is all sea or all land.
 * 4. Classifies each region once, from a cell next to the coastline, with the same
 *    nearest-segment side test as `classifySurface`. A region touching no coastline
 *    (the box has none) is classified by country boundary instead.
 *
 * The grid uses `gridProjection`, which is centred on the same latitude, so the cells
 * line up exactly with `bounds`.
 */
export const generateLandSeaGrid = async (
  center: GpsCoordinate,
  resolutionM: number,
  width: number,
  height: number,
): Promise<LandSeaGrid> => {
  validateGridRequest(center, resolutionM, width, height);
  const bounds = boundsAround(center, resolutionM, width, height);
  const { south, west, north, east } = bounds;

  const { metresPerDegreeLon, toGridX, toGridY, cellCentre } = gridProjection(bounds, resolutionM);

  // The margin must exceed the distance from a region's sample cell to its coastline
  // (under 3 cells), so no coastline left out of the query can be nearer than one in it.
  const marginM = Math.max(3 * resolutionM, 500);
  const marginLat = marginM / METRES_PER_DEGREE_LAT;
  const marginLon = marginM / metresPerDegreeLon;
  const ways = await queryOverpass<OverpassWay>(
    `way["natural"="coastline"](${Math.max(-90, south - marginLat)},${Math.max(-180, west - marginLon)},` +
      `${Math.min(90, north + marginLat)},${Math.min(180, east + marginLon)});out geom;`,
    GRID_QUERY_TIMEOUT_S,
  );

  const data = new Int8Array(width * height).fill(OCCUPANCY_UNKNOWN);

  // ── 2. Rasterise coastline: every cell a segment passes through (supercover).
  const markCell = (col: number, row: number) => {
    if (col >= 0 && col < width && row >= 0 && row < height)
      data[row * width + col] = OCCUPANCY_OCCUPIED;
  };
  const markSegment = (x0: number, y0: number, x1: number, y1: number) => {
    if (Math.max(x0, x1) < 0 || Math.min(x0, x1) >= width) return;
    if (Math.max(y0, y1) < 0 || Math.min(y0, y1) >= height) return;

    let col = Math.floor(x0);
    let row = Math.floor(y0);
    const dx = x1 - x0;
    const dy = y1 - y0;
    const stepX = Math.sign(dx);
    const stepY = Math.sign(dy);
    // Parameter t along the segment (0..1) at which the next column / row boundary is crossed.
    const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
    const tDeltaY = dy !== 0 ? Math.abs(1 / dy) : Infinity;
    let tMaxX = dx > 0 ? (col + 1 - x0) / dx : dx < 0 ? (x0 - col) / -dx : Infinity;
    let tMaxY = dy > 0 ? (row + 1 - y0) / dy : dy < 0 ? (y0 - row) / -dy : Infinity;
    let stepsX = Math.abs(Math.floor(x1) - col);
    let stepsY = Math.abs(Math.floor(y1) - row);

    markCell(col, row);
    while (stepsX > 0 || stepsY > 0) {
      // Step one axis at a time, so diagonal moves mark both neighbours: no gaps a
      // flood fill could leak through. The step counts keep rounding from overshooting.
      if (stepsX > 0 && (stepsY === 0 || tMaxX < tMaxY)) {
        tMaxX += tDeltaX;
        col += stepX;
        stepsX--;
      } else {
        tMaxY += tDeltaY;
        row += stepY;
        stepsY--;
      }
      markCell(col, row);
    }
  };

  for (const way of ways) {
    for (let i = 0; i + 1 < way.geometry.length; i++) {
      const a = way.geometry[i];
      const b = way.geometry[i + 1];
      if (!a || !b) continue;
      markSegment(toGridX(a.lon), toGridY(a.lat), toGridX(b.lon), toGridY(b.lat));
    }
  }

  // ── 3 & 4. Flood-fill the unknown cells into regions and classify each region.
  const stack = new Int32Array(width * height);
  const regionCells: number[] = [];
  let fallback: SurfaceType | null = null;

  for (let start = 0; start < data.length; start++) {
    if (data[start] !== OCCUPANCY_UNKNOWN) continue;

    // Collect the region; mark it FREE meanwhile so it is not visited twice.
    regionCells.length = 0;
    let sample = -1;
    let top = 0;
    stack[top++] = start;
    data[start] = OCCUPANCY_FREE;
    while (top > 0) {
      const cell = stack[--top];
      regionCells.push(cell);
      const col = cell % width;
      const row = (cell - col) / width;
      const neighbours = [
        col > 0 ? cell - 1 : -1,
        col < width - 1 ? cell + 1 : -1,
        row > 0 ? cell - width : -1,
        row < height - 1 ? cell + width : -1,
      ];
      for (const n of neighbours) {
        if (n < 0) continue;
        if (data[n] === OCCUPANCY_UNKNOWN) {
          data[n] = OCCUPANCY_FREE;
          stack[top++] = n;
        } else if (data[n] === OCCUPANCY_OCCUPIED && sample < 0) {
          sample = cell;
        }
      }
    }

    let type: SurfaceType;
    if (sample >= 0) {
      const col = sample % width;
      const point = cellCentre(col, (sample - col) / width);
      type = classifyFromCoastlines(point, ways)?.type ?? "land";
    } else {
      // No coastline cell touches this region, so the box has no coastline at all and
      // this is its only region: one boundary lookup at the centre answers for all.
      fallback ??= await classifyByCountryBoundary(cellCentre(width >> 1, height >> 1));
      type = fallback;
    }

    if (type === "land") for (const cell of regionCells) data[cell] = OCCUPANCY_OCCUPIED;
  }

  return { bounds, resolutionM, width, height, data, coastlineWayCount: ways.length };
};
