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
 * GPS coordinates against them. Each area belongs to one simulation instance.
 *
 * Endpoints:
 * - POST /areas          -> Save one or more polygons under a label.
 *                           Body: { instance: string, label: string,
 *                                   polygons: { lat, lon }[][],
 *                                   occupancy?: integer 0..100 or null; omitted or
 *                                   null means unknown }
 * - GET  /areas/lookup   -> Classify a coordinate: ?lat=<deg>&lon=<deg>
 *                           Inside stored polygons -> every matching area, newest first:
 *                           areas: { areaId, instance, label, occupancy }[], plus labels: string[]
 *                           (the same labels, in the same order).
 *                           Otherwise -> "sea" or "land", from OpenStreetMap coastline
 *                           data fetched through the public Overpass API.
 *                           ?instance=<name> looks only at that instance's areas.
 * - GET  /areas          -> List all areas (no polygons), newest first.
 *                           ?polygons=true includes each area's polygons.
 *                           ?instance=<name> lists only that instance's areas.
 * - GET  /areas/:id      -> One area with its polygons; 404 if there is none.
 * - PATCH /areas/:id     -> Change the label. Body: { label: string }
 * - DELETE /areas/:id    -> Delete the area and its polygons.
 *
 * Notes:
 * - Storage is ../geo/areas-store (SQLite); sea or land comes from
 *   ../geo/land-sea-map (OSM coastlines through Overpass).
 * - Occupancy sets the occupancy map (ROS service /<instance>/occupancy_map) inside
 *   the area to its occupancy, over land or sea, or to unknown (-1) when the area has no
 *   occupancy; it does not change the lookup.
 */

import { Router, Request } from "express";
import { badRequest, handle, HttpError, notFound } from "../http";
import { errorMessage } from "../utils";
import { classifySurface, GpsCoordinate } from "../geo/land-sea-map";
import {
  deleteArea,
  findAreasContaining,
  getArea,
  listAreas,
  listAreasWithPolygons,
  openRing,
  renameArea,
  saveArea,
} from "../geo/areas-store";

const router = Router();

// ─── Types ───────────────────────────────────────────────────

export interface CreateAreaRequestBody {
  /** Simulation instance the area belongs to, as GET /instances names it. */
  instance: string;
  label: string;
  polygons: GpsCoordinate[][];
  /** 0 (free) to 100 (fully occupied), applied inside the area on the occupancy map.
   * Omitted or null: unknown, so the area's cells are -1 on the map. */
  occupancy?: number | null;
}

// ─── Validation ──────────────────────────────────────────────

const isValidLat = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= -90 && v <= 90;

const isValidLon = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= -180 && v <= 180;

const isNonBlankString = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** The ?instance= filter: it may be left out, but not blank or repeated. */
const parseInstanceFilter = (req: Request): string | undefined => {
  const { instance } = req.query;
  if (instance === undefined || isNonBlankString(instance)) return instance;
  throw badRequest("Query parameter instance must be one instance name");
};

const parseAreaId = (req: Request): number => {
  const areaId = Number(req.params.id);
  if (Number.isInteger(areaId) && areaId >= 1) return areaId;
  throw badRequest("Area id must be a positive integer");
};

const areaNotFound = (areaId: number): HttpError => notFound(`Area ${areaId} not found`);

const validateCreateAreaRequest = (body: CreateAreaRequestBody): void => {
  if (!isNonBlankString(body?.instance)) throw badRequest("Missing or invalid field: instance");
  if (!isNonBlankString(body.label)) throw badRequest("Missing or invalid field: label");
  if (!Array.isArray(body.polygons) || body.polygons.length === 0)
    throw badRequest("Missing or invalid field: polygons (expected an array of polygons)");
  if (
    body.occupancy !== undefined &&
    body.occupancy !== null &&
    !(Number.isInteger(body.occupancy) && body.occupancy >= 0 && body.occupancy <= 100)
  )
    throw badRequest("Invalid field: occupancy (expected an integer from 0 to 100, or null)");

  for (const [i, polygon] of body.polygons.entries()) {
    if (!Array.isArray(polygon))
      throw badRequest(`polygons[${i}] must be an array of { lat, lon } points`);
    for (const [j, point] of polygon.entries()) {
      if (!point || !isValidLat(point.lat) || !isValidLon(point.lon))
        throw badRequest(`polygons[${i}][${j}] must be { lat: [-90, 90], lon: [-180, 180] }`);
    }
    if (openRing(polygon).length < 3)
      throw badRequest(`polygons[${i}] needs at least 3 distinct points`);
  }
};

