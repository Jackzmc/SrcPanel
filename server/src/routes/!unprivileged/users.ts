import { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from 'fastify';
import { toPng } from 'jdenticon'
import { IUserData } from '../../modules/users/UserManager.js';
import { USER_AGENT } from '../../util/version.js';
import { GUARD_REQUIRE_PLAYER } from '../../guards/users.js';
import { type APISteamIdParams } from '@srcpanel/common/schemas';
import type { PlayerEntry } from '@srcpanel/common/User';
import type PanelPlayer from '../../modules/users/Player.js';
import type SteamID from 'steamid';

const IDENTICON_SIZE = 150
const STEAM_IMG_FETCH_TIMEOUT = 10_000
type AvatarRequest =  FastifyRequest<{ Querystring: { noCache?: boolean }, Params: APISteamIdParams }>

export default async function routes(fastify: FastifyInstance, opts: FastifyPluginOptions) {
  GUARD_REQUIRE_PLAYER.register(fastify)

  fastify.get(
    "/:steamid/avatar", 
    { 
      logLevel: "warn", 
      preHandler: [ GUARD_REQUIRE_PLAYER.prehandler() ]
    }, 
    async (req: AvatarRequest, reply) => {
      const clientController = new AbortController();
      const onClose = () => clientController.abort(new Error('client cancelled'));
      req.raw.on('close', onClose);

      const steamid = GUARD_REQUIRE_PLAYER.getSteamID(req)

      try {
        const user = await fastify.core.playerManager.fetch(steamid)
        reply.header("access-control-allow-origin", "*")
        reply.header("cross-origin-resource-policy", "cross-origin")

        if (user?.entry.avatarHash) {
          return await handleSteamAvatar(req, reply, user, clientController)
        } else {
          return await handleGeneratedAvatar(req, reply, steamid)
        }
      } catch (ex) {
        req.log.error(ex, "avatar request error")
        return reply.code(500).send({
          error: 'INTERNAL_SERVER_ERROR',
          message: 'Unknown error occurred while fetching avatar'
        })
      } finally {
        req.raw.off('close', onClose)
      }
    }
  )
}

async function handleSteamAvatar(req: AvatarRequest, reply: FastifyReply, user: PanelPlayer, clientController: AbortController) {
  const etag = `"${user.entry?.avatarHash}"`
  if (!req.query.noCache) {
    reply.header("ETag", etag)
    reply.header("Cache-Control", "public, max-age=86400, s-maxage=604800, stale-while-revalidate=1382400, stale-if-error=1382400")
    reply.header("X-Avatar-Src", "steam")
  }

  if (req.headers["if-none-match"] === etag) {
    return reply.code(304).send()
  }

  try {
    const res = await fetch(
      `https://avatars.steamstatic.com/${user.entry?.avatarHash}_full.jpg`,
      { 
        signal: AbortSignal.any([AbortSignal.timeout(STEAM_IMG_FETCH_TIMEOUT), clientController.signal]),
        headers: {
          'User-Agent': USER_AGENT
        }
      }
    )
    reply.header("Content-Type", "image/jpeg")
    reply.header("content-disposition", `inline; filename="${user.steamid2}.jpg"`)
    return res.body
  } catch(err) {
    req.log.error({ steamid: user.steamid2 }, "failed to fetch avatar from steam: " + err)
    throw reply.api.errors.internal("STEAM_FETCH_ERROR", 'Unable to fetch avatar from steam')
  }
}

async function handleGeneratedAvatar(req: AvatarRequest, reply: FastifyReply, steamid: SteamID) {
  const etag = '"identicon"'
  if (!req.query.noCache) {
    reply.header("ETag", etag)
    reply.header("Cache-Control", "public, max-age=86400, s-maxage=604800, stale-while-revalidate=1382400, stale-if-error=1382400")
    reply.header("X-Avatar-Src", "identicon")
  }
  if (req.headers["if-none-match"] === etag) {
    return reply.code(304).send()
  }

  try {
    const buffer = toPng(steamid.getBigIntID().toString(), IDENTICON_SIZE)
    if (buffer.length > 0 && !req.query.noCache) {
      reply.header("ETag", etag)
      reply.header("Cache-Control", "public, max-age=86400, s-maxage=604800, stale-while-revalidate=1382400, stale-if-error=1382400")
    }
    reply.header("Content-Type", "image/png")
    reply.header("Content-Length", buffer.length)
    reply.header("X-Avatar-Src", "identicon")
    reply.header("content-disposition", `inline; filename="${steamid.getSteam2RenderedID()}.png"`)
    return buffer
  } catch(err) {
    req.log.error({ steamid: steamid.getSteam2RenderedID() }, "failed to generate identicon: " + err)
    throw reply.api.errors.internal("AVATAR_GENERATION_ERROR", 'Unable to generate avatar')
  }
}