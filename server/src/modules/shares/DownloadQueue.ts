import { DownloadLogEntry, DownloadProgress, DownloadState, ShareItemState, type AnyWorkshopItem } from "@srcpanel/common/Share"
import SteamAPI from "../../util/steam.js"
import Share from "./Share.js"
import { join } from "node:path"
import { serializeWorkshopItem } from "./ShareUtils.js"
import pLimit from "p-limit"
import Logger, { type PinoLogger } from '#/util/logger.js'
import { METRIC_SHARE_DOWNLOAD_COUNT } from "#/modules/metrics/prometheus.js"
import { getMetadata } from "./metadata/index.js"

/// Limits the number of active downloads. Globally shared between all queues
const CONCURRENT_LIMIT = pLimit(5)

/** How long a workshop download can take before it times out */
const DOWNLOAD_TIMEOUT_MS = 1000 * 60 * 10 // 10 min
/** Number of items to hold in log history */
const MAX_LOG_HISTORY = 20
/** The time in ms after queue is completed to cleanup logs & other data */
const CLEANUP_IDLE_TIME_MS = 30000

/** Represents requested downloaded item */
interface QueueEntry {
    item: AnyWorkshopItem,
    destinations?: string[]
}

interface QueueEntryContainer {
    entry: QueueEntry
    progress: DownloadProgress
}

export default class WorkshopDownloadQueue {
    #share: Share
    #log: PinoLogger

    #logs: DownloadLogEntry[] = []
    #items: Map<string, QueueEntryContainer> = new Map()
    #inFlight = new Set<Promise<void>>()
    #pendingRestartServers: string[] = []
    #cleanupTimeout?: ReturnType<typeof setTimeout>

    constructor(share: Share) {
        this.#share = share
        this.#log = Logger.child({ name: `WorkshopDLQueue/${share.id}` })
    }

    /** The number of items in the queue to be processed */
    get pendingItems() {
        return this.#inFlight.size
    }

    /** List of log entries relating to download */
    get logs() {
        return this.#logs
    }

    /** Map of item ids to progress */
    get items() {
        return structuredClone(this.#items)
    }

    /**
     * Enqueues a list of items to be downloaded. Does not check for items being collection themselves
     * @param items list of items to install
     * @param destinations list of optional destinations to install to on completition
     */
    downloadItems(items: AnyWorkshopItem[], destinations?: string[]) {
        this.#log.trace({ size: items.length }, "adding to queue")

        // If first item in queue, wipe any existing pending servers
        // We also ensure all previous data is cleared
        if(this.#inFlight.size === 0) {
            this.#pendingRestartServers = []
            this.#cleanup()
        }

        for(const item of items) {
            // Set their initial progress
            const container = {
                entry: {
                    item,
                    destinations
                },
                progress: {
                    downloaded: 0,
                    total: Number(item.file_size),
                    state: DownloadState.Pending
                }
            }
            this.#items.set(item.publishedfileid, container)
            // Enqueue download for this specific item
            const itemPromise = CONCURRENT_LIMIT(async() => await this.#startDownload(container))
                // This catches error of this call, not of the concurrent limit's queue itself
                .catch(err => {
                    this.#updateProgress(container, progress => {
                        progress.state = DownloadState.Failed
                    })
                    this.#log.error({ id: item.publishedfileid, err }, `download failed`)
                    if(err instanceof QueueError) {
                        this.#addLog("ERROR", err.message)
                    } else {
                        this.#addLog("ERROR", `Failed to download ${item.publishedfileid}`)
                    }
                })
                // On item complete
                .finally(() => {
                    this.#inFlight.delete(itemPromise)
                    // Notify if we completed queue (last item)
                    if(this.#inFlight.size == 0) {
                        this.#finish()
                    }
                })
            this.#inFlight.add(itemPromise)
        }
    }


    /** Called on queue completition */
    // TODO: this seems to be called multiple times if multiple separate downloads are queued?
    // is .finally()'s inflight check bad?
    #finish() {
        this.#share.eventStream.emit("finish")
        this.#addLog("INFO", "Queue has finished")
        // After some inactivity, we clear out everything
        clearTimeout(this.#cleanupTimeout)
        this.#cleanupTimeout = setTimeout(() => this.#cleanup(), CLEANUP_IDLE_TIME_MS)
    }

