import { FastifyInstance, FastifyPluginOptions, FastifyRequest, type FastifyReply } from 'fastify';
import { DynamicServerGroup } from '../../modules/servers/groups/DynamicServerGroup.js';
import SysInfo from 'systeminformation'
import type { APICreateGroupInstanceResult } from '@srcpanel/common/Server';

const MIN_MEMORY_PERCENT_AVAILABLE = 0.25
const MIN_CPU_PERCENT_FREE = 0.10

/**
 * Checks and throws if there is insufficient system resources (CPU, MEMORY)
 * @param req 
 * @param reply 
 */
async function checkResources(req: FastifyRequest, reply: FastifyReply) {
    const errors: string[] = []
    const cpu = await SysInfo.currentLoad()
    const avgLoadPercent = cpu.avgLoad / 100
    if((1.0 - avgLoadPercent) < MIN_CPU_PERCENT_FREE) {
        req.log.error({
            avgLoad: avgLoadPercent,
            currentLoad: cpu.currentLoad / 100,
            threshold: MIN_CPU_PERCENT_FREE
        }, "CPU resources limited")
        errors.push("System CPU resources have reached their limit")
    }

    const memory = await SysInfo.mem()
    const memoryPercent = memory.available / memory.total
    if(memoryPercent < MIN_MEMORY_PERCENT_AVAILABLE) {
        req.log.error({
            available: memory.available,
            total: memory.total,
            percentAvailable: memoryPercent,
            threshold: MIN_MEMORY_PERCENT_AVAILABLE
        }, "Memory resources limited")
        errors.push("System Memory resources have reached their limit")
    }

    if(errors.length > 0) {
        throw reply.api.errors.generic(403, {
            error: "NO_FREE_RESOURCES",
            message: "There are not enough system resources to start this server at this time.",
            errors
        })
    }
}

export default async function routes(fastify: FastifyInstance, opts: FastifyPluginOptions) {
    fastify.post('/:groupId/servers', 
        async (req: FastifyRequest<{Params: { groupId: string}, Querystring: { start: boolean }}>, reply): Promise<APICreateGroupInstanceResult> => 
        {
            const group = fastify.servers.getGroup(req.params.groupId)
            if(!group) throw reply.api.errors.notFound("GROUP")

            await checkResources(req, reply)

            if(group instanceof DynamicServerGroup) {
                try {
                    const server = await group.createNewServer()
                    if(req.query.start) {
                        await server.start()
                    }
                    req.log.info({ groupId: req.params.groupId, serverId: server.id }, "server instance created")
                    return {
                        id: server.ContainerInstance.ContainerId,
                        name: server.name,
                        serverId: server.id,
                        hostname: server.hostname,
                        ip: server.ip,
                        port: server.port,
                        type: server.game,
                    }
                } catch(err: any) {
                    req.log.error({ err, name: `groups/${req.params.groupId}` }, `failed to create instance`)
                    throw reply.api.errors.internal("CREATE_ERROR", err.message)
                }
            }
            throw reply.api.errors.badRequest("INVALID_GROUP_TYPE", "The group is not a dynamic group and cannot create instances")
        })
}