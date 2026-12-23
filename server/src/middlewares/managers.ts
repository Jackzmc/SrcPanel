import { FastifyInstance } from 'fastify';
import FastifyPlugin from 'fastify-plugin'
import User from '../modules/users/User.js';
import { SESSION_VERSION } from '../routes/auth/steam.js';

import * as Sentry from '@sentry/node'
import { CACHE_FOLDER, CONFIG_FOLDER, CoreModules, DATA_FOLDER } from '../core/index.js';
import { registerPlugin } from '../modules/metrics/prometheus.js';
import SteamID from 'steamid';
import { generateRequestAPI } from './request.js';
import { generateResponseAPI } from './response.js';

async function db(fastify: FastifyInstance, options: CoreModules) {
  await registerPlugin(fastify)

  fastify.decorate("cache", options.modules.cacheManager)
  fastify.decorate("paths", {
    config: CONFIG_FOLDER,
    cache: CACHE_FOLDER,
    data: DATA_FOLDER
  })
  fastify.decorate('users', options.modules.userManager)
  fastify.decorate('authmngr', options.modules.authManager)
  fastify.decorate('steam', options.modules.steam)
  fastify.decorate('servers', options.modules.serverManager)
  fastify.decorate('config', options.modules.configManager)
  fastify.decorate('jobs', options.modules.jobScheduler)
  fastify.decorate('managers', {
    discussions: options.modules.discussions,
    bans: options.modules.bansManager,
  })
  fastify.decorate('data', options.modules.dataManager)
  fastify.decorate('logs', options.modules.logsManager)

  fastify.decorate('db', options.db)
  fastify.decorate('core', options.modules)

  fastify.decorateRequest("api")
  fastify.decorateRequest("user")
  fastify.decorateReply("api")

  fastify.addHook('preHandler', async (req, reply) => {
    if (req.session?.user) {
      if (req.session.version !== SESSION_VERSION) {
        await req.session.destroy()
        throw reply.api.errors.notLoggedIn("SESSION_EXPIRED", `Session has expired (target:${SESSION_VERSION}, cur:${req.session.version})`)
      }
      req.user = User.create(fastify.core, new SteamID(req.session.user.steamid))
    } else if (req.headers['x-apikey'] || req.headers['authorization']) {
      let token: string;
      if (typeof req.headers['authorization'] === 'string') {
        const split = req.headers['authorization'].split(" ")
        if (split.length == 2 && split[0].toLowerCase() == "Bearer") token = split[1]
        else throw reply.api.errors.notLoggedIn("INVALID_APIKEY", "Invalid token or token type, must be Bearer <token>")
      } else if (typeof req.headers['x-apikey'] == 'string') {
        token = req.headers['x-apikey']
      } else {
        throw reply.api.errors.notLoggedIn("INVALID_APIKEY", "Missing or invalid x-apikey or authorization header")
      }

      const apikey = await fastify.authmngr.apikeys.get(token)
      if (apikey) {
        req.user = User.create(fastify.core, new SteamID(apikey.steamid))
      }
    }

    if(req.user) {
      Sentry.setUser({
        id: req.user.steamid2,
        username: req.user.cachedName,
        ip_address: req.ip
      })
    }

    req.api = generateRequestAPI(req)
    reply.api = generateResponseAPI(reply)
  })
}
export default FastifyPlugin(db)
