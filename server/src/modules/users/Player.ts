import { Pool, RowDataPacket } from "mysql2/promise";
import SteamID from "steamid";
import { TABLE_PREFIX } from "#/core/database.js";
import AuthManager from "../auth/AuthManager.js";
import { formatPlayer } from "./utils.js";
import PlayerManager from "./PlayerManager.js";
import type { PlayerEntry } from "@srcpanel/common/User";

/**
 * determine:
 * [A] fetch player always but just rely on cache
 * [B] make you getEntry() and it can fail if no player?
 */
export default class PanelPlayer {
    #db: Pool
    #steamid: SteamID
    #cachedEntry?: PlayerEntry
    #authMngr: AuthManager
    constructor(db: Pool, authMngr: AuthManager, steamid: SteamID, player?: PlayerEntry) {
        this.#db = db
        this.#authMngr = authMngr
        this.#steamid = steamid
        this.#cachedEntry = player
    }

    get steamid(): SteamID { return this.#steamid }
    get steamid2(): string { return this.#steamid.getSteam2RenderedID() }

    get cachedEntry() { return this.#cachedEntry }

    async getEntry(cached = true): Promise<PlayerEntry | null> {
        if(!this.#cachedEntry || !cached) {
            const [rows] = await this.#db.execute<RowDataPacket[]>(
                `SELECT
                    steamid_part,
                    u.last_name as name, 
                    u.last_country as country, 
                    u.last_region as region,
                    u.last_ip as ip,
                    u.create_time as firstJoinDate, d
                    u.last_join_time as lastJoinDate,
                    u.avatar_hash as avatar_hash,
                    (SELECT COUNT(*) FROM notes WHERE SUBSTRING(notes.steamid, 9) = steamid_part) as notesCount,
                    (SELECT COUNT(*) FROM bans WHERE SUBSTRING(bans.steamid, 9) = steamid_part) as bansCount,
                    (SELECT COUNT(*) FROM sm_admins
                        WHERE SUBSTRING(sm_admins.identity,9) = steamid_part
                        LIMIT 1
                    ) as isAdmin
                FROM view_${TABLE_PREFIX}_user u
                WHERE steamid_part = SUBSTRING(?, 9) 
                LIMIT 1`,
                [ this.steamid2 ]
            )
            // TODO: is this okay? we don't want to have to fetch an entry if its not actually used (but rather calling getBans)
            if(rows.length === 0) return null
            this.#cachedEntry = formatPlayer(this.steamid, rows[0])
            if(!this.#cachedEntry.name || !this.#cachedEntry.avatarHash) PlayerManager.instance.enqueueNameResolve(this.steamid)
        }
        return this.#cachedEntry
    }
}


