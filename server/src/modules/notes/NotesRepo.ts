import type { APINote } from "@srcpanel/common/Note"
import { TABLE_PREFIX, type DBClient } from "../../core/database.js"
import { formatNote } from "./index.js"
import type { ResultSetHeader, RowDataPacket } from "mysql2"
import type { APIListNotesQuery } from "@srcpanel/common/notes/schemas"
import { QueryBuilder, SortDirection } from "../QueryBuilder.js"
import PlayerManager from "../users/PlayerManager.js"
import SteamID from "steamid"

export async function getNote(db: DBClient, id: number): Promise<APINote | null> {
    const [notes] = await db.execute<RowDataPacket[]>(
        `SELECT 
            notes.id, 
            notes.steamid, 
            notes.createdAt, 
            notes.markedBy, 
            notes.content, 
            u.last_name as user, 
            e.last_name as executor, 
            !b.expired as banned
        FROM notes
        LEFT JOIN view_${TABLE_PREFIX}_user as u ON SUBSTRING(notes.steamid, 9) = u.steamid_part
        LEFT JOIN view_${TABLE_PREFIX}_user as e ON SUBSTRING(notes.markedBy, 9) = e.steamid_part
        LEFT JOIN bans as b ON SUBSTRING(notes.steamid, 9) = SUBSTRING(b.steamid, 9)
        WHERE notes.id = ?
        LIMIT 1`,
        [id]
    )
    return notes.length > 0 ? formatNote(notes[0]) : null
}

export async function getNotesForPlayer(db: DBClient, userSteamId: string, limit: number = 1000, page: number = 1): Promise<APINote[]> {
    const offset = (page - 1) * limit
    const [notes] = await db.execute<RowDataPacket[]>(
        `SELECT 
            notes.id, 
            notes.steamid, 
            notes.createdAt, 
            notes.markedBy, 
            notes.content, 
            u.last_name as user, 
            e.last_name as executor, 
            !b.expired as banned,
            (
                SELECT COUNT(*) FROM sm_admins 
                WHERE sm_admins.identity = notes.steamid
            ) as targetIsAdmin
        FROM notes
        LEFT JOIN view_${TABLE_PREFIX}_user u ON SUBSTRING(notes.steamid, 9) = u.steamid_part
        LEFT JOIN view_${TABLE_PREFIX}_user e ON SUBSTRING(notes.markedBy, 9) = e.steamid_part
        LEFT JOIN bans as b ON SUBSTRING(notes.steamid, 9) = SUBSTRING(b.steamid, 9)
        WHERE SUBSTRING(notes.steamid, 9) = SUBSTRING(?, 9) 
        ORDER BY notes.id DESC 
        LIMIT ? OFFSET ?`,
        [ userSteamId, limit, offset]
    )
    return notes.map(formatNote)
}

export async function listNotes(db: DBClient, options: APIListNotesQuery = {}): Promise<[APINote[], number]> {
    if(!options.page || options.page <= 0) options.page = 1
    if(!options.limit || options.limit <= 0) options.limit = 100

    const offset = (options.page - 1) * options.limit;

    const query = QueryBuilder.startSelect("notes")
        .select("notes.id")
        .select("notes.steamid")
        .select("notes.createdAt")
        .select("notes.markedBy")
        .select("notes.content")
        .select("u1.last_name", "user")
        .select("u2.last_name", "executor")
        .selectRaw("!bans.expired", "banned")
        .selectSubQuery(`SELECT COUNT(*) FROM sm_admins WHERE sm_admins.identity = notes.steamid`, "targetIsAdmin")
        .leftJoin(`view_${TABLE_PREFIX}_user`, "steamid_part", "=", "SUBSTRING(steamid, 9)", "u1", true)
        .leftJoin(`view_${TABLE_PREFIX}_user`, "steamid_part", "=", "SUBSTRING(markedBy, 9)", "u2", true)
        // TODO: this need substring but query builder's leftJoin makes an invalid query
        .leftJoin("bans", "steamid", "=", "notes.steamid", "bans", true)
        .sort("notes.id", SortDirection.Descending)
        .limit(options.limit, offset)
    
    if(options.search_content) query.where("content", "LIKE", `%${options.search_content}%`)
    if(options.search_user) {
        query.where("steamid", "LIKE", `%${options.search_user}%`)
        query.where("user", "LIKE", `%${options.search_user}%`)
    }

    const [[rawNotes], count] = await Promise.all([query.execute(db), query.executeCount(db)])
    const notes = rawNotes.map(formatNote) 

    // If we make a NotesManager, this should be moved there
    // Put any missing names in queue to be resolved
    notes.filter(note => note.client.id.startsWith("STEAMID") && !note.client.name)
        .forEach(note => PlayerManager.instance.enqueueNameResolve(new SteamID(note.client.id)))


    return [ notes, count ]
}

export async function createNote(db: DBClient, targetSteamId: string, creatorSteamId: string, content: string): Promise<number> {
    const [r] = await db.execute<ResultSetHeader>(`
        INSERT INTO notes (steamid, markedBy, content)
        VALUES (:steamid, :markedBy, :content)`,
        {
            content: content,
            steamid: targetSteamId,
            markedBy: creatorSteamId
        }
    )
    return r.insertId
}

export async function updateNote(db: DBClient, id: number, newContent: string): Promise<void> {
    await db.execute<ResultSetHeader>(`
        UPDATE notes
        SET content = ?
        WHERE id = ?`,
        [ newContent, id ]
    )
}

export async function deleteNote(db: DBClient, id: number): Promise<void> {
    await db.execute<ResultSetHeader>(`
        DELETE notes
        WHERE id = ?`,
        [ id ]
    )
}
