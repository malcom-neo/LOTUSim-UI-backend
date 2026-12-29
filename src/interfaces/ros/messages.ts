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
 * The ROS message, service and action classes the backend uses, and their clock.
 *
 * They are loaded when this module is: without lotusim_msgs, the server does not start.
 */

import * as rclnodejs from "rclnodejs";

export const HeaderMsg = rclnodejs.require("std_msgs/msg/Header");
export const VesselPositionArrayMsg = rclnodejs.require("lotusim_msgs/msg/VesselPositionArray");
export const MASCmdArrayAction = rclnodejs.require("lotusim_msgs/action/MASCmdArray");
export const MASCmdAction = rclnodejs.require("lotusim_msgs/action/MASCmd");
export const MASCmdMsg = rclnodejs.require("lotusim_msgs/msg/MASCmd");
export const GeoPointMsg = rclnodejs.require("geographic_msgs/msg/GeoPoint");
export const SrvString = rclnodejs.require("lotusim_msgs/srv/String");
export const Trigger = rclnodejs.require("std_srvs/srv/Trigger");
export const PowerStatusMsg = rclnodejs.require("lotusim_msgs/msg/PowerStatus");
export const GetMapSrv = rclnodejs.require("lotusim_msgs/srv/GetMap");

export type VesselPositionArray = InstanceType<typeof VesselPositionArrayMsg>;
export type MASCmdArrayGoal = InstanceType<typeof MASCmdArrayAction.Goal>;
export type MASCmdGoal = InstanceType<typeof MASCmdAction.Goal>;
export type PowerStatusRos = InstanceType<typeof PowerStatusMsg>;

export const systemClock = new rclnodejs.Clock(rclnodejs.ClockType.SYSTEM_TIME);

export function getHeaderMsg(): any {
  const header = new HeaderMsg();
  header.frame_id = "world";
  header.stamp = systemClock.now().toMsg();
  return header;
}
