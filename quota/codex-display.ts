import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  isProvider,
  isRecord,
  isSource,
  matchingProxySources,
  rankCandidates,
  recommend,
  type Limits,
  type Provider,
  type QuotaResult,
  type Request,
  type Source,
} from "./quota.ts";

type CacheEntry = { observedAt: string; limits?: Limits; source?: Source };

async function readCache(path: string, provider: Provider): Promise<CacheEntry | undefined> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== process.getuid?.() || info.mode & 0o077) return;
    const cached: unknown = JSON.parse(await file.readFile("utf8"));
    if (!isRecord(cached) || typeof cached.observedAt !== "string") return;
    const { observedAt, limits, source } = cached;
    if (provider.auth.endpoint) {
      if (isSource(source)) return { observedAt, source };
    } else {
      const entry = { ...provider, usageLimits: limits };
      if (isProvider(entry) && entry.usageLimits) return { observedAt, limits: entry.usageLimits };
    }
  } finally {
    await file.close();
  }
}

function cacheLimits(limits: Limits | undefined) {
  if (!limits) return;
  const { checkedAt, zeroSpendCap, unavailable, windows } = limits;
  return {
    checkedAt,
    zeroSpendCap,
    unavailable: Boolean(unavailable),
    windows: windows.map(({ id, kind, label, usedPercent, resetsAt, modelIds, providerIds }) => ({
      id,
      kind,
      label,
      usedPercent,
      resetsAt,
      modelIds,
      providerIds,
    })),
  };
}

async function writeCache(path: string, entry: CacheEntry) {
  const staging = `${path}.${randomUUID()}.tmp`;
  const { observedAt, limits, source } = entry;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await writeFile(
      staging,
      JSON.stringify({
        observedAt,
        limits: cacheLimits(limits),
        source: source && {
          kind: source.kind,
          origin: source.origin,
          checkedAt: source.checkedAt,
          accounts: source.accounts.map(({ driver, models, usageLimits }) => ({
            driver,
            models,
            usageLimits: cacheLimits(usageLimits),
          })),
        },
      }) + "\n",
      { mode: 0o600, flag: "wx" },
    );
    await rename(staging, path);
  } finally {
    await rm(staging, { force: true });
  }
}

export async function keepCodexDisplay(
  baseDir: string,
  request: Request,
  result: QuotaResult,
  providers: Provider[],
  sources: Source[],
  now: number,
  stateDir: string,
): Promise<QuotaResult> {
  const candidates = await Promise.all(
    result.candidates.map(async (candidate) => {
      const { providerInstanceId: instanceId, driver } = candidate;
      const provider = providers.find((entry) => entry.instanceId === instanceId);
      if (!provider || driver !== "codex" || provider.usageAccess !== "allowed") return candidate;
      const { auth, usageLimits: limits } = provider;
      const matches = auth.endpoint
        ? matchingProxySources(sources, auth.endpoint, request.routeAlias)
        : [];
      const key = createHash("sha256")
        .update(
          JSON.stringify([
            resolve(baseDir),
            instanceId,
            auth.type,
            auth.endpoint,
            request.routeAlias,
            request.model,
          ]),
        )
        .digest("hex");
      const path = join(stateDir, "codex-display", `${key}.json`);
      const cached = await readCache(path, provider).catch(() => undefined);
      const [source] = matches;
      if (
        candidate.status !== "unknown" &&
        candidate.windows.some((window) => window.kind === "weekly")
      ) {
        const { observedAt } = candidate;
        if (
          !cached ||
          (Date.parse(cached.observedAt) <= Date.parse(observedAt) &&
            (cached.observedAt !== observedAt || cached.source?.checkedAt !== source?.checkedAt))
        ) {
          await writeCache(path, {
            observedAt,
            source,
            limits: auth.endpoint ? undefined : limits,
          }).catch(() => undefined);
        }
        return candidate;
      }
      if (!cached || candidate.status === "exhausted" || matches.length > 1) return candidate;
      if (
        candidate.status === "unknown" &&
        candidate.reason === "unverified-route" &&
        (!auth.endpoint || source?.accounts.length)
      )
        return candidate;
      // Recheck the cached snapshot against current routing, age and reset boundaries.
      const fallback = { ...provider, usageLimits: cached.limits };
      const [reading] = recommend(
        { ...request, weeklySummary: false },
        [fallback],
        cached.source ? [cached.source] : [],
        now,
      ).candidates;
      if (
        !reading ||
        reading.status === "unknown" ||
        !reading.windows.some((window) => window.kind === "weekly")
      )
        return candidate;
      const [display] = request.weeklySummary
        ? recommend(request, [fallback], cached.source ? [cached.source] : [], now).candidates
        : [reading];
      return { ...display, cached: true as const };
    }),
  );
  if (candidates.every((candidate, i) => candidate === result.candidates[i])) return result;
  const ranked = rankCandidates(request, candidates);
  // A cached display row cannot displace a live recommendation with weekly data.
  if (
    ranked.status === "ok" &&
    result.recommendation?.windows.some((window) => window.kind === "weekly")
  ) {
    return { ...ranked, recommendation: result.recommendation };
  }
  return ranked;
}
