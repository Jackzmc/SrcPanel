import Feature from "./Feature.js";
import Server from "../Server.js";
import { getGlobalWriter, NamespacedMetric } from "../../metrics/influx.js";
import { ComputeStats, NetworkStats, ServerStatusData, ServerStatusSource } from "@srcpanel/common/Server";
import { AnnotationX, AnnotationY, FinaleStage, GAME_DIFFICULTY_STRINGS, GameState, InfectedClass, LiveDataCache, PlayerGameAction, PlayerMove, PlayerState } from "@srcpanel/common/Live";
import DockerServer from "../docker/DockerServer.js";
import { ContainerStats } from "dockerode";
import { Server_Metric, Server_MetricFull } from "@srcpanel/common/ServerWebsocket";
import { METRIC_SERVERS_UPTIME } from "../../../modules/metrics/prometheus.js";
import Logger, { type PinoLogger } from '#/util/logger.js'


// The maximum number of statistics to hold
const MAX_STATS_HISTORY = 400
// Number of miliseconds between every history addition
const STATS_HISTORY_INTERVAL = 1000 * 15

export interface InfluxConfig {
  host: string,
  port?: number,
  protocol?: "http" | "https"
  database: string
}

export default class MetricsFeature extends Feature {
    #latestComputeStats: ComputeStats | null = null

    #computeStatsHistory: ComputeStats[] = []
    #lastHistoryTime: number = 0

    #annotationsX: AnnotationX[] = []
    #annotationsY: AnnotationY[] = []

    #metric: NamespacedMetric
    
