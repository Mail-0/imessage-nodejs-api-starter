import { KeikiSignatureError, verifyKeikiRequest } from '@onkeiki/channels'
import type { RequestHandler } from 'express'

type MessageEvent = {
  version: 1
  eventId: string
  agentId: string
  conversationId: string
  occurredAt: string
  messageId: string
  providerMessageId: string | null
  channel: string | null
  line: string | null
  deliveredAt: string | null
}

type Delivered = MessageEvent & { type: 'keiki.message.delivered'; status: 'delivered' }
type Read = MessageEvent & { type: 'keiki.message.read'; status: 'read'; readAt: string }
type Failed = MessageEvent & { type: 'keiki.message.failed'; status: 'failed'; error: string | null }

type EventHandler<T> = (event: T) => void | Promise<void>

export type WebhookHandlers = {
  onDelivered: EventHandler<Delivered>
  onRead: EventHandler<Read>
  onFailed: EventHandler<Failed>
}

export interface WebhookEventStore {
  runOnce(eventId: string, handle: () => Promise<void>): Promise<void>
}

export function createMemoryEventStore(): WebhookEventStore {
  const events = new Map<string, Promise<void>>()

  return {
    async runOnce(eventId, handle) {
      const existing = events.get(eventId)
      if (existing) return existing

      const pending = Promise.resolve().then(handle)
      events.set(eventId, pending)
      try {
        await pending
      } catch (error) {
        events.delete(eventId)
        throw error
      }
    },
  }
}

export type WebhookOptions = {
  signingSecret: string
  handlers: WebhookHandlers
  store?: WebhookEventStore
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonempty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function parseMessageEvent(rawBody: string): Delivered | Read | Failed | undefined {
  let body: unknown
  try {
    body = JSON.parse(rawBody)
  } catch {
    return
  }

  if (!isRecord(body)) return
  const { type, status, version, eventId, agentId, conversationId, occurredAt, messageId, providerMessageId,
    channel, line, deliveredAt, readAt, error } = body
  if (version !== 1 || !isNonempty(eventId) || !isNonempty(agentId) || !isNonempty(conversationId)
    || !isDate(occurredAt) || !isNonempty(messageId) || !(providerMessageId === null || isNonempty(providerMessageId))
    || !(channel === null || isNonempty(channel)) || !(line === null || isNonempty(line))
    || !(deliveredAt === null || isDate(deliveredAt))) return

  const common: MessageEvent = {
    version, eventId, agentId, conversationId, occurredAt, messageId, providerMessageId, channel, line, deliveredAt,
  }
  if (type === 'keiki.message.delivered' && status === 'delivered') return { ...common, type, status }
  if (type === 'keiki.message.read' && status === 'read' && isDate(readAt)) return { ...common, type, status, readAt }
  if (type === 'keiki.message.failed' && status === 'failed' && (error === null || typeof error === 'string')) {
    return { ...common, type, status, error }
  }
}

function verifyMessageEvent(rawBody: string, signature: string | undefined, signingSecret: string) {
  try {
    verifyKeikiRequest({
      rawBody,
      headers: { 'keiki-signature': signature },
    }, { signingSecret, requireTurnToken: false })
  } catch (error) {
    // In 0.1.7, malformed_payload is only raised after signature verification: https://unpkg.com/@onkeiki/channels@0.1.7/dist/signature.js
    if (!(error instanceof KeikiSignatureError) || error.code !== 'malformed_payload') throw error
    const event = parseMessageEvent(rawBody)
    if (!event) throw error
    return event
  }
}

export function createWebhookHandler({
  signingSecret,
  handlers,
  store = createMemoryEventStore(),
}: WebhookOptions): RequestHandler {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  return async (req, res) => {
    let rawBody: string
    try {
      rawBody = Buffer.isBuffer(req.body) ? decoder.decode(req.body) : ''
    } catch {
      res.status(400).json({ error: 'malformed_payload' })
      return
    }
    let event
    try {
      event = verifyMessageEvent(rawBody, req.get('Keiki-Signature'), signingSecret)
    } catch (error) {
      if (!(error instanceof KeikiSignatureError)) throw error
      res.status(error.code === 'malformed_payload' ? 400 : 401).json({ error: error.code })
      return
    }

    switch (event?.type) {
      case 'keiki.message.delivered':
        await store.runOnce(event.eventId, async () => handlers.onDelivered(event))
        break
      case 'keiki.message.read':
        await store.runOnce(event.eventId, async () => handlers.onRead(event))
        break
      case 'keiki.message.failed':
        await store.runOnce(event.eventId, async () => handlers.onFailed(event))
        break
    }

    res.sendStatus(204)
  }
}
