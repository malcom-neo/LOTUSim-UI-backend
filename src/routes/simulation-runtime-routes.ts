/**
 * ************************************************************************************
 * *******************************   GAZEBO ROS API ROUTER   **************************
 * ************************************************************************************
 *
 * Express router for managing a running Lotusim simulation instances vessels via ROS.
 *
 * Routes:
 * - GET    /instance/:instance/vessels       : Get all vessels in an instance.
 * - POST   /instance/:instance/vessels       : Send MAS commands to multiple vessels.
 * - POST   /instance/:instance/vessel        : Send a MAS command to a single vessel.
 * - DELETE /instance/:instance/vessels       : Delete all vessels in an instance.
 * - GET    /instance/:instance/vessel?name=  : Get the position of a specific vessel.
 * - POST   /instance/:instance/start-scenario   : Launch a saved scenario.
 * - POST   /instance/:instance/stop-scenario    : Stop the running scenario.
 * - GET    /instance/:instance/running-scenario : Get the name of the running scenario.
 */

import { Router } from "express";
import { badRequest, handle, notFound } from "../http";
import { MASCmdRequest, MASCmdArrayRequest, rosInstances } from "../interfaces/ros";
import { readScenario, scenarioFileName } from "../scenarios/scenarios-store";
import { isPlainFileName } from "../utils";

/**
 * Where the scenario takes place, or undefined when its file cannot be read: the scenario
 * has been launched by then, so that is no reason to fail the request.
 */
const readReferencePosition = async (scenarioName: string) => {
  try {
    const scenario = await readScenario(scenarioFileName(scenarioName));
    if (!scenario) throw new Error(`Scenario '${scenarioName}' not found`);
    const { latitude, longitude, altitude } = scenario.referencePosition;
    return { latitude, longitude, altitude };
  } catch (err) {
    console.warn("Could not read scenario file for referencePosition:", err);
    return undefined;
  }
};

const router = Router();

// ─── Vessels ─────────────────────────────────────────────────

router.get(
  "/instance/:instance/vessels",
  handle("listing vessels", (req, res) => {
    const { instance } = req.params;
    const vessels = rosInstances.getInstancevesselPositionMap(instance);
    if (!vessels) throw notFound(`Instance '${instance}' not found.`);
    res.status(200).json({ success: true, vessels: Array.from(vessels.values()) });
  }),
);

router.get(
  "/instance/:instance/vessel",
  handle("reading vessel", (req, res) => {
    const { instance } = req.params;
    const { name } = req.query as { name?: string };
    if (!name) throw badRequest("Query parameter 'name' is required.");

    const vessel = rosInstances.getVesselPosition(instance, name);
    if (!vessel) throw notFound(`Vessel '${name}' not found in instance '${instance}'.`);
    res.status(200).json({ success: true, vessel });
  }),
);

router.post(
  "/instance/:instance/vessel",
  handle("sending MAS command", async (req, res) => {
    const ok = await rosInstances.sendMASCmd(req.params.instance, req.body as MASCmdRequest);
    if (!ok) throw badRequest("MAS command rejected.");
    res.status(200).json({ success: true, message: "MAS command accepted." });
  }),
);

router.post(
  "/instance/:instance/vessels",
  handle("sending MAS command array", async (req, res) => {
    const { cmd } = req.body as MASCmdArrayRequest;
    const ok = await rosInstances.sendMASCmdArray(req.params.instance, cmd);
    if (!ok) throw badRequest("MAS command array rejected.");
    res.status(200).json({ success: true, message: "MAS command array accepted." });
  }),
);

router.delete(
  "/instance/:instance/vessels",
  handle("clearing vessels", (req, res) => {
    rosInstances.clearVessels(req.params.instance);
    res.status(200).json({ success: true, message: "All vessels cleared." });
  }),
);

// ─── Scenario ────────────────────────────────────────────────

router.post(
  "/instance/:instance/start-scenario",
  handle("starting scenario", async (req, res) => {
    const { scenario_name } = req.body;
    if (!scenario_name) throw badRequest("scenario_name is required.");
    if (!isPlainFileName(scenario_name)) throw badRequest("Invalid scenario_name.");

    const { success, message } = await rosInstances.launchScenario(
      req.params.instance,
      scenario_name,
    );
    if (!success) throw badRequest(message);

    // JSON leaves the position out when it is undefined.
    const referencePosition = await readReferencePosition(scenario_name);
    res.status(200).json({ success: true, message, referencePosition });
  }),
);

router.post(
  "/instance/:instance/stop-scenario",
  handle("stopping scenario", async (req, res) => {
    const ok = await rosInstances.stopScenario(req.params.instance);
    if (!ok) throw badRequest("Scenario stop request rejected.");
    res.status(200).json({ success: true, message: "Scenario stop request accepted." });
  }),
);

router.get(
  "/instance/:instance/running-scenario",
  handle("reading running scenario", (req, res) => {
    const { instance } = req.params;
    const scenario = rosInstances.getRunningScenario(instance);
    if (scenario === undefined) throw notFound(`Instance '${instance}' not found.`);
    res.status(200).json({
      success: true,
      running: scenario !== null,
      scenario_name: scenario,
    });
  }),
);

export default router;
