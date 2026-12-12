import { app, BrowserWindow, ipcMain, session } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { Effect, Layer } from "effect";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import {
  openDatabase,
  migrate,
  createSqliteBotRepository,
  createSqliteRunRepository,
  createSqliteConversationRepository,
  createSqliteMessageRepository,
  createSqliteConversationSessionRepository,
  createSqliteFileIndexRepository,
  createSqliteMemoryOriginRepository,
  createSqliteTaskRepository,
  createSqliteScheduleRepository,
  createSqliteActivityRepository,
  createSqliteSettingsRepository,
} from "@bebots/persistence";
import {
  ActiveConversationSessionRegistry,
  AppSettingsService,
  AttachmentService,
  BotService,
  BotDeletionService,
  RunService,
  ConversationService,
  ConversationSessionService,
  ConversationRunCoordinator,
  ConversationCredentialStore,
  TaskService,
  ScheduleService,
  ActivityService,
  LiveEventBus,
  createFsDreamingTranscriptWriter,
  resolveDreamingPrompt,
  withLiveActivityPublishing,
  withLiveConversationPublishing,
  withLiveMessagePublishing,
  withLiveRunPublishing,
  withLiveSchedulePublishing,
} from "@bebots/application";
import type { AgentRuntime } from "@bebots/application";
import type { ConversationReplyRecorder } from "@bebots/application";
import type { BotId, RunStatus, TaskStatus, ScheduleId } from "@bebots/domain";
import { asBotId, asRunId } from "@bebots/domain";
import { OpenCodeRuntime } from "@bebots/runtime-opencode";
import { makeRoutes } from "@bebots/api/server";
import { createNodeBotWorkspace, createWorkspaceIndexer } from "./workspace";
import type { WorkspaceIndexer } from "./workspace";
import { HttpRouter, HttpServer } from "effect/http";
import { createMcpServer } from "./mcp";
import { setConversationCredentialStore } from "./mcp-credentials-bridge";

const isDev = !app.isPackaged;

const headless =
  process.argv.includes("--headless") ||
  process.env.BEBOTS_HEADLESS === "1" ||
  process.env.BEBOTS_HEADLESS === "true";

if (isDev) {
  app.commandLine?.appendSwitch("no-sandbox");
  app.commandLine?.appendSwitch("disable-gpu");
  app.commandLine?.appendSwitch("disable-software-rasterizer");
}

let closeDb: (() => void) | null = null;
let closeServer: (() => void) | null = null;
let runtimeInstance: (AgentRuntime & { close(): void }) | null = null;
let indexerInstance: WorkspaceIndexer | null = null;
let sessionSweepInterval: ReturnType<typeof setInterval> | null = null;
let credentialReapInterval: ReturnType<typeof setInterval> | null = null;
let scheduleTickInterval: ReturnType<typeof setInterval> | null = null;
let apiEndpoint: { url: string; token: string } | null = null;
let apiPort: number | null = null;
let mcpHandle: { handleRequest: (req: Request) => Promise<Response> } | null = null;

// Pretty-prints a JSON body for --show-mcp-logs; returns raw text if not JSON,
// truncated to MAX_MCP_LOG_BYTES either way so huge payloads can't flood logs.
const MAX_MCP_LOG_BYTES = 8_000;
function formatMcpJson(text: string): string {
  let out: string;
  try {
    out = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    out = text;
  }
  if (out.length > MAX_MCP_LOG_BYTES) {
    out = `${out.slice(0, MAX_MCP_LOG_BYTES)}… (${out.length - MAX_MCP_LOG_BYTES} bytes truncated)`;
  }
  return out || "(empty)";
}

function incomingHeadersToRecord(headers: IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") out[key] = value;
    else if (Array.isArray(value) && value[0] !== undefined) out[key] = value.join(", ");
  }
  return out;
}

