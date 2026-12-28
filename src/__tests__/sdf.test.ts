/*
 * Copyright (c) 2025 Naval Group
 *
 * This program and the accompanying materials are made available under the
 * terms of the Eclipse Public License 2.0 which is available at
 * https://www.eclipse.org/legal/epl-2.0.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

import { SDF } from "../models/sdf";
import { SensorType, SonarSensor } from "../interfaces/sensor";

describe("SDF sonar sensor", () => {
  it("writes each range noise value to its own element", () => {
    const sonar: SonarSensor = {
      name: "front",
      type: SensorType.SONAR,
      pose: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
      updateRate: 10,
      horizontalResolution: 1,
      horizontalSamples: 64,
      horizontalMinAngle: -1,
      horizontalMaxAngle: 1,
      verticalResolution: 1,
      verticalSamples: 1,
      verticalMinAngle: 0,
      verticalMaxAngle: 0,
      rangeMin: 0.1,
      rangeMax: 100,
      rangeResolution: 0.01,
      rangeNoise: { mean: 0.1, stddev: 0.2, biasMean: 0.3, biasStddev: 0.4 },
    };
    const sdf = new SDF();
    sdf.name = "ship";
    sdf.addSensor(sonar);

    const xml = sdf.createSdfFile();
    expect(xml).toContain("<mean>0.1</mean>");
    expect(xml).toContain("<stddev>0.2</stddev>");
    expect(xml).toContain("<bias_mean>0.3</bias_mean>");
    expect(xml).toContain("<bias_stddev>0.4</bias_stddev>");
  });
});
