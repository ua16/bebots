import { describe, expect, it } from "vitest";
import {
  ConversationCredentialStore,
  bebotsMcpServerName,
} from "./conversation-credential-store.js";

describe("ConversationCredentialStore", () => {
  it("names the OpenCode MCP server after the Conversation", () => {
    expect(bebotsMcpServerName("c-1")).toBe("bebots-c-1");
  });

  it("issues a live credential for a Conversation and Bot pair", () => {
    const now = 1_000;
    const store = new ConversationCredentialStore({
      clock: { now: () => now },
      ttlMs: 100,
      generateToken: () => "tok-a",
    });
    const issued = store.issue("conv-1", "bot-1");
    expect(issued).toEqual({
      token: "tok-a",
      conversationId: "conv-1",
      botId: "bot-1",
      expiresAt: 1_100,
    });
    expect(store.resolve("tok-a")).toEqual({ ...issued, expired: false });
  });

  it("slides TTL on touch without rotating the secret", () => {
    let now = 1_000;
    const store = new ConversationCredentialStore({
      clock: { now: () => now },
      ttlMs: 100,
      generateToken: () => "tok-a",
    });
    store.issue("conv-1", "bot-1");
    now = 1_050;
    const touched = store.touch("tok-a");
    expect(touched?.token).toBe("tok-a");
    expect(touched?.expiresAt).toBe(1_150);
  });

  it("keeps expired credentials as tombstones for soft-recover", () => {
    let now = 1_000;
    let n = 0;
    const store = new ConversationCredentialStore({
      clock: { now: () => now },
      ttlMs: 100,
      generateToken: () => `tok-${++n}`,
    });
    store.issue("conv-1", "bot-1");
    now = 1_200;
    expect(store.resolve("tok-1")).toMatchObject({
      conversationId: "conv-1",
      botId: "bot-1",
      expired: true,
    });
    const recovered = store.softRecover("tok-1");
    expect(recovered?.token).toBe("tok-2");
    expect(store.resolve("tok-1")).toMatchObject({ expired: true });
    expect(store.resolve("tok-2")).toMatchObject({ expired: false, botId: "bot-1" });
    store.commitSoftRecover("tok-1");
    expect(store.resolve("tok-1")).toBeNull();
  });

  it("rolls back soft-recover so the tombstone bearer stays usable", () => {
    let now = 1_000;
    let n = 0;
    const store = new ConversationCredentialStore({
      clock: { now: () => now },
      ttlMs: 100,
      generateToken: () => `tok-${++n}`,
    });
    store.issue("conv-1", "bot-1");
    now = 1_200;
    const recovered = store.softRecover("tok-1");
    expect(recovered?.token).toBe("tok-2");
    store.rollbackSoftRecover("tok-1", "tok-2");
    expect(store.resolve("tok-2")).toBeNull();
    expect(store.resolve("tok-1")).toMatchObject({ expired: true, conversationId: "conv-1" });
    const again = store.softRecover("tok-1");
    expect(again?.token).toBe("tok-3");
  });

  it("keeps the replaced live credential as a tombstone", () => {
    let n = 0;
    const store = new ConversationCredentialStore({
      clock: { now: () => 1_000 },
      ttlMs: 100,
      generateToken: () => `tok-${++n}`,
    });
    store.issue("conv-1", "bot-1");
    store.issue("conv-1", "bot-1");
    expect(store.resolve("tok-1")).toMatchObject({ expired: true, conversationId: "conv-1" });
    expect(store.resolve("tok-2")?.token).toBe("tok-2");
    const recovered = store.softRecover("tok-1");
    expect(recovered?.token).toBe("tok-3");
  });

  it("revokes all credentials for a Conversation", () => {
    const store = new ConversationCredentialStore({
      clock: { now: () => 1_000 },
      generateToken: () => "tok-a",
    });
    store.issue("conv-1", "bot-1");
    store.revokeConversation("conv-1");
    expect(store.resolve("tok-a")).toBeNull();
  });

  it("reaps expired credentials and reports when a live binding remains", () => {
    let now = 1_000;
    let n = 0;
    const store = new ConversationCredentialStore({
      clock: { now: () => now },
      ttlMs: 100,
      generateToken: () => `tok-${++n}`,
    });
    store.issue("conv-1", "bot-1");
    store.issue("conv-1", "bot-1");
    expect(store.hasLive("conv-1", "bot-1")).toBe(true);
    now = 1_200;
    expect(store.hasLive("conv-1", "bot-1")).toBe(false);
    const removed = store.reapExpired();
    expect(removed.map((b) => b.token).sort()).toEqual(["tok-1", "tok-2"]);
    expect(store.resolve("tok-1")).toBeNull();
    expect(store.hasLive("conv-1", "bot-1")).toBe(false);
  });

  it("does not reap a live credential when only older tombstones expire", () => {
    let now = 1_000;
    let n = 0;
    const store = new ConversationCredentialStore({
      clock: { now: () => now },
      ttlMs: 100,
      generateToken: () => `tok-${++n}`,
    });
    store.issue("conv-1", "bot-1");
    now = 1_050;
    store.issue("conv-1", "bot-1");
    now = 1_100;
    const removed = store.reapExpired();
    expect(removed.map((b) => b.token)).toEqual(["tok-1"]);
    expect(store.hasLive("conv-1", "bot-1")).toBe(true);
    expect(store.resolve("tok-2")).toMatchObject({ expired: false });
  });
});
