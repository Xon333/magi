import { once } from "node:events";
import { constants } from "node:fs";
import { open, readlink, stat } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { basename, join } from "node:path";
import { Agent, WebSocket } from "undici-websocket";
import { isProvider, isRecord, isSource, type Provider, type Source } from "./quota.ts";

const CONFIG_REQUEST_ID = "1";
const SETTINGS_REQUEST_ID = "2";
const SETTINGS_REQUEST = JSON.stringify({
  _tag: "Request",
  id: SETTINGS_REQUEST_ID,
  tag: "server.getSettings",
  headers: [],
  payload: {},
});
const RPC_TIMEOUT_MS = 3_000;
const AUTH_TIMEOUT_MS = 5_000;

type Snapshots = { providers: Provider[]; sources: Source[] };
type ServerRead = { providers?: Provider[]; sources?: Source[]; settings?: unknown };
type LocalSnapshots = {
  snapshot: Snapshots | null;
  checkUsageAccess: (instanceId: string) => Promise<boolean>;
  revoke: () => Promise<boolean>;
};
type ConfigEvent = {
  type: string;
  config?: { providers?: unknown };
  payload?: { sources?: unknown };
};
type RpcMessage =
  | { _tag: "Ping" | "Defect" | "ClientProtocolError" }
  | { _tag: "Exit"; requestId: string; exit?: { _tag: string; value?: unknown } }
  | { _tag: "Chunk"; requestId: string; values: ConfigEvent[] };

function usageAccess(
  settings: unknown,
  instanceId: string,
  driver: string,
): Provider["usageAccess"] {
  if (
    !isRecord(settings) ||
    !isRecord(settings.providerInstances) ||
    !Object.hasOwn(settings.providerInstances, instanceId)
  )
    return;
  const instance = settings.providerInstances[instanceId];
  const access =
    isRecord(instance) && instance.driver === driver ? instance.usageAccess : undefined;
  if (access === "allowed" || access === "denied") return access;
}

export async function readSnapshots(
  url: URL,
  token: string,
  connection: Socket,
  timeoutMs = RPC_TIMEOUT_MS,
): Promise<Snapshots | null> {
  const { providers, sources, settings } = await withVerifiedWebSocket(
    url,
    token,
    connection,
    (socket) => readServerState(socket, timeoutMs, "quota-and-settings"),
  );
  return providers
    ? {
        providers: providers.map((provider) => ({
          ...provider,
          usageAccess: usageAccess(settings, provider.instanceId, provider.driver),
        })),
        sources: sources ?? [],
      }
    : null;
}

async function withVerifiedWebSocket<T>(
  url: URL,
  token: string,
  connection: Socket,
  read: (socket: WebSocket) => Promise<T>,
): Promise<T> {
  // Undici can upgrade the exact TCP connection we already verified.
  let used = false;
  const dispatcher = new Agent({
    connect(options, callback) {
      queueMicrotask(() => {
        if (
          used ||
          connection.destroyed ||
          options.host !== url.host ||
          options.protocol !== "http:"
        ) {
          callback(new Error("No verified T3 connection"), null);
          return;
        }
        used = true;
        callback(null, connection);
      });
    },
  });
  try {
    const socket = new WebSocket(url, {
      dispatcher,
      headers: { Authorization: `Bearer ${token}` },
    });
    return await read(socket);
  } finally {
    await dispatcher.destroy();
  }
}

