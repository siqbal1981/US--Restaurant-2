import type { WebSocket } from "ws";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Tenant } from "@prisma/client";
import { prisma } from "../db/client.js";
import { runTurn } from "../agent/brain.js";
import { getSession, saveSession, getRaw, setRaw, TTL_SECONDS, type Session } from "../session/store.js";
import { buildConnectRelayTwiml, buildRejectTwiml } from "./twiml.js";

const SILENCE_TIMEOUT_MS = 8000;

interface IncomingBody {
  To?: string;
  From?: string;
  CallSid?: string;
}

interface SetupMessage {
  type: "setup";
  callSid: string;
  from?: string;
  to?: string;
}

interface PromptMessage {
  type: "prompt";
  voicePrompt: string;
  last?: boolean;
}

interface InterruptMessage {
  type: "interrupt";
}

interface ErrorMessage {
  type: "error";
  description?: string;
}

type RelayMessage = SetupMessage | PromptMessage | InterruptMessage | ErrorMessage | { type: string };

interface CallState {
  callSid: string;
  tenant: Tenant;
  callerNumber?: string;
  consecutiveSilences: number;
  startedAt: number;
  silenceTimer?: NodeJS.Timeout;
  ttsTimer?: NodeJS.Timeout;
}

function resumeKey(tenantId: string, callerNumber: string): string {
  return `resume:${tenantId}:${callerNumber}`;
}

function summarizeCart(session: Session): string {
  if (session.cart.length === 0) return "an order in progress";
  return session.cart.map((line) => `${line.quantity}x ${line.name}`).join(", ");
}

/** TTS duration estimate: ~14 chars/sec speaking rate, floor of 2s. */
function estimateTtsMs(text: string): number {
  return Math.max(2000, (text.length / 14) * 1000);
}

export function registerVoiceRoutes(fastify: FastifyInstance): void {
  fastify.post("/voice/incoming", async (request, reply) => {
    const body = request.body as IncomingBody;
    const { To: to, From: from, CallSid: callSid } = body;

    reply.header("Content-Type", "text/xml");

    const tenant = to ? await prisma.tenant.findUnique({ where: { twilioNumber: to } }) : null;
    if (!tenant || !callSid) {
      return reply.send(buildRejectTwiml());
    }

    await prisma.callLog.create({ data: { tenantId: tenant.id, callSid, callerNumber: from } });

    let greeting = tenant.greeting;

    if (from) {
      const resumeSessionId = await getRaw(resumeKey(tenant.id, from));
      if (resumeSessionId) {
        const oldSession = await getSession(resumeSessionId);
        if (oldSession && !oldSession.orderSubmitted && oldSession.cart.length > 0) {
          greeting = `Welcome back — you had ${summarizeCart(oldSession)} in your order. Want to pick up where we left off?`;
          // Seed the new call's session with the prior cart/history so runTurn has context.
          await saveSession(callSid, { ...oldSession, startedAt: Date.now() });
        }
      }
      await setRaw(resumeKey(tenant.id, from), callSid, TTL_SECONDS);
    }

    return reply.send(buildConnectRelayTwiml(tenant, greeting));
  });

  fastify.get("/voice/relay", { websocket: true }, (socket: WebSocket, request: FastifyRequest) => {
    let state: CallState | null = null;

    function clearTimers(): void {
      if (state?.silenceTimer) clearTimeout(state.silenceTimer);
      if (state?.ttsTimer) clearTimeout(state.ttsTimer);
    }

    function sendText(text: string): void {
      socket.send(JSON.stringify({ type: "text", token: text, last: true }));
      if (!state) return;
      const s = state;
      s.ttsTimer = setTimeout(() => armSilenceTimer(), estimateTtsMs(text));
    }

    function armSilenceTimer(): void {
      if (!state) return;
      const s = state;
      s.silenceTimer = setTimeout(() => {
        void handleSilenceTimeout();
      }, SILENCE_TIMEOUT_MS);
    }

    async function handleSilenceTimeout(): Promise<void> {
      if (!state) return;
      state.consecutiveSilences += 1;

      if (state.consecutiveSilences === 1) {
        sendText("Are you still there?");
        return;
      }
      if (state.consecutiveSilences === 2) {
        sendText("Would you like me to connect you with someone?");
        return;
      }

      sendText("Okay, goodbye!");
      await finalizeCallLog("abandoned");
      socket.close();
    }

    async function finalizeCallLog(forcedOutcome?: "abandoned"): Promise<void> {
      if (!state) return;
      clearTimers();
      const session = await getSession(state.callSid);
      const durationSec = Math.round((Date.now() - state.startedAt) / 1000);
      const outcome =
        forcedOutcome ?? (session?.orderSubmitted ? "completed" : session?.escalated ? "escalated" : "abandoned");
      await prisma.callLog
        .update({ where: { callSid: state.callSid }, data: { durationSec, outcome } })
        .catch((err) => request.log.error(err, `failed to finalize CallLog for ${state?.callSid}`));
    }

    socket.on("message", (raw: Buffer) => {
      void (async () => {
        let message: RelayMessage;
        try {
          message = JSON.parse(raw.toString());
        } catch {
          return;
        }

        if (message.type === "setup") {
          const setup = message as SetupMessage;
          const tenant = setup.to ? await prisma.tenant.findUnique({ where: { twilioNumber: setup.to } }) : null;
          if (!tenant) {
            socket.close();
            return;
          }
          state = {
            callSid: setup.callSid,
            tenant,
            callerNumber: setup.from,
            consecutiveSilences: 0,
            startedAt: Date.now(),
          };
          return;
        }

        if (!state) return; // ignore anything before setup

        if (message.type === "prompt") {
          const prompt = message as PromptMessage;
          clearTimers();
          const start = Date.now();
          const { reply } = await runTurn(state.callSid, state.tenant, prompt.voicePrompt);
          request.log.info({ callSid: state.callSid, latencyMs: Date.now() - start }, "voice turn");
          state.consecutiveSilences = 0;
          sendText(reply);
          return;
        }

        if (message.type === "interrupt") {
          clearTimers();
          return;
        }

        if (message.type === "error") {
          request.log.error(
            { callSid: state.callSid, description: (message as ErrorMessage).description },
            "voice relay error"
          );
          sendText("Sorry, could you say that again?");
          return;
        }
      })();
    });

    socket.on("close", () => {
      void finalizeCallLog();
    });
  });
}
