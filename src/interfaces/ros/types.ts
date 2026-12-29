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
 * The ROS layer's own types: REST command bodies, vessel power, and the diagnostics
 * messages forwarded to the UI. Nothing here needs ROS.
 */

import { GeoPoint, Pose } from "../geometry";

export interface PowerProviderStatus {
  name: string;
  type: string;
  soc: number;
  voltage: number;
}

export interface VesselPowerStatus {
  vesselName: string;
  activeProvider: string;
  providers: PowerProviderStatus[];
}

/** REST request body for a single MAS command — camelCase, not the ROS message shape. */
export interface MASCmdRequest {
  cmdType: 0 | 1 | 2; // CREATE_CMD | DELETE_CMD | MOVE_CMD
  sdfString?: string;
  modelName?: string;
  vesselName?: string;
  entity?: number;
  vesselPosition?: Pose;
  geoPoint?: GeoPoint;
  heading?: number;
}

/** REST request body for a batch of MAS commands. */
export interface MASCmdArrayRequest {
  cmd: MASCmdRequest[];
}

// builtin_interfaces/Time
export interface Time {
  sec: number;
  nanosec: number;
}

// std_msgs/Header
export interface Header {
  stamp: Time;
  frame_id: string;
}

// diagnostic_msgs/KeyValue
export interface KeyValue {
  key: string;
  value: string;
}

// diagnostic_msgs/DiagnosticStatus
export interface DiagnosticStatus {
  level: number; // OK=0, WARN=1, ERROR=2, STALE=3
  name: string;
  message: string;
  hardware_id: string;
  values: KeyValue[];
}
export const DiagnosticStatusLevel = {
  OK: 0,
  WARN: 1,
  ERROR: 2,
  STALE: 3,
} as const;

// diagnostic_msgs/DiagnosticArray
export interface DiagnosticArray {
  header: Header;
  status: DiagnosticStatus[];
}

// LOTUSim specific for display
export interface DiagnosticLog {
  stamp: Time;
  status: DiagnosticStatus;
}
