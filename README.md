# Magi

Magi is a three-core orchestration kit combining an in-process Checkpin
approval ledger (**Melchior**), local T3 quota reading and ranking
(**Balthasar**), and static routing topologies (**Casper**).

![Magi — Three-Core Orchestration Kit: Melchior (MAGI-01), Balthasar (MAGI-02), and Casper (MAGI-03)](assets/magi-triad.svg)

## The Three Cores

| Core | ID | Command | Package | Role |
| --- | --- | --- | --- | --- |
| **Melchior** | `MAGI-01` | `magi pin` / `magi checkpin` | [`checkpin/`](checkpin/README.md) | Approval-to-revision ledger binding verdicts and approvals to `(project, change, head, base)`. Runs six synthetic demo scenarios via the CLI. |
| **Balthasar** | `MAGI-02` | `magi quota` | [`quota/`](quota/README.md) | Reads local T3 provider quota snapshots and ranks eligible instances (`ok`, `exhausted`, `unknown`) for selected models and pools. |
| **Casper** | `MAGI-03` | `magi route` / `magi graph` | [`graphs/`](graphs/) | Static routing topologies (`hub`, `neon`, `sol`, `luna`, `codex`) printed as raw Mermaid source for inspection or tooling. |

## Routing & Verification Overview

The diagram below summarizes how requests move through an owning domain hub,
**Casper's** route topologies, **Balthasar's** quota headroom gate, and
**Melchior's** Checkpin ledger before settlement.

![Magi — Routing and Verification Flow](assets/routing-overview.svg)

In `v0.1.0`, callers enforce workflow rules. `magi pin` runs the in-process
ledger demo, `magi quota` reports local quota and ranks candidates, and
`magi route` prints a static topology. There is no live global enforcement daemon.

### Casper topologies

| Diagram | When to use it |
| --- | --- |
| [Hub](docs/diagrams/hub.svg) | Confirm project authority, select a route, or open a Focus Desk for a multi-turn sprint. |
| [Neon](docs/diagrams/neon.svg) | Handle synthesis, policy & authoritative review/coordination. |
| [Sol](docs/diagrams/sol.svg) | Coordinate waves, verify integration, and own approved delivery. |
| [Luna](docs/diagrams/luna.svg) | Run independent shards in parallel within quota and host limits. |
| [Codex](docs/diagrams/codex.svg) | Implement scoped changes and verify acceptance before delivery. |

A Focus Desk delegates to role-matched workers and reviewers across providers,
including Codex (Sol, Luna, Astra) and Antigravity (Neon, Opus, Sonnet).

Each diagram summarizes its route. `magi route <name>` prints the Mermaid
source from `graphs/`.

## Run from a checkout

Use Go 1.27 or later for **Melchior** (`checkpin/`). Use Bun 1.3.14 for
**Balthasar** (`quota/`). Live quota reads require Linux, a local T3
installation, and `ss` from iproute2.

~~~sh
bun install --frozen-lockfile --ignore-scripts
./bin/magi pin
./bin/magi route hub
./bin/magi quota --model MODEL --json
~~~

Replace `MODEL` with a slug your T3 provider lists. See the
[Checkpin guide](checkpin/README.md) for Melchior's ledger contract and refusal
reasons, and the [quota guide](quota/README.md) for Balthasar's grants, pools,
and JSONL snapshots.

Run `./test.sh` on Linux with Go race support, Bun, and iproute2. It verifies
Go, quota tests, TypeScript, and the `bin/magi` CLI against synthetic fixtures.

## Releases

The initial Git release is `v0.1.0`, matching the version in `package.json`.
The Bun package is marked private; releases are distributed as tagged Git
archives.

To cut or verify a release archive for a reviewed tag (for example `v0.1.0`):

~~~sh
git archive --prefix=magi-0.1.0/ --format=tar.gz -o magi-0.1.0.tar.gz v0.1.0
sha256sum magi-0.1.0.tar.gz
~~~

Check the archive manifest against the reviewed tree, unpack it in a clean
directory, and run `./test.sh` before publishing the archive and checksum.
