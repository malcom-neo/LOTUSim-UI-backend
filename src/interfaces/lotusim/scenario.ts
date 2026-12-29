import fs from "fs";
import * as yaml from "yaml";
import { Scalar } from "yaml";
import { GeoPoint } from "../geometry";
import { parseEnum } from "./common-functions";
import { Environment, defaultEnvironment } from "./environment";
import {
  DomainType,
  PhysicsInterface,
  DomainConfig,
  InterfaceParams,
} from "./physics-interface/physics-interface-base";
import { RenderInterface } from "./render-interface";
import { WaypointFollowerInterface } from "./waypoint-interface";

export interface SensorNoiseConfig { mean: number; stddev: number }
export interface SensorConfig {
  name: string;
  type?: string;
  enabled?: boolean;
  always_on?: boolean; // false = turn off a sensor that exists in model.sdf
  update_rate?: number;
  pose?: number[]; // x y z roll pitch yaw
  lidar_sensor?: string;
  noise?: Record<string, SensorNoiseConfig>;
  power?: { nominal_w: number; priority: number };
  params?: Record<string, number | boolean>;
}

export interface PowerProviderConfig {
  name: string; type?: string; enabled?: boolean;
  params?: Record<string, number | string>;
}

export interface Agent {
  name: string;
  model: string;
  position: GeoPoint;
  heading: number;
  physicsInterface?: PhysicsInterface;
  renderInterface?: RenderInterface;
  waypointInterface?: WaypointFollowerInterface;
  sensors?: SensorConfig[];
  powerProviders?: PowerProviderConfig[];
}

/** The path of the waypoint follower's mode, leaving out the parts that are not set. */
const waypointPath = ({ waypoints, line, circle }: WaypointFollowerInterface) => ({
  ...(waypoints !== undefined && { waypoints }),
  ...(line !== undefined && { line }),
  ...(circle !== undefined && { circle }),
});

// AHOY check waypointfollowerInterface params. Missing range_tolerance and need to rename acc to accel
// Main scenario structure
export class Scenario {
  name: string;
  description?: string;
  version?: string;
  author?: string;
  tags?: string[];
  agents: Map<string, Agent>;
  timeOfDay: string;
  date: string;
  referencePosition: GeoPoint;
  environment: Environment;

  constructor(
    name: string,
    timeOfDay: string,
    date: string,
    referencePosition: GeoPoint,
    environment: Environment,
    agents: Map<string, Agent>,
    description?: string,
    version?: string,
    author?: string,
    tags?: string[],
  ) {
    this.name = name;
    this.description = description;
    this.version = version;
    this.author = author;
    this.tags = tags;
    this.timeOfDay = timeOfDay;
    this.date = date;
    this.referencePosition = referencePosition;
    this.environment = environment;
    this.agents = agents;
  }

  /**
   * Parse a YAML string into a Scenario object
   */
  static fromYAML(yamlContent: string): Scenario {
    return ScenarioParser.parse(yamlContent);
  }

  /**
   * Parse a YAML file into a Scenario object
   */
  static async fromFile(filePath: string): Promise<Scenario> {
    return ScenarioParser.parseFile(filePath);
  }

  // Get a specific agent by name
  getAgent(name: string): Agent | undefined {
    return this.agents.get(name);
  }

  // Get all agent names
  getAgentNames(): string[] {
    return Array.from(this.agents.keys());
  }

  // Add a new agent
  addAgent(name: string, agent: Agent): void {
    this.agents.set(name, agent);
  }

  // Remove an agent
  removeAgent(name: string): boolean {
    return this.agents.delete(name);
  }

  // camelCase object for REST API responses
  toObject(): any {
    const agentsObj: { [key: string]: any } = {};
    this.agents.forEach((agent, name) => {
      agentsObj[name] = {
        model: agent.model,
        position: agent.position.toJSON(),
        heading: agent.heading,
        physicsInterface: agent.physicsInterface
          ? {
              initDomain: agent.physicsInterface.initDomain,
              domains: agent.physicsInterface.domains.map((d) => ({
                domain: d.domainType,
                interfaceType: d.interfaceType,
                interfaceParams: { ...d.interfaceParams },
              })),
            }
          : undefined,
        renderInterface: agent.renderInterface
          ? {
              enabled: agent.renderInterface.enabled,
              rendererType: agent.renderInterface.rendererType,
            }
          : undefined,
        waypointInterface: agent.waypointInterface
          ? {
              enabled: agent.waypointInterface.enabled,
              loop: agent.waypointInterface.loop,
              linearAccelLimit: agent.waypointInterface.linearAccelLimit,
              angularAccelLimit: agent.waypointInterface.angularAccelLimit,
              angularVelLimit: agent.waypointInterface.angularVelLimit,
              mode: agent.waypointInterface.mode,
              ...waypointPath(agent.waypointInterface),
            }
          : undefined,
        ...(agent.sensors?.length && { sensors: agent.sensors }),
        ...(agent.powerProviders?.length && { power_providers: agent.powerProviders }),
      };
    });

    return {
      name: this.name,
      description: this.description,
      version: this.version,
      author: this.author,
      tags: this.tags,
      timeOfDay: this.timeOfDay,
      date: this.date,
      referencePosition: this.referencePosition.toJSON(),
      environment: this.environment,
      agents: agentsObj,
    };
  }

