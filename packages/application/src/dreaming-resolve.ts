import { Effect } from "effect";
import type { BotId, ConversationSession, Message } from "@bebots/domain";
import { asBotId } from "@bebots/domain";
import type {
  BotWorkspace,
  ConversationSessionRepository,
  MemoryOriginRepository,
} from "./repositories.js";
import { RepositoryError, WorkspaceError } from "./errors.js";
import {
  buildDreamingPrompt,
  isDreamingSchedulePrompt,
  transcriptRelativePath,
  type DreamingMemoryTarget,
} from "./dreaming.js";

export interface DreamingMessageSource {
  readonly listMessages: (
    conversationId: string,
  ) => Effect.Effect<readonly Message[], RepositoryError>;
}

export interface DreamingTranscriptWriter {
  readonly writeTranscript: (
    botId: BotId,
    relativePath: string,
    content: string,
  ) => Effect.Effect<void, WorkspaceError>;
}

export interface ResolveDreamingPromptDeps {
  readonly memoryOrigins: MemoryOriginRepository;
  readonly sessions: ConversationSessionRepository;
  readonly messages: DreamingMessageSource;
  readonly transcripts: DreamingTranscriptWriter;
}

function formatTranscript(session: ConversationSession, messages: readonly Message[]): string {
  const header = [
    `# ConversationSession ${String(session.id)}`,
    `conversation: ${String(session.conversationId)}`,
    `bot: ${session.botId ?? "(unknown)"}`,
    `runtimeSession: ${session.runtimeSessionId}`,
    `createdAt: ${new Date(session.createdAt).toISOString()}`,
    `lastUsedAt: ${new Date(session.lastUsedAt).toISOString()}`,
    "",
  ].join("\n");
  const body = messages
    .filter((m) => m.createdAt >= session.createdAt)
    .map((m) => {
      const who = m.senderId ? `${m.senderType}:${m.senderId}` : m.senderType;
      return `## ${who} @ ${new Date(m.createdAt).toISOString()}\n${m.content}`;
    })
    .join("\n\n");
  return `${header}${body || "(no messages after session start)"}`;
}

/**
 * Expand the Dreaming schedule sentinel into a concrete prompt with Memory and
 * transcript paths. Origins are marked dreamed only after the Dreaming run
 * succeeds (see ScheduleService.recordRunResult).
 */
export function resolveDreamingPrompt(
  deps: ResolveDreamingPromptDeps,
  botId: string,
  storedPrompt: string,
): Effect.Effect<string, RepositoryError | WorkspaceError> {
  if (!isDreamingSchedulePrompt(storedPrompt)) {
    return Effect.succeed(storedPrompt);
  }
  return Effect.gen(function* () {
    const id = asBotId(botId);
    const pending = yield* deps.memoryOrigins.listPendingDreaming(id);
    const targets: DreamingMemoryTarget[] = [];
    const sessionCache = new Map<string, ConversationSession | null>();

    for (const origin of pending) {
      const sessionKey = String(origin.conversationSessionId);
      let session = sessionCache.get(sessionKey);
      if (session === undefined) {
        session = yield* deps.sessions.findById(origin.conversationSessionId);
        sessionCache.set(sessionKey, session);
      }
      if (!session) continue;

      const transcriptPath = transcriptRelativePath(origin.conversationSessionId);
      const messages = yield* deps.messages.listMessages(String(session.conversationId));
      yield* deps.transcripts.writeTranscript(
        id,
        transcriptPath,
        formatTranscript(session, messages),
      );
      targets.push({
        memoryPath: `./${origin.path}`,
        conversationSessionId: origin.conversationSessionId,
        transcriptPath: `./${transcriptPath}`,
      });
    }

    return buildDreamingPrompt(targets);
  });
}

/** Adapter that writes transcript files under a Bot home via BotWorkspace.homePath. */
export function createFsDreamingTranscriptWriter(options: {
  readonly workspace: BotWorkspace;
  readonly writeFile: (absolutePath: string, content: string) => void;
  readonly mkdirp: (absoluteDir: string) => void;
  readonly dirname: (absolutePath: string) => string;
  readonly join: (...parts: string[]) => string;
}): DreamingTranscriptWriter {
  const { workspace, writeFile, mkdirp, dirname, join } = options;
  return {
    writeTranscript: (botId, relativePath, content) =>
      Effect.try({
        try: () => {
          const abs = join(workspace.homePath(botId), relativePath);
          mkdirp(dirname(abs));
          writeFile(abs, content);
        },
        catch: (cause) => new WorkspaceError("Failed to write dreaming transcript", cause),
      }),
  };
}
