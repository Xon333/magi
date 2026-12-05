import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keepCodexDisplay } from "./codex-display.ts";
import { recommend, type Provider, type Source } from "./quota.ts";
import { formatSummary } from "./summary.ts";

test("reuses good Codex quota across refreshes and preserves the observation time", async () => {
  const dir = await mkdtemp(`${tmpdir()}/magi-quota-codex-`);
  const checkedAt = "2026-12-02T17:00:00Z";
  const resetsAt = "2026-12-02T17:10:00Z";
  const now = Date.parse(checkedAt) + 60_000;
  const request = { model: "gpt-example", driver: "codex" };
  const provider: Provider = {
    instanceId: "fixture-codex",
    driver: "codex",
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated", type: "oauth" },
    usageAccess: "allowed",
    models: [{ slug: request.model }],
    usageLimits: {
      checkedAt,
      windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 10, resetsAt }],
    },
  };
  const refresh = (entry: Provider, at = now, baseDir = "/t3-home") =>
    keepCodexDisplay(baseDir, request, recommend(request, [entry], [], at), [entry], [], at, dir);
  const missing = { ...provider, usageLimits: undefined };
  try {
    expect((await refresh(missing)).status).toBe("unknown");
    const live = await refresh(provider);
    expect(live.recommendation?.cached).toBeUndefined();
    const otherState = join(dir, "another-namespace");
    expect(
      (await keepCodexDisplay(
        "/t3-home", request, recommend(request, [missing], [], now),
        [missing], [], now, otherState,
      )).status,
    ).toBe("unknown");
    const cacheDir = join(dir, "codex-display");
    expect((await stat(cacheDir)).mode & 0o777).toBe(0o700);
    const [file] = await readdir(cacheDir);
    expect((await stat(join(cacheDir, file))).mode & 0o777).toBe(0o600);
    for (const usageLimits of [
      undefined,
      { checkedAt, windows: [] },
      { checkedAt, windows: [], unavailable: { detail: "timeout" } },
      {
        checkedAt,
        windows: [{ id: "session", kind: "session", label: "Session", usedPercent: 50 }],
      },
    ]) {
      const recovered = await refresh({ ...provider, usageLimits });
      expect(recovered.recommendation).toMatchObject({
        cached: true,
        headroomPercent: 90,
        observedAt: "2026-12-02T17:00:00.000Z",
      });
      expect(recovered.candidates).toEqual([recovered.recommendation!]);
    }
    expect((await refresh(missing, Date.parse(resetsAt))).status).toBe("unknown");
    const zeroCap = await refresh({
      ...provider,
      usageLimits: { checkedAt, windows: [], zeroSpendCap: true },
    });
    expect(zeroCap.status).toBe("exhausted");
    expect(zeroCap.candidates[0]).not.toHaveProperty("cached");
    expect((await refresh({ ...missing, usageAccess: "denied" })).status).toBe("unknown");
    expect((await refresh({ ...missing, usageAccess: undefined })).status).toBe("unknown");
    expect((await refresh(missing, now, "/other-t3-home")).status).toBe("unknown");

    const newLimits = {
      checkedAt: new Date(now).toISOString(),
      windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 100 }],
    };
    expect((await refresh({ ...provider, usageLimits: newLimits })).status).toBe("exhausted");
    expect((await refresh(missing)).candidates[0]).toMatchObject({
      cached: true,
      headroomPercent: 0,
    });
    expect((await refresh(missing, now + 15 * 60_000 + 1)).status).toBe("unknown");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("keeps the proxy-backed Codex bar during transient source failures", async () => {
  const dir = await mkdtemp(`${tmpdir()}/magi-quota-proxy-`);
  const checkedAt = "2026-12-02T17:00:00Z";
  const now = Date.parse(checkedAt) + 60_000;
  const request = { model: "gpt-example", driver: "codex", weeklySummary: true };
  const provider: Provider = {
    instanceId: "fixture-codex",
    driver: "codex",
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated", endpoint: "https://proxy.example" },
    usageAccess: "allowed",
    models: [{ slug: request.model }],
  };
  const source: Source = {
    origin: provider.auth.endpoint,
    kind: "cliproxy",
    checkedAt,
    accounts: [
      {
        driver: "codex",
        models: [request.model],
        usageLimits: {
          checkedAt,
          windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 10 }],
        },
      },
    ],
  };
  const refresh = (sources: Source[], entry = provider) =>
    keepCodexDisplay(
      "/t3-home",
      request,
      recommend(request, [entry], sources, now),
      [entry],
      sources,
      now,
      dir,
    );
  try {
    expect((await refresh([source])).recommendation?.cached).toBeUndefined();
    for (const sources of [[], [{ ...source, error: "timeout" }], [{ ...source, accounts: [] }]]) {
      const codex = await refresh(sources);
      expect(codex.recommendation).toMatchObject({ cached: true, headroomPercent: 90 });
      expect(formatSummary([{ label: "Codex", candidates: codex.candidates }], { now })).toMatch(
        /^Codex .*90% .*\(cached\)$/m,
      );
    }
    expect((await refresh([source, source])).status).toBe("unknown");
    const changed = { ...source, accounts: [{ ...source.accounts[0], models: ["other"] }] };
    expect((await refresh([changed])).status).toBe("unknown");
    expect((await refresh([], { ...provider, usageAccess: "denied" })).status).toBe("unknown");
    expect(
      (
        await refresh([], {
          ...provider,
          auth: { ...provider.auth, endpoint: "https://other.example" },
        })
      ).status,
    ).toBe("unknown");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
