import { Effect } from "effect";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
} from "node:fs";
import type { Dirent } from "node:fs";
import { basename, extname, join, normalize, relative, resolve } from "node:path";
import type { BotId } from "@bebots/domain";
import { MAX_ATTACHMENT_BYTES, sanitizeAttachmentFileName } from "@bebots/domain";
import type {
  ActiveConversationSessionRegistry,
  BotWorkspace,
  FileIndexRepository,
  FileIndexSearchHit,
  MemoryOriginRepository,
} from "@bebots/application";
import { memoryPathFromIndexedPath, WorkspaceError } from "@bebots/application";
import type { RepositoryError } from "@bebots/application";
import { asConversationSessionId } from "@bebots/domain";

export interface CreateWorkspaceOptions {
  readonly root: string;
}

export function createNodeBotWorkspace(options: CreateWorkspaceOptions): BotWorkspace {
  const botsRoot = join(options.root, "bots");

  const assertSafeId = (botId: BotId): void => {
    if (
      botId.length === 0 ||
      botId === "." ||
      botId === ".." ||
      botId.includes("/") ||
      botId.includes("\\") ||
      botId.includes("\0")
    ) {
      throw new WorkspaceError("Unsafe bot id");
    }
  };

  const ensureDir = (path: string): void => {
    if (!existsSync(path)) {
      mkdirSync(path, { recursive: true });
    }
  };

  return {
    root: botsRoot,
    ensureHome: (botId: BotId) =>
      Effect.try({
        try: () => {
          assertSafeId(botId);
          const home = join(botsRoot, botId);
          ensureDir(home);
          ensureDir(join(home, ".opencode"));
          ensureDir(join(home, ".opencode", "skills"));
          ensureDir(join(home, "notes"));
          ensureDir(join(home, "memory"));
          ensureDir(join(home, "logs"));
          return home;
        },
        catch: (cause) => new WorkspaceError("Failed to create bot home directory", cause),
      }),
    writePersona: (botId: BotId, persona: string) =>
      Effect.try({
        try: () => {
          assertSafeId(botId);
          const home = join(botsRoot, botId);
          ensureDir(home);
          writeFileSync(join(home, "AGENTS.md"), persona, "utf8");
        },
        catch: (cause) => new WorkspaceError("Failed to write persona", cause),
      }),
    homePath: (botId: BotId) => {
      assertSafeId(botId);
      return join(botsRoot, botId);
    },
    // Bot deletion: remove the whole home directory (persona, notes, memory,
    // logs, .opencode). The id guard blocks traversal; the containment check
    // additionally guarantees the path resolves strictly inside the bots
    // root, so this can never take out the root itself. Both sides are
    // realpath'd — the root's own ancestors may contain symlinks (macOS
    // /var -> /private/var), which a lexical comparison would misread.
    removeHome: (botId: BotId) =>
      Effect.try({
        try: () => {
          assertSafeId(botId);
          const home = join(botsRoot, botId);
          if (!existsSync(home)) return;
          const realRoot = realpathSync(botsRoot);
          const realHome = realpathSync(home);
          if (realHome === realRoot || !(realHome + "/").startsWith(realRoot + "/")) {
            throw new WorkspaceError("Bot home escapes the workspace root");
          }
          rmSync(realHome, { recursive: true, force: true });
        },
        catch: (cause) =>
          cause instanceof WorkspaceError
            ? cause
            : new WorkspaceError("Failed to remove bot home directory", cause),
      }),
    storeReceivedFile: (botId, conversationId, originalName, bytes) =>
      Effect.try({
        try: () => {
          assertSafeId(botId);
          assertSafeSegment(conversationId, "conversation id");
          const dir = join(botsRoot, botId, "receivedFiles", conversationId);
          ensureDir(dir);
          const savedName = uniquifyFileName(dir, originalName);
          writeFileSync(join(dir, savedName), bytes);
          return { savedName, size: bytes.byteLength };
        },
        catch: (cause) =>
          cause instanceof WorkspaceError
            ? cause
            : new WorkspaceError("Failed to store received file", cause),
      }),
    readReceivedFile: (botId, conversationId, savedName) =>
      Effect.try({
        try: () => {
          assertSafeId(botId);
          assertSafeSegment(conversationId, "conversation id");
          assertSafeSegment(savedName, "file name");
          const path = join(botsRoot, botId, "receivedFiles", conversationId, savedName);
          if (!existsSync(path)) return null;
          const bytes = new Uint8Array(readFileSync(path));
          return { savedName, size: bytes.byteLength, bytes };
        },
        catch: (cause) =>
          cause instanceof WorkspaceError
            ? cause
            : new WorkspaceError("Failed to read received file", cause),
      }),
    removeReceivedFile: (botId, conversationId, savedName) =>
      Effect.try({
        try: () => {
          assertSafeId(botId);
          assertSafeSegment(conversationId, "conversation id");
          assertSafeSegment(savedName, "file name");
          const path = join(botsRoot, botId, "receivedFiles", conversationId, savedName);
          if (!existsSync(path)) return false;
          rmSync(path, { force: true });
          return true;
        },
        catch: (cause) =>
          cause instanceof WorkspaceError
            ? cause
            : new WorkspaceError("Failed to remove received file", cause),
      }),
    removeReceivedConversationDir: (botId, conversationId) =>
      Effect.try({
        try: () => {
          assertSafeId(botId);
          assertSafeSegment(conversationId, "conversation id");
          const dir = join(botsRoot, botId, "receivedFiles", conversationId);
          if (!existsSync(dir)) return;
          rmSync(dir, { recursive: true, force: true });
        },
        catch: (cause) =>
          cause instanceof WorkspaceError
            ? cause
            : new WorkspaceError("Failed to remove received conversation directory", cause),
      }),
    copyHomeFileToSentFiles: (botId, conversationId, relativePath) =>
      Effect.try({
        try: () => {
          assertSafeId(botId);
          assertSafeSegment(conversationId, "conversation id");
          const home = join(botsRoot, botId);
          if (!existsSync(home)) {
            throw new WorkspaceError("Bot home does not exist");
          }
          const source = resolveHomeRelativePath(home, relativePath);
          const sourceStat = statSync(source);
          if (!sourceStat.isFile()) {
            throw new WorkspaceError("Path is not a file");
          }
          if (sourceStat.size > MAX_ATTACHMENT_BYTES) {
            throw new WorkspaceError(`File exceeds ${MAX_ATTACHMENT_BYTES} byte limit`);
          }
          const dir = join(botsRoot, botId, "sentFiles", conversationId);
          ensureDir(dir);
          const savedName = uniquifyFileName(dir, basename(source));
          copyFileSync(source, join(dir, savedName));
          return { savedName, size: sourceStat.size };
        },
        catch: (cause) =>
          cause instanceof WorkspaceError
            ? cause
            : new WorkspaceError("Failed to copy file to sentFiles", cause),
      }),
    readSentFile: (botId, conversationId, savedName) =>
      Effect.try({
        try: () => {
          assertSafeId(botId);
          assertSafeSegment(conversationId, "conversation id");
          assertSafeSegment(savedName, "file name");
          const path = join(botsRoot, botId, "sentFiles", conversationId, savedName);
          if (!existsSync(path)) return null;
          const bytes = new Uint8Array(readFileSync(path));
          return { savedName, size: bytes.byteLength, bytes };
        },
        catch: (cause) =>
          cause instanceof WorkspaceError
            ? cause
            : new WorkspaceError("Failed to read sent file", cause),
      }),
    removeSentConversationDir: (botId, conversationId) =>
      Effect.try({
        try: () => {
          assertSafeId(botId);
          assertSafeSegment(conversationId, "conversation id");
          const dir = join(botsRoot, botId, "sentFiles", conversationId);
          if (!existsSync(dir)) return;
          rmSync(dir, { recursive: true, force: true });
        },
        catch: (cause) =>
          cause instanceof WorkspaceError
            ? cause
            : new WorkspaceError("Failed to remove sent conversation directory", cause),
      }),
  };
}

