# ADR 0002: Chat file attachments — disk under bot home, markers + prompt footnotes

Date: 2026-11-28
Status: Accepted
Related: PR #8 (`feat/chat-file-uploads`); encoding pattern mirrors ask-answer markers (ADR-adjacent, not a separate decision)

## Context

Chat needs user file uploads that bots can open from their workspace, that reappear as messaging-style chips after reload, and that the user can re-download. Alternatives included DB attachment tables, eager upload on drop, flat `receivedFiles/` names, stuffing paths into human message text, and a desktop-main bypass around `HttpApi` for multipart.

## Decision

1. **Bytes live on the recipient bot’s home** at
   `receivedFiles/<conversationId>/<savedName>`, under the bot that would run the human message (first active participant today). Names are uniquified within that folder; never overwrite.
2. **Upload only on Send.** Composer chips hold local `File`s until Send; no eager upload and no orphan-GC. New chats create the conversation first so the folder id exists, then multipart-upload, then persist messages.
3. **History metadata is system markers**, one per file (`kind: "attachment"` JSON in `messages.content`), same persistence idea as ask-answer — not a new SQLite table. The renderer turns markers into chips; empty human bubbles (file-only sends) are hidden.
4. **Bot-facing paths are prompt footnotes**, not human `content`. A shared `appendPromptNotes` helper appends one line per file to `Run.prompt` only:
   `the user attached a file to this message and it has been saved in ./receivedFiles/<conversationId>/<savedName>`.
5. **Lifecycle with the conversation.** Deleting a conversation removes `receivedFiles/<conversationId>/` for participant bot homes; FS cleanup failure fails the delete (no silent orphans). Send is all-or-nothing: verify files on disk before markers, roll back message/markers/files on partial failure.
6. **v1 scope.** Multi-file; text+files or files-only; **150 MB per file**; no file-count or type allowlist; re-download of prior chat uploads only (no in-app preview / Reveal); chip = icon + name + size → download API.
7. **Wire path stays in `packages/api`.** Multipart upload/download/delete are `HttpApi` endpoints (with multipart Content-Type preserved through the desktop proxy). No attachment routing bypass in Electron main — aligns with ADR 0001.

## Considered Options

- **DB attachment table / columns** — deferred; markers reuse ask-answer machinery and avoid a migration for v1.
- **Eager upload on stage** — rejected to avoid orphan files and TTL/GC.
- **Per-message or per-batch folders** — rejected for a single per-conversation folder so bots see a stable directory for the thread.
- **Notes in human message content** — rejected so the transcript stays user text + chips; footnotes stay run-only via shared helper.
- **Desktop multipart bypass** — rejected; would violate ADR 0001’s “api owns the whole API.”

## Consequences

- Disk layout and marker JSON are part of the on-disk / history contract; renaming `receivedFiles` or marker shape needs a migration story.
- Bots must treat `./receivedFiles/<conversationId>/…` as relative to their home; multi-bot chats only deposit into the run recipient’s home in v1.
- Prompt-footnote helper is reusable for other “tell the run something that must not appear as a human bubble” cases.
- Large uploads (up to 150 MB) go through the local HTTP stack; progress is UI-only around upload-on-send.
