import type { Tenant } from "@prisma/client";
import { config } from "../config.js";

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildConnectRelayTwiml(tenant: Tenant, greeting: string = tenant.greeting): string {
  const wsUrl = `wss://${config.PUBLIC_HOST}/voice/relay`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <ConversationRelay url="${escapeXml(wsUrl)}" welcomeGreeting="${escapeXml(greeting)}" />
  </Connect>
</Response>`;
}

export function buildRejectTwiml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say>Sorry, this number isn't set up for ordering yet. Goodbye.</Say>
  <Hangup/>
</Response>`;
}
