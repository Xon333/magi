import { expect, test } from "bun:test";
import { join } from "node:path";

const fixtures = join(import.meta.dir, "testdata");
const golden = await Bun.file(join(fixtures, "cli.golden.json")).json();
const { pools, ...envelope } = golden;

function readQuotaJson(...args: string[]) {
  const run = Bun.spawnSync([
    process.execPath,
    "--no-install",
    "--preload", join(fixtures, "cli-preload.ts"),
    join(import.meta.dir, "cli.ts"),
    ...args,
  ]);
  expect(run.exitCode).toBe(0);
  expect(run.stderr.toString()).toBe("");
  return JSON.parse(run.stdout.toString());
}

for (const result of Object.values(pools) as Array<{ model: string; status: string }>) {
  test(`matches the quota JSON golden for ${result.status}`, () => {
    const output = readQuotaJson("--env", "local", "--model", result.model, "--json");
    expect(output).toEqual({ ...envelope, ...result });
  });
}

test("matches the quota JSON golden for named pools", () => {
  const output = readQuotaJson(
    "--pool", "primary=model-ready",
    "--pool", "secondary=model-spent,codex",
    "--pool", "fallback=model-missing",
    "--json",
  );
  expect(output).toEqual(golden);
});
