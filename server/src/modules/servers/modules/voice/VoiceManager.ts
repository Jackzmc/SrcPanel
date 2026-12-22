import Logger, { PinoLogger } from "#/util/logger.js";
import type { VoiceUser } from "@srcpanel/common/Server";
import type Server from "../../Server.js";
import { LiveRecordResponse } from "@srcpanel/common/Live";

/**
 * Handles voice state
 */
export class VoiceManager {
  #log: PinoLogger;
  #server: Server;

  #members: VoiceUser[] = [];

  constructor(server: Server) {
    this.#server = server;
    this.#log = Logger.child({ name: `Server/${server.id}/Voice` });
  }

  /**
   * Is there any voice members
   */
  get isActive() {
    return this.#members.length > 0;
  }

  /**
   * Returns a copy of the current known voice members
   */
  get members() {
    return structuredClone(this.#members);
  }

  /**
   * Update the state of a connected user
   * @param user
   * @param connected is user connected
   */
  markVoiceConnection(user: VoiceUser, connected: boolean) {
    const memberIndex = this.#members.findIndex(
      (m) => m.id === user.id,
    );
    if (connected) {
      // Connected
      if (memberIndex == -1) {
        this.#members.push(user);
        this.#server.plugin?.Socket?.send(
          LiveRecordResponse.VoiceState,
          user.id,
          user.name,
          true,
        );
        this.#server.ws.broadcast({
          type: "voice_state",
          userId: user.id,
          userName: user.name,
          connected: true,
        });
      }
    } else if (!connected && memberIndex > -1) {
      // Disconnected
      this.#members.splice(memberIndex, 1);
      this.#server.plugin?.Socket?.send(
        LiveRecordResponse.VoiceState,
        user.id,
        user.name,
        false,
      );
      this.#server.ws.broadcast({
        type: "voice_state",
        userId: user.id,
        userName: user.name,
        connected: false,
      });
    }
  }
}
