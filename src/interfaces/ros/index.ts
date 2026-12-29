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
 * *******************************   ROS INTERFACE MODULE   ***************************
 * ************************************************************************************
 *
 * Provides classes and functions for managing ROS2 node instances, vessel positions,
 * and MAS command actions within the Lotusim simulation environment.
 *
 * - ./ros-instances: `rosInstances`' class; finds the running simulations and manages one
 *   RosInstance for each.
 * - ./ros-instance: one simulation's vessel positions, power status, MAS commands and scenario.
 * - ./mas-commands: converts REST commands to MAS command goals.
 * - ./occupancy-map: the service /<instance>/occupancy_map.
 * - ./messages: the ROS message classes. ./types: types that do not need ROS.
 *
 * Uses rclnodejs for ROS2 communication. Importing this module starts the ROS node.
 */

import { ROSInstances } from "./ros-instances";

export * from "./types";
export { ROSInstances };

export const rosInstances = new ROSInstances();
