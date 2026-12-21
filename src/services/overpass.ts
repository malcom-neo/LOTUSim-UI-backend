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
 * ********************************   OVERPASS   **************************************
 * ************************************************************************************
 *
 * Client for the Overpass API, which queries OpenStreetMap data.
 *
 * Features:
 * - `queryOverpass`: runs an Overpass QL query and returns its elements.
 *
 * Notes:
 * - The endpoint is OVERPASS_URL (default https://overpass-api.de/api/interpreter).
 *   The public instance is rate limited: expect 429/504 under heavy use.
 * - Overpass reports timeouts and out-of-memory as HTTP 200 with a "runtime error"
 *   remark and partial or empty elements; these are thrown as errors here.
 */

// ─── Types ───────────────────────────────────────────────────

/** A way returned by a query ending in `out geom;`. */
export interface OverpassWay {
  type: "way";
  id: number;
  /** OSM node IDs, in drawing order. */
  nodes: number[];
  /** One position per node, same order as `nodes`; null only when output is clipped. */
  geometry: ({ lat: number; lon: number } | null)[];
  tags?: Record<string, string>;
}

// ─── Configuration ───────────────────────────────────────────

const overpassUrl = process.env.OVERPASS_URL || "https://overpass-api.de/api/interpreter";

// ─── Client ──────────────────────────────────────────────────

/**
 * Runs an Overpass QL query and returns its elements.
 *
 * @param query    The query without its settings, e.g. `way["natural"="coastline"](...);out geom;`.
 *                 `[out:json][timeout:<timeoutS>];` is prepended.
 * @param timeoutS Server-side time limit in seconds; the request is aborted 5 s after it.
 */
export const queryOverpass = async <T>(query: string, timeoutS: number): Promise<T[]> => {
  const controller = new AbortController();
  // A little longer than the server-side [timeout:], so the server reports its own timeout.
  const timer = setTimeout(() => controller.abort(), (timeoutS + 5) * 1000);
  try {
    const response = await fetch(overpassUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "lotusim-ui-backend",
      },
      body: new URLSearchParams({ data: `[out:json][timeout:${timeoutS}];${query}` }).toString(),
      signal: controller.signal,
    });
    if (!response.ok)
      throw new Error(`Overpass API responded ${response.status} ${response.statusText}`);
    const json = (await response.json()) as { elements?: T[]; remark?: string };
    // Timeouts and out-of-memory come back as HTTP 200 with partial or empty elements.
    if (json.remark && /runtime error/i.test(json.remark))
      throw new Error(`Overpass API: ${json.remark}`);
    return json.elements ?? [];
  } finally {
    clearTimeout(timer);
  }
};
