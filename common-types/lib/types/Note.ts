export interface APINote {
  id: number,
  content: string,
  client: NoteUser,
  createdAt: number,
  markedBy: NoteUser,
  banned: boolean
  action?: string[]
}
/** @deprecated use APINote */
export type APINote = APINote
export interface NoteUser {
  id: string,
  name?: string,
  isAdmin?: boolean,
  avatarUrl?: string
}

export interface APINotesResponse {
  totalNotes?: number,
  notesCount?: number,
  notes: APINote[]
}
export interface APIListUserNotes {
  notes: APINote[]
}

export interface APICreateNoteResponse {
  /** ID of new note */
  id: number
}