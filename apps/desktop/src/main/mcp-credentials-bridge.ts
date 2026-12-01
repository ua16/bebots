import type {
  ConversationCredentialBinding,
  ConversationCredentialStore,
} from "@bebots/application";

declare global {
  // Survives vitest `resetModules` so tests and the booted app share one store.
  // eslint-disable-next-line no-var
  var __bebotsConversationCredentials: ConversationCredentialStore | undefined;
}

export function setConversationCredentialStore(next: ConversationCredentialStore): void {
  globalThis.__bebotsConversationCredentials = next;
}

/** Test/helper access to mint a Conversation credential for MCP calls. */
export function issueConversationCredential(
  conversationId: string,
  botId: string,
): ConversationCredentialBinding {
  const store = globalThis.__bebotsConversationCredentials;
  if (!store) {
    throw new Error("Conversation credential store is not initialized");
  }
  return store.issue(conversationId, botId);
}
