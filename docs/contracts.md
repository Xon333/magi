# Magi JSON contracts

Each command with `--json` emits one JSON object on stdout. Read `schema`
before interpreting the other fields. Accept added fields and treat unknown
schema IDs or outcomes as unsupported. A zero exit code means the command
produced a result. Read the result before acting. Command errors exit nonzero,
with diagnostics on stderr and empty stdout.

## `magi.pin.v1`

`magi pin --json` emits `{schema, mode: "demo", scenarios}`. Each scenario has
an integer `id` from 1 to 6 and a `decisions` array in ledger finish order.

| Field | Meaning |
| --- | --- |
| `key` | Normalized comparison with four strings, `project`, `change`, `head` and `base`. |
| `runId` | Opaque run identifier. |
| `status` | `final`, `replayed` or `refused`. |
| `seq` | Present for `final` and `replayed`. An unsigned decimal string preserves the full sequence range. Replays keep the original sequence. |
| `reason`, `detail` | For `refused`, `reason` is a stable refusal code and optional `detail` is display text. |

The CLI uses synthetic inputs. For live approval, use the
[Checkpin ledger](../checkpin/README.md) with caller-verified approval and current revisions.

## `magi.quota.v1`

`magi quota --json` emits `schema` and `env: "local"`. A model lookup adds
`model` and its result at the top level. A pool lookup adds `pools`, keyed by
pool name. Each entry contains `model` and its result. With no configured pools,
`pools` is `{}`.

| Scope | Fields |
| --- | --- |
| Result | `status` is `ok`, `exhausted` or `unknown`. `candidates` is an array and `recommendation` is an `available` candidate for `ok`, or `null` otherwise. `unknown` includes a machine-readable `reason`. |
| Candidate | `providerInstanceId` and `driver` are strings. An `unknown` candidate has a `reason`. An `available` or `exhausted` candidate has `observedAt` (timestamp), `headroomPercent` (0–100), and a `windows` array. |
| Window | `id`, `kind` and `label` are strings. `remainingPercent` is a number from 0 to 100. When the source supplies a valid `resetsAt`, the CLI also emits UTC `resetsAtIso` and localized `resetsAtDisplay`. |

Show unknown readings as unavailable. Zero percent is measured headroom.
Use `resetsAtIso` for countdowns and keep provider instance IDs as opaque
identifiers. The optional JSONL snapshot adds `capturedAt`. See the
[quota guide](../quota/README.md).

## `magi.route.v1`

`magi route validate --json` emits `schema`, `decision`, `mode`, `blocked`
and `route`. The mode is `shadow` or `enforce`. A resolved route has
`repository` (a canonical key or `null`), `projectKey`, `projectId`,
`workspaceRoot`, `environment` and `hub`.

| Decision | Fields and behavior |
| --- | --- |
| `allow` | `blocked` is `false`. `route` also includes the verified `path` and active `threadId`. |
| `refuse` | `blocked` is `true` in enforce mode and `false` in shadow mode. `route` is the resolved route if available, or `null`. `reason` contains a stable `code` and a display `message`. |

| Refusal code | Meaning |
| --- | --- |
| `ambiguous_target` | Selectors, routes, ownership, registrations or active pins conflict. |
| `unregistered_project` | The project is unknown, inactive or registered at a different root. |
| `unregistered_root` | The target path is malformed or lacks a matching root or worktree registration. |
| `unregistered_repository` | The repository selector matches no entry or alias. |
| `repository_mismatch` | The selected repository belongs to another route, or the live checkout has a different identity. |
| `wrong_host` | The dispatch environment differs from the declared one. |
| `wrong_hub` | The requested hub or thread differs from the active owner. |
| `unresolved_owner` | The manifest lacks a consistent repository or hub binding, or no usable active pin exists. |

Use `reason.code` for program logic. The caller supplies the
[manifest, live state and target](../route/README.md) and decides how to handle
the verdict.
