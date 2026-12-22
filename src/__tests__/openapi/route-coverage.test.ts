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
 * Keeps openapi.yaml in step with the routes Express actually serves.
 *
 * The routes are read from the real App (src/app.ts), so a new router or endpoint is
 * picked up without touching this file. The test fails when:
 * - a route is served but neither documented nor listed in UNDOCUMENTED;
 * - the spec documents an operation that no route serves;
 * - an UNDOCUMENTED entry is now documented or no longer served (remove it from the list).
 */

import fs from "fs";
import { parse as parseYaml } from "yaml";
import { SPEC_PATH } from "./spec";

// rclnodejs is a native ROS binding; the routes only need the object to exist.
jest.mock("../../interfaces/ros", () => ({ rosInstances: {} }));

import { App } from "../../app";

/** Served by the docs setup itself, not part of the API. */
const DOCS_ROUTES = new Set(["GET /openapi.json"]);

/**
 * Routes served but not documented yet. Only ever shrink this list: document a route in
 * openapi.yaml, then delete its line here. Do not add new routes to it.
 */
const UNDOCUMENTED = new Set<string>([
  "GET /health",
  // instances-routes.ts
  "GET /instances",
  "GET /instance/{name}",
  "POST /instance",
  "DELETE /instance/{name}",
  // simulation-runtime-routes.ts
  "GET /instance/{instance}/vessels",
  "GET /instance/{instance}/vessel",
  "POST /instance/{instance}/vessel",
  "POST /instance/{instance}/vessels",
  "DELETE /instance/{instance}/vessels",
  "POST /instance/{instance}/start-scenario",
  "POST /instance/{instance}/stop-scenario",
  "GET /instance/{instance}/running-scenario",
  // models-routes.ts
  "GET /models",
  "GET /model/{name}",
  "POST /model",
  "DELETE /model/{name}",
  "DELETE /model",
  // scenarios-routes.ts
  "GET /scenarios",
  "GET /scenario/{file_name}",
  "POST /scenario",
  "PUT /scenario/{file_name}",
  "DELETE /scenario/{name}",
  // upload-routes.ts
  "POST /upload",
]);

const HTTP_METHODS = ["get", "put", "post", "delete", "patch", "head", "options", "trace"];

/** Express "/instance/:name" -> OpenAPI "/instance/{name}". */
const toOpenApiPath = (expressPath: string): string =>
  expressPath.replace(/:([A-Za-z0-9_]+)/g, "{$1}");

// Express 4 keeps its routing table on private fields; typed loosely on purpose.
interface Layer {
  name: string;
  route?: { path: unknown; methods: Record<string, boolean> };
  regexp?: RegExp & { fast_slash?: boolean };
  handle?: { stack?: Layer[] };
}

const collectRoutes = (stack: Layer[], found: Set<string>): void => {
  for (const layer of stack) {
    if (layer.route) {
      const routePath = layer.route.path;
      if (typeof routePath !== "string")
        throw new Error(
          `Route path ${String(routePath)} is not a string; cannot map it to the spec`,
        );
      for (const method of Object.keys(layer.route.methods))
        if (method !== "_all") found.add(`${method.toUpperCase()} ${toOpenApiPath(routePath)}`);
    } else if (layer.name === "router" && layer.handle?.stack) {
      // Express 4 does not keep a mounted router's path as a string, only as a regexp.
      // Every router is mounted at "/" today; fail loudly rather than guess otherwise.
      if (!layer.regexp?.fast_slash)
        throw new Error(
          `A router is mounted below "/" (${String(layer.regexp)}); teach route-coverage.test.ts its prefix`,
        );
      collectRoutes(layer.handle.stack, found);
    }
  }
};

const servedRoutes = (): Set<string> => {
  const expressApp = new App().getExpressApp() as unknown as { _router: { stack: Layer[] } };
  const found = new Set<string>();
  collectRoutes(expressApp._router.stack, found);
  return found;
};

const documentedOperations = (): Set<string> => {
  const spec = parseYaml(fs.readFileSync(SPEC_PATH, "utf-8")) as {
    paths?: Record<string, Record<string, unknown>>;
  };
  const found = new Set<string>();
  for (const [specPath, item] of Object.entries(spec.paths ?? {}))
    for (const method of Object.keys(item))
      if (HTTP_METHODS.includes(method)) found.add(`${method.toUpperCase()} ${specPath}`);
  return found;
};

const sorted = (values: Iterable<string>): string[] => [...values].sort();

describe("openapi.yaml covers every route", () => {
  const served = servedRoutes();
  const documented = documentedOperations();

  it("documents every served route (or lists it in UNDOCUMENTED)", () => {
    const missing = sorted(
      [...served].filter((r) => !documented.has(r) && !UNDOCUMENTED.has(r) && !DOCS_ROUTES.has(r)),
    );
    expect(missing).toEqual([]);
  });

  it("documents no operation that is not served", () => {
    const stale = sorted([...documented].filter((r) => !served.has(r)));
    expect(stale).toEqual([]);
  });

  it("lists in UNDOCUMENTED only routes that are served and not documented", () => {
    const obsolete = sorted([...UNDOCUMENTED].filter((r) => !served.has(r) || documented.has(r)));
    expect(obsolete).toEqual([]);
  });
});