    constructor(server: Server) {
        super("Metrics", server)
        this.#metric = new NamespacedMetric(`servers`, { 
          server_id: server.id, 
          game: server.game 
        })
    }

    get #dockerServer() : DockerServer | null {
      if(this._server instanceof DockerServer) {
        return this._server
      } else {
        return null
      }
    }

    get available() {
        return this.hasInflux || this._server instanceof DockerServer
    }

    get hasInflux() {
      return getGlobalWriter() != null
    }

    #parseDockerStats(data: string) {
        const stats: ContainerStats = JSON.parse(data)
        const cpuDelta = stats.cpu_stats.cpu_usage.total_usage - stats.precpu_stats.cpu_usage.total_usage
        const systemCpuDelta = stats.cpu_stats.system_cpu_usage - stats.precpu_stats.system_cpu_usage
        const memoryUsed = stats.memory_stats.usage - stats.memory_stats.stats?.inactive_file
        const collectionTime = Math.round(Date.now()/1000)
        const computeStats: ComputeStats = {
          collectionTime,
          // https://docs.docker.com/reference/api/engine/version/v1.45/#tag/Container/operation/ContainerExport
          cpu_stats: stats.cpu_stats ? {
            cpu_usage: (cpuDelta / systemCpuDelta) * stats.cpu_stats.online_cpus * 100.0,
            online_cpus: stats.cpu_stats.online_cpus
          } : null,
          memory_stats: stats.memory_stats ? {
            usage: memoryUsed,
            usage_percent: (memoryUsed / stats.memory_stats.limit) * 100.0,
            limit: stats.memory_stats.limit
          } : null,
          network_stats: stats.networks ? Object.fromEntries(Object.entries(stats.networks).map(([intf, net]) => {
            let rxRate = 0
            let txRate = 0
            if(this.#latestComputeStats?.network_stats[intf]) {
              const timeDiff = this.#latestComputeStats.collectionTime - collectionTime
              rxRate = (this.#latestComputeStats?.network_stats[intf].bytesRxTotal - net.rx_bytes) / timeDiff
              txRate = (this.#latestComputeStats?.network_stats[intf].bytesTxTotal - net.tx_bytes) / timeDiff
            }

            return [intf, {
              bytesRxTotal: net.rx_bytes,
              bytesTxTotal: net.tx_bytes,

              bytesRxRate: rxRate,
              bytesTxRate: txRate,

              packetsRx: net.rx_packets,
              packetsTx: net.tx_packets,
              droppedTx: net.tx_errors,
              droppedRx: net.rx_dropped
            } as NetworkStats]
          })) : {}
        }
        this.#latestComputeStats = computeStats
        // Only record every STATS_HISTORY_INTERVAL, as we don't want to store the last 100ms but the last 100 minutes
        if(Date.now() - this.#lastHistoryTime > STATS_HISTORY_INTERVAL) {
            this._server.ws.broadcast({
              type: "metric",
              metric: computeStats
            } as Server_Metric)
            this.#lastHistoryTime = Date.now()
            // TODO: maybe avg?
            this.#computeStatsHistory.push(computeStats)
            if(this.#computeStatsHistory.length > MAX_STATS_HISTORY) {
              this.#computeStatsHistory.splice(0, 1)
            }
        }
    }

    async init() {
      if(!this.available) return
      if(this.#dockerServer) {
        const stream = await this.#dockerServer.ContainerInstance.Container.stats({ stream: true })
        stream.on("data", (data) => {
          // Multiple lines of data can come at once
          // There is always a \n at the very end
          for(const line of data.toString().split("\n")) {
            if(line == "") break // ignore ending newline
            try {
              this.#parseDockerStats(line)
            } catch(err) {
              this._log.error({ err: err.message }, "failed to parse docker stats")
            }
          }
        })
      }
    } 

    get ComputeStats(): ComputeStats | null {
      return this.#latestComputeStats
    }

    get ComputeStatsHistory(): ComputeStats[] {
      return this.#computeStatsHistory
    }

    get ComputeStatsHistoryInterval() {
      return STATS_HISTORY_INTERVAL
    }

    get Annotations() {
      return {
          xaxis: this.#annotationsX,
          yaxis: this.#annotationsY,
      }
    }

    /** Return this earliest timestamp of compute stats history */
    get EarliestXTime() {
      return this.#computeStatsHistory[0]?.collectionTime ?? 0
    }

    /**
     * Records metrics for current status
     * @param data 
     * @param source 
     */
    // Called periodically by gamedig check system
    recordStatus(data: ServerStatusData | null, source: ServerStatusSource) {
      if(!this.hasInflux) return

      if(this._server.uptime) {
        this.#metric.send("uptime_secs", this._server.uptime)
        METRIC_SERVERS_UPTIME.set({ server_id: this._server.id }, this._server.uptime)
      }

      // Defaults to gamedig's value, but overwritten by live as source of truth
      let playerCount: number|undefined = data?.players.length

      // We only log live status stuff when it's updated
      if(source == "live" && this._server.plugin.HasData) {
        const live = this._server.plugin.liveStatus!
        const difficulty = this._server.plugin?.liveStatus?.game?.difficulty
        const labels = {
          map: this._server.status.data?.map, 
          gamemode: this._server.status.data?.gamemode,
          difficulty: difficulty?.valueOf().toString(),
          difficulty_str: difficulty ? GAME_DIFFICULTY_STRINGS[difficulty]! : undefined
        }

        // Overwrite player count with live as source of truth
        if(live.game?.state === GameState.None) playerCount = Object.keys(live.clients).length
        else playerCount = undefined

        const values = this.getMetricValues(live)
        if(values) {
            if(live.game) {
          const durationSec = (Date.now()/1000) - live.game?.campaignStartTime
            this.#metric.send("game_duration_sec", Math.round(durationSec), labels)
          }
          // Send infected counts for every class
          for(const [key, count] of Object.entries(values.infected))
            this.#metric.send("infected_count", count, { class: key })

          this.#metric.send("survivor_avg_mapflow", values.survivors.avgFlow, labels)
          this.#metric.send("survivor_avg_health", values.survivors.avgFlow, labels)
          this.#metric.send("survivor_states", values.survivors.alive, { ...labels, "state": "alive" })
          this.#metric.send("survivor_states", values.survivors.dead, { ...labels, "state": "dead" })
          this.#metric.send("survivor_states", values.survivors.incapped, { ...labels, "state": "incapped" })
        }

        if(live.finale && live.finale.stage != FinaleStage.Unknown) {
          this.#metric.send("finale_stage", live.finale.stage, labels)
        }
      }
      // We know player count from live OR gamedig - so we can always send it
      // We don't send labels as if no lvie data, we would have nothing for difficulty
      if(playerCount != null) {
        this.#metric.send("player_count", playerCount)
      }
    }

    getMetricValues(live: LiveDataCache) {
      const values = {
        survivors: {
          avgFlow: 0,
          avgHealth: 0,
          incapped: 0,
          alive: 0,
          dead: 0,
        },
        infected: {
          tank: 0,
          boomer: 0,
          spitter: 0,
          hunter: 0,
          jockey: 0,
          smoker: 0,
          charger: 0
        }
      }
      let numSurvivors = 0
      let hasRealPlayers = false

      for(const client of Object.values(live.clients)) {
        if(!hasRealPlayers && client.steamid !== 'BOT') hasRealPlayers = true

        if(client.survivor) {
          values.survivors.avgFlow += client.survivor.flowPercent
          values.survivors.avgHealth += client.survivor.permHealth
          if(client.isAlive) {
            if(client.survivor!.move == PlayerMove.Incapped)
              values.survivors.incapped++
            else
              values.survivors.alive++
          } else {
            values.survivors.dead++
          }
          numSurvivors++
        }

        if(client.infected) {
          switch(client.infected.class) {
            case InfectedClass.Boomer: values.infected.boomer++; break
            case InfectedClass.Spitter: values.infected.spitter++; break
            case InfectedClass.Hunter: values.infected.hunter++; break
            case InfectedClass.Smoker: values.infected.smoker++; break
            case InfectedClass.Charger: values.infected.charger++; break
            case InfectedClass.Jockey: values.infected.jockey++; break
            case InfectedClass.Tank: values.infected.tank++; break
          }
        }


      }

      if(numSurvivors > 0) {
        values.survivors.avgFlow /= numSurvivors
        values.survivors.avgHealth /= numSurvivors
      }
      // Only return if we have real players
      if(!hasRealPlayers) return values
    }

    addAnnotationX(annotation: AnnotationX) {
        this.#annotationsX.push(annotation)
        this.#cleanupOldAnnotations()

        this.broadcastWSFullMetrics()
    }
    addAnnotationY(annotation: AnnotationY) {
        this.#annotationsY.push(annotation)
        
    }

    #cleanupOldAnnotations() {
      const earliestX = this._server.metrics.EarliestXTime
      this.#annotationsX = this.#annotationsX.filter(a => {
          return a.x >= earliestX
      })
    }

    broadcastWSFullMetrics() {
      this._server.ws.broadcast({
        type: "metric_full",
        history: this.#computeStatsHistory,
        annotations: this.Annotations
      } as Server_MetricFull)
    }

    recordViewerCount(count: number) {
      this.#metric.send("live_viewers", count)
    }

    recordRecordCounts(tx: number, rx: number) {
      this.#metric.sendMultiple([
        ["records_recv", rx],
        ["records_sent", tx]
      ])
    }
}