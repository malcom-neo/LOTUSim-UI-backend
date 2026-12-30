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
 * Scenarios saved and read back with the real Scenario class, which
 * scenarios-routes.test.ts mocks.
 */

import fs from "fs";
import path from "path";
import yaml from "yaml";
import request from "supertest";
import express from "express";
import "../openapi/spec";

jest.mock("../../utils", () => {
  // Inside the factory: jest.mock runs before this file's other statements.
  const os = require("os") as typeof import("os");
  const nodePath = require("path") as typeof import("path");
  const nodeFs = require("fs") as typeof import("fs");
  return {
    ...jest.requireActual("../../utils"),
    scenariosPath: nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), "lotusim-scenarios-test-")),
  };
});

import { scenariosPath } from "../../utils";
import scenariosRouter from "../../routes/scenarios-routes";

const app = express();
app.use(express.json());
app.use("/", scenariosRouter);

const limits = { linearAccelLimit: 0.8, angularAccelLimit: 0.05, angularVelLimit: 0.1 };

const body = {
  name: "limits",
  version: "1.0",
  timeOfDay: "12:00",
  date: "2024-01-01",
  referencePosition: { latitude: 10, longitude: 20, altitude: 0 },
  agents: {
    vessel1: {
      model: "ship1",
      position: { latitude: 10, longitude: 20, altitude: 0 },
      heading: 90,
      waypointInterface: {
        enabled: true,
        loop: false,
        mode: "waypoints",
        waypoints: [{ lat: 10.1, lng: 20.1 }],
        ...limits,
      },
    },
  },
};

afterAll(() => {
  fs.rmSync(scenariosPath, { recursive: true, force: true });
});

it("keeps the waypoint limits when a scenario is created and read back", async () => {
  const created = await request(app).post("/scenario").send(body);
  expect(created.status).toBe(201);
  expect(created.body.data.agents.vessel1.waypointInterface).toMatchObject(limits);
  expect(created).toSatisfyApiSpec();

  const read = await request(app).get("/scenario/limits");
  expect(read.status).toBe(200);
  expect(read.body.data.agents.vessel1.waypointInterface).toMatchObject(limits);
  expect(read).toSatisfyApiSpec();
});

it("keeps the sensors and power providers when a scenario is created and read back", async () => {
  const equipment = {
    sensors: [{ name: "imu1", type: "imu", update_rate: 50, pose: [0, 0, 1, 0, 0, 0] }],
    powerProviders: [{ name: "battery1", type: "simple_battery", params: { capacity: 10 } }],
  };
  const agents = { vessel1: { ...body.agents.vessel1, ...equipment } };

  const created = await request(app)
    .post("/scenario")
    .send({ ...body, name: "equipment", agents });
  expect(created.status).toBe(201);
  expect(created).toSatisfyApiSpec();

  const read = await request(app).get("/scenario/equipment");
  expect(read.status).toBe(200);
  expect(read.body.data.agents.vessel1).toMatchObject(equipment);
  expect(read).toSatisfyApiSpec();

  // LOTUSim reads the file, under this key.
  const file = fs.readFileSync(path.join(scenariosPath, "equipment.yaml"), "utf-8");
  expect(yaml.parse(file).agents.vessel1.power_providers).toEqual(equipment.powerProviders);
});
