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
 * Areas routes against a real SQLite file in a temporary folder, so the responses checked
 * against openapi.yaml are the ones the store really produces. Only Overpass (network)
 * is mocked.
 */

import fs from "fs";
import path from "path";
import request from "supertest";
import express from "express";
import Database from "better-sqlite3";
import "../openapi/spec";

jest.mock("../../utils", () => {
  // Inside the factory: jest.mock runs before this file's other statements.
  const os = require("os") as typeof import("os");
  const nodePath = require("path") as typeof import("path");
  const nodeFs = require("fs") as typeof import("fs");
  const dir = nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), "lotusim-areas-test-"));
  return {
    ...jest.requireActual("../../utils"),
    areasDbPath: nodePath.join(dir, "areas.sqlite"),
  };
});

const mockClassifySurface = jest.fn();

jest.mock("../../geo/land-sea-map", () => ({
  ...jest.requireActual("../../geo/land-sea-map"),
  classifySurface: (...args: unknown[]) => mockClassifySurface(...args),
}));

import { areasDbPath } from "../../utils";
import areasRouter from "../../routes/areas-routes";
import { applyAreaOccupancy } from "../../geo/areas-store";
import { LandSeaGrid } from "../../geo/land-sea-map";

const app = express();
app.use(express.json());
app.use("/", areasRouter);

/** Around (43.10, 5.92). */
const triangle = [
  { lat: 43.0, lon: 5.8 },
  { lat: 43.2, lon: 5.8 },
  { lat: 43.1, lon: 6.0 },
];

/** Saves for instance "alpha" unless the body names another. */
const createArea = (body: object) =>
  request(app)
    .post("/areas")
    .send({ instance: "alpha", ...body });

/** A file from before areas had an instance or an occupancy, with one area in it. */
beforeAll(() => {
  const old = new Database(areasDbPath);
  old.exec(`
    CREATE TABLE areas (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      label      TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO areas (label) VALUES ('Before instances');
  `);
  old.close();
});

afterAll(() => {
  fs.rmSync(path.dirname(areasDbPath), { recursive: true, force: true });
});

// ─── POST /areas ──────────────────────────────────────────────

describe("POST /areas", () => {
  it("returns 201 with the new id and occupancy", async () => {
    const res = await createArea({
      label: " Restricted zone ",
      occupancy: 80,
      polygons: [triangle],
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ success: true, occupancy: 80, polygonCount: 1 });
    expect(res.body.message).toBe("Area 'Restricted zone' saved");
    expect(res).toSatisfyApiSpec();
  });

  it("returns 201 with null occupancy when it is omitted", async () => {
    const res = await createArea({ label: "Harbour", polygons: [triangle, triangle] });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ occupancy: null, polygonCount: 2 });
    expect(res).toSatisfyApiSpec();
  });

  it.each([
    ["instance is missing", { instance: undefined, label: "x", polygons: [triangle] }],
    ["instance is blank", { instance: " ", label: "x", polygons: [triangle] }],
    ["label is missing", { polygons: [triangle] }],
    ["polygons is empty", { label: "x", polygons: [] }],
    ["occupancy is out of range", { label: "x", occupancy: 101, polygons: [triangle] }],
    ["a point is out of range", { label: "x", polygons: [[{ lat: 91, lon: 0 }, ...triangle]] }],
    [
      "a polygon has under 3 distinct points",
      { label: "x", polygons: [[...triangle.slice(0, 2), triangle[0]]] },
    ],
  ])("returns 400 when %s", async (_case, body) => {
    const res = await createArea(body);
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res).toSatisfyApiSpec();
  });
});

// ─── GET /areas ───────────────────────────────────────────────

describe("GET /areas", () => {
  beforeAll(async () => {
    await createArea({ label: "Listed", polygons: [triangle] });
  });

  it("lists areas without polygons", async () => {
    const res = await request(app).get("/areas");
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(res.body.areas.length);
    expect(res.body.areas[0]).not.toHaveProperty("polygons");
    expect(res).toSatisfyApiSpec();
  });

  it("includes polygons with ?polygons=true", async () => {
    const res = await request(app).get("/areas?polygons=true");
    expect(res.status).toBe(200);
    expect(res.body.areas[0].polygons).toEqual([triangle]);
    expect(res).toSatisfyApiSpec();
  });
});

describe("areas saved before areas had an instance", () => {
  it("are kept, with a null instance", async () => {
    const res = await request(app).get("/areas/1");
    expect(res.body.area).toMatchObject({ label: "Before instances", instance: null });
    expect(res).toSatisfyApiSpec();
  });
});

