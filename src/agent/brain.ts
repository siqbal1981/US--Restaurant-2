import Anthropic from "@anthropic-ai/sdk";
import { Prisma, type Tenant, type CallLog } from "@prisma/client";
import { config } from "../config.js";
import { prisma } from "../db/client.js";
import { getOrCreateSession, saveSession } from "../session/store.js";
import { loadMenu } from "../tenant/menu.js";
import { isOpen } from "../tenant/hours.js";
import { buildSystemPrompt, type AgentMode } from "./prompt.js";
import { executeTool, TOOL_DEFINITIONS, type ToolContext } from "./tools.js";

const anthropic = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY });

const MAX_TOOL_ROUNDTRIPS = 5;
const RETRY_DELAYS_MS = [500, 2000];

export interface RunTurnResult {
  reply: string;
  latencyMs: number;
  usage: { inputTokens: number; outputTokens: number };
  tools: string[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(err: unknown): boolean {
  const status = (err as { status?: number } | undefined)?.status;
  return status === 429 || status === 529;
}

async function createMessageWithRetry(
  params: Anthropic.MessageCreateParamsNonStreaming
): Promise<Anthropic.Message> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await anthropic.messages.create(params);
    } catch (err) {
      if (isRetryableStatus(err) && attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt]!);
        continue;
      }
      throw err;
    }
  }
}

/**
 * Voice vs. text tone is derived from whether a CallLog exists for this
 * callSid — real phone calls get one (created in /voice/incoming), /chat
 * sessions don't — so runTurn's signature stays exactly (sessionId, tenant,
 * userText) as specified, with no extra mode parameter.
 */
export async function runTurn(sessionId: string, tenant: Tenant, userText: string): Promise<RunTurnResult> {
  const start = Date.now();
  const [session, menu, callLog] = await Promise.all([
    getOrCreateSession(sessionId, tenant.id),
    loadMenu(tenant.id),
    prisma.callLog.findUnique({ where: { callSid: sessionId } }),
  ]);

  const mode: AgentMode = callLog ? "voice" : "text";

  session.history.push({ role: "user", content: userText });

  const open = isOpen(tenant);
  const systemPrompt = buildSystemPrompt(tenant, menu, session, { isOpenNow: open }, mode);

  const messages: Anthropic.MessageParam[] = session.history
    .slice(0, -1)
    .map((turn) => ({ role: turn.role, content: turn.content }));
  messages.push({ role: "user", content: userText });

  const ctx: ToolContext = { sessionId, session, tenant, menu };

  let inputTokens = 0;
  let outputTokens = 0;
  let finalText = "";
  const toolNames: string[] = [];

  try {
    for (let round = 0; round <= MAX_TOOL_ROUNDTRIPS; round++) {
      const forceText = round === MAX_TOOL_ROUNDTRIPS;

      const response = await createMessageWithRetry({
        model: config.MODEL,
        max_tokens: 1024,
        system: systemPrompt,
        messages,
        ...(forceText ? {} : { tools: TOOL_DEFINITIONS }),
      });

      inputTokens += response.usage.input_tokens;
      outputTokens += response.usage.output_tokens;

      const toolUses = response.content.filter(
        (block): block is Anthropic.ToolUseBlock => block.type === "tool_use"
      );
      const textBlocks = response.content.filter(
        (block): block is Anthropic.TextBlock => block.type === "text"
      );
      finalText = textBlocks
        .map((b) => b.text)
        .join(" ")
        .trim();

      if (toolUses.length === 0 || forceText) break;

      messages.push({ role: "assistant", content: response.content });

      const toolResults: Anthropic.ToolResultBlockParam[] = [];
      for (const toolUse of toolUses) {
        toolNames.push(toolUse.name);
        const result = await executeTool(toolUse.name, toolUse.input, ctx);
        toolResults.push({
          type: "tool_result",
          tool_use_id: toolUse.id,
          content: JSON.stringify(result),
        });
      }
      messages.push({ role: "user", content: toolResults });
    }
  } catch (err) {
    console.error(`[brain] turn failed for session ${sessionId}`, err);
    ctx.session.escalated = true;
    finalText = "Sorry, I'm having trouble right now — let me get someone to help you.";
    await saveSession(sessionId, ctx.session);
    return {
      reply: finalText,
      latencyMs: Date.now() - start,
      usage: { inputTokens, outputTokens },
      tools: toolNames,
    };
  }

  session.history.push({ role: "assistant", content: finalText });
  await saveSession(sessionId, session);

  const latencyMs = Date.now() - start;

  if (callLog) {
    await appendCallLog(callLog, userText, finalText, latencyMs, inputTokens, outputTokens, toolNames);
  }

  return { reply: finalText, latencyMs, usage: { inputTokens, outputTokens }, tools: toolNames };
}

async function appendCallLog(
  callLog: CallLog,
  userText: string,
  replyText: string,
  latencyMs: number,
  inputTokens: number,
  outputTokens: number,
  toolNames: string[]
): Promise<void> {
  const transcript = Array.isArray(callLog.transcriptJson) ? callLog.transcriptJson : [];
  const nextTranscript = [
    ...transcript,
    { role: "user", content: userText },
    { role: "assistant", content: replyText, tools: toolNames },
  ];

  const priorTurns = transcript.length / 2;
  const nextAvgLatency =
    priorTurns === 0 ? latencyMs : Math.round((callLog.latencyMsAvg * priorTurns + latencyMs) / (priorTurns + 1));

  await prisma.callLog.update({
    where: { callSid: callLog.callSid },
    data: {
      transcriptJson: nextTranscript as unknown as Prisma.InputJsonValue,
      inputTokens: { increment: inputTokens },
      outputTokens: { increment: outputTokens },
      latencyMsAvg: nextAvgLatency,
    },
  });
}
