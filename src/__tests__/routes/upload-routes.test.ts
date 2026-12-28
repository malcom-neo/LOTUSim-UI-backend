/*
 * Copyright (c) 2025 Naval Group
 *
 * This program and the accompanying materials are made available under the
 * terms of the Eclipse Public License 2.0 which is available at
 * https://www.eclipse.org/legal/epl-2.0.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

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
  const dir = nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), "lotusim-upload-test-"));
  return { ...jest.requireActual("../../utils"), modelsPath: nodePath.join(dir, "models") };
});

import { modelsPath } from "../../utils";
import uploadRouter from "../../routes/upload-routes";

const app = express();
app.use("/", uploadRouter);

const root = path.dirname(modelsPath);

beforeEach(() => fs.mkdirSync(modelsPath, { recursive: true }));
afterEach(() => fs.rmSync(modelsPath, { recursive: true, force: true }));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe("POST /upload", () => {
  it("saves the mesh and the preview under their final names", async () => {
    const res = await request(app)
      .post("/upload")
      .field("modelName", "ship")
      .attach("stlFile", Buffer.from("mesh"), "anything.stl")
      .attach("image", Buffer.from("picture"), "photo.png");
    expect(res.status).toBe(200);
    expect(res).toSatisfyApiSpec();
    expect(fs.readdirSync(modelsPath)).toEqual(["ship"]);
    expect(fs.readdirSync(path.join(modelsPath, "ship")).sort()).toEqual(["preview", "ship.stl"]);
  });

  it.each([
    ["modelName is a path", "../escaped", "stlFile"],
    ["a field name is a path", "ship", "../../escaped"],
    ["modelName is empty", "", "stlFile"],
  ])("returns 400 and keeps no file when %s", async (_case, modelName, field) => {
    const res = await request(app)
      .post("/upload")
      .field("modelName", modelName)
      .attach(field, Buffer.from("x"), "file.stl");
    expect(res.status).toBe(400);
    expect(res).toSatisfyApiSpec();
    expect(fs.readdirSync(root)).toEqual(["models"]);
    expect(fs.readdirSync(modelsPath)).toEqual([]);
  });
});
