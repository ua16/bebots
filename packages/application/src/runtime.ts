import { Effect, Stream } from "effect";
import type { BotId, Form, FormAnswers, FormId, ModelRef } from "@bebots/domain";

/**
 * Capability flags a runtime may or may not support. Differences between
 * adapters must be represented explicitly rather than assumed.
 */
export interface RuntimeCapabilities {
  readonly streaming: boolean;
  readonly resumableSessions: boolean;
  readonly cancellation: boolean;
  /** Provider can raise structured forms mid-run (OpenCode question tool, etc.). */
  readonly structuredForms?: boolean;
}

export interface RuntimeError {
  readonly _tag: "RuntimeError";
  readonly message: string;
  readonly cause?: unknown;
}

/**
 * Per-run OpenCode MCP binding: register `bebots-<conversationId>` with a
 * Conversation credential and allowlist it on the session (ADR 0003).
 */
export interface RunMcpSetup {
  readonly conversationId: string;
  readonly serverUrl: string;
  readonly credential: string;
}

export interface RunRequest {
  readonly botId: BotId;
  readonly workingDirectory: string;
  readonly prompt: string;
  readonly sessionId?: string;
  readonly timeoutMs: number;
  /** Model override (bot's model or the app default) the run should use. */
  readonly model?: ModelRef;
  /** When set, the runtime registers/allowlists the Conversation MCP server. */
  readonly mcp?: RunMcpSetup;
}

export interface RunHandle {
  readonly runId: string;
  readonly sessionId?: string;
}

export type RuntimeEvent =
  | { readonly _tag: "started"; readonly at: Date }
  | { readonly _tag: "progress"; readonly message: string }
  | { readonly _tag: "output"; readonly chunk: string }
  | {
      readonly _tag: "user_input_requested";
      readonly formId: FormId;
      readonly at: Date;
    }
  | {
      readonly _tag: "user_input_resolved";
      readonly formId: FormId;
      readonly outcome: "answered" | "dismissed" | "expired" | "unsupported";
      readonly at: Date;
    }
  | { readonly _tag: "completed"; readonly summary: string }
  | { readonly _tag: "failed"; readonly error: RuntimeError };

export interface RunResult {
  readonly exitCode: number;
  readonly summary: string;
  readonly sessionId?: string;
}

/** Slimmed-down model info for pickers; mirrors OpenCode's `GET /api/model`. */
export interface RuntimeModelInfo {
  readonly providerID: string;
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly status?: "alpha" | "beta" | "deprecated" | "active";
}

/**
 * Stable internal runtime adapter contract. All adapters must implement
 * this interface; lifecycle tests are shared across adapters.
 */
export interface AgentRuntime {
  readonly id: string;
  readonly capabilities: RuntimeCapabilities;

  startRun(request: RunRequest): Effect.Effect<RunHandle, RuntimeError>;

  cancelRun(handle: RunHandle): Effect.Effect<void, RuntimeError>;

  streamEvents(handle: RunHandle): Stream.Stream<RuntimeEvent, RuntimeError>;

  getResult(handle: RunHandle): Effect.Effect<RunResult, RuntimeError>;

  /**
   * Models the runtime can run (for pickers and validation). Optional —
   * runtimes without a model catalog may omit it.
   */
  listModels?(): Effect.Effect<readonly RuntimeModelInfo[], RuntimeError>;

  getForm?(handle: RunHandle, formId: FormId): Effect.Effect<Form, RuntimeError>;

  replyToForm?(
    handle: RunHandle,
    formId: FormId,
    answers: FormAnswers,
  ): Effect.Effect<void, RuntimeError>;

  dismissForm?(handle: RunHandle, formId: FormId): Effect.Effect<void, RuntimeError>;
}
