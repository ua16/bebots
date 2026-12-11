# ADR 0005: Memory instruction + ConversationSession provenance + scheduled Dreaming

Date: 2026-12-08
Status: Accepted
Related: CONTEXT.md (Memory, Notes, Dreaming); revisits PLAN §7 MemoryItem / notes-vs-memory ownership

## Context

Bots need durable Memory without the app owning Memory layout. We also need to know which ConversationSession produced which Memory files so a scheduled Dreaming pass can shrink those files against the creating session’s transcript. Alternatives included app-structured MemoryItems, collapsing Notes into Memory, attributing provenance to Runs, and app-initiated vs bot-only Dreaming.

## Decision

1. **Memory is instruction-shaped, not app-structured.** The bebots protocol tells the Bot that things to remember go under `memory/`. The Bot owns file layout and content. The app does not force Memory into run context; the Bot reads it when it chooses. Notes remain a separate longer-topic bucket under `notes/`.
2. **Provenance is observational and keyed by ConversationSession.** When a file under `memory/` appears or changes while a Bot has an active conversation run, that run’s ConversationSession is recorded as the origin. Unmapped files are not Dreaming inputs until attributed.
3. **Dreaming is a scheduled pass of the same Bot.** The app may start it (explicit exception to “don’t interfere”). Each tick builds a prompt that lists Memory file paths and the path to each origin ConversationSession’s transcript; the Bot decides how to rewrite, merge, or delete. Dreaming uses a normal Schedule whose stored prompt is a sentinel the scheduler expands at fire time, and each Dreaming run starts a **new** ConversationSession.
4. **Transcripts are path-addressable files under the Bot home** (`logs/transcripts/<conversationSessionId>.md`), materialized for Dreaming from the Conversation’s durable messages for that session’s conversation. Runtime-native transcript paths can replace this later without changing the Dreaming prompt contract (paths in the prompt).
5. **Out of scope for v1 (revisit after use):** human UI for provenance, Run-level provenance, forcing Memory into context, and richer Memory curation beyond “make it as small as possible.”

## Considered Options

- **App-owned MemoryItem records** — rejected; conflicts with “just a prompt” and Bot-owned store layout.
- **Provenance → Run** — deferred; ConversationSession is the resumable unit the product already names, even though transcripts can be large.
- **App never initiates Dreaming** — rejected; mapping + scheduled shrinking would not be reliable.
- **Collapse Notes into Memory** — rejected after revisit; Notes stay topical writeups, Memory is the remember-this bucket.
