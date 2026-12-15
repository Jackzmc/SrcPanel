import type { UserNotification, UserNotificationOptions } from "@srcpanel/common/User";
import type { NotificationCallback } from "./AuthManager.js";
import type AuthManager from "./AuthManager.js";
import type SteamID from "steamid";
import { TABLE_PREFIX, type DBPool } from "../../core/database.js";
import type { RowDataPacket } from "mysql2";

export default class AdminNotifications {
    #notifySubs: Map<NotificationCallback, SteamID> = new Map()
    #authMngr: AuthManager
    #db: DBPool

    constructor(authManager: AuthManager, db: DBPool) {
        this.#authMngr = authManager
        this.#db = db
    }

    /**
     * Returns all notifications for a user
     * @param steamid
     * @returns 
     */
    public async getForUser(steamid: SteamID): Promise<UserNotification[]> {
        const [rows] = await this.#db.execute<RowDataPacket[]>(
            `SELECT * FROM ${TABLE_PREFIX}_user_notifications WHERE SUBSTRING(steamid, 9) = SUBSTRING(?, 9)`, 
            [ steamid.getSteam2RenderedID() ]
        )
        return rows.map(row => {
            return {
                timestamp: row.timestamp,
                message: row.message,
                link: row.link,
                level: row.level
            } 
        })
    }

    subscribe(steamid: SteamID, callback: NotificationCallback) {
        this.#notifySubs.set(callback, steamid) 
        return () => {
            this.#notifySubs.delete(callback)
        }
    }

    #notifyNotificationSubscribers(steamid: SteamID, notification: UserNotification) {
        for(const [callback, nSteamId] of this.#notifySubs.entries()) {
            if(steamid.accountid == nSteamId.accountid) {
                callback(notification)
            }
        }
    }

    /**
     * Create a notification for a user
     *
     * @param steamid admin's steamid
     * @param message
     * @param [options={}]
     */
    public async addForUser(steamid: SteamID, message: string, options: UserNotificationOptions = {}) {
        await this.#db.execute(
            `INSERT INTO ${TABLE_PREFIX}_user_notifications (steamid, message, link) VALUES (?, ?, ?)`,
            [ steamid.getSteam2RenderedID(), message, options.link ?? null ]
        )
        this.#notifyNotificationSubscribers(steamid, {
            timestamp: Math.round(Date.now()/1000),
            message,
            link: options.link,
            level: options.level
        })
    }

    /**
     * Sends a notification to all admins
     *
     * @param {string} message the message
     * @param {string?} [permission] The permission admin must have, or blank for none
     * @param {UserNotificationOptions} [options={}]
     */
    public async notifyAllAdmins(message: string, permission: string | null, options: UserNotificationOptions = {}) {
        // We manually call pool because we are sending many in bulk
        const conn = await this.#db.getConnection()
        await conn.beginTransaction()
        for(const admin of Object.values(this.#authMngr.getAdmins())) {
            if(!permission || this.#authMngr.permissions.hasPermission(admin, permission)) {
                await conn.execute(
                    `INSERT INTO ${TABLE_PREFIX}_user_notifications (steamid, message, link) VALUES (?, ?, ?)`,
                    [ admin.identity, message, options.link ?? null ]
                )
                this.#notifyNotificationSubscribers(admin.identity, {
                    timestamp: Math.round(Date.now()/1000),
                    message: message,
                    link: options.link,
                })
            }
        }
        await conn.commit()
        conn.release()
    }


    /**
     * Clears all notifications from a user
     *
     * @param steamid
     */
    public async clearForUser(steamid: SteamID) {
        await this.#db.execute(
            `DELETE FROM ${TABLE_PREFIX}_user_notifications WHERE SUBSTRING(steamid, 9) = SUBSTRING(?, 9)`,
            [ steamid.getSteam2RenderedID() ]
        )
    }
}