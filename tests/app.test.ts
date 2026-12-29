import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import { createApp } from '../src/app.js'

type AppOptions = Parameters<typeof createApp>[0]

const signingSecret = 'fixture-signing-secret'
const apiKey = 'fixture-keiki-key'
const connectionId = 'fixture-imessage-connection'
const sendApiToken = 'fixture-send-token'
const recipient = '+15551234567'
const text = 'Hello from Keiki'
const messageHeaders = {
  Authorization: `Bearer ${sendApiToken}`,
  'Content-Type': 'application/json',
  'Idempotency-Key': 'fixture-send-1',
}
const uncalledFetch: typeof fetch = async () => assert.fail('Keiki should not be called')

const delivered = {
  type: 'keiki.message.delivered',
  version: 1,
  eventId: 'evt-delivered',
  agentId: 'agent-test',
  conversationId: 'conversation-test',
  occurredAt: '2026-12-29T12:00:00.000Z',
  messageId: 'message-test',
  providerMessageId: null,
  channel: 'imessage',
  line: null,
  status: 'delivered',
  deliveredAt: '2026-12-29T12:00:00.000Z',
} as const

const read = {
  ...delivered,
  type: 'keiki.message.read',
  eventId: 'evt-read',
  status: 'read',
  readAt: '2026-12-29T12:01:00.000Z',
} as const

const failed = {
  ...delivered,
  type: 'keiki.message.failed',
  eventId: 'evt-failed',
  status: 'failed',
  deliveredAt: null,
  error: 'Recipient unavailable',
} as const

async function startApp(t: TestContext, options: {
  keiki?: Partial<AppOptions['keiki']>
  handlers?: Partial<AppOptions['webhook']['handlers']>
} = {}) {
  const server = createApp({
    keiki: { apiKey, connectionId, fetch: uncalledFetch, ...options.keiki },
    sendApiToken,
    webhook: {
      signingSecret,
      handlers: {
        onDelivered: () => assert.fail('Unexpected delivery callback'),
        onRead: () => assert.fail('Unexpected read callback'),
        onFailed: () => assert.fail('Unexpected failure callback'),
        ...options.handlers,
      },
    },
  }).listen(0, '127.0.0.1')

  t.after(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
  }))
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return `http://127.0.0.1:${address.port}`
}

function sign(body: string, timestamp = Math.floor(Date.now() / 1000)) {
  const mac = createHmac('sha256', signingSecret).update(`${timestamp}.${body}`).digest('hex')
  return `t=${timestamp},v1=${mac}`
}

function postWebhook(baseUrl: string, body: string, signature?: string) {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (signature) headers.set('Keiki-Signature', signature)
  return fetch(`${baseUrl}/webhooks/keiki`, { method: 'POST', headers, body })
}

function postMessage(baseUrl: string, body: unknown, headers: HeadersInit = messageHeaders) {
  return fetch(`${baseUrl}/api/messages`, { method: 'POST', headers, body: JSON.stringify(body) })
}

test('GET /health', async t => {
  const baseUrl = await startApp(t)
  const response = await fetch(`${baseUrl}/health`)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true })
})

test('webhook verifies the original JSON and dispatches all three event types', async t => {
  const onDelivered = t.mock.fn((event: unknown) => assert.deepEqual(event, delivered))
  const onRead = t.mock.fn((event: unknown) => assert.deepEqual(event, read))
  const onFailed = t.mock.fn((event: unknown) => assert.deepEqual(event, failed))
  const baseUrl = await startApp(t, { handlers: { onDelivered, onRead, onFailed } })

  for (const event of [delivered, read, failed]) {
    const body = `${JSON.stringify(event, null, 2)}\n`
    const response = await postWebhook(baseUrl, body, sign(body))
    assert.equal(response.status, 204)
    assert.equal(await response.text(), '')
  }
  assert.equal(onDelivered.mock.callCount(), 1)
  assert.equal(onRead.mock.callCount(), 1)
  assert.equal(onFailed.mock.callCount(), 1)
})

test('webhook deduplicates completed and concurrent requests by signed event ID', async t => {
  const onDelivered = t.mock.fn()
  const baseUrl = await startApp(t, { handlers: { onDelivered } })
  const first = JSON.stringify(delivered)
  const retry = JSON.stringify(delivered, null, 2)
  const responses = await Promise.all([postWebhook(baseUrl, first, sign(first)), postWebhook(baseUrl, retry, sign(retry))])
  assert.deepEqual(responses.map(response => response.status), [204, 204])
  assert.equal((await postWebhook(baseUrl, retry, sign(retry))).status, 204)
  assert.equal(onDelivered.mock.callCount(), 1)
})

test('webhook rejects a body that does not match the signature', async t => {
  const baseUrl = await startApp(t)
  const body = JSON.stringify(delivered)
  const response = await postWebhook(baseUrl, body.replace('message-test', 'different-message'), sign(body))
  assert.equal(response.status, 401)
  assert.deepEqual(await response.json(), { error: 'invalid_signature' })
})

test('webhook rejects missing signatures', async t => {
  const baseUrl = await startApp(t)
  const response = await postWebhook(baseUrl, JSON.stringify(delivered))
  assert.equal(response.status, 401)
  assert.deepEqual(await response.json(), { error: 'missing_signature' })
})

