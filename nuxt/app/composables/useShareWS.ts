import type { ToastProps } from "@nuxt/ui";
import type { AddonInfo, AnyWorkshopItem, DownloadEvent, DownloadLogEntry, DownloadProgress, ScanEvent, WebsocketMessage, WebsocketRequest } from "@srcpanel/common/Share";

const MAX_LOG_HISTORY = 20
const MAX_RECONNECT_INTERVAL_MS = 1000 * 60
const prefix = '[ShareEventStream]'

export interface DownloadItemProgress {
  progress: DownloadProgress,
  item?: AnyWorkshopItem
}

export function useShareWS() {
  const logs = ref<DownloadLogEntry[]>([])
  const items = ref<Map<string, DownloadItemProgress>>(new Map())
  const subscriptions = new Set<string>()
  let addons = shallowRef<AddonInfo[]>()

  const toast = useToast()

  let ws: WebSocket
  let reconnectAttempts = 0

  function sendRequest(msg: WebsocketRequest) {
    
    ws.send(JSON.stringify(msg))
  }

  function setup() {
    if (import.meta.server) return
    // swap http(s)://example -> ws(s)://example
    const host = useRuntimeConfig().public.apiAuthUrl.replace('http', 'ws')
    ws?.close()
    ws = new WebSocket(`${host}/api/shares/event-stream`)
    ws.onerror = (event) => {
      console.warn(prefix, "connection error: ", event)
    }
    ws.addEventListener("close", (event) => {
      const base = Math.min(1000 * 2 ** reconnectAttempts, MAX_RECONNECT_INTERVAL_MS)
      const retryTime = base / 2 + Math.random() * (base / 2)
      reconnectAttempts++
      console.warn(prefix, `disconnected code=${event.code} reason="${event.reason}", reconnecting in`, retryTime, 'ms')

      setTimeout(() => setup(), retryTime)
    })
    ws.addEventListener("open", (event) => {
      console.info(prefix, 'Connected, subscribing to', [...subscriptions.keys()])
      logs.value = []
      items.value.clear()
      for(const sub of subscriptions.keys()) {
        sendRequest({ subscribe: sub })
      }
      reconnectAttempts = 0
    })
    ws.addEventListener("message", (wsEvent) => {
        const msg = JSON.parse(wsEvent.data) as WebsocketMessage
        if(msg.type === "event") {
          if(msg.event.type == "log") {
            logs.value.push(msg.event.data)
            if(logs.value.length > MAX_LOG_HISTORY) {
                logs.value.splice(0, logs.value.length - MAX_LOG_HISTORY)
            }
          } else if(msg.event.type == "progress") {
            if(!msg.event.itemId) return
            items.value.set(msg.event.itemId, { progress: msg.event.data, item: msg.event.itemData })
          } else if(msg.event.type == "finish") {
            toast.add({
                color: "success",
                title: "Download queue has finished"
            })
          }
        } else if(msg.type === "error") {
          console.warn("websocket error msg: ", msg)
        } else if(msg.type === "ok") {
          console.debug("websocket OK")
        } else if(msg.type === "scan") {
          if(addons.value) {
            mergeAddons(msg.event)
          }
        }
    })
  }

  async function subscribe(shareId: string, _addons?: Ref<AddonInfo[]>) {
    if (import.meta.server) return
    subscriptions.add(shareId)
    addons.value = _addons?.value
    // Wait until it's open before subscribing
    if(!ws || ws.readyState == ws.CLOSED) {
      setup()
    } else if(ws.readyState == ws.OPEN) {
      sendRequest({ subscribe: shareId })
    }
  }

  function mergeAddons(event: ScanEvent) {
    if(!addons.value) return
    console.debug(prefix, "merging addons", event)
    for(let i = 0; i < addons.value.length; i++) {
      const addon = addons.value[i]!
      // Remove the removed
      if(event.removed.includes(addon.filename)) {
        addons.value.splice(i, 1)
      } else if(event.changed[addon.filename]) {
        addons.value[i] = event.changed[addon.filename]!
      }
    }
    // Add all new ones
    addons.value.push(...event.added)
  }

  /**
   * Unsubscribe from events for all shares or specific
   * @param shareId if set, unsubs for just that share. not set, all shares
   */
  async function unsubscribe(shareId?: string) {
    if(shareId) subscriptions.delete(shareId)
    else subscriptions.clear()

    if(subscriptions.size === 0)
    ws?.close()
  }

  onUnmounted(() => {
    ws?.close()
    subscriptions.clear()
  });

  return { logs, items, subscribe, unsubscribe };
}

export type UseShareWSInstance = ReturnType<typeof useShareWS>