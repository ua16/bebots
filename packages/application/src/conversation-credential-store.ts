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

  private tombstone(token: string): void {
    const binding = this.byToken.get(token);
    if (!binding) return;
    const expiresAt = Math.min(binding.expiresAt, this.clock.now());
    this.byToken.set(token, { ...binding, expiresAt });
  }

  issue(conversationId: string, botId: string): ConversationCredentialBinding {
    const key = this.pairKey(conversationId, botId);
    const previous = this.byPair.get(key);
    if (previous) this.tombstone(previous);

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

  resolve(token: string): (ConversationCredentialBinding & { readonly expired: boolean }) | null {
    const binding = this.byToken.get(token);
    if (!binding) return null;
    const expired = this.clock.now() >= binding.expiresAt;
    return { ...binding, expired };
  }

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

  softRecover(token: string): ConversationCredentialBinding | null {
    const binding = this.byToken.get(token);
    if (!binding) return null;
    if (this.clock.now() < binding.expiresAt) return null;

    const key = this.pairKey(binding.conversationId, binding.botId);
    const currentLive = this.byPair.get(key);
    if (currentLive && currentLive !== token) {
      const live = this.byToken.get(currentLive);
      if (live && this.clock.now() < live.expiresAt) {
        this.tombstone(currentLive);
      }
    }

    const nextToken = this.generateToken();
    const next: ConversationCredentialBinding = {
      token: nextToken,
      conversationId: binding.conversationId,
      botId: binding.botId,
      expiresAt: this.clock.now() + this.ttlMs,
    };
    this.byToken.set(nextToken, next);
    this.byPair.set(key, nextToken);
    return next;
  }

  commitSoftRecover(presentedToken: string): void {
    this.byToken.delete(presentedToken);
  }

  rollbackSoftRecover(presentedToken: string, mintedToken: string): void {
    this.byToken.delete(mintedToken);
    const tombstone = this.byToken.get(presentedToken);
    if (!tombstone) {
      for (const [key, token] of this.byPair) {
        if (token === mintedToken) this.byPair.delete(key);
      }
      return;
    }
    this.byPair.set(this.pairKey(tombstone.conversationId, tombstone.botId), presentedToken);
  }

  revokeConversation(conversationId: string): void {
    for (const [token, binding] of this.byToken) {
      if (binding.conversationId === conversationId) {
        this.byToken.delete(token);
        this.byPair.delete(this.pairKey(binding.conversationId, binding.botId));
      }
    }
  }

  hasLive(conversationId: string, botId: string): boolean {
    const token = this.byPair.get(this.pairKey(conversationId, botId));
    if (!token) return false;
    const binding = this.byToken.get(token);
    return !!binding && this.clock.now() < binding.expiresAt;
  }

  reapExpired(): readonly ConversationCredentialBinding[] {
    const now = this.clock.now();
    const removed: ConversationCredentialBinding[] = [];
    for (const [token, binding] of [...this.byToken]) {
      if (now < binding.expiresAt) continue;
      this.byToken.delete(token);
      const key = this.pairKey(binding.conversationId, binding.botId);
      if (this.byPair.get(key) === token) this.byPair.delete(key);
      removed.push(binding);
    }
    return removed;
  }
}
