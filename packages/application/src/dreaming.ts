import type { BotId, ConversationSessionId } from "@bebots/domain";

/** Stored Schedule.prompt for the app-managed Dreaming schedule. Expanded at fire time. */
export const DREAMING_SCHEDULE_PROMPT = "<!-- bebots-dreaming -->";

/** Default Dreaming cadence: once per day while the app is running. */
export const DREAMING_INTERVAL_MS = 24 * 60 * 60 * 1000;

export function isDreamingSchedulePrompt(prompt: string): boolean {
  return prompt.trim() === DREAMING_SCHEDULE_PROMPT;
}

export interface DreamingMemoryTarget {
  readonly memoryPath: string;
  readonly conversationSessionId: ConversationSessionId;
  readonly transcriptPath: string;
}

export function buildDreamingPrompt(targets: readonly DreamingMemoryTarget[]): string {
  if (targets.length === 0) {
    return [
      "This is a Dreaming pass.",
      "There are no Memory files with ConversationSession provenance that still need Dreaming.",
      "Do nothing else.",
    ].join("\n");
  }

  const lines: string[] = [
    "This is a Dreaming pass for your Memory.",
    "Review each Memory file against the ConversationSession transcript that produced it.",
    "Rewrite, merge, rename, or delete Memory files so they stay as small as possible while preserving durable facts worth keeping.",
    "Do not invent facts that are not grounded in the transcript or the Memory file.",
    "",
    "Targets:",
  ];
  for (const target of targets) {
    lines.push(
      `- memory: ${target.memoryPath} (ConversationSession ${String(target.conversationSessionId)})`,
      `  transcript: ${target.transcriptPath}`,
    );
  }
  return lines.join("\n");
}

/** Memory paths listed in an expanded Dreaming prompt (without leading `./`). */
export function memoryPathsFromDreamingPrompt(prompt: string): readonly string[] {
  const paths: string[] = [];
  for (const line of prompt.split("\n")) {
    const match = /^- memory: \.\/(.+?) \(ConversationSession /.exec(line);
    if (match?.[1]) paths.push(match[1]);
  }
  return paths;
}

export function memoryPathFromIndexedPath(botId: BotId, indexedPath: string): string | null {
  const prefix = `${String(botId)}/memory/`;
  if (!indexedPath.startsWith(prefix)) return null;
  const rest = indexedPath.slice(prefix.length);
  if (!rest || rest.includes("..")) return null;
  return `memory/${rest}`;
}

export function transcriptRelativePath(conversationSessionId: ConversationSessionId): string {
  return `logs/transcripts/${String(conversationSessionId)}.md`;
}
