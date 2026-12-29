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
 * Occupancy map service, one per instance: `/<instance>/occupancy_map`
 * (lotusim_msgs/srv/GetMap) answers
 * with a land/sea nav_msgs/OccupancyGrid of width x height cells centred on the
 * requested GeoPoint, generated from OpenStreetMap coastlines. The instance's
 * areas (POST /areas) set cells inside them to their occupancy (0-100), over land or sea:
 *   ros2 service call /<instance>/occupancy_map lotusim_msgs/srv/GetMap \
 *     "{center: {latitude: 43.1, longitude: 5.9}, resolution: 50.0, width: 400, height: 400}"
 * The map's frame is the parameter occupancy_map.frame_id (default "map"), with the
 * centre GeoPoint at (0, 0), x east and y north.
 */

import * as rclnodejs from "rclnodejs";
import { applyAreaOccupancy } from "../../geo/areas-store";
import { generateLandSeaGrid, LandSeaGrid } from "../../geo/land-sea-map";
import { errorMessage } from "../../utils";
import { getHeaderMsg, GetMapSrv } from "./messages";

/** Node parameter naming the frame the occupancy map is published in. */
const OCCUPANCY_MAP_FRAME_PARAM = "occupancy_map.frame_id";

/**
 * Fills a nav_msgs/OccupancyGrid from a land/sea grid. The grid's centre is (0, 0) of
 * `frameId`, with x east and y north, so its south-west corner (the map origin) sits at
 * minus half the map's size.
 */
function fillOccupancyGridMsg(msg: any, grid: LandSeaGrid, frameId: string): void {
  msg.header = getHeaderMsg();
  msg.header.frame_id = frameId;
  msg.info.map_load_time = msg.header.stamp;
  msg.info.resolution = grid.resolutionM;
  msg.info.width = grid.width;
  msg.info.height = grid.height;
  msg.info.origin.position = {
    x: -(grid.width * grid.resolutionM) / 2,
    y: -(grid.height * grid.resolutionM) / 2,
    z: 0,
  };
  msg.info.origin.orientation = { x: 0, y: 0, z: 0, w: 1 };
  msg.data = grid.data;
}

/** Generates the maps for every instance's occupancy map service. */
export class OccupancyMapServer {
  readonly #node: rclnodejs.Node;
  /** Last land/sea grid requested by any instance, so repeated calls for the same place
   * skip Overpass. The instance's areas are applied on top at each call, not cached. */
  #occupancyMapCache: { key: string; grid: Promise<LandSeaGrid> } | null = null;

  /** Declares the map's parameters on the node. */
  constructor(node: rclnodejs.Node) {
    this.#node = node;
    node.declareParameter(
      new rclnodejs.Parameter(
        OCCUPANCY_MAP_FRAME_PARAM,
        rclnodejs.ParameterType.PARAMETER_STRING,
        "map",
      ),
    );
  }

  /** Generates the grid for the request, or reuses the last one if the request is the same. */
  #getOccupancyGrid(request: any): Promise<LandSeaGrid> {
    const center = { lat: request.center.latitude, lon: request.center.longitude };
    const { resolution, width, height } = request;
    const key = JSON.stringify([center, resolution, width, height]);

    if (this.#occupancyMapCache?.key !== key) {
      const grid = generateLandSeaGrid(center, resolution, width, height);
      // A failed grid is not kept: the next request tries again.
      grid.catch(() => {
        if (this.#occupancyMapCache?.grid === grid) this.#occupancyMapCache = null;
      });
      this.#occupancyMapCache = { key, grid };
    }
    return this.#occupancyMapCache.grid;
  }

  /** Answers a request for one instance's map, through response.send(). */
  async serve(instanceName: string, request: any, response: any): Promise<void> {
    const reply = new GetMapSrv.Response();
    let frameId = "map";
    try {
      frameId = (this.#node.getParameter(OCCUPANCY_MAP_FRAME_PARAM)?.value as string) ?? "map";
      const landSea = await this.#getOccupancyGrid(request);
      // Applied on every call, outside the cache, so newly saved areas show up at once.
      const grid = { ...landSea, data: applyAreaOccupancy(landSea, instanceName) };
      fillOccupancyGridMsg(reply.map, grid, frameId);
      console.log(
        `[${instanceName}] Occupancy map: ${grid.width} x ${grid.height} cells at ${grid.resolutionM} m, ` +
          `${grid.coastlineWayCount} coastline ways`,
      );
    } catch (err) {
      // The response has no error field: an empty map (0 x 0) signals the failure.
      console.error(`[${instanceName}] Could not generate the occupancy map: ${errorMessage(err)}`);
      reply.map.header = getHeaderMsg();
      reply.map.header.frame_id = frameId;
    }
    response.send(reply);
  }
}