  // YAML 1.1 parsers (libyaml, PyYAML) misinterpret "14:00" as sexagesimal and
  // "2024-01-15" as a date — force double-quote style to be safe across tools.
  private static quotedScalar(val: string): Scalar {
    const s = new Scalar(val);
    s.type = "QUOTE_DOUBLE";
    return s;
  }

  // snake_case object for YAML serialization
  private toYAMLObject(): any {
    const agentsObj: { [key: string]: any } = {};
    this.agents.forEach((agent, name) => {
      agentsObj[name] = {
        model: agent.model,
        position: agent.position.toJSON(),
        heading: agent.heading,
        physics_interface: agent.physicsInterface
          ? {
              init_domain: agent.physicsInterface.initDomain,
              domains: agent.physicsInterface.domains.map((d) => ({
                domain: d.domainType,
                interface_type: d.interfaceType,
                interface_params: { ...d.interfaceParams },
              })),
            }
          : undefined,
        render_interface: agent.renderInterface
          ? {
              enabled: agent.renderInterface.enabled,
              renderer_type: agent.renderInterface.rendererType,
              publish_render: agent.renderInterface.publishRender,
            }
          : undefined,
        waypoint_interface: agent.waypointInterface
          ? {
              enabled: agent.waypointInterface.enabled,
              loop: agent.waypointInterface.loop,
              linear_acc_limit: agent.waypointInterface.linearAccelLimit,
              angular_acc_limit: agent.waypointInterface.angularAccelLimit,
              angular_vel_limit: agent.waypointInterface.angularVelLimit,
              mode: agent.waypointInterface.mode,
              ...waypointPath(agent.waypointInterface),
            }
          : undefined,
        ...(agent.sensors?.length && { sensors: agent.sensors }),
        ...(agent.powerProviders?.length && { power_providers: agent.powerProviders }),
      };
    });

    return {
      name: this.name,
      description: this.description,
      version: this.version,
      author: this.author,
      tags: this.tags,
      time_of_day: Scenario.quotedScalar(this.timeOfDay),
      date: Scenario.quotedScalar(this.date),
      reference_position: this.referencePosition.toJSON(),
      environment: this.environment,
      agents: agentsObj,
    };
  }

  // Convert to YAML string
  toYAML(): string {
    return yaml.stringify(this.toYAMLObject());
  }
}

const parsePosition = (raw: any): GeoPoint =>
  new GeoPoint(raw.latitude, raw.longitude, raw.altitude);

const parseDomain = (raw: any, index: number, agentName: string): DomainConfig => {
  if (!raw.interface_type) {
    throw new Error(`Agent ${agentName}, domain[${index}]: missing 'interface_type'`);
  }
  if (!raw.interface_params) {
    throw new Error(`Agent ${agentName}, domain[${index}]: missing 'interface_params'`);
  }

  const domainType = parseEnum(raw.domain, DomainType, "DomainType");
  const params =
    typeof raw.interface_params === "string"
      ? JSON.parse(raw.interface_params)
      : raw.interface_params;
  return new DomainConfig(domainType, raw.interface_type, new InterfaceParams(params));
};

const parsePhysicsInterface = (raw: any, agentName: string): PhysicsInterface => {
  if (!raw.domains || !Array.isArray(raw.domains)) {
    throw new Error(`Agent ${agentName}: physics_interface.domains must be an array`);
  }
  if (!raw.init_domain) {
    throw new Error(`Agent ${agentName}: physics_interface.init_domain is missing`);
  }

  const domains = raw.domains.map((d: any, index: number) => parseDomain(d, index, agentName));
  return new PhysicsInterface(parseEnum(raw.init_domain, DomainType, "DomainType"), domains);
};

