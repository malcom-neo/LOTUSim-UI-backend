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
 * ************************************************************************************
 * *******************************   FILE UPLOAD MODULE   *****************************
 * ************************************************************************************
 *
 * Provides an API endpoint for uploading files associated with 3D models.
 *
 * Features:
 * - Accepts multiple file uploads using multer middleware.
 * - Stores files in a model-specific directory under the configured models path.
 * - Renames files according to type:
 *   - STL files are renamed to `<modelName>.stl`.
 *   - Image files (jpg, jpeg, png, webp) are renamed to `preview`.
 *   - Other files retain their field name with extension.
 * - Returns a JSON response with the new file paths.
 *
 * Endpoint:
 * - POST /upload
 *   - Body parameters:
 *     - modelName: string (required) – Name of the model associated with the files.
 *     - files: multipart/form-data – Files to be uploaded.
 *
 */

import { Express, Router } from "express";
import path from "path";
import fs from "fs";
import { badRequest, handle } from "../http";
import upload from "../middleware/upload";
import { isPlainFileName, modelsPath } from "../utils";

const IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"];

/** Multer has already saved the files when the route runs, so a refused request removes them. */
const discardUploads = async (files: Express.Multer.File[] = []): Promise<void> => {
  await Promise.all(files.map((file) => fs.promises.rm(file.path, { force: true })));
};

/** The name the file gets in the model's folder. */
const finalFileName = (file: Express.Multer.File, modelName: string): string => {
  const ext = path.extname(file.originalname);
  if (file.fieldname === "stlFile") return `${modelName}.stl`;
  if (IMAGE_EXTENSIONS.includes(ext.toLowerCase())) return "preview";
  return `${file.fieldname}${ext}`;
};

const router = Router();

router.post(
  "/upload",
  upload.any(),
  handle("uploading files", async (req, res) => {
    const { modelName } = req.body;
    const files = req.files as Express.Multer.File[];

    if (!modelName || !files || files.length === 0) {
      await discardUploads(files);
      throw badRequest("Missing modelName or files");
    }
    if (!isPlainFileName(modelName) || !files.every((file) => isPlainFileName(file.fieldname))) {
      await discardUploads(files);
      throw badRequest("Invalid modelName or field name");
    }

    const modelDir = path.join(modelsPath, modelName);
    await fs.promises.mkdir(modelDir, { recursive: true });

    const movedPaths: Record<string, string> = {};
    for (const file of files) {
      const newPath = path.join(modelDir, finalFileName(file, modelName));
      await fs.promises.rename(file.path, newPath);
      movedPaths[file.fieldname] = newPath;
    }

    res.status(200).json({
      success: true,
      message: "Files uploaded and moved successfully",
      modelName,
      files: movedPaths,
    });
  }),
);

export default router;
