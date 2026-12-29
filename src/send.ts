import { randomUUID } from 'node:crypto'
import { createKeikiClient, isIdempotencyKey, isMessageInput, keikiOptionsFromEnv } from './keiki.js'

async function main() {
  const [recipient, text, key = randomUUID(), ...rest] = process.argv.slice(2)
  const message = { recipient, text }
  if (rest.length || !isMessageInput(message) || !isIdempotencyKey(key)) {
    throw new Error('Usage: npm run send -- +15551234567 "Hello from Keiki" [idempotency-key]')
  }

  const result = await createKeikiClient(keikiOptionsFromEnv()).sendMessage(message, key)
  if (!result.ok) throw new Error(`Keiki HTTP ${result.status}: ${result.body}`)

  console.log(result.body)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Could not send message')
  process.exitCode = 1
})
