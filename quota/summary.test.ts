import { expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { recommend, type Provider } from "./quota.ts";
import {
  formatModelWindows,
  formatSummary,
  quotaResultJson,
  summaryUsesColor,
  type SummaryPool,
} from "@xon333/magi/quota";

const NOW = Date.parse("2026-11-24T06:02:00Z");
const GEMINI = "gemini-example";
const SHARED = "claude-example";
const CODEX = "gpt-example";
const window = (id: string, usedPercent: number, resetsAt?: string, kind = "weekly") => ({
  id,
  kind,
  label: id,
  usedPercent,
  resetsAt,
});
const account = (
  instanceId: string,
  windows: NonNullable<Provider["usageLimits"]>["windows"],
  driver = "antigravity",
): Provider => ({
  instanceId,
  driver,
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  models: (driver === "codex" ? [CODEX] : [GEMINI, SHARED]).map((slug) => ({ slug })),
  usageLimits: { checkedAt: new Date(NOW).toISOString(), windows },
});
const geminiReset = "2026-11-26T08:02:01Z";
const elapsed = "2026-11-24T06:01:00Z";
const providers = [
  account("fixture-c", [window("gemini-weekly", 0), window("3p-weekly", 85, elapsed)]),
  account("fixture-b", [
    window("gemini-weekly", 20, geminiReset),
    window("3p-weekly", 100, elapsed),
    window("3p-5h", 100, elapsed, "session"),
  ]),
  account("fixture-a", [
    window("gemini-weekly", 90, "2026-11-26T08:02:02Z"),
    window("3p-weekly", 10),
  ]),
  account("fixture-codex", [window("primary", 15, "2026-11-24T07:07:00Z")], "codex"),
];
const slots = [
  { id: "fixture-a", label: "A", color: 94 },
  { id: "fixture-b", label: "B", color: 95 },
  { id: "fixture-c", label: "C", color: 96 },
];
const pools: SummaryPool[] = [
  {
    label: "Example Gemini",
    ...recommend({ model: GEMINI, weeklySummary: true }, providers, [], NOW),
    slots,
    showNext: true,
  },
  {
    label: "Example Shared",
    ...recommend({ model: SHARED, weeklySummary: true }, providers, [], NOW),
    slots,
    showNext: true,
  },
  {
    label: "Example Codex",
    ...recommend({ model: CODEX, weeklySummary: true }, providers, [], NOW),
    slots: [{ id: "fixture-codex", label: "D", color: 92 }],
  },
];

test("shows all weekly accounts, orders resets by exact time, and breaks ties by slot order", () => {
  const [header, , ...rows] = formatSummary(pools, { now: NOW }).split("\n");
  expect(header).toMatch(/Pool +Account +Weekly left +API reset \(UTC\) +Next reset/);
  expect(rows).toHaveLength(7);
  const expectedReset = "Thu, 08:02 UTC";
  expect(rows[0]).toMatch(/^Example Gemini +A +10% +2d2h · .* +Next B$/);
  expect(rows[1]).toEndWith(`2d2h · ${expectedReset}`);
  expect(rows[2]).toMatch(/^ +C +100% +—$/);
  expect(rows[3]).toMatch(/^Example Shared +A +90% +— +Next B$/);
  expect(rows[4]).toMatch(/^ +B +0% +due · /);
  expect(rows[5]).toMatch(/^ +C +15% +due · /);
  expect(rows[6]).toMatch(/^Example Codex +D +85% +1h5m · /);
  expect(recommend({ model: SHARED, instance: "fixture-b" }, providers, [], NOW)).toMatchObject(
    {
      status: "unknown",
      reason: "snapshot-stale",
    },
  );
});

test("uses dashes when there is no reset and retains all account slots", () => {
  const output = formatSummary(
    pools.map((pool) => ({ ...pool, candidates: [] })),
    { now: NOW },
  );
  expect(output).not.toMatch(/Next [A-D]/);
  expect(output).toMatch(/Example Gemini +A +— +— +—/);
  expect(output.match(/C +— +—/g)).toHaveLength(2);
  expect(output).toMatch(/Example Codex +D +— +—/);
});

test("uses caller-supplied ANSI colors only when color is enabled", () => {
  expect(summaryUsesColor(undefined, true, undefined)).toBe(true);
  expect(summaryUsesColor(undefined, true, "")).toBe(false);
  expect(summaryUsesColor(undefined, true, "1")).toBe(false);
  expect(summaryUsesColor(undefined, undefined, undefined)).toBe(false);
  expect(summaryUsesColor(true, false, "1")).toBe(true);
  const output = formatSummary(pools, { now: NOW, color: true });
  expect(output).toContain("\x1b[94mA");
  expect(output).toContain("\x1b[95mB");
  expect(output).toContain("\x1b[96mC");
  expect(output).toContain("\x1b[92m        85%");
  expect(output).toContain("\x1b[90m─");
  expect(stripVTControlCharacters(output)).toBe(formatSummary(pools, { now: NOW }));
});

function spawnQuota(...args: string[]) {
  return Bun.spawnSync(
    [process.execPath, "--no-install", join(import.meta.dir, "cli.ts"), ...args],
    {
      env: {
        ...process.env,
        T3CODE_HOME: "/dev/null",
        XDG_STATE_HOME: "/dev/null",
        NO_COLOR: "1",
        TZ: "America/Los_Angeles",
      },
    },
  );
}

function runQuota(...args: string[]) {
  const run = spawnQuota(...args);
  expect(run.exitCode).toBe(0);
  expect(run.stderr.toString()).toBe("");
  return run.stdout.toString();
}

test("defaults to the same table as --all and keeps machine and model output", () => {
  const envelope = { schema: "magi.quota.v1", env: "local" };
  const options = [
    "--pool", "example-gemini=" + GEMINI + ",antigravity",
    "--pool", "example-shared=" + SHARED,
    "--pool", "example-codex=" + CODEX + ",codex",
  ];
  expect(runQuota()).toContain("No quota pools configured");
  expect(JSON.parse(runQuota("--json"))).toEqual({ ...envelope, pools: {} });
  const table = runQuota(...options);
  expect(table).toContain("example-gemini");
  expect(table).toContain("API reset (UTC)");
  expect(table).not.toContain("\x1b");
  expect(runQuota("--all", ...options)).toBe(table);
  const colored = runQuota("--color", ...options);
  expect(stripVTControlCharacters(colored)).toBe(table);
  expect(colored).toContain("\x1b[90m");

  const unknown = {
    status: "unknown",
    reason: "t3-unavailable",
    recommendation: null,
    candidates: [],
  };
  expect(JSON.parse(runQuota("--json", "--color", ...options))).toEqual({
    ...envelope,
    pools: {
      "example-gemini": { model: GEMINI, ...unknown },
      "example-shared": { model: SHARED, ...unknown },
      "example-codex": { model: CODEX, ...unknown },
    },
  });
  expect(JSON.parse(runQuota("--model", SHARED, "--json"))).toEqual({
    ...envelope,
    model: SHARED,
    ...unknown,
  });
  expect(runQuota("--model", SHARED)).toBe("unknown (t3-unavailable)\n");
});

test("appends timestamped snapshots while preserving quota JSON on stdout", () => {
  const dir = mkdtempSync(join(tmpdir(), "magi-quota-snapshot-"));
  const path = join(dir, "headroom.jsonl");
  try {
    const invalid = spawnQuota("--snapshot-jsonl", path);
    expect(invalid.exitCode).toBe(2);
    expect(invalid.stderr.toString()).toContain(
      "--snapshot-jsonl needs a nonempty path and --json.",
    );
    const all = JSON.parse(runQuota("--json", "--snapshot-jsonl", path, "--pool", "example=" + CODEX));
    const model = JSON.parse(runQuota("--model", SHARED, "--json", "--snapshot-jsonl", path));
    const lines = readFileSync(path, "utf8").split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe("");
    for (const [index, output] of [all, model].entries()) {
      const { capturedAt, ...snapshot } = JSON.parse(lines[index]);
      expect(new Date(capturedAt).toISOString()).toBe(capturedAt);
      expect(snapshot.schema).toBe("magi.quota.v1");
      expect(snapshot).toEqual(output);
      expect(output).not.toHaveProperty("capturedAt");
    }
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const failed = spawnQuota("--json", "--snapshot-jsonl", dir);
    expect(failed.exitCode).toBe(1);
    expect(failed.stdout.toString()).toBe("");
    expect(failed.stderr.toString()).toContain("Could not append quota snapshot.");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("standalone lookup defaults to a local environment", () => {
  const run = spawnQuota("--model", CODEX, "--json");
  expect(run.exitCode).toBe(0);
  expect(JSON.parse(run.stdout.toString())).toMatchObject({
    env: "local",
    model: CODEX,
    status: "unknown",
  });
  const remote = spawnQuota("--env", "remote", "--json");
  expect(remote.exitCode).toBe(2);
  expect(remote.stdout.toString()).toBe("");
});

test("refuses snapshot symlinks and files readable by other users", () => {
  const dir = mkdtempSync(join(tmpdir(), "magi-quota-private-"));
  try {
    const target = join(dir, "snapshot");
    const link = join(dir, "linked");
    writeFileSync(target, "untouched", { mode: 0o600 });
    symlinkSync(target, link);
    const symlink = spawnQuota("--json", "--snapshot-jsonl", link);
    expect(symlink.exitCode).toBe(1);
    expect(symlink.stdout.toString()).toBe("");
    chmodSync(target, 0o644);
    const publicFile = spawnQuota("--json", "--snapshot-jsonl", target);
    expect(publicFile.exitCode).toBe(1);
    expect(publicFile.stdout.toString()).toBe("");
    expect(readFileSync(target, "utf8")).toBe("untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("formats reset times in UTC by default and accepts an explicit display time zone", () => {
  const result = recommend({ model: CODEX }, providers, [], NOW);
  const candidate = quotaResultJson(result).candidates[0];
  const zone = "America/New_York";
  expect(candidate).toMatchObject({
    windows: [{
      resetsAtIso: "2026-11-24T07:07:00.000Z",
      resetsAtDisplay: "24 Nov 2026, 07:07:00 UTC",
    }],
  });
  expect(quotaResultJson(result, zone).recommendation).toMatchObject({
    windows: [{
      resetsAtIso: "2026-11-24T07:07:00.000Z",
      resetsAtDisplay: "24 Nov 2026, 02:07:00 GMT-5",
    }],
  });
  expect(formatSummary(pools, { now: NOW, timeZone: zone })).toContain("API reset (America/New_York)");
  expect(formatModelWindows(result.recommendation!.windows)[0]).toContain("07:07:00 UTC");
  const invalid = spawnQuota("--time-zone", "invalid/zone", "--json");
  expect(invalid.exitCode).toBe(2);
  expect(invalid.stdout.toString()).toBe("");
});

test("rejects malformed, duplicate and mixed pool requests", () => {
  for (const args of [
    ["--pool", "bad"],
    ["--pool", "same=first", "--pool", "same=second"],
    ["--pool", "set=model", "--model", "another"],
  ]) {
    const run = spawnQuota("--json", ...args);
    expect(run.exitCode).toBe(2);
    expect(run.stdout.toString()).toBe("");
  }
});

test("importing the CLI leaves process execution to its entrypoint", () => {
  const run = Bun.spawnSync([
    process.execPath, "--no-install", "--eval",
    'await import("./quota/cli.ts"); console.log(process.exitCode ?? 0)',
    "--", "--unsupported-flag",
  ], { cwd: join(import.meta.dir, "..") });
  expect(run.exitCode).toBe(0);
  expect(run.stdout.toString()).toBe("0\n");
  expect(run.stderr.toString()).toBe("");
});
