import { spawn } from "node:child_process";
import { Effect } from "effect";
import {
  SCHEDULE_CONDITION_ERROR_MAX_CHARS,
  SCHEDULE_CONDITION_TIMEOUT_MS,
} from "@bebots/domain";

export interface ScheduleConditionEvalResult {
  readonly exitCode: number | null;
  readonly error: string | null;
}

export type ScheduleConditionRunner = (input: {
  readonly command: string;
  readonly cwd: string;
  readonly timeoutMs?: number;
}) => Effect.Effect<ScheduleConditionEvalResult>;

function truncateError(text: string): string {
  if (text.length <= SCHEDULE_CONDITION_ERROR_MAX_CHARS) return text;
  return text.slice(0, SCHEDULE_CONDITION_ERROR_MAX_CHARS);
}

function runShellCondition(input: {
  readonly command: string;
  readonly cwd: string;
  readonly timeoutMs: number;
}): Promise<ScheduleConditionEvalResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: ScheduleConditionEvalResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("/bin/sh", ["-c", input.command], {
        cwd: input.cwd,
        env: {
          PATH: process.env.PATH ?? "",
          HOME: process.env.HOME ?? "",
        },
        stdio: ["ignore", "ignore", "pipe"],
      });
    } catch (e) {
      finish({
        exitCode: null,
        error: truncateError(`spawn: ${e instanceof Error ? e.message : String(e)}`),
      });
      return;
    }

    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      if (stderr.length < SCHEDULE_CONDITION_ERROR_MAX_CHARS) {
        stderr += chunk;
      }
    });

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({
        exitCode: null,
        error: truncateError(`timeout after ${input.timeoutMs}ms`),
      });
    }, input.timeoutMs);

    child.on("error", (err) => {
      clearTimeout(timer);
      finish({
        exitCode: null,
        error: truncateError(`spawn: ${err.message}`),
      });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (settled) return;
      const exitCode = code === null ? null : code;
      if (exitCode === 0) {
        finish({ exitCode, error: null });
        return;
      }
      const errText = stderr.trim();
      finish({
        exitCode,
        error: truncateError(
          errText.length > 0
            ? errText
            : exitCode === null
              ? "no exit code"
              : `exit ${exitCode}`,
        ),
      });
    });
  });
}

/**
 * Run `command` via `/bin/sh -c` in `cwd`. Exit 0 means the schedule may
 * enqueue; any other outcome is a skip (including spawn failure / timeout).
 */
export const defaultScheduleConditionRunner: ScheduleConditionRunner = (input) =>
  Effect.promise(() =>
    runShellCondition({
      command: input.command,
      cwd: input.cwd,
      timeoutMs: input.timeoutMs ?? SCHEDULE_CONDITION_TIMEOUT_MS,
    }),
  );

export function scheduleConditionPassed(result: ScheduleConditionEvalResult): boolean {
  return result.exitCode === 0;
}
