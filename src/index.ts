import { createApp } from './app.js'
import { keikiOptionsFromEnv, requiredEnv } from './keiki.js'

const port = Number(process.env.PORT ?? 3000)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid port number')

const app = createApp({
  keiki: keikiOptionsFromEnv(),
  sendApiToken: requiredEnv('SEND_API_TOKEN'),
  webhook: {
    signingSecret: requiredEnv('KEIKI_WEBHOOK_SIGNING_SECRET'),
    handlers: {
      onDelivered: ({ eventId, messageId }) => console.info('delivered', { eventId, messageId }),
      onRead: ({ eventId, messageId }) => console.info('read', { eventId, messageId }),
      onFailed: ({ eventId, messageId }) => console.info('failed', { eventId, messageId }),
    },
  },
})

app.listen(port, () => console.info(`Keiki starter listening on port ${port}`))
