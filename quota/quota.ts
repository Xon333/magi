type Model = { slug: string; aliases?: string[] };
type Window = {
  id: string;
  kind: string;
  label: string;
  usedPercent: number;
  resetsAt?: string;
  modelIds?: string[];
  providerIds?: string[];
};
export type Limits = {
  checkedAt: string;
  windows: Window[];
  unavailable?: unknown;
  zeroSpendCap?: boolean;
};
export type Provider = {
  instanceId: string;
  driver: string;
  enabled: boolean;
  installed: boolean;
  status: string;
  auth: { status: string; endpoint?: string; type?: string };
  models: Model[];
  modelsRetained?: boolean;
  usageLimits?: Limits;
  usageAccess?: "allowed" | "denied";
};
type HubAccount = { driver: string; models?: string[]; usageLimits?: Limits };
export type Source = {
  kind: string;
  origin?: string;
  checkedAt: string;
  error?: string;
  accounts: HubAccount[];
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown) {
  return value === undefined || typeof value === "string";
}

function optionalStrings(value: unknown) {
  return (
    value === undefined || (Array.isArray(value) && value.every((item) => typeof item === "string"))
  );
}

function validLimits(value: unknown) {
  return (
    value === undefined ||
    (isRecord(value) &&
      typeof value.checkedAt === "string" &&
      (value.zeroSpendCap === undefined || typeof value.zeroSpendCap === "boolean") &&
      Array.isArray(value.windows) &&
      value.windows.every(
        (window: unknown) =>
          isRecord(window) &&
          typeof window.id === "string" &&
          typeof window.kind === "string" &&
          typeof window.label === "string" &&
          typeof window.usedPercent === "number" &&
          optionalString(window.resetsAt) &&
          optionalStrings(window.modelIds) &&
          optionalStrings(window.providerIds),
      ))
  );
}

export function isProvider(value: unknown): value is Provider {
  return (
    isRecord(value) &&
    typeof value.instanceId === "string" &&
    typeof value.driver === "string" &&
    typeof value.enabled === "boolean" &&
    typeof value.installed === "boolean" &&
    typeof value.status === "string" &&
    (value.modelsRetained === undefined || typeof value.modelsRetained === "boolean") &&
    isRecord(value.auth) &&
    typeof value.auth.status === "string" &&
    optionalString(value.auth.endpoint) &&
    optionalString(value.auth.type) &&
    Array.isArray(value.models) &&
    value.models.every(
      (model: unknown) =>
        isRecord(model) && typeof model.slug === "string" && optionalStrings(model.aliases),
    ) &&
    validLimits(value.usageLimits)
  );
}

export function isSource(value: unknown): value is Source {
  return (
    isRecord(value) &&
    typeof value.kind === "string" &&
    typeof value.checkedAt === "string" &&
    optionalString(value.origin) &&
    optionalString(value.error) &&
    Array.isArray(value.accounts) &&
    value.accounts.every(
      (account: unknown) =>
        isRecord(account) &&
        typeof account.driver === "string" &&
        optionalStrings(account.models) &&
        validLimits(account.usageLimits),
    )
  );
}

type RouteAlias = { providerOrigin: string; sourceOrigin: string };
export type Request = {
  model: string;
  instance?: string;
  driver?: string;
  routeAlias?: RouteAlias;
  weeklySummary?: boolean;
};
type UnknownReason =
  | "no-eligible-instance"
  | "pinned-instance-ineligible"
  | "unverified-route"
  | "usage-access-required"
  | "snapshot-unavailable"
  | "snapshot-stale"
  | "snapshot-missing";
type Reading = {
  status: "available" | "exhausted";
  observedAt: string;
  cached?: true;
  headroomPercent: number;
  windows: Array<Pick<Window, "id" | "kind" | "label" | "resetsAt"> & { remainingPercent: number }>;
};
export type QuotaResult = ReturnType<typeof recommend>;
const unknown = (reason: UnknownReason) => ({ status: "unknown" as const, reason });
type Quota = Reading | ReturnType<typeof unknown>;

// Three default T3 provider refresh intervals.
const MAX_AGE_MS = 15 * 60_000;

function fresh(checkedAt: string, now: number) {
  const age = now - Date.parse(checkedAt);
  return age >= 0 && age <= MAX_AGE_MS;
}

