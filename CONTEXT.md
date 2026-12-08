# Bebots

Local multi-bot desktop app: humans and bots talk in conversations; bots run agents and call a local MCP server for app capabilities.

## Language

**Conversation**:
A durable chat among participants (human and/or bots), with its own message history and attachments.
_Avoid_: Thread (UI shorthand only; not the domain name)

**Attachment**:
A conversation file deposit under a bot home — user uploads in `receivedFiles/`, bot sends via MCP in `sentFiles/` — recorded as a system marker with `origin: user | bot`.
_Avoid_: Upload, document (when meaning the persisted chat file)

**Bot**:
A named agent participant with its own home directory, persona, and runtime configuration.
_Avoid_: Agent, assistant (when referring to the persisted bebots entity)

**ConversationSession**:
The resumable OpenCode session for one Bot inside one Conversation — keyed by (Conversation, Bot), not by Conversation alone.
_Avoid_: Root session, conversation session (when meaning a single session for the whole Conversation)

**Instance API token**:
The single shared secret for the local bebots HTTP API and UI — not a Conversation principal.
_Avoid_: MCP token, conversation token (when meaning this instance-wide secret)

**Conversation credential**:
A short-lived secret for one Bot acting in one Conversation; the MCP server uses it to bind the request to that Conversation (and expects it to match that Bot).
_Avoid_: Thread token, API token, instance token
