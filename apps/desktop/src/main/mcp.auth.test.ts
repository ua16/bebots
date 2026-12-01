import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bootTestApp,
  createBot,
  mcpConversationAuth,
  mcpRpc,
  toolPayload,
  type BootedApp,
} from "./test-boot";

vi.mock("@bebots/runtime-opencode", () => import("./fake-runtime"));

describe("MCP Conversation credential auth", () => {
  let app: BootedApp;

  beforeEach(async () => {
    app = await bootTestApp({
      tmpPrefix: "bebots-mcp-auth-",
      env: { ELECTRON_RENDERER_URL: "http://localhost:5173" },
    });
  });

  afterEach(() => {
    app.dispose();
  });

  it("rejects send_message without a Conversation credential", async () => {
    const bot = await createBot(app, "Solo");
    const res = await mcpRpc(
      app,
      "tools/call",
      {
        name: "send_message",
        arguments: { target_bot_id: bot.id, content: "hi" },
      },
      1,
      { "X-Bebots-Bot-Id": bot.id },
    );
    expect(res.status).toBe(200);
    expect(res.body.result?.isError).toBe(true);
    expect(res.body.result?.content?.[0]?.text).toContain("Missing caller identity");
  });

  it("accepts send_message with a matching Conversation credential", async () => {
    const a = await createBot(app, "A");
    const b = await createBot(app, "B");
    const res = await mcpRpc(
      app,
      "tools/call",
      {
        name: "send_message",
        arguments: { target_bot_id: b.id, content: "hi" },
      },
      1,
      mcpConversationAuth(app, a.id),
    );
    expect(res.status).toBe(200);
    expect(res.body.result?.isError).not.toBe(true);
    const payload = toolPayload<{ conversationId: string }>(res.body);
    expect(payload.conversationId).toBeTruthy();
  });

  it("rejects when Bot header does not match the credential Bot", async () => {
    const a = await createBot(app, "A");
    const b = await createBot(app, "B");
    const auth = mcpConversationAuth(app, a.id);
    const res = await mcpRpc(
      app,
      "tools/call",
      {
        name: "send_message",
        arguments: { target_bot_id: b.id, content: "hi" },
      },
      1,
      { ...auth, "X-Bebots-Bot-Id": b.id },
    );
    expect(res.body.result?.isError).toBe(true);
    expect(res.body.result?.content?.[0]?.text).toContain("Missing caller identity");
  });
});
