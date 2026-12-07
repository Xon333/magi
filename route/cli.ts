import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { validateDispatch, type DispatchManifest, type DispatchState, type DispatchTarget } from "./index.ts";

const usage =
  "Usage: magi route validate --manifest FILE --state FILE --target FILE [--mode shadow|enforce] [--json]";

type Shape = { [key: string]: Field };
type Field = string | Shape | readonly [Field] | ((value: unknown) => boolean);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Check JSON types at the CLI boundary. Route conflicts are verdicts.
function matches(value: unknown, field: Field): boolean {
  if (typeof field === "string") {
    return field.split("|").some((type) =>
      type === "null" ? value === null : typeof value === type,
    );
  }
  if (typeof field === "function") return field(value);
  if (Array.isArray(field)) {
    return Array.isArray(value) && value.every((item) => matches(item, field[0]));
  }
  if (!isRecord(value)) return false;
  return Object.entries(field).every(([key, expected]) => {
    if (key === "*") return Object.values(value).every((item) => matches(item, expected));
    if (key.endsWith("?")) return !Object.hasOwn(value, key.slice(0, -1)) ||
      matches(value[key.slice(0, -1)], expected);
    return Object.hasOwn(value, key) && matches(value[key], expected);
  });
}

const manifestShape = {
  defaultEnvironment: "string",
  hubs: { "*": { project: "string", pin: "string", "pinAliases?": ["string"] } },
  projects: { "*": {
    id: "string", path: "string", repository: "string|null", "environment?": "string", "hub?": "string",
  } },
  repositories: [{
    project: "string", repository: "string", "hub?": "string", "checkoutAlias?": "string",
    "checkoutAliasIsProjectIdentity?": "boolean",
  }],
} satisfies Shape;

const stateShape = {
  projects: [{
    id: "string", workspaceRoot: "string", environment: "string", "deletedAt?": "string|null",
    "archivedAt?": "string|null", "worktreePaths?": ["string"],
    "repositoryIdentity?": (value) => value === null || matches(value, { "canonicalKey?": "string" }),
  }],
  threads: [{
    threadId: "string", projectId: "string", title: "string", environment: "string",
    pinned: "boolean", settled: "boolean", "archived?": "boolean",
  }],
} satisfies Shape;

const targetShape = {
  project: "string", environment: "string", path: "string",
  "repository?": "string", "hub?": "string", "threadId?": "string",
} satisfies Shape;

async function readInput(path: string, label: string, shape: Shape): Promise<unknown> {
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch {
    throw new Error(`Could not read the ${label} file.`);
  }
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    throw new Error(`The ${label} file contains invalid JSON.`);
  }
  if (!matches(value, shape)) throw new Error(`The ${label} file has an invalid shape.`);
  return value;
}

async function main(args: string[]): Promise<number> {
  let options;
  try {
    options = parseArgs({
      args,
      options: {
        manifest: { type: "string" },
        state: { type: "string" },
        target: { type: "string" },
        mode: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    }).values;
  } catch (error) {
    console.error(`${(error as Error).message}\n${usage}`);
    return 2;
  }
  if (options.help) {
    console.log(usage);
    return 0;
  }
  const { manifest, state, target, mode = "enforce", json } = options;
  if (!manifest || !state || !target || (mode !== "shadow" && mode !== "enforce")) {
    console.error(usage);
    return 2;
  }

  try {
    const verdict = validateDispatch(
      await readInput(target, "target", targetShape) as DispatchTarget,
      await readInput(manifest, "manifest", manifestShape) as DispatchManifest,
      await readInput(state, "state", stateShape) as DispatchState,
      mode,
    );
    if (json) {
      console.log(JSON.stringify({ schema: "magi.route.v1", ...verdict }));
    } else if (verdict.decision === "allow") {
      const { projectKey, environment, path, hub, threadId } = verdict.route;
      console.log(`allow: ${projectKey} on ${environment} at ${path} via ${hub} (${threadId})`);
    } else {
      console.log(`refuse (${verdict.mode}): ${verdict.reason.code}: ${verdict.reason.message}`);
    }
    return 0;
  } catch (error) {
    console.error(`magi route validate: ${(error as Error).message}`);
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
