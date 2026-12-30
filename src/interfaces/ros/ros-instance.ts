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
import * as rclnodejs from "rclnodejs";
import yaml from "yaml";
import { sensorEntriesFromSdfString, SensorEntry } from "../../models/effective-sensors";
import { scenarioFileName, scenarioFilePath } from "../../scenarios/scenarios-store";
import { quaternionToGpsHeading } from "../../utils";
import { GeoPoint, VesselPosition } from "../geometry";
import { SrvString, Trigger } from "./messages";
import type { MASCmdArrayGoal, MASCmdGoal, PowerStatusRos, VesselPositionArray } from "./messages";
import { PowerProviderStatus, VesselPowerStatus } from "./types";

/** power status of the vessel */
const powerStatusTopic = (vesselName: string) => `/lotusim/${vesselName}/power_status`;

/** Answers an occupancy map request for one instance, through response.send(). */
type OccupancyMapHandler = (instanceName: string, request: any, response: any) => void;

/**
 * Manages the ROS2 action clients, vessel-position subscription and occupancy map service
 * of one simulation instance.
 */
export class RosInstance {
  readonly #instanceName: string;
  readonly #node: rclnodejs.Node;
  readonly #vesselPositionMap: Map<string, VesselPosition> = new Map();
  #runningScenario: string | null = null;
  readonly #poseSub: rclnodejs.Subscription;
  readonly #masCmdClient: rclnodejs.ActionClient<"lotusim_msgs/action/MASCmd">;
  readonly #masArrayCmdClient: rclnodejs.ActionClient<"lotusim_msgs/action/MASCmdArray">;
  readonly #scenarioLaunchClient: rclnodejs.Client<"lotusim_msgs/srv/String">;
  readonly #scenarioStopClient: rclnodejs.Client<"std_srvs/srv/Trigger">;
  readonly #occupancyMapService: Parameters<rclnodejs.Node["destroyService"]>[0];
  readonly #vesselModelMap: Map<string, string> = new Map();
  readonly #vesselSensors: Map<string, SensorEntry[]> = new Map();
  readonly #powerStatusMap: Map<string, VesselPowerStatus> = new Map();
  readonly #powerSubs: Map<string, rclnodejs.Subscription> = new Map();

