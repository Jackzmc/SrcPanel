export interface ShareData {
  id: string,
  name?: string,
  description?: string
  sourceFolder: string,
  steamAppid?: number,
  allowedExts: string[],
  downloadSources: DownloadSourceRecord,
  destinations: ShareDestinations
}

export interface ShareDestination {
  name?: string,
  /** The targets to restart, such as 'group' or 'group/specific-server' */
  restartTargets?: string[]
  /** @deprecated Replaced by restartTargets */
  serverIds?: string[],
  /** @deprecated Replaced by restartTargets */
  groupIds?: string[]
  /** The folders to symlink files to */
  paths: string[]
}
export type ShareDestinations = Record<string, ShareDestination>

export interface ShareInfo {
  id: string,
  description?: string
  sourceFolder: string;
  destinations: ShareDestinations,
  appid?: number,
  name: string,
  fileExts?: string[],
  downloadSources?: DownloadSourceRecord
}

export interface ExtendedShareInfo extends ShareInfo {
  appTitle: string | null
}

export enum ShareItemState {
    Pending,
    Resolving,
    Ready,
    Missing
}

export interface AddonInfo {
  state: ShareItemState,
  filename: string,
  filesize?: number,
  /** When addon was downloaded */
  downloaded?: number
  /** When file was last modified */
  lastModified?: number,
  workshop?: AddonWorkshopInfo,
  /** The destinations where addon is installed on */
  installInfo: Record<string, boolean>,
  /** The collection this addon is a child of, if any */
  collection?: WorkshopCollectionInfo | null,
  /** The time in unix seconds of when the item was last checked/scanned */
  lastCheckedTime: number,
  /** Any extra metadata, JSON encoded */
  meta: Record<string, any>,

}

export interface AddonCollectionInfo {
  collection: WorkshopCollectionInfo,
  children: AddonInfo[],
  chapterIds?: string[] | null
}
export interface AddonWorkshopInfo {
  publishedfileid: number
  deleted: boolean,
  title?: string,
  filesize?: number,
  fileUrl?: string,
  previewUrl?: string,
  description?: string,
  lastUpdated?: number
}

export interface AddonInstallInfo {
  states: Record<string, boolean>,
  created: number,
  modified: number,
  size: number
}

export interface APIShareAddons {
  addons: AddonInfo[],
  shareInfo: ShareInfo
}

export const DownloadSources = ["direct", "steam_workshop"] as const;
export type DownloadSource = typeof DownloadSources[number];
export type DownloadSourceRecord = Partial<Record<DownloadSource, boolean>>

export interface ChildWorkshopItem extends WorkshopItem {
  collection?: WorkshopCollectionInfo
}
export interface WorkshopCollectionInfo {
  id: string,
  name: string
}

export interface SteamUserDetails {
  steamid: string;
  communityvisibilitystate: number;
  profilestate: number;
  personaname: string;
  profileurl: string;
  avatar: string;
  avatarmedium: string;
  avatarfull: string;
  avatarhash: string;
  lastlogoff: number;
  personastate: number;
  primaryclanid: string;
  timecreated: number;
  personastateflags: number;
  loccountrycode: string;
  locstatecode: string;
}

/** A standalone workshop item */
export interface WorkshopItem {
  result: number,
  publishedfileid: string,
  creator: string,
  creator_app_id: number,
  consumer_app_id: number,
  filename: string,
  file_size: number,
  file_url: string,
  preview_url: string,
  hcontent_preview: string,
  title: string,
  description: string,
  time_created: number,
  time_updated: number,
  subscriptions: number,
  favorited: number,
  views: number,
  tags: {
    tag: string
  }[]
}

export interface ExtendedWorkshopItem extends WorkshopItem {
  consumer_app_title: string | null,
}

export interface CollectionWorkshopItem {
  item: ExtendedWorkshopItem,
  type: "collection",
  children: WorkshopItem[]
}
export interface ItemWorkshopItem {
  item: ExtendedWorkshopItem
  type: "item"
}
export type DetailWorkshopItem = CollectionWorkshopItem | ItemWorkshopItem

export type DetailsResponse = CollectionWorkshopItem | ItemWorkshopItem | { item: null | undefined, type: "none" }

/** Represents type of either a standalone workshop item OR a child workshop item of a collection */
export type AnyWorkshopItem = WorkshopItem | ChildWorkshopItem

export interface DownloadProgress {
  downloaded: number,
  total: number,
  state: DownloadState
}

export interface DownloadLogEntry {
  message: string,
  type: string,
  timestamp: number
}

export interface DownloadError {
  error: string,
  message?: string
}

/** Event entry */ 
export interface DownloadEventEntry<S extends DownloadEventType, T> {
  type: S,
  source: DownloadSource,
  data: T,
  itemId?: string
  itemData?: WorkshopItem|ChildWorkshopItem
}

/** An event emitted from a download queue */
export type DownloadEventType = "log" | "progress" | "finish" | "error"
export type DownloadEvent = DownloadEventEntry<"log", DownloadLogEntry> 
  | DownloadEventEntry<"progress", DownloadProgress>
  | DownloadEventEntry<"finish", null>
  | DownloadEventEntry<"error", DownloadError>


export enum DownloadState {
    /** Waiting to start downloading */ 
    Pending,
    /** Currently downloading */
    Downloading,
    Complete,
    Failed
}

export * from './share/websocket.js' 
