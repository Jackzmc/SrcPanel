import type { AdminData } from "@srcpanel/common/User";
import type AuthManager from "./AuthManager.js";
import type { UserPrivilegeCode } from "@srcpanel/common/Privileges";
import { minimatch } from "minimatch";
import { TABLE_PREFIX, type DBPool } from "../../core/database.js";
import type { RowDataPacket } from "mysql2";
import SteamID from "steamid";
import Logger, { type PinoLogger } from "#/util/logger.js";

const log = Logger.child({ name: "AdminPermissions" })

export default class AdminPermissions {
    #authMngr: AuthManager
    #db: DBPool
    constructor(authManager: AuthManager, db: DBPool) {
        this.#authMngr = authManager
        this.#db = db
    }

    /**
     * Get permissions for a user by admin id or SteamID
     * @param adminId admin id, or steamid
     * @returns set of privileges, or null if invalid admin 
     */
    public async get(adminId: number | SteamID): Promise<Set<UserPrivilegeCode> | null> {
        if(adminId instanceof SteamID) {
            const admin = this.#authMngr.getAdmin(adminId.getSteam2RenderedID())
            if(!admin) return null 
            adminId = admin.id
        } else if(!this.#authMngr.isAdminId(adminId)) {
            return null
        }
        const [rows] = await this.#db.execute<RowDataPacket[]>(`
            SELECT code FROM ${TABLE_PREFIX}_permissions 
            WHERE admin_id = ?`,
            [ adminId ]
        )
        return new Set(rows.map(row => row.code))
    }

    public hasPermission(admin: AdminData, permission: string) {
        if(process.env.DEBUG_DISABLE_PERMISSION_SYSTEM) return true
        for(const perm of admin.permissions.codes) {
            if(AdminPermissions.isPermissionGranted(permission as UserPrivilegeCode, perm)) return true
        }
        return false
    }

    /**
     * Determines if 'code' has permission against 'matchCode'
     * @date 7/6/2023 - 10:52:10 AM
     *
     * @public
     * @static
     * @param {string} matchCode The permission to check access for 
     * @param {string} pattern The permission to check against matchCode
     */
    public static isPermissionGranted(matchCode: UserPrivilegeCode, pattern: string) {
        if(process.env.DEBUG_DISABLE_PERMISSION_SYSTEM) return true
        log.debug({ matchCode, pattern }, "isPermissionGranted")
        return minimatch(matchCode, pattern)
    }

}