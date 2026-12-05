export const DEFAULT_TIME_ZONE = "UTC";

function resetTimeFormatters(timeZone: string) {
  return {
    date: new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "short",
      day: "numeric",
    }),
    clock: new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      timeZoneName: "short",
    }),
  };
}

function formatResetTime(
  value: string | undefined,
  { date, clock }: ReturnType<typeof resetTimeFormatters>,
) {
  const instant = Date.parse(value ?? "");
  if (!Number.isFinite(instant)) return;
  return {
    resetsAtIso: new Date(instant).toISOString(),
    resetsAtDisplay: `${date.format(instant)}, ${clock.format(instant)}`,
  };
}

export function resetTimeFields(value: string | undefined, timeZone = DEFAULT_TIME_ZONE) {
  return formatResetTime(value, resetTimeFormatters(timeZone));
}

export function quotaResultJson<R, C, T extends { recommendation: R | null; candidates: C[] }>(
  result: T & { recommendation: R | null; candidates: C[] },
  timeZone = DEFAULT_TIME_ZONE,
) {
  const formatters = resetTimeFormatters(timeZone);
  function withResetTimes<W>(reading: W) {
    if (
      reading &&
      typeof reading === "object" &&
      "windows" in reading &&
      Array.isArray(reading.windows)
    ) {
      const windows = reading.windows.map((window: { resetsAt?: string }) => ({
        ...window,
        ...formatResetTime(window.resetsAt, formatters),
      }));
      return { ...reading, windows };
    }
    return reading;
  }
  return {
    ...result,
    recommendation: result.recommendation && withResetTimes(result.recommendation),
    candidates: result.candidates.map(withResetTimes),
  };
}
