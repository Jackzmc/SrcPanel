import type SteamID from "steamid"
import { doTransaction, TABLE_PREFIX, type DBPool } from "../../core/database.js"
import type AuthManager from "./AuthManager.js"
import type { APIKey } from "@srcpanel/common/User"
import type { ResultSetHeader, RowDataPacket } from "mysql2"
import QuickLRU from "quick-lru"
import Crypto from 'node:crypto'

export default class APIKeyManager {
    #authMngr: AuthManager
    #db: DBPool

    #keyCache: QuickLRU<string, APIKey>

    constructor(authManager: AuthManager, db: DBPool) {
        this.#authMngr = authManager
        this.#db = db
        this.#keyCache = new QuickLRU<string, APIKey>({ 
            maxSize: 100, 
            maxAge: 1000 * 60 * 60 * 24 * 7 * 1 
        });
    }

    /**
     * (Re-)generates an API key for a user, deleting their old one if it exists.
     * @param steamid steamid
     * @returns 
     */
    public async create(steamid: SteamID): Promise<APIKey> {
        const id = Crypto.randomBytes(32).toString('hex')
        await doTransaction(this.#db, async tx => {
            // Revoke previous key
            await tx.execute<ResultSetHeader>(
                `DELETE FROM ${TABLE_PREFIX}_apikeys WHERE SUBSTRING(steamid, 9) = SUBSTRING(?, 9)`,
                [ steamid.getSteam2RenderedID() ]
            )

            await tx.execute<ResultSetHeader>(
                `INSERT INTO ${TABLE_PREFIX}_apikeys (id, steamid, perms, created, lastUsed) VALUES (?, ?, 0, UNIX_TIMESTAMP(), UNIX_TIMESTAMP())`,
                [ id, steamid.getSteam2RenderedID() ]
            
            )
        })

        const created = Math.floor(Date.now() / 1000)
        return {
            id,
            steamid: steamid.getSteam2RenderedID(),
            created,
            lastUsed: created,
            perms: 0
        }
    }

    /**
     * Gets the generated API key by its id from cache, or from database if exists
     * @param id the API key id
     * @returns 
     */
    public async get(id: string): Promise<APIKey|null> {
        let apikey = this.#keyCache.get(id)
        if(!apikey) {
            const [rows] = await this.#db.execute<RowDataPacket[]>(
                `SELECT * FROM ${TABLE_PREFIX}_apikeys WHERE id = ?`, 
                [id]
            )
            if(rows.length == 0) return null
            apikey = {
                id: rows[0].id,
                steamid: rows[0].steamid,
                perms: rows[0].perms,
                created: rows[0].created,
                lastUsed: rows[0].lastUsed
            }
            this.#keyCache.set(id, apikey)
        }
        return apikey
    }

    /**
     * Gets the generated API key, if exist, for a user
     * @param steamid
     * @returns 
     */
    public async getForUser(steamid: SteamID): Promise<APIKey|null> {
        const [rows] = await this.#db.execute<RowDataPacket[]>(
            `SELECT * FROM ${TABLE_PREFIX}_apikeys WHERE SUBSTRING(steamid, 9) = SUBSTRING(?, 9)`,
            [ steamid.getSteam2RenderedID() ]
        )
        return rows.length > 0 ? {
            id: rows[0].id,
            steamid: rows[0].steamid,
            perms: rows[0].perms,
            created: rows[0].created,
            lastUsed: rows[0].lastUsed
         } : null
    }
}