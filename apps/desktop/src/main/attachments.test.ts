// Live HTTP attachment contract: upload / uniquify / download / send footnotes /
// conversation cleanup. Cleanup *failure* (delete must fail and leave the
// conversation addressable) is covered in conversation-run-coordinator.test.ts
// — the live stack uses a real Node workspace with no seam to inject FS errors.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendPromptNotes, attachmentPromptNote, attachmentRelativePath } from "@bebots/domain";
import { api, bootTestApp, createBot, uploadAttachment, type BootedApp } from "./test-boot";
import { scripted } from "./scripted-runtime";

vi.mock("@bebots/runtime-opencode", () => import("./scripted-runtime"));

type AttachmentShape = {
  botId: string;
  conversationId: string;
  fileName: string;
  savedName: string;
  relativePath: string;
  size: number;
  contentType: string;
};

describe("attachments over the live HTTP API", () => {
  let app: BootedApp;

  beforeEach(async () => {
    scripted.reset();
    app = await bootTestApp({ tmpPrefix: "bebots-attachments-" });
  });

  afterEach(() => {
    app?.appHandlers["before-quit"]?.();
    vi.restoreAllMocks();
    app?.dispose();
  });

  it("uploads, uniquifies, downloads, and cleans up on conversation delete", async () => {
    scripted.script({ summary: "ok" });
    const bot = await createBot(app, "Uploader");
    const convRes = await api(app, "POST", "/api/v1/conversations", {
      title: "uploads",
      participants: [bot.id],
    });
    const conversationId = (convRes.body as { id: string }).id;
    const payload = new TextEncoder().encode("hello attachment");

    const first = await uploadAttachment(app, conversationId, "notes.txt", payload);
    expect(first.status).toBe(201);
    const uploaded = first.body as AttachmentShape;
    expect(uploaded.savedName).toBe("notes.txt");
    expect(uploaded.botId).toBe(bot.id);
    expect(uploaded.size).toBe(payload.byteLength);

    const second = await uploadAttachment(app, conversationId, "notes.txt", payload);
    expect(second.status).toBe(201);
    expect((second.body as AttachmentShape).savedName).toBe("notes-1.txt");

    const onDisk = readFileSync(
      join(app.dir, "bots", bot.id, "receivedFiles", conversationId, "notes.txt"),
    );
    expect(Buffer.from(onDisk).equals(Buffer.from(payload))).toBe(true);

    const download = await fetch(
      `${app.base}/api/v1/conversations/${conversationId}/attachments/notes.txt?botId=${encodeURIComponent(bot.id)}`,
      { headers: { Authorization: `Bearer ${app.token}` } },
    );
    expect(download.status).toBe(200);
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(payload);

    const send = await api(app, "POST", `/api/v1/conversations/${conversationId}/messages`, {
      content: "see file",
      attachments: [
        {
          savedName: uploaded.savedName,
          fileName: uploaded.fileName,
          size: uploaded.size,
          contentType: uploaded.contentType,
          botId: uploaded.botId,
        },
      ],
    });
    expect(send.status).toBe(201);
    const runId = (send.body as { runId: string | null }).runId;
    expect(runId).toBeTruthy();
    const run = await api(app, "GET", `/api/v1/runs/${runId}`);
    expect((run.body as { prompt: string }).prompt).toBe(
      appendPromptNotes("see file", [
        attachmentPromptNote(attachmentRelativePath(conversationId, "notes.txt")),
      ]),
    );

    const del = await api(app, "DELETE", `/api/v1/conversations/${conversationId}`);
    expect(del.status).toBe(204);
    expect(() =>
      readFileSync(join(app.dir, "bots", bot.id, "receivedFiles", conversationId, "notes.txt")),
    ).toThrow();
  });
});
