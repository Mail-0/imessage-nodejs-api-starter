import { createMessagingClient, MessagingApiError } from '@onkeiki/agents/messaging'

export type MessageInput = {
  recipient: string
  text: string
}

export type KeikiOptions = {
  apiKey: string
  connectionId: string
  baseUrl?: string
  fetch?: typeof globalThis.fetch
}

export function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value?.trim()) throw new Error(`${name} is required`)
  return value
}

export function keikiOptionsFromEnv(): KeikiOptions {
  return {
    apiKey: requiredEnv('KEIKI_API_KEY'),
    connectionId: requiredEnv('KEIKI_CONNECTION_ID'),
    baseUrl: process.env.KEIKI_API_BASE_URL || undefined,
  }
}

export function isMessageInput(input: unknown): input is MessageInput {
  if (!input || typeof input !== 'object' || !('recipient' in input) || !('text' in input)) return false
  return typeof input.recipient === 'string' && /^\+[1-9]\d{1,14}$/.test(input.recipient)
    && typeof input.text === 'string' && input.text.length <= 4000
    && !input.text.includes('\0') && input.text.trim().length > 0
}

export function isIdempotencyKey(key: string | undefined): key is string {
  return !!key && /^[!-~]{1,200}$/.test(key)
}

export function createKeikiClient(options: KeikiOptions) {
  const request = options.fetch ?? globalThis.fetch

  return {
    async sendMessage({ recipient, text }: MessageInput, idempotencyKey: string) {
      let upstream: Response | undefined
      const messaging = createMessagingClient({
        apiKey: options.apiKey,
        baseUrl: options.baseUrl,
        fetch: async (input, init) => {
          const response = await request(input, {
            ...init,
            redirect: 'error',
            signal: AbortSignal.timeout(15_000),
          })
          upstream = response.clone()
          return response
        },
      })
      try {
        await messaging.sendMessage({
          target: { connectionId: options.connectionId, recipient },
          text,
          idempotencyKey,
        })
      } catch (error) {
        if (!(error instanceof MessagingApiError)) throw error
      }

      if (!upstream) throw new Error('Keiki did not return a response')
      return {
        status: upstream.status,
        ok: upstream.ok,
        isJson: upstream.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() === 'application/json',
        body: await upstream.text(),
      }
    },
  }
}
