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
 * Scenario files: one YAML file per scenario in `scenariosPath`.
 *
 * File names that come from a request must pass `isPlainFileName` before they get here.
 */

import fs from "fs";
import path from "path";
import { Scenario } from "../interfaces/lotusim/scenario";
import { pathExists } from "../files";
import { scenariosPath } from "../utils";

const isYamlFile = (name: string): boolean => name.endsWith(".yaml") || name.endsWith(".yml");

/** The scenario's file name: `name` itself, with .yaml added when it has no YAML extension. */
export const scenarioFileName = (name: string): string =>
  isYamlFile(name) ? name : `${name}.yaml`;

export const scenarioFilePath = (fileName: string): string => path.join(scenariosPath, fileName);

export const listScenarioFiles = async (): Promise<string[]> => {
  const entries = await fs.promises.readdir(scenariosPath, { withFileTypes: true });
  return entries.filter((e) => e.isFile() && isYamlFile(e.name)).map((e) => e.name);
};

/** The scenario, or null if there is no such file. */
export const readScenario = async (fileName: string): Promise<Scenario | null> => {
  const filePath = scenarioFilePath(fileName);
  return (await pathExists(filePath)) ? Scenario.fromFile(filePath) : null;
};

/** Creates the file, or replaces it. */
export const writeScenario = async (fileName: string, scenario: Scenario): Promise<void> => {
  const yamlContent = scenario.toYAML();
  await fs.promises.mkdir(scenariosPath, { recursive: true });
  await fs.promises.writeFile(scenarioFilePath(fileName), yamlContent, "utf-8");
};

/** Deletes the file. Returns false if there is no such file. */
export const deleteScenario = async (fileName: string): Promise<boolean> => {
  const filePath = scenarioFilePath(fileName);
  if (!(await pathExists(filePath))) return false;
  await fs.promises.rm(filePath, { recursive: true, force: true });
  return true;
};
