# Magi

Magi gives agent orchestrators and CI three checks. Validate where a task can
run, find provider quota for it, and bind approval to the revisions reviewed.

## Install and run

```sh
bun add @xon333/magi
bun run magi pin --json
bun run magi quota --model MODEL --json
bun run magi route validate --manifest manifest.json --state state.json --target target.json --json
```

The pin command runs a synthetic demo and needs Go 1.27 or later. For quota,
replace `MODEL` with a slug from your local T3 configuration. Live quota reads
need Linux, T3 and `ss` from iproute2. For routing, start with the
[example input files](route/testdata/).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/magi-architecture-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/magi-architecture-light.svg">
  <img src="assets/magi-architecture-light.svg" alt="Magi's approval ledger, quota lookup and route validator take caller inputs and return decisions.">
</picture>

## Core reference

| Core | JSON contract | Guide | Use |
| --- | --- | --- | --- |
| Melchior | [`magi.pin.v1`](docs/contracts.md#magipinv1) | [Checkpin](checkpin/README.md) | Bind a final verdict and approval to a project, change, head and base. The CLI shows six demo scenarios. |
| Balthasar | [`magi.quota.v1`](docs/contracts.md#magiquotav1) | [Quota](quota/README.md) | Read local T3 quota and rank eligible provider instances. |
| Casper | [`magi.route.v1`](docs/contracts.md#magiroutev1) | [Route](route/README.md) | Match a proposed dispatch to the manifest, live project registration and active hub pin. |

Read the [JSON contracts](docs/contracts.md) before consuming CLI output.
The caller uses those results to decide whether to dispatch or settle work.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/magi-gate-sequence-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/magi-gate-sequence-light.svg">
  <img src="assets/magi-gate-sequence-light.svg" alt="An example sequence checks dispatch, quota and approval before the caller settles the work.">
</picture>

### Casper static topologies

Run `magi route <hub|neon|sol|luna|codex>` to print the named Mermaid example.
`magi graph <name>` is an alias.

| Example | What it shows |
| --- | --- |
| [`hub`](graphs/hub.mmd) | Identify the owning hub and choose a route. |
| [`neon`](graphs/neon.mmd) | Coordinate planning, policy and review. |
| [`sol`](graphs/sol.mmd) | Integrate work and verify delivery. |
| [`luna`](graphs/luna.mmd) | Run independent work in parallel. |
| [`codex`](graphs/codex.mmd) | Implement and verify a scoped change. |

## Non-goals

- No background daemon. The caller runs each check on demand.
- No stored credentials. Live quota reads use the caller's existing local setup.
- No merge side effects. The caller owns dispatch, approval verification and merges.

## Development

Run `./test.sh` on Linux with Go race support and Bun 1.3.14. It checks Go,
Bun, TypeScript and the CLI. Run `bun run scripts/gen-diagrams.ts` to rebuild
the four README diagrams.

## Releases

[`@xon333/magi`](https://www.npmjs.com/package/@xon333/magi) is public on npm.
[GitHub releases](https://github.com/Xon333/magi/releases) provide tagged source
archives.
