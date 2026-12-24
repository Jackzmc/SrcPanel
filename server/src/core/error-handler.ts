import type { FastifyReply, FastifyRequest } from "fastify"
import { ErrorWithCode } from "../util/index.js"
import Sentry from '#/sentry.js'

export default function errorHandler(
    error: unknown, 
    request: FastifyRequest, 
    reply: FastifyReply
): any {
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
    Sentry.captureException()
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
    request.log.error({ err: error, statusCode, obj })
  } else if(typeof error == 'object' && error != null && 'validation' in error) {
    obj.errors = error.validation
  } else if(statusCode === 429) {
    request.log.warn({ ip: request.ip, user: request.user?.steamid2 }, "rate limit")
  }
  if(reply.sent) return request.log.warn("reply already sent")
  return reply.status(statusCode).send(obj);
}