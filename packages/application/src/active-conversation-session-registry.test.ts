import { describe, expect, it } from "vitest";
import { asBotId, asConversationSessionId, asRunId } from "@bebots/domain";
import { ActiveConversationSessionRegistry } from "./active-conversation-session-registry.js";

describe("ActiveConversationSessionRegistry", () => {
  it("tracks the active ConversationSession per Bot across overlapping runs", () => {
    const registry = new ActiveConversationSessionRegistry();
    const bot = asBotId("bot-1");
    registry.noteRunStarted(bot, asRunId("run-a"), asConversationSessionId("sess-a"));
    expect(registry.activeSessionForBot(bot)).toBe("sess-a");

    registry.noteRunStarted(bot, asRunId("run-b"), asConversationSessionId("sess-b"));
    expect(registry.activeSessionForBot(bot)).toBe("sess-b");

    registry.noteRunEnded(asRunId("run-b"));
    expect(registry.activeSessionForBot(bot)).toBe("sess-a");

    registry.noteRunEnded(asRunId("run-a"));
    expect(registry.activeSessionForBot(bot)).toBeNull();
  });
});