function readServerState(
  socket: WebSocket,
  timeoutMs: number,
  lookup: "quota-and-settings" | "settings",
): Promise<ServerRead> {
  return new Promise((resolve) => {
    let providers: Provider[] | undefined;
    let sources: Source[] | undefined;
    let settingsRequested = false;
    let settled = false;
    let timer = setTimeout(lookup === "settings" ? finish : requestSettings, timeoutMs);
    function finish(settings?: unknown) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (socket.readyState < WebSocket.CLOSING) socket.close();
      resolve({ providers, sources, settings });
    }
    function requestSettings() {
      if (settled || settingsRequested) return;
      if ((lookup === "quota-and-settings" && !providers) || socket.readyState !== WebSocket.OPEN)
        return finish();
      // The config stream can replay settings queued before its initial snapshot.
      // Ask T3 for current settings after collecting quota and use only that reply for consent.
      settingsRequested = true;
      clearTimeout(timer);
      timer = setTimeout(finish, timeoutMs);
      socket.send(SETTINGS_REQUEST);
    }
    function send(message: object) {
      socket.send(JSON.stringify(message));
    }
    socket.addEventListener("open", () => {
      if (lookup === "settings") return requestSettings();
      send({
        _tag: "Request",
        id: CONFIG_REQUEST_ID,
        tag: "subscribeServerConfig",
        headers: [],
        payload: { usageLimitSources: true, workspaceSnapshotsOnDemand: true },
      });
    });
    socket.addEventListener("error", () => finish());
    socket.addEventListener("close", () => finish());
    socket.addEventListener("message", ({ data }) => {
      if (settled) return;
      try {
        if (typeof data !== "string") throw new Error("Expected a text RPC message");
        const message = JSON.parse(data) as RpcMessage;
        if (message._tag === "Ping") return send({ _tag: "Pong" });
        if (message._tag === "Defect" || message._tag === "ClientProtocolError") return finish();
        if (!("requestId" in message)) return;
        if (
          settingsRequested &&
          message.requestId === SETTINGS_REQUEST_ID &&
          message._tag === "Exit"
        ) {
          return finish(message.exit?._tag === "Success" ? message.exit.value : undefined);
        }
        if (lookup === "settings" || message.requestId !== CONFIG_REQUEST_ID) return;
        if (message._tag === "Exit") return requestSettings();
        if (message._tag !== "Chunk") return;
        send({ _tag: "Ack", requestId: CONFIG_REQUEST_ID });
        if (settingsRequested) return;
        for (const event of message.values) {
          if (event.type === "snapshot") {
            const entries = event.config?.providers;
            if (!Array.isArray(entries) || !entries.every(isProvider))
              throw new Error("Invalid provider snapshot");
            providers = entries;
          }
          if (event.type === "usageLimitSourcesUpdated") {
            const entries = event.payload?.sources;
            if (!Array.isArray(entries) || !entries.every(isSource))
              throw new Error("Invalid quota source snapshot");
            sources = entries;
          }
        }
        if (providers && sources) requestSettings();
      } catch {
        if (!settingsRequested) providers = undefined;
        finish();
      }
    });
  });
}

export function originUrl(origin: string) {
  const url = new URL(origin);
  if (!["http:", "https:"].includes(url.protocol) || url.href !== `${url.origin}/`) {
    throw new Error("Expected an HTTP(S) origin");
  }
  return url;
}

async function readPrivateRuntime(baseDir: string) {
  const file = await open(
    join(baseDir, "userdata", "server-runtime.json"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== process.getuid?.() || info.mode & 0o077) return null;
    const runtime = JSON.parse(await file.readFile("utf8"));
    if (
      runtime?.version !== 1 ||
      typeof runtime.origin !== "string" ||
      typeof runtime.pid !== "number" ||
      !Number.isSafeInteger(runtime.pid) ||
      runtime.pid <= 0
    )
      return null;
    return { origin: runtime.origin, pid: runtime.pid };
  } finally {
    await file.close();
  }
}

export async function openVerifiedSocket(origin: URL, serverPid: number): Promise<Socket | null> {
  const hostname = origin.hostname.replace(/^\[(.*)\]$/, "$1");
  const port = Number(origin.port || 80);
  const signal = AbortSignal.timeout(RPC_TIMEOUT_MS);
  const socket = connect({ host: hostname, port });
  // A peer can close while T3 issues the lease, before Undici takes over.
  socket.on("error", () => {});
  let verified = false;
  try {
    await once(socket, "connect", { signal });
    const probe = Bun.spawn(
      [
        "/usr/bin/ss",
        "-Htnp",
        "state",
        "established",
        "sport",
        "=",
        `:${port}`,
        "and",
        "dport",
        "=",
        `:${socket.localPort}`,
      ],
      { stdout: "pipe", stderr: "ignore", signal },
    );
    const lines = (await new Response(probe.stdout).text()).trim().split("\n");
    if ((await probe.exited) !== 0 || lines.length !== 1) return null;
    const [, , local, remote] = lines[0].split(/\s+/);
    const pids = [...lines[0].matchAll(/\bpid=(\d+),fd=\d+\)/g)];
    verified =
      !socket.destroyed &&
      local === `${origin.hostname}:${port}` &&
      remote === `${origin.hostname}:${socket.localPort}` &&
      pids.length > 0 &&
      pids.every(([, pid]) => Number(pid) === serverPid);
    return verified ? socket : null;
  } finally {
    if (!verified) socket.destroy();
  }
}

