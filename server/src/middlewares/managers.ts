import { FastifyInstance, type FastifyBaseLogger, type FastifyReply, type FastifyRequest, type FastifySchema, type FastifyTypeProviderDefault, type RawServerDefault, type RouteGenericInterface } from 'fastify';
import FastifyPlugin from 'fastify-plugin'
import User from '../modules/users/User.js';
import { SESSION_VERSION } from '../routes/auth/steam.js';

import * as Sentry from '@sentry/node'
import { CACHE_FOLDER, CONFIG_FOLDER, CoreModules, DATA_FOLDER } from '../core/index.js';
import { registerPlugin } from '../modules/metrics/prometheus.js';
import SteamID from 'steamid';
import { generateRequestAPI } from './request.js';
import { generateResponseAPI } from './response.js';
import type { ResolveFastifyRequestType } from 'fastify/types/type-provider.js';
import type { IncomingMessage, ServerResponse } from 'node:http';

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

  fastify.addHook('onRequest', async (req, reply) => {
    req.api = generateRequestAPI(req, reply)
    reply.api = generateResponseAPI(reply)
  })
  fastify.addHook('preHandler', async (req, reply) => {
    await setupAuth( req, reply, fastify );

    setupSentry( req );

    setupConfig( req );
  })
}
export default FastifyPlugin(db)

function setupConfig( req: FastifyRequest<RouteGenericInterface, RawServerDefault, IncomingMessage, FastifySchema, FastifyTypeProviderDefault, unknown, FastifyBaseLogger, ResolveFastifyRequestType<FastifyTypeProviderDefault, FastifySchema, RouteGenericInterface>> ) {
  setupPermissions( req );
}

function setupPermissions( req: FastifyRequest<RouteGenericInterface, RawServerDefault, IncomingMessage, FastifySchema, FastifyTypeProviderDefault, unknown, FastifyBaseLogger, ResolveFastifyRequestType<FastifyTypeProviderDefault, FastifySchema, RouteGenericInterface>> ) {
  const perms = req.routeOptions.config.permission;
  if ( perms != undefined ) {
    if ( typeof perms === "object" ) {
      req.api.requirePermission(
        perms.code,
        perms.options ? perms.options( req ) : undefined
      );
    } else {
      req.api.requirePermission( perms );
    }
  }
}

function setupSentry( req: FastifyRequest<RouteGenericInterface, RawServerDefault, IncomingMessage, FastifySchema, FastifyTypeProviderDefault, unknown, FastifyBaseLogger, ResolveFastifyRequestType<FastifyTypeProviderDefault, FastifySchema, RouteGenericInterface>> ) {
  if ( req.user ) {
    Sentry.setUser( {
      id: req.user.steamid2,
      username: req.user.cachedName,
      ip_address: req.ip
    } );
  }
}

async function setupAuth( req: FastifyRequest<RouteGenericInterface, RawServerDefault, IncomingMessage, FastifySchema, FastifyTypeProviderDefault, unknown, FastifyBaseLogger, ResolveFastifyRequestType<FastifyTypeProviderDefault, FastifySchema, RouteGenericInterface>>, reply: FastifyReply<RouteGenericInterface, RawServerDefault, IncomingMessage, ServerResponse<IncomingMessage>, unknown, FastifySchema, FastifyTypeProviderDefault, unknown>, fastify: FastifyInstance<RawServerDefault, IncomingMessage, ServerResponse<IncomingMessage>, FastifyBaseLogger, FastifyTypeProviderDefault> ) {
  if ( req.session?.user ) {
    if ( req.session.version !== SESSION_VERSION ) {
      await req.session.destroy();
      throw reply.api.errors.notLoggedIn( "SESSION_EXPIRED", `Session has expired (target:${SESSION_VERSION}, cur:${req.session.version})` );
    }
    req.user = User.create( fastify.core, new SteamID( req.session.user.steamid ) );
  } else if ( req.headers['x-apikey'] || req.headers['authorization'] ) {
    let token: string;
    if ( typeof req.headers['authorization'] === 'string' ) {
      const split = req.headers['authorization'].split( " " );
      if ( split.length == 2 && split[0].toLowerCase() == "Bearer" ) token = split[1];
      else throw reply.api.errors.notLoggedIn( "INVALID_APIKEY", "Invalid token or token type, must be Bearer <token>" );
    } else if ( typeof req.headers['x-apikey'] == 'string' ) {
      token = req.headers['x-apikey'];
    } else {
      throw reply.api.errors.notLoggedIn( "INVALID_APIKEY", "Missing or invalid x-apikey or authorization header" );
    }

    const apikey = await fastify.authmngr.apikeys.get( token );
    if ( apikey ) {
      req.user = User.create( fastify.core, new SteamID( apikey.steamid ) );
    }
  }
}

