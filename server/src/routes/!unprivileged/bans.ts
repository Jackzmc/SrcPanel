import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from 'fastify';
import { APIBanFlags, APIBanResponse, type ListAPIBan } from '@srcpanel/common/Ban';
import { CreateBanAppealQuerySchema, type APICreateAppealQuery } from '@srcpanel/common/bans/schemas';

export default async function routes(fastify: FastifyInstance, opts: FastifyPluginOptions) {
  fastify.get('/', async (req: FastifyRequest<{ Querystring: { limit?: number, page?: number, include: string } }>, reply): Promise<APIBanResponse> => {
    const authorized = await fastify.authmngr.isAuthorized(req)

    let page = Number(req.query.page)
    if (!page || page < 0) page = 1

    let limit = Number(req.query.limit)
    if (!limit || limit < 1) limit = 100

    const offset = (page - 1) * limit;

    const bans = await fastify.managers.bans.getBans({
      limit,
      offset,
      expiredOnly: req.query.include !== 'expired'
    })


    return {
      totalBans: bans.length,
      bans: bans.map(row => {
        if(!authorized) delete row.reason
        return row as ListAPIBan
      })
    }
  })

  // TODO: we probably need to add some sort of limitation to this
  fastify.post(
    '/:id/appeal',
    { 
      schema: { querystring: CreateBanAppealQuerySchema },
      config: { rateLimit: { max: 3, timeWindow: 60_000 } }
    }, 
    async (req: FastifyRequest<{ Params: { id: number }, Querystring: APICreateAppealQuery }>, reply) => {
    const ban = await fastify.managers.bans.getBan(req.params.id)
    if (!ban) throw reply.api.errors.notFound("BAN")

    if (ban.flags & APIBanFlags.Suspended) {
      throw reply.api.errors.generic(409, {
        error: "BAN_SUSPENDED",
        message: "The specified ban is suspended/in-active"
      })
    } else if (ban.flags & APIBanFlags.AppealBanned) {
      throw reply.api.errors.noPermission("APPEAL_DENIED", "This ban cannot be appealed")
    }

    const appeals = await fastify.managers.bans.getAppeals(ban.id)
    if (appeals.length > 0) {
      throw reply.api.errors.badRequest("APPEAL_EXISTS", "There is already pending appeal for this ban")
    }

    const id = await fastify.managers.bans.insertBanAppeal(ban.id, req.query.message, req.ip)

    return {
      appealId: id
    }
  })
}
