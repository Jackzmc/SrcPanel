import { FastifyInstance, FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from "fastify"
import { sendMissingParamError } from "./responses.js"
import SteamID from "steamid"
import PlayerManager from "../modules/users/PlayerManager.js"

export const GUARD_REQUIRE_PLAYER = {
  register(fastify: FastifyInstance) {
    fastify.decorateRequest("steamid", null)
  },
  prehandler(): preHandlerAsyncHookHandler {
    return async (req: FastifyRequest, reply: FastifyReply) => {
      let { steamid } = req.params as { steamid: string }
      if(!steamid || !steamid.startsWith("STEAM_")) {
        return sendMissingParamError(reply, "steamid")
      } else if(steamid.length < 10) {
        return reply.status(400).send({ error: "INVALID_STEAMID", message: "SteamID is not valid" })
      }
      const id = new SteamID(steamid)
      if(id.accountid === 0) {
        return reply.status(400).send({ error: "INVALID_STEAMID", message: "SteamID is not valid" })
      }
      req.setDecorator("steamid", id)
    }
  },
  getSteamID: (req: FastifyRequest) => req.getDecorator<SteamID>("steamid"),
  getPlayer: async (req: FastifyRequest) => {
    return await PlayerManager.instance.fetch(req.getDecorator<SteamID>("steamid"))
  } 
}