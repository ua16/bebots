# ADR 0004: Bot outbound chat files via MCP `send_file_to_user`

Date: 2026-12-01
Status: Accepted
Related: ADR 0002 (inbound chat attachments); ADR 0003 (conversation-scoped MCP credentials)

## Context

Users can already upload files into a conversation (ADR 0002). Bots need a way to send files back. MCP is the bot capability surface; ADR 0003 binds each MCP credential to a `(Conversation, Bot)` so conversation-scoped tools no longer need a `conversation_id` argument. Concurrent runs (up to 3 per bot) are isolated by per-conversation OpenCode MCP registration names + session allowlists.

## Decision

1. **MCP tool `send_file_to_user({ path })`** — `path` is relative to the calling bot’s home. The bound conversation comes from the validated Conversation credential (`authInfo.scopes` → `conversation:<id>`). No `conversation_id` arg and no prompt footnote for the id.
2. **Deposit under `sentFiles/<conversationId>/<savedName>`** — copy (not move) from the source path; uniquify names; never overwrite. Same **150 MB** cap and lack of type/count allowlists as inbound.
3. **Same attachment marker kind** — system message JSON `kind: "attachment"` plus **`origin: "user" | "bot"`** (outbound = `"bot"`). Missing `origin` on legacy markers defaults to `"user"`. Outbound `relativePath` is `./sentFiles/<conversationId>/<savedName>`.
4. **Immediate side effect** — on tool success, copy then persist the system marker right away (chip appears while the run may still be going).
5. **Download** — extend the existing attachment download route with an `origin` query (default `user`) so it reads `receivedFiles/` or `sentFiles/` under the marker’s bot home.
6. **UI** — user-origin chips stay on the human (right) side; bot-origin chips align on the bot (left) side. Still download-only (no preview / Reveal).
7. **Lifecycle** — conversation delete also removes `sentFiles/<conversationId>/` for participant bot homes (same failure semantics as received).
8. **Validation** — credential binding + participant check + path-root safety after realpath; reject directories / non-files / oversize. No active-run gate (aligned with ADR 0003 soft-recover).
9. **Reject** requiring `conversation_id` on the tool or “pick the active run” — both fight ADR 0003’s binding model under concurrency.

## Consequences

- Protocol / `AGENTS.md` injection documents `send_file_to_user`.
- Marker JSON and `sentFiles/` layout are part of the on-disk / history contract alongside ADR 0002’s `receivedFiles/`.
- Existing MCP tools (`send_message`, `schedule_run`, …) keep optional `conversation_id` routing; only new conversation-scoped tools consume the credential binding by default.
