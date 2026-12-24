import type { FastifyReply, FastifyRequest } from "fastify"
import { ErrorWithCode } from "../util/index.js"

export function generateResponseAPI(reply: FastifyReply) {
    const errors = {
        /**
         * Returns generic error response { error, message } with given status code
         * @param statusCode The status code to send
         * @param error the error to send, always sent in FULL_UPPERCASE
         * @param message Message to send
         * @param extraFields Object of any other fields to merge onto reply
         */
        error(statusCode: number, error: string, message: string, extraFields?: Record<string, any>): ErrorWithCode {
            return new ErrorWithCode(error, message, statusCode, extraFields)
        },
        internal(error: string | null, message?: string) {
            return new ErrorWithCode(error ?? "INTERNAL_SERVER_ERROR", message ?? "An unknown error has occurred", 500)
        },
        /**
         * Returns generic error response { error, message } with given status code
         * @param statusCode The status code to send
         * @param error the error to send, always sent in FULL_UPPERCASE
         * @param message Message to send
         * @param extraFields Object of any other fields to merge onto reply
         */
        generic(statusCode: number, body: { error: string, message: string, [field: string]: any }): ErrorWithCode {
            const { error, message, ...other } = body
            return new ErrorWithCode(error, message, statusCode, other)
        },
        /**
         * Indicates that the request is 400 BAD REQUEST
         * @param code The error code, or "BAD_REQUEST" by default
         * @param message The message to show
         */
        badRequest(errorCode: string | null, message: string): ErrorWithCode {
            return this.generic(400, { 
                error: errorCode ?? "BAD_REQUEST", 
                message
            })
        },
        /**
         * Indicates that user is 401 UNAUTHORIZED
         * @param code The error code, or "NOT_LOGGED_IN" by default
         * @param message The message to show, or "You are not logged in" by default
         */
        notLoggedIn(code = "NOT_LOGGED_IN", message = "You are not logged in"): ErrorWithCode {
            return this.generic(401, { error: code, message })
        },
        /**
         * Indicates that user lacks the permission (is 403 FORBIDDEN) to perform an action 
         * @param altMessage Alternative message. Defaults to "You are not authorized to access this resource."
         * @param permCode The specific permission code they do not have 
         */
        noPermission(permCode: string | null, altMessage?: string): ErrorWithCode {
            let message = altMessage
            if(!message) { 
                message = "You are not authorized to access this resource."
                if(permCode) {
                    message += ` Permission: ${permCode}`
                }
            }
            return this.generic(403, { error: "NO_PERMISSION", message, permCode })
        },
        /**
         * Indicates that a resource or route was 404 NOT FOUND. 
         * @param resource Optional, resource that was specifically not found, error code becomes %RESOURCE%_NOT_FOUND
         * @param message Optional, message to show instead of %RESOURCE% was not found
         */
        notFound(resource?: string | null, message?: string): ErrorWithCode {
            const errorCode = resource ? `${resource.toUpperCase()}_NOT_FOUND` : 'NOT_FOUND'
            return this.generic(404, { 
                error: errorCode, 
                message: message ?? `${resource ?? 'Entity or route'} was not found`
            })
        }
    }

    async function noContent() {
        return await reply.status(204).send()
    }

    return { errors, noContent }
}

