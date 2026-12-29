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
 * Shared request handling for the routes: `handle` wraps every handler, so a handler
 * only deals with success and throws for anything else.
 */

import { Request, RequestHandler, Response } from "express";
import { errorMessage } from "./utils";

/** Thrown by a handler to answer with this status and `{ success: false, message, details? }`. */
export class HttpError extends Error {
  readonly details?: string;

  constructor(
    readonly status: number,
    message: string,
    /** `details` is sent with the answer; `cause`, the original error, is only logged. */
    options: { details?: string; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.details = options.details;
  }
}

export const badRequest = (message: string): HttpError => new HttpError(400, message);

export const notFound = (message: string): HttpError => new HttpError(404, message);

/**
 * Wraps a route handler: an HttpError it throws is answered as is, and any other error is
 * logged and answered with 500 and the error's message.
 *
 * @param action - What the route does, for the log: "creating scenario".
 */
export const handle =
  (
    action: string,
    handler: (req: Request, res: Response) => void | Promise<void>,
  ): RequestHandler =>
  async (req, res) => {
    try {
      await handler(req, res);
    } catch (err: unknown) {
      const { status, details } =
        err instanceof HttpError ? err : { status: 500, details: undefined };
      if (status >= 500) console.error(`Error ${action}:`, err);
      res.status(status).json({
        success: false,
        message: errorMessage(err),
        ...(details !== undefined && { details }),
      });
    }
  };
