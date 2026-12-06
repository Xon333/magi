# Magi quota

Magi reads quota from a local T3 server on Linux. It ranks eligible provider
instances for each requested model. Use the reported status, recommendation,
and observation time when deciding whether to start work.

## Run a lookup

Replace `MODEL`, `OTHER_MODEL`, `INSTANCE` and `DRIVER` with values from
your local T3 configuration.

~~~sh
./bin/magi quota --env local --model MODEL --json
./bin/magi quota --model MODEL --instance INSTANCE --driver DRIVER --json
./bin/magi quota --pool primary=MODEL --pool secondary=OTHER_MODEL,DRIVER
./bin/magi quota --help
~~~

`--env local` selects the local T3 server. It is the default and the only
supported environment. `--help` (or `-h`) prints usage and exits 0.

Use `--route-alias PROVIDER_ORIGIN=SOURCE_ORIGIN` to map a verified provider
origin to its CLIProxyAPI quota source when the origins differ. Both values
must be HTTP(S) origins. The mapping applies to the model or pools in that call.

Repeat `--pool NAME=MODEL[,DRIVER]` for as many named pools as you need.
`--all` prints the configured pools, which is also the default without
`--model`. No pools are configured by default. In JSON, a model lookup
returns its result fields at the top level and a summary returns results
under `pools`. Both report `schema: "magi.quota.v1"` and `env: "local"`.
With no configured pools, `pools` is an empty object.

The exit code is 0 when Magi reports a result. Check each result's
`status` before using the recommendation. An `ok` result recommends an
eligible candidate. `exhausted` reports measured zero headroom. `unknown`
includes a `reason` code for the missing or unverified reading.

Invalid arguments exit 2. A failed snapshot write exits 1. Use `--json` for
a single JSON value on stdout.

Window reset times use UTC by default. Set `--time-zone` to an IANA zone
to change the display. JSON includes `resetsAtIso` and `resetsAtDisplay`
for windows with known reset times. `--color` forces color in the table.

## Permissions and local state

Run as the user who owns the T3 process and runtime record. Install the T3
CLI and iproute2. Magi reads the runtime record under `T3CODE_HOME` or
`~/.t3` and verifies the local socket before issuing a short-lived read
session. It revokes that session after reading quota. Enable Usage access in
T3 for any provider instance that needs it. The Antigravity OAuth fallback
rechecks that grant before it copies credentials into an isolated temporary
directory for the managed usage command. It removes the temporary directory
when the command finishes.

A pool table can show a recent cached Codex reading, marked `(cached)`.
The display cache uses `magi/codex-display` under `XDG_STATE_HOME` or
`~/.local/state`. To choose another private state directory, pass
`--state-dir DIR` and Magi uses `DIR/codex-display`. Model lookups and JSON
use live T3 snapshots.

To append a report to a private regular file owned by the caller, use
`--json --snapshot-jsonl PATH`. Each line adds a `capturedAt` timestamp to
the stdout result. Choose a directory you control. Reports can include
provider instance IDs and usage data from your local configuration.

## Bun library

Import from `@xon333/magi/quota`. Pass the model, provider snapshots, quota
source snapshots and current time to `recommend`. Pass an explicit T3 base
directory to `readLocalSnapshots` and revoke the session in a `finally`
block. For tables, pass each pool's label, candidates and optional named
provider slots to `formatSummary`. The table takes explicit display options.
`keepCodexDisplay` requires a state directory. Use it for display only.
