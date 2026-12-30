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
 * The sensors a vessel has on: the ones of its model (model.sdf) changed by the sensors of the scenario / the spawn command
 *
 * LOTUSim builds the vessel with the same rules: a sensor with `enabled: false` is removed,
 * any other sensor that is not in the model is added.
 */
import { parseString } from "xml2js";
import { SensorInfo } from "./sdf-parser";

// sensor entry as written in a scenario file
export interface SensorEntry {
  name: string;
  type?: string;
  enabled?: boolean;
  update_rate?: number;
  pose?: number[];
  [key: string]: unknown;
}

const show = (value: unknown): string => Array.isArray(value) ? value.join(" ") : String(value);

// model sensors, minus the turned off ones, + the new ones
export function effectiveSensors(
  modelSensors: SensorInfo[],
  entries: SensorEntry[] | undefined,
): SensorInfo[] {
  // display the type
  const result: SensorInfo[] = modelSensors.map((s) => ({
    ...s,
    type: s.gzType ?? s.type,
    details: s.details ? { ...s.details } : undefined,
  }));

  for (const e of entries ?? []) {
    const i = result.findIndex((s) => s.name === e.name);
    if (i >= 0) {
      if (e.enabled === false) {
        result.splice(i, 1);
        continue;
      }
      // overrides of a model sensor
      for (const key of ["always_on", "update_rate", "pose"]) {
        if (e[key] !== undefined) {
          result[i].details = { ...result[i].details, [key]: show(e[key]) };
        }
      }
      continue;
    }
    if (e.enabled === false) continue;

    const details: Record<string, string> = {};
    for (const key of ["always_on", "update_rate", "pose"]) {
      if (e[key] !== undefined) details[key] = show(e[key]);
    }
    result.push({ name: e.name, type: e.type ?? "unknown", details });
  }
  return result;
}

// the <sensors> block of the <lotus_param> in sdf_string
export function sensorEntriesFromSdfString(sdfString: string | undefined): SensorEntry[] {
  if (!sdfString || !sdfString.includes("<sensors")) return [];

  let entries: SensorEntry[] = [];
  parseString(sdfString, { explicitArray: true, async: false }, (err: Error | null, parsed: any) => {
    if (err || !parsed) return;
    const sensors: any[] = parsed?.lotus_param?.sensors?.[0]?.sensor ?? [];
    entries = sensors
      .filter((s) => s?.$?.name)
      .map((s) => {
        const first = (tag: string): string | undefined => {
          const v = s[tag]?.[0];
          return typeof v === "string" ? v.trim() : undefined;
        };
        const entry: SensorEntry = { name: s.$.name };
        if (s.$.type) entry.type = s.$.type;
        const enabled = first("enabled");
        if (enabled !== undefined) entry.enabled = enabled === "true" || enabled === "1";
        const rate = first("update_rate");
        if (rate !== undefined && !isNaN(Number(rate))) entry.update_rate = Number(rate);
        const pose = first("pose");
        if (pose) entry.pose = pose.split(/\s+/).map(Number);
        return entry;
      });
  });
  return entries;
}