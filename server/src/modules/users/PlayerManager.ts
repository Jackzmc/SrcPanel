import { Pool, RowDataPacket } from "mysql2/promise";
import SteamID from "steamid";
import UserManager from "./UserManager.js";
import { TABLE_PREFIX } from "../../core/database.js";
import AuthManager from "../auth/AuthManager.js";
import { formatPlayer } from "./utils.js";
import PanelPlayer from "./Player.js";
import LRU from 'quick-lru'
import TaskManager from "../tasks/TaskManager.js";
import CacheManager from "../CacheManager.js";
import Logger from '#/util/logger.js'

const log = Logger.child({ name: "PlayerManager" })

const CACHE_TTL = 1000 * 60 * 5
const CACHE_KEY = "resolve.names"

const NAME_CACHE_TASK_INTERVAL_MIN = 30

interface IShutdown {
    onShutdown(): Promise<void>;
}


export default class PlayerManager implements IShutdown {
    static #instance: PlayerManager
    static get instance() { return this.#instance }

    #db: Pool
    #authMngr: AuthManager
    #playerCache: LRU<bigint, PanelPlayer> = new LRU({ maxAge: CACHE_TTL, maxSize: 1000 })
    #missingNameQueue: Set<bigint> // prob moved to usermanager?
    private constructor(db: Pool, authMngr: AuthManager, queue: Set<bigint>) {
        PlayerManager.#instance = this
        this.#db = db
        this.#authMngr = authMngr
        this.#missingNameQueue = queue
    }

    static async create(db: Pool, authMngr: AuthManager) {
        const queueSet = await CacheManager.instance.get<number[]>(CACHE_KEY)
        const queue = queueSet?.map(acctId => new SteamID(acctId.toString()).getBigIntID()) ?? []

        const manager = new PlayerManager(db, authMngr, new Set(queue))
        const task = TaskManager.Instance.register("resolveNames", () => manager.resolveNames())
        TaskManager.Instance.scheduleRepeating(task, { minutes: NAME_CACHE_TASK_INTERVAL_MIN })
        return manager
    }

    async onShutdown() {
        const saveData = [...this.#missingNameQueue.values()].map(s => new SteamID(s).accountid)
        await CacheManager.instance.set(CACHE_KEY, saveData)
    }

    enqueueNameResolve(steamid: SteamID) {
        log.debug({ size: this.#missingNameQueue.size }, "enqueued " + steamid.getSteam2RenderedID())
        this.#missingNameQueue.add(steamid.getBigIntID())
        // If we hit our minimum, then we can run immediately
        if(this.#missingNameQueue.size === 100) {
            const task = TaskManager.Instance.get("resolveNames")
            task?.execute()
        }
    }

    get #queueSteamIds(): SteamID[] {
        return this.#missingNameQueue.keys().map(int => new SteamID(int)).toArray()
    }
    
    /**
     * Processes names in the resolve queue
     */
    async resolveNames() {
        if(this.#missingNameQueue.size == 0) return
        log.info({ size: this.#missingNameQueue.size }, "resolving name queue")
        await UserManager.instance.fetchUsers(this.#queueSteamIds)
    }

    get(steamid: SteamID): PanelPlayer {
        const bigint = steamid.getBigIntID()
        if(this.#playerCache.has(bigint))
            return this.#playerCache.get(bigint)!
        const player = new PanelPlayer(this.#db, this.#authMngr, steamid)
        this.#playerCache.set(bigint, player)
        return player
    }

    /**
     * Search for players by a query
     * @param query 
     * @param limit number of players to get
     * @returns lsit of players, with their player entry prepopulated
     */
    async findPlayers(query: string, limit = 10): Promise<PanelPlayer[]> {
        const [rows] = await this.#db.execute<RowDataPacket[]>(
            `SELECT
                steamid_part,
                last_name as name,
                last_country as country,
                last_region as region,
                create_time as create_time,
                last_join_time as last_join_time,
                avatar_hash as avatar_hash,
                (SELECT COUNT(*) FROM notes WHERE SUBSTRING(notes.steamid, 9) = u.steamid_part) as notes_count,
                (SELECT COUNT(*) FROM bans WHERE SUBSTRING(bans.steamid, 9) = u.steamid_part) as bans_count,
                (SELECT COUNT(*) FROM sm_admins
                    WHERE SUBSTRING(sm_admins.identity,9) = u.steamid_part
                ) as is_admin
            FROM view_${TABLE_PREFIX}_user u
            WHERE steamid_part = SUBSTRING(:query, 9) 
                OR last_name LIKE CONCAT('%', :query, '%')
            ORDER BY last_join_time DESC
            LIMIT :limit`,
            { query, limit }
        )
        return rows
            .map(row => {
                const steamid = new SteamID(`STEAM_0:${row.steamid_part}`)
                const playerData = formatPlayer(steamid, row)
                // Side effects but oh well
                if(!playerData.name || !playerData.avatarHash) this.enqueueNameResolve(steamid)
                const player = new PanelPlayer(this.#db, this.#authMngr, steamid, playerData)
                this.#playerCache.set(steamid.getBigIntID(), player)
                return player
            })
    }

    /**
     * Returns players who have recently played
     * @param options 
     * @param page page to access, starting at 1
     * @param limit 
     */
    async getRecent(options: { server?: string, ignoreSteamID?: string }, page = 1, limit = 50): Promise<{ player: PanelPlayer, server: string }[]> {
        const offset = (page - 1) * limit
        const [rows] = await this.#db.execute<RowDataPacket[]>(
            `SELECT
                l.client,
                u.last_name AS name,
                u.last_country AS country,
                last_region AS region,
                u.create_time AS create_time,
                u.last_join_time AS last_join_time,
                l.server,
                u.avatar_hash as avatar_hash,
                (SELECT COUNT(*) FROM notes WHERE notes.steamid = l.client) AS notes_count,
                (SELECT COUNT(*) FROM bans  WHERE bans.steamid  = l.client) AS bans_count,
                (SELECT COUNT(*)
                    FROM sm_admins
                    WHERE SUBSTRING(sm_admins.identity, 9) = SUBSTRING(l.client, 9)
                    LIMIT 1
                ) AS is_admin
                FROM (
                    SELECT l.*,
                        ROW_NUMBER() OVER (
                            PARTITION BY SUBSTRING(l.client, 9)
                            ORDER BY l.timestamp DESC
                        ) AS rn
                    FROM activity_log l
                    WHERE l.timestamp >= UNIX_TIMESTAMP(DATE_SUB(NOW(), INTERVAL 30 DAY))
                        AND l.type = 'JOIN'
                        AND l.target IS NULL
                        AND l.server = IFNULL(?, l.server)
                        AND SUBSTRING(l.client, 9) != SUBSTRING(IFNULL(?, ''), 9)
                ) l
                LEFT JOIN view_${TABLE_PREFIX}_user u ON SUBSTRING(l.client, 9) = u.steamid_part
                WHERE l.rn = 1
                ORDER BY l.timestamp DESC
                LIMIT ? OFFSET ?`,
            [options.server || null, options.ignoreSteamID || null, limit, offset]
        )

        return rows.map(row => {
            const steamid = new SteamID(row.client)
            const playerEntry = formatPlayer(steamid, row)
            // Side effects but oh well
            if(!playerEntry.name || !playerEntry.avatarHash) this.enqueueNameResolve(steamid)
            const player = new PanelPlayer(this.#db, this.#authMngr, steamid, playerEntry)
            const server = row.server
            return { player, server }
        })

    }
}