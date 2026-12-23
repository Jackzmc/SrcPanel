import { FastifyInstance, FastifyPluginOptions, FastifyRequest } from 'fastify';
import { RowDataPacket } from 'mysql2';
import { join } from 'path';
import { readFile } from 'fs/promises';
import { ServerDetailed, ServerInfo, type APIDetailedStatus } from '@srcpanel/common/Server';
import { UserPrivilegeCode } from '@srcpanel/common/Privileges';
import { TABLE_PREFIX } from '../../core/database.js';

const COMMENT_LINE_REGEX = new RegExp(/^\s*(\/\/|#)/)
const HIDDEN_COMMANDS = [
  "rcon_password"
]
export default async function routes(fastify: FastifyInstance, opts: FastifyPluginOptions) {
  fastify.addContentTypeParser(
    'text/plain',
    { parseAs: 'string' },
    (req, body, done) => done(null, body)
  )

  fastify.get('/:id', async (req: FastifyRequest<{ Params: { id: 'string' } }>, reply): Promise<ServerInfo> => {
    const server = fastify.servers.getServer(req.params.id)
    if (!server) throw reply.api.errors.notFound("SERVER")
    const [code, granted] = req.user!.requirePermission("servers.view", { resourceId: server.id })
    if (!granted) throw reply.api.errors.noPermission(code, "You do not have permission to view this server")

    return server.info
  })


  fastify.get('/:id/data', async (req: FastifyRequest<{ Params: { id: 'string' } }>, reply): Promise<ServerDetailed> => {
    const server = fastify.servers.getServer(req.params.id)
    if (!server) throw reply.api.errors.notFound("SERVER")
    const [code, granted] = req.user!.requirePermission("servers.view", { resourceId: server.id })
    if (!granted) throw reply.api.errors.noPermission(code, "You do not have permission to view this server")
    const configs = req.user!.hasPermission("servers.configs.read", server.id) && server.configs?.available ? await server.configs.getConfigFiles() : null

    return {
      server: server.info,
      uptime: server.uptime,
      startTime: server.startTime,
      live: server.plugin?.liveStatus,
      voiceMembers: server.voice.members,
      configs
    }
  })

  fastify.get('/:id/status', async (req: FastifyRequest<{ Params: { id: 'string' } }>, reply): Promise<APIDetailedStatus> => {
    const server = fastify.servers.getServer(req.params.id)
    if (!server) throw reply.api.errors.notFound("SERVER")
    const [code, granted] = req.user!.requirePermission("servers.view", { resourceId: server.id })
    if (!granted) throw reply.api.errors.noPermission(code, "You do not have permission to view this server")
    
    // Get active status first, before gamedig overwrites
    const status = server.status
    const gamedig = await server.getGamedigStatus()
    const live = server.plugin.status

    return {
      status,
      sources: {
        gamedig,
        live
      },
      internalHost: server.internalHost
    }
  })

  fastify.get('/:id/configs', async (req: FastifyRequest<{ Params: { id: 'string' }, Querystring: { path: 'string', raw?: boolean } }>, reply) => {
    const server = fastify.servers.getServer(req.params.id)
    if (!server) throw reply.api.errors.notFound("SERVER")
    else if (!req.query.path) throw reply.api.errors.badRequest("MISSING_CFG_PATH", "Provide the path of the config with the ?path parameter") 
    else if (!server.configs?.available) throw reply.api.errors.error(501,"NO_CFG_SETUP","Server has no config path configured")

    const [code, granted] = req.user!.requirePermission(`servers.configs.${req.query.raw ? 'read_raw' : 'read'}`, { resourceId: server.id })
    if (!granted) throw reply.api.errors.noPermission(code, "You do not have permission to view server configs")

    const path = join(server.configs.configDir, req.query.path)
    // Make sure supplied path has no path traversal
    if (path.startsWith(server.configs.configDir)) {
      try {
        if (req.query.raw) return await readFile(path, 'utf-8')
        const lines = (await readFile(path, 'utf-8')).split("\n")
        const records: { command: string, type: string, value: string, cvar?: string }[] = []
        for (const line of lines) {
          // Ignore comments
          if (COMMENT_LINE_REGEX.test(line) || line.trim() == "") continue
          const split = line.split(/\s/)
          if (split.length > 1) {
            const command = split.shift()!
            if (HIDDEN_COMMANDS.includes(command)) {
              records.push({
                command,
                type: "hidden",
                value: '**HIDDEN**'
              })
              continue
            }
            let cvar: string | undefined = undefined
            if (command === "sm_cvar" && split.length > 2) {
              cvar = split.shift()
            }
            let value = split.join(" ").trim()
            const type = isNaN(Number(value)) ? "string" : "number"
            if (type === "string" && value.at(0) == '"' && value.at(-1) == '"') {
              value = value.slice(1, -1)
            }
            records.push({
              command,
              value,
              cvar,
              type
            })

          }
        }
        return records
      } catch (err: any) {
        if (err.code == "ENOENT") {
          return reply.code(404).send({
            error: "INVALID_PATH",
            message: "Path specified is invalid or does not exist"
          })
        } else {
          fastify.log.error(err)
          return reply.code(500).send({
            error: "READ_FILE_ERROR",
            message: "An error occurred while parsing or reading config file"
          })
        }
      }
    } else {
      return reply.code(400).send({
        error: "INVALID_PATH",
        message: "Path specified is invalid"
      })
    }
  })

  fastify.get('/:id/activities', async (req: FastifyRequest<{ Params: { id: 'string' } }>, reply) => {
    const server = fastify.servers.getServer(req.params.id)
    if (!server) throw reply.api.errors.notFound("SERVER")

    const [code, granted] = req.user!.requirePermission("servers.view", { resourceId: server.id })
    if (!granted) throw reply.api.errors.noPermission(code, "You do not have permission to view server configs")


    if (server.activityLogId) {
      const [rows] = await fastify.db.execute<RowDataPacket[]>(`SELECT client, target, type, id, message, timestamp, u1.last_name as clientName, u2.last_name as targetName
        FROM activity_log
        LEFT JOIN view_${TABLE_PREFIX}_user as u1 ON u1.steamid_part = SUBSTRING(client, 9)
        LEFT JOIN view_${TABLE_PREFIX}_user as u2 ON u2.steamid_part = SUBSTRING(target, 9)
        WHERE 
          timestamp >= UNIX_TIMESTAMP(DATE_SUB(NOW(), INTERVAL 2 DAY))
          AND server = ?
        ORDER BY timestamp DESC
        LIMIT 5`,
        [server.activityLogId]
      )
      return { activities: rows }
    }

    return reply.code(404).send({
      error: "SERVER_LACKS_ACTIVITY",
      message: "Server does not support recent activity logs"
    })
  })

  fastify.get('/:id/generate-jwt', async (req: FastifyRequest<{ Params: { id: 'string' } }>, reply) => {
    const server = fastify.servers.getServer(req.params.id)
    if (!server) throw reply.api.errors.notFound("SERVER")

    const [code, granted] = req.user!.requirePermission("servers.generate_jwt", { resourceId: server.id })
    if (!granted) throw reply.api.errors.noPermission(code, "You do not have permission to generate a JWT for this server")

    const token = await server.plugin.generateToken(req.user!.steamid2)
    await req.user!.log(null, `%client% generated auth token for %server%`, {
      code,
      metadata: {
        server: server.id,
      }
    })
    reply.header("Content-Type", "text/plain")
    return reply.code(200).send(token)
  })


  fastify.post('/:id/start', async (req: FastifyRequest<{ Params: { id: 'string' } }>, reply) => {
    const server = fastify.servers.getServer(req.params.id)
    if (!server) throw reply.api.errors.notFound("SERVER")

    const [code, granted] = req.user!.requirePermission("servers.action.builtin.start", { resourceId: server.id })
    if (!granted) throw reply.api.errors.noPermission(code, "You do not have permission to start this server")

    try {
      await server.start()
      await req.user!.log(null, `%client% ran action %namespace%:%command%`, {
        code,
        metadata: {
          server: server.id,
          namespace: 'builtin',
          command: 'start'
        }
      })
      reply.status(204).send()
    } catch (err: any) {
      return reply.code(500).send({
        error: "SERVER_ERROR",
        message: "Server returned an error: " + err.message,
        code: 500
      })
    }
  })

  fastify.post('/:id/action/:action', async (req: FastifyRequest<{ Params: { id: string, action: string } }>, reply) => {
    const server = fastify.servers.getServer(req.params.id)
    if (!server) throw reply.api.errors.notFound("SERVER")

    if (!server.canPerformCommands) {
      throw reply.api.errors.generic(503, {
        error: "SERVER_UNAVAILABLE", 
        message: "Command support is not available on this server at this time."
      })
    }

    let namespace = "default"
    let command: string = req.params.action
    const split = req.params.action.split(":")
    if (split.length > 1) {
      [namespace, command] = split
    }

    const [code, granted] = req.user!.requirePermission(`servers.plugin.${namespace}.${command}` as UserPrivilegeCode, { resourceId: server.id })
    if (!granted) throw reply.api.errors.noPermission(code, "You do not have permission to perform that action")

    await req.user!.log(null, `%client% ran action %namespace%:%command%`, {
      code,
      metadata: {
        server: server.id,
        namespace,
        command
      }
    })
    const response = await server.performAction(command, namespace)
    return {
      resultType: response.type,
      result: response.result,
      message: response.message
    }
  })

  fastify.post('/:id/cmd', async (req: FastifyRequest<{ Params: { id: string }, Querystring: { 'no-response'?: boolean }, Body: string }>, reply) => {
    const server = fastify.servers.getServer(req.params.id)
    if (!server) throw reply.api.errors.notFound("SERVER")

    if (req.body.includes("rcon_password"))
      throw reply.api.errors.noPermission(null, "You do not have permission to perform that action")
    const [code, granted] = req.user!.requirePermission("servers.plugin.default." + req.params.id as UserPrivilegeCode, { resourceIds: [server.id] })
    if (!granted) throw reply.api.errors.noPermission(code, "You do not have permission to perform that action")

    if (!server.canPerformCommands) {
      return reply.code(400).send({
        error: "NO_PLUGIN",
        message: "Command support is not available on this server at this time."
      })
    }

    await req.user!.log(null, `%client% ran command %cmd% on %server%`, {
      code,
      metadata: {
        server: server.id,
        cmd: req.body
      }
    })
    // await fastify.authmngr.notifyAdmins(`Admin ${req.user!.steamid2} ran server command \"${req.body}\" on server ${server.id}. Log entry: ${id}`, "notify_rcon_use", {
    //     targetSteamid: req.user!.steamid2
    // })
    const response = await server.performAction(req.body, "default")
    if (req.query['no-response'])
      return reply.api.noContent()
    else return {
      resultType: response.type,
      result: response.result,
      message: response.message
    }
  })

  fastify.post('/:id/stop', async (req: FastifyRequest<{ Querystring: { force?: boolean }, Params: { id: 'string' } }>, reply) => {
    const server = fastify.servers.getServer(req.params.id)
    if (!server) throw reply.api.errors.notFound("SERVER")

    const [code, granted] = req.user!.requirePermission(req.query.force ? "servers.action.builtin.stop" : "servers.action.builtin.request_stop", { resourceId: server.id })
    if (!granted) throw reply.api.errors.noPermission(code, "You do not have permission to stop this server")

    try {
      await server.stop(Boolean(req.query.force))
      await req.user!.log(null, `%client% ran action %namespace%:%command%`, {
        code,
        metadata: {
          server: server.id,
          namespace: 'builtin',
          command: req.query.force ? 'request_stop' : 'stop'
        }
      })
      // If not systemd, hope server auto restarts
      reply.status(204).send()
    } catch (err: any) {
      req.log.error({ err }, 'server stop error')
      throw reply.api.errors.internal("SERVER_ERROR", "Server returned an error on shutdown: " + err.message)
    }
  })

  fastify.post('/:id/create', async (req: FastifyRequest<{ Params: { id: 'string' } }>, reply) => {
    reply.code(501).send()
  })

  fastify.get('/:id/logs', async (req: FastifyRequest<{ Params: { id: 'string' } }>, reply) => {
    const server = fastify.servers.getServer(req.params.id)
    if (!server) throw reply.api.errors.notFound("SERVER")

    const [code, granted] = req.user!.requirePermission("servers.view_console", { resourceId: server.id })
    if (!granted) throw reply.api.errors.noPermission(code, "You do not view this resource")

    if (!server.console) {
      throw reply.api.errors.generic(501, {
        error: "NO_LOG_SUPPORT",
        message: "Server does not support logs"
      })
    }

    return server.console?.logs.join("\n")
  })
}
