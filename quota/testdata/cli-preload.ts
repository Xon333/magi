import { mock } from "bun:test";
import type { Provider } from "../quota.ts";
import * as snapshots from "../snapshots.ts";

const checkedAt = "2026-11-25T12:00:00.000Z";
const resetsAt = "2026-11-25T13:00:00.000Z";
Date.now = () => Date.parse(checkedAt);

function provider(id: string, usedPercent?: number): Provider {
  return {
    instanceId: id,
    driver: "codex",
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    models: [{ slug: `model-${id}` }],
    usageLimits: usedPercent === undefined ? undefined : {
      checkedAt,
      windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent, resetsAt }],
    },
  };
}

mock.module("../snapshots.ts", () => ({
  ...snapshots,
  readLocalSnapshots: async () => ({
    snapshot: {
      providers: [provider("ready", 25), provider("spent", 100), provider("missing")],
      sources: [],
    },
    revoke: async () => true,
  }),
}));
