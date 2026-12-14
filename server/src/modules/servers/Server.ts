import {
  ServerAction,
  ServerAvailableFeatures,
  ServerInfo,
  ServerStatus,
  ServerStatusData,
  ServerStatusSource,
  VoiceUser,
} from "@srcpanel/common/Server";
import ConfigsFeature from "./features/Configs.js";
import ConsoleFeature from "./features/logs/Console.js";
import MetricsFeature from "./features/Metrics.js";
import PluginFeature from "./features/Plugin.js";
import RconFeature from "./features/Rcon.js";
import ServerGroup from "./groups/ServerGroup.js";
import { ActionResponse, IAction } from "./IAction.js";
import { GameDig } from "gamedig";
import SocketClientUser from "./websocket/WebsocketClient.js";
import {
  ClientOutPayload,
  Server_Status,
} from "@srcpanel/common/ServerWebsocket";
import { LiveRecordResponse } from "@srcpanel/common/Live";
import { resolveIPv4, tryResolveIPv4 } from "../../util/index.js";
import Logger, { PinoLogger } from "#/util/logger.js";
import {
  METRIC_SERVERS_STATUS_PLAYERS,
  METRIC_SERVERS_STATUS_STATE,
} from "../../modules/metrics/prometheus.js";
import User from "../users/User.js";
import { WebsocketManager } from "./websocket/WebsocketManager.js";

const MIN_REFRESH_TIME = 10_000;
const METRIC_INTERVAL_TIME = 1000 * 30; // 30s
const DNS_LOOKUP_INTERVAL_MS = 1000 * 60 * 15; // 15 min

export interface BaseServerData {
  id: string;
  name: string;
  hostname: {
    public: string;
    internal?: string;
  };
  port: number;
  type: string;
  cfgDirectory?: string;
  logsPath?: string;
  activityId?: string;
  sortOrder?: number;
  systemd?: {
    isUser: boolean;
    serviceName: string;
  };
  rcon?: {
    ip?: string;
    password?: string;
    port?: number;
  };
  tags: string[];
  actions?: ServerAction[];
}

export interface ConfigServerData extends BaseServerData {
  host: string; // required,
  systemd?: {
    isUser: boolean;
    serviceName: string;
  };
}

export interface ServerExtendedData extends BaseServerData {
  actions?: ServerAction[];
}

export interface CreateServerOptions {
  id: string;
  name?: string;
  public: {
    host: string;
    port: number;
  };
  /// Optional, overrides public host and/or port when used for internal purposes (ex: status)
  internal?: {
    host?: string;
    port?: number;
  };
  game?: string;
  cfgDirectory?: string;
  logsPath?: string;
  activityId?: string;
  sortOrder?: number;
  systemd?: {
    isUser: boolean;
    serviceName: string;
  };
  rcon?: {
    ip?: string;
    password: string;
    port?: number;
  };
  tags?: string[];
  actions?: ServerAction[];
}

export default abstract class Server implements IAction {
  protected _log: PinoLogger;
  protected _options: CreateServerOptions;
  protected _group: ServerGroup;

  // Optional / non-universal features:
  protected _rcon: RconFeature | null = null;
  protected _configs: ConfigsFeature | null = null;
  protected _logs: ConsoleFeature | null = null;
  // Core universal features (initalized here):
  protected _plugin: PluginFeature;
  protected _metrics: MetricsFeature;

  protected _actions: ServerAction[] = [];

  protected _status: ServerStatus;
  protected _online: boolean = false;
  protected _lastRefresh: number | null = null;
  protected _gameVersion: string | null = null;
  protected _appId: number | null = null;

  #gamedig: GameDig;

  #activeVoiceMembers: VoiceUser[];

  #metricsTimer: ReturnType<typeof setInterval>;
  /** ms timestamp for when ips updated */
  #ipLastResolvedTime: number = 0;

  #publicIp: string | null = null; // the resolved IP to show end users
  #internalIp?: string; // the resolved IP to use if set for internal requests (status) instead of internal

  #ws: WebsocketManager;