export async function readLocalSnapshots(baseDir: string): Promise<LocalSnapshots | null> {
  if (process.platform !== "linux") return null;
  const runtime = await readPrivateRuntime(baseDir);
  if (!runtime) return null;
  const origin = originUrl(runtime.origin);
  if (origin.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(origin.hostname)) return null;
  const exe = `/proc/${runtime.pid}/exe`;
  if (basename(await readlink(exe)) !== "t3" || (await stat(exe)).uid !== process.getuid?.())
    return null;
  for (const attempt of [1, 2]) {
    const connection = await openCurrentRuntimeSocket(baseDir, runtime, origin).catch(() => null);
    if (!connection) continue;
    try {
      const read = await authorizeAndRead(baseDir, runtime, origin, connection).catch(() => null);
      if (read?.snapshot || attempt === 2) return read;
      if (read) await read.revoke();
    } finally {
      connection.destroy();
    }
  }
  return null;
}

async function authorizeAndRead(
  baseDir: string,
  runtime: { origin: string; pid: number },
  origin: URL,
  connection: Socket,
): Promise<LocalSnapshots | null> {
  const url = new URL("/ws?orchestrationProtocol=2", origin);
  url.protocol = "ws:";

  const auth = Bun.spawn(
    [
      "t3",
      "auth",
      "session",
      "issue",
      "--base-dir",
      baseDir,
      "--scope",
      "orchestration:read",
      "--ttl",
      "1m",
      "--label",
      "magi-quota",
      "--json",
    ],
    { stdout: "pipe", stderr: "ignore", signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) },
  );
  const lease = await new Response(auth.stdout).json();
  const sessionId = lease?.sessionId;
  if (typeof sessionId !== "string" || !sessionId) return null;
  const token =
    typeof lease.token === "string" && lease.token && !/\s/.test(lease.token)
      ? lease.token
      : undefined;
  const snapshot = await auth.exited
    .then((code) => (code === 0 && token ? readSnapshots(url, token, connection) : null))
    .catch(() => null);
  return {
    snapshot,
    async checkUsageAccess(instanceId) {
      if (!snapshot || !token) return false;
      const fresh = await openCurrentRuntimeSocket(baseDir, runtime, origin);
      if (!fresh) return false;
      try {
        const { settings } = await withVerifiedWebSocket(url, token, fresh, (socket) =>
          readServerState(socket, RPC_TIMEOUT_MS, "settings"),
        );
        return usageAccess(settings, instanceId, "antigravity") === "allowed";
      } finally {
        fresh.destroy();
      }
    },
    revoke: () => revokeSession(baseDir, runtime, origin, sessionId).catch(() => false),
  };
}

async function openCurrentRuntimeSocket(
  baseDir: string,
  runtime: { origin: string; pid: number },
  origin: URL,
) {
  const current = await readPrivateRuntime(baseDir);
  if (current?.pid !== runtime.pid || current.origin !== runtime.origin) return null;
  return openVerifiedSocket(origin, runtime.pid);
}

async function revokeSession(
  baseDir: string,
  runtime: { origin: string; pid: number },
  origin: URL,
  sessionId: string,
) {
  // The native CLI re-reads the runtime record and checks its server PID.
  const connection = await openCurrentRuntimeSocket(baseDir, runtime, origin);
  if (!connection) return false;
  try {
    const revoke = Bun.spawn(
      ["t3", "auth", "session", "revoke", "--base-dir", baseDir, sessionId],
      { stdout: "ignore", stderr: "ignore", signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) },
    );
    return (await revoke.exited) === 0;
  } finally {
    connection.destroy();
  }
}

export async function appendPrivateSnapshot(path: string, snapshot: unknown) {
  const file = await open(
    path,
    constants.O_WRONLY |
      constants.O_APPEND |
      constants.O_CREAT |
      constants.O_NOFOLLOW |
      constants.O_NONBLOCK,
    0o600,
  );
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== process.getuid?.() || info.mode & 0o077) {
      throw new Error("Quota snapshot must be a private regular file owned by the caller.");
    }
    await file.appendFile(JSON.stringify(snapshot) + "\n");
  } finally {
    await file.close();
  }
}
