import { GameDig } from "gamedig";
import { CommandResultType } from "@srcpanel/common/Live";
import DynamicServerInstance from "./DynamicServerInstance.js";
import DockerLogs from "../features/logs/DockerLogs.js";
import ServerGroup from "../groups/ServerGroup.js";
import { ActionResponse, getFallbackCommandForbuiltin, IAction } from "../modules/IAction.js";
import Server, { CreateServerOptions } from "../Server.js";
import DynamicServerManager from "./DynamicServerManager.js";
import User from "../../users/User.js";
import type { GAME_TYPE } from "@srcpanel/common/Server";

const PERFORM_ACTION_TIMEOUT = 20_000

export default class DockerServer extends Server implements IAction {
  // TODO: merge DynamicServerInstance into this?
  // TODO: Console support
  #instance: DynamicServerInstance
  constructor(group: ServerGroup<DockerServer>, server: CreateServerOptions, instance: DynamicServerInstance) {
    // Game dig needs listen udp port to be set for bridged docker containers
    super(group, server, new GameDig({
      listenUdpPort: 27005
    }))
    this.#instance = instance
    this._logs = new DockerLogs(this, this.#instance.Container)
    // this.#instance.emit("start")
  }

  get canPerformCommands() {
    return true
  }

  get startTime() {
    return this.#instance.StartTime
  }

  get features() {
    return {
      ...super.features,

      docker: true,
      canStart: true
    }
  }

  public get ContainerInstance() {
    return this.#instance
  }

  public async start() {
    return await this.#instance.start()
  }

  public async stop(force: boolean = false) {
    return await this.#instance.stop(force)
  }

  async #performBuiltin(command: string) {
    switch (command) {
      case "start": {
        await this.start()
        break
      }
      case "stop": {
        await this.stop(false)
        break
      }
      case "requestStop": {
        await this.stop(true)
        break
      }
      case "delete":
        await this.stop(true)
        DynamicServerManager.Instance.unregisterInstance(this.#instance)
        this.#instance.Server!.group.removeServer(this)
        try {
          await this.#instance.Container.remove()
        } catch (err) {
          // weird error of already deleting, ignore
          if (!err.message.includes("removal of container")) throw err
        }
        break
      default:
        return false
    }
    return true
  }

  public async performAction(command: string, namespace: string, runAsUser?: User): Promise<ActionResponse> {
    if (namespace === "builtin") {
      // Try to run built in directly, and fallback to alternative command sent to server instead
      if (!await this.#performBuiltin(command)) {
        const cmd = getFallbackCommandForbuiltin(this.game as GAME_TYPE, command)
        if (!cmd) throw new Error(`Unable to run builtin:${command} via docker (no available command)`)
        command = cmd
      }
    } else if (namespace !== "default") {
      throw new Error("Unsupported namespace")
    }
    const stream = await this.#instance.Container.attach({
      stdin: true,
      stdout: true,
      stream: true
    })
    return new Promise((resolve, reject) => {
      stream.on('data', (chunk) => {
        const msg = chunk.toString()
        stream.end()
        resolve({
          type: CommandResultType.None,
          message: msg,
          result: 0
        })
      })

      setTimeout(() => {
        stream.end()
        reject(new Error("Action timed out"))
      }, PERFORM_ACTION_TIMEOUT)

      stream.write(command + "\n")
    })
  }

  public override async update(bypassCache = false) {
    // Don't need to do a refresh if we have plugin data
    if (!this.plugin || !this.plugin.authenticated)
      await this.getGamedigStatus(bypassCache)

    const state = await this.#instance.state()
    this._online = state.Running
  }

  _notifyEvent(event: ServerEvent) {
    if (event === ServerEvent.Started) {
      // Re-init console stream
      // this.Console?.init()
      this.metrics.addAnnotationX({
        x: Date.now(),
        label: {
          text: "Server started"
        }
      });
      // Recreate logger as necessary
      (this._logs! as DockerLogs).tryCreateReader();
    }
  }
}

export enum ServerEvent {
  Started,
  Stopped,
}
