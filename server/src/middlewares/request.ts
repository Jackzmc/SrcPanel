import type { FastifyReply, FastifyRequest } from "fastify"
import type PanelPlayer from "../modules/users/Player.js"
import { ErrorWithCode } from "../util/index.js"
import SteamID from "steamid"
import type { UserPrivilegeCode } from "@srcpanel/common/Privileges"
import type { RequirePermissionOptions } from "../modules/users/User.js"

export function generateRequestAPI(req: FastifyRequest, reply: FastifyReply) {
    const params = {
        /**
         * Validates and returns a steamid from ':steamid' param
         * @returns 
         */
        steamid: function(): SteamID {
            let { steamid } = req.params as { steamid: string }
            if(!steamid || !steamid.startsWith("STEAM_")) {
                throw new InvalidSteamID()
            } else if(steamid.length < 10) {
                throw new InvalidSteamID()
            }
            const id = new SteamID(steamid)
            if(id.accountid === 0) {
                throw new InvalidSteamID()
            }
            return id
        },
        /**
         * Gets a PanelPlayer or null if not found from a `:steamid` param
         */
        player: async function(): Promise<PanelPlayer | null> {
            const id = this.steamid()
            return await req.server.core.playerManager.fetch(id)
        },
        /**
         * Gets a PanelPlayer or throws if not found from a `:steamid` param
         */
        requirePlayer: async function(altMessage?: string): Promise<PanelPlayer> {
            const id = this.steamid()
            const player = await req.server.core.playerManager.fetch(id)
            if(!player) throw new ErrorWithCode("UNKNOWN_PLAYER", altMessage ?? "No user found", 404)
            return player
        }
    }

    /**
     * Requires permission or throws
     * @param checkCode 
     * @param options 
     * @returns used permission code
     */
    function requirePermission(
        checkCode: UserPrivilegeCode, 
        options?: RequirePermissionOptions
    ): UserPrivilegeCode {
        if(!req.user) throw reply.api.errors.notLoggedIn()
        const [code, granted] = req.user.requirePermission(checkCode, options)
        if(!granted) throw reply.api.errors.noPermission(code)
        return code
    }

    return { params, requirePermission }
}

export class InvalidSteamID extends ErrorWithCode {
    constructor() {
        super("INVALID_STEAMID", "SteamID is not valid", 400)
    }
}