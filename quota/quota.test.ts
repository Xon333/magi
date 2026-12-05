import { expect, test } from "bun:test";
import { recommend, recommendWithAntigravityUsage, type Provider, type Source } from "./quota.ts";

const NOW = Date.parse("2026-11-25T12:00:00Z");
const MODEL = "claude-example";
const CODEX_MODEL = "gpt-example";
const checkedAt = "2026-11-25T11:58:00.000Z";
const resetsAt = "2026-11-25T13:00:00.000Z";

const window = (id: string, usedPercent: number, kind = "weekly") => ({
  id,
  kind,
  label: id,
  usedPercent,
  resetsAt,
});
const provider = (instanceId: string, weekly = 70, session = 0): Provider => ({
  instanceId,
  driver: "antigravity",
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  models: [{ slug: MODEL, aliases: ["opus"] }],
  usageLimits: {
    checkedAt,
    windows: [
      window("3p-5h", session, "session"),
      window("3p-weekly", weekly),
      window("gemini-weekly", 100),
    ],
  },
});

test("ranks by the tightest applicable window and reports the observation and reset", () => {
  const result = recommend({ model: "opus" }, [provider("a", 80), provider("b", 10, 50)], [], NOW);
  expect(result.status).toBe("ok");
  expect(result.recommendation).toMatchObject({
    providerInstanceId: "b",
    headroomPercent: 50,
    observedAt: checkedAt,
  });
  expect(result.recommendation?.windows).toEqual([
    { id: "3p-5h", kind: "session", label: "3p-5h", remainingPercent: 50, resetsAt },
    { id: "3p-weekly", kind: "weekly", label: "3p-weekly", remainingPercent: 90, resetsAt },
  ]);
});

test("separates Argon, Carbon and other Gemini windows", () => {
  const account = provider("a");
  account.models = [{ slug: "ag/gemini-4-carbon" }];
  account.usageLimits!.windows.push(
    window("gemini-argon-weekly", 100),
    window("gemini-carbon-weekly", 12),
  );
  const result = recommend({ model: "ag/gemini-4-carbon" }, [account], [], NOW);
  expect(result.recommendation?.windows.map(({ id }) => id)).toEqual(["gemini-carbon-weekly"]);
});

test("uses the instance ID for ties and honors explicit pins", () => {
  const candidates = [provider("b", 5), provider("a", 5)];
  expect(recommend({ model: MODEL }, candidates, [], NOW).recommendation?.providerInstanceId).toBe(
    "a",
  );
  candidates[0] = provider("b", 95);
  expect(
    recommend({ model: MODEL, instance: "b" }, candidates, [], NOW).recommendation
      ?.providerInstanceId,
  ).toBe("b");
  const pin = recommend({ model: MODEL, instance: "c" }, candidates, [], NOW);
  expect(pin).toMatchObject({
    status: "unknown",
    reason: "pinned-instance-ineligible",
    recommendation: null,
  });
});

test("excludes disabled, missing, unready and unsupported instances", () => {
  const candidates = [
    { ...provider("disabled"), enabled: false },
    { ...provider("missing"), installed: false },
    { ...provider("warning"), status: "warning" },
    { ...provider("signed-out"), auth: { status: "unauthenticated" } },
    { ...provider("retained"), modelsRetained: true },
    { ...provider("unsupported-model"), models: [] },
  ];
  expect(recommend({ model: MODEL }, candidates, [], NOW).candidates).toEqual([]);
  expect(recommend({ model: MODEL, driver: "codex" }, [provider("a")], [], NOW).candidates).toEqual(
    [],
  );
});

test("returns unknown for missing quota, old or future observations, elapsed resets and failed probes", () => {
  const current = provider("a").usageLimits!;
  const fixtures: [Provider["usageLimits"], string][] = [
    [undefined, "snapshot-missing"],
    [{ ...current, windows: [] }, "snapshot-missing"],
    [{ ...current, checkedAt: "2026-11-25T11:44:59Z" }, "snapshot-stale"],
    [{ ...current, checkedAt: "2026-11-25T12:00:01Z" }, "snapshot-stale"],
    [
      { ...current, windows: [{ ...window("3p-5h", 100), resetsAt: "2026-11-25T11:59:00Z" }] },
      "snapshot-stale",
    ],
    [{ ...current, unavailable: { reason: "probeFailed" } }, "snapshot-unavailable"],
  ];
  for (const [usageLimits, reason] of fixtures) {
    const result = recommend({ model: MODEL }, [{ ...provider("a"), usageLimits }], [], NOW);
    expect(result).toMatchObject({ status: "unknown", reason, recommendation: null });
  }
});

test("reports exhausted separately and can rank fresh peers when another reading is unknown", () => {
  const spent = provider("spent", 100);
  const missing = { ...provider("missing"), usageLimits: undefined };
  expect(recommend({ model: MODEL }, [spent], [], NOW)).toMatchObject({
    status: "exhausted",
    recommendation: null,
  });
  expect(recommend({ model: MODEL }, [spent, missing], [], NOW).status).toBe("unknown");
  const result = recommend({ model: MODEL }, [spent, missing, provider("fresh")], [], NOW);
  expect(result.recommendation?.providerInstanceId).toBe("fresh");
  expect(
    result.candidates.find((candidate) => candidate.providerInstanceId === "missing")?.status,
  ).toBe("unknown");
});

