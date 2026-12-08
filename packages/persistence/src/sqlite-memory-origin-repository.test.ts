import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import { asBotId, asConversationSessionId } from "@bebots/domain";
import { createSqliteMemoryOriginRepository } from "./sqlite-memory-origin-repository.js";
import { withTempDatabase } from "./test-helpers.js";

describe("SqliteMemoryOriginRepository", () => {
  const temp = withTempDatabase();

  it("upserts, lists pending Dreaming, and marks dreamed", async () => {
    const db = await temp.open();
    const repo = createSqliteMemoryOriginRepository(db);
    const botId = asBotId("bot-1");
    const sessionId = asConversationSessionId("sess-1");

    await Effect.runPromise(
      repo.upsert({
        botId,
        path: "memory/a.md",
        conversationSessionId: sessionId,
        createdAt: 1,
        updatedAt: 1,
        dreamedAt: null,
      }),
    );

    let pending = await Effect.runPromise(repo.listPendingDreaming(botId));
    expect(pending).toHaveLength(1);

    await Effect.runPromise(repo.markDreamed(botId, ["memory/a.md"], 10));
    pending = await Effect.runPromise(repo.listPendingDreaming(botId));
    expect(pending).toHaveLength(0);

    await Effect.runPromise(
      repo.upsert({
        botId,
        path: "memory/a.md",
        conversationSessionId: sessionId,
        createdAt: 1,
        updatedAt: 20,
        dreamedAt: null,
      }),
    );
    pending = await Effect.runPromise(repo.listPendingDreaming(botId));
    expect(pending).toHaveLength(1);
    expect(pending[0]?.dreamedAt).toBeNull();

    const removed = await Effect.runPromise(repo.removeByBot(botId));
    expect(removed).toBe(1);
    temp.close(db);
  });
});
