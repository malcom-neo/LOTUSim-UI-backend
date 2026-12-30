/*
 * Copyright (c) 2025 Naval Group
 *
 * This program and the accompanying materials are made available under the
 * terms of the Eclipse Public License 2.0 which is available at
 * https://www.eclipse.org/legal/epl-2.0.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

import { parseStringPromise } from "xml2js";
import fs from "fs";
import path from "path";
import { modelsPath } from "../utils";

export interface SensorInfo {
  name: string;
  type: string;
  gzType?: string;
  details?: Record<string, string>;
}

export interface PowerDeviceInfo {
  name: string;
  type: string;
  details: Record<string, string>;
}

export interface ModelStaticInfo {
  sensors: SensorInfo[];
  powerDevices: PowerDeviceInfo[];
}

const modelInfoCache = new Map<string, { mtimeMs: number; result: ModelStaticInfo }>();

const asArray = <T,>(val: T | T[] | undefined): T[] =>
  val === undefined ? [] : Array.isArray(val) ? val : [val];

function findSdfFile(modelDir: string, modelName: string): string | null {
  for (const candidate of ["model.sdf", `${modelName}.sdf`]) {
    const p = path.join(modelDir, candidate);
    if (fs.existsSync(p)) return p;
  }
  try {
    const found = fs.readdirSync(modelDir).find((f) => f.endsWith(".sdf"));
    return found ? path.join(modelDir, found) : null;
  } catch {
    return null;
  }
}

export async function parseModelSdf(modelName: string): Promise<ModelStaticInfo> {
  const modelDir = path.join(modelsPath, modelName);
  const sdfPath = findSdfFile(modelDir, modelName);
  if (!sdfPath) {
    console.warn(`No .sdf file found for model '${modelName}' in ${modelDir}`);
    return { sensors: [], powerDevices: [] };
  }
  // reuse the parsed result while the file is unchanged
  const mtimeMs = fs.statSync(sdfPath).mtimeMs;
  const cached = modelInfoCache.get(modelName);
  if (cached && cached.mtimeMs === mtimeMs) return cached.result;

  const xml = fs.readFileSync(sdfPath, "utf-8");
  const parsed = await parseStringPromise(xml, { explicitArray: true });

  const model = parsed?.sdf?.model?.[0];
  if (!model) return { sensors: [], powerDevices: [] };

  const sensors: SensorInfo[] = [];

  for (const link of asArray(model.link)) {
    for (const sensor of asArray(link?.sensor)) {
      const attrs = sensor?.$ ?? {};
      const details: Record<string, string> = {};
      const power = asArray<any>(sensor?.lotusim_power)[0];
      if (power) {
        for (const key of ["nominal_w", "priority"]) {
          const v = asArray<any>(power[key])[0];
          if (typeof v === "string" && v.trim()) details[`power_${key}`] = v.trim();
        }
      }
      for (const [key, value] of Object.entries(sensor ?? {})) {
        if (key === "$") continue;
        const first = asArray<any>(value as any)[0];
        if (typeof first === "string" && first.trim()) details[key] = first.trim();
      }
      sensors.push({
        name: attrs.name ?? "unknown",
        type: attrs.type ?? "unknown",
        gzType: attrs["gz:type"],
        details,
      });
    }
  }

  const powerDevices: PowerDeviceInfo[] = asArray(model.lotusim_power).map((p: any) => {
    const details: Record<string, string> = {};
    for (const [key, value] of Object.entries(p ?? {})) {
      if (key === "$" || key === "name" || key === "type") continue;
      const first = asArray<any>(value as any)[0];
      if (typeof first === "string" && first.trim()) details[key] = first.trim();
    }
    return { name: p?.name?.[0] ?? "unknown", type: p?.type?.[0] ?? "unknown", details };
  });

  const result = { sensors, powerDevices };
  modelInfoCache.set(modelName, {mtimeMs, result});
  return result;
}