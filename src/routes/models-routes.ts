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
 * *******************************   MODELS ROUTES   **********************************
 * ************************************************************************************
 *
 * Provides an API for managing 3D models and simulation files for Gazebo and Xdyn.
 *
 * Features:
 * - Lists available models stored in the system directory.
 * - Deletes a model folder and its contents.
 * - Creates a new model with:
 *    - Gazebo SDF file including STL mesh, sensors, and image.
 *    - Xdyn YAML file with hydrodynamic properties, propellers, and control surfaces.
 * - Supports parsing matrices and vectors for Xdyn hydrodynamic configuration.
 *
 * Endpoints:
 * - GET    /models           -> List all available models.
 * - GET    /defaults         -> Sensor and power provider types with their defaults.
 * - GET    /model/:name/info -> Sensors and power providers defined in a model's SDF.
 * - POST   /model            -> Create a new model (SDF + Xdyn YAML).
 * - DELETE /model/:name      -> Delete an existing model by name (also
 *                               DELETE /model?name=, as earlier frontends sent).
 *
 * Notes:
 * - Uses synchronous and asynchronous file operations.
 * - Ensures folders exist before writing model files.
 * - Validates required fields in request body.
 *
 */

import fs from "fs";
import path from "path";
import { Router, Response } from "express";
import { pathExists } from "../files";
import { badRequest, handle, HttpError, notFound } from "../http";
import { modelsPath, errorMessage } from "../utils";
import { SDF } from "../models/sdf";
import {
  XdynYaml,
  Wave,
  Propeller,
  ControlSurface,
  PropellerWithRudder,
} from "../models/xdyn-yaml";
import { Vector3 } from "../interfaces/geometry";
import { Sensor } from "../interfaces/sensor";
import { loadDefaults } from "../models/defaults";
import { parseModelSdf } from "../models/sdf-parser";

const router = Router();

// ─── Request Types ───────────────────────────────────────────

export interface CreateModelRequestBody {
  modelName: string;
  /** Unused: the STL and the image come afterwards through POST /upload, and
   * the SDF always points to model://<modelName>/<modelName>.stl. */
  image?: string;
  stl?: string;
  sensors?: Sensor[];
  xdyn?: {
    name: string;
    wave: Wave;
    meshDir: string;
    bodyFrameRelativeToMeshFrame: Vector3;
    hydroForcesCalcPoint: Vector3;
    centerOfInertia: Vector3;
    inertiaMatrixAtBuoyancy: string | number[][];
    addedMass: string | number[][];
    linearDamping: string | number[][];
    quadraticDamping: string | number[][];
    resistanceCurveSpeed: string | number[];
    resistanceCurveResistance: string | number[];
    propellers: Propeller[];
    rudders: ControlSurface[];
    propellerWithRudders: PropellerWithRudder[];
  };
}

// ─── Validation ──────────────────────────────────────────────

const validateCreateModelRequest = (body: CreateModelRequestBody): void => {
  if (!body.modelName || typeof body.modelName !== "string")
    throw badRequest("Missing or invalid field: modelName");
  if (body.xdyn && !body.xdyn.name) throw badRequest("Missing field: xdyn.name");
};

// ─── Helpers ─────────────────────────────────────────────────

/** Matrices and curves come either as arrays or as JSON text typed into the form. */
const parseIfText = <T>(input: string | T): T =>
  typeof input === "string" ? (JSON.parse(input) as T) : input;

/** The model's folder, or null when `name` would not be directly inside the models folder. */
const resolveModelPath = (name: unknown): string | null => {
  if (!name || typeof name !== "string") return null;
  const root = path.resolve(modelsPath);
  const resolved = path.resolve(root, name);
  return path.dirname(resolved) === root ? resolved : null;
};

const buildSdfFile = (modelName: string, sensors: Sensor[] = []): string => {
  const sdf = new SDF();
  sdf.name = modelName;
  sdf.sensors = sensors;
  return sdf.createSdfFile();
};

