import SteamID from 'steamid';
import SteamAPI from '../../util/steam.js'
import { Pool, RowDataPacket } from 'mysql2/promise';
import { UserNameEntry } from '@srcpanel/common/User';
import { doTransaction, TABLE_PREFIX } from '../../core/database.js';
import Logger from '#/util/logger.js'
import PlayerManager from './PlayerManager.js';

const log = Logger.child({ name: 'UserManager' })

export interface IUserData {
  steamid2: string,
  name: string,
  avatarHash: string,
  timestamp?: number
}

export const STALE_USER_CACHE_TIME = 1000 * 60 * 60 * 14 // 14 days

export default class UserManager {
  static #instance: UserManager
  #db: Pool
  #steam: SteamAPI

  constructor(pool: Pool, steam: SteamAPI) {
    this.#db = pool
    this.#steam = steam
    UserManager.#instance = this
  }

  public static get instance() {
    return UserManager.#instance
  }

  public static isSteamID2(input: string) {
    return /STEAM_\d:\d:\d+/.test(input)
  }

  /**
   * Adds user data to the user name cache
   * @param user user data
   * @returns
   */
  async insertUser(user: IUserData) {
    if (!user.steamid2) throw new Error("No account id provided")
    await doTransaction(this.#db, async tx => {
      await tx.execute(`INSERT INTO ${TABLE_PREFIX}_user (steamid_part, avatar_hash) VALUES (SUBSTRING(?,9), ?)`, [ user.steamid2, user.avatarHash ]);
      await tx.execute(`INSERT INTO ${TABLE_PREFIX}_user_names (steamid_part, name) VALUES (SUBSTRING(?,9), ?)`, [ user.steamid2, user.name ]);
    })
  }

  async updateUser(user: IUserData) {
    await doTransaction(this.#db, async tx => {
      await tx.query(`
        UPDATE ${TABLE_PREFIX}_user 
        SET avatar_hash = ? 
        WHERE steamid_part = SUBSTRING(?,9)`, 
        [ user.avatarHash, user.steamid2 ]
      );

      const [rows] = await tx.execute<RowDataPacket[]>(`
        SELECT last_name FROM view_${TABLE_PREFIX}_user 
        WHERE user.steamid2 = SUBSTRING(?,9)`, 
        [ user.steamid2 ]
      )
      if (rows.length > 0) {
        const lastName = rows[0].last_name
        if (lastName != user.name) {
          await tx.execute(`
            INSERT INTO ${TABLE_PREFIX}_user_names (steamid_part, name) 
            VALUES (SUBSTRING(?,9), ?)`, 
            [ user.steamid2, user.name ]
          );
        }
      }
    })
  }

  /**
   * Returns a user from user name cache if they exist. Queues background update if data is stale (returning the stale data)
   * Returns null instantly if not a steamID
   * @param steamid Steamid2
   * @returns
   */
  async getUser(steamid: string | SteamID): Promise<IUserData | null> {
    if (typeof steamid == 'string' && !UserManager.isSteamID2(steamid)) return null
    if (typeof steamid === "string") steamid = new SteamID(steamid)
    const user = await this.getUserDirect(steamid.getSteam2RenderedID())
    if (!user || (!user.timestamp || Date.now() - user.timestamp > STALE_USER_CACHE_TIME) || !user.avatarHash) {
      log.debug({ steamid }, 'user missing or stale, enqueued to resolve')
      // Don't wait for the result, serve the stale data:
      // FIXME: this is such a hack, I made PlayerManager to replace this whole class
      // but now they are intertwined and I don't like PlayerManager
      PlayerManager.instance.enqueueNameResolve(steamid)
      // this.fetchUser(steamid)
    }
    return user
  }

  private async getUserDirect(steamid: string): Promise<IUserData | null> {
    log.trace({ steamid }, 'getUserDirect')
    const [users] = await this.#db.execute<RowDataPacket[]>(
      `SELECT * FROM view_${TABLE_PREFIX}_user WHERE steamid_part = SUBSTRING(?, 9) LIMIT 1`,
      [ steamid ]
    )
    const user = users[0]
    if (user) {
      log.trace({ steamid, name: user.last_name }, 'getUserDirect got cached user')
      return {
        steamid2: steamid,
        avatarHash: user.avatar_hash,
        name: user.last_name,
        timestamp: user.last_name_update_time
      }
    }
    log.trace({ steamid }, 'getUserDirect no cached user')
    return null
  }

  /**
   * Gets a user, fetching their steam details if not cached
   * @param steamid The steamid
   * @param force force bypass cache fetching latest info
   * @returns
   */
  async fetchUser(steamid: SteamID, force = false): Promise<IUserData | null> {
    const steamid2 = steamid.getSteam2RenderedID()
    let user = await this.getUserDirect(steamid2)
    const hasPrevious = user != undefined
    if (!user || force) {
      log.debug({ steamid }, 'getting steam user details')
      const users = await this.#steam.getUserDetails([steamid])
      if (users.length > 0) {
        user = {
          steamid2: steamid2.slice(8),
          name: users[0].personaname,
          avatarHash: users[0].avatarhash
        } as IUserData
        // TODO: is inserting new
        if (hasPrevious)
          await this.updateUser(user)
        else
          await this.insertUser(user)
      }
    }
    return user
  }

  /**
   * Fetches in bulk users from steam API. Does not grab any from cache
   * @param {SteamID} steamids - List of steamids instances or steamid64 strings
   * @returns {Promise<IUserData[]>}
   */
  async fetchUsers(steamids: SteamID[]): Promise<IUserData[]> {
    const expUsers: IUserData[] = []
    while (steamids.length > 0) {
      const slice = steamids.splice(0, 100)
      log.debug({ users: slice.length }, 'fetching steam users')
      const users = await this.#steam.getUserDetails(slice)
      if (!users) break
      for (const user of users) {
        const steamid2 = new SteamID(user.steamid).getSteam2RenderedID()
        const expUser = {
          // We use the right side of STEAM_#:#:#####
          steamid2: steamid2.slice(8),
          name: user.personaname,
          avatarHash: user.avatarhash
        }
        expUsers.push(expUser)
        // TODO: need to be improved?
        const cacheUser = await this.getUserDirect(steamid2)
        await (cacheUser ? this.updateUser(expUser) : this.insertUser(expUser)).catch(err => {
          console.error("Failed to insert user", expUser.steamid2, err)
        })
      }
    }
    return expUsers
  }

  /**
   * Returns a list of all user's names, with their respective timestamp
   * @param steamid
   */
  async getUserNameHistory(steamid: string): Promise<UserNameEntry[]> {
    const [rows] = await this.#db.execute<RowDataPacket[]>(
      `SELECT name, name_update_time FROM ${TABLE_PREFIX}_user_names WHERE steamid_part = SUBSTRING(?, 9) ORDER BY name_update_time DESC`,
      [steamid]
    )
    return rows.map(row => {
      return {
        name: row.name,
        timestamp: row.name_update_time
      }
    })
  }

}
