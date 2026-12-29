# imessage-nodejs-api-starter
Send iMessages from a Node.js and Express app and verify signed delivery webhooks with [Keiki](https://onkeiki.com).

This starter sends text from your connected iMessage line using the `@onkeiki/agents/messaging` client for Keiki's Developer Messaging API. Your Express app runs on your server. Keiki delivers the message and posts status events back to your app.

[iMessage API](https://onkeiki.com/imessage-api) · [Keiki docs](https://onkeiki.com/docs) · [Template page](https://onkeiki.com/templates/imessage-nodejs-api-starter)

## Setup

1. Install Node.js 24 or newer, then clone this repo and run `npm ci`.
2. [Connect an eligible dedicated iMessage line](https://onkeiki.com/docs/channels#imessage-lines). Create a [developer API key](https://onkeiki.com/docs/developer-api) with `messaging:write`. If you bind the key to an agent, route the line to that agent.
3. Find the line's connection ID. Use the ID returned for your iMessage line, not the phone number.

   ```sh
   curl https://onkeiki.com/api/v1/developer/messaging/connections \
     -H "Authorization: Bearer $KEIKI_API_KEY"
   ```

4. Run `cp .env.example .env` and fill in the values below. For the webhook secret, create a [standalone event destination](https://onkeiki.com/docs/webhooks) with your public HTTPS URL ending in `/webhooks/keiki`. Subscribe to message delivered, read, and failed. Use a destination signing secret, not your API key.

| Variable | Value |
| --- | --- |
| `KEIKI_API_KEY` | Developer key with `messaging:write`. |
| `KEIKI_CONNECTION_ID` | ID of the connected iMessage line. |
| `KEIKI_WEBHOOK_SIGNING_SECRET` | Signing secret for your event destination. |
| `SEND_API_TOKEN` | Private bearer token for your app's send route. Generate one with `openssl rand -hex 32`. Do not reuse your Keiki key. |
| `KEIKI_API_BASE_URL` | Optional API origin. Defaults to `https://onkeiki.com`. |
| `PORT` | HTTP port. Defaults to `3000`. |

## Local development

```sh
npm run dev
curl http://localhost:3000/health
```

Send a test message to a number you control. The CLI calls Keiki directly and does not need the Express server to be running.

```sh
npm run send -- +15551234567 "Hello from Keiki"
```

Or send through Express. Set `SEND_API_TOKEN` in the shell making the request to the same value as in `.env`.

```sh
curl http://localhost:3000/api/messages \
  -H "Authorization: Bearer $SEND_API_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: example-send-1' \
  -d '{"recipient":"+15551234567","text":"Hello from Keiki"}'
```

Use a new idempotency key for a new message. Reuse the original key if you retry the same send after an uncertain response. The CLI generates a key unless you pass one as the third argument. The Express route passes Keiki's status and response body through to the caller.

Run `npm run typecheck`, `npm run build`, and `npm test` to check the starter without credentials. Run `npm start` to serve the compiled app. Keep the send token server-side and use HTTPS when hosting the app.

## Send from Node.js with the messaging SDK

The send route and CLI both use the [direct messaging client](https://onkeiki.com/docs/sdk#direct-messaging-primitives-onkeikiagentsmessaging). For a script that only sends, call the same SDK primitive:

```ts
import { createMessagingClient } from '@onkeiki/agents/messaging'

const messaging = createMessagingClient({ apiKey: process.env.KEIKI_API_KEY! })

await messaging.sendMessage({
  target: { connectionId: process.env.KEIKI_CONNECTION_ID!, recipient: '+15551234567' },
  text: 'Hello from Keiki',
  idempotencyKey: 'example-send-1',
})
```

Direct messaging does not run an agent turn. If you need an agent, start with [`createKeiki` for a hosted agent](https://onkeiki.com/docs/cloud-agents#quick-start) or [`Agent.create` and per-plugin imports from `@onkeiki/agents-plugins/<name>`](https://onkeiki.com/docs/sdk#plugins) for the full SDK.

## How does Express verify a Keiki webhook?

`POST /webhooks/keiki` uses `express.raw()` before `express.json()`. Don't move the JSON middleware ahead of this route. The pinned channels SDK checks the signature and timestamp before parsing the body. Version 0.1.7 does not recognize the three message status events after verification, so the starter validates their payloads itself. A signature or timestamp error never reaches the event parser.

`src/webhook.ts` sends verified delivery, read, and failure events to separate callbacks. The example logs the verified event ID and message ID. It returns `204` after the callback succeeds or if the event was already handled. If a callback fails, it returns a non-success response so Keiki can retry. Save or queue your work before acknowledging.

## FAQ

### Why does the send route need both a connection ID and a recipient?

The connection ID selects the iMessage line that sends the text. The recipient is the destination number in E.164 format. The Express app keeps the connection ID in server config so callers cannot choose a different line.

### Can I test the webhook with Express running on localhost?

Yes for automated tests: `npm test` sends signed fixtures to a loopback listener. For an actual Keiki delivery, point your event destination at a public HTTPS deployment or a tunnel to your local port. Use the destination's test delivery to check the connection.

### Why shouldn't I put an Express JSON parser on the webhook route?

Whitespace and field order can change if you parse and reserialize JSON. Keiki signs the body it sent, so the verifier needs that original body.

### Will my Express app get a webhook when someone texts back?

Not on this route. The configured events report delivery, reads, and failures for messages. If replies should trigger your own agent, use the [external harness](https://onkeiki.com/docs/external-harness).

### What if Keiki sends the same event again?

The example deduplicates on the signed body's `eventId`, not the delivery attempt ID. Its store keeps IDs in memory for the life of one process. Replace `WebhookEventStore` with a shared Postgres or Redis implementation for restarts or multiple replicas. Make the durable work idempotent by event ID so a crash between doing the work and acknowledging it is safe to retry.

### Does a successful send response mean the iMessage was delivered?

No. The [send receipt](https://onkeiki.com/docs/agent-api#send-through-a-connected-channel) tells you whether Keiki accepted, queued, or could not confirm the send. Track delivery with signed events and avoid treating arrival order as message status order.

## License

MIT