test("respects T3 model and provider scopes on the windows", () => {
  const account = provider("a");
  account.driver = "codex";
  account.models = [{ slug: "openai/gpt-example" }];
  account.usageLimits!.windows = [
    { ...window("model", 100), modelIds: ["openai/another-model"] },
    { ...window("provider", 100), providerIds: ["another-provider"] },
    { ...window("shared", 25), providerIds: ["openai"] },
  ];
  const result = recommend({ model: "openai/gpt-example" }, [account], [], NOW);
  expect(result.recommendation?.headroomPercent).toBe(75);
});

test("recognizes a zero spend cap with no percentage windows", () => {
  const account = provider("a");
  account.usageLimits = { checkedAt, windows: [], zeroSpendCap: true };
  expect(recommend({ model: MODEL }, [account], [], NOW)).toMatchObject({
    status: "exhausted",
    candidates: [{ headroomPercent: 0 }],
  });
});

const providerOrigin = "https://proxy.example";
const sourceOrigin = "http://127.0.0.1:8317";
const codex: Provider = {
  ...provider("fixture-codex"),
  driver: "codex",
  auth: { endpoint: providerOrigin, status: "unknown" },
  models: [{ slug: CODEX_MODEL }],
  usageLimits: undefined,
};
const source: Source = {
  kind: "cliproxy",
  checkedAt,
  origin: sourceOrigin,
  accounts: [
    {
      driver: "codex",
      models: [CODEX_MODEL],
      usageLimits: { checkedAt, windows: [window("weekly", 34)] },
    },
    {
      driver: "codex",
      models: ["different-model"],
      usageLimits: { checkedAt, windows: [window("monthly", 100)] },
    },
  ],
};

test("requires an exact proxy route or an explicit origin alias and a matching model", () => {
  expect(recommend({ model: CODEX_MODEL }, [codex], [source], NOW)).toMatchObject({
    status: "unknown",
    reason: "unverified-route",
  });
  const directSource = { ...source, origin: providerOrigin };
  expect(
    recommend({ model: CODEX_MODEL }, [codex], [directSource], NOW).recommendation?.headroomPercent,
  ).toBe(66);
  const request = { model: CODEX_MODEL, routeAlias: { providerOrigin, sourceOrigin } };
  expect(recommend(request, [codex], [source], NOW).recommendation?.headroomPercent).toBe(66);
  expect(recommend(request, [codex], [source, directSource], NOW).status).toBe("unknown");
  expect(
    recommend(request, [codex], [{ ...source, accounts: source.accounts.slice(1) }], NOW).status,
  ).toBe("unknown");
});

test("checks every routed proxy account and rejects missing model listings or stale source data", () => {
  const request = { model: CODEX_MODEL, routeAlias: { providerOrigin, sourceOrigin } };
  const older = "2026-11-25T11:50:00.000Z";
  const weaker = {
    driver: "claudeAgent",
    models: [CODEX_MODEL],
    usageLimits: { checkedAt: older, windows: [window("weekly", 90)] },
  };
  const withAccounts = { ...source, accounts: [...source.accounts, weaker] };
  expect(recommend(request, [codex], [withAccounts], NOW).recommendation).toMatchObject({
    providerInstanceId: "fixture-codex",
    headroomPercent: 10,
    observedAt: older,
  });
  const unread = { ...source, accounts: [...source.accounts, { ...weaker, models: undefined }] };
  expect(recommend(request, [codex], [unread], NOW)).toMatchObject({
    status: "unknown",
    reason: "unverified-route",
  });
  for (const [usageLimits, reason] of [
    [undefined, "snapshot-missing"],
    [{ ...weaker.usageLimits, checkedAt: "2026-11-25T11:40:00Z" }, "snapshot-stale"],
    [{ ...weaker.usageLimits, unavailable: { reason: "probeFailed" } }, "snapshot-unavailable"],
  ] as const) {
    const uncovered = { ...source, accounts: [...source.accounts, { ...weaker, usageLimits }] };
    expect(recommend(request, [codex], [uncovered], NOW)).toMatchObject({
      status: "unknown",
      reason,
    });
  }
  const stale = { ...source, checkedAt: "2026-11-25T11:40:00Z" };
  expect(recommend(request, [codex], [stale], NOW)).toMatchObject({
    status: "unknown",
    reason: "snapshot-stale",
  });
  expect(recommend(request, [codex], [{ ...source, error: "probe failed" }], NOW)).toMatchObject({
    status: "unknown",
    reason: "snapshot-unavailable",
  });
});

