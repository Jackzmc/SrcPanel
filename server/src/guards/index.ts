import type { FastifyInstance, preHandlerAsyncHookHandler } from "fastify"

export interface Guard {
    register(fastify: FastifyInstance): void;
    prehandler(): preHandlerAsyncHookHandler
}