/*
 * Copyright (c) 2025 Naval Group
 *
 * This program and the accompanying materials are made available under the
 * terms of the Eclipse Public License 2.0 which is available at
 * https://www.eclipse.org/legal/epl-2.0.
 *
 * SPDX-License-Identifier: EPL-2.0
 */
import express, { Express, Request, Response } from "express";
import cors from "cors";
import fs from "fs";
import path from "path";
import swaggerUi from "swagger-ui-express";
import { parse as parseYaml } from "yaml";
import { modelsPath } from "./utils";
import modelsRoutes from "./routes/models-routes";
import instancesRoutes from "./routes/instances-routes";
import scenariosRoutes from "./routes/scenarios-routes";
import uploadRoutes from "./routes/upload-routes";
import simulationRuntimeRoutes from "./routes/simulation-runtime-routes";
import areasRoutes from "./routes/areas-routes";

/** openapi.yaml sits at the package root: one level above both src/ (ts-node) and dist/. */
const openApiPath = path.join(__dirname, "..", "openapi.yaml");

const loadOpenApiSpec = (): object | null => {
  try {
    return parseYaml(fs.readFileSync(openApiPath, "utf-8")) as object;
  } catch (err) {
    console.warn(`API docs disabled: could not read ${openApiPath}:`, err);
    return null;
  }
};

export class App {
  #app: Express;

  constructor() {
    this.#app = express();
    this.configureMiddleware();
    this.configureRoutes();
    this.configureDocs();
  }

  private configureMiddleware(): void {
    this.#app.use(cors());
    this.#app.use(express.json());
    this.#app.use("/models", express.static(path.join(modelsPath)));
  }

  private configureRoutes(): void {
    this.#app.get("/health", (_req: Request, res: Response) => {
      res.json({ status: "ok" });
    });
    this.#app.use("/", modelsRoutes);
    this.#app.use("/", instancesRoutes);
    this.#app.use("/", simulationRuntimeRoutes);
    this.#app.use("/", scenariosRoutes);
    this.#app.use("/", uploadRoutes);
    this.#app.use("/", areasRoutes);
  }

  /** Interactive API docs at /docs, raw spec at /openapi.json. */
  private configureDocs(): void {
    const spec = loadOpenApiSpec();
    if (!spec) return;
    this.#app.get("/openapi.json", (_req: Request, res: Response) => {
      res.json(spec);
    });
    this.#app.use("/docs", swaggerUi.serve, swaggerUi.setup(spec));
  }

  public listen(port: number): void {
    this.#app.listen(port, () => {
      console.log(`Server is running on http://localhost:${port}`);
    });
  }

  public getExpressApp(): Express {
    return this.#app;
  }
}
