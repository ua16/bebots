import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import {
  asBotId,
  asConversationId,
  asConversationSessionId,
  asMessageId,
  type ConversationSession,
  type Message,
} from "@bebots/domain";
import { resolveDreamingPrompt } from "./dreaming-resolve.js";
import type { MemoryOrigin } from "./repositories.js";
import { DREAMING_SCHEDULE_PROMPT } from "./dreaming.js";

describe("resolveDreamingPrompt", () => {
  it("passes through non-Dreaming prompts", async () => {
    const prompt = await Effect.runPromise(
      resolveDreamingPrompt(
        {
          memoryOrigins: {
            upsert: () => Effect.die("unused"),
            findByBotAndPath: () => Effect.die("unused"),
            listByBot: () => Effect.die("unused"),
            listPendingDreaming: () => Effect.die("unused"),
            markDreamed: () => Effect.die("unused"),
            remove: () => Effect.die("unused"),
            removeByBot: () => Effect.die("unused"),
          },
          sessions: {
            create: () => Effect.die("unused"),
            findById: () => Effect.die("unused"),
            findLatestByConversation: () => Effect.die("unused"),
            findAll: () => Effect.die("unused"),
            update: () => Effect.die("unused"),
            delete: () => Effect.die("unused"),
            deleteByConversation: () => Effect.die("unused"),
            deleteByBot: () => Effect.die("unused"),
          },
          messages: { listMessages: () => Effect.die("unused") },
          transcripts: { writeTranscript: () => Effect.die("unused") },
        },
        "bot-1",
        "hello",
      ),
    );
    expect(prompt).toBe("hello");
  });

  it("expands Dreaming targets with transcript paths and marks them dreamed", async () => {
    const botId = asBotId("bot-1");
    const sessionId = asConversationSessionId("sess-1");
    const origin: MemoryOrigin = {
      botId,
      path: "memory/note.md",
      conversationSessionId: sessionId,
      createdAt: 100,
      updatedAt: 200,
      dreamedAt: null,
    };
    const session: ConversationSession = {
      id: sessionId,
      conversationId: asConversationId("conv-1"),
      runtimeSessionId: "rt-1",
      botId: String(botId),
      status: "active",
      lastUsedAt: 200,
      createdAt: 100,
      updatedAt: 200,
    };
    const message: Message = {
      id: asMessageId("m1"),
      conversationId: session.conversationId,
      senderType: "human",
      senderId: "human",
      content: "remember the sky is blue",
      deliveryState: "delivered",
      createdAt: 150,
    };

    const marked: { paths: readonly string[]; at: number }[] = [];
    const written: { path: string; content: string }[] = [];

    const prompt = await Effect.runPromise(
      resolveDreamingPrompt(
        {
          memoryOrigins: {
            upsert: () => Effect.die("unused"),
            findByBotAndPath: () => Effect.die("unused"),
            listByBot: () => Effect.die("unused"),
            listPendingDreaming: () => Effect.succeed([origin]),
            markDreamed: (_bot, paths, dreamedAt) =>
              Effect.sync(() => {
                marked.push({ paths, at: dreamedAt });
                return paths.length;
              }),
            remove: () => Effect.die("unused"),
            removeByBot: () => Effect.die("unused"),
          },
          sessions: {
            create: () => Effect.die("unused"),
            findById: () => Effect.succeed(session),
            findLatestByConversation: () => Effect.die("unused"),
            findAll: () => Effect.die("unused"),
            update: () => Effect.die("unused"),
            delete: () => Effect.die("unused"),
            deleteByConversation: () => Effect.die("unused"),
            deleteByBot: () => Effect.die("unused"),
          },
          messages: { listMessages: () => Effect.succeed([message]) },
          transcripts: {
            writeTranscript: (_bot, relativePath, content) =>
              Effect.sync(() => {
                written.push({ path: relativePath, content });
              }),
          },
          clock: { now: () => 999 },
        },
        String(botId),
        DREAMING_SCHEDULE_PROMPT,
      ),
    );

    expect(prompt).toContain("./memory/note.md");
    expect(prompt).toContain("./logs/transcripts/sess-1.md");
    expect(written[0]?.path).toBe("logs/transcripts/sess-1.md");
    expect(written[0]?.content).toContain("remember the sky is blue");
    expect(marked[0]).toEqual({ paths: ["memory/note.md"], at: 999 });
  });
});
