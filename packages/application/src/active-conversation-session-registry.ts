import type { BotId, ConversationSessionId, RunId } from "@bebots/domain";

/**
 * Process-local map of which ConversationSession is active for a Bot while
 * conversation runs are in flight. Used for observational Memory provenance.
 */
export class ActiveConversationSessionRegistry {
  private readonly byRun = new Map<
    string,
    { readonly botId: string; readonly conversationSessionId: string }
  >();
  private readonly latestByBot = new Map<string, string>();

  noteRunStarted(
    botId: BotId,
    runId: RunId,
    conversationSessionId: ConversationSessionId,
  ): void {
    const botKey = String(botId);
    const sessionKey = String(conversationSessionId);
    this.byRun.set(String(runId), { botId: botKey, conversationSessionId: sessionKey });
    this.latestByBot.set(botKey, sessionKey);
  }

  noteRunEnded(runId: RunId): void {
    const key = String(runId);
    const info = this.byRun.get(key);
    if (!info) return;
    this.byRun.delete(key);
    const remaining = [...this.byRun.values()].filter((r) => r.botId === info.botId);
    if (remaining.length === 0) {
      this.latestByBot.delete(info.botId);
      return;
    }
    const last = remaining[remaining.length - 1]!;
    this.latestByBot.set(info.botId, last.conversationSessionId);
  }

  activeSessionForBot(botId: BotId): ConversationSessionId | null {
    const sessionId = this.latestByBot.get(String(botId));
    return (sessionId as ConversationSessionId | undefined) ?? null;
  }
}