const parseRenderInterface = (raw: any): RenderInterface =>
  new RenderInterface(raw.enabled, raw.renderer_type, raw.publish_render);

const parseWaypointInterface = (raw: any): WaypointFollowerInterface =>
  new WaypointFollowerInterface(
    raw.enabled,
    raw.loop,
    raw.linear_acc_limit,
    raw.angular_acc_limit,
    raw.angular_vel_limit,
    raw.mode,
    raw.waypoints,
    raw.line,
    raw.circle,
  );

/** Throws unless every entry of the list has its own name. */
const requireUniqueNames = (entries: any[], field: string, agentName: string): void => {
  const seen = new Set<string>();
  entries.forEach((entry, i) => {
    if (!entry || typeof entry.name !== "string" || !entry.name) {
      throw new Error(`Agent ${agentName}, ${field}[${i}]: missing 'name'`);
    }
    if (seen.has(entry.name)) {
      throw new Error(`Agent ${agentName}, ${field}: duplicate name '${entry.name}'`);
    }
    seen.add(entry.name);
  });
};

/** The sensors, with their keys kept as in the YAML. */
const parseSensors = (raw: any, agentName: string): SensorConfig[] => {
  if (!Array.isArray(raw)) throw new Error(`Agent ${agentName}: sensors must be a list`);
  requireUniqueNames(raw, "sensors", agentName);
  for (const { name, pose } of raw) {
    if (pose === undefined) continue;
    if (!Array.isArray(pose) || pose.length !== 6 || pose.some((v) => typeof v !== "number")) {
      throw new Error(
        `Agent ${agentName}, sensor '${name}': pose must be 6 numbers (x y z roll pitch yaw)`,
      );
    }
  }
  return raw;
};

/** The power providers, with their keys kept as in the YAML. */
const parsePowerProviders = (raw: any, agentName: string): PowerProviderConfig[] => {
  if (!Array.isArray(raw)) throw new Error(`Agent ${agentName}: power_providers must be a list`);
  requireUniqueNames(raw, "power_providers", agentName);
  return raw;
};

const parseAgent = (name: string, raw: any): Agent => {
  if (!raw.model) throw new Error(`Agent ${name}: missing 'model'`);
  if (!raw.position || typeof raw.position !== "object") {
    throw new Error(`Agent ${name}: missing required field 'position'`);
  }
  for (const field of ["latitude", "longitude", "altitude"]) {
    if (typeof raw.position[field] !== "number") {
      throw new Error(`Agent ${name}: position.${field} must be a number`);
    }
  }
  if (raw.heading !== undefined && typeof raw.heading !== "number") {
    throw new Error(`Agent ${name}: heading must be a number`);
  }

  return {
    name,
    model: raw.model,
    position: parsePosition(raw.position),
    heading: raw.heading,
    ...(raw.physics_interface && {
      physicsInterface: parsePhysicsInterface(raw.physics_interface, name),
    }),
    ...(raw.render_interface && { renderInterface: parseRenderInterface(raw.render_interface) }),
    ...(raw.waypoint_interface && {
      waypointInterface: parseWaypointInterface(raw.waypoint_interface),
    }),
    ...(raw.sensors !== undefined && { sensors: parseSensors(raw.sensors, name) }),
    ...(raw.power_providers !== undefined && {
      powerProviders: parsePowerProviders(raw.power_providers, name),
    }),
  };
};

export class ScenarioParser {
  static parse(yamlContent: string): Scenario {
    const data = yaml.parse(yamlContent);

    if (!data.name) throw new Error("Missing required field: name");
    if (!data.version) throw new Error("Missing required field: version");
    if (!data.reference_position) {
      throw new Error("Missing required field: reference_position");
    }
    if (!data.agents || typeof data.agents !== "object") {
      throw new Error("Missing or invalid: agents");
    }

    const agents = new Map<string, Agent>();
    for (const [name, raw] of Object.entries(data.agents)) agents.set(name, parseAgent(name, raw));

    return new Scenario(
      data.name,
      data.time_of_day,
      data.date,
      parsePosition(data.reference_position),
      defaultEnvironment, // TODO: read the file's environment; it is ignored for now
      agents,
      data.description,
      data.version != null ? String(data.version) : undefined,
      data.author,
      data.tags,
    );
  }

  static async parseFile(filePath: string): Promise<Scenario> {
    const content = await fs.promises.readFile(filePath, "utf-8");
    return ScenarioParser.parse(content);
  }
}
