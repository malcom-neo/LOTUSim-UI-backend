/*
 * Copyright (c) 2025 Naval Group
 *
 * This program and the accompanying materials are made available under the
 * terms of the Eclipse Public License 2.0 which is available at
 * https://www.eclipse.org/legal/epl-2.0.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

import * as rclnodejs from "rclnodejs";
import { effectiveSensors } from "../../models/effective-sensors";
import { parseModelSdf, SensorInfo } from "../../models/sdf-parser";
import { VesselPosition } from "../geometry";
import { toMASCmdArrayGoal, toMASCmdGoal } from "./mas-commands";
import { OccupancyMapServer } from "./occupancy-map";
import { RosInstance } from "./ros-instance";
import { DiagnosticArray, DiagnosticLog, MASCmdRequest, VesselPowerStatus } from "./types";

/**
 * Centralized manager for multiple RosInstance objects.
 */
export class ROSInstances {
  readonly #instanceMap: Map<string, RosInstance> = new Map();
  readonly #node: rclnodejs.Node;
  readonly #logSub: rclnodejs.Subscription;
  readonly #occupancyMap: OccupancyMapServer;

  constructor() {
    if (rclnodejs.isShutdown()) {
      rclnodejs.init();
    }
    this.#node = new rclnodejs.Node("UserInterfaceNode");
    this.#logSub = this.#node.createSubscription(
      "diagnostic_msgs/msg/DiagnosticArray",
      "/diagnostics",
      this.#diagnosticsCB.bind(this),
    );
    this.#occupancyMap = new OccupancyMapServer(this.#node);
    this.startNode();
  }

  /** Starts spinning the ROS2 node. */
  async startNode(): Promise<void> {
    console.log("Starting ROS node...");
    if (rclnodejs.isShutdown()) {
      await rclnodejs.init();
    }
    this.#node.spin();
    this.#startInstanceSync();
  }

  #startInstanceSync(): void {
    const sync = async () => {
      const active = await this.getActiveSimulation();
      for (const name of active) {
        if (!this.#instanceMap.has(name)) {
          console.log(`Auto-adding new instance: ${name}`);
          await this.addInstance(name);
        }
      }
    };
    setInterval(sync, 5000);
  }

  #logCallback?: (log: DiagnosticLog) => void;
  public setLogCallback(callback: (log: DiagnosticLog) => void): void {
    this.#logCallback = callback;
  }

  #diagnosticsCB(msg: DiagnosticArray): void {
    if (!this.#logCallback || !Array.isArray(msg?.status)) return;

    for (const status of msg.status) {
      this.#logCallback({
        stamp: msg.header.stamp,
        status,
      });
    }
  }

  /** Destroys the ROS2 node and all managed instances. */
  stopNode(): void {
    console.log("Stopping ROS node...");
    try {
      this.#instanceMap.forEach((instance) => instance.destroy());
      this.#instanceMap.clear();
      this.#node.destroy();
      console.log("ROS node stopped successfully.");
    } catch (err) {
      console.error("Error during ROS node shutdown:", err);
    }
  }

  async getNamespaces(): Promise<Set<string>> {
    const topics = this.#node.getTopicNamesAndTypes();
    const namespaces = new Set<string>();
    for (const { name } of topics) {
      const parts = name.split("/").filter(Boolean);
      if (parts.length > 1) namespaces.add(parts[0]);
    }
    return namespaces;
  }

  async getActiveSimulation(): Promise<Set<string>> {
    const topics = this.#node.getNodeNamesAndNamespaces();
    const namespaces = new Set<string>();
    for (const { name, namespace } of topics) {
      if (name.includes("mas_node")) {
        namespaces.add(namespace.replace(/\//g, ""));
      }
    }
    return namespaces;
  }

  async getVesselSensors(instance: string, vesselName: string): Promise<SensorInfo[]> {
    const ros = this.#instanceMap.get(instance);
    const modelName = ros?.getVesselModel(vesselName);
    if (!ros || !modelName) return [];
    const { sensors } = await parseModelSdf(modelName);
    return effectiveSensors(sensors, ros.getVesselSensorEntries(vesselName));
  }

  getInstancePowerStatusMap(instance: string): Map<string, VesselPowerStatus> | null {
    return this.#instanceMap.get(instance)?.getPowerStatusMap() ?? null;
  }

  /** Adds a new instance. No-ops if an instance with that name already exists. */
  async addInstance(name: string): Promise<void> {
    if (this.#instanceMap.has(name)) {
      console.warn(`Instance '${name}' already exists.`);
      return;
    }
    const instance = new RosInstance(this.#node, name, (instanceName, request, response) => {
      void this.#occupancyMap.serve(instanceName, request, response);
    });
    this.#instanceMap.set(name, instance);
  }

  /** Removes an instance and cleans up its ROS resources. No-ops if not found. */
  removeInstance(name: string): void {
    const instance = this.#instanceMap.get(name);
    if (!instance) {
      console.warn(`Instance '${name}' does not exist.`);
      return;
    }
    instance.destroy();
    this.#instanceMap.delete(name);
    console.log(`Instance '${name}' removed.`);
  }

  getInstancesMap(): Map<string, RosInstance> {
    return this.#instanceMap;
  }

  getInstanceNames(): string[] {
    return Array.from(this.#instanceMap.keys());
  }

  getInstancevesselPositionMap(instance: string): Map<string, VesselPosition> | null {
    const ros = this.#instanceMap.get(instance);
    if (!ros) {
      console.warn(`Instance '${instance}' not found.`);
      return null;
    }
    return ros.vesselPositionMap;
  }

  getVesselPosition(instance: string, vesselName: string): VesselPosition | null {
    return this.#instanceMap.get(instance)?.getVesselPosition(vesselName) ?? null;
  }

  /** Asks the instance to remove all its vessels, without waiting for the answer. */
  clearVessels(instance: string): void {
    this.#instanceMap.get(instance)?.removeAllVessels();
  }

  /**
   * Sends an array of MAS commands to the given instance.
   */
  async sendMASCmdArray(instance: string, cmds: MASCmdRequest[]): Promise<boolean> {
    const goal = toMASCmdArrayGoal(cmds);
    try {
      return (await this.#instanceMap.get(instance)?.sendMASCmdArray(goal)) ?? false;
    } catch (err) {
      console.error("sendMASCmdArray failed:", err);
      return false;
    }
  }

  /**
   * Sends a single MAS command to the given instance.
   */
  async sendMASCmd(instance: string, cmd: MASCmdRequest): Promise<boolean> {
    const goal = toMASCmdGoal(cmd);
    try {
      return (await this.#instanceMap.get(instance)?.sendMASCmd(goal)) ?? false;
    } catch (err) {
      console.error("sendMASCmd failed:", err);
      return false;
    }
  }

  async launchScenario(
    instance: string,
    scenario_name: string,
  ): Promise<{ success: boolean; message: string }> {
    return (
      this.#instanceMap.get(instance)?.launchScenario(scenario_name) ?? {
        success: false,
        message: `Instance '${instance}' not found.`,
      }
    );
  }

  async stopScenario(instance: string): Promise<boolean> {
    return this.#instanceMap.get(instance)?.stopScenario() ?? false;
  }

  getRunningScenario(instance: string): string | null | undefined {
    return this.#instanceMap.get(instance)?.runningScenario;
  }
}
