#!/usr/bin/env -S bun --no-install

import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { readAntigravityUsage } from "./antigravity.ts";
import { keepCodexDisplay } from "./codex-display.ts";
import { recommendWithAntigravityUsage, type Request } from "./quota.ts";
import { DEFAULT_TIME_ZONE, quotaResultJson } from "./reset-time.ts";
import { appendPrivateSnapshot, originUrl, readLocalSnapshots } from "./snapshots.ts";
import { formatModelWindows, formatSummary, summaryUsesColor } from "./summary.ts";

const HELP = `Usage: magi quota --model MODEL [--instance ID] [--driver DRIVER] [--json]
       magi quota [--all] [--pool NAME=MODEL[,DRIVER]]... [--json | --color]
  --env local                      Read the local T3 server (default local)
  --all                            Show the configured pools (default without --model)
  --pool NAME=MODEL[,DRIVER]        Add a named pool to the summary. Repeat for more pools.
  --color                          Force color in the quota table
  --instance ID                    Restrict the lookup to a pinned T3 instance
  --driver DRIVER                  Restrict the lookup to a pinned T3 driver
  --route-alias ORIGIN=ORIGIN       Bind a verified provider origin to a CLIProxyAPI source origin
  --time-zone ZONE                 Display API reset times in this time zone (default UTC)
  --state-dir DIR                  Use DIR for the display cache
  --snapshot-jsonl PATH            Append a timestamped headroom snapshot (requires --json)
  --help                           Show this help
`;

function options() {
  const { values } = parseArgs({
    options: {
      env: { type: "string" },
      model: { type: "string" },
      instance: { type: "string" },
      driver: { type: "string" },
      "route-alias": { type: "string" },
      all: { type: "boolean" },
      pool: { type: "string", multiple: true },
      color: { type: "boolean" },
      json: { type: "boolean" },
      "time-zone": { type: "string" },
      "state-dir": { type: "string" },
      "snapshot-jsonl": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return;
  const env = values.env ?? "local";
  if (env !== "local") throw new Error("--env must be local.");
  const model = values.model?.trim();
  if (
    !model &&
    (values.model !== undefined || values.instance !== undefined || values.driver !== undefined)
  ) {
    throw new Error("--model must be nonempty and is required with pins.");
  }
  if (model && (values.all || values.pool)) {
    throw new Error("--all and --pool cannot be used with --model.");
  }
  if (values.instance === "" || values.driver === "") throw new Error("Pins must be nonempty.");
  const pools = new Map<string, Pick<Request, "model" | "driver">>();
  for (const pool of values.pool ?? []) {
    const parts = /^([\w-]+)=([^\s,=]+)(?:,([^\s,=]+))?$/.exec(pool);
    if (!parts) throw new Error("--pool needs NAME=MODEL or NAME=MODEL,DRIVER.");
    const [, name, model, driver] = parts;
    if (pools.has(name)) throw new Error("Pool names must be unique.");
    pools.set(name, { model, driver });
  }
  const timeZone = values["time-zone"] ?? DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone });
  } catch {
    throw new Error("--time-zone needs a valid time zone.");
  }
  const stateDir = values["state-dir"] ??
    join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "magi");
  if (!stateDir.trim()) throw new Error("--state-dir needs a nonempty directory.");
  const snapshotPath = values["snapshot-jsonl"];
  if (snapshotPath !== undefined && (!snapshotPath.trim() || !values.json)) {
    throw new Error("--snapshot-jsonl needs a nonempty path and --json.");
  }
  const alias = values["route-alias"];
  let routeAlias: Request["routeAlias"];
  if (alias !== undefined) {
    try {
      const parts = alias.split("=");
      if (parts.length !== 2) throw new Error();
      routeAlias = {
        providerOrigin: originUrl(parts[0]).origin,
        sourceOrigin: originUrl(parts[1]).origin,
      };
    } catch {
      throw new Error("--route-alias needs two HTTP(S) origins separated by =.");
    }
  }
  const requests: Request[] = model
    ? [{ model, instance: values.instance, driver: values.driver, routeAlias }]
    : Array.from(pools.values(), (pool) => ({
        ...pool,
        routeAlias,
        weeklySummary: !values.json,
      }));
  return {
    env,
    model,
    poolNames: Array.from(pools.keys()),
    requests,
    json: values.json,
    snapshotPath,
    stateDir,
    timeZone,
    color: summaryUsesColor(values.color, process.stdout.isTTY, process.env.NO_COLOR),
  };
}