    /**
     * Cleanup items and logs after queue completes
     * We don't clean pending restart servers as we can keep that around until next queue starts
     */
    #cleanup() {
        this.#items.clear()
        this.#logs = []
        this.#cleanupTimeout = undefined
    }

    /** Utility to update tracked progress & emit event */
    #updateProgress(entry: QueueEntryContainer, fn: (progress: DownloadProgress) => void) {
        fn(entry.progress)
        this.#share.eventStream.emit("progress", entry.progress, entry.entry.item.filename, entry.entry.item)
    }

    /** 
     * Starts the download for the specific entry 
     * Handles progress, install
     * */
    async #startDownload(data: QueueEntryContainer): Promise<void> {
        return new Promise((resolve, reject) => {
            const filename = `${data.entry.item.publishedfileid}.vpk`
            this.#addLog("DOWNLOAD", `Started download of ${filename}`)

            this.#log.debug({ filename }, "download started")

            this.#updateProgress(data, progress => {
                progress.state = DownloadState.Downloading
            })
        
            const event = SteamAPI.downloadItemProgress(
                data.entry.item, 
                this.#share.sourceFolder, 
                { timeout: DOWNLOAD_TIMEOUT_MS }
            )
            event.addListener("progress", (curBytes, totalBytes) => {
                this.#updateProgress(data, progress => {
                    progress.downloaded = curBytes
                })
            })
            event.addListener("finish", async (curBytes, totalBytes) => {
                if (curBytes != data.entry.item.file_size) {
                    return reject(new QueueError(`Downloaded size mismatch (downloaded ${curBytes} bytes, expected ${data.entry.item.file_size} bytes)`))
                } 

                this.#updateProgress(data, progress => {
                    progress.state = DownloadState.Complete
                    progress.downloaded = curBytes
                })
                
                this.#log.debug({ filename }, "download completed")
                this.#addLog("DOWNLOAD", `Downloaded ${filename}`, filename)
                
                // Attempt to extract any metadata (addon info) from file.
                // Okay if it fails
                let meta: Record<string, any> = {}
                try {
                    meta = await getMetadata(join(this.#share.sourceFolder, filename))
                } catch(err) {
                    this.#log.warn({ id: data.entry.item.publishedfileid, err }, "metadata error")
                    this.#addLog("WARN", `Could not get file metadata for ${filename}`, filename)
                }
                
                // We catch this as it may have downloaded but there is a database issue
                // So we just try to recover and hope we can at least install the file itself (symlink it)
                try {
                    await this.#share.db.upsertAddon(
                        filename, 
                        {
                            filesize: data.entry.item.file_size,
                            lastModified: data.entry.item.time_updated
                        }, 
                        ShareItemState.Ready, 
                        meta
                    )

                    // Add workshop info
                    const coll = 'collection' in data.entry.item ? data.entry.item.collection : undefined
                    await this.#share.db.addWorkshopInfo(filename, serializeWorkshopItem(data.entry.item), coll)
                        .catch(err => {
                            this.#addLog("ERROR", `Error adding workshop information for ${filename}`, filename)
                            this.#log.warn({ id: data.entry.item.publishedfileid }, "addWorkshopInfo error: " + err.stack)
                        })
                } catch(err) {
                    this.#addLog("ERROR", `Could not record ${filename} to database`, filename)
                    this.#log.error({ id: data.entry.item.publishedfileid }, "db error: " + err.stack)
                }
                
                // Enable for every destination
                if(data.entry.destinations) {
                    for(const dest of data.entry.destinations) {
                        try {
                            await this.#share.enable(filename, dest)
                            
                            // Add any servers we should restart once queue is over
                            if(this.#share.destinations[dest].restartTargets) 
                            this.#pendingRestartServers.push(...this.#share.destinations[dest].restartTargets)
                        } catch(err) {
                            const code = err.code ? `(${err.code})` : ''
                            this.#addLog("ERROR", `Failed to enable ${filename} on destination ${dest} ${code}`, filename)
                            this.#log.warn({ id: data.entry.item.publishedfileid, dest }, "could not symlink file: " + err.stack)
                        }
                    }
                }

                METRIC_SHARE_DOWNLOAD_COUNT.inc({ share_id: this.#share.id, source: "steam_workshop" })

                resolve()
            })
        })
    }

    /** Add new entry to the queue log.  
     * Logs are automatically sent to subscribers
    */
    #addLog(type: string, message: string, itemId?: string): void {
        const log = {
            type,
            message,
            timestamp: Date.now()
        }
        this.#logs.push(log)
        // Remove extra
        if(this.#logs.length > MAX_LOG_HISTORY) {
            this.#logs.splice(0, this.#logs.length - MAX_LOG_HISTORY)
        }

        this.#share.eventStream.emit("log", log, itemId)
    }
}

/** Represents an error that is safe to show directly to user */
export class QueueError extends Error {
}