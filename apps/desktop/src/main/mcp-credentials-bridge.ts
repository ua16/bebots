import type {
  ConversationCredentialBinding,
  ConversationCredentialStore,
} from "@bebots/application";

let store: ConversationCredentialStore | undefined;

export function setConversationCredentialStore(next: ConversationCredentialStore): void {
  store = next;
}

export function getConversationCredentialStore(): ConversationCredentialStore {
  if (!store) {
    throw new Error("Conversation credential store is not initialized");
  }
  return store;
}

export function issueConversationCredential(
  conversationId: string,
  botId: string,
): ConversationCredentialBinding {
  return getConversationCredentialStore().issue(conversationId, botId);
}
