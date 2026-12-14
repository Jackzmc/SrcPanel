import { WebSocket } from "@fastify/websocket";
import User from "../../../users/User.js";
import type { ServerOutPacket, ServerOutPayload } from '@srcpanel/common/ServerWebsocket';
import { FastifyRequest } from "fastify";

/**
 * A client connected to websocket
 */
export default class SocketClientUser {
    #socket: WebSocket
    #user: User
    // eslint-disable-next-line no-unused-private-class-members
    #req: FastifyRequest
    constructor(socket: WebSocket, user: User, req: FastifyRequest) {
        this.#socket = socket;
        this.#user = user;
        this.#req = req
    }

    get socket() {
        return this.#socket;
    }

    get user() {
        return this.#user;
    }

    /** Sends a specific payload */
    send(payload: ServerOutPayload) {
        this.socket.send(JSON.stringify({
            millis: Date.now(),
            ...payload,
        }));
    }

    /** Sends an error payload */
    sendError(errorCode: string, message?: string) {
        this.send({
            type: "error",
            error: errorCode,
            message
        })
    }
}