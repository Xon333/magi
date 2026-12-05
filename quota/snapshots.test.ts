import { expect, mock, setDefaultTimeout, test } from "bun:test";
import { once } from "node:events";
import { connect, createServer } from "node:net";
import { recommendWithAntigravityUsage } from "./quota.ts";
import { openVerifiedSocket, originUrl, readSnapshots } from "./snapshots.ts";

// Allow a loaded runner to schedule both sides of the fixture connection.
const FIXTURE_RPC_TIMEOUT_MS = 10_000;
setDefaultTimeout(30_000);

const providers = [
  {
    instanceId: "fixture-provider",
    driver: "antigravity",
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated", type: "oauth-personal" },
    models: [{ slug: "gemini" }],
  },
];
const sources = [{ kind: "cliproxy", checkedAt: "2026-11-25T12:00:00Z", accounts: [] }];

async function canBindIpv6Loopback() {
  // Bun.serve reports EADDRINUSE even when the IPv6 loopback address is unavailable.
  const server = createServer();
  try {
    await once(server.listen(0, "::1"), "listening");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EADDRNOTAVAIL" || code === "EAFNOSUPPORT") return false;
    throw error;
  }
  await once(server.close(), "close");
  return true;
}

async function readFixture(
  providerEntries: unknown,
  sourceEntries: unknown,
  {
    hostname = "127.0.0.1",
    settings,
    updatesBeforeSources = [],
    updatesAfterSources = [],
    currentSettings,
  }: {
    hostname?: string;
    settings?: unknown;
    updatesBeforeSources?: unknown[];
    updatesAfterSources?: unknown[];
    currentSettings?: unknown;
  } = {},
) {
  const requests: unknown[] = [];
  const auth: Array<string | null> = [];
  let sentSources = false;
  const { promise: closed, resolve: markClosed } = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname,
    port: 0,
    fetch(request, server) {
      auth.push(request.headers.get("Authorization"));
      if (server.upgrade(request)) return;
      return new Response(null, { status: 400 });
    },
    websocket: {
      message(socket, data) {
        const message = JSON.parse(String(data));
        requests.push(message);
        const sendChunk = (event: unknown) =>
          socket.send(
            JSON.stringify({
              _tag: "Chunk",
              requestId: "1",
              values: [event],
            }),
          );
        if (message._tag === "Request" && message.tag === "subscribeServerConfig") {
          socket.send(JSON.stringify({ _tag: "Ping" }));
          sendChunk({ type: "snapshot", config: { providers: providerEntries, settings } });
        }
        if (message._tag === "Ack" && !sentSources) {
          sentSources = true;
          for (const settings of updatesBeforeSources)
            sendChunk({ type: "settingsUpdated", payload: { settings } });
          sendChunk({ type: "usageLimitSourcesUpdated", payload: { sources: sourceEntries } });
          for (const settings of updatesAfterSources)
            sendChunk({ type: "settingsUpdated", payload: { settings } });
        }
        if (message._tag === "Request" && message.tag === "server.getSettings") {
          socket.send(
            JSON.stringify({
              _tag: "Exit",
              requestId: message.id,
              exit:
                currentSettings === undefined
                  ? { _tag: "Failure", cause: [] }
                  : { _tag: "Success", value: currentSettings },
            }),
          );
        }
      },
      close() {
        markClosed();
      },
    },
  });
  const connection = connect({ host: hostname, port: Number(server.url.port) });
  try {
    await once(connection, "connect");
    const url = new URL("/ws", server.url);
    url.protocol = "ws:";
    const result = await readSnapshots(url, "fixture-token", connection, FIXTURE_RPC_TIMEOUT_MS);
    const streamClosed = await Promise.race([
      closed.then(() => true),
      Bun.sleep(1_000).then(() => false),
    ]);
    return { result, auth, requests, streamClosed };
  } finally {
    connection.destroy();
    void server.stop(true);
  }
}

const ipv6Loopback = await canBindIpv6Loopback();
for (const hostname of ["127.0.0.1", "::1"]) {
  test.skipIf(hostname === "::1" && !ipv6Loopback)(
    `reads and closes the config stream on ${hostname}`,
    async () => {
      const { result, auth, requests, streamClosed } = await readFixture(providers, sources, {
        hostname,
      });
      expect(result).toEqual({ providers, sources });
      expect(auth).toEqual(["Bearer fixture-token"]);
      expect(requests.slice(0, 5)).toEqual([
        {
          _tag: "Request",
          id: "1",
          tag: "subscribeServerConfig",
          headers: [],
          payload: { usageLimitSources: true, workspaceSnapshotsOnDemand: true },
        },
        { _tag: "Pong" },
        { _tag: "Ack", requestId: "1" },
        { _tag: "Ack", requestId: "1" },
        { _tag: "Request", id: "2", tag: "server.getSettings", headers: [], payload: {} },
      ]);
      expect(streamClosed).toBe(true);
    },
  );
}

