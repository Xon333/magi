import { mkdir, writeFile } from "node:fs/promises";

const themes = {
  dark: {
    background: "#0d1117", surface: "#131922", card: "#0f141c",
    ink: "#e6edf3", muted: "#a1abb7", rule: "#303b4b", arrow: "#667990",
    melchior: "#3fb950", balthasar: "#e0aa37", casper: "#58a6ff", stop: "#ff7b72",
    stopFill: "#261a21",
  },
  light: {
    background: "#ffffff", surface: "#f6f8fa", card: "#fbfcfd",
    ink: "#1f2328", muted: "#59636e", rule: "#d0d7de", arrow: "#6e7781",
    melchior: "#1a7f37", balthasar: "#855900", casper: "#0969da", stop: "#b8202b",
    stopFill: "#fff2f3",
  },
};

type Palette = (typeof themes)[keyof typeof themes];

const cores = [
  {
    key: "melchior", name: "Melchior", module: "checkpin/ · Go",
    title: "Approval ledger", input: "Project, change, head and base",
    description: ["Records one final verdict per revision pair.", "Refuses stale revisions and duplicates."],
    command: "$ magi pin --json", schema: "magi.pin.v1",
  },
  {
    key: "balthasar", name: "Balthasar", module: "quota/ · Bun",
    title: "Quota headroom", input: "T3 snapshots and reset windows",
    description: ["Ranks eligible provider instances.", "Reports ok, exhausted or unknown."],
    command: "$ magi quota --json", schema: "magi.quota.v1",
  },
  {
    key: "casper", name: "Casper", module: "route/ · Bun",
    title: "Route validator", input: "Manifest, live state and target",
    description: ["Checks host, repository, root and hub pin.", "Supports shadow and enforce modes."],
    command: "$ magi route validate … --json", schema: "magi.route.v1",
  },
] as const;

const width = 920;
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

function frame(height: number, title: string, p: Palette, body: string[]) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title">
  <title id="title">${escape(title)}</title>
  <style>
    text { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  </style>
  <defs>
    <marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
      <path d="M1 1L7 4L1 7" fill="none" stroke="${p.arrow}" stroke-width="1.25"/>
    </marker>
    <marker id="stop" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
      <path d="M1 1L7 4L1 7" fill="none" stroke="${p.stop}" stroke-width="1.25"/>
    </marker>
  </defs>
  <rect width="${width}" height="${height}" fill="${p.background}"/>
  ${body.join("\n  ")}
</svg>
`;
}

function box(x: number, y: number, w: number, h: number, fill: string, stroke: string) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="7" fill="${fill}" stroke="${stroke}"/>`;
}

function text(x: number, y: number, value: string, fill: string, size: number,
  options: { mono?: boolean; bold?: boolean; end?: boolean } = {}) {
  const { mono, bold, end } = options;
  return `<text x="${x}" y="${y}" fill="${fill}" font-size="${size}"${mono ? ' class="mono"' : ""}${bold ? ' font-weight="700"' : ""}${end ? ' text-anchor="end"' : ""}>${escape(value)}</text>`;
}

function line(x: number, y: number, toX: number, toY: number, color: string, marker?: "arrow" | "stop") {
  return `<path d="M${x} ${y}L${toX} ${toY}" fill="none" stroke="${color}"${marker === "stop" ? ' stroke-dasharray="4 4"' : ""}${marker ? ` stroke-width="1.4" marker-end="url(#${marker})"` : ""}/>`;
}

const label = { mono: true, bold: true };

