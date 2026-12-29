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
 * *******************************   WEBSOCKET SERVER MODULE   ************************
 * ************************************************************************************
 *
 * Provides a WebSocket server for real-time vessel position updates.
 *
 * Features:
 * - Handles client connections and disconnections.
 * - Identifies clients based on `instance` sent during connection.
 * - Periodically broadcasts vessel position data to each connected client.
 * - Each client receives only the vessels associated with its instance.
 *
 */

import WebSocket from "ws";
import { rosInstances, DiagnosticLog, VesselPowerStatus } from "./ros";
import { VesselPosition } from "./geometry";
import { SensorInfo } from "../models/sdf-parser";
import http from "http";

/** The vessel's sensors, or none when its model cannot be read. */
const readSensors = async (instance: string, vesselName: string): Promise<SensorInfo[]> => {
  try {
    return await rosInstances.getVesselSensors(instance, vesselName);
  } catch (err) {
    console.error(`Failed to get sensors for vessel '${vesselName}':`, err);
    return [];
  }
};

/** What the UI receives about one vessel. */
const describeVessel = async (
  instance: string,
  vesselName: string,
  position: VesselPosition,
  power?: VesselPowerStatus,
) => ({
  vesselName,
  geoPoint: {
    latitude: position.geoPoint?.latitude,
    longitude: position.geoPoint?.longitude,
    altitude: position.geoPoint?.altitude,
  },
  heading: position.heading,
  sensors: await readSensors(instance, vesselName),
  power: power ? { activeProvider: power.activeProvider, providers: power.providers } : null,
});

/**
 * WebSocketServer class for handling real-time vessel position updates.
 *
 * This server manages WebSocket connections and broadcasts vessel position data
 * to connected clients every 2 seconds.
 */
export class WebSocketServer {
  /**
   * The WebSocket server instance.
   */
  private wss: WebSocket.Server;

  /**
   * Maps each connected WebSocket client to a unique identifier (e.g., instance name).
   */
  private clientNameWsMapping: Map<string, WebSocket>;
  private wsClientNameMapping: Map<WebSocket, string>;

  /**
   * Creates a new WebSocket server.
   */
  constructor(server: http.Server) {
    this.wss = new WebSocket.Server({ server });
    this.clientNameWsMapping = new Map<string, WebSocket>();
    this.wsClientNameMapping = new Map<WebSocket, string>();
    console.log(`WebSocket server started.`);
    rosInstances.setLogCallback((log) => {
      this.broadcastLog(log);
    });
  }

  /**
   * Starts the WebSocket server and sets up connection handling.
   *
   * - Listens for new client connections.
   * - Handles incoming messages to identify clients.
   * - Manages client disconnection events.
   * - Broadcasts vessel position data every 2 seconds.
   *
   * @param period: Period between broadcast of vessel position
   */
  public start(period: number): void {
    this.wss.on("connection", (ws: WebSocket) => {
      console.log("A new client connected.");

      ws.on("message", (data: WebSocket.Data) => {
        try {
          const parsed = JSON.parse(data.toString());
          const instanceName = parsed.instance;

          if (typeof instanceName !== "string") {
            ws.send('Error: "instance" field must be a string.');
            return;
          }
          if (!this.clientNameWsMapping.get(instanceName)) {
            console.log(`Client connected with instance: ${instanceName}`);
            this.clientNameWsMapping.set(instanceName, ws);
            this.wsClientNameMapping.set(ws, instanceName);
          }
        } catch (error) {
          console.error("Error parsing client message:", error);
          ws.send("Error: Invalid JSON format.");
        }
      });

      // Handle client disconnection
      ws.on("close", () => {
        console.log("A client disconnected.");

        const clientName = this.wsClientNameMapping.get(ws);
        if (clientName) {
          this.clientNameWsMapping.delete(clientName);
          console.log("Reason for closure:", `${clientName} has left.`);
        } else {
          console.log("Reason for closure: Unknown client disconnected.");
        }
        this.wsClientNameMapping.delete(ws);
      });

      // Handle connection errors
      ws.on("error", (err: Error) => {
        console.error("Client connection error:", err);
      });
    });

    // Periodically broadcast vessel data to all connected clients
    setInterval(() => this.broadcastVesselData(), period);
  }

  /**
   * Broadcasts vessel position data to all connected clients.
   *
   * Each client receives position data for the vessels in the instance they are associated with.
   */
  private async broadcastVesselData(): Promise<void> {
    for (const [clientName, ws] of this.clientNameWsMapping) {
      try {
        const vesselPositionMap = rosInstances.getInstancevesselPositionMap(clientName);

        if (!vesselPositionMap) {
          console.log(`No vessel data found for client: ${clientName}`);
          continue;
        }

        const powerStatusMap = rosInstances.getInstancePowerStatusMap(clientName);
        const jsonArray = await Promise.all(
          Array.from(vesselPositionMap, ([vesselName, position]) =>
            describeVessel(clientName, vesselName, position, powerStatusMap?.get(vesselName)),
          ),
        );

        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(jsonArray, null, 2));
        } else {
          console.log(`websocket close`);
        }
      } catch (err) {
        console.error(`broadcastVesselData failed for client '${clientName}':`, err);
      }
    }
  }

  /**
   * Broadcasts log messages to all connected clients.
   */
  private broadcastLog(log: DiagnosticLog): void {
    const payload = JSON.stringify({ type: "log", log });

    this.wsClientNameMapping.forEach((_, ws) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payload);
      }
    });
  }
}
