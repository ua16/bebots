import { describe, expect, it } from "vitest";
import { asBotId, asConversationSessionId } from "@bebots/domain";
import {
  buildDreamingPrompt,
  DREAMING_SCHEDULE_PROMPT,
  isDreamingSchedulePrompt,
  memoryPathFromIndexedPath,
  memoryPathsFromDreamingPrompt,
  transcriptRelativePath,
} from "./dreaming.js";

describe("dreaming helpers", () => {
  it("recognizes the Dreaming schedule sentinel", () => {
    expect(isDreamingSchedulePrompt(DREAMING_SCHEDULE_PROMPT)).toBe(true);
    expect(isDreamingSchedulePrompt(` ${DREAMING_SCHEDULE_PROMPT} `)).toBe(true);
    expect(isDreamingSchedulePrompt("regular prompt")).toBe(false);
  });

  it("maps indexed paths to bot-home Memory paths", () => {
    const botId = asBotId("bot-1");
    expect(memoryPathFromIndexedPath(botId, "bot-1/memory/facts.md")).toBe("memory/facts.md");
    expect(memoryPathFromIndexedPath(botId, "bot-1/notes/topic.md")).toBeNull();
    expect(memoryPathFromIndexedPath(botId, "bot-2/memory/x.md")).toBeNull();
  });

  it("builds a Dreaming prompt with Memory and transcript paths", () => {
    const prompt = buildDreamingPrompt([
      {
        memoryPath: "./memory/a.md",
        conversationSessionId: asConversationSessionId("sess-1"),
        transcriptPath: "./logs/transcripts/sess-1.md",
      },
    ]);
    expect(prompt).toContain("Dreaming pass");
    expect(prompt).toContain("./memory/a.md");
    expect(prompt).toContain("./logs/transcripts/sess-1.md");
    expect(prompt).toContain("sess-1");
    expect(memoryPathsFromDreamingPrompt(prompt)).toEqual(["memory/a.md"]);
  });

  it("builds a no-op Dreaming prompt when there are no targets", () => {
    const prompt = buildDreamingPrompt([]);
    expect(prompt).toContain("Do nothing else");
    expect(memoryPathsFromDreamingPrompt(prompt)).toEqual([]);
  });

  it("places transcripts under logs/transcripts", () => {
    expect(transcriptRelativePath(asConversationSessionId("abc"))).toBe(
      "logs/transcripts/abc.md",
    );
  });
});