function architecture(p: Palette) {
  const body = [
    box(12, 12, 896, 66, p.surface, p.rule),
    text(32, 38, "CALLER / ORCHESTRATOR", p.muted, 12, label),
    text(32, 59, "T3 Code, CI or a custom runtime supplies state and owns execution.", p.ink, 14),
    text(888, 38, "@xon333/magi · MIT", p.muted, 12, { mono: true, end: true }),
  ];

  for (const [index, core] of cores.entries()) {
    const x = 12 + index * 304;
    const accent = p[core.key];
    body.push(
      line(x + 144, 78, x + 144, 108, p.arrow, "arrow"),
      box(x, 112, 288, 238, p.card, p.rule),
      line(x + 8, 113, x + 280, 113, accent),
      text(x + 18, 139, core.name.toUpperCase(), accent, 12, label),
      text(x + 270, 139, core.module, p.muted, 11, { mono: true, end: true }),
      text(x + 18, 166, core.title, p.ink, 18, { bold: true }),
      line(x + 18, 179, x + 270, 179, p.rule),
      text(x + 18, 200, "INPUT", p.muted, 11, label),
      text(x + 18, 219, core.input, p.ink, 13),
      text(x + 18, 247, core.description[0], p.muted, 12),
      text(x + 18, 265, core.description[1], p.muted, 12),
      box(x + 18, 282, 252, 51, p.surface, p.rule),
      text(x + 30, 302, core.command, p.ink, 12, { mono: true }),
      text(x + 30, 320, core.schema, accent, 11, label),
    );
  }

  body.push(
    box(12, 372, 896, 56, p.surface, p.rule),
    text(32, 394, "CALLER RESPONSIBILITY", p.muted, 11, label),
    text(32, 413, "Manage credentials, dispatch work and decide whether to merge.", p.ink, 13),
  );
  return frame(440, "Magi architecture and JSON contracts", p, body);
}

const steps = [
  {
    key: "casper", name: "Casper", title: "Validate dispatch",
    checks: ["Check project, repo and host.", "Verify root and active hub pin."],
    result: "allow → route", note: "magi.route.v1",
    stop: "REFUSE", reasons: ["Wrong host, hub or root.", "Enforce blocks. Shadow reports."],
  },
  {
    key: "balthasar", name: "Balthasar", title: "Check headroom",
    checks: ["Read quota and reset windows.", "Rank eligible instances."],
    result: "ok → recommendation", note: "magi.quota.v1",
    stop: "DEFER / HALT", reasons: ["Exhausted or unknown.", "Wait for a known reset."],
  },
  {
    key: "melchior", name: "Melchior", title: "Pin verdict",
    checks: ["Claim and check the revision.", "Supply verdict and approval."],
    result: "final or replayed", note: "Checkpin ledger",
    stop: "REFUSE", reasons: ["Stale revision or late verdict.", "Check the current revision."],
  },
] as const;

function sequence(p: Palette) {
  const body = [
    text(12, 31, "EXAMPLE GATE SEQUENCE", p.muted, 12, label),
    line(12, 45, 908, 45, p.rule),
  ];
  for (const [index, step] of steps.entries()) {
    const x = 12 + index * 260;
    const accent = p[step.key];
    body.push(
      box(x, 66, 222, 164, p.card, p.rule),
      line(x + 8, 67, x + 214, 67, accent),
      text(x + 16, 93, step.name.toUpperCase(), accent, 12, label),
      text(x + 16, 117, step.title, p.ink, 16, { bold: true }),
      text(x + 16, 141, step.checks[0], p.muted, 12),
      text(x + 16, 159, step.checks[1], p.muted, 12),
      line(x + 16, 174, x + 206, 174, p.rule),
      text(x + 16, 195, step.result, accent, 12, label),
      text(x + 16, 214, step.note, p.muted, 11, { mono: true }),
      line(x + 222, 148, x + 254, 148, p.arrow, "arrow"),
      line(x + 111, 230, x + 111, 265, p.stop, "stop"),
      box(x, 270, 222, 82, p.stopFill, p.stop),
      text(x + 16, 295, step.stop, p.stop, 11, label),
      text(x + 16, 316, step.reasons[0], p.ink, 12),
      text(x + 16, 334, step.reasons[1], p.ink, 12),
    );
  }
  body.push(
    box(792, 66, 116, 164, p.surface, p.arrow),
    text(806, 124, "CALLER", p.muted, 11, label),
    text(806, 148, "Settle", p.ink, 16, { bold: true }),
    text(806, 169, "Merge or", p.muted, 12),
    text(806, 187, "report", p.muted, 12),
  );
  return frame(364, "Example gate sequence from route validation to settlement", p, body);
}

await mkdir(new URL("../assets/", import.meta.url), { recursive: true });
for (const [theme, palette] of Object.entries(themes)) {
  await writeFile(new URL(`../assets/magi-architecture-${theme}.svg`, import.meta.url), architecture(palette));
  await writeFile(new URL(`../assets/magi-gate-sequence-${theme}.svg`, import.meta.url), sequence(palette));
}
