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
 * Import this from a route test to check responses against openapi.yaml:
 *
 *   import "../openapi/spec";
 *   expect(res).toSatisfyApiSpec();
 *
 * The matcher fails when the status code is not documented for that operation, or the
 * body does not match its schema. Loading the spec also fails on an invalid spec.
 */

import path from "path";
import jestOpenAPI from "jest-openapi";

export const SPEC_PATH = path.join(__dirname, "..", "..", "..", "openapi.yaml");

jestOpenAPI(SPEC_PATH);