/** Pipe a Fetch Response to Node's ServerResponse, streaming bodies (SSE). */
async function writeWebResponse(
  _req: IncomingMessage,
  res: ServerResponse,
  response: Response,
  options?: {
    readonly logBody?: (status: number, body: Buffer) => void;
  },
): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === "transfer-encoding") return;
    res.setHeader(key, value);
  });

  if (!response.body) {
    options?.logBody?.(response.status, Buffer.alloc(0));
    res.end();
    return;
  }

  const contentType = response.headers.get("content-type") ?? "";
  const isEventStream = contentType.includes("text/event-stream");

  // Buffered JSON/MCP responses keep the previous arrayBuffer path (Effect's
  // web body does not always signal done when re-piped through node:http).
  if (!isEventStream || options?.logBody) {
    const ab = await response.arrayBuffer();
    const buf = Buffer.from(ab);
    options?.logBody?.(response.status, buf);
    res.end(buf);
    return;
  }

  // SSE: flush headers before the first event so the client can connect while
  // the stream stays open, then pipe chunks as they arrive.
  res.flushHeaders();

  const reader = response.body.getReader();
  // Listen on the response, not the request: IncomingMessage "close" fires when
  // the request body ends (normal for GET), which would cancel the SSE stream
  // before any events are published.
  const onClose = () => {
    void reader.cancel().catch(() => undefined);
  };
  res.on("close", onClose);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (res.writableEnded || res.destroyed) {
        await reader.cancel().catch(() => undefined);
        break;
      }
      const chunk = Buffer.from(value);
      if (!res.write(chunk)) {
        await new Promise<void>((resolve) => res.once("drain", resolve));
      }
    }
  } finally {
    res.off("close", onClose);
    if (!res.writableEnded) res.end();
  }
}

