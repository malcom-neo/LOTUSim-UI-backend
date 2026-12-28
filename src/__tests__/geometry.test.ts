/*
 * Copyright (c) 2025 Naval Group
 *
 * This program and the accompanying materials are made available under the
 * terms of the Eclipse Public License 2.0 which is available at
 * https://www.eclipse.org/legal/epl-2.0.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

import { GeoPoint } from "../interfaces/geometry";

describe("GeoPoint", () => {
  it("keeps its coordinates in JSON", () => {
    const point = new GeoPoint(48.8566, 2.3522, -30);
    expect(JSON.parse(JSON.stringify(point))).toEqual({
      latitude: 48.8566,
      longitude: 2.3522,
      altitude: -30,
    });
  });
});