test("reads eligible direct profiles in parallel once each and keeps applicable T3 quota", async () => {
  const gemini = "gemini-example";
  const direct: Provider = {
    ...provider("direct"),
    auth: { status: "authenticated", type: "oauth-personal" },
    models: [...provider("direct").models, { slug: gemini }],
    usageLimits: undefined,
    usageAccess: "allowed",
  };
  const partial = {
    ...direct,
    instanceId: "partial",
    usageLimits: { checkedAt, windows: [window("gemini-weekly", 30)] },
  };
  const excluded: Provider[] = [
    { ...direct, instanceId: "proxy", auth: { ...direct.auth, endpoint: sourceOrigin } },
    { ...direct, instanceId: "api-key", auth: { ...direct.auth, type: "gemini-api-key" } },
    { ...direct, instanceId: "fixture-codex", driver: "codex" },
    { ...direct, instanceId: "disabled", enabled: false },
    { ...direct, instanceId: "signed-out", auth: { ...direct.auth, status: "unauthenticated" } },
    { ...direct, instanceId: "other-model", models: [{ slug: "another-model" }] },
    {
      ...direct,
      instanceId: "stale",
      usageLimits: { ...partial.usageLimits, checkedAt: "2026-11-25T11:00:00Z" },
    },
    {
      ...direct,
      instanceId: "unavailable",
      usageLimits: { ...partial.usageLimits, unavailable: true },
    },
  ];
  const calls: string[] = [];
  const { promise: bothStarted, resolve } = Promise.withResolvers<void>();
  const [geminiResult, sharedResult] = await recommendWithAntigravityUsage(
    [{ model: gemini }, { model: "opus" }],
    [direct, partial, ...excluded],
    [{ ...source, accounts: [{ driver: "antigravity", models: [gemini, MODEL] }] }],
    async (id, usageAccess) => {
      expect(usageAccess).toBe("allowed");
      calls.push(id);
      if (calls.length === 2) resolve();
      await bothStarted;
      return { checkedAt, windows: [window("gemini-weekly", 50), window("3p-weekly", 25)] };
    },
    () => NOW,
  );
  expect(calls).toEqual(["direct", "partial"]);
  expect(geminiResult.recommendation).toMatchObject({
    providerInstanceId: "partial",
    headroomPercent: 70,
  });
  expect(sharedResult.recommendation).toMatchObject({
    providerInstanceId: "direct",
    headroomPercent: 75,
  });
});

test("reports missing consent for each direct profile that would need a fallback", async () => {
  const auth = { status: "authenticated", type: "oauth-personal" };
  const accounts: Provider[] = [
    { ...provider("allowed", 50), auth, usageLimits: undefined, usageAccess: "allowed" },
    { ...provider("denied"), auth, usageLimits: undefined, usageAccess: "denied" },
    { ...provider("unset"), auth, usageLimits: undefined },
    { ...provider("native", 70), auth, usageAccess: "denied" },
  ];
  const calls: string[] = [];
  const results = await recommendWithAntigravityUsage(
    [{ model: MODEL }, { model: MODEL, instance: "denied" }, { model: MODEL, instance: "unset" }],
    accounts,
    [],
    async (id) => {
      calls.push(id);
      return provider(id, 50).usageLimits;
    },
    () => NOW,
  );
  expect(calls).toEqual(["allowed"]);
  expect(results[0]).toMatchObject({
    status: "ok",
    recommendation: { providerInstanceId: "allowed" },
    candidates: [
      { providerInstanceId: "allowed", status: "available" },
      { providerInstanceId: "denied", status: "unknown", reason: "usage-access-required" },
      { providerInstanceId: "native", status: "available" },
      { providerInstanceId: "unset", status: "unknown", reason: "usage-access-required" },
    ],
  });
  for (const result of results.slice(1)) {
    expect(result).toMatchObject({
      status: "unknown",
      reason: "usage-access-required",
      recommendation: null,
    });
  }
});

test("honors a pin and preserves unknown for failed, missing and stale fallback quota", async () => {
  const pinned: Provider = {
    ...provider("pin"),
    auth: { status: "authenticated", type: "oauth-personal" },
    usageLimits: undefined,
    usageAccess: "allowed",
  };
  const requests = [{ model: MODEL, instance: pinned.instanceId, driver: pinned.driver }];
  const accounts = [pinned, { ...pinned, instanceId: "peer" }];
  const calls: string[] = [];
  const fixtures = [
    [undefined, "snapshot-missing"],
    [{ checkedAt, windows: [window("gemini-weekly", 0)] }, "snapshot-missing"],
    [
      { checkedAt, windows: [{ ...window("3p-weekly", 10), resetsAt: checkedAt }] },
      "snapshot-stale",
    ],
  ] as const;
  for (const [limits, reason] of fixtures) {
    const [result] = await recommendWithAntigravityUsage(
      requests,
      accounts,
      [],
      async (id) => {
        calls.push(id);
        if (!limits) throw new Error("usage command failed");
        return { ...limits, windows: [...limits.windows] };
      },
      () => NOW,
    );
    expect(result).toMatchObject({ status: "unknown", reason, recommendation: null });
  }
  expect(calls).toEqual(["pin", "pin", "pin"]);
});