// ─── Routes ──────────────────────────────────────────────────

/**
 * POST /areas
 * Saves the polygons under one label, for one instance.
 */
router.post(
  "/areas",
  handle("saving area", (req, res) => {
    const body = req.body as CreateAreaRequestBody;
    validateCreateAreaRequest(body);

    const occupancy = body.occupancy ?? null;
    const areaId = saveArea(body.instance, body.label, body.polygons, occupancy);
    res.status(201).json({
      success: true,
      message: `Area '${body.label.trim()}' saved`,
      areaId,
      occupancy,
      polygonCount: body.polygons.length,
    });
  }),
);

/**
 * GET /areas                 -> every area: { areaId, instance, label, occupancy, createdAt,
 *                               polygonCount }
 * GET /areas?polygons=true   -> the same, each with its polygons
 * GET /areas?instance=<name> -> only that instance's areas
 * Newest first.
 */
router.get(
  "/areas",
  handle("listing areas", (req, res) => {
    const instance = parseInstanceFilter(req);
    const withPolygons = req.query.polygons === "true";
    const areas = withPolygons ? listAreasWithPolygons(instance) : listAreas(instance);
    res.json({ success: true, count: areas.length, areas });
  }),
);

/**
 * GET /areas/lookup?lat=&lon=[&instance=]
 * Returns every stored area containing the point (newest first; only the instance's when
 * one is given) and
 * their labels, or else whether the point is at sea or on land.
 */
router.get(
  "/areas/lookup",
  handle("looking up areas", async (req, res) => {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    const missing = req.query.lat === undefined || req.query.lon === undefined;
    if (missing || !isValidLat(lat) || !isValidLon(lon))
      throw badRequest("Query parameters lat ([-90, 90]) and lon ([-180, 180]) are required");
    const instance = parseInstanceFilter(req);
    const point = { lat, lon };

    const areas = findAreasContaining(point, instance);
    if (areas.length > 0) {
      const labels = areas.map((area) => area.label);
      res.json({ success: true, lat, lon, source: "area", areas, labels });
      return;
    }

    const surface = await classifySurface(point).catch((err: unknown) => {
      throw new HttpError(502, "Could not determine sea or land from the Overpass API", {
        details: errorMessage(err),
        cause: err,
      });
    });
    res.json({ success: true, lat, lon, source: "overpass", ...surface });
  }),
);

/**
 * GET /areas/:id
 * One area with its polygons. Registered after /areas/lookup, so "lookup" is not an id.
 */
router.get(
  "/areas/:id",
  handle("reading area", (req, res) => {
    const areaId = parseAreaId(req);
    const area = getArea(areaId);
    if (!area) throw areaNotFound(areaId);
    res.json({ success: true, area });
  }),
);

/**
 * PATCH /areas/:id
 * Changes the area's label.
 */
router.patch(
  "/areas/:id",
  handle("renaming area", (req, res) => {
    const areaId = parseAreaId(req);
    const label: unknown = req.body?.label;
    if (!isNonBlankString(label)) throw badRequest("Missing or invalid field: label");
    if (!renameArea(areaId, label)) throw areaNotFound(areaId);
    res.json({ success: true, message: `Area ${areaId} renamed to '${label.trim()}'` });
  }),
);

/**
 * DELETE /areas/:id
 * Deletes the area and its polygons.
 */
router.delete(
  "/areas/:id",
  handle("deleting area", (req, res) => {
    const areaId = parseAreaId(req);
    if (!deleteArea(areaId)) throw areaNotFound(areaId);
    res.json({ success: true, message: `Area ${areaId} deleted` });
  }),
);

export default router;
