import { Pool, RowDataPacket } from "mysql2/promise";
import SteamID from "steamid";
import { TABLE_PREFIX } from "#/core/database.js";
import { formatPlayer } from "./utils.js";
import PlayerManager from "./PlayerManager.js";
import type { PlayerEntry } from "@srcpanel/common/User";

/**
 * determine:
 * [A] fetch player always but just rely on cache
 * [B] make you getEntry() and it can fail if no player?
 */
export default class PanelPlayer {
    #steamid: SteamID
    #entry: PlayerEntry
    constructor(steamid: SteamID, entry: PlayerEntry) {
        this.#steamid = steamid
        this.#entry = entry
        if(!entry.name || !entry.avatarHash) PlayerManager.instance.enqueueNameResolve(steamid)
    }

    static async fetch(db: Pool, steamid: SteamID): Promise<PanelPlayer | null> {
        const [rows] = await db.execute<RowDataPacket[]>(
            `SELECT
                steamid_part,
                u.last_name as name, 
                u.last_country as country, 
                u.last_region as region,
                u.last_ip as ip,
                u.create_time as first_join_time,
                u.last_join_time as last_join_time,
                u.avatar_hash as avatar_hash,
                (SELECT COUNT(*) FROM notes WHERE SUBSTRING(notes.steamid, 9) = steamid_part) as notes_count,
                (SELECT COUNT(*) FROM bans WHERE SUBSTRING(bans.steamid, 9) = steamid_part) as bans_count,
                (SELECT COUNT(*) FROM sm_admins
                    WHERE SUBSTRING(sm_admins.identity,9) = steamid_part
                    LIMIT 1
                ) as is_admin
            FROM view_${TABLE_PREFIX}_user u
            WHERE steamid_part = SUBSTRING(?, 9) 
            LIMIT 1`,
            [ steamid.getSteam2RenderedID() ]
        )
        if(rows.length === 0) return null
        const entry = formatPlayer(steamid, rows[0])
        return new PanelPlayer(steamid, entry)
    }

    get steamid(): SteamID { return this.#steamid }
    get steamid2(): string { return this.#steamid.getSteam2RenderedID() }

    get entry() { return this.#entry }
}