test("uses only a recognized usage grant from settings for the matching provider instance", async () => {
  const ids = ["allowed", "denied", "unset", "wrong-driver", "invalid"];
  const entries = ids.map((instanceId) => ({
    ...providers[0],
    instanceId,
    usageAccess: "allowed",
  }));
  const settings = {
    providerInstances: {
      allowed: { driver: "antigravity", usageAccess: "allowed" },
      denied: { driver: "antigravity", usageAccess: "denied" },
      "wrong-driver": { driver: "codex", usageAccess: "allowed" },
      invalid: { driver: "antigravity", usageAccess: true },
    },
  };
  const { result } = await readFixture(entries, sources, { currentSettings: settings });
  expect(result?.providers.map(({ usageAccess }) => usageAccess)).toEqual([
    "allowed",
    "denied",
    undefined,
    undefined,
    undefined,
  ]);
  const legacy = await readFixture(entries, sources, { currentSettings: {} });
  expect(legacy.result?.providers.map(({ usageAccess }) => usageAccess)).toEqual(
    ids.map(() => undefined),
  );
});

test("a failed current settings request leaves every fallback grant unset", async () => {
  const settings = {
    providerInstances: { "fixture-provider": { driver: "antigravity", usageAccess: "allowed" } },
  };
  const { result } = await readFixture(providers, sources, { settings });
  expect(result).toEqual({ providers, sources });
});

test("a queued grant before quota sources cannot trigger an OAuth fallback after revocation", async () => {
  const denied = {
    providerInstances: { "fixture-provider": { driver: "antigravity", usageAccess: "denied" } },
  };
  const allowed = {
    providerInstances: { "fixture-provider": { driver: "antigravity", usageAccess: "allowed" } },
  };
  const { result } = await readFixture(providers, sources, {
    settings: denied,
    updatesBeforeSources: [allowed],
    updatesAfterSources: [denied],
    currentSettings: denied,
  });
  if (!result) throw new Error("Expected a quota snapshot");
  expect(result.providers[0]?.usageAccess).toBe("denied");
  const readUsage = mock(async () => undefined);
  const [recommendation] = await recommendWithAntigravityUsage(
    [{ model: "gemini" }],
    result.providers,
    result.sources,
    readUsage,
  );
  expect(readUsage).not.toHaveBeenCalled();
  expect(recommendation).toMatchObject({ status: "unknown", reason: "usage-access-required" });
});

test("rejects malformed nested providers and sources without accepting a partial snapshot", async () => {
  const fixtures = [
    [[{ ...providers[0], auth: undefined }], sources],
    [providers, [{ ...sources[0], accounts: undefined }]],
    [providers, [{ ...sources[0], accounts: [{ driver: "codex", models: [null] }] }]],
  ];
  for (const [providerEntries, sourceEntries] of fixtures) {
    expect((await readFixture(providerEntries, sourceEntries)).result).toBeNull();
  }
});

const linuxTest = test.skipIf(process.platform !== "linux");

linuxTest("only accepts the connection owned by the recorded PID", async () => {
  let receivedBytes = 0;
  const server = createServer((socket) => {
    socket.on("data", (data) => {
      receivedBytes += data.length;
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP fixture listener");
  try {
    const origin = new URL(`http://127.0.0.1:${address.port}`);
    expect(await openVerifiedSocket(origin, process.pid + 1)).toBeNull();
    expect(receivedBytes).toBe(0);
    const verified = await openVerifiedSocket(origin, process.pid);
    expect(verified).not.toBeNull();
    verified?.destroy();
  } finally {
    server.close();
  }
});

linuxTest("an ended verified connection never triggers a fresh bearer request", async () => {
  let requests = 0;
  const server = createServer((socket) => {
    socket.on("data", () => {
      requests++;
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP fixture listener");
  try {
    const origin = new URL(`http://127.0.0.1:${address.port}`);
    const verified = await openVerifiedSocket(origin, process.pid);
    if (!verified) throw new Error("Expected a verified connection");
    verified.destroy();
    expect(
      await readSnapshots(new URL(`ws://${origin.host}/ws`), "fixture-token", verified, 500),
    ).toBeNull();
    expect(requests).toBe(0);
  } finally {
    server.close();
  }
});

test("accepts only an HTTP(S) origin for local runtime or an explicit alias", () => {
  expect(originUrl("https://proxy.example/").origin).toBe("https://proxy.example");
  for (const invalid of [
    "ftp://proxy.example",
    "https://user@proxy.example",
    "https://proxy.example/path",
    "https://proxy.example?query",
    "https://proxy.example#fragment",
  ]) {
    expect(() => originUrl(invalid)).toThrow();
  }
});