/** Scheduler tick cadence; overridable via `BEBOTS_SCHEDULE_TICK_MS` (tests). */
function scheduleTickMs(): number {
  const raw = Number(process.env.BEBOTS_SCHEDULE_TICK_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 30_000;
}

/** Run an Effect task but never let a background routine take the app down. */
function runLogged(effect: Effect.Effect<unknown, unknown>): void {
  Effect.runPromise(effect).catch((cause) =>
    console.error("Background task failed", cause instanceof Error ? cause.message : cause),
  );
}

async function setupBotService(): Promise<void> {
  if (typeof app.getPath !== "function") return;
  const userData = app.getPath("userData");
  const db = await openDatabase(join(userData, "app.sqlite"));
  migrate(db);
  const repo = createSqliteBotRepository(db);
  const rawRunRepo = createSqliteRunRepository(db);
  // Reconcile stale running runs from previous crash/restart.
  const stale = await Effect.runPromise(rawRunRepo.findAll({ status: "running" }));
  for (const r of stale) {
    await Effect.runPromise(
      rawRunRepo.update({
        ...r,
        status: "failed",
        error: "Application restarted during run",
        endedAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
  }
  // Runs persisted as queued but never started (crash between enqueue and
  // launch) get the same reconciliation; their schedule occurrences then
  // resolve through the scheduler's stale-occurrence recovery.
  const staleQueued = await Effect.runPromise(rawRunRepo.findAll({ status: "queued" }));
  for (const r of staleQueued) {
    await Effect.runPromise(
      rawRunRepo.update({
        ...r,
        status: "failed",
        error: "Application restarted before the run started",
        endedAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
  }
  const liveEvents = new LiveEventBus();
  const runRepo = withLiveRunPublishing(rawRunRepo, liveEvents);
  const workspace = createNodeBotWorkspace({ root: userData });
  const settingsRepo = createSqliteSettingsRepository(db);
  const settingsService = new AppSettingsService(settingsRepo);

  const conversationRepo = withLiveConversationPublishing(
    createSqliteConversationRepository(db),
    liveEvents,
  );
  const messageRepo = withLiveMessagePublishing(createSqliteMessageRepository(db), liveEvents);
  const conversationSessionRepo = createSqliteConversationSessionRepository(db);
  const fileIndexRepo = createSqliteFileIndexRepository(db);
  const memoryOriginRepo = createSqliteMemoryOriginRepository(db);
  const activeConversationSessions = new ActiveConversationSessionRegistry();
  const taskRepo = createSqliteTaskRepository(db);
  const activityRepo = withLiveActivityPublishing(createSqliteActivityRepository(db), liveEvents);

  const conversationService = new ConversationService({
    conversationRepo,
    messageRepo,
    sessionRepo: conversationSessionRepo,
    clock: { now: () => Date.now() },
    ids: { generate: () => randomUUID() },
  });
  const conversationSessionService = new ConversationSessionService({
    sessionRepo: conversationSessionRepo,
    clock: { now: () => Date.now() },
    ids: { generate: () => randomUUID() },
  });

  // PLAN §5: the workspace service owns the filesystem watcher that indexes
  // direct writes; index storage lives in the file_index repository.
  // ADR 0005: Memory file changes attribute to the Bot's active ConversationSession.
  const indexer = createWorkspaceIndexer({
    workspace,
    fileIndexRepo,
    memoryOrigins: memoryOriginRepo,
    activeConversationSessions,
  });
  indexerInstance = indexer;
  indexer.begin();

  const service = new BotService({
    repo,
    workspace,
    clock: { now: () => Date.now() },
    ids: { generate: () => randomUUID() },
  });
  const extraLogs =
    process.argv.includes("--show-extra-logs") ||
    process.env.SHOW_EXTRA_LOGS === "1" ||
    process.env.SHOW_EXTRA_LOGS === "true";
  const showMcpLogs =
    process.argv.includes("--show-mcp-logs") ||
    process.env.SHOW_MCP_LOGS === "1" ||
    process.env.SHOW_MCP_LOGS === "true";
  const showSchedulingLogs =
    process.argv.includes("--show-scheduling-logs") ||
    process.env.SHOW_SCHEDULING_LOGS === "1" ||
    process.env.SHOW_SCHEDULING_LOGS === "true";
  const runtime = new OpenCodeRuntime({ extraLogs });
  runtimeInstance = runtime;
  const conversationCredentials = new ConversationCredentialStore({
    clock: { now: () => Date.now() },
  });
  setConversationCredentialStore(conversationCredentials);
  // Run finalization posts completed conversation runs into the thread as bot
  // replies through the coordinator (declared just below) — PLAN §12 M3:
  // regardless of which path started the run. The annotated closures resolve
  // the coordinator after construction, so the two services can reference
  // each other without a mutable setter.
  const conversationReplyRecorder: ConversationReplyRecorder = {
    recordBotReply: (conversationId, botId, content) =>
      conversationCoordinator.recordBotReply(conversationId, botId, content),
    recordSystemMarker: (conversationId, content) =>
      conversationCoordinator.recordSystemMarker(conversationId, content),
  };
  const runService = new RunService({
    runRepo,
    botRepo: repo,
    workspace,
    runtime,
    clock: { now: () => Date.now() },
    ids: { generate: () => randomUUID() },
    // PLAN §6.4: resume the stored conversation session by default; rotate it
    // transparently on expiry/failure.
    conversationSessions: conversationSessionService,
    conversationMessages: conversationReplyRecorder,
    // Bot model override → app default model resolution (settings v14).
    settings: settingsService,
    conversationCredentials,
    mcpServerUrl: () => (apiEndpoint ? `${apiEndpoint.url}/mcp` : undefined),
    activeConversationSessions,
  });
  // Completes the reply loop: human messages in a bot conversation trigger a
  // run for a participant bot, resuming the stored session.
  const attachmentService = new AttachmentService({
    workspace,
    conversationService,
    botRepo: repo,
  });
  const conversationCoordinator = new ConversationRunCoordinator({
    conversationService,
    runService,
    botRepo: repo,
    attachmentService,
    onConversationDeleted: (conversationId, participants) =>
      Effect.sync(() => {
        conversationCredentials.revokeConversation(conversationId);
        const remove = runtime.removeBebotsMcpForConversation?.bind(runtime);
        if (!remove) return;
        for (const participant of participants) {
          if (participant === "human") continue;
          void remove(workspace.homePath(asBotId(participant)), conversationId).catch(
            () => undefined,
          );
        }
      }),
  });
  const taskService = new TaskService({
    taskRepo,
    botRepo: repo,
    runService,
    clock: { now: () => Date.now() },
    ids: { generate: () => randomUUID() },
  });
  runService.setTaskResults(taskService);

  // Durable schedules (PLAN §9): the scheduler owns due-occurrence recording
  // and durable run enqueueing; runs carry trigger type "schedule" and are
  // attributed back to their occurrence via the run-result hook.
  const scheduleRepo = withLiveSchedulePublishing(createSqliteScheduleRepository(db), liveEvents);
  const dreamingTranscripts = createFsDreamingTranscriptWriter({
    workspace,
    writeFile: (absolutePath, content) => {
      writeFileSync(absolutePath, content, "utf8");
    },
    mkdirp: (absoluteDir) => {
      mkdirSync(absoluteDir, { recursive: true });
    },
    dirname,
    join,
  });
  const scheduleService = new ScheduleService({
    scheduleRepo,
    botRepo: repo,
    runService,
    workspace,
    // A scheduled run is a conversation between the bot and the user:
    // schedules without an explicit conversation get their own dedicated
    // thread with the human; the bot's result is posted there as a reply.
    threads: conversationService,
    activity: activityRepo,
    clock: { now: () => Date.now() },
    ids: { generate: () => randomUUID() },
    // Debug logging for schedule creation and scheduler runs (--show-scheduling-logs).
    showSchedulingLogs,
    resolveDreamingPrompt: (botId, storedPrompt) =>
      resolveDreamingPrompt(
        {
          memoryOrigins: memoryOriginRepo,
          sessions: conversationSessionRepo,
          messages: {
            listMessages: (conversationId) => conversationService.listMessages(conversationId),
          },
          transcripts: dreamingTranscripts,
        },
        botId,
        storedPrompt,
      ),
    markDreamedMemory: (botId, paths, dreamedAt) =>
      memoryOriginRepo.markDreamed(asBotId(botId), paths, dreamedAt),
  });
  runService.setScheduleResults(scheduleService);

  // Bot deletion orchestrates every store a bot owns (runs, schedules,
  // sessions, tasks, file index, workspace home, conversations) — see
  // BotDeletionService for the ordering invariants.
  const botDeletionService = new BotDeletionService({
    botRepo: repo,
    conversationRepo,
    runRepo,
    sessionRepo: conversationSessionRepo,
    taskRepo,
    fileIndex: fileIndexRepo,
    memoryOrigins: memoryOriginRepo,
    activity: activityRepo,
    workspace,
    runService,
    scheduleService,
    coordinator: conversationCoordinator,
    clock: { now: () => Date.now() },
    ids: { generate: () => randomUUID() },
  });

  // Remote MCP server (Approach B): in-process, exposed over HTTP at /mcp.
  const mcp = await createMcpServer({
    botRepo: repo,
    conversationCoordinator,
    conversationService,
    attachmentService,
    runService,
    taskService,
    scheduleService,
    credentials: conversationCredentials,
    onCredentialRotated: async ({ conversationId, botId, credential }) => {
      if (!apiEndpoint) return;
      await runtime.registerBebotsMcp({
        directory: workspace.homePath(asBotId(botId)),
        conversationId,
        serverUrl: `${apiEndpoint.url}/mcp`,
        credential,
        botId,
      });
    },
  });
  mcpHandle = mcp;
  const activityService = new ActivityService({
    activityRepo,
    clock: { now: () => Date.now() },
    ids: { generate: () => randomUUID() },
  });

  // Helpers to register the remote MCP server in a bot's home directory and
  // inject a protocol block into its AGENTS.md.
  const fsMod = await import("node:fs");
  const pathMod = await import("node:path");
  const protocolBlock = (botId: string, bots: { id: string; name: string; status: string }[]) => {
    const roster = bots
      .filter((b) => b.id !== botId && b.status === "active")
      .map((b) => `- ${b.id} (${b.name})`)
      .join("\n");
    return [
      "",
      "",
      "<!-- bebots-protocol -->",
      `You are bot ${botId}. You can communicate with other bots using the bebots MCP tools:`,
      "- list_bots: see all bots",
      "- send_file_to_user(path): copy a file from your home into this conversation for the user to download (path is relative to your home, e.g. ./report.pdf); lands in ./sentFiles/<conversationId>/",
      "- send_message(target_bot_id, content): send a message to another bot; returns the bot's reply result. Messages you send to the same bot while working on your task are delivered to the bot's same thread and session, so you can have a multi-turn exchange; the linkage ends once you reply to the user",
      "- create_task(assignee, description): delegate work to another bot",
      "- schedule_run(prompt, every_minutes | at | cron, bot_id?, conversation_id?): schedule a bot run to fire later (while the app is running); the prompt is passed to a session at the trigger time. Each schedule gets its own thread with the user — when it fires, the run happens in that conversation and your result is posted there as your reply (the user can respond in the thread); pass conversation_id to post into an existing thread instead. Use list_schedules/cancel_schedule(schedule_id) to manage your schedules",
      "Memory: durable facts you need to remember later go under ./memory/ (you own the file layout). Longer topic writeups may go under ./notes/. Memory is not injected into your context automatically — read ./memory/ when you need it.",
      "Other bots:",
      roster || "(none)",
      "You may also include @botId in a reply to route a message.",
      "<!-- /bebots-protocol -->",
    ].join("\n");
  };
  const writeBotMcpConfig = async (botId: string) => {
    const home = workspace.homePath(asBotId(botId));
    fsMod.mkdirSync(home, { recursive: true });
    const cfg = { mcp: { servers: {} as Record<string, never> } };
    fsMod.writeFileSync(pathMod.join(home, "opencode.json"), JSON.stringify(cfg, null, 2), "utf8");
  };
  const injectProtocol = async (botId: string) => {
    const home = workspace.homePath(asBotId(botId));
    const agentsPath = pathMod.join(home, "AGENTS.md");
    let persona = "";
    try {
      persona = fsMod.readFileSync(agentsPath, "utf8");
    } catch {
      persona = "";
    }
    // Strip any previous protocol block (including the corrupted variant
    // written by the pre-fix join("\\n"), which embedded literal "\n" text).
    persona = persona.replace(/\n\n<!-- bebots-protocol -->[\s\S]*?<!-- \/bebots-protocol -->/, "");
    persona = persona.replace(
      /\\n\\n<!-- bebots-protocol -->[\s\S]*?<!-- \/bebots-protocol -->/,
      "",
    );
    const bots = await Effect.runPromise(service.listBots(false));
    const block = protocolBlock(
      botId,
      bots.map((b) => ({ id: String(b.id), name: b.name, status: b.status })),
    );
    fsMod.writeFileSync(agentsPath, persona + block, "utf8");
  };
  const ensureBotSetup = async (botId: string) => {
    await writeBotMcpConfig(botId);
    await injectProtocol(botId);
    await Effect.runPromise(scheduleService.ensureDreamingSchedule(botId));
  };

  closeDb = () => db.close();

  // PLAN §5: sessions expire after 30 days of inactivity — sweep at startup
  // and then hourly while the app runs.
  runLogged(conversationSessionService.expireStaleSessions());
  sessionSweepInterval = setInterval(
    () => {
      runLogged(conversationSessionService.expireStaleSessions());
    },
    60 * 60 * 1000,
  );

  const reapExpiredConversationCredentials = () => {
    const removed = conversationCredentials.reapExpired();
    const seen = new Set<string>();
    for (const binding of removed) {
      const key = `${binding.conversationId}\0${binding.botId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (conversationCredentials.hasLive(binding.conversationId, binding.botId)) continue;
      const remove = runtime.removeBebotsMcpForConversation?.bind(runtime);
      if (!remove) continue;
      void remove(workspace.homePath(asBotId(binding.botId)), binding.conversationId).catch(
        () => undefined,
      );
    }
  };
  credentialReapInterval = setInterval(reapExpiredConversationCredentials, 60 * 60 * 1000);

  // PLAN §9: durable scheduling — recover stale occurrences and fire due
  // schedules at startup, then tick every 30s while the app runs. Schedules
  // execute only while the application is running (MVP default).
  await Effect.runPromise(scheduleService.tick()).catch((error) =>
    console.error("Initial schedule tick failed", error instanceof Error ? error.message : error),
  );
  scheduleTickInterval = setInterval(() => {
    runLogged(scheduleService.tick());
  }, scheduleTickMs());

  // Token
  const tokenPath = join(userData, "api-token.txt");
  let token: string;
  const fs = await import("node:fs");
  if (fs.existsSync(tokenPath)) {
    token = fs.readFileSync(tokenPath, "utf8").trim();
  } else {
    token = randomUUID();
    fs.writeFileSync(tokenPath, token, "utf8");
  }

  // IPC handlers
  ipcMain.handle("bebots:bots:list", async (_event, includeArchived?: boolean) => {
    const bots = await Effect.runPromise(service.listBots(includeArchived ?? false));
    return bots.map((b) => ({ ...b, homePath: workspace.homePath(b.id) }));
  });
  ipcMain.handle("bebots:bots:get", async (_event, id: string) => {
    const bot = await Effect.runPromise(service.getBot(id as BotId));
    return bot ? { ...bot, homePath: workspace.homePath(bot.id) } : null;
  });
  ipcMain.handle("bebots:bots:create", async (_event, input) => {
    const bot = await Effect.runPromise(service.createBot(input));
    await ensureBotSetup(String(bot.id));
    return bot;
  });
  ipcMain.handle("bebots:bots:update", async (_event, id: string, input) => {
    const bot = await Effect.runPromise(service.updateBot(id as BotId, input));
    await ensureBotSetup(String(bot.id));
    return bot;
  });
  ipcMain.handle("bebots:bots:archive", async (_event, id: string) => {
    return Effect.runPromise(service.archiveBot(id as BotId));
  });
  ipcMain.handle("bebots:workspace:root", async () => {
    return workspace.root;
  });
  // Local HTTP API coordinates for the renderer (Electron-specific need;
  // renderer calls the same API as external clients, no IPC business path).
  ipcMain.handle("bebots:api:endpoint", () => apiEndpoint);

  // Tasks (IPC mirrors of the HTTP API; business logic stays in services).
  ipcMain.handle(
    "bebots:tasks:list",
    async (
      _event,
      options?: { requester?: string; assignee?: string; status?: TaskStatus; limit?: number },
    ) => {
      return Effect.runPromise(taskService.listTasks(options ?? {}));
    },
  );
  ipcMain.handle("bebots:tasks:get", async (_event, id: string) => {
    return Effect.runPromise(taskService.getTask(id));
  });
  ipcMain.handle("bebots:tasks:create", async (_event, input) => {
    return Effect.runPromise(taskService.createTask(input));
  });
  ipcMain.handle("bebots:tasks:assign", async (_event, id: string) => {
    return Effect.runPromise(taskService.assignTask(id));
  });
  ipcMain.handle("bebots:tasks:cancel", async (_event, id: string) => {
    return Effect.runPromise(taskService.cancelTask(id));
  });
  ipcMain.handle("bebots:tasks:delegate", async (_event, input) => {
    return Effect.runPromise(taskService.delegate(input));
  });

  // Schedules (IPC mirrors of the HTTP API; business logic stays in services).
  ipcMain.handle(
    "bebots:schedules:list",
    async (_event, options?: { botId?: string; createdBy?: string; limit?: number }) => {
      return Effect.runPromise(scheduleService.listSchedules(options));
    },
  );
  ipcMain.handle("bebots:schedules:get", async (_event, id: string) => {
    return Effect.runPromise(scheduleService.getSchedule(id as ScheduleId));
  });
  ipcMain.handle(
    "bebots:schedules:create",
    async (
      _event,
      input: {
        botId: string;
        prompt: string;
        trigger: unknown;
        enabled?: boolean;
        conversationId?: string | null;
        createdBy?: string | null;
      },
    ) => {
      return Effect.runPromise(
        scheduleService.createSchedule({
          botId: input.botId,
          prompt: input.prompt,
          trigger: input.trigger,
          ...(input.enabled !== undefined && { enabled: input.enabled }),
          ...(input.conversationId !== undefined && { conversationId: input.conversationId }),
          ...(input.createdBy !== undefined && { createdBy: input.createdBy }),
        }),
      );
    },
  );
  ipcMain.handle("bebots:schedules:update", async (_event, id: string, patch) => {
    return Effect.runPromise(scheduleService.updateSchedule(id, patch));
  });
  ipcMain.handle("bebots:schedules:delete", async (_event, id: string) => {
    return Effect.runPromise(scheduleService.deleteSchedule(id));
  });
  ipcMain.handle("bebots:schedules:history", async (_event, id: string, limit?: number) => {
    return Effect.runPromise(scheduleService.listHistory(id, limit));
  });

  ipcMain.handle(
    "bebots:runs:start",
    async (
      _event,
      input: { botId: string; prompt: string; timeoutMs?: number; sessionId?: string },
    ) => {
      const run = await Effect.runPromise(
        runService.startRun({
          botId: asBotId(input.botId),
          prompt: input.prompt,
          ...(input.timeoutMs !== undefined && { timeoutMs: input.timeoutMs }),
          ...(input.sessionId !== undefined && { sessionId: input.sessionId }),
          triggerType: "manual",
        }),
      );
      return run;
    },
  );
  ipcMain.handle("bebots:runs:get", async (_event, id: string) => {
    return Effect.runPromise(runService.getRun(asRunId(id)));
  });
  ipcMain.handle(
    "bebots:runs:list",
    async (_event, options?: { botId?: string; status?: RunStatus; limit?: number }) => {
      return Effect.runPromise(
        runService.listRuns({
          ...(options?.botId !== undefined && { botId: asBotId(options.botId) }),
          ...(options?.status !== undefined && { status: options.status }),
          ...(options?.limit !== undefined && { limit: options.limit }),
        }),
      );
    },
  );
  ipcMain.handle("bebots:runs:cancel", async (_event, id: string) => {
    return Effect.runPromise(runService.cancelRun(asRunId(id as string)));
  });
  ipcMain.handle("bebots:runs:events", async (_event, id: string) => {
    return Effect.runPromise(runService.getRunEvents(asRunId(id as string)));
  });
  ipcMain.handle("bebots:runs:await", async (_event, id: string, timeoutMs?: number) => {
    return Effect.runPromise(
      runService.awaitRun(asRunId(id as string), timeoutMs as number | undefined),
    );
  });
  ipcMain.handle("bebots:runs:getInput", async (_event, id: string) => {
    return Effect.runPromise(runService.getInput(asRunId(id as string)));
  });
  ipcMain.handle(
    "bebots:runs:replyInput",
    async (_event, id: string, answers: Record<string, string | number | boolean | string[]>) => {
      return Effect.runPromise(runService.replyToInput(asRunId(id as string), answers));
    },
  );
  ipcMain.handle("bebots:runs:dismissInput", async (_event, id: string) => {
    return Effect.runPromise(runService.dismissInput(asRunId(id as string)));
  });

  // HTTP server
  const routes = makeRoutes({
    botService: service,
    botDeletion: botDeletionService,
    runService,
    conversationService,
    conversationSessionService,
    conversationCoordinator,
    attachmentService,
    taskService,
    scheduleService,
    activityService,
    liveEvents,
    settingsService,
    token,
    runtime: runtimeInstance,
    indexer: indexerInstance,
    ensureBotSetup,
  });
  const webHandler = HttpRouter.toWebHandler(
    routes.pipe(
      Layer.provideMerge(NodeFileSystem.layer),
      Layer.provideMerge(HttpServer.layerServices),
    ),
  );

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
      const pathname = url.pathname;

      // CORS: frozen parity, except the allow-list now admits the tracing
      // headers Effect's HttpApiClient adds to every request (traceparent,
      // tracestate, b3) — without them the browser rejects the preflight of
      // every renderer-originated call (threads/models/settings never load).
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Authorization, Content-Type, Last-Event-ID, traceparent, tracestate, b3",
      );
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      if (pathname !== "/mcp") {
        const auth = req.headers.authorization;
        if (auth && auth !== `Bearer ${token}` && auth !== token) {
          res.statusCode = 401;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: "Unauthorized" }));
          return;
        }
      }

      // /mcp passthrough (out of scope for Effect HttpApi).
      if (pathname === "/mcp") {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        const buf = Buffer.concat(chunks);
        if (showMcpLogs) {
          const botId = req.headers["x-bebots-bot-id"];
          const headerBotId = Array.isArray(botId) ? botId[0] : botId;
          console.log(`[mcp] --> ${req.method} ${pathname} caller-bot=${headerBotId ?? "-"}`);
          console.log(`[mcp] request: ${formatMcpJson(buf.toString("utf8"))}`);
        }
        const request = new Request(`http://${req.headers.host ?? "127.0.0.1"}${req.url}`, {
          method: req.method ?? "POST",
          headers: incomingHeadersToRecord(req.headers),
          ...(buf.length > 0 && req.method !== "GET" && req.method !== "HEAD" ? { body: buf } : {}),
        });
        const response = await mcpHandle!.handleRequest(request);
        await writeWebResponse(
          req,
          res,
          response,
          showMcpLogs
            ? {
                logBody: (status, body) => {
                  console.log(`[mcp] <-- ${status} ${pathname}`);
                  console.log(`[mcp] response: ${formatMcpJson(body.toString("utf8"))}`);
                },
              }
            : undefined,
        );
        return;
      }

      // Delegate everything else to the Effect web handler.
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const buf = Buffer.concat(chunks);
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      let bodyBuf = buf;
      const reqHeaders = incomingHeadersToRecord(req.headers);
      const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
      const isMultipart = contentType.includes("multipart/form-data");
      if (hasBody && !isMultipart) {
        reqHeaders["content-type"] = "application/json";
        if (buf.length === 0) {
          bodyBuf = Buffer.from("{}", "utf8");
        }
      }
      const request = new Request(`http://${req.headers.host ?? "127.0.0.1"}${req.url}`, {
        method: req.method ?? "GET",
        headers: reqHeaders,
        ...(hasBody ? { body: bodyBuf } : {}),
      });
      const response = await webHandler.handler(request);
      await writeWebResponse(req, res, response);
    } catch (e) {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  closeServer = () => server.close();
  apiPort = port;
  apiEndpoint = { url: `http://127.0.0.1:${port}`, token };
  fs.writeFileSync(join(userData, "api-port.txt"), String(port), "utf8");

  // Configure existing bots now that apiEndpoint is known.
  const existingBots = await Effect.runPromise(service.listBots(false));
  for (const b of existingBots) {
    await ensureBotSetup(String(b.id));
    try {
      await runtime.stripBebotsMcp(workspace.homePath(b.id));
    } catch {
      /* OpenCode may be unavailable in some test fakes */
    }
  }
}

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.on("ready-to-show", () => {
    mainWindow.show();
  });

  if (isDev && process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(join(import.meta.dirname, "../renderer/index.html"));
  }
}

app
  .whenReady()
  .then(async () => {
    if (!headless) {
      session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
        // The renderer talks to the local HTTP API on this concrete origin
        // (narrowed from a blanket host allowance; see issue #13 for further
        // CSP tightening).
        const apiOrigin = apiPort !== null ? ` http://127.0.0.1:${apiPort}` : "";
        const csp = isDev
          ? `default-src 'self' 'unsafe-inline' 'unsafe-eval' http://localhost:*${apiOrigin} ws://localhost:* data:; img-src 'self' data:; font-src 'self' data:`
          : `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'${apiOrigin}; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`;
        callback({
          responseHeaders: {
            ...details.responseHeaders,
            "Content-Security-Policy": [csp],
          },
        });
      });
    }

    await setupBotService();

    if (headless) {
      console.log(
        `[bebots] headless server listening on http://127.0.0.1:${apiPort} (token in api-token.txt)`,
      );
      const shutdown = () => {
        app.quit();
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    } else {
      createWindow();

      app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          createWindow();
        }
      });
    }
  })
  .catch((error) => {
    console.error("Failed to initialize app", error);
    app.quit();
  });

app.on("window-all-closed", () => {
  if (headless) return;
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  closeServer?.();
  runtimeInstance?.close();
  indexerInstance?.close();
  if (sessionSweepInterval !== null) {
    clearInterval(sessionSweepInterval);
    sessionSweepInterval = null;
  }
  if (credentialReapInterval !== null) {
    clearInterval(credentialReapInterval);
    credentialReapInterval = null;
  }
  if (scheduleTickInterval !== null) {
    clearInterval(scheduleTickInterval);
    scheduleTickInterval = null;
  }
  closeDb?.();
});