  constructor(node: rclnodejs.Node, instanceName: string, onOccupancyMap: OccupancyMapHandler) {
    this.#instanceName = instanceName;
    this.#node = node;

    this.#masCmdClient = new rclnodejs.ActionClient(
      node,
      "lotusim_msgs/action/MASCmd",
      `${instanceName}/mas_cmd`,
    );
    this.#masArrayCmdClient = new rclnodejs.ActionClient(
      node,
      "lotusim_msgs/action/MASCmdArray",
      `${instanceName}/mas_cmd_array`,
    );
    this.#poseSub = node.createSubscription(
      "lotusim_msgs/msg/VesselPositionArray",
      `${instanceName}/poses`,
      this.#poseSubCB.bind(this),
    );
    this.#scenarioLaunchClient = node.createClient(
      "lotusim_msgs/srv/String",
      `${instanceName}/launch_scenario`,
    );
    this.#scenarioStopClient = node.createClient(
      "std_srvs/srv/Trigger",
      `${instanceName}/stop_scenario`,
    );
    this.#occupancyMapService = node.createService(
      "lotusim_msgs/srv/GetMap",
      `${instanceName}/occupancy_map`,
      // Returns nothing: rclnodejs sends a callback's return value at once.
      (request: any, response: any) => {
        onOccupancyMap(instanceName, request, response);
      },
    );
  }

  get node(): rclnodejs.Node {
    return this.#node;
  }

  get instanceName(): string {
    return this.#instanceName;
  }

  get runningScenario(): string | null {
    return this.#runningScenario;
  }

  get vesselPositionMap(): Map<string, VesselPosition> {
    return this.#vesselPositionMap;
  }

  getVesselPosition(vesselName: string): VesselPosition | null {
    return this.#vesselPositionMap.get(vesselName) ?? null;
  }

  getVesselModel(vesselName: string): string | null {
    return this.#vesselModelMap.get(vesselName) ?? null;
  }

  /** The sensors the scenario or the create command gives the vessel, on top of its model's. */
  getVesselSensorEntries(vesselName: string): SensorEntry[] {
    return this.#vesselSensors.get(vesselName) ?? [];
  }

  getPowerStatusMap(): Map<string, VesselPowerStatus> {
    return this.#powerStatusMap;
  }

  destroy(): void {
    this.#node.destroySubscription(this.#poseSub);
    this.#node.destroyService(this.#occupancyMapService);
    this.#powerSubs.forEach((sub) => this.#node.destroySubscription(sub));
    this.#powerSubs.clear();
    this.#masCmdClient.destroy();
    this.#masArrayCmdClient.destroy();
  }

  // ─── Private ───────────────────────────────────────────────

  #poseSubCB(msg: VesselPositionArray | Buffer): void {
    let vesselPositionArray: VesselPositionArray;

    if (Buffer.isBuffer(msg)) {
      try {
        vesselPositionArray = JSON.parse(msg.toString()) as VesselPositionArray;
      } catch {
        console.error("Failed to parse incoming vessel position message.");
        return;
      }
    } else {
      vesselPositionArray = msg;
    }

    this.#vesselPositionMap.clear();

    for (const vesselPosition of vesselPositionArray.vessels) {
      const {
        vessel_name: vesselName,
        model_name: modelName,
        geo_point: geoPoint,
        pose,
      } = vesselPosition;

      if (
        !geoPoint ||
        typeof geoPoint.latitude !== "number" ||
        typeof geoPoint.longitude !== "number" ||
        typeof geoPoint.altitude !== "number"
      ) {
        console.warn(`Invalid geoPoint data for vessel: ${vesselName}`);
        continue;
      }

      if (modelName) {
        this.#vesselModelMap.set(vesselName, modelName);
      }

      this.#subscribeToPowerStatus(vesselName);

      const point = new GeoPoint(geoPoint.latitude, geoPoint.longitude, geoPoint.altitude);

      const o = pose?.orientation;
      let heading: number | undefined;
      if (
        o &&
        typeof o.x === "number" &&
        typeof o.y === "number" &&
        typeof o.z === "number" &&
        typeof o.w === "number"
      ) {
        heading = quaternionToGpsHeading(o.x, o.y, o.z, o.w);
      } else {
        console.warn(`Invalid orientation data for vessel: ${vesselName}`);
      }

      const position: VesselPosition = {
        vesselName,
        geoPoint: point,
        pose: pose,
        heading: heading,
      };

      this.#vesselPositionMap.set(vesselName, position);
    }
  }

  async #sendGoal(client: rclnodejs.ActionClient<any>, goal: unknown): Promise<boolean> {
    await client.waitForServer();
    try {
      const goalHandle = await client.sendGoal(goal);
      if (!goalHandle.isAccepted()) {
        console.warn("Goal rejected by the action server.");
        return false;
      }
      const result = await goalHandle.getResult();
      if (goalHandle.isSucceeded()) {
        console.info(`Goal succeeded: ${JSON.stringify(result.result)}`);
        return true;
      }
      console.warn("Goal did not succeed.");
      return false;
    } catch (err) {
      console.error(`Error during action execution: ${err}`);
      return false;
    }
  }

  #subscribeToPowerStatus(vesselName: string): void {
    if (this.#powerSubs.has(vesselName)) return;
    const sub = this.#node.createSubscription(
      "lotusim_msgs/msg/PowerStatus",
      powerStatusTopic(vesselName),
      (msg: PowerStatusRos) => this.#powerStatusCB(vesselName, msg),
    );
    this.#powerSubs.set(vesselName, sub);
  }

  #unsubscribeFromPowerStatus(vesselName: string): void {
    const sub = this.#powerSubs.get(vesselName);
    if (sub) {
      this.#node.destroySubscription(sub);
      this.#powerSubs.delete(vesselName);
    }
    this.#powerStatusMap.delete(vesselName);
  }

  #powerStatusCB(vesselName: string, msg: PowerStatusRos): void {
    const providers: PowerProviderStatus[] = (msg.providers_name ?? []).map(
      (name: string, i: number) => ({
        name,
        type: msg.providers_type?.[i] ?? "unknown",
        soc: msg.providers_soc?.[i] ?? 0,
        voltage: msg.providers_voltage?.[i] ?? 0,
      }),
    );
    this.#powerStatusMap.set(vesselName, {
      vesselName,
      activeProvider: msg.active_provider,
      providers,
    });
  }

  #handleCmdSideEffects(cmd: {
    cmd_type: number;
    vessel_name?: string;
    model_name?: string;
    sdf_string?: string;
  }): void {
    const vesselName = cmd.vessel_name;
    if (!vesselName) return;

    if (cmd.cmd_type === 0) {
      // CREATE
      if (cmd.model_name) this.#vesselModelMap.set(vesselName, cmd.model_name);
      this.#subscribeToPowerStatus(vesselName);
      this.#vesselSensors.set(vesselName, sensorEntriesFromSdfString(cmd.sdf_string));
    } else if (cmd.cmd_type === 1) {
      // DELETE
      this.#vesselModelMap.delete(vesselName);
      this.#unsubscribeFromPowerStatus(vesselName);
      this.#vesselSensors.delete(vesselName);
    }
  }

  /**
   * Sends a single MAS command (create, delete, or move) to the action server.
   */
  async sendMASCmd(masCmd: MASCmdGoal): Promise<boolean> {
    const ok = await this.#sendGoal(this.#masCmdClient, masCmd);
    if (ok) this.#handleCmdSideEffects(masCmd.cmd);
    return ok;
  }

  /**
   * Sends an array of MAS commands to the action server.
   */
  async sendMASCmdArray(masCmdArray: MASCmdArrayGoal): Promise<boolean> {
    const ok = await this.#sendGoal(this.#masArrayCmdClient, masCmdArray);
    if (ok) masCmdArray.cmd.forEach((c: any) => this.#handleCmdSideEffects(c));
    return ok;
  }

  /** Removes every vessel, by stopping the running scenario. */
  async removeAllVessels(): Promise<boolean> {
    return this.stopScenario();
  }

  async launchScenario(scenario_name: string): Promise<{ success: boolean; message: string }> {
    const request = new SrvString.Request();
    request.data = scenario_name;

    return new Promise((resolve) => {
      this.#scenarioLaunchClient.sendRequest(request, async (response: any) => {
        if (response.success) {
          this.#runningScenario = scenario_name;
          await this.#recordScenarioSensors(scenario_name);
          console.log(`[${this.#instanceName}] Scenario launched: ${response.message}`);
        } else {
          console.error(`[${this.#instanceName}] Launch failed: ${response.message}`);
        }
        resolve({ success: response.success, message: response.message ?? "" });
      });
    });
  }

  async #recordScenarioSensors(scenarioName: string): Promise<void> {
    try {
      const filePath = scenarioFilePath(scenarioFileName(scenarioName));
      const data = yaml.parse(await fs.promises.readFile(filePath, "utf-8"));
      for (const [agentName, agent] of Object.entries<any>(data?.agents ?? {})) {
        this.#vesselSensors.set(agentName, Array.isArray(agent?.sensors) ? agent.sensors : []);
      }
    } catch (err) {
      console.warn(
        `[${this.#instanceName}] Could not read the sensors of '${scenarioName}':`,
        err,
      );
    }
  }

  async stopScenario(): Promise<boolean> {
    const request = new Trigger.Request();

    return new Promise((resolve) => {
      this.#scenarioStopClient.sendRequest(request, (response: any) => {
        if (response.success) {
          this.#runningScenario = null;
          this.#vesselSensors.clear();
          console.log(`[${this.#instanceName}] Scenario stopped: ${response.message}`);
        } else {
          console.error(`[${this.#instanceName}] Stop failed: ${response.message}`);
        }
        resolve(response.success);
      });
    });
  }
}
