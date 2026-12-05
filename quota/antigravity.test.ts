import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseAntigravityUsage, readAntigravityUsage } from "./antigravity.ts";
import { recommendWithAntigravityUsage, type Provider } from "./quota.ts";

const CHECKED_AT = "2026-11-26T12:00:00.000Z";
const RESET = "2026-12-01T13:21:35Z";
const NEVER_STARTED = "1970-01-01T00:00:00Z";

const bucket = (id: string, remaining_fraction: number, reset_time: string) => ({
  id,
  name: id.endsWith("-weekly") ? "Weekly Limit Remaining" : "Five Hour Limit Remaining",
  remaining_fraction,
  reset_time,
});

const report = (...groups: unknown[][]) => ({
  status: "SUCCESS",
  num_turns: 0,
  usage: { total_tokens: 0 },
  command: { name: "usage", data: { groups: groups.map((buckets) => ({ buckets })) } },
});

test("maps quota fractions and resets for both pools and omits unstarted timers", () => {
  const reading = parseAntigravityUsage(
    report(
      [bucket("gemini-weekly", 0.75, RESET), bucket("gemini-5h", 0.25, RESET)],
      [bucket("3p-weekly", 0, RESET), bucket("3p-5h", 1, NEVER_STARTED)],
    ),
    CHECKED_AT,
  );
  const resetsAt = "2026-12-01T13:21:35.000Z";
  expect(reading).toEqual({
    checkedAt: CHECKED_AT,
    windows: [
      {
        id: "gemini-weekly",
        kind: "weekly",
        label: "Weekly Limit Remaining",
        usedPercent: 25,
        resetsAt,
      },
      {
        id: "gemini-5h",
        kind: "session",
        label: "Five Hour Limit Remaining",
        usedPercent: 75,
        resetsAt,
      },
      {
        id: "3p-weekly",
        kind: "weekly",
        label: "Weekly Limit Remaining",
        usedPercent: 100,
        resetsAt,
      },
      { id: "3p-5h", kind: "session", label: "Five Hour Limit Remaining", usedPercent: 0 },
    ],
  });
});

test("ignores invalid buckets and keeps other readings in a partial report", () => {
  const invalid = [
    null,
    bucket("future-family-weekly", 1, RESET),
    bucket("3p-weekly", 1.1, RESET),
    bucket("3p-weekly", NaN, RESET),
    bucket("3p-weekly", 0.5, "invalid"),
    { ...bucket("3p-weekly", 1, RESET), remaining_fraction: "1" },
  ];
  const valid = bucket("gemini-weekly", 1, NEVER_STARTED);
  expect(parseAntigravityUsage(report(invalid, [valid]), CHECKED_AT)?.windows).toMatchObject([
    { id: "gemini-weekly", usedPercent: 0 },
  ]);
  expect(parseAntigravityUsage(report(invalid), CHECKED_AT)).toBeUndefined();
  expect(parseAntigravityUsage(report(), CHECKED_AT)).toBeUndefined();
});

test("rejects failed commands and outputs from a model turn", () => {
  const usage = report([bucket("3p-weekly", 1, RESET)]);
  for (const fixture of [
    null,
    { ...usage, status: "ERROR" },
    { ...usage, num_turns: 1 },
    { ...usage, usage: { total_tokens: 1 } },
    { ...usage, command: { ...usage.command, name: "model" } },
  ]) {
    expect(parseAntigravityUsage(fixture, CHECKED_AT)).toBeUndefined();
  }
});