test('webhook rejects a correctly signed request outside the replay window', async t => {
  const baseUrl = await startApp(t)
  const body = JSON.stringify(delivered)
  const response = await postWebhook(baseUrl, body, sign(body, 1))
  assert.equal(response.status, 401)
  assert.deepEqual(await response.json(), { error: 'stale_signature' })
})

test('webhook rejects malformed signed JSON', async t => {
  const baseUrl = await startApp(t)
  const body = '{'
  const response = await postWebhook(baseUrl, body, sign(body))
  assert.equal(response.status, 400)
  assert.deepEqual(await response.json(), { error: 'malformed_payload' })
})

test('webhook rejects an incomplete signed message event', async t => {
  const baseUrl = await startApp(t)
  const body = JSON.stringify({ ...read, readAt: undefined })
  const response = await postWebhook(baseUrl, body, sign(body))
  assert.equal(response.status, 400)
  assert.deepEqual(await response.json(), { error: 'malformed_payload' })
})

test('webhook acknowledges a Keiki test delivery without a status callback', async t => {
  const baseUrl = await startApp(t)
  const body = JSON.stringify({ type: 'keiki.webhook.test', version: 1, eventId: 'evt-test', test: true })
  assert.equal((await postWebhook(baseUrl, body, sign(body))).status, 204)
})

test('webhook retries an event after the previous callback failed', async t => {
  let attempts = 0
  const baseUrl = await startApp(t, { handlers: {
    onDelivered: async () => {
      if (++attempts === 1) throw new Error('temporary callback failure')
    },
  } })
  const body = JSON.stringify(delivered)

  const failure = await postWebhook(baseUrl, body, sign(body))
  assert.equal(failure.status, 500)
  assert.deepEqual(await failure.json(), { error: 'internal_error' })
  assert.equal((await postWebhook(baseUrl, body, sign(body))).status, 204)
  assert.equal(attempts, 2)
})

test('POST /api/messages sends the documented Keiki request and returns the receipt', async t => {
  const receipt = { messageId: 'message-test', status: 'accepted' }
  const upstream = t.mock.fn<typeof fetch>(async (input, init) => {
    assert.equal(String(input), 'https://onkeiki.com/api/v1/developer/messaging/messages')
    assert.equal(init?.method, 'POST')
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('Authorization'), `Bearer ${apiKey}`)
    assert.equal(headers.get('Idempotency-Key'), 'fixture-send-1')
    assert.equal(headers.get('Content-Type'), 'application/json')
    assert.ok(typeof init?.body === 'string')
    assert.deepEqual(JSON.parse(init.body), { target: { connectionId, recipient }, text })
    return Response.json(receipt, { status: 201 })
  })
  const baseUrl = await startApp(t, { keiki: { fetch: upstream } })

  const response = await postMessage(baseUrl, { recipient, text })
  assert.equal(response.status, 201)
  assert.deepEqual(await response.json(), receipt)
  assert.equal(upstream.mock.callCount(), 1)
})

test('POST /api/messages forwards a Keiki error status and body from the custom origin', async t => {
  const failure = { code: 'recipient_reply_required', message: 'Wait for the recipient to reply' }
  const baseUrl = await startApp(t, { keiki: {
    baseUrl: 'https://keiki.example',
    fetch: async input => {
      assert.equal(String(input), 'https://keiki.example/api/v1/developer/messaging/messages')
      return Response.json(failure, { status: 409 })
    },
  } })

  const response = await postMessage(baseUrl, { recipient, text })
  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), failure)
})

test('POST /api/messages preserves the SDK transport status for a queued send', async t => {
  const queued = { operationId: 'operation-test', status: 'queued' }
  const baseUrl = await startApp(t, { keiki: { fetch: async () => Response.json(queued, { status: 202 }) } })
  const response = await postMessage(baseUrl, { recipient, text })
  assert.equal(response.status, 202)
  assert.deepEqual(await response.json(), queued)
})

test('POST /api/messages returns 502 when Keiki cannot be reached', async t => {
  const baseUrl = await startApp(t, { keiki: { fetch: async () => { throw new Error('offline') } } })
  const response = await postMessage(baseUrl, { recipient, text })
  assert.equal(response.status, 502)
  assert.deepEqual(await response.json(), { error: 'keiki_unavailable' })
})

test('POST /api/messages rejects empty or invalid inputs before calling Keiki', async t => {
  const baseUrl = await startApp(t)
  for (const body of [{}, { recipient, text: ' ' }, { recipient, text: 'a'.repeat(4001) }, { recipient: '5551234567', text }]) {
    assert.equal((await postMessage(baseUrl, body)).status, 400)
  }
  const headers = new Headers(messageHeaders)
  headers.delete('Idempotency-Key')
  assert.equal((await postMessage(baseUrl, { recipient, text }, headers)).status, 400)
  headers.set('Idempotency-Key', 'a'.repeat(201))
  assert.equal((await postMessage(baseUrl, { recipient, text }, headers)).status, 400)
})

test('POST /api/messages rejects calls without the local send token', async t => {
  const baseUrl = await startApp(t)
  const headers = new Headers(messageHeaders)
  headers.delete('Authorization')
  const response = await postMessage(baseUrl, { recipient, text }, headers)
  assert.equal(response.status, 401)
  assert.deepEqual(await response.json(), { error: 'unauthorized' })
})