function resolveHomeRelativePath(home: string, relativePath: string): string {
  const trimmed = relativePath.trim();
  if (trimmed.length === 0) {
    throw new WorkspaceError("Path is empty");
  }
  if (trimmed.includes("\0")) {
    throw new WorkspaceError("Unsafe path");
  }
  const withoutDot = trimmed.replace(/^\.\//, "");
  const candidate = resolve(home, withoutDot);
  const realHome = realpathSync(home);
  let realCandidate: string;
  try {
    realCandidate = realpathSync(candidate);
  } catch {
    throw new WorkspaceError("File not found");
  }
  if (realCandidate !== realHome && !(realCandidate + "/").startsWith(realHome + "/")) {
    throw new WorkspaceError("Path escapes bot home");
  }
  return realCandidate;
}

function assertSafeSegment(value: string, label: string): void {
  if (
    value.length === 0 ||
    value === "." ||
    value === ".." ||
    value.includes("/") ||
    value.includes("\\") ||
    value.includes("\0")
  ) {
    throw new WorkspaceError(`Unsafe ${label}`);
  }
}

function uniquifyFileName(dir: string, originalName: string): string {
  const safe = sanitizeAttachmentFileName(originalName);
  const ext = extname(safe);
  const stem = basename(safe, ext);
  let candidate = safe;
  let n = 1;
  while (existsSync(join(dir, candidate))) {
    candidate = `${stem}-${n}${ext}`;
    n += 1;
  }
  return candidate;
}

// -----------------------------------------------------------------------------
// Workspace file indexer
//
// PLAN §5: the workspace service owns "the filesystem watcher that indexes
// direct file writes". PLAN §7: "Search over notes, memory, and logs via a
// filesystem-watcher-maintained DB index." Index storage goes through the
// FileIndexRepository (persistence layer); path validation happens here
// against the resolved workspace root — lexical checks alone are not
// considered sufficient (symlinks are resolved with realpath).
// -----------------------------------------------------------------------------

const INDEXED_SEGMENTS = new Set(["notes", "memory", "logs"]);

export interface WorkspaceIndexer {
  begin(): void;
  close(): void;
  search(
    query: string,
    botId?: BotId,
  ): Effect.Effect<readonly FileIndexSearchHit[], RepositoryError>;
}

export interface WorkspaceIndexerOptions {
  readonly workspace: BotWorkspace;
  readonly fileIndexRepo: FileIndexRepository;
  /** Observational Memory ↔ ConversationSession mapping (ADR 0005). */
  readonly memoryOrigins?: MemoryOriginRepository;
  readonly activeConversationSessions?: ActiveConversationSessionRegistry;
  readonly onError?: (message: string, cause?: unknown) => void;
}

interface ClassifiedPath {
  readonly relPath: string;
  readonly botId: BotId;
  readonly kind: string;
}

function toPosix(segments: readonly string[]): string {
  return segments.join("/");
}

/** Classify a workspace-root-relative path; undefined when it should not be indexed. */
function classifyRel(segments: readonly string[]): ClassifiedPath | undefined {
  if (segments.length < 3) return undefined; // <botId>/<kind>/<file>
  const botId = segments[0];
  const kind = segments[1];
  if (!botId || !kind || !INDEXED_SEGMENTS.has(kind)) return undefined;
  if (botId === "." || botId === ".." || botId.includes("\\") || botId.includes("\0")) {
    return undefined;
  }
  return { relPath: toPosix(segments), botId: botId as BotId, kind };
}

export function createWorkspaceIndexer(options: WorkspaceIndexerOptions): WorkspaceIndexer {
  const { workspace, fileIndexRepo, memoryOrigins, activeConversationSessions } = options;
  const report = options.onError ?? ((message: string) => console.error(message));
  const rootAbs = resolve(workspace.root);

  let rootReal: string | null = null;
  let watcher: ReturnType<typeof watch> | null = null;

  // Resolve an absolute changed path to a realpath that stays inside the bots
  // root and inside the owning bot's home. Returns undefined when the path
  // escapes (e.g. via symlink) or is otherwise unsafe.
  const safeRealPath = (abs: string): string | undefined => {
    if (rootReal === null) return undefined;
    let real: string;
    try {
      real = realpathSync(abs);
    } catch {
      return undefined;
    }
    if (!(
      real === rootReal ||
      (real.startsWith(rootReal) && real[rootReal.length] === "/") ||
      real.startsWith(rootReal + "/")
    )) {
      return undefined;
    }
    return real;
  };

  const relPosix = (realPath: string): string =>
    relative(rootReal ?? "", realPath)
      .split(/[\\/]/)
      .filter(Boolean)
      .join("/");

  const indexFile = (realFile: string): void => {
    const rel = relPosix(realFile);
    const segments = rel.split("/");
    const classified = classifyRel(segments);
    if (!classified) return;
    try {
      const st = statSync(realFile);
      if (!st.isFile()) return;
      const content = readFileSync(realFile, "utf8");
      const updatedAt = Date.now();
      void Effect.runPromise(
        fileIndexRepo.upsert({
          botId: classified.botId,
          path: rel,
          kind: classified.kind,
          content,
          updatedAt,
        }),
      ).catch((cause: unknown) => report("Failed to upsert file index entry", cause));

      if (classified.kind === "memory" && memoryOrigins && activeConversationSessions) {
        const sessionId = activeConversationSessions.activeSessionForBot(classified.botId);
        const memoryPath = memoryPathFromIndexedPath(classified.botId, rel);
        if (sessionId && memoryPath) {
          void Effect.runPromise(
            memoryOrigins.upsert({
              botId: classified.botId,
              path: memoryPath,
              conversationSessionId: asConversationSessionId(String(sessionId)),
              createdAt: updatedAt,
              updatedAt,
              dreamedAt: null,
            }),
          ).catch((cause: unknown) => report("Failed to upsert memory origin", cause));
        }
      }
    } catch (cause) {
      report("Failed to index workspace file", cause);
    }
  };

  const handleChanged = (relWatched: string): void => {
    if (!rootReal) return;
    const normalized = normalize(relWatched);
    if (normalized === "" || normalized.startsWith("..") || normalized.includes("\0")) return;
    const abs = resolve(rootReal, normalized);
    const real = safeRealPath(abs);
    if (real === undefined) {
      // Does not resolve (deleted, raced, or symlink escaping the root — such
      // lexical paths were never indexed). Drop rows under the lexical path
      // when it is still inside the root: covers deleted files and the entire
      // subtree of deleted directories.
      const lexical = relPosix(resolve(rootReal, normalized));
      const segments = lexical.split("/");
      const classified = classifyRel(segments);
      if (classified) {
        void Effect.runPromise(fileIndexRepo.removeUnderPrefix(classified.botId, lexical)).catch(
          (cause: unknown) => report("Failed to prune file index", cause),
        );
        if (classified.kind === "memory" && memoryOrigins) {
          const memoryPath = memoryPathFromIndexedPath(classified.botId, lexical);
          if (memoryPath) {
            void Effect.runPromise(memoryOrigins.remove(classified.botId, memoryPath)).catch(
              (cause: unknown) => report("Failed to remove memory origin", cause),
            );
          }
        }
      }
      return;
    }
    try {
      const st = statSync(real);
      if (st.isDirectory()) {
        // Directory touch/create events often report the directory itself;
        // index the files directly inside it.
        for (const entry of readdirSync(real, { withFileTypes: true })) {
          if (entry.isFile()) indexFile(join(real, entry.name));
        }
        return;
      }
      if (!st.isFile()) return;
      indexFile(real);
    } catch {
      // ignore races between watcher events and filesystem state
    }
  };

  /** Initial scan: index files that already exist on disk before watching. */
  const scanExisting = (): void => {
    if (rootReal === null) return;
    const walk = (absDir: string): void => {
      let entries: Dirent[];
      try {
        entries = readdirSync(absDir, { withFileTypes: true });
      } catch (cause) {
        report("Failed to list workspace directory for indexing", cause);
        return;
      }
      for (const entry of entries) {
        const abs = join(absDir, entry.name);
        if (entry.isSymbolicLink()) {
          const real = safeRealPath(abs);
          if (real === undefined) continue; // symlink escaping the root
          try {
            if (statSync(real).isDirectory()) walk(real);
            else indexFile(real);
          } catch {
            // ignore
          }
          continue;
        }
        if (entry.isDirectory()) {
          walk(abs);
        } else if (entry.isFile()) {
          indexFile(abs);
        }
      }
    };
    walk(rootReal);
  };

  return {
    begin: (): void => {
      try {
        mkdirSync(rootAbs, { recursive: true });
      } catch (cause) {
        report("Failed to create bots root", cause);
        return;
      }
      try {
        rootReal = realpathSync(rootAbs);
      } catch (cause) {
        report("Failed to resolve bots root", cause);
        return;
      }
      scanExisting();
      try {
        watcher = watch(rootAbs, { recursive: true }, (_event, filename) => {
          if (!filename) return;
          try {
            handleChanged(String(filename));
          } catch (cause) {
            report("File watcher handler failed", cause);
          }
        });
      } catch (cause) {
        report("Failed to start workspace watcher", cause);
      }
    },
    close: (): void => {
      try {
        watcher?.close();
      } catch (cause) {
        report("Failed to close workspace watcher", cause);
      }
      watcher = null;
    },
    search: (query: string, botId?: BotId) => fileIndexRepo.search(query, botId),
  };
}