// Mirrors T3's antigravityWindowLimitsModel.
function antigravityFamily(id: string) {
  if (!id.startsWith("gemini")) return "shared";
  if (id.includes("argon")) return "argon";
  return id.includes("carbon") ? "carbon" : "gemini";
}

function applies(window: Window, driver: string, model: string) {
  if (window.modelIds && !window.modelIds.includes(model)) return false;
  if (window.providerIds && !window.providerIds.includes(model.split("/")[0])) return false;
  const base = model.slice(model.lastIndexOf("/") + 1);
  if (driver === "antigravity" && /^(gemini|claude|gpt)/.test(base)) {
    return antigravityFamily(window.id) === antigravityFamily(base);
  }
  // Mirrors T3's Claude model-scoped weekly allowance.
  const claudeWeeklyPrefix = "seven_day_";
  if (driver === "claudeAgent" && window.id.startsWith(claudeWeeklyPrefix)) {
    return model
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .includes(window.id.slice(claudeWeeklyPrefix.length));
  }
  return true;
}

function readQuota(
  accounts: Array<{ driver: string; limits?: Limits }>,
  model: string,
  now: number,
  weeklySummary: Request["weeklySummary"],
): Quota {
  const windows: Reading["windows"] = [];
  let headroomPercent = 100;
  let oldest = Infinity;
  for (const { driver, limits } of accounts) {
    if (!limits || !Array.isArray(limits.windows)) return unknown("snapshot-missing");
    if (limits.unavailable) return unknown("snapshot-unavailable");
    if (!fresh(limits.checkedAt, now)) return unknown("snapshot-stale");
    oldest = Math.min(oldest, Date.parse(limits.checkedAt));
    const applicable = limits.windows.filter(
      (window) => (!weeklySummary || window.kind === "weekly") && applies(window, driver, model),
    );
    if (!applicable.length && !limits.zeroSpendCap) return unknown("snapshot-missing");
    if (limits.zeroSpendCap) headroomPercent = 0;
    for (const { id, kind, label, usedPercent, resetsAt } of applicable) {
      if (!Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100) {
        return unknown("snapshot-missing");
      }
      // Ranking needs a new reading after reset. The table can show a recent timer as due.
      if (!weeklySummary && resetsAt !== undefined && !(Date.parse(resetsAt) > now)) {
        return unknown("snapshot-stale");
      }
      const remainingPercent = 100 - usedPercent;
      headroomPercent = Math.min(headroomPercent, remainingPercent);
      windows.push({
        id,
        kind,
        label,
        remainingPercent,
        ...(resetsAt === undefined ? {} : { resetsAt }),
      });
    }
  }
  return {
    status: headroomPercent > 0 ? "available" : "exhausted",
    observedAt: new Date(oldest).toISOString(),
    headroomPercent,
    windows,
  };
}

function providerQuota(
  provider: Provider,
  model: string,
  sources: Source[],
  { routeAlias: alias, weeklySummary }: Request,
  now: number,
): Quota {
  const endpoint = provider.auth.endpoint;
  if (!endpoint)
    return readQuota(
      [{ driver: provider.driver, limits: provider.usageLimits }],
      model,
      now,
      weeklySummary,
    );

  const matches = matchingProxySources(sources, endpoint, alias);
  if (matches.length !== 1) return unknown("unverified-route");
  const source = matches[0];
  if (source.error) return unknown("snapshot-unavailable");
  if (!fresh(source.checkedAt, now)) return unknown("snapshot-stale");

  // A driver name does not exclude an account from a shared proxy route.
  if (source.accounts.some((account) => !account.models)) return unknown("unverified-route");
  const full = model.replace(/\[1m\]$/i, "");
  const base = full.replace(/\([^)]*\)$/, "");
  const slug = source.accounts.some((account) => account.models?.includes(base)) ? base : full;
  const routed = source.accounts.filter((account) => account.models?.includes(slug));
  if (!routed.length) return unknown("unverified-route");
  return readQuota(
    routed.map((account) => ({ driver: account.driver, limits: account.usageLimits })),
    slug,
    now,
    weeklySummary,
  );
}

export function matchingProxySources(sources: Source[], endpoint: string, alias?: RouteAlias) {
  return sources.filter(
    (source) =>
      source.kind === "cliproxy" &&
      (source.origin === endpoint ||
        (alias?.providerOrigin === endpoint && source.origin === alias.sourceOrigin)),
  );
}

