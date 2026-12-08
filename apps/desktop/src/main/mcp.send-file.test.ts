import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseAttachmentMarker } from "@bebots/domain";
import {
  api,
  bootTestApp,
  createBot,
  mcpConversationAuth,
  mcpRpc,
  toolPayload,
  type BootedApp,
} from "./test-boot";
import { scripted } from "./scripted-runtime";

vi.mock("@bebots/runtime-opencode", () => import("./scripted-runtime"));

describe("MCP send_file_to_user", () => {
  let app: BootedApp;

  beforeEach(async () => {
    scripted.reset();
    app = await bootTestApp({ tmpPrefix: "bebots-mcp-send-file-" });
  });

  afterEach(() => {
    app?.appHandlers["before-quit"]?.();
    vi.restoreAllMocks();
    app?.dispose();
  });

  it("copies a home file into sentFiles, records a bot-origin marker, and downloads it", async () => {
    scripted.script({ summary: "ok" });
    const bot = await createBot(app, "Sender");
    const convRes = await api(app, "POST", "/api/v1/conversations", {
      title: "outbound",
      participants: [bot.id],
    });
    const conversationId = (convRes.body as { id: string }).id;

    const home = join(app.dir, "bots", bot.id);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "report.txt"), "bot says hi");

    const res = await mcpRpc(
      app,
      "tools/call",
      {
        name: "send_file_to_user",
        arguments: { path: "./report.txt" },
      },
      1,
      mcpConversationAuth(app, bot.id, conversationId),
    );
    expect(res.status).toBe(200);
    expect(res.body.result?.isError).not.toBe(true);
    const payload = toolPayload<{
      relativePath: string;
      savedName: string;
      fileName: string;
      size: number;
    }>(res.body);
    expect(payload.fileName).toBe("report.txt");
    expect(payload.relativePath).toBe(`./sentFiles/${conversationId}/report.txt`);
    expect(payload.size).toBe(Buffer.byteLength("bot says hi"));

    const onDisk = readFileSync(
      join(app.dir, "bots", bot.id, "sentFiles", conversationId, "report.txt"),
      "utf8",
    );
    expect(onDisk).toBe("bot says hi");
    expect(readFileSync(join(home, "report.txt"), "utf8")).toBe("bot says hi");

    const messages = await api(app, "GET", `/api/v1/conversations/${conversationId}/messages`);
    const rows = messages.body as { senderType: string; content: string }[];
    const marker = rows
      .map((row) => parseAttachmentMarker(row.content))
      .find((parsed) => parsed !== null);
    expect(marker?.origin).toBe("bot");
    expect(marker?.savedName).toBe("report.txt");

    const download = await fetch(
      `${app.base}/api/v1/conversations/${conversationId}/attachments/report.txt?botId=${encodeURIComponent(bot.id)}&origin=bot`,
      { headers: { Authorization: `Bearer ${app.token}` } },
    );
    expect(download.status).toBe(200);
    expect(new TextDecoder().decode(await download.arrayBuffer())).toBe("bot says hi");

    const del = await api(app, "DELETE", `/api/v1/conversations/${conversationId}`);
    expect(del.status).toBe(204);
    expect(existsSync(join(app.dir, "bots", bot.id, "sentFiles", conversationId))).toBe(false);
  });

  it("rejects paths outside the bot home", async () => {
    const bot = await createBot(app, "Sender");
    const convRes = await api(app, "POST", "/api/v1/conversations", {
      title: "outbound",
      participants: [bot.id],
    });
    const conversationId = (convRes.body as { id: string }).id;
    mkdirSync(join(app.dir, "bots", bot.id), { recursive: true });

    const res = await mcpRpc(
      app,
      "tools/call",
      {
        name: "send_file_to_user",
        arguments: { path: "../escape.txt" },
      },
      1,
      mcpConversationAuth(app, bot.id, conversationId),
    );
    expect(res.body.result?.isError).toBe(true);
  });
});