const buildXdynFile = (xdyn: NonNullable<CreateModelRequestBody["xdyn"]>): string => {
  const yaml = new XdynYaml();

  yaml.name = xdyn.name;
  yaml.wave = xdyn.wave;
  yaml.bodyFrameRelativeToMeshFrame = xdyn.bodyFrameRelativeToMeshFrame;
  yaml.hydroForcesCalcPoint = xdyn.hydroForcesCalcPoint;
  yaml.centerOfInertia = xdyn.centerOfInertia;
  yaml.inertiaMatrixAtBuoyancy = parseIfText(xdyn.inertiaMatrixAtBuoyancy);
  yaml.addedMass = parseIfText(xdyn.addedMass);
  yaml.linearDamping = parseIfText(xdyn.linearDamping);
  yaml.quadraticDamping = parseIfText(xdyn.quadraticDamping);
  yaml.resistanceCurveSpeed = parseIfText(xdyn.resistanceCurveSpeed);
  yaml.resistanceCurveResistance = parseIfText(xdyn.resistanceCurveResistance);
  yaml.propellers = xdyn.propellers;
  yaml.controlSurfaces = xdyn.rudders;
  yaml.propellerWithRudders = xdyn.propellerWithRudders;

  return yaml.createYaml();
};

// ─── Routes ──────────────────────────────────────────────────

/**
 * GET /models
 * Lists all model directories.
 */
router.get(
  "/models",
  handle("listing models", async (_req, res) => {
    const entries = await fs.promises
      .readdir(modelsPath, { withFileTypes: true })
      .catch((err: unknown) => {
        throw new HttpError(500, "Error reading models directory", {
          details: errorMessage(err),
          cause: err,
        });
      });
    const models = entries.filter((e) => e.isDirectory()).map((e) => e.name);
    res.json({ success: true, count: models.length, models });
  }),
);

/**
 * GET /model/:name
 * Gets info about a specific model.
 */
router.get(
  "/model/:name",
  handle("reading model", async (req, res) => {
    const { name } = req.params;
    const modelPath = resolveModelPath(name);
    if (!modelPath) throw badRequest("Invalid model name");
    if (!(await pathExists(modelPath))) throw notFound(`Model '${name}' not found`);

    const files = await fs.promises.readdir(modelPath);
    res.json({ success: true, model: name, files });
  }),
);

/**
 * POST /model
 * Creates a new model (SDF + optionally Xdyn YAML).
 */
router.post(
  "/model",
  handle("creating model", async (req, res) => {
    const body = req.body as CreateModelRequestBody;
    validateCreateModelRequest(body);

    const { modelName, sensors, xdyn } = body;
    const folderPath = resolveModelPath(modelName);
    if (!folderPath) throw badRequest("Invalid field: modelName");

    await fs.promises.mkdir(folderPath, { recursive: true });

    const sdfContent = buildSdfFile(modelName, sensors);
    await fs.promises.writeFile(path.join(folderPath, "model.sdf"), sdfContent, "utf-8");

    if (xdyn) {
      const xdynContent = buildXdynFile(xdyn);
      await fs.promises.writeFile(path.join(folderPath, "xdyn.yml"), xdynContent, "utf-8");
    }

    res.status(201).json({
      success: true,
      message: `Model '${modelName}' created successfully`,
    });
  }),
);

/**
 * GET /defaults
 * Sensor and power provider types with their defaults (lotusim_defaults.yaml).
 */
router.get(
  "/defaults",
  handle("reading the defaults", (_req, res) => {
    res.json({ success: true, ...loadDefaults() });
  }),
);

/**
 * GET /model/:name/info
 * Sensors and power providers defined in the model's SDF.
 */
router.get(
  "/model/:name/info",
  handle("reading model info", async (req, res) => {
    const { name } = req.params;
    if (!resolveModelPath(name)) throw badRequest("Invalid model name");

    const info = await parseModelSdf(name);
    res.json({
      success: true,
      sensors: info.sensors.map((s) => ({
        name: s.name,
        type: s.gzType ?? s.type,
        details: s.details,
      })),
      powerProviders: info.powerDevices,
    });
  }),
);

/**
 * DELETE /model/:name (or DELETE /model?name=)
 * Deletes a model by name.
 */
const deleteModel = async (name: unknown, res: Response): Promise<void> => {
  const modelPath = resolveModelPath(name);
  if (!modelPath) throw badRequest("Missing or invalid model name");
  if (!(await pathExists(modelPath))) throw notFound(`Model '${name}' not found`);

  await fs.promises.rm(modelPath, { recursive: true, force: true });

  res.status(200).json({
    success: true,
    message: `Model '${name}' deleted successfully`,
  });
};

router.delete(
  "/model/:name",
  handle("deleting model", (req, res) => deleteModel(req.params.name, res)),
);
router.delete(
  "/model",
  handle("deleting model", (req, res) => deleteModel(req.query.name, res)),
);

export default router;
