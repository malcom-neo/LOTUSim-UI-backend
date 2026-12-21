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
 * ********************************   AREAS ROUTES   **********************************
 * ************************************************************************************
 *
 * Stores labelled areas of interest (GPS polygons) in a SQLite file and classifies
 * GPS coordinates against them.
 *
 * Endpoints:
 * - POST /areas          -> Save one or more polygons under a label.
 *                           Body: { label: string, polygons: { lat, lon }[][],
 *                                   occupancy?: integer 0..100 or null; omitted or
 *                                   null means unknown }
 * - GET  /areas/lookup   -> Classify a coordinate: ?lat=<deg>&lon=<deg>
 *                           Inside stored polygons -> every matching area, newest first:
 *                           areas: { areaId, label, occupancy }[], plus labels: string[]
 *                           (the same labels, in the same order).
 *                           Otherwise -> "sea" or "land", from OpenStreetMap coastline
 *                           data fetched through the public Overpass API.
 * - GET  /areas          -> List all areas (no polygons), newest first.
 *                           ?polygons=true includes each area's polygons.
 * - GET  /areas/:id      -> One area with its polygons; 404 if there is none.
 *
 * Notes:
 * - Storage is ../geo/areas-store (SQLite); sea or land comes from
 *   ../geo/land-sea-map (OSM coastlines through Overpass).
 * - Occupancy sets the occupancy map (ROS service /lotusim/occupancy_map) inside the
 *   area to its occupancy, over land or sea, or to unknown (-1) when the area has no
 *   occupancy; it does not change the lookup.
 */

import { Router, Request, Response } from "express";
import { errorMessage } from "../utils";
import { classifySurface, GpsCoordinate } from "../geo/land-sea-map";
import {
  findAreasContaining,
  getArea,
  listAreas,
  listAreasWithPolygons,
  openRing,
  saveArea,
} from "../geo/areas-store";

const router = Router();

// ─── Types ───────────────────────────────────────────────────

export interface CreateAreaRequestBody {
  label: string;
  polygons: GpsCoordinate[][];
  /** 0 (free) to 100 (fully occupied), applied inside the area on the occupancy map.
   * Omitted or null: unknown, so the area's cells are -1 on the map. */
  occupancy?: number | null;
}

// ─── Validation ──────────────────────────────────────────────

type ValidationResult = { valid: true } | { valid: false; error: string };

const invalid = (error: string): ValidationResult => ({ valid: false, error });

const isValidLat = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= -90 && v <= 90;

const isValidLon = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= -180 && v <= 180;

const validateCreateAreaRequest = (body: CreateAreaRequestBody): ValidationResult => {
  if (!body || typeof body.label !== "string" || !body.label.trim())
    return invalid("Missing or invalid field: label");
  if (!Array.isArray(body.polygons) || body.polygons.length === 0)
    return invalid("Missing or invalid field: polygons (expected an array of polygons)");
  if (
    body.occupancy !== undefined &&
    body.occupancy !== null &&
    !(Number.isInteger(body.occupancy) && body.occupancy >= 0 && body.occupancy <= 100)
  )
    return invalid("Invalid field: occupancy (expected an integer from 0 to 100, or null)");

  for (const [i, polygon] of body.polygons.entries()) {
    if (!Array.isArray(polygon))
      return invalid(`polygons[${i}] must be an array of { lat, lon } points`);
    for (const [j, point] of polygon.entries()) {
      if (!point || !isValidLat(point.lat) || !isValidLon(point.lon))
        return invalid(`polygons[${i}][${j}] must be { lat: [-90, 90], lon: [-180, 180] }`);
    }
    if (openRing(polygon).length < 3)
      return invalid(`polygons[${i}] needs at least 3 distinct points`);
  }
  return { valid: true };
};

// ─── Routes ──────────────────────────────────────────────────

/**
 * POST /areas
 * Saves the polygons under one label.
 */
router.post("/areas", (req: Request, res: Response): void => {
  try {
    const body = req.body as CreateAreaRequestBody;
    const validation = validateCreateAreaRequest(body);
    if (!validation.valid) {
      res.status(400).json({ success: false, message: validation.error });
      return;
    }

    const occupancy = body.occupancy ?? null;
    const areaId = saveArea(body.label, body.polygons, occupancy);
    res.status(201).json({
      success: true,
      message: `Area '${body.label.trim()}' saved`,
      areaId,
      occupancy,
      polygonCount: body.polygons.length,
    });
  } catch (err: unknown) {
    console.error("Error saving area:", err);
    res.status(500).json({ success: false, message: errorMessage(err) });
  }
});

/**
 * GET /areas                 -> every area: { areaId, label, occupancy, createdAt, polygonCount }
 * GET /areas?polygons=true   -> the same, each with its polygons
 * Newest first.
 */
router.get("/areas", (req: Request, res: Response): void => {
  try {
    const withPolygons = req.query.polygons === "true";
    const areas = withPolygons ? listAreasWithPolygons() : listAreas();
    res.json({ success: true, count: areas.length, areas });
  } catch (err: unknown) {
    console.error("Error listing areas:", err);
    res.status(500).json({ success: false, message: errorMessage(err) });
  }
});

/**
 * GET /areas/:id
 * One area with its polygons. Registered after /areas/lookup, so "lookup" is not an id.
 */
router.get("/areas/:id", (req: Request, res: Response): void => {
  const areaId = Number(req.params.id);
  if (!Number.isInteger(areaId) || areaId < 1) {
    res.status(400).json({ success: false, message: "Area id must be a positive integer" });
    return;
  }

  try {
    const area = getArea(areaId);
    if (!area) {
      res.status(404).json({ success: false, message: `Area ${areaId} not found` });
      return;
    }
    res.json({ success: true, area });
  } catch (err: unknown) {
    console.error("Error reading area:", err);
    res.status(500).json({ success: false, message: errorMessage(err) });
  }
});

/**
 * GET /areas/lookup?lat=&lon=
 * Returns every stored area containing the point ({ areaId, label }, newest first) and
 * their labels, or else whether the point is at sea or on land.
 */
router.get("/areas/lookup", async (req: Request, res: Response): Promise<void> => {
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  const missing = req.query.lat === undefined || req.query.lon === undefined;
  if (missing || !isValidLat(lat) || !isValidLon(lon)) {
    res.status(400).json({
      success: false,
      message: "Query parameters lat ([-90, 90]) and lon ([-180, 180]) are required",
    });
    return;
  }
  const point = { lat, lon };

  try {
    const areas = findAreasContaining(point);
    if (areas.length > 0) {
      const labels = areas.map((area) => area.label);
      res.json({ success: true, lat, lon, source: "area", areas, labels });
      return;
    }
  } catch (err: unknown) {
    console.error("Error looking up areas:", err);
    res.status(500).json({ success: false, message: errorMessage(err) });
    return;
  }

  try {
    const surface = await classifySurface(point);
    res.json({ success: true, lat, lon, source: "overpass", ...surface });
  } catch (err: unknown) {
    console.error("Error querying Overpass:", err);
    res.status(502).json({
      success: false,
      message: "Could not determine sea or land from the Overpass API",
      details: errorMessage(err),
    });
  }
});

export default router;
