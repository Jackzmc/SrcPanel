import { OauthProviderUser, type OauthAuthData } from './OauthProvider.js';
import AuthManager from "./AuthManager.js";
import ConfigManager, { RegisteredProvider } from "../ConfigManager.js";
import assert from "node:assert";
import type { OauthProviderData, OauthProviderId, UserOauthProviders } from '@srcpanel/common/User';
import { TABLE_PREFIX, type DBPool } from '../../core/database.js';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import SteamID from 'steamid';

export interface OauthConfig {
    clientId: string,
    clientSecret: string,

    urls: {
        // authorizeUrl: string,
        tokenUrl: string,
        revokeUrl: string,
        detailsUrl: string,
        redirectUrl?: string
    },
    config: ProviderConfig
}

export interface ProviderConfig {
    avatarFormat: string | null
}

export class OauthManager {
    #authmngr: AuthManager
    #config: ConfigManager
    #db: DBPool

    #nameCache: Map<string, string> = new Map()

    constructor(authManager: AuthManager, configManager: ConfigManager, db: DBPool) {
        this.#authmngr = authManager
        this.#config = configManager
        this.#db = db
    }

    /**
     * Returns an array of all registered provider ids and names
     * @returns Promise<RegisteredProvider>
     */
    async getProviders(): Promise<RegisteredProvider[]> {
        return Object.entries(this.#config.Providers)
            .map(([id, data]) => {
                return {
                    id,
                    ...data
                }
            })
    }

    /**
     * Returns an instance of a provider for a user. 
     * Can be used to automatically make API calls against provider, such as fetching user details and revoking.
     * @param providerName the provider id
     * @returns instance of OauthProviderUser or null
     */
    async getProvider(providerName: string): Promise<OauthProviderUser|null> {
        const domain = this.#config.Domain
        const provider = this.#config.GetProvider(providerName)
        if(!provider) return null
        // Assume not null
        const urls = {
            tokenUrl: provider.token_url,
            revokeUrl: provider.revoke_url,
            detailsUrl: provider.user_url,
            redirectUrl: `${domain}/api/auth/${providerName}/callback`
        }

        const oauthConfig: OauthConfig = {
            clientId: provider.client_id,
            clientSecret: provider.client_secret,
            urls,
            config: {
                avatarFormat: provider.avatar_url_format ?? null
            }
        }
        return new OauthProviderUser(providerName, oauthConfig, this.#authmngr)
    }

    /**
     * Returns a record of all providers for a user, with key being provider name, value being id for said provider .
     * Example of `{ discord: "#####" <-- discord account's id }`
     * @param steamid 
     * @returns Record<providerName, providerId>
     */
    public async getUserProviders(steamid: SteamID): Promise<UserOauthProviders> {
        const [providers] = await this.#db.query<RowDataPacket[]>(`
            SELECT provider, provider_id, username, avatar_url 
            FROM ${TABLE_PREFIX}_providers 
            WHERE SUBSTRING(steamid, 9) = SUBSTRING(?, 9)`,
            [ steamid.getSteam2RenderedID() ]
        )
        return this.#mapUserProviders(providers)
    }

    #mapUserProvider(row: RowDataPacket): OauthProviderData {
        return {
            id: row.provider_id,
            username: row.username,
            avatarUrl: row.avatar_url,
            // steamid: row.steamid
        }
    }

    #mapUserProviders(rows: RowDataPacket[]): UserOauthProviders {
        const result: UserOauthProviders = {}
        for(const row of rows) {
            result[row.provider] = this.#mapUserProvider(row)
        }
        return result
    }

        
    /**
     * Sets a provider for a user
     * @param steamid steamid
     * @param provider provider id
     * @param data raw provider oauth data
     * @returns 
     */
    public async registerUserProvider(steamid: SteamID, providerName: OauthProviderId, data: OauthProviderData) {
         return await this.#db.query<ResultSetHeader>(
            `INSERT INTO ${TABLE_PREFIX}_providers (steamid, provider, provider_id, username, avatar_url) 
            VALUES (?, ?, ?, ?, ?) 
            ON DUPLICATE KEY UPDATE username = ?, avatar_url = ?`,
            [ 
                steamid.getSteam2RenderedID(), providerName, data.id, data.username, data.avatarUrl, 
                data.username, data.avatarUrl 
            ]
        )
    }

    /**
     * Removes a provider for a user
     * @param steamid 
     * @param providerName 
     */
    public async removeUserProvider(steamid: SteamID, providerName: OauthProviderId) {
        await this.#db.query<ResultSetHeader>(
            `DELETE FROM ${TABLE_PREFIX}_providers 
            WHERE SUBSTRING(steamid, 9) = SUBSTRING(?, 9) 
                AND provider = ?`,
            [ steamid.getSteam2RenderedID(), providerName ]
        )
    } 

    /** 
     * Updates every provider for user
     * Checks if expired, fetches the latest data (avatar, username) from the provider.
     * @param steamid steamid2
     * @returns Record<providerName, OauthProviderData>
    */
    public async updateUserProviders(steamid: SteamID): Promise<UserOauthProviders> {
        const providers = await this.getUserProviders(steamid)
        const result: UserOauthProviders = {}
        for(const providerName of Object.keys(providers)) {
            const provider = await this.getProvider(providerName)
            // Set the user, so we can fetch their access/refresh token
            if(!provider) continue
            await provider.setUser(steamid.getSteam2RenderedID())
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

    public async fetchUserProviderAuthData(steamid: SteamID, providerName: OauthProviderId): Promise<OauthAuthData|null> {
        const [provider] = await this.#db.query<RowDataPacket[]>(
            `SELECT 
                refresh_token, refresh_token_expired, access_token, access_token_expires 
            FROM ${TABLE_PREFIX}_providers 
            WHERE SUBSTRING(steamid, 9) = SUBSTRING(?, 9) 
            AND provider = ?`,
            [ steamid.getSteam2RenderedID(), providerName ]
        )
        if(!provider) return null
        return {
            refreshToken: provider[0].refresh_token,
            refreshTokenExpired: provider[0].refresh_token_expired,
            accessToken: provider[0].access_token,
            accessTokenExpires: provider[0].access_token_expires
        }
    }

    public async setUserProviderAuthData(steamid: SteamID, providerName: OauthProviderId, data: OauthAuthData) {
        return await this.#db.query<ResultSetHeader>(
            `UPDATE ${TABLE_PREFIX}_providers 
            SET refresh_token = ?, refresh_token_expired = ?, access_token = ?, access_token_expires = ? 
            WHERE SUBSTRING(steamid, 9) = SUBSTRING(?, 9) 
                AND provider = ?`,
            [ 
                data.refreshToken, data.refreshTokenExpired, data.accessToken, data.accessTokenExpires, 
                steamid.getSteam2RenderedID(), providerName 
            ]
        )
    }

    /**
     * Gets an admin user by a provider and the id for given provider 
     * @param provider the provider service
     * @param id id for provider service
     * @returns 
     */
    public async getSteamidByProvider(provider: OauthProviderId, id: string): Promise<SteamID | null> {
        const [rows] = await this.#db.execute<RowDataPacket[]>(`
            SELECT steamid
            FROM ${TABLE_PREFIX}_providers 
            WHERE provider = ? and provider_id = ?
            LIMIT 1`, 
            [provider, id]
        )

        // TODO: keep same as getUserProvider ?
        return rows.length > 0 ? new SteamID(rows[0].steamid) : null 
    }

    /**
     * Gets an admin name by a provider and the id for given provider 
     * @param provider the provider service
     * @param id id for provider service
     * @returns 
     */
    public async getNameFromProvider(provider: OauthProviderId, providerId: string): Promise<string|null> {
        const cached = this.#nameCache.get(`${provider}:${providerId}`)
        if(cached) return cached
        const [rows] = await this.#db.query<RowDataPacket[]>(
            `SELECT username FROM ${TABLE_PREFIX}_providers 
            WHERE provider_id = ? AND provider = ?`,
            [ providerId, provider ]
        )
        if(rows.length === 0) return null
        this.#nameCache.set(`${provider}:${providerId}`, rows[0].username)
        return rows[0].username
    }

}
