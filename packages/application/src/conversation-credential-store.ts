import { randomUUID } from "node:crypto";
import type { Clock } from "./repositories.js";

export const CONVERSATION_CREDENTIAL_TTL_MS = 24 * 60 * 60 * 1000;

export function bebotsMcpServerName(conversationId: string): string {
  return `bebots-${conversationId}`;
}

export interface ConversationCredentialBinding {
  readonly token: string;
  readonly conversationId: string;
  readonly botId: string;
  readonly expiresAt: number;
}

export interface ConversationCredentialStoreDeps {
  readonly clock: Clock;
  readonly ttlMs?: number;
  readonly generateToken?: () => string;
}

/**
 * In-memory Conversation credentials keyed by opaque token, scoped per
 * (Conversation, Bot). Expired entries remain as tombstones for soft-recover.
 */
export class ConversationCredentialStore {
  private readonly byToken = new Map<string, ConversationCredentialBinding>();
  private readonly byPair = new Map<string, string>();
  private readonly ttlMs: number;
  private readonly generateToken: () => string;
  private readonly clock: Clock;

  constructor(deps: ConversationCredentialStoreDeps) {
    this.clock = deps.clock;
    this.ttlMs = deps.ttlMs ?? CONVERSATION_CREDENTIAL_TTL_MS;
    this.generateToken = deps.generateToken ?? (() => randomUUID());
  }

  private pairKey(conversationId: string, botId: string): string {
    return `${conversationId}\0${botId}`;
  }

  /** Mint or replace the live credential for (conversation, bot). */
  issue(conversationId: string, botId: string): ConversationCredentialBinding {
    const key = this.pairKey(conversationId, botId);
    const previous = this.byPair.get(key);
    if (previous) this.byToken.delete(previous);

    const token = this.generateToken();
    const binding: ConversationCredentialBinding = {
      token,
      conversationId,
      botId,
      expiresAt: this.clock.now() + this.ttlMs,
    };
    this.byToken.set(token, binding);
    this.byPair.set(key, token);
    return binding;
  }

  /**
   * Resolve a presented bearer. Live credentials are returned with
   * `expired: false`. Tombstones (past TTL) return `expired: true` so the
   * caller can soft-recover. Unknown tokens return null.
   */
  resolve(
    token: string,
  ): (ConversationCredentialBinding & { readonly expired: boolean }) | null {
    const binding = this.byToken.get(token);
    if (!binding) return null;
    const expired = this.clock.now() >= binding.expiresAt;
    return { ...binding, expired };
  }

  /** Slide TTL on a live credential. No-op if missing or expired. */
  touch(token: string): ConversationCredentialBinding | null {
    const binding = this.byToken.get(token);
    if (!binding) return null;
    if (this.clock.now() >= binding.expiresAt) return null;
    const next: ConversationCredentialBinding = {
      ...binding,
      expiresAt: this.clock.now() + this.ttlMs,
    };
    this.byToken.set(token, next);
    return next;
  }

  /**
   * Soft-recover from a tombstone: mint a new credential for the same
   * (Conversation, Bot). Caller must have already verified Bot match /
   * participation. Returns null if the token is unknown or still live.
   */
  softRecover(token: string): ConversationCredentialBinding | null {
    const binding = this.byToken.get(token);
    if (!binding) return null;
    if (this.clock.now() < binding.expiresAt) return null;
    return this.issue(binding.conversationId, binding.botId);
  }

  revokeConversation(conversationId: string): void {
    for (const [token, binding] of this.byToken) {
      if (binding.conversationId === conversationId) {
        this.byToken.delete(token);
        this.byPair.delete(this.pairKey(binding.conversationId, binding.botId));
      }
    }
  }

  /** Tokens currently registered for a conversation (live or tombstone). */
  listForConversation(conversationId: string): readonly ConversationCredentialBinding[] {
    return [...this.byToken.values()].filter((b) => b.conversationId === conversationId);
  }
}
