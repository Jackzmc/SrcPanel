import { Rcon, RconOptions } from "rcon-client";
import Feature from "./Feature.js";
import Server from "../Server.js";
import { ActionResponse, getFallbackCommandForbuiltin, IAction } from "../modules/IAction.js";
import { CommandResultType } from "@srcpanel/common/Live";
import type { GAME_TYPE } from "@srcpanel/common/Server";

export default class RconFeature extends Feature implements IAction {
    #client?: Rcon
    #available: boolean = false
    #connected: boolean = false

    #options: RconOptions
    constructor(server: Server, options: RconOptions) {
      super("Rcon", server)
      this.#options = options
    }

    get available() {
        return this.#available
    }

    get Connected() {
        return this.#available && this.#connected
    }

    async init() {
        const pass = this.#options.password
        if(!pass) {
            this._log.warn(`No rcon password provided or found`)
            this.#available = false
        }
        this.#client = new Rcon(this.#options)
        try {
            await this.#client.connect()
            this._log.info(`Initial RCON connection successful`)
            this.#available = true
        } catch(err) {
            this._log.warn(`Initial RCON connection failed:`, err.message)
            this.#available = false
        }
    }

    /**
     * Attempts to reconnect if not already reconnected. Will do nothing if authenticated already.
     * @returns 
     */
    async reconnect(): Promise<boolean> {
      if(!this.#client) return false
      if(!this.#client.connected) {
        try {
          await this.#client.connect()
          this.#connected = true
          return true
        } catch(err) {
          this._log.warn(`Rcon connection failed:`, err.message)
          this.#connected = false
          return false
        }
      }
      return this.#connected
    }

    async disconnect() {
        await this.#client?.end()
        this.#connected = false
    }

    async performAction(command: string, namespace = "default"): Promise<ActionResponse> {
      if(!this.#client) throw new Error("Client not initaliazed")
      let cmd: string|null
      if(namespace === "builtin") {
        cmd = getFallbackCommandForbuiltin(this._server.game as GAME_TYPE, command)
        if(!cmd) throw new Error(`Unable to run builtin:${command} via rcon`)
      }
      else if(namespace !== "default") {
        throw new Error("Unsupported namespace")
      }
      const result = await this.#client.send(command)
      return {
        result: 1,
        type: CommandResultType.None,
        message: result
      }
    }
}