function modelSlug(models: Model[], name: string) {
  if (models.some((model) => model.slug === name)) return name;
  const aliases = models.filter((model) => model.aliases?.includes(name));
  return aliases.length === 1 ? aliases[0].slug : undefined;
}

function isDirectAntigravityOAuth(provider: Provider) {
  return (
    provider.driver === "antigravity" &&
    !provider.auth.endpoint &&
    provider.auth.type === "oauth-personal"
  );
}

type AntigravityReading = Limits | "usage-access-required";
export type AntigravityUsage = AntigravityReading | undefined;

export function recommend(
  request: Request,
  providers: Provider[],
  sources: Source[],
  now: number,
  fallback?: ReadonlyMap<string, AntigravityReading>,
) {
  const candidates = providers.flatMap((provider) => {
    if (
      (request.instance && request.instance !== provider.instanceId) ||
      (request.driver && request.driver !== provider.driver) ||
      !provider.enabled ||
      !provider.installed ||
      provider.status !== "ready" ||
      provider.auth.status === "unauthenticated" ||
      provider.modelsRetained
    )
      return [];
    const slug = modelSlug(provider.models, request.model);
    if (!slug) return [];
    const snapshot = providerQuota(provider, slug, sources, request, now);
    let quota = snapshot;
    if (
      isDirectAntigravityOAuth(provider) &&
      snapshot.status === "unknown" &&
      snapshot.reason === "snapshot-missing"
    ) {
      const reading = fallback?.get(provider.instanceId);
      if (provider.usageAccess !== "allowed" || reading === "usage-access-required") {
        quota = unknown("usage-access-required");
      } else if (reading) {
        quota = readQuota(
          [{ driver: provider.driver, limits: reading }],
          slug,
          now,
          request.weeklySummary,
        );
      }
    }
    return [
      {
        providerInstanceId: provider.instanceId,
        driver: provider.driver,
        ...quota,
      },
    ];
  });
  return rankCandidates(request, candidates);
}

export function rankCandidates(
  request: Request,
  candidates: Array<Quota & { providerInstanceId: string; driver: string }>,
) {
  candidates.sort((a, b) => a.providerInstanceId.localeCompare(b.providerInstanceId, "en"));
  let recommendation: (Reading & { providerInstanceId: string; driver: string }) | null = null;
  for (const candidate of candidates) {
    if (candidate.status !== "available") continue;
    if (!recommendation || candidate.headroomPercent > recommendation.headroomPercent) {
      recommendation = candidate;
    }
  }
  if (recommendation) return { status: "ok" as const, recommendation, candidates };
  const unresolved = candidates.find((candidate) => candidate.status === "unknown");
  if (unresolved?.status === "unknown")
    return { ...unknown(unresolved.reason), recommendation, candidates };
  if (candidates.length) return { status: "exhausted" as const, recommendation, candidates };
  return {
    ...unknown(request.instance ? "pinned-instance-ineligible" : "no-eligible-instance"),
    recommendation,
    candidates,
  };
}

export async function recommendWithAntigravityUsage(
  requests: Request[],
  providers: Provider[],
  sources: Source[],
  readUsage: (
    instanceId: string,
    usageAccess: Provider["usageAccess"],
  ) => Promise<AntigravityUsage>,
  now = Date.now,
) {
  const observedAt = now();
  const results = requests.map((request) => recommend(request, providers, sources, observedAt));
  const missing = new Set(
    results.flatMap(({ candidates }) =>
      candidates.flatMap((candidate) =>
        candidate.status === "unknown" && candidate.reason === "snapshot-missing"
          ? [candidate.providerInstanceId]
          : [],
      ),
    ),
  );
  const fallback = new Map<string, AntigravityReading>();
  await Promise.all(
    providers.map(async (provider) => {
      if (
        !missing.has(provider.instanceId) ||
        !isDirectAntigravityOAuth(provider) ||
        provider.usageAccess !== "allowed"
      )
        return;
      const reading = await readUsage(provider.instanceId, provider.usageAccess).catch(
        () => undefined,
      );
      if (reading) fallback.set(provider.instanceId, reading);
    }),
  );
  if (!fallback.size) return results;
  const checkedAt = now();
  return requests.map((request) => recommend(request, providers, sources, checkedAt, fallback));
}