async function main() {
  let request;
  try {
    request = options();
  } catch (error) {
    // Parser errors can echo inputs. Only show the usage for those.
    if (error instanceof Error && error.constructor === Error) console.error(error.message);
    console.error(HELP.trimEnd());
    return 2;
  }
  if (!request) {
    console.log(HELP.trimEnd());
    return 0;
  }
  const { requests, timeZone } = request;
  const baseDir = process.env.T3CODE_HOME || join(homedir(), ".t3");
  const read = requests.length ? await readLocalSnapshots(baseDir).catch(() => null) : null;
  let results;
  try {
    if (read?.snapshot) {
      const { providers, sources } = read.snapshot;
      const live = await recommendWithAntigravityUsage(
        requests,
        providers,
        sources,
        (instanceId, usageAccess) =>
          readAntigravityUsage(baseDir, instanceId, usageAccess, read.checkUsageAccess),
      );
      const now = Date.now();
      results = !request.model && !request.json
        ? await Promise.all(live.map((result, index) =>
            keepCodexDisplay(
              baseDir, requests[index], result, providers, sources, now, request.stateDir,
            ),
          ))
        : live;
    } else {
      results = requests.map(() => ({
        status: "unknown" as const,
        reason: "t3-unavailable",
        recommendation: null,
        candidates: [],
      }));
    }
  } finally {
    if (read && !(await read.revoke()) && !request.json) {
      console.error("T3 could not revoke the temporary session. It expires within one minute.");
    }
  }

  const [result] = results;
  if (request.json) {
    const envelope = { schema: "magi.quota.v1", env: request.env };
    const output = request.model
      ? { ...envelope, model: request.model, ...quotaResultJson(result, timeZone) }
      : {
          ...envelope,
          pools: Object.fromEntries(
            request.poolNames.map((name, index) => [
              name,
              { model: requests[index].model, ...quotaResultJson(results[index], timeZone) },
            ]),
          ),
        };
    if (request.snapshotPath) {
      const snapshot = { capturedAt: new Date().toISOString(), ...output };
      try {
        await appendPrivateSnapshot(request.snapshotPath, snapshot);
      } catch {
        console.error("Could not append quota snapshot.");
        return 1;
      }
    }
    console.log(JSON.stringify(output));
  } else if (!request.model) {
    const pools = request.poolNames.map((label, index) => ({
      label,
      candidates: results[index].candidates,
      showNext: true,
    }));
    console.log(pools.length
      ? formatSummary(pools, { now: Date.now(), color: request.color, timeZone })
      : "No quota pools configured. Use --pool NAME=MODEL[,DRIVER].");
  } else if (result.recommendation) {
    const account = result.recommendation;
    console.log(
      `${account.providerInstanceId} (${account.headroomPercent.toFixed(2)}% remaining, observed ${account.observedAt})`,
    );
    for (const row of formatModelWindows(account.windows, timeZone)) console.log(row);
  } else {
    console.log(result.status === "unknown" ? `unknown (${result.reason})` : result.status);
    for (const candidate of result.candidates) {
      if (candidate.status !== "exhausted") continue;
      console.log(candidate.providerInstanceId);
      for (const row of formatModelWindows(candidate.windows, timeZone)) console.log(row);
    }
  }
  return 0;
}

if (import.meta.main) process.exitCode = await main();
