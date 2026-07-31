# Restaurant Agent

A production multi-tenant AI restaurant order-taking system. A customer
calls the restaurant's phone number; a Claude-powered agent takes the full
pickup order by voice, submits it, and SMSes the order to the restaurant
and a confirmation to the customer. See [SPEC.md](SPEC.md) for the full
system specification this was built from.

## Local development

Requirements: Node 20+, PostgreSQL, Redis (optional — falls back to an
in-memory session store if `REDIS_URL` is unset, dev only).

```bash
npm install
cp .env.example .env   # fill in DATABASE_URL, ANTHROPIC_API_KEY, etc.
npx prisma migrate deploy
npm run seed            # seeds tenant "marios" (Mario's Pizza & Grill)
npm run dev
```

Useful scripts:

| Command | What it does |
|---|---|
| `npm run dev` | Fastify server with hot reload |
| `npm test` | Vitest unit tests (matcher, pricing, hours) |
| `npm run score-table` | Matcher eyeball table across sample phrases |
| `npm run test:live` | 10 live-API scripted conversations against `runTurn` directly |
| `npm run test:suite` | 25-Order Test Suite against a running server's `/chat` (ship bar: ≥23/25) |
| `npm run add-tenant -- <file.json>` | Onboard a new tenant from JSON, e.g. `examples/casa-maria.json` |
| `npm run isolation-test` | Proves cross-tenant data isolation |
| `npm run concurrency-test` | Proves 5 simultaneous `/chat` sessions don't cross-talk |
| `npm run cost-report` | Avg tokens/$ per completed call (bar: < $0.35/call) |

`test:suite`, `isolation-test`, and `concurrency-test` expect a server
already running (`npm run dev` in another terminal), reachable at
`CHAT_URL` (default `http://localhost:3000`).

## Deploying to Railway

1. Create a new Railway project, add the **Postgres** and **Redis**
   plugins.
2. Deploy this repo (Railway auto-detects the `Dockerfile`). Set the
   environment variables from `.env.example`:
   - `DATABASE_URL` / `REDIS_URL` — from the Railway plugins
   - `ANTHROPIC_API_KEY`
   - `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN`
   - `PUBLIC_HOST` — your Railway domain, **no scheme**, e.g.
     `restaurant-agent-production.up.railway.app`
   - `MODEL` — `claude-sonnet-4-6`
3. Set the release command to `npx prisma migrate deploy` (Railway →
   Settings → Deploy → Release Command) so migrations run before each
   deploy.
4. Set the healthcheck path to `/health`.
5. Once deployed: `railway run npm run seed` to seed the demo tenant.

### Twilio setup

In the Twilio Console, for the phone number you want the agent to answer:

- **Voice webhook**: `https://{PUBLIC_HOST}/voice/incoming`, method `POST`
- Update that tenant's `twilioNumber` in the database to match this exact
  E.164 number (the seeded demo tenant uses a placeholder number — update
  it via `prisma studio` or a small script before going live).

**Rule: the first real phone call happens against the deployed Railway
URL, never a local tunnel.** ConversationRelay is latency-sensitive and a
previous demo died on an ngrok 408 — deploy first, then place the first
call.

## ✋ Launch checklist (Checkpoint 5)

Once deployed, verify all of the following against the live Railway URL
before calling it launched:

- [ ] `GET /health` returns `{"ok":true,...}`
- [ ] A real phone call completes an order end-to-end
- [ ] The restaurant receives the order SMS, and the customer receives
      the confirmation SMS
- [ ] Interrupting the agent mid-sentence works (barge-in)
- [ ] Going silent triggers "Are you still there?" → escalation offer →
      goodbye, in that order
- [ ] Hanging up and calling back within 15 minutes resumes the cart
- [ ] `CHAT_URL=https://{PUBLIC_HOST} npm run test:suite` scores ≥ 23/25
      against the deployed URL
