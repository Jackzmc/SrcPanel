import type {
  ClientOutPayload,
  Server_Status,
  ServerOutPayload,
} from "@srcpanel/common/ServerWebsocket";
import type SocketClientUser from "./WebsocketClient.js";
import Logger, { PinoLogger } from "#/util/logger.js";
import type Server from "../../Server.js";
import { METRIC_SERVERS_LIVE_VIEWERS } from "../../../metrics/prometheus.js";

/**
 * Handles websocket (stream server changes) operations
 */
export class WebsocketManager {
  #clients: SocketClientUser[] = [];
  #log: PinoLogger;
  #server: Server;

  constructor(server: Server) {
    this.#server = server;
    this.#log = Logger.child({ name: `Server/${server.id}/WS` });
  }

  get viewers(): number {
    return this.#clients.length;
  }

  /**
   * Add websocket client subscription
   * @param client
   * @returns unsubscribe function
   */
  subscribe(client: SocketClientUser) {
    this.#log.debug("added client " + client.user.steamid2);
    this.#clients.push(client);
    // Send all data the client should know right away
    this.#broadcastStatus()
    this.#server.metrics.broadcastWSFullMetrics();
    this.#server.metrics.recordViewerCount(this.#clients.length);
    METRIC_SERVERS_LIVE_VIEWERS.inc({ server_id: this.#server.id });

    // Unsubscribe
    return () => {
      const indexOf = this.#clients.indexOf(client);
      if (indexOf > -1) {
        this.#log.debug("removed client " + client.user.steamid2);
        this.#clients.splice(indexOf, 1);
        METRIC_SERVERS_LIVE_VIEWERS.dec({ server_id: this.#server.id });
      }
      this.#server.metrics.recordViewerCount(this.#clients.length);
    };
  }

  #broadcastStatus() {
    this.broadcast({
      type: "status",
      status: this.#server.status,
      online: this.#server.online,
    } satisfies Server_Status);
  }

  broadcast(payload: ServerOutPayload) {
    this.#clients.forEach((client) => {
      client.send(payload);
    });
  }

  onRequest(client: SocketClientUser, payload: ClientOutPayload) {
    switch (payload.type) {
      // this.Console?.sendHistory(client)
      case "req_logs":
        this.#server.console?.sendHistory(client);
        break;
    }
  }
}
