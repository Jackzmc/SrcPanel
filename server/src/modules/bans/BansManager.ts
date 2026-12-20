import Logger, { PinoLogger } from '#/util/logger.js'
import { Pool } from 'mysql2/promise'
import * as Repo from './BansRepo.js'
import PlayerManager from '../users/PlayerManager.js'
import SteamID from 'steamid'
import type { APIBan, APIBanAppeal, ListAPIBan } from '@srcpanel/common/Ban'
import type AuthManager from '../auth/AuthManager.js'
import type { OauthProviderId } from '@srcpanel/common/User'

export default class BansManager {
    #pool: Pool
    #playerManager: PlayerManager
    #authManager: AuthManager

    constructor(pool: Pool, playerManager: PlayerManager, authManager: AuthManager) {
        this.#pool = pool
        this.#playerManager = playerManager
        this.#authManager = authManager
    }

    async getBan(banId: number): Promise<APIBan | null> {
        return await Repo.getBan(this.#pool, banId)
    }

    async getBans(options: Repo.GetBanOptions): Promise<ListAPIBan[]> {
        const bans = await Repo.getBans(this.#pool, options)
        // Resolve any names we don't have
        for(const ban of bans) {
            if(!ban.client.nameResolver && !ban.client.name && ban.client.id.startsWith("STEAM"))  {
                this.#playerManager.enqueueNameResolve(new SteamID(ban.client.id))
            }
            if(!ban.executor.nameResolver && !ban.executor.name && ban.executor.id.startsWith("STEAM"))  {
                this.#playerManager.enqueueNameResolve(new SteamID(ban.executor.id))
            }
            if(ban.executor.nameResolver === "provider" && ban.executor.provider) {
                ban.executor.name = await this.#authManager.oauth.getNameFromProvider(ban.executor.provider as OauthProviderId, ban.executor.id)
            }
        }
        return bans
    }

    async getBansForUser(steamid2: string): Promise<APIBan[]> {
        const bans = await Repo.getBansForUser(this.#pool, steamid2)
        for(const ban of bans) {
            if(ban.executor.nameResolver === "provider" && ban.executor.provider) {
                ban.executor.name = await this.#authManager.oauth.getNameFromProvider(ban.executor.provider as OauthProviderId, ban.executor.id)
            }
        }
        return bans
    }

    async getAppeals(banId: number): Promise<APIBanAppeal[]> {
        return await Repo.getAppeals(this.#pool, banId)
    }

    async getAppealsForUser(steamid2: string): Promise<APIBanAppeal[]> {
        return await Repo.getAppealsForUser(this.#pool, steamid2)
    }

    async insertBan(options: Repo.InsertBanOptions): Promise<number> {
        return await Repo.insertBan(this.#pool, options)
    }

    async insertBanAppeal(banId: number, message: string, ip: string): Promise<number> {
        return await Repo.insertBanAppeal(this.#pool, banId, message, ip)
    }

    async updateBan(banId: number, options: Repo.EditBanOptions): Promise<boolean> {
        return await Repo.updateBan(this.#pool, banId, options)
    }

    async deleteBan(banId: number): Promise<boolean> {
        return await Repo.deleteBan(this.#pool, banId)
    }
}