describe("GET /areas?instance=", () => {
  beforeAll(async () => {
    await createArea({ instance: "bravo", label: "Bravo only", polygons: [triangle] });
  });

  it.each(["", "&polygons=true"])("lists only that instance's areas (%s)", async (extra) => {
    const res = await request(app).get(`/areas?instance=bravo${extra}`);
    expect(res.status).toBe(200);
    expect(res.body.areas).toHaveLength(1);
    expect(res.body.areas[0]).toMatchObject({ instance: "bravo", label: "Bravo only" });
    expect(res).toSatisfyApiSpec();
  });

  it("returns 400 when instance is blank", async () => {
    const res = await request(app).get("/areas?instance=");
    expect(res.status).toBe(400);
    expect(res).toSatisfyApiSpec();
  });

  it("narrows the lookup too", async () => {
    const res = await request(app).get("/areas/lookup?lat=43.1&lon=5.9&instance=bravo");
    expect(res.body.labels).toEqual(["Bravo only"]);
    expect(res).toSatisfyApiSpec();
  });

  it("applies only that instance's areas to the occupancy map", async () => {
    await createArea({ instance: "charlie", label: "x", occupancy: 70, polygons: [triangle] });
    // One 10 m cell inside the triangle, at sea.
    const grid = {
      bounds: { south: 43.1, west: 5.9, north: 43.10009, east: 5.900123 },
      resolutionM: 10,
      width: 1,
      height: 1,
      data: new Int8Array([0]),
      coastlineWayCount: 0,
    } as LandSeaGrid;
    expect([...applyAreaOccupancy(grid, "charlie")]).toEqual([70]);
    expect([...applyAreaOccupancy(grid, "delta")]).toEqual([0]);
  });
});

// ─── GET /areas/:id ───────────────────────────────────────────

describe("GET /areas/:id", () => {
  it("returns the area with its polygons", async () => {
    const { body: created } = await createArea({
      label: "One",
      occupancy: 0,
      polygons: [triangle],
    });
    const res = await request(app).get(`/areas/${created.areaId}`);
    expect(res.status).toBe(200);
    expect(res.body.area).toMatchObject({ areaId: created.areaId, label: "One", occupancy: 0 });
    expect(res).toSatisfyApiSpec();
  });

  it("returns 404 for an unknown id", async () => {
    const res = await request(app).get("/areas/999999");
    expect(res.status).toBe(404);
    expect(res).toSatisfyApiSpec();
  });

  it("returns 400 for an id that is not a positive integer", async () => {
    const res = await request(app).get("/areas/0");
    expect(res.status).toBe(400);
    expect(res).toSatisfyApiSpec();
  });
});

// ─── PATCH and DELETE /areas/:id ─────────────────────────────

describe("PATCH /areas/:id", () => {
  it("changes only the label", async () => {
    const { body } = await createArea({ label: "Old", occupancy: 5, polygons: [triangle] });
    const res = await request(app).patch(`/areas/${body.areaId}`).send({ label: " New " });
    expect(res.status).toBe(200);
    expect(res).toSatisfyApiSpec();

    const { body: after } = await request(app).get(`/areas/${body.areaId}`);
    expect(after.area).toMatchObject({ label: "New", occupancy: 5, instance: "alpha" });
    expect(after.area.polygons).toEqual([triangle]);
  });

  it.each([
    ["the label is blank", "/areas/1", { label: " " }, 400],
    ["the id is not a positive integer", "/areas/abc", { label: "x" }, 400],
    ["there is no such area", "/areas/999999", { label: "x" }, 404],
  ])("refuses when %s", async (_case, url, body, status) => {
    const res = await request(app).patch(url).send(body);
    expect(res.status).toBe(status);
    expect(res).toSatisfyApiSpec();
  });
});

describe("DELETE /areas/:id", () => {
  it("deletes the area, and answers 404 the second time", async () => {
    const { body } = await createArea({ label: "Gone", polygons: [triangle] });
    const res = await request(app).delete(`/areas/${body.areaId}`);
    expect(res.status).toBe(200);
    expect(res).toSatisfyApiSpec();

    expect((await request(app).get(`/areas/${body.areaId}`)).status).toBe(404);
    const again = await request(app).delete(`/areas/${body.areaId}`);
    expect(again.status).toBe(404);
    expect(again).toSatisfyApiSpec();
  });

  it("returns 400 for an id that is not a positive integer", async () => {
    const res = await request(app).delete("/areas/0");
    expect(res.status).toBe(400);
    expect(res).toSatisfyApiSpec();
  });
});

// ─── GET /areas/lookup ────────────────────────────────────────

describe("GET /areas/lookup", () => {
  it("returns the stored areas containing the point", async () => {
    await createArea({ label: "Lookup", polygons: [triangle] });
    const res = await request(app).get("/areas/lookup?lat=43.1&lon=5.9");
    expect(res.status).toBe(200);
    expect(res.body.source).toBe("area");
    expect(res.body.labels).toContain("Lookup");
    expect(mockClassifySurface).not.toHaveBeenCalled();
    expect(res).toSatisfyApiSpec();
  });

  it("asks Overpass when no area contains the point", async () => {
    mockClassifySurface.mockResolvedValue({
      type: "sea",
      method: "coastline",
      distanceToCoastlineM: 1240,
    });
    const res = await request(app).get("/areas/lookup?lat=10&lon=10");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ source: "overpass", type: "sea" });
    expect(res).toSatisfyApiSpec();
  });

  it("returns 502 when Overpass fails", async () => {
    mockClassifySurface.mockRejectedValue(new Error("429 Too Many Requests"));
    const res = await request(app).get("/areas/lookup?lat=10&lon=10");
    expect(res.status).toBe(502);
    expect(res.body.details).toBe("429 Too Many Requests");
    expect(res).toSatisfyApiSpec();
  });

  it("returns 400 when lat or lon is missing", async () => {
    const res = await request(app).get("/areas/lookup?lat=10");
    expect(res.status).toBe(400);
    expect(res).toSatisfyApiSpec();
  });
});
