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
 * The body of POST /scenario and PUT /scenario/:file_name: its shape, its validation, and
 * its conversion to a Scenario.
 */

import yaml from "yaml";
import { badRequest } from "../http";
import {
  PowerProviderConfig,
  Scenario,
  ScenarioParser,
  SensorConfig,
} from "../interfaces/lotusim/scenario";

// ─── Types ───────────────────────────────────────────────────

interface PositionRequest {
  latitude: number;
  longitude: number;
  altitude: number;
}

interface PhysicsInterfaceRequest {
  initDomain: string;
  domains: { domain: string; interfaceType: string; interfaceParams: any }[];
}

interface RenderInterfaceRequest {
  enabled: boolean;
  rendererType: string;
  publishRender: boolean;
}

interface WaypointInterfaceRequest {
  enabled: boolean;
  loop: boolean;
  linearAccelLimit: number;
  angularAccelLimit: number;
  angularVelLimit: number;
  mode: string;
  waypoints?: { lat: number; lng: number }[];
  line?: { direction: number; length: number };
  circle?: { radius: number };
}

interface AgentRequest {
  model: string;
  position: PositionRequest;
  heading: number;
  physicsInterface?: PhysicsInterfaceRequest;
  renderInterface?: RenderInterfaceRequest;
  waypointInterface?: WaypointInterfaceRequest;
  sensors?: SensorConfig[];
  powerProviders?: PowerProviderConfig[];
}

/** An `environment` in the body is ignored: every scenario gets the default one. */
export interface ScenarioRequest {
  name: string;
  description?: string;
  version: string;
  author?: string;
  tags?: string[];
  timeOfDay: string;
  date: string;
  referencePosition: PositionRequest;
  agents: Record<string, AgentRequest>;
}

// ─── Validation ──────────────────────────────────────────────

const WAYPOINT_MODES = ["waypoints", "line", "circle"];

/** Throws a 400 unless every named field of `source` is of the type; `prefix` names the source. */
const requireType = <T extends object>(
  source: T,
  fields: (keyof T & string)[],
  type: "number" | "boolean",
  prefix: string,
): void => {
  for (const field of fields)
    if (typeof source[field] !== type) throw badRequest(`${prefix}.${field} must be a ${type}`);
};

const validatePhysicsInterface = (physics: PhysicsInterfaceRequest, agent: string): void => {
  if (!physics.initDomain) throw badRequest(`${agent}: physicsInterface.initDomain is missing`);
  if (!Array.isArray(physics.domains) || physics.domains.length === 0)
    throw badRequest(`${agent}: physicsInterface.domains must be a non-empty array`);
};

const validateWaypointInterface = (wp: WaypointInterfaceRequest, agent: string): void => {
  const prefix = `${agent}: waypointInterface`;
  requireType(wp, ["enabled", "loop"], "boolean", prefix);
  if (!WAYPOINT_MODES.includes(wp.mode))
    throw badRequest(`${prefix}.mode must be one of: ${WAYPOINT_MODES.join(", ")}`);

  if (wp.mode === "waypoints") {
    if (!Array.isArray(wp.waypoints) || wp.waypoints.length === 0)
      throw badRequest(`${prefix}.waypoints must be a non-empty array when mode is 'waypoints'`);
    requireType(wp, ["linearAccelLimit", "angularAccelLimit", "angularVelLimit"], "number", prefix);
  } else if (wp.mode === "line") {
    if (typeof wp.line?.direction !== "number" || typeof wp.line.length !== "number")
      throw badRequest(`${prefix}.line must have numeric direction and length when mode is 'line'`);
  } else if (typeof wp.circle?.radius !== "number") {
    throw badRequest(`${prefix}.circle must have a numeric radius when mode is 'circle'`);
  }
};

const validateAgent = (name: string, agentData: AgentRequest): void => {
  const agent = `Agent '${name}'`;
  if (!agentData.model) throw badRequest(`${agent}: missing required field 'model'`);
  if (!agentData.position || typeof agentData.position !== "object")
    throw badRequest(`${agent}: missing required field 'position'`);
  requireType(
    agentData.position,
    ["latitude", "longitude", "altitude"],
    "number",
    `${agent}: position`,
  );

  const { physicsInterface, renderInterface, waypointInterface } = agentData;
  if (physicsInterface) validatePhysicsInterface(physicsInterface, agent);
  if (renderInterface)
    requireType(renderInterface, ["enabled"], "boolean", `${agent}: renderInterface`);
  if (waypointInterface) validateWaypointInterface(waypointInterface, agent);
};

/** Throws a 400 naming the first problem in the body. */
export const validateScenarioRequest = (body: ScenarioRequest): void => {
  for (const field of ["name", "version", "timeOfDay", "date", "referencePosition"] as const)
    if (!body[field]) throw badRequest(`Missing required field: ${field}`);
  requireType(
    body.referencePosition,
    ["latitude", "longitude", "altitude"],
    "number",
    "referencePosition",
  );

  if (!body.agents || typeof body.agents !== "object")
    throw badRequest("Missing or invalid field: agents");
  for (const [name, agent] of Object.entries(body.agents)) validateAgent(name, agent);
};

// ─── Conversion ──────────────────────────────────────────────

/** The agent as scenario files write it, in snake_case. */
const toYamlAgent = ({
  model,
  position,
  heading,
  physicsInterface,
  renderInterface,
  waypointInterface,
  sensors,
  powerProviders,
}: AgentRequest) => ({
  model,
  position,
  heading,
  ...(physicsInterface && {
    physics_interface: {
      init_domain: physicsInterface.initDomain,
      domains: physicsInterface.domains.map((d) => ({
        domain: d.domain,
        interface_type: d.interfaceType,
        interface_params: d.interfaceParams,
      })),
    },
  }),
  ...(renderInterface && {
    render_interface: {
      enabled: renderInterface.enabled,
      renderer_type: renderInterface.rendererType,
      publish_render: renderInterface.publishRender,
    },
  }),
  ...(waypointInterface && {
    waypoint_interface: {
      enabled: waypointInterface.enabled,
      loop: waypointInterface.loop,
      linear_acc_limit: waypointInterface.linearAccelLimit,
      angular_acc_limit: waypointInterface.angularAccelLimit,
      angular_vel_limit: waypointInterface.angularVelLimit,
      mode: waypointInterface.mode,
      waypoints: waypointInterface.waypoints,
      line: waypointInterface.line,
      circle: waypointInterface.circle,
    },
  }),
  ...(sensors?.length && { sensors }),
  ...(powerProviders?.length && { power_providers: powerProviders }),
});

/**
 * The Scenario a validated body describes. It goes through YAML and ScenarioParser, so
 * enum parsing, validation and construction happen in one place for files and requests.
 */
export const toScenario = (body: ScenarioRequest): Scenario =>
  ScenarioParser.parse(
    yaml.stringify({
      name: body.name,
      description: body.description,
      version: body.version,
      author: body.author,
      tags: body.tags,
      time_of_day: body.timeOfDay,
      date: body.date,
      reference_position: body.referencePosition,
      agents: Object.fromEntries(
        Object.entries(body.agents).map(([name, agent]) => [name, toYamlAgent(agent)]),
      ),
    }),
  );
