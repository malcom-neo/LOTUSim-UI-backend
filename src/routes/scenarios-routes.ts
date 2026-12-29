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
 * *******************************   SCENARIOS Routes  ********************************
 * ************************************************************************************
 *
 * Provides an API for managing simulation scenarios.
 *
 * Features:
 * - Lists all available scenarios.
 * - Creates a new scenario.
 * - Deletes an existing scenario by name.
 *
 * Endpoints:
 * - GET    /scenarios           -> List all scenarios.
 * - GET    /scenario/:file_name -> Get a specific scenario.
 * - POST   /scenario            -> Create a new scenario.
 * - PUT    /scenario/:file_name -> Update an existing scenario.
 * - DELETE /scenario/:file_name -> Delete a scenario by name.
 *
 */

import { Router, Request } from "express";
import { badRequest, handle, HttpError, notFound } from "../http";
import {
  ScenarioRequest,
  toScenario,
  validateScenarioRequest,
} from "../scenarios/scenario-request";
import {
  deleteScenario,
  listScenarioFiles,
  readScenario,
  scenarioFileName,
  scenarioFilePath,
  writeScenario,
} from "../scenarios/scenarios-store";
import { isPlainFileName } from "../utils";

/** The scenario file the path names. */
const requestedFileName = (req: Request): string => {
  const { file_name } = req.params;
  if (!isPlainFileName(file_name)) throw badRequest("Invalid scenario name");
  return scenarioFileName(file_name);
};

// ─── Routes ──────────────────────────────────────────────────

const router = Router();

/**
 * GET /scenarios
 * Lists all scenario YAML files in the scenarios directory
 */
router.get(
  "/scenarios",
  handle("listing scenarios", async (_req, res) => {
    const scenarios = await listScenarioFiles().catch((err: unknown) => {
      throw new HttpError(500, "Error reading scenarios directory", { cause: err });
    });
    res.json({ success: true, count: scenarios.length, scenarios });
  }),
);

/**
 * GET /scenario/:file_name
 * Gets the contents and info of a specific scenario file
 */
router.get(
  "/scenario/:file_name",
  handle("reading scenario", async (req, res) => {
    const fileName = requestedFileName(req);
    const scenario = await readScenario(fileName);
    if (!scenario) throw notFound(`Scenario '${fileName}' not found`);

    res.status(200).json({
      success: true,
      file_name: fileName,
      file_path: scenarioFilePath(fileName),
      data: scenario.toObject(),
    });
  }),
);

/**
 * POST /scenario
 * Creates a new scenario YAML file
 */
router.post(
  "/scenario",
  handle("creating scenario", async (req, res) => {
    const body = req.body as ScenarioRequest;
    validateScenarioRequest(body);
    if (!isPlainFileName(body.name)) throw badRequest("Invalid field: name");

    const fileName = `${body.name}.yaml`;
    const scenario = toScenario(body);
    await writeScenario(fileName, scenario);

    res.status(201).json({
      success: true,
      message: "Scenario created successfully",
      scenario_id: fileName,
      file_path: scenarioFilePath(fileName),
      data: scenario.toObject(),
    });
  }),
);

/**
 * PUT /scenario/:file_name
 * Updates an existing scenario file
 */
router.put(
  "/scenario/:file_name",
  handle("updating scenario", async (req, res) => {
    const fileName = requestedFileName(req);
    const body = req.body as ScenarioRequest;
    validateScenarioRequest(body);

    const scenario = toScenario(body);
    await writeScenario(fileName, scenario);

    res.status(200).json({
      success: true,
      message: "Scenario updated successfully",
      scenario_id: fileName.replace(/\.(yaml|yml)$/, ""),
      file_path: scenarioFilePath(fileName),
      data: scenario.toObject(),
    });
  }),
);

/**
 * DELETE /scenario/:file_name
 * Deletes a scenario file by name
 */
router.delete(
  "/scenario/:file_name",
  handle("deleting scenario", async (req, res) => {
    const fileName = requestedFileName(req);
    if (!(await deleteScenario(fileName))) throw notFound(`Scenario '${fileName}' not found`);
    res.status(200).json({
      success: true,
      message: `Scenario '${fileName}' deleted successfully`,
    });
  }),
);

export default router;
