import Type, { type Static } from "typebox"

export const ErrorResponseSchema = Type.Object({
  error: Type.String(),
  message: Type.String()
})

export type APIErrorResponse = Static<typeof ErrorResponseSchema>