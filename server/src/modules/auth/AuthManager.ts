import { Pool, RowDataPacket, ResultSetHeader } from "mysql2/promise";
import { FastifyReply, FastifyRequest } from 'fastify';
import { AdminData, AdminGroup, OauthProviderId, SessionData, ReadableAdminGroup, UserNotification, UserProfileData, APIKey } from '@srcpanel/common/User';
import { ReadableAdminData, UserOauthProviders, OauthProviderData } from '@srcpanel/common/User';
import { SteamInfo, UserPrivilegeCode } from  '@srcpanel/common/Privileges';
import { SteamUserDetails } from '@srcpanel/common/Share';
import SteamID from "steamid";
import FastGeoip from 'fast-geoip';
import { SESSION_VERSION } from '../../routes/auth/steam.js';
import SteamAPI from "../../util/steam.js";
import crypto from 'crypto'
import { OauthManager } from "./OauthManager.js";
import ConfigManager from "../ConfigManager.js";
import { OauthAuthData } from './OauthProvider.js';

import Logger from '#/util/logger.js'
import CacheManager from "../../modules/CacheManager.js";
import { doTransaction, TABLE_PREFIX } from "../../core/database.js";
import { ErrorWithCode } from "../../util/index.js";
import AdminNotifications from "./AdminNotifications.js";
import AdminPermissions from "./AdminPermissions.js";
import assert from "assert";
import APIKeyManager from "./APIKeyManager.js";
const log = Logger.child({ name: "AuthManager" })

interface AddAdminOptions {
    authtype: "steam" | "name" | "ip",
    identity: string,
    flags?: string,
    password?: string | null,
    name: string,
    immunity: number,
    codes: (UserPrivilegeCode|string)[],
    groupIds?: string[]
}


export type NotificationCallback = (notification: UserNotification) => void

export class UnauthorizedError extends ErrorWithCode {
    constructor() {
        super("UNAUTHORIZED", "No user is authenticated or apikey is invalid", 401)
    }
}

export default class AuthManager {
    #db: Pool
    #admins: Map<number, AdminData> = new Map()
    #adminIdMap: Map<SteamID, number> = new Map()
    #groups: Map<number, AdminGroup> = new Map()

    #steam: SteamAPI
    #config: ConfigManager
    #cache: CacheManager

    // TODO: providers need own manager
    // Caches the resolved name of a ban source such as discord:DISCORD_ID
    private providerNameCache: Map<string, string>

    #oauthManager: OauthManager
    #notifications: AdminNotifications
    #permissions: AdminPermissions
    #apikeys: APIKeyManager

    constructor(db: Pool, steam: SteamAPI, configManager: ConfigManager, cacheManager: CacheManager) {
        if(process.env.DEBUG_DISABLE_PERMISSION_SYSTEM) {
            log.warn("DEBUG_DISABLE_PERMISSION_SYSTEM set, permissions are ignored")
        }
        this.providerNameCache = new Map()
        this.#cache = cacheManager
        this.#db = db
        this.#steam = steam
        this.#config = configManager
        this.#oauthManager = new OauthManager(this, this.#config)
        this.#notifications = new AdminNotifications(this, db)
        this.#permissions = new AdminPermissions(this, db)
        this.#apikeys = new APIKeyManager(this, db)
    }

    get AdminCount() {
        return this.#admins.size
    }

    get oauth() {
        return this.#oauthManager
    }

    get notifications() {
        return this.#notifications
    }

    get permissions() {
        return this.#permissions
    }

    get apikeys() {
        return this.#apikeys
    }

    getDB() {
        return this.#db
    }

    async #loadCache() {
        try {
            const json = await this.#cache.get<any>("auth.data")
            this.#groups = json.groups
            this.#admins = json.admins
            for(const admin of Object.values(this.#admins)) {
                admin.permissions.codes = new Set(admin.permissions.codes)
            }
            log.info("Cache loaded successfully")
        } catch(err) {
            log.warn("failed to load cache: " + err)
        }
    }

