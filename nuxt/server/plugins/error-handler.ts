import * as Sentry from '@sentry/nuxt'
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('error', (error, { event }) => {
    if(error.message.startsWith("Page not found")) return
    if(error.cause && typeof error.cause === "object" && 'statusCode' in error.cause) {
      console.error('[nitro:error]', error.cause.statusCode)
    } else {
      console.error('[nitro:error]', (import.meta.dev ? error?.stack : error?.message) ?? error)
    }

    // Only send to Sentry if it's initialized on the server
    // If using @sentry/nuxt, import from there
    try {
      Sentry.captureException(error, {
        extra: {
          url: event?.path,
          method: event?.method,
        },
      })
    } catch (e) {
      console.error('[nitro:error] Sentry capture failed:', e)
    }
  })
})
