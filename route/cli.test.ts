import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import allowed from "./testdata/allow.json";
import target from "./testdata/target.json";

const fixture = (name: string) => fileURLToPath(new URL(`./testdata/${name}.json`, import.meta.url));
const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const inputs = (targetFile: string) => [
  "--manifest", fixture("manifest"), "--state", fixture("state"), "--target", targetFile,
];
const run = (...args: string[]) => Bun.spawnSync([process.execPath, "run", cli, ...args]);

test("prints one versioned JSON object or a text verdict", () => {
  const result = run(...inputs(fixture("target")), "--json");
  expect(result.exitCode).toBe(0);
  expect(result.stderr.toString()).toBe("");
  expect(JSON.parse(result.stdout.toString())).toEqual(allowed);
  expect(run(...inputs(fixture("target"))).stdout.toString()).toStartWith("allow:");
});

test("prints help and reports usage errors on stderr", () => {
  const help = run("--help");
  expect(help.exitCode).toBe(0);
  expect(help.stdout.toString()).toStartWith("Usage:");
  expect(help.stderr.toString()).toBe("");
  for (const args of [[], ["--unknown"], ["--target"], [...inputs(fixture("target")), "--mode", "other"]]) {
    const result = run(...args, "--json");
    expect(result.exitCode).toBe(2);
    expect(result.stdout.toString()).toBe("");
    expect(result.stderr.toString()).toContain("Usage:");
  }
});

test("returns refusals as data and rejects unreadable or invalid JSON files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "magi route "));
  const path = join(dir, "target.json");
  try {
    for (const data of [undefined, "{", "null", '{"project":"app"}']) {
      if (data !== undefined) await writeFile(path, data);
      const result = run(...inputs(path), "--json");
      expect(result.exitCode).toBe(1);
      expect(result.stdout.toString()).toBe("");
      expect(result.stderr.toString()).toContain("target file");
    }
    await writeFile(path, JSON.stringify({ ...target, environment: "host-a" }));
    for (const mode of ["shadow", "enforce"]) {
      const result = run(...inputs(path), "--mode", mode, "--json");
      expect(result.exitCode).toBe(0);
      expect(result.stderr.toString()).toBe("");
      expect(JSON.parse(result.stdout.toString())).toMatchObject({
        schema: "magi.route.v1", decision: "refuse", mode, blocked: mode === "enforce",
        reason: { code: "wrong_host" },
      });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