  constructor(
    group: ServerGroup,
    server: CreateServerOptions,
    gamedig: GameDig,
  ) {
    this._log = Logger.child({ name: `Server/${server.id}` });
    this.#activeVoiceMembers = [];
    this.#gamedig = gamedig;
    this._group = group;
    this._options = {
      id: server.id,
      name: server.name,
      public: server.public,
      internal: server.internal,
      game: server.game,
      tags: server.tags,
      sortOrder: server.sortOrder,
      activityId: server.activityId,
    };
    this._actions = [...group.Actions];
    if (server.actions) this._actions = [...this._actions, ...server.actions];
    // this._actions = group.Actions.map(a => {
    //   return {
    //     ...a,
    //     inherited: true
    //   } as ServerAction
    // })
    // if(server.actions) {
    //   this._actions = this._actions.concat(server.actions)
    // }
    this._status = {
      data: null,
      source: "",
      lastStatusTime: null,
      lastEmptyTime: null,
    };
    if (server.cfgDirectory) {
      this._configs = new ConfigsFeature(this, server.cfgDirectory);
    }
    if (server.rcon) {
      this._rcon = new RconFeature(this, {
        host: server.rcon.ip || this.internalIp,
        password: server.rcon.password,
        port: server.rcon.port,
      });
    }
    this._metrics = new MetricsFeature(this);
    this._plugin = new PluginFeature(this);
    this.#metricsTimer = setInterval(
      () => this.#recordMetrics(),
      METRIC_INTERVAL_TIME,
    );
    this.#ws = new WebsocketManager(this)
    this._log.debug("created");
  }

  async Init(): Promise<void> {
    // Resolve hostnames to IPa ddresses
    try {
      this.#publicIp =
        (await tryResolveIPv4(this._options.public.host)) ??
        this._options.public.host;
      if (this._options.internal?.host)
        this.#internalIp =
          (await tryResolveIPv4(this._options.internal?.host)) ?? undefined;
    } catch (err) {
      this._log.warn(
        {
          err,
          publicHost: this._options.public.host,
          internalHost: this._options.internal?.host,
        },
        "could not resolve IP address",
      );
    }

    await Promise.allSettled([
      this.console?.init(),
      this.rcon?.init(),
      this.configs?.init(),
      this.plugin?.init(),
      this.metrics?.init(),
    ]);
    // this._log.trace({ activityId: this.activityLogId, info: this.info, features: this.features, actions: this._actions.map(a => a.name) }, "initialized")
  }

  // Called by metrics timer every METRIC_INTERVAL_TIME ms
  #recordMetrics() {
    const [tx, rx] = [
      this._plugin.totalRecordsSent,
      this._plugin.totalRecordsReceived,
    ];
    this._metrics.recordRecordCounts(tx, rx);

    this._metrics.recordViewerCount(this.ws.viewers);
  }

  get console(): ConsoleFeature | null {
    return this._logs;
  }
  get rcon(): RconFeature | null {
    return this._rcon;
  }
  get configs(): ConfigsFeature | null {
    return this._configs;
  }
  get plugin(): PluginFeature {
    return this._plugin;
  }
  get metrics(): MetricsFeature {
    return this._metrics;
  }

  get ws(): WebsocketManager {
    return this.#ws
  }

  /** If an internal ip is set, returns that, otherwise public IP */
  get internalIp(): string {
    return this.#internalIp ?? this.#publicIp!;
  }
  get internalPort(): number {
    return this._options.internal?.port ?? this._options.public.port;
  }
  get publicIp() {
    return this.#publicIp;
  }

  get id(): string {
    return this._options.id;
  }
  get name(): string | undefined {
    return this._options.name;
  }
  /**
   * The public hostname of server
   */
  get host(): string {
    return this._options.public.host;
  }
  /**
   * The internal hostname of server, or the public hostname if not set
   */
  get #internalHost(): string {
    return this._options.internal?.host ?? this.host
  }
  get ip(): string {
    return this.#publicIp!;
  }
  get port(): number {
    return this._options.public.port;
  } 
  /** The game type, matching gamedig's type */
  get game(): string {
    return this._options.game ?? this._group.Game!;
  }
  get actions(): ServerAction[] {
    return this._actions;
  }
  get sortOrder(): number {
    return this._options.sortOrder ?? 0;
  }
  get group() {
    return this._group;
  }
  get tags(): string[] {
    return this._options.tags ?? [];
  }
  get info(): ServerInfo {
    return {
      game: this.game,
      type: this.game,
      features: this.features,
      actions: this.actions,
      online: this._online,
      status: this._status,
      tags: this.tags,
      sortOrder: this.sortOrder,
      port: this._options.public.port,
      id: this._options.id,
      name: this._options.name,
      ip: this.ip,
      appid: this.AppId,
      version: this.GameVersion,
    };
  }

  /**
   * Can this server perform commands (has rcon support, plugin support, or running on docker)
   *
   * @readonly
   * @type {boolean}
   */
  abstract get canPerformCommands(): boolean;

  /**
   * Returns the unix timestamp of when the server was started, if known.
   * @readonly
   */
  abstract get startTime(): number | null;

  /**
   * Returns the server uptime in seconds, if known
   * @readonly
   */
  get uptime(): number | null {
    if (!this.startTime) return null;
    return Date.now() / 1000 - this.startTime;
  }

  get online() {
    return this._online;
  }

  /**
   * Returns the unix timestamp of the last time the status was updated, if any.
   * @readonly
   */
  get lastStatusTime(): number | null {
    return this._status.lastStatusTime;
  }

  get status(): ServerStatus {
    return this._status;
  }

  /**
   * The number of seconds that this server has been detected empty, if known
   * @readonly
   * @type {number}
   */
  get emptyTime(): number | null {
    if (!this._status || !this._status.lastEmptyTime) return null;
    return Date.now() / 1000 - this._status.lastEmptyTime;
  }

  get activityLogId() {
    return this._options.activityId;
  }

  /** Current version of game server reported by the game plugin if available */
  get GameVersion(): string | null {
    return this._gameVersion;
  }

  /** The appid reported by the game plugin if available */
  get AppId(): number | null {
    return this._appId;
  }

  /**
   * Sets the known game information
   * @param appid steam appid, if any
   * @param version version string (any format)
   */
  setGameInfo(appid: number | null, version: string) {
    this._appId = appid;
    this._gameVersion = version;
  }

  /** Returns all features server supports currently */
  public get features(): ServerAvailableFeatures {
    return {
      rcon: this.rcon?.available ?? false,
      logs: this.console?.available ?? false,
      configs: this.configs?.available ?? false,
      plugin: this.plugin?.available ?? false,
      metrics: this.metrics?.available ?? false,
      docker: false,

      performCommands: this.canPerformCommands,
      canStart: false,
    };
  }

  /**
   * Starts the server, if possible
   */
  abstract start(): Promise<void>;
  /**
   * Stops the server
   * @param force if false, players online may stop the operation, if true, stop is forced
   */
  abstract stop(force: boolean): Promise<boolean>;

  /**
   * Perform a specific command on the server
   * @param command the command
   * @param namespace the namespace to run as ('builtin', or 'default')
   * @param runAsUser (unused) an optional user to run the command as, checking for permissions 
   */
  abstract performAction(
    command: string,
    namespace: string,
    runAsUser?: User,
  ): Promise<ActionResponse>;

  /**
   * Trigger an update of internal data (status update, DNS IP addr resolv.)
   * @param forceUpdateStatus if true, forces status to update
   * @returns
   */
  async update(forceUpdateStatus: boolean = false): Promise<void> {
    // Only get status via gamedig if there's no plugin/live connection
    if (!this.plugin || !this.plugin.authenticated)
      await this.getGamedigStatus(
        forceUpdateStatus,
      );

    if (Date.now() - this.#ipLastResolvedTime >= DNS_LOOKUP_INTERVAL_MS)
      await this.#updateIPs();
  }

  /**
   * Updates the resolved internal and public IPs
   */
  async #updateIPs(): Promise<void> {
    this._log.trace("updating ip addresses");

    try {
      const ip = await resolveIPv4(this._options.public.host);
      if (ip) {
        if (ip != this.#publicIp)
          this._log.info({ ip: ip, oldIp: this.#publicIp }, "updated public ip");
        this.#publicIp = ip;
      }
    } catch (err) {
      this._log.warn(
        { err, host: this._options.public.host },
        "error resolving public ip",
      );
    }

    if (this._options.internal?.host) {
      try {
        const ip = await resolveIPv4(this._options.internal.host);
        if (ip) {
          if (ip != this.#internalIp)
            this._log.info(
              { ip: ip, oldIp: this.#internalIp },
              "updated internal ip",
            );
          this.#internalIp = ip;
        }
      } catch (err) {
        this._log.warn(
          { err, host: this._options.internal.host },
          "error resolving internal ip",
        );
      }
    }

    this.#ipLastResolvedTime = Date.now();
  }

  /**
   * Gets the latest status from gamedig (query protocol)
   * @param bypassCache 
   * @param type 
   * @param host 
   * @param port 
   * @returns 
   */
  protected async getGamedigStatus(
    bypassCache: boolean,
  ) {
    const now = Date.now();
    if (
      !bypassCache &&
      this._lastRefresh &&
      now - this._lastRefresh < MIN_REFRESH_TIME
    )
      return;
    this._lastRefresh = now;
    try {
      const state = await this.#gamedig.query({
        type: this.game,
        host: this.internalIp,
        port: this.internalPort,
        givenPortOnly: true,
        socketTimeout: 3000,
        attemptTimeout: 5000,
      });
      const raw = state.raw as any;
      this.updateStatus(
        {
          players: state.players
            .filter((p) => p.name && p.name.length > 0) // Some names are just "", assumingly bots?
            .map((p) => p.name!),
          maxplayers: state.maxplayers,
          map: state.map,
          gamemode: raw.tags ? raw.tags[0] : undefined,
        },
        "gamedig",
      );
      this._online = true;
    } catch (err: any) {
      // this._log.trace({ id: this.id, host, port, type }, "gamedig", err.stack)
      if (!err.message.includes("Failed all ")) {
        this._log.error({ err, host: this.#internalHost }, `gamedig error`);
      }
      this.updateStatus(null, "gamedig");
    }
  }

  /**
   * Updates the recorded status of the server
   * @param data 
   * @param source Where this information came from (gamedig, live plugin, etc)
   */
  updateStatus(
    data: ServerStatusData | null = null,
    source: ServerStatusSource,
  ) {
    // console.log(this.id, source, data)
    this._status.data = data;
    this._status.source = source;
    this._status.lastStatusTime = Date.now() / 1000;
    // Currently each record causes "live" + "status" payloads to be sent, possibly ignore?
    this.#ws.broadcast({
      type: "status",
      status: this._status,
      online: this.online,
    } as Server_Status);
    if (data) {
      if (data.players.length === 0) {
        if (this._status.lastEmptyTime == null)
          this._status.lastEmptyTime =
            data.players.length === 0 ? Date.now() / 1000 : null;
      } else {
        this._status.lastEmptyTime = null;
      }
    }
    if (this.metrics.available && this.metrics.hasInflux) {
      this.metrics.recordStatus(data, source);
    }

    const promLabels = {
      server_id: this.id,
      type: this.game,
    };

    if (source == "gamedig") {
      METRIC_SERVERS_STATUS_STATE.set(promLabels, data != null ? 1 : 0);
    }
    if (data)
      METRIC_SERVERS_STATUS_PLAYERS.set(promLabels, data.players.length);
  }

  /**
   * Update the state of a connected user
   * @param user 
   * @param connected is user connected
   */
  markVoiceConnection(user: VoiceUser, connected: boolean) {
    const memberIndex = this.#activeVoiceMembers.findIndex(
      (m) => m.id === user.id,
    );
    if (connected) {
      // Connected
      if (memberIndex == -1) {
        this.#activeVoiceMembers.push(user);
        this.plugin?.Socket?.send(
          LiveRecordResponse.VoiceState,
          user.id,
          user.name,
          true,
        );
        this.#ws.broadcast({
          type: "voice_state",
          userId: user.id,
          userName: user.name,
          connected: true,
        });
      }
    } else if (!connected && memberIndex > -1) {
      // Disconnected
      this.#activeVoiceMembers.splice(memberIndex, 1);
      this.plugin?.Socket?.send(
        LiveRecordResponse.VoiceState,
        user.id,
        user.name,
        false,
      );
      this.#ws.broadcast({
        type: "voice_state",
        userId: user.id,
        userName: user.name,
        connected: false,
      });
    }
  }
  
  get isVoiceActive() {
    return this.#activeVoiceMembers.length > 0;
  }

  get voiceMembers(): VoiceUser[] {
    return this.#activeVoiceMembers;
  }
}
