# ADR 0003: Conversation-scoped MCP credentials via OpenCode remote registration

Date: 2026-11-30
Status: Accepted
Related: ADR 0001 (HTTP API / `/mcp` sibling); OpenCode directory-scoped MCP ([anomalyco/opencode#40978](https://github.com/anomalyco/opencode/issues/40978))

## Context

Bebots exposes app capabilities to bots over a local MCP server at `/mcp`. Callers all shared one **Instance API token**, with Bot identity only from the self-asserted `X-Bebots-Bot-Id` header. The server could not bind a request to a **Conversation**, which blocks conversation-scoped tools (e.g. upload into the current chat).

OpenCode (the bot runtime) loads MCP from config / `POST /mcp`. That registration is **directory-scoped** (bot home), not session-scoped: one server name holds one header set, and concurrent sessions in the same directory share the tool catalog. Session-scoped remote MCP is not available on the OpenCode we depend on today.

## Decision

1. **Conversation credential** — Mint a short-lived secret per `(Conversation, Bot)`, stored **in memory** only. TTL is **24 hours**, slid on each successful MCP use of that credential. `/mcp` `Authorization` is this credential (not the Instance API token). `X-Bebots-Bot-Id` must match the credential’s Bot.

2. **Register per run, named per Conversation** — Remove the static `bebots` MCP entry from each bot’s `opencode.json`. On every path that starts a Bot run from a message (human, bot fan-out, @mention) and on schedule fire: mint/refresh the credential, then OpenCode-register a remote server named `bebots-<conversationId>` with that bearer + bot header.

3. **Isolate with session permissions** — After register, set OpenCode session `permissions` so `mcp.use` **denies** `bebots-*` and **allows** only `bebots-<conversationId>` for that session. The run should see a single bebots MCP server even if other Conversation servers remain registered for the directory.

4. **Lifecycle** — Leave OpenCode registrations in place until credential TTL neglect or Conversation delete (accumulate by design). On **app startup**, strip all `bebots` / `bebots-*` registrations (in-memory credentials are gone). On **Conversation delete**, drop credentials/tombstones and best-effort remove `bebots-<conversationId>` from participant bot directories.

5. **Soft-recover** — Keep **tombstones** of expired credentials → `(Conversation, Bot)`. On unknown/expired bearer: if the Bot header matches the tombstone’s Bot and that Bot is a Conversation participant, mint a new credential and **re-register** OpenCode with the new bearer. No active-run check. Broader `/mcp` auth hardening (require instance token, stop missing-auth) stays deferred with Milestone 6.

6. **Existing MCP tools** — `send_message`, `schedule_run`, and peers keep today’s args and routing (bot-link pins, optional `conversation_id`, etc.). The credential is for **auth / binding availability** only. Future tools (e.g. attachment upload) will consume the bound Conversation as their default scope.

7. **No Conversation owner** — Do not add an owner Bot field. Human-message routing remains “first active participant.”

## Considered Options

- **Rewrite one shared `bebots` bearer in `opencode.json` per run** — rejected; concurrent runs per Bot (up to 3) race on one file/header set.
- **Rely on OpenCode session-scoped MCP** — rejected for now; not shipped for remote register on our runtime ([#40978](https://github.com/anomalyco/opencode/issues/40978) still open; experimental client-mcp is a different shape).
- **Serialize `maxConcurrentRunsPerBot = 1`** — workable but unnecessary once unique server names + `mcp.use` allowlisting isolate the visible server.
- **Bearer ⇒ Conversation only (shared across bots)** — rejected in favor of per `(Conversation, Bot)` credentials so soft-recover/re-register and Bot matching stay unambiguous.
- **Persist credentials in SQLite** — rejected; restart clears memory and startup strips OpenCode regs; next run re-mints.
- **Bind `send_message` / `schedule_run` destinations to the credential Conversation** — rejected; bot-link and explicit schedule targeting stay as today.

## Consequences

- MCP auth and Conversation binding are a **main-process / runtime concern** (credential store, OpenCode `POST /mcp`, session permissions), not something bots configure by hand.
- Tool authors can assume `authInfo` (or equivalent) can expose Conversation id once a credential validates; they must not assume OpenCode forwards the MCP server name as an HTTP header.
- Directory-level registration can still list many `bebots-*` servers; correctness for “which server the model sees” depends on session permissions being applied on every run start.
- Soft-recover without an active-run check plus today’s missing-Authorization quirk remains a local-trust footgun until Milestone 6.
- ADR 0001’s frozen security quirks for the HTTP API are unchanged; this ADR only reshapes **MCP** caller credentials.
