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
 * ******************************   AREAS STORE   *************************************
 * ************************************************************************************
 *
 * SQLite storage for labelled areas of interest: one or more GPS polygons under a label,
 * with an optional occupancy, 0 to 100, that the occupancy map applies inside the area
 * (no occupancy: the area's cells are unknown, -1). Each area belongs to one simulation
 * instance, so simulations running side by side have their own areas.
 *
 * Features:
 * - `saveArea`: stores an area and its polygons.
 * - `findAreasContaining`: the areas containing a coordinate.
 * - `listAreas`, `getArea`, `listAreasWithPolygons`: read stored areas.
 * - `renameArea`, `deleteArea`: change an area's label, or remove it.
 * - `applyAreaOccupancy`: sets occupancy grid cells inside areas to their occupancy.
 *
 * Schema:
 * - areas         (id, instance, label, occupancy, created_at); labels need not be
 *                 unique; occupancy is an integer 0..100, or NULL when not given;
 *                 instance is NULL only for areas saved before the column existed.
 * - area_polygons (id, area_id -> areas.id, coordinates as JSON, bounding box);
 *                 one row per polygon, so one area can have several.
 *
 * Notes:
 * - The SQLite file is LOTUSIM_AREAS_DB_PATH (default
 *   ~/lotusim_ws/src/LOTUSim/assets/areas/areas.sqlite), opened lazily; its folder is
 *   created if missing.
 * - Polygons crossing the antimeridian (±180° longitude) are not supported.
 */

import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
import { areasDbPath } from "../utils";
import { GpsCoordinate, gridProjection, LandSeaGrid, OCCUPANCY_UNKNOWN } from "./land-sea-map";

// ─── Types ───────────────────────────────────────────────────

export interface AreaMatch {
  areaId: number;
  /** Simulation instance (Gazebo world) the area belongs to; null for areas saved before
   * areas had one, which no instance uses. */
  instance: string | null;
  label: string;
  /** 0 (free) to 100 (fully occupied), or null when not given (unknown on the map). */
  occupancy: number | null;
}

export interface AreaSummary extends AreaMatch {
  /** When the area was saved, as SQLite's UTC "YYYY-MM-DD HH:MM:SS". */
  createdAt: string;
  polygonCount: number;
}

export interface AreaWithPolygons extends AreaSummary {
  /** Same shape as POST /areas takes: each polygon a ring of points, not closed. */
  polygons: GpsCoordinate[][];
}

// ─── Database ────────────────────────────────────────────────

let db: Database.Database | null = null;

const getDb = (): Database.Database => {
  if (db) return db;
  fs.mkdirSync(path.dirname(areasDbPath), { recursive: true });
  db = new Database(areasDbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS areas (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      instance   TEXT,
      label      TEXT NOT NULL,
      occupancy  INTEGER CHECK (occupancy IS NULL OR occupancy BETWEEN 0 AND 100),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS area_polygons (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      area_id     INTEGER NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
      coordinates TEXT NOT NULL,
      min_lat     REAL NOT NULL,
      max_lat     REAL NOT NULL,
      min_lon     REAL NOT NULL,
      max_lon     REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS area_polygons_bbox
      ON area_polygons (min_lat, max_lat, min_lon, max_lon);
  `);

  // Files created before these columns: CREATE TABLE IF NOT EXISTS skips them.
  const columns = db.prepare("PRAGMA table_info(areas)").all() as { name: string }[];
  if (!columns.some((c) => c.name === "occupancy"))
    db.exec(
      "ALTER TABLE areas ADD COLUMN occupancy INTEGER CHECK (occupancy IS NULL OR occupancy BETWEEN 0 AND 100)",
    );
  if (!columns.some((c) => c.name === "instance"))
    db.exec("ALTER TABLE areas ADD COLUMN instance TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS areas_instance ON areas (instance)");

  return db;
};

// ─── Geometry ────────────────────────────────────────────────

/** Drops the closing point when the ring repeats its first point at the end. */
export const openRing = (polygon: GpsCoordinate[]): GpsCoordinate[] => {
  if (polygon.length < 2) return polygon;
  const first = polygon[0];
  const last = polygon[polygon.length - 1];
  return first.lat === last.lat && first.lon === last.lon ? polygon.slice(0, -1) : polygon;
};

/** Ray casting (even-odd rule), with longitude as x and latitude as y. */
const pointInPolygon = (point: GpsCoordinate, polygon: GpsCoordinate[]): boolean => {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    const crosses =
      a.lat > point.lat !== b.lat > point.lat &&
      point.lon < ((b.lon - a.lon) * (point.lat - a.lat)) / (b.lat - a.lat) + a.lon;
    if (crosses) inside = !inside;
  }
  return inside;
};

const boundingBox = (polygon: GpsCoordinate[]) => ({
  minLat: Math.min(...polygon.map((p) => p.lat)),
  maxLat: Math.max(...polygon.map((p) => p.lat)),
  minLon: Math.min(...polygon.map((p) => p.lon)),
  maxLon: Math.max(...polygon.map((p) => p.lon)),
});

// ─── Areas ───────────────────────────────────────────────────

/** Stores the area and its polygons for the instance; returns the new area's id. */
export const saveArea = (
  instance: string,
  label: string,
  polygons: GpsCoordinate[][],
  occupancy: number | null = null,
): number => {
  const database = getDb();
  const insertArea = database.prepare(
    "INSERT INTO areas (instance, label, occupancy) VALUES (?, ?, ?)",
  );
  const insertPolygon = database.prepare(`
    INSERT INTO area_polygons (area_id, coordinates, min_lat, max_lat, min_lon, max_lon)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  return database.transaction(() => {
    const { lastInsertRowid } = insertArea.run(instance.trim(), label.trim(), occupancy);
    const areaId = Number(lastInsertRowid);
    for (const polygon of polygons) {
      const ring = openRing(polygon).map(({ lat, lon }) => ({ lat, lon }));
      const { minLat, maxLat, minLon, maxLon } = boundingBox(ring);
      insertPolygon.run(areaId, JSON.stringify(ring), minLat, maxLat, minLon, maxLon);
    }
    return areaId;
  })();
};

/** Changes the area's label. Returns false if there is no area with that id. */
export const renameArea = (areaId: number, label: string): boolean =>
  getDb().prepare("UPDATE areas SET label = ? WHERE id = ?").run(label.trim(), areaId).changes > 0;

/** Deletes the area and its polygons. Returns false if there is no area with that id. */
export const deleteArea = (areaId: number): boolean =>
  getDb().prepare("DELETE FROM areas WHERE id = ?").run(areaId).changes > 0;

/** Areas containing the point, of one instance or of all, most recently created first. */
export const findAreasContaining = (point: GpsCoordinate, instance?: string): AreaMatch[] => {
  const rows = getDb()
    .prepare(
      `SELECT a.id AS areaId, a.instance AS instance, a.label AS label,
              a.occupancy AS occupancy, p.coordinates AS coordinates
         FROM area_polygons p JOIN areas a ON a.id = p.area_id
        WHERE ? BETWEEN p.min_lat AND p.max_lat
          AND ? BETWEEN p.min_lon AND p.max_lon
          ${instance === undefined ? "" : "AND a.instance = ?"}
        ORDER BY a.id DESC`,
    )
    .all(point.lat, point.lon, ...(instance === undefined ? [] : [instance])) as (AreaMatch & {
    coordinates: string;
  })[];

  const matches = new Map<number, AreaMatch>();
  for (const { coordinates, ...area } of rows) {
    if (matches.has(area.areaId)) continue;
    if (pointInPolygon(point, JSON.parse(coordinates) as GpsCoordinate[]))
      matches.set(area.areaId, area);
  }
  return [...matches.values()];
};

const AREA_SUMMARY_SELECT = `
  SELECT a.id AS areaId, a.instance AS instance, a.label AS label,
         a.occupancy AS occupancy, a.created_at AS createdAt, COUNT(p.id) AS polygonCount
    FROM areas a LEFT JOIN area_polygons p ON p.area_id = a.id`;

/** Areas without their polygons, of one instance or of all, most recently created first. */
export const listAreas = (instance?: string): AreaSummary[] => {
  const where = instance === undefined ? "" : "WHERE a.instance = ?";
  return getDb()
    .prepare(`${AREA_SUMMARY_SELECT} ${where} GROUP BY a.id ORDER BY a.id DESC`)
    .all(...(instance === undefined ? [] : [instance])) as AreaSummary[];
};

/** Polygons per area, in insertion order, for the areas the WHERE clause selects. */
const polygonsByArea = (where = "", ...params: unknown[]): Map<number, GpsCoordinate[][]> => {
  const rows = getDb()
    .prepare(
      `SELECT a.id AS areaId, p.coordinates AS coordinates
         FROM area_polygons p JOIN areas a ON a.id = p.area_id
        ${where}
        ORDER BY p.id`,
    )
    .all(...params) as { areaId: number; coordinates: string }[];

  const polygons = new Map<number, GpsCoordinate[][]>();
  for (const row of rows) {
    const list = polygons.get(row.areaId) ?? [];
    list.push(JSON.parse(row.coordinates) as GpsCoordinate[]);
    polygons.set(row.areaId, list);
  }
  return polygons;
};

/** One area with its polygons, or null if there is no area with that id. */
export const getArea = (areaId: number): AreaWithPolygons | null => {
  const area = getDb()
    .prepare(`${AREA_SUMMARY_SELECT} WHERE a.id = ? GROUP BY a.id`)
    .get(areaId) as AreaSummary | undefined;
  if (!area) return null;
  return { ...area, polygons: polygonsByArea("WHERE a.id = ?", areaId).get(areaId) ?? [] };
};

/** Areas with their polygons, of one instance or of all, most recently created first. */
export const listAreasWithPolygons = (instance?: string): AreaWithPolygons[] => {
  const polygons =
    instance === undefined ? polygonsByArea() : polygonsByArea("WHERE a.instance = ?", instance);
  return listAreas(instance).map((area) => ({
    ...area,
    polygons: polygons.get(area.areaId) ?? [],
  }));
};

// ─── Occupancy map ───────────────────────────────────────────

/**
 * Returns a copy of the grid's data with the instance's areas applied: each cell whose centre
 * lies inside an area is set to the area's occupancy, replacing the land/sea value, so
 * an area at 0 makes even land free and one at 100 blocks even sea. An area without an
 * occupancy sets its cells to unknown (-1). Where areas overlap, the highest value
 * wins, so any area with an occupancy beats one without.
 */
export const applyAreaOccupancy = (grid: LandSeaGrid, instance: string): Int8Array => {
  const data = grid.data.slice();
  const { south, west, north, east } = grid.bounds;

  const rows = getDb()
    .prepare(
      `SELECT a.occupancy AS occupancy, p.coordinates AS coordinates
         FROM area_polygons p JOIN areas a ON a.id = p.area_id
        WHERE a.instance = ?
          AND p.max_lat >= ? AND p.min_lat <= ?
          AND p.max_lon >= ? AND p.min_lon <= ?`,
    )
    .all(instance, south, north, west, east) as { occupancy: number | null; coordinates: string }[];
  if (rows.length === 0) return data;

  const { toGridX, toGridY, cellCentre } = gridProjection(grid.bounds, grid.resolutionM);
  const clampCol = (x: number) => Math.min(grid.width - 1, Math.max(0, Math.floor(x)));
  const clampRow = (y: number) => Math.min(grid.height - 1, Math.max(0, Math.floor(y)));

  // The highest area value per cell, NO_AREA where no area covers it. Kept apart from
  // `data` so overlapping areas compare with each other, not with the land/sea value.
  const NO_AREA = -2;
  const areaValue = new Int8Array(data.length).fill(NO_AREA);

  for (const row of rows) {
    const value = row.occupancy ?? OCCUPANCY_UNKNOWN;
    const polygon = JSON.parse(row.coordinates) as GpsCoordinate[];
    const { minLat, maxLat, minLon, maxLon } = boundingBox(polygon);

    // Only the cells under the polygon's bounding box can have their centre inside it.
    for (let r = clampRow(toGridY(minLat)); r <= clampRow(toGridY(maxLat)); r++) {
      for (let c = clampCol(toGridX(minLon)); c <= clampCol(toGridX(maxLon)); c++) {
        const cell = r * grid.width + c;
        if (areaValue[cell] < value && pointInPolygon(cellCentre(c, r), polygon))
          areaValue[cell] = value;
      }
    }
  }

  for (let cell = 0; cell < data.length; cell++)
    if (areaValue[cell] !== NO_AREA) data[cell] = areaValue[cell];
  return data;
};