    async #saveCache() {
        try {
            await this.#cache.set("auth.data", {
                timestamp_ms: Date.now,
                admins: this.#admins,
                groups: this.#groups
            })
        } catch(err: any) {
            log.warn(`Failed to save auth cache (${err.message})`)
        }
    }



    async Init() {
        // Load data from cache (possibly stale), but then load the fresh data in the background
        
        await this.#loadCache()
        // Don't block server starting when loading fresh data:
        this.FullRefresh()
    }

    async FullRefresh() {
        log.debug("Performing full refresh")
        let startTime = Date.now()
        await this.refreshGroups()
        const fetchGroupsTime = Date.now() - startTime

        startTime = Date.now()
        await this.refreshAdmins()
        const fetchAdminsTime = Date.now() - startTime

        log.info(`Fetched ${this.#admins.size} admins in ${(fetchAdminsTime).toFixed(1)} ms`)
        log.info(`Fetched ${this.#groups.size} groups in ${(fetchGroupsTime).toFixed(1)} ms`)
        await this.#saveCache()
    }

    /**
     * Checks if there is a logged in user for this request
     * @param req 
     * @returns 
     */
    async isAuthorized(req: FastifyRequest): Promise<boolean> {
        return req.user != undefined
    }

    /**
     * Verify a request is authorized with a valid admin
     * @param req 
     * @param reply unused
     * @returns true if verified
     */
    async verify(req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
        const authorized = await this.isAuthorized(req)
        if(!authorized) {
            throw new UnauthorizedError()
        }

        req.session.lastActive = Math.floor(Date.now() / 1000)
    
        return true
    }
    
    public isAdmin(steamid2: string): boolean {
        return this.getAdmin(steamid2) != undefined
    }

    /** Determine if an id is a valid admin id */
    public isAdminId(id: number): boolean {
        return this.getAdminById(id) != null
    }

    /** gets steamid from steamid2 formatted string
     * @deprecated use getAdmin2
     */
    public getAdmin(steamid2: string): AdminData | undefined {
        if(!steamid2) throw new Error("steamid2 is not defined")
        const steamid = new SteamID(steamid2) 
        return this.getAdmin2(steamid)
    }

    public getAdmin2(steamid: SteamID): AdminData | undefined {
        const id = this.#adminIdMap.get(steamid)
        if(!id) return
        return this.#admins.get(id)
    }

    public getAdminById(id: number): AdminData | undefined {
        return this.#admins.get(id)
    }

    /**
     * Gets a safe exported version of admin data. Sets are returned as arrays
     * @param steamid2 
     * @returns null if no admin
     */
    public getAdminExport(steamid2: string): ReadableAdminData | null {
        if(!steamid2) throw new Error("steamid2 is not defined")
        const admin = this.getAdmin(steamid2)
        if(!admin) return null
        return {
            id: admin.id,
            steamid: admin.identity,
            name: admin.name,
            groups: admin.groups.map(group => {
                return {
                    parentId: group.parentId,
                    id: group.id,
                    name: group.name,
                    codes: [...group.codes.values()],
                    immunity: group.immunity,
                    flags: group.flags,
                }
            }),
            permissions: {
                base: {
                    flags: admin.permissions.base.flags,
                    codes: [...admin.permissions.base.codes.values()],
                    immunityLevel: admin.permissions.base.immunityLevel,
                },
                flags: admin.permissions.flags,
                codes: [...admin.permissions.codes.values()],
                immunityLevel: admin.permissions.immunityLevel,
            },
        }
    }

    /**
     * Revoke admin privileges for user, deleting their admin entry
     * @param id admin id
     */
    public async revokeAdmin(id: number) {
        const admin = this.getAdminById(id)
        if(!admin) throw new Error("Invalid admin id")
        await doTransaction(this.#db, async tx => {
            await tx.execute("DELETE FROM sm_admins WHERE id = ?", [id])
            await tx.execute("DELETE FROM sm_admins_groups WHERE admin_id = ?", [id])
            await tx.execute(`DELETE FROM ${TABLE_PREFIX}_permissions WHERE admin_id = ?`, [id])
        })
        this.#admins.delete(id)
        // Purge steamid from mapping
        for(const [steamid, _id] of this.#adminIdMap.entries()) {
            if(id === _id) {
                this.#adminIdMap.delete(steamid)
                break
            }
        }
    }

    /**
     * Edits an existing admin.
     * @param id admin id
     * @param data data that is merged with current data, undefined fields are untouched.
     * @returns edited admin data
     */
    public async editAdmin(id: number, data: Partial<AddAdminOptions>): Promise<AdminData> {
        const admin = this.getAdminById(id)
        if(!admin) throw new Error("No admin with specified id exists")

        admin.authtype = data.authtype ?? admin.authtype
        // Incase there is an issue (invalid steamid) we allow changes
        // We don't really need an admin to change identity ever 
        // but I don't think it's gonna hurt
        admin.identity = data.identity ?? admin.identity 
        admin.name = data.name ?? admin.name
        admin.password = data.password ?? admin.password
        admin.authtype = data.authtype ?? admin.authtype
        const immunity = data.immunity ?? admin.permissions.base.immunityLevel
        const permCodes = data.codes ?? admin.permissions.codes
        const flags = data.flags ?? admin.permissions.flags
        const groupIds = data.groupIds ?? admin.groups.map(g => g.id.toString())

        await doTransaction(this.#db, async tx => {
            await tx.execute<ResultSetHeader>(`
                UPDATE sm_admins 
                SET flags = ?, identity = ?, name = ?, immunity = ?, password = ?, authtype = ? 
                WHERE id = ?`, 
                [flags, admin.identity, admin.name, immunity, admin.password, admin.authtype, id]
            )
            // Check if we changed any before wiping
            if(data.groupIds) {
                // We don't know how many groups there are, easier to nuke them all and re-add
                await tx.execute(
                    "DELETE FROM sm_admins_groups WHERE admin_id = ?", 
                    [id]
                )
                for(const groupId of groupIds) {
                    await tx.execute(
                        "INSERT INTO sm_admins_groups (admin_id, group_id, inherit_order) VALUES (?, ?, 0)",
                        [id, groupId]
                    )
                }
            }
            // Same as above
            if(data.codes) {
                await tx.execute(`
                    DELETE FROM ${TABLE_PREFIX}_permissions WHERE admin_id = ?`,
                    [ id ]
                )
                for(const code of permCodes) {
                    await tx.execute(`
                        INSERT INTO ${TABLE_PREFIX}_permissions (admin_id,code)
                        VALUES (?, ?)`,
                        [ id, code ]
                    )
                }
            }
            
        })

        this.#admins[admin.id] = admin

        return admin
    }

    /**
     * Creates a new admin entry, granting user admin privileges
     * @param admin admin data
     * @returns admin Id
     */
    public async addAdmin(admin: AddAdminOptions): Promise<number> {
        // TODO: Add group support
        if(admin.identity.length < 10) throw new Error("Invalid admin identity")
        const details = await this.#steam.getUserDetails([new SteamID(admin.identity)])
        if(!details) throw new Error("Failed to get user details for " + admin.identity)

        try {
            await this.#db.execute(
                "INSERT IGNORE INTO panel_user (steamid_part, avatar_hash) VALUES (SUBSTRING(?, 9), ?, ?)", 
                [admin.identity, details[0].avatarhash]
            )
            await this.#db.execute(
                "INSERT INTO panel_user_names (steamid_part, name, name_update_time) VALUES (SUBSTRING(?, 9), ?, UNIX_TIMESTAMP())", 
                [admin.identity, details[0].personaname]
            )
        } catch(err: any) {
            log.warn(`Could not insert admin resolved name (${admin.identity}, name ${details[0].personaname}):`, err.sqlMessage)
        }

        const id = await doTransaction(this.#db, async tx => {
            const [ok] = await tx.execute<ResultSetHeader>(
                `INSERT INTO sm_admins (authtype, identity, password, flags, name, immunity) 
                VALUES (:authtype, :identity, :password, :flags, :name, :immunity)`,
                {
                    authtype: admin.authtype || "steam",
                    identity: admin.identity,
                    password: admin.password || "",
                    flags: admin.flags || "",
                    name: admin.name || "",
                    immunity: admin.immunity || 0,
                }
            )
            if(admin.groupIds) {
                for(const groupId of admin.groupIds) {
                    // Currently silently ignores if group does not exist. This should be changed.
                    await tx.execute(
                        "INSERT INTO sm_admins_groups (admin_id, group_id, inherit_order) VALUES (?, ?, 0)",
                        [id, groupId]
                    )
                }
            }

            return ok.insertId
        })

        // TODO: optimize this away
        await this.refreshAdmins()

        return id
    }

    /**
     * Fetches all game admin groups
     */
    public async refreshGroups() {
        const groups: Map<number, AdminGroup> = new Map()
        // Returns right join of sm_group_permissions, will return N permissions with group data for each one
        const [rows] = await this.#db.execute<RowDataPacket[]>(`
            SELECT g.*, gp.code 
            FROM sm_groups g 
            LEFT JOIN sm_group_permissions gp ON g.id = gp.group_id`
        )
        // Loop data adding the codes to each one
        for(const row of rows) {
            let group = groups.get(row.id)
            if(!group) {
                group = {
                    parentId: row.parent_id,
                    id: row.id,
                    codes: new Set(),
                    flags: row.flags,
                    name: row.name,
                    immunity: row.immunity_level,
                }
            }
            // May not have any base permissions
            if(row.code) {
                group.codes.add(row.code)
            }
            groups.set(row.id, group)
        }

        // Re-iterate, resolving group.parent
        for(const group of Object.values(groups)) {
            if(group.parentId) {
                const parent = groups[group.parentId]
                if(!parent) {
                    log.warn(`Group "${group.id}" has parent that does not exist (${group.parentId}), ignoring`)
                    continue
                }
                log.debug(`merging group ${parent.id} -> ${group.id}`)
                this.#mergeGroup(parent, group)
            }
        }
        this.#groups = groups
    }

    // Merge parent flags and codes onto group
    #mergeGroup(parent: AdminGroup, group: AdminGroup) {
        if(group.immunity == 0) group.immunity = parent.immunity
        
        // This merges flags from parent and group (added to set, then converted back to string)
        group.flags = [...this.#mergeToSet(parent.flags, group.flags)].join("")

        group.codes = this.#mergeToSet(parent.codes, group.codes)
    }

    /**
     * Creates a new set that is the merge of child Set<T> onto parent Set<T>. The parent and child params are coverted to a set
     *
     * @private
     * @template T
     * @param {Iterable<T>} parent A set or array to merge into
     * @param {Iterable<T>} child A set or array to merge parent with
     * @return {Set<T>}  {Set<T>}
     * @memberof AuthManager
     */
    #mergeToSet<T>(parent: Iterable<T>, child: Iterable<T>): Set<T> {
        const pSet = new Set<T>(parent)
        const cSet = new Set<T>(child)

        return new Set<T>([...pSet, ...cSet])
    }

    /**
     * Fetches the latest admin data from the table
     */
    public async refreshAdmins() {
        const [rows] = await this.#db.execute<RowDataPacket[]>(`
            SELECT a.*, sag.group_id as group_id, u.last_name as resolvedName
            FROM sm_admins a
            LEFT JOIN sm_admins_groups sag on a.id = sag.admin_id
            LEFT JOIN view_${TABLE_PREFIX}_user u ON SUBSTRING(a.identity, 9) = u.steamid_part 
        `)
        const admins: Map<number, AdminData> = new Map()
        const adminIdMap: Map<SteamID, number> = new Map()
        for(const row of rows) {
            const steamid = new SteamID(row.identity)
            let adminId = adminIdMap.get(steamid)
            let admin = adminId ? admins.get(adminId) : null
            // Create a new admin if we don't
            if(!admin) {
                const base = {
                    immunityLevel: row.immunity,
                    flags: row.flags,
                    codes: new Set<UserPrivilegeCode>()
                }
                admin = {
                    id: row.id,
                    authtype: row.authtype,
                    identity: row.identity,
                    password: row.password,
                    name: row.resolvedName ?? row.name,
                    permissions: {
                        ...base,
                        base
                    },
                    groups: [],
                }
                adminId = row.id
            }
            assert(adminId != undefined)

            // Push the group for this row into the list, ignoring duplicates
            if(row.group_id && !admin.groups[row.group_id]) {
                const group = this.#groups.get(row.group_id)
                if(!group) {
                    log.warn(`Admin "${row.id}" has group that does not exist (${row.group_id}), ignoring`)
                } else {
                    admin.groups.push(group)
                    // Resolve group permissions
                    this.#applyGroup(group, admin)
                }
            }
            admins.set(adminId, admin)
            adminIdMap.set(steamid, adminId)
        }


        // Now we finally resolve user permission overrides
        // This is the most time intensive as we are running a query per admin
        for(const admin of Object.values(admins)) {
            const permissions = await this.#permissions.get(admin.id)
            assert(permissions != null, "permissions should exist")
            if(!permissions) throw new Error("")
            for(const perm of permissions) {
                admin.permissions.codes.add(perm)
            }
        }
        this.#admins = admins
        this.#adminIdMap = adminIdMap
    }

    #applyGroup(group: AdminGroup, admin: AdminData) {
        if(group.immunity > admin.permissions.immunityLevel) admin.permissions.immunityLevel = group.immunity
        // This merges flags from group to admin (added to set, then converted back to string)
        admin.permissions.flags = [...this.#mergeToSet(group.flags, admin.permissions.flags)].join("")

        admin.permissions.codes = this.#mergeToSet(group.codes, admin.permissions.codes)
    }

    /**
     * Returns the resolved fetched admin data, returns an exportable (Set -> string[]) if not full admin
     * @param fullAdmin Return as-is admin data
     * @returns 
     */
    public getAdmins(fullAdmin: false): AdminData[];
    public getAdmins(fullAdmin: true): ReadableAdminData[];
    public getAdmins(fullAdmin: boolean = false) {
        if(fullAdmin) return [...this.#admins.values()]
        else return [...this.#admins.values()]
            .map(admin => {
                return this.getAdminExport(admin.identity)
            }) as ReadableAdminData[]
    }

    /**
     * List of all resolved admin groups
     */
    get Groups(): AdminGroup[] {
        return [...this.#groups.values()]
    }

    get GroupsExport(): ReadableAdminGroup[] {
        return this.Groups
            .map(group => {
                return {
                    ...group,
                    codes: [...group.codes.values()]
                }
            })
    }

    public async getSessions(steamid: SteamID): Promise<SessionData[]> {
        // Extract data from session table directly. 
        // We store some fields in the session and its serialized as JSON
        const [sessions] = await this.#db.execute<RowDataPacket[]>(`
            SELECT 
                session_id AS id, 
                JSON_UNQUOTE(JSON_EXTRACT(data,'$.ip')) as ip, 
                JSON_UNQUOTE(JSON_EXTRACT(data, '$.countryCode')) as countryCode, 
                CAST(JSON_UNQUOTE(JSON_EXTRACT(data, '$.loginTime')) AS UNSIGNED) as loginTime, 
                CAST((JSON_EXTRACT(data, '$.lastActive')) AS UNSIGNED) as lastActive
            FROM ${TABLE_PREFIX}_sessions 
            WHERE SUBSTRING(JSON_UNQUOTE(JSON_EXTRACT(data, '$.user.steamid')), 9) = SUBSTRING(?, 9)`,
            [ steamid.getSteam2RenderedID() ]
        )
        return sessions as SessionData[]
    }

    /**
     * Returns a record of all providers for a user, with key being provider name, value being id for said provider .
     * Example of `{ discord: "#####" <-- discord account's id }`
     * @param steamid 
     * @returns Record<providerName, providerId>
     */
    public async getProviders(steamid: string): Promise<UserOauthProviders> {
        const [providers] = await this.#db.query<RowDataPacket[]>(
            `SELECT provider, provider_id, username, avatar_url 
            FROM ${TABLE_PREFIX}_providers 
            WHERE SUBSTRING(steamid, 9) = SUBSTRING(?, 9)`,
            [ steamid ]
        )
        const result: UserOauthProviders = {}
        for(const row of providers) {
            const data: OauthProviderData = {
                id: row.provider_id,
                username: row.username,
                avatarUrl: row.avatar_url
            }
            result[row.provider] = data
        }
        return result
    }

    
    /**
     * Sets or deletes a provider for a user
     * @param steamid steamid2
     * @param provider
     * @param providerData null to delete, otherwise provider oauth data
     * @param refreshToken The refresh token for the user's access
     * @returns 
     */
    public async setProvider(steamid: string, providerName: OauthProviderId, providerData: OauthProviderData | null) {
        if(providerData === null) {
            // TOOD: also revoke token
            return await this.#db.query<ResultSetHeader>(
                `DELETE FROM ${TABLE_PREFIX}_providers 
                WHERE SUBSTRING(steamid, 9) = SUBSTRING(?, 9) 
                    AND provider = ?`,
                [ steamid, providerName ]
            )
        } else {
            return await this.#db.query<ResultSetHeader>(
                `INSERT INTO ${TABLE_PREFIX}_providers (steamid, provider, provider_id, username, avatar_url) 
                    VALUES (?, ?, ?, ?, ?) 
                    ON DUPLICATE KEY UPDATE username = ?, avatar_url = ?`,
                [ steamid, providerName, providerData.id, providerData.username, providerData.avatarUrl, providerData.username, providerData.avatarUrl ]
            )
        }
    }

    /** 
     * Updates every provider for user, fetching the latest avatar, username from the provider.
     * @param steamid steamid2
     * @returns Record<providerName, OauthProviderData>
    */
    public async updateProviders(steamid: string): Promise<UserOauthProviders> {
        const providers = await this.getProviders(steamid)
        const result: UserOauthProviders = {}
        for(const providerName of Object.keys(providers)) {
            const provider = await this.oauth.getProvider(providerName)
            // Set the user, so we can fetch their access/refresh token
            if(!provider) continue
            await provider.setUser(steamid)
            if(provider.isExpired) {
                result[providerName] = null
            } else {
                try {
                    result[providerName] = await provider.fetchDetails()
                    // Don't need to pass in steamid again, it's already set by .setUser
                    await provider.save()
                } catch(err) {
                    result[providerName] = null
                }
            }
        }
        return result
    }

    public async fetchProviderAuthData(steamid: string, providerName: OauthProviderId): Promise<OauthAuthData|null> {
        const [provider] = await this.#db.query<RowDataPacket[]>(
            `SELECT 
                refresh_token, refresh_token_expired, access_token, access_token_expires 
            FROM ${TABLE_PREFIX}_providers 
            WHERE SUBSTRING(steamid, 9) = SUBSTRING(?, 9) 
            AND provider = ?`,
            [ steamid, providerName ]
        )
        if(!provider) return null
        return {
            refreshToken: provider[0].refresh_token,
            refreshTokenExpired: provider[0].refresh_token_expired,
            accessToken: provider[0].access_token,
            accessTokenExpires: provider[0].access_token_expires
        }
    }

    public async setProviderAuthData(steamid: string, providerName: OauthProviderId, providerData: OauthAuthData) {
        return await this.#db.query<ResultSetHeader>(
            `UPDATE ${TABLE_PREFIX}_providers 
            SET refresh_token = ?, refresh_token_expired = ?, access_token = ?, access_token_expires = ? 
            WHERE SUBSTRING(steamid, 9) = SUBSTRING(?, 9) 
                AND provider = ?`,
            [ providerData.refreshToken, providerData.refreshTokenExpired, providerData.accessToken, providerData.accessTokenExpires, steamid, providerName ]
        )
    }
    
    /**
     * Gets an admin user by a provider and the id for given provider 
     * @param provider the provider service
     * @param id id for provider service
     * @returns 
     */
    public async getAdminByProvider(provider: OauthProviderId, id: string) {
        const [rows] = await this.#db.execute<RowDataPacket[]>(
            `SELECT steamid FROM ${TABLE_PREFIX}_providers WHERE provider = ? and provider_id = ?`, 
            [provider, id]
        )

        if(rows.length > 0) {
            return this.getAdminExport(rows[0].steamid)
        }
        return null
    }

    /**
     * Gets an admin name by a provider and the id for given provider 
     * @param provider the provider service
     * @param id id for provider service
     * @returns 
     */
    public async getNameFromProvider(provider: OauthProviderId, providerId: string): Promise<string|null> {
        const cached = this.providerNameCache.get(`${provider}:${providerId}`)
        if(cached) return cached
        const [rows] = await this.#db.query<RowDataPacket[]>(
            `SELECT username FROM ${TABLE_PREFIX}_providers 
            WHERE provider_id = ? AND provider = ?`,
            [ providerId, provider ]
        )
        if(rows.length === 0) return null
        this.providerNameCache.set(`${provider}:${providerId}`, rows[0].username)
        return rows[0].username
    }

    /**
     * Returns user's profile data, if it exists
     * @param steamid2 
     * @returns 
     */
    public async getProfileData(steamid2: string): Promise<UserProfileData|null> {
        const [rows] = await this.#db.query<RowDataPacket[]>(
            `SELECT * FROM panel_user_data 
            WHERE steamid = ? LIMIT 1`, 
            [ steamid2 ]
        )
        if(rows.length == 0) return null
        return {
            birthDate: rows[0].birth_date,
            birthMonth: rows[0].birth_month
        }
    }
    
    /**
     * Authenticates a session with given admin data and steam information
     * @param req the request to authenticate it's session
     * @param reply unused
     * @param admin admin data of user
     * @param steamDetails latest steam data of user
     */
    public async loginUser(req: FastifyRequest, reply: FastifyReply, admin: ReadableAdminData, steamDetails?: SteamUserDetails) {
        const steamInfo: SteamInfo = {
            steamid: admin.steamid,
            accountid: new SteamID(admin.steamid).accountid.toString(),
            name: steamDetails?.personaname ?? admin.steamid,
            profileurl: steamDetails?.profileurl,
            avatarhash: steamDetails?.avatarhash
        }
        req.session.user = steamInfo
        req.session.permissions = admin.permissions

        const geoLookup = await FastGeoip.lookup(req.ip)

        req.session.ip = req.ip
        req.session.countryCode = geoLookup?.country
        req.session.loginTime = Math.round(Date.now() / 1000)
        req.session.lastActive = Math.round(Date.now() / 1000)
        req.session.version = SESSION_VERSION

        await req.session.save()

        // reply.setCookie('panel-sessdata', JSON.stringify({
        //     steamid: steamInfo.steamid,
        //     name: steamInfo.name,
        //     avatarhash: steamInfo.avatarhash
        // }))
    }


}
