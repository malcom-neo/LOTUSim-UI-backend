/*
 * Copyright (c) 2026 Naval Group
 *
 * This program and the accompanying materials are made available under the
 * terms of the Eclipse Public License 2.0 which is available at
 * https://www.eclipse.org/legal/epl-2.0.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

/** GET /defaults and GET /model/:name/info, on real files. */

import fs from "fs";
import path from "path";
import request from "supertest";
import express from "express";
import "../openapi/spec";

jest.mock("../../utils", () => {
  // Inside the factory: jest.mock runs before this file's other statements.
  const os = require("os") as typeof import("os");
  const nodePath = require("path") as typeof import("path");
  const nodeFs = require("fs") as typeof import("fs");
  const root = nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), "lotusim-equipment-test-"));
  return {
    ...jest.requireActual("../../utils"),
    modelsPath: root,
    defaultsPath: nodePath.join(root, "lotusim_defaults.yaml"),
  };
});

import { defaultsPath, modelsPath } from "../../utils";
import modelsRouter from "../../routes/models-routes";

const app = express();
app.use("/", modelsRouter);

afterAll(() => {
  fs.rmSync(modelsPath, { recursive: true, force: true });
});

it("serves the defaults", async () => {
  fs.writeFileSync(
    defaultsPath,
    `sensor_power: { nominal_w: 4, priority: 3 }
sensors:
  imu:
    label: IMU
    update_rate: 100
    params: [{ key: saturation, default: 3000 }]
    noise: [{ key: rate, mean: 0, stddev: 0.1 }]
power_providers:
  simple_battery: { label: Battery, params: [{ key: capacity, label: Capacity, default: 10 }] }
`,
  );
  const res = await request(app).get("/defaults");
  expect(res.status).toBe(200);
  expect(res.body.sensors[0]).toMatchObject({ type: "imu", defaultUpdateRate: 100 });
  expect(res.body.powerProviders[0].type).toBe("simple_battery");
  expect(res).toSatisfyApiSpec();
});

it("lists a model's equipment", async () => {
  fs.mkdirSync(path.join(modelsPath, "ship"));
  fs.writeFileSync(
    path.join(modelsPath, "ship", "model.sdf"),
    `<sdf version="1.9"><model name="ship">
      <link name="base"><sensor name="imu1" type="imu"><update_rate>50</update_rate></sensor></link>
      <lotusim_power><name>battery1</name><type>simple_battery</type></lotusim_power>
    </model></sdf>`,
  );
  const res = await request(app).get("/model/ship/info");
  expect(res.status).toBe(200);
  expect(res.body.sensors).toEqual([
    { name: "imu1", type: "imu", details: { update_rate: "50" } },
  ]);
  expect(res.body.powerProviders).toMatchObject([{ name: "battery1", type: "simple_battery" }]);
  expect(res).toSatisfyApiSpec();
});

it("refuses a name outside the models folder", async () => {
  const res = await request(app).get("/model/..%2Fship/info");
  expect(res.status).toBe(400);
  expect(res).toSatisfyApiSpec();
});
