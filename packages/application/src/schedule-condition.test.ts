import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Effect } from "effect";
import {
  defaultScheduleConditionRunner,
  scheduleConditionPassed,
} from "./schedule-condition.js";

describe("defaultScheduleConditionRunner", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "bebots-cond-"));
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it("passes on exit 0", async () => {
    const result = await Effect.runPromise(
      defaultScheduleConditionRunner({ command: "true", cwd }),
    );
    expect(scheduleConditionPassed(result)).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.error).toBeNull();
  });

  it("fails on exit non-zero with short error", async () => {
    const result = await Effect.runPromise(
      defaultScheduleConditionRunner({ command: "false", cwd }),
    );
    expect(scheduleConditionPassed(result)).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(result.error).toBe("exit 1");
  });

  it("treats timeout as non-pass with null exitCode", async () => {
    const result = await Effect.runPromise(
      defaultScheduleConditionRunner({ command: "sleep 2", cwd, timeoutMs: 50 }),
    );
    expect(scheduleConditionPassed(result)).toBe(false);
    expect(result.exitCode).toBeNull();
    expect(result.error).toContain("timeout");
  });
});
