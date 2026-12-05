import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { isRecord, type AntigravityUsage, type Limits, type Provider } from "./quota.ts";

const exec = promisify(execFile);
const TOKEN_FILE = "antigravity-oauth-token";

export function parseAntigravityUsage(report: unknown, checkedAt: string): Limits | undefined {
  if (
    !isRecord(report) ||
    report.status !== "SUCCESS" ||
    report.num_turns !== 0 ||
    !isRecord(report.usage) ||
    report.usage.total_tokens !== 0 ||
    !isRecord(report.command) ||
    report.command.name !== "usage" ||
    !isRecord(report.command.data) ||
    !Array.isArray(report.command.data.groups)
  )
    return;

  const windows: Limits["windows"] = [];
  for (const group of report.command.data.groups) {
    if (!isRecord(group) || !Array.isArray(group.buckets)) continue;
    for (const bucket of group.buckets) {
      if (!isRecord(bucket)) continue;
      const { id, name, remaining_fraction: remaining, reset_time: reset } = bucket;
      if (
        typeof id !== "string" ||
        !/^(?:gemini(?:-argon|-carbon)?|3p)-(?:weekly|5h)$/.test(id) ||
        typeof name !== "string" ||
        typeof remaining !== "number" ||
        !Number.isFinite(remaining) ||
        remaining < 0 ||
        remaining > 1
      )
        continue;
      const resetTime = typeof reset === "string" ? Date.parse(reset) : NaN;
      if (reset !== undefined && !Number.isFinite(resetTime)) continue;
      // A fully unused window uses the epoch to indicate that its reset timer has not started.
      const resetsAt =
        reset === undefined || (resetTime === 0 && remaining === 1)
          ? undefined
          : new Date(resetTime).toISOString();
      windows.push({
        id,
        kind: id.endsWith("-weekly") ? "weekly" : "session",
        label: name,
        usedPercent: 100 - remaining * 100,
        ...(resetsAt === undefined ? {} : { resetsAt }),
      });
    }
  }
  return windows.length ? { checkedAt, windows } : undefined;
}

async function managedExecutable(baseDir: string) {
  // Follow T3's active managed installation instead of choosing an arbitrary installed release.
  const managed = join(baseDir, "tools", "antigravity-acp", `${process.platform}-${process.arch}`);
  const { releaseId } = JSON.parse(await readFile(join(managed, "active.json"), "utf8"));
  if (typeof releaseId !== "string" || !/^[a-f0-9]{64}$/.test(releaseId)) return;
  const release = join(managed, "versions", releaseId);
  const { version } = JSON.parse(await readFile(join(release, ".install-complete.json"), "utf8"));
  const parts = typeof version === "string" && /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!parts) return;
  const [major, minor, patch] = parts.slice(1).map(Number);
  // Print-mode /usage arrived in 1.1.11. Older versions may treat it as a model prompt.
  if (major < 1 || (major === 1 && (minor < 1 || (minor === 1 && patch < 11)))) return;
  const executable = join(release, "antigravity");
  if ((await realpath(executable)) === executable) return executable;
}

export async function readAntigravityUsage(
  baseDir: string,
  instanceId: string,
  usageAccess: Provider["usageAccess"],
  checkUsageAccess: (instanceId: string) => Promise<boolean>,
): Promise<AntigravityUsage> {
  if (usageAccess !== "allowed") return;
  const root = await realpath(baseDir);
  const executable = await managedExecutable(root);
  if (!executable) return;

  // T3 stores each OAuth profile under the SHA-256 digest of its instance ID.
  const profileId = createHash("sha256").update(instanceId).digest("hex");
  const tokenPath = join(
    root,
    "userdata",
    "providers",
    "antigravity",
    profileId,
    "antigravity-acp",
    TOKEN_FILE,
  );
  if ((await realpath(tokenPath)) !== tokenPath) return;
  const dir = await mkdtemp(join(await realpath(tmpdir()), "magi-quota-agy-"));
  try {
    // Isolate token refreshes and ignore live settings, hooks, and project files.
    const geminiHome = join(dir, ".gemini");
    const tokenDir = join(geminiHome, "antigravity-cli");
    await mkdir(tokenDir, { recursive: true });
    if ((await checkUsageAccess(instanceId).catch(() => false)) !== true)
      return "usage-access-required";
    const token = await open(
      tokenPath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await token.stat();
      if (!info.isFile() || info.uid !== process.getuid?.() || info.mode & 0o077) return;
      await writeFile(join(tokenDir, TOKEN_FILE), await token.readFile(), { mode: 0o600 });
    } finally {
      await token.close();
    }
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) =>
        /^(lang|lc_all|http_proxy|https_proxy|no_proxy)$/i.test(key),
      ),
    );
    const { stdout } = await exec(executable, ["-p", "/usage", "--output-format", "json"], {
      cwd: dir,
      timeout: 15_000,
      killSignal: "SIGKILL",
      env: {
        ...env,
        HOME: dir,
        GEMINI_HOME: geminiHome,
        XDG_RUNTIME_DIR: dir,
        TMPDIR: dir,
        PATH: "/usr/bin:/bin",
        BROWSER: "/bin/false",
        SSH_TTY: "magi-quota",
        AGY_CLI_DISABLE_AUTO_UPDATE: "true",
      },
    });
    return parseAntigravityUsage(JSON.parse(stdout), new Date().toISOString());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