test("skips the managed profile lookup when usage access is denied or unset", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "magi-quota-fixture-"));
  try {
    const missing = join(root, "missing");
    for (const usageAccess of ["denied", undefined] as const) {
      expect(
        await readAntigravityUsage(missing, "fixture-provider", usageAccess, async () => true),
      ).toBeUndefined();
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

async function createManagedProfile(root: string, id: string) {
  const releaseId = "a".repeat(64);
  const managed = join(root, "tools", "antigravity-acp", `${process.platform}-${process.arch}`);
  const release = join(managed, "versions", releaseId);
  await fs.mkdir(release, { recursive: true });
  await fs.writeFile(join(managed, "active.json"), JSON.stringify({ releaseId }));
  const record = join(release, ".install-complete.json");
  await fs.writeFile(record, JSON.stringify({ version: "1.1.11" }));
  const profileId = createHash("sha256").update(id).digest("hex");
  const token = join(
    root,
    "userdata",
    "providers",
    "antigravity",
    profileId,
    "antigravity-acp",
    "antigravity-oauth-token",
  );
  await fs.mkdir(dirname(token), { recursive: true });
  await fs.writeFile(token, "fixture-token", { mode: 0o600 });
  await fs.writeFile(
    join(release, "antigravity"),
    `#!/bin/sh
set -eu
test "$*" = '-p /usage --output-format json'
test "$PWD" = "$HOME"
test "$GEMINI_HOME" = "$HOME/.gemini"
test "$AGY_CLI_DISABLE_AUTO_UPDATE" = true
token="$GEMINI_HOME/antigravity-cli/antigravity-oauth-token"
test "$(cat "$token")" = fixture-token
printf '%s' refreshed > "$token"
printf '%s' '${JSON.stringify(report([bucket("3p-weekly", 0.75, RESET)]))}'
`,
    { mode: 0o700 },
  );
  return { record, token };
}

test("reads the selected managed profile in a disposable home", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "magi-quota-fixture-"));
  try {
    const id = "fixture-provider-b";
    const { record, token } = await createManagedProfile(root, id);
    const reading = await readAntigravityUsage(root, id, "allowed", async () => true);
    expect(reading).toMatchObject({ windows: [{ id: "3p-weekly", usedPercent: 25 }] });
    expect(await fs.readFile(token, "utf8")).toBe("fixture-token");
    await fs.writeFile(record, JSON.stringify({ version: "1.1.10" }));
    expect(await readAntigravityUsage(root, id, "allowed", async () => true)).toBeUndefined();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test.each(["revocation during preparation", "a live settings error"])(
  "%s blocks token access",
  async (scenario) => {
    const root = await fs.mkdtemp(join(tmpdir(), "magi-quota-fixture-"));
    const provider: Provider = {
      instanceId: "fixture-provider-b",
      driver: "antigravity",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated", type: "oauth-personal" },
      models: [{ slug: "claude" }],
      usageAccess: "allowed",
    };
    try {
      await createManagedProfile(root, provider.instanceId);
      let liveAccess = true;
      const makeTemp = fs.mkdtemp;
      const prepare = spyOn(fs, "mkdtemp").mockImplementationOnce(
        new Proxy(makeTemp, {
          async apply(target, receiver, args) {
            const dir = await Reflect.apply(target, receiver, args);
            if (scenario === "revocation during preparation") liveAccess = false;
            return dir;
          },
        }),
      );
      const open = spyOn(fs, "open");
      const write = spyOn(fs, "writeFile");
      try {
        const [result] = await recommendWithAntigravityUsage(
          [{ model: "claude" }],
          [provider],
          [],
          (id, usageAccess) =>
            readAntigravityUsage(root, id, usageAccess, async () => {
              if (scenario === "a live settings error") throw new Error("Settings lookup failed");
              return liveAccess;
            }),
        );
        expect(prepare).toHaveBeenCalledTimes(1);
        expect(open).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
        expect(result).toMatchObject({
          status: "unknown",
          reason: "usage-access-required",
          recommendation: null,
          candidates: [
            {
              providerInstanceId: provider.instanceId,
              status: "unknown",
              reason: "usage-access-required",
            },
          ],
        });
      } finally {
        prepare.mockRestore();
        open.mockRestore();
        write.mockRestore();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  },
);
