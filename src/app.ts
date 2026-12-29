import { timingSafeEqual } from 'node:crypto'
import express, { type ErrorRequestHandler } from 'express'
import { createKeikiClient, isIdempotencyKey, isMessageInput, type KeikiOptions } from './keiki.js'
import { createWebhookHandler, type WebhookOptions } from './webhook.js'

type AppOptions = {
  keiki: KeikiOptions
  webhook: WebhookOptions
  sendApiToken: string
}

function matchesToken(authorization: string | undefined, token: string): boolean {
  if (!authorization?.startsWith('Bearer ')) return false
  const received = Buffer.from(authorization.slice('Bearer '.length))
  const expected = Buffer.from(token)
  return expected.length > 0 && received.length === expected.length && timingSafeEqual(received, expected)
}

const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
  switch (error.type) {
    case 'entity.parse.failed':
      res.status(400).json({ error: 'invalid_json' })
      break
    case 'entity.too.large':
      res.status(413).json({ error: 'body_too_large' })
      break
    case 'encoding.unsupported':
    case 'charset.unsupported':
      res.status(415).json({ error: 'unsupported_encoding' })
      break
    default:
      res.status(500).json({ error: 'internal_error' })
  }
}

export function createApp({ keiki, webhook, sendApiToken }: AppOptions) {
  const app = express()
  const client = createKeikiClient(keiki)

  app.disable('x-powered-by')
  app.get('/health', (_req, res) => res.json({ ok: true }))
  app.post('/webhooks/keiki', express.raw({ type: '*/*', inflate: false }), createWebhookHandler(webhook))
  app.use(express.json())

  app.post('/api/messages', async (req, res) => {
    if (!matchesToken(req.get('Authorization'), sendApiToken)) {
      res.status(401).json({ error: 'unauthorized' })
      return
    }

    const key = req.get('Idempotency-Key')
    if (!isIdempotencyKey(key) || !isMessageInput(req.body)) {
      res.status(400).json({ error: 'expected an Idempotency-Key header, an E.164 recipient, and non-empty text' })
      return
    }

    let result
    try {
      result = await client.sendMessage(req.body, key)
    } catch {
      res.status(502).json({ error: 'keiki_unavailable' })
      return
    }

    res.set('X-Content-Type-Options', 'nosniff')
    res.status(result.status).type(result.isJson ? 'application/json' : 'text/plain').send(result.body)
  })

  app.use(handleError)
  return app
}
