import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from 'fastify';
import SteamID from 'steamid';
import { APIListPlayersResponse, APIUserDetails, PlayerRecentEntry, UserNameEntry, UserProfileData } from '@srcpanel/common/User';
import PlayerManager from '../../modules/users/PlayerManager.js';
import { SteamIdParams, type APISteamIdParams } from '@srcpanel/common/schemas';


const RECENT_DEFAULT_LIMIT = 25

export default async function routes(fastify: FastifyInstance, opts: FastifyPluginOptions) {
  fastify.get(
    '/recent/:server?', 
    async (
      req: FastifyRequest<{ Params: { server?: string }, Querystring: { limit?: number, page?: string } }>, 
      reply
    ): Promise<APIListPlayersResponse<PlayerRecentEntry>> => {
      let limit = Number(req.query.limit) || RECENT_DEFAULT_LIMIT
      if (limit < 0 || limit > 100) limit = RECENT_DEFAULT_LIMIT

      const page = req.query.page && parseInt(req.query.page) || 1

      const recentResults = await PlayerManager.instance.getRecent({ 
        server: req.params.server,
        ignoreSteamID: req.user?.steamid2,
      }, page, limit)

      const recentEntries: APIListPlayersResponse<PlayerRecentEntry>['users'] = recentResults.map(entry => {
        return {
          ...entry.player.entry!,
          server: entry.server
        }
      })

      return {
        users: recentEntries
      }
    }
  )


  fastify.get(
    '/search/:query?', 
    async (
      req: FastifyRequest<{ Params: { query?: string }, Querystring: { query?: string } }>, 
      reply
    ): Promise<APIListPlayersResponse> => {
      const query = req.params.query || req.query.query
      if (!query) return reply.status(400).send({ error: 'MISISNG_PARAM', message: "Query (route OR query) parameter missing" })

      const players = await PlayerManager.instance.findPlayers(query, 10)

      return {
        users: players
          .filter(player => player.entry) // findPlayers populates no need to fetch
          .map(player => player.entry!)
      }
    }
  )

  fastify.post(
    '/:steamid/update', 
    { schema: { params: SteamIdParams } },
    async (req: FastifyRequest<{ Params: APISteamIdParams }>, reply) => {
      const steamid = req.api.params.steamid()

      const user = await fastify.users.fetchUser(steamid, true)
      return {
        user
      }
    }
  )

  fastify.get(
    '/:steamid/profile', 
    { schema: { params: SteamIdParams } },
    async (req: FastifyRequest<{ Params: APISteamIdParams }>, reply): Promise<UserProfileData> => {
      const steamid = req.api.params.steamid()
      const profile = await fastify.authmngr.getProfileData(steamid)
      if (!profile) throw reply.api.errors.notFound("PROFILE", "User has no profile data")
      reply.header("cache-control", "max-age 86400,stale-while-revalidate 0")
      return profile
    })

  fastify.get(
    '/:steamid/names', 
    { schema: { params: SteamIdParams } },
    async (req: FastifyRequest<{ Params: { steamid: string } }>, reply): Promise<UserNameEntry[]> => {
      const steamid = req.api.params.steamid()
      const names = await fastify.users.getUserNameHistory(steamid.getSteam2RenderedID())
      return names
    }
  )

  fastify.post(
    '/:steamid/profile', 
    { schema: { params: SteamIdParams } },
    async (req: FastifyRequest<{ Params: { steamid: string }, Body: UserProfileData }>, reply): Promise<UserProfileData> => {
    if (req.params.steamid !== req.user!.steamid2) {
      throw reply.api.errors.noPermission(null, "You can only edit your own profile")
    }
    await fastify.db.query(`
      INSERT INTO panel_user_data (steamid, birth_date, birth_month) 
      VALUES (?, ?, ?) 
      ON DUPLICATE KEY UPDATE birth_date = ?, birth_month = ?`,
      [req.user!.steamid2, req.body.birthDate, req.body.birthMonth, req.body.birthDate, req.body.birthMonth]
    )
    
    return reply.api.noContent()
  })

  fastify.get(
    '/:steamid', 
    { schema: { params: SteamIdParams } },
    async (
      req: FastifyRequest<{ Params: { steamid: string }, Querystring: { include?: string }}>, 
      reply
    ): Promise<APIUserDetails> => {
      const player = await req.api.params.requirePlayer("SteamId did not match any users.")
      const includes = req.query.include ? req.query.include.split(',') : []
      const userStart = Date.now()

      const result: APIUserDetails = {
        meta: {
          includes: {
            profile: false,
            admin: false,
            names: false,
          },
          times: {
            user: Date.now() - userStart
          }
        },
        user: player.entry
      }

      if (includes.includes("admin")) {
        result.admin = fastify.authmngr.getAdminExport(req.params.steamid)
        result.meta.includes.admin = true
      }
      if (includes.includes("profile")) {
        const profile = await fastify.authmngr.getProfileData(player.steamid)
        result.profile = profile
        result.meta.includes.profile = true
      }
      if (includes.includes("names")) {
        const names = await fastify.users.getUserNameHistory(req.params.steamid)
        result.names = names
        result.meta.includes.names = true
      }

      reply.header("cache-control", "max-age 86400,stale-while-revalidate 0")

      return result
    }
  )

  fastify.route({
    method: 'GET',
    url: '/:steamid/bans',
    schema: {
      params: SteamIdParams,
      response: {
        200: {
          type: 'object',
          properties: {
            bans: { type: 'array', default: [] },
          }
        }
      }
    },
    async handler(req, reply) {
      const steamid = req.api.params.steamid()
      const bans = await fastify.managers.bans.getBansForUser(steamid.getSteam2RenderedID())

      return {
        bans,
      }
    }
  })
}
