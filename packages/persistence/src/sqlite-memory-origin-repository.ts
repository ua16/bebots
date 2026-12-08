import { Effect } from "effect";
import type { BotId, ConversationSessionId } from "@bebots/domain";
import { asConversationSessionId } from "@bebots/domain";
import type { MemoryOrigin, MemoryOriginRepository } from "@bebots/application";
import { RepositoryError } from "@bebots/application";
import type { SqliteDatabase } from "./database.js";

interface MemoryOriginRow {
  bot_id: string;
  path: string;
  conversation_session_id: string;
  created_at: number;
  updated_at: number;
  dreamed_at: number | null;
}

function rowToOrigin(row: MemoryOriginRow): MemoryOrigin {
  return {
    botId: row.bot_id as BotId,
    path: row.path,
    conversationSessionId: asConversationSessionId(row.conversation_session_id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    dreamedAt: row.dreamed_at,
  };
}

export class SqliteMemoryOriginRepository implements MemoryOriginRepository {
  private readonly db: SqliteDatabase;
  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  upsert(origin: MemoryOrigin): Effect.Effect<MemoryOrigin, RepositoryError> {
    const db = this.db;
    return Effect.try({
      try: () => {
        db.prepare(
          `INSERT INTO memory_origins (bot_id, path, conversation_session_id, created_at, updated_at, dreamed_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(bot_id, path)
           DO UPDATE SET
             conversation_session_id = excluded.conversation_session_id,
             updated_at = excluded.updated_at,
             dreamed_at = NULL`,
        ).run(
          String(origin.botId),
          origin.path,
          String(origin.conversationSessionId),
          origin.createdAt,
          origin.updatedAt,
          origin.dreamedAt,
        );
        return origin;
      },
      catch: (cause) => new RepositoryError("Failed to upsert memory origin", cause),
    });
  }

  findByBotAndPath(
    botId: BotId,
    path: string,
  ): Effect.Effect<MemoryOrigin | null, RepositoryError> {
    const db = this.db;
    return Effect.try({
      try: () => {
        const row = db
          .prepare("SELECT * FROM memory_origins WHERE bot_id = ? AND path = ?")
          .get(String(botId), path) as MemoryOriginRow | undefined;
        return row ? rowToOrigin(row) : null;
      },
      catch: (cause) => new RepositoryError("Failed to find memory origin", cause),
    });
  }

  listByBot(botId: BotId): Effect.Effect<readonly MemoryOrigin[], RepositoryError> {
    const db = this.db;
    return Effect.try({
      try: () => {
        const rows = db
          .prepare(
            "SELECT * FROM memory_origins WHERE bot_id = ? ORDER BY updated_at DESC",
          )
          .all(String(botId)) as unknown as MemoryOriginRow[];
        return rows.map(rowToOrigin);
      },
      catch: (cause) => new RepositoryError("Failed to list memory origins", cause),
    });
  }

  listPendingDreaming(
    botId: BotId,
  ): Effect.Effect<readonly MemoryOrigin[], RepositoryError> {
    const db = this.db;
    return Effect.try({
      try: () => {
        const rows = db
          .prepare(
            `SELECT * FROM memory_origins
             WHERE bot_id = ?
               AND (dreamed_at IS NULL OR updated_at > dreamed_at)
             ORDER BY updated_at ASC`,
          )
          .all(String(botId)) as unknown as MemoryOriginRow[];
        return rows.map(rowToOrigin);
      },
      catch: (cause) => new RepositoryError("Failed to list pending dreaming memory origins", cause),
    });
  }

  markDreamed(
    botId: BotId,
    paths: readonly string[],
    dreamedAt: number,
  ): Effect.Effect<number, RepositoryError> {
    const db = this.db;
    return Effect.try({
      try: () => {
        if (paths.length === 0) return 0;
        const stmt = db.prepare(
          "UPDATE memory_origins SET dreamed_at = ? WHERE bot_id = ? AND path = ?",
        );
        let changed = 0;
        for (const path of paths) {
          changed += stmt.run(dreamedAt, String(botId), path).changes;
        }
        return changed;
      },
      catch: (cause) => new RepositoryError("Failed to mark memory origins dreamed", cause),
    });
  }

  remove(botId: BotId, path: string): Effect.Effect<void, RepositoryError> {
    const db = this.db;
    return Effect.try({
      try: () => {
        db.prepare("DELETE FROM memory_origins WHERE bot_id = ? AND path = ?").run(
          String(botId),
          path,
        );
      },
      catch: (cause) => new RepositoryError("Failed to remove memory origin", cause),
    });
  }

  removeByBot(botId: BotId): Effect.Effect<number, RepositoryError> {
    const db = this.db;
    return Effect.try({
      try: () =>
        db.prepare("DELETE FROM memory_origins WHERE bot_id = ?").run(String(botId)).changes,
      catch: (cause) => new RepositoryError("Failed to clear bot memory origins", cause),
    });
  }
}

export function createSqliteMemoryOriginRepository(db: SqliteDatabase): MemoryOriginRepository {
  return new SqliteMemoryOriginRepository(db);
}
