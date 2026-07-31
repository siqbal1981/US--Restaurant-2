import Fastify from "fastify";
import fastifyWebsocket from "@fastify/websocket";
import fastifyFormbody from "@fastify/formbody";
import { z } from "zod";
import { config } from "./config.js";
import { prisma } from "./db/client.js";
import { pingRedis, checkRateLimit, withConcurrencySlot, closeSessionStore } from "./session/store.js";
import { runTurn } from "./agent/brain.js";
import { registerVoiceRoutes } from "./voice/relay.js";

const fastify = Fastify({
  logger: {
    transport:
      process.env.NODE_ENV === "production"
        ? undefined
        : { target: "pino-pretty", options: { colorize: true, translateTime: "HH:MM:ss", ignore: "pid,hostname" } },
  },
});

await fastify.register(fastifyWebsocket);
await fastify.register(fastifyFormbody);
registerVoiceRoutes(fastify);

const chatBodySchema = z.object({
  sessionId: z.string().min(1),
  tenantSlug: z.string().min(1),
  message: z.string().min(1),
});

async function checkDb(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

fastify.get("/", async () => {
  return { message: "Restaurant AI is running" };
});

fastify.get("/health", async () => {
  const [db, redis] = await Promise.all([checkDb(), pingRedis()]);
  return { ok: db && redis, db, redis };
});

fastify.post("/chat", async (request, reply) => {
  const parsed = chatBodySchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
  }
  const { sessionId, tenantSlug, message } = parsed.data;

  const tenant = await prisma.tenant.findUnique({ where: { slug: tenantSlug } });
  if (!tenant) {
    return reply.code(404).send({ error: `Unknown tenant: ${tenantSlug}` });
  }

  const minuteBucket = Math.floor(Date.now() / 60_000);
  const withinCallLimit = await checkRateLimit(`ratelimit:calls:${tenant.id}:${minuteBucket}`, 60, 60);
  if (!withinCallLimit) {
    return reply.code(429).send({ error: "Rate limit exceeded: 60 brain calls/min per tenant" });
  }

  const outcome = await withConcurrencySlot(`ratelimit:concurrent:${tenant.id}`, 20, () =>
    runTurn(sessionId, tenant, message)
  );
  if (!outcome.ok) {
    return reply.code(429).send({ error: "Too many concurrent sessions for this tenant (max 20)" });
  }

  const result = outcome.value;
  request.log.info(
    {
      sessionId,
      tenantId: tenant.id,
      tools: result.tools,
      latencyMs: result.latencyMs,
      inTok: result.usage.inputTokens,
      outTok: result.usage.outputTokens,
    },
    "chat turn"
  );

  return { reply: result.reply, latencyMs: result.latencyMs, usage: result.usage };
});

async function shutdown(signal: string): Promise<void> {
  fastify.log.info(`Received ${signal}, shutting down gracefully`);
  try {
    await fastify.close();
    await prisma.$disconnect();
    await closeSessionStore();
    process.exit(0);
  } catch (err) {
    fastify.log.error(err, "Error during shutdown");
    process.exit(1);
  }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

async function start() {
  try {
    await fastify.listen({ port: config.PORT, host: "0.0.0.0" });
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
}

start();
