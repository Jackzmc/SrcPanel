import { join } from "path"
import { unixTimestamp } from "../util/index.js";
import Logger from '#/util/logger.js'
import BetterSqlite from 'better-sqlite3'
import * as Devalue from 'devalue'
const log = Logger.child({ name: "cache" })

interface RecordRow {
  key: string,
  data: ValidType,
  data_version: number,
  updated_at: number,
  expires_at: number
}

export interface RecordOptions {
  /** How many seconds until this record should expire */
  ttl?: number
}

export type ValidType = number | string | object | boolean | Map<any, any> | Set<any>
type DatabaseType = BetterSqlite.Database

const DATA_VERSION = 1

/**
 * A persistent keyvalue cache manager, supporting saving Maps, Sets, JSON, booleans directly
 *
 * @export
 * @class CacheManager
 */
export default class CacheManager {
  static #instance: CacheManager
  static get instance() { return this.#instance }
  #db: DatabaseType;
  constructor(db: DatabaseType) {
    CacheManager.#instance = this;
    this.#db = db
  }

  static async Create(cacheFolder: string): Promise<CacheManager> {
    const filepath = join(cacheFolder, 'cache.db')
    log.debug({ filepath }, "cache path")
    const db = await this.#openDb(filepath)
    await this.#initDb(db)
    return new CacheManager(db)
  }

  static async #openDb(filepath: string): Promise<DatabaseType> {
    try {
      return BetterSqlite(filepath)
    } catch (err) {
      throw new Error(`Failed to load cache ${filepath}`, { cause: err })
    }
  }

  static async #initDb(db: DatabaseType) {
    try {
      // TODO: migrate to migrations
      db
        .prepare(`
          CREATE TABLE IF NOT EXISTS cache (
            key TEXT NOT NULL,
            data TEXT NOT NULL,
            type INT NOT NULL,
            updated_at INT NOT NULL,
            expires_at INT,
            PRIMARY KEY(key)
          )
        `)
        .run();

    } catch (err) {
      throw new Error(`Failed to run database initalization scripts`, { cause: err })
    }
    // Reallllly hacky
    try {
      db.prepare(`ALTER TABLE cache DROP COLUMN type`).run()
      db.prepare(`ALTER TABLE cache ADD COLUMN data_version INT NOT NULL DEFAULT 0`).run()
    } catch(err) {

    }
  }


  /**
   * Sets a key to value. The value will persist restarts.  Supports Map, Set, Boolean, Json, and number/string
   *
   * @param {string} key
   * @param {ValidType} value
   * @param {RecordOptions} options any extra options to set
   * @return {*}  {Promise<void>}
   */
  async set(key: string, value: ValidType, options: RecordOptions = {}): Promise<void> {
    const expiresAt = options.ttl ? unixTimestamp() + options.ttl : null

    this.#db
      .prepare(
        "INSERT OR REPLACE INTO cache (key,data,data_version,updated_at,expires_at) VALUES (?,?,?,?,?)"
      )
      .run([key, Devalue.stringify(value), DATA_VERSION, unixTimestamp(), expiresAt])
  }

  /**
   * Returns the raw unprocessed value of the specified key
   *
   * @param {string} key
   * @return {*}  {(Promise<RecordRow | null>)}
   */
  async getRawRecord(key: string): Promise<RecordRow | null> {
    const row = this.#db
      .prepare<any[], RecordRow>("SELECT * FROM cache WHERE key = ?")
      .get([key]) ?? null

    // Check if record expired
    if (row && row.expires_at >= unixTimestamp()) {
      await this.delete(row.key)
      return null
    }

    return row
  }


  /**
   * Returns the value of specified key. Supports Map, Set, Boolean, Json, and number/string
   *
   * @template T
   * @param {string} key
   * @return {*}  {(Promise<T | null>)}
   */
  async get<T extends ValidType>(key: string): Promise<T | null> {
    const entry = await this.getRawRecord(key)
    log.debug({ key, version: entry?.data_version, updated: entry?.updated_at }, "get")
    if (!entry) return null
    // If not same version, delete old data
    if( entry.data_version != DATA_VERSION ) {
      if( entry.data_version < DATA_VERSION ) await this.delete(key)
      return null
    }
    return Devalue.parse(entry.data as string)  as T
  }

  async delete(key: string) {
    this.#db
      .prepare("DELETE FROM cache WHERE key = ?")
      .run([key])
  }
}
