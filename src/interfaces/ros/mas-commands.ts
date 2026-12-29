/*
 * Copyright (c) 2025 Naval Group
 *
 * This program and the accompanying materials are made available under the
 * terms of the Eclipse Public License 2.0 which is available at
 * https://www.eclipse.org/legal/epl-2.0.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

import { bearingToEnuYawRad } from "../../utils";
import { GeoPointMsg, MASCmdAction, MASCmdArrayAction, MASCmdMsg, systemClock } from "./messages";
import type { MASCmdArrayGoal, MASCmdGoal } from "./messages";
import { MASCmdRequest } from "./types";

const goalHeader = () => ({ stamp: systemClock.now().toMsg(), frame_id: "world" });

/** Fills a lotusim_msgs/MASCmd from a REST command, leaving fields it does not give as they are. */
const fillMASCmdMsg = (msg: any, cmd: MASCmdRequest): void => {
  msg.cmd_type = cmd.cmdType;
  if (cmd.sdfString !== undefined) msg.sdf_string = cmd.sdfString;
  if (cmd.modelName !== undefined) msg.model_name = cmd.modelName;
  if (cmd.vesselName !== undefined) msg.vessel_name = cmd.vesselName;
  if (cmd.geoPoint) {
    if (!msg.geo_point) msg.geo_point = new GeoPointMsg();
    msg.geo_point.latitude = cmd.geoPoint.latitude;
    msg.geo_point.longitude = cmd.geoPoint.longitude;
    msg.geo_point.altitude = cmd.geoPoint.altitude;
  }
  if (cmd.heading !== undefined) msg.heading = bearingToEnuYawRad(cmd.heading);
};

export const toMASCmdGoal = (cmd: MASCmdRequest): MASCmdGoal => {
  const goal: MASCmdGoal = new MASCmdAction.Goal();
  goal.header = goalHeader();
  fillMASCmdMsg(goal.cmd, cmd);
  return goal;
};

export const toMASCmdArrayGoal = (cmds: MASCmdRequest[]): MASCmdArrayGoal => {
  const goal: MASCmdArrayGoal = new MASCmdArrayAction.Goal();
  goal.header = goalHeader();
  goal.cmd = [];
  for (const cmd of cmds) {
    const msg = new MASCmdMsg();
    fillMASCmdMsg(msg, cmd);
    goal.cmd.push(msg);
  }
  return goal;
};
