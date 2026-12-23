// This is very very messy.
// One day this will be cleaned up...

import 'dotenv/config'
import Fastify, { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import FastifyCookie from '@fastify/cookie'
import FastifySession from '@fastify/session'
import fastifyWebsocket from '@fastify/websocket'
import FastifyEtag from '@fastify/etag'
import MySQLSession from 'express-mysql-session'
import SteamAPI from './util/steam.js'
import AuthManager from './modules/auth/AuthManager.js';
import ServerManager from './modules/servers/ServerManager.js';
import UserManager from './modules/users/UserManager.js';
import { readdir } from 'fs/promises';
import path from 'path'
import cors from '@fastify/cors'
import fastifyUrlData from '@fastify/url-data'

import { FastifyPluginOptions } from 'fastify';
import { CustomFastifySession } from '@srcpanel/common/User'
import User from './modules/users/User.js';
import ConfigManager from './modules/ConfigManager.js';

import FastifyHelmet from '@fastify/helmet'
import { fastifySSE } from '@fastify/sse'
import DiscussionManager from './modules/discussions/DiscussionManager.js';
import TaskManager from './modules/tasks/TaskManager.js'
import CacheManager from './modules/CacheManager.js'

import MiddleManager from './middlewares/managers.js'
import { ErrorWithCode, LISTEN_HOST, LISTEN_PORT, sleep } from './util/index.js'
import { DataManagerInstance } from './modules/DataManager.js'
import { getGlobalWriter, sendMetric } from './modules/metrics/influx.js'
import init, { onCoreShutdown, type CoreModules } from './core/index.js'
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox'

import './sentry.js'

const START_TIME = performance.now()
const FORCE_SHUTDOWN_TIMEOUT = 20_000

const MySQLStore = MySQLSession(FastifySession)

import loggerInstance from '#/util/logger.js'

const core = await init()

const app = Fastify({
  pluginTimeout: 30_000,
  trustProxy: process.env.NODE_ENV === "production",
  loggerInstance
})
app.withTypeProvider<TypeBoxTypeProvider>()
import * as Sentry from '@sentry/node' 

process.on('unhandledRejection', (reason: any, promise ) => {
  app.log.fatal({ err: reason }, 'Unhandled promise rejection');
  process.exit(1)
});
// app.log.trace("trace")
// app.log.debug("debug")
// app.log.info("info")
// app.log.warn("warn")
// app.log.error("error")
// app.log.fatal("fatal")
let hadSignal = false, ready = false
async function onSignal(signal: NodeJS.Signals) {
  // If already had a SIGTERM, just shut down instantly
  if (hadSignal || !ready) {
    process.exit(0)
    return
  }
  hadSignal = true
  
  app.log.info(`SIGNAL ${signal} -- SHUTTING DOWN`)
  setTimeout(() => {
    app.log.error("Timed out, forcing shutdown")
    process.exit(1)
  }, FORCE_SHUTDOWN_TIMEOUT)
  // Handle shutdown logic
  app.log.trace('calling shutdown handlers')
  await Promise.allSettled([
    await onCoreShutdown(),
    // flush & close influxdb global writer
    (async() => {
      const writer = getGlobalWriter()
      if(writer) await writer.close()
    }),
  ])
  app.log.trace("closing fastify")
  await app.close()
  app.log.trace('flushing sentry logs')
  await Sentry.close(2000)
  app.log.trace("closing pool")
  await app.db.end()

  process.exit(0)
}
["SIGUSR2", "SIGINT", "SIGTERM"].map((signal) => {
  process.on(signal, onSignal)
})

declare module 'fastify' {
  export interface FastifyInstance {
    db: CoreModules['db'];
    core: CoreModules['modules'];

    data: DataManagerInstance,
    steam: SteamAPI,
    authmngr: AuthManager,
    servers: ServerManager,
    users: UserManager,
    config: ConfigManager,
    managers: {
      discussions: DiscussionManager,
      bans: BansManager
    },
    jobs: TaskManager,
    paths: {
      config: string,
      data: string,
      cache: string
    },
    cache: CacheManager,
    logs: LogsManager
  }
  export interface FastifyRequest {
    user?: User,
    api: ReturnType<typeof generateRequestAPI>
  }
  export interface FastifyReply {
    api: ReturnType<typeof generateResponseAPI>
  }
  //eslint-disable-next-line @typescript-eslint/no-wrapper-object-types 
  //eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface Session extends CustomFastifySession { }
}


const CORS_WHITELIST = process.env.CORS_WHITELIST ? process.env.CORS_WHITELIST.split(",") : ["localhost:8080"]
await app.register(cors, {
  origin: CORS_WHITELIST,
  methods: ["GET", "POST", "PATCH", "UPDATE", "DELETE"]
})
await app.register(FastifyHelmet, {
  // TODO: proper impl
  contentSecurityPolicy: false
})
await app.register(FastifyEtag)
await app.register(fastifyWebsocket)
await app.register(fastifyUrlData)
await app.register(fastifySSE)
import internalMetrics from './hooks/metrics.js'
import { METRIC_STARTUP_TIME } from './modules/metrics/prometheus.js'
import { loadBots } from './modules/bots/index.js'
import LogsManager from './modules/logs/LogsManager.js'
import { TABLE_PREFIX } from './core/database.js'
import type BansManager from './modules/bans/BansManager.js'
import fastifyRateLimit from '@fastify/rate-limit'
import type { generateResponseAPI } from './middlewares/response.js'
import type { generateRequestAPI } from './middlewares/request.js'

await app.register(internalMetrics)

app.setErrorHandler(async (error, request, reply) => {
  // This is a *little* hacky but want consistent errors.
  // Unfortunately some things throw errors such as rate limits
  let statusCode = 500
  let obj: Record<string, any> = {
    error: "INTERNAL_SERVER_ERROR",
    message: "An unexpected internal error has occurred"
  }
  if(error instanceof ErrorWithCode) {
    statusCode = error.statusCode
    obj = {
      error: error.code,
      message: error.message,
      ...error.extraFields
    }
  } else if(error instanceof Error) {
    if('code' in error && typeof error.code === "string") obj.error = error.code
    if('statusCode' in error && typeof error.statusCode === "number") statusCode = error.statusCode
    obj.message = error.message
  } else if(typeof error == "object" && error) {
    if('code' in error && typeof error.code === "string") obj.error = error.code
    if('message' in error && typeof error.message === "string") obj.message = error.message
    if('statusCode' in error && typeof error.statusCode === "number") statusCode = error.statusCode
  } else if(typeof error == "string") {
    obj.message = error
  }

  if(obj.error === "RATE_LIMIT") statusCode = 429

  if(statusCode === 500) {
    Sentry.captureException(error, { 
      user: request.user ? {
        id: request.user.steamid2,
        username: request.user.cachedName,
        ip_address: request.ip
      } : undefined,
      extra: {
        route: request.url,
      },
      tags: {
        errorHandler: true
      }
    });
    app.log.error({ err: error, statusCode, obj })
  } else if(typeof error == 'object' && error != null && 'validation' in error) {
    obj.errors = error.validation
  } else if(statusCode === 429) {
    request.log.warn({ ip: request.ip, user: request.user?.steamid2 }, "rate limit")
  }
  if(reply.sent) return request.log.warn("reply already sent")
  return reply.status(statusCode).send(obj);
});



await app.register(MiddleManager, core)
  .then(async () => {
    if  (hadSignal) return

    scheduleActivityLogPartition(app as unknown as FastifyInstance);

    await app.register(fastifyRateLimit, {
      global: true,
      hook: 'preHandler',
      max: (req, ctx) => req.user ? 50 : 14,
      timeWindow: '1 second',
      keyGenerator: (request) => {
        return request.headers['x-real-ip'] as string // nginx
        || request.headers['x-forwarded-for'] as string
        || request.user?.steamid2 
        || request.ip 
      },
      errorResponseBuilder: (request, context) => new ErrorWithCode("RATE_LIMIT", `Rate limit exceeded, retry in ${context.after}`)
    })

    await app.register(FastifyCookie, {
      secret: process.env.SESSION_SECRET as string,
    })
    await app.register(FastifySession, {
      secret: process.env.SESSION_SECRET as string,
      cookieName: 'srcpanel_session',
      cookie: {
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        // sameSite: process.env.NODE_ENV === "production" ? "strict" : "lax",
        maxAge: 1.21e+9,
        httpOnly: true
      },
      store: new MySQLStore(
        {
          schema: {
            tableName: `${TABLE_PREFIX}_sessions`,
          },
          
        }, 
        /* @ts-expect-error this works okay, breaks in fastify-session@11.1.6 */ 
        await app.db.getConnection(),
      ),
      saveUninitialized: false
    })

    // CORS: 
    app.addHook('preHandler', (request, reply, next) => {
      if (request.headers.origin && CORS_WHITELIST.includes(request.headers.origin)) {
        reply.header("Access-Control-Allow-Origin", request.headers.origin)
      }
      return next()
    })

    const mainPrefix = `/api/`

    async function loadRoutes(rootPrefix: string = "/", folderPath: string) {
      const dirents = await readdir(folderPath, { withFileTypes: true })

      /**
       * This system is... old and messy
       * The original idea was !! prefixed folders would be authenticated and single ! would be unauthenticated
       * But should just have an "authorized" and "unauthorized" folder instead of the weird prefix system
       */

      for (const dirent of dirents) {
        if (dirent.isDirectory()) {
          let prefix: string;
          if (dirent.name[0] === "!") {
            prefix = rootPrefix
            if (dirent.name[1] === "!") {
              app.register(async (fastify: FastifyInstance, opts: FastifyPluginOptions) => {
                // Add auth check to !! folder routes
                fastify.addHook('preHandler', async (req, reply) => {
                  if(process.env.DANGER_IGNORE_AUTH != "1") {
                    await fastify.authmngr.verify(req, reply)
                  } else {
                    req.log.warn({}, "ignoring auth for request")
                  }
                })
                await loadRoutes(prefix, path.join(folderPath, dirent.name))
              })
              continue
            }
          } else {
            prefix = `${rootPrefix}${dirent.name}/`
          }

          await loadRoutes(prefix, path.join(folderPath, dirent.name))

        } else if (dirent.isFile()) {
          // Check if a file, then check if js/ts file
          const match = dirent.name.match(/^(.+)\.(.+)$/)
          if (!match) return
          const [, name, ext] = match
          if (ext === "js" || ext === "ts") {
            // Figure out route prefix from name (index -> use folder, otherwise use file name)
            const prefix = (name === "index") ? rootPrefix : `${rootPrefix}${name}`
            try {
              await app.register(import(`file://${path.join(folderPath, dirent.name)}`), { prefix })
            } catch (err) {
              app.log.fatal({ err }, `Could not load route ${name}. prefix=${prefix}`)
              process.exit(1)
            }
          }
        }
      }

    }
    if (hadSignal) return

    await loadRoutes(mainPrefix, path.join(import.meta.dirname, './routes'))

    await setupNotFound(app as unknown as FastifyInstance)
    
    await app.listen({
      host: LISTEN_HOST,
      port: LISTEN_PORT
    })
    METRIC_STARTUP_TIME.set(performance.now() - START_TIME)
    sendMetric("startup_time_ms", performance.now() - START_TIME)
    
    ready = true

    // Load anything later
    await loadBots(core.modules)
})

async function setupNotFound(app: FastifyInstance) {
    // HACK: app.rateLimit isn't defined until a period of time (usually 1-3ms)
    // Despite the github issue about it needing to be await'd, it still occurs
    const TIMEOUT = 1000
    const time = Date.now()
    while(!app.rateLimit || Date.now() - time > TIMEOUT) {
        await sleep(10)
    }

  // If exceed timeout, just let it crash from the error, just in case it magically worked anyway
  app.setNotFoundHandler({
    preHandler: app.rateLimit({
      max: 4,
      timeWindow: 500
    }),
  }, async (req: FastifyRequest, reply: FastifyReply) => {
    throw reply.api.errors.notFound(null, `Route ${req.method} "${req.url}" not found`)
  })
}

// TODO: move to own file?
/**
 * Schedules to add new partition to activity_log in a yearly basis
 */
function scheduleActivityLogPartition(app: FastifyInstance) {
  const endOfYear = new Date()
  endOfYear.setUTCMonth(11) // dec
  endOfYear.setUTCDate(31)
  endOfYear.setUTCHours(0)

  function nextDate(prev: Date) {
    prev.setFullYear(prev.getFullYear() + 1)
    return prev
  }

  const job = app.jobs.register("activity_log.add_year_partition", async () => {
    // This runs on Dec 31 of current year
    const nextYear = new Date().getFullYear() + 1
    await app.logs.addPartitionForYear(nextYear)
  })

  app.jobs.scheduleRepeatingCustom(job, endOfYear, nextDate)

}