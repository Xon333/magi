import type { QuotaResult } from "./quota.ts";
import { DEFAULT_TIME_ZONE, resetTimeFields } from "./reset-time.ts";

type Candidates = QuotaResult["candidates"];
export type SummarySlot = { id: string; label: string; color?: number };
export type SummaryPool = {
  label: string;
  candidates: Candidates;
  slots?: readonly SummarySlot[];
  showNext?: boolean;
};
export type SummaryOptions = { now: number; color?: boolean; timeZone?: string };

const MISSING = "—";
const NEUTRAL = 90;

export function summaryUsesColor(
  force: boolean | undefined,
  tty: boolean | undefined,
  noColor: string | undefined,
) {
  return force === true || (tty === true && noColor === undefined);
}

function resetText(reset: number, now: number, clock: Intl.DateTimeFormat) {
  if (!Number.isFinite(reset)) return MISSING;
  const minutes = Math.floor((reset - now) / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  let countdown = "due";
  if (reset > now) {
    if (days) countdown = `${days}d${hours % 24}h`;
    else if (hours) countdown = `${hours}h${minutes % 60}m`;
    else countdown = minutes ? `${minutes}m` : "<1m";
  }
  return `${countdown} · ${clock.format(reset)}`;
}

export function formatModelWindows(
  windows: Array<{ label: string; remainingPercent: number; resetsAt?: string }>,
  timeZone = DEFAULT_TIME_ZONE,
) {
  return windows.map(({ label, remainingPercent, resetsAt }) => {
    const time = resetTimeFields(resetsAt, timeZone);
    const reset = time ? ` · API reset ${time.resetsAtDisplay} (${timeZone})` : "";
    return `  ${label} · ${remainingPercent.toFixed(2)}% remaining${reset}`;
  });
}

type AccountRow = {
  label: string;
  color?: number;
  remaining: string;
  reset: number;
  cached?: true;
};

function accountRows(slots: readonly SummarySlot[], candidates: Candidates): AccountRow[] {
  const byId = new Map(candidates.map((candidate) => [candidate.providerInstanceId, candidate]));
  const extras = candidates
    .filter(({ providerInstanceId }) => !slots.some(({ id }) => id === providerInstanceId))
    .map(({ providerInstanceId }) => ({
      id: providerInstanceId,
      label: providerInstanceId.replace(/[^\w./-]/g, "?"),
    }));
  return [...slots, ...extras].map((slot) => {
    const candidate = byId.get(slot.id);
    const windows = candidate?.status !== "unknown" ? (candidate?.windows ?? []) : [];
    const weekly = windows.reduce<(typeof windows)[number] | undefined>((tightest, window) => {
      if (window.kind !== "weekly") return tightest;
      return !tightest || window.remainingPercent < tightest.remainingPercent ? window : tightest;
    }, undefined);
    return {
      ...slot,
      remaining: weekly ? `${Number(weekly.remainingPercent.toFixed(2))}%` : MISSING,
      reset: Date.parse(weekly?.resetsAt ?? ""),
      cached: candidate?.status === "unknown" ? undefined : candidate?.cached,
    };
  });
}

export function formatSummary(
  pools: readonly SummaryPool[],
  { now, color = false, timeZone = DEFAULT_TIME_ZONE }: SummaryOptions,
) {
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  });
  const paint = (value: string, shade = NEUTRAL) =>
    color ? `\x1b[${shade}m${value}\x1b[39m` : value;
  const groups = pools.map(({ label, candidates, slots = [], showNext = false }) => {
    const accounts = accountRows(slots, candidates);
    if (!accounts.length) accounts.push({ label: MISSING, remaining: MISSING, reset: NaN });
    return { label, accounts, showNext };
  });
  const poolWidth = Math.max(20, ...groups.map(({ label }) => label.length));
  const accountWidth = Math.max(
    7,
    ...groups.flatMap(({ accounts }) => accounts.map(({ label }) => label.length)),
  );
  const resetHeader = `API reset (${timeZone})`;
  const header = `${"Pool".padEnd(poolWidth)}  ${"Account".padEnd(accountWidth)}  Weekly left  ${resetHeader}  Next reset`;
  const lines = [paint(header), paint("─".repeat(header.length))];
  for (const { label: name, accounts, showNext } of groups) {
    const next = accounts.reduce<(typeof accounts)[number] | undefined>(
      (first, account) =>
        Number.isFinite(account.reset) && (!first || account.reset < first.reset) ? account : first,
      undefined,
    );
    for (const [index, account] of accounts.entries()) {
      const pool = (index === 0 ? name : "").padEnd(poolWidth);
      const label = paint(account.label.padEnd(accountWidth), account.color);
      const shade = account.remaining === MISSING ? NEUTRAL : account.color;
      const remaining = paint(account.remaining.padStart(11), shade);
      const reset = resetText(account.reset, now, clock);
      const row = `${pool}  ${label}  ${remaining}  `;
      if (index === 0 && showNext) {
        const resetCell = reset + (account.cached ? " (cached)" : "");
        const nextLabel = next
          ? paint(`Next ${next.label}`, next.color)
          : paint(MISSING);
        lines.push(`${row}${paint(resetCell.padEnd(resetHeader.length))}  ${nextLabel}`);
      } else {
        lines.push(`${row}${paint(reset)}${account.cached ? " (cached)" : ""}`);
      }
    }
  }
  return lines.join("\n");
}
