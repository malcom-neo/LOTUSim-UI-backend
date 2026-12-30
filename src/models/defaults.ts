/*
 * Copyright (c) 2026 Naval Group
 *
 * This program and the accompanying materials are made available under the
 * terms of the Eclipse Public License 2.0 which is available at
 * https://www.eclipse.org/legal/epl-2.0.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

/**
 * lotusim_defaults.yaml served to the Add Vessel menu. Also read by LOTUSim
 * located through LOTUSIM_DEFAULTS_PATH, see utils.ts
 */
import fs from "fs";
import YAML from "yaml";
import { defaultsPath } from "../utils";

export interface DefaultsParam {
  key: string;
  label: string;
  unit?: string;
  default: number | boolean | string;
  hidden?: boolean;
  min?: number;
  max?: number;
  options?: { value: string; label: string }[];
}

export interface DefaultsResponse {
  sensors: unknown[];
  sensorPower: { nominal_w: number; priority: number };
  powerProviders: { type: string; label: string; params: DefaultsParam[] }[];
}

const param = (p: any): DefaultsParam => ({ ...p, label: p.label ?? p.key });

const sensor = (type: string, s: any) => ({
  type,
  label: s.label ?? type,
  defaultUpdateRate: s.update_rate,
  params: (s.params ?? []).map(param),
  ...(s.noise && {
    noise: s.noise.map((n: any) => ({ key: n.key, label: n.label ?? n.key, mean: n.mean, stddev: n.stddev })),
  }),
  ...(s.companion && {
    companion: {
      type: s.companion.type,
      nameSuffix: s.companion.name_suffix,
      label: s.companion.label ?? s.companion.type,
      defaultUpdateRate: s.companion.update_rate,
      params: (s.companion.params ?? []).map(param),
    },
  }),
});

let cache: { mtimeMs: number; value: DefaultsResponse } | null = null;

/** Parsed again only when the file has changed. Throws if the file is missing or invalid. */
export const loadDefaults = (): DefaultsResponse => {
  const mtimeMs = fs.statSync(defaultsPath).mtimeMs;
  if (cache && cache.mtimeMs === mtimeMs) return cache.value;

  const file = YAML.parse(fs.readFileSync(defaultsPath, "utf-8"));
  if (!file?.sensors || !file?.power_providers || !file?.sensor_power)
    throw new Error("lotusim_defaults.yaml needs sensors, power_providers and sensor_power");

  const value: DefaultsResponse = {
    sensors: Object.entries<any>(file.sensors).map(([type, s]) => sensor(type, s)),
    sensorPower: { nominal_w: file.sensor_power.nominal_w, priority: file.sensor_power.priority },
    powerProviders: Object.entries<any>(file.power_providers).map(([type, p]) => ({
      type,
      label: p.label ?? type,
      params: (p.params ?? []).map(param),
    })),
  };
  cache = { mtimeMs, value };
  return value;
};