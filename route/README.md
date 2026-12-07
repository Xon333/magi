# Casper route validation

Casper checks a proposed dispatch against a manifest and a live snapshot.
Supply all three inputs. Collect the snapshot and verify worktree paths before
calling the validator.

```sh
magi route validate --manifest manifest.json --state state.json --target target.json --json
```

From a checkout, use `./bin/magi`. `magi graph validate` is an alias.
`--help` prints usage. `--mode enforce` is the default and sets `blocked: true`
on refusal. `--mode shadow` reports the same refusal with `blocked: false`.
Both verdicts exit 0. Usage, file and JSON errors exit nonzero and write
diagnostics to stderr. See the [output contract](../docs/contracts.md#magiroutev1).

## Inputs

Use the [sample manifest](testdata/manifest.json), [state](testdata/state.json)
and [target](testdata/target.json) as a starting point. Fields are strings unless
the table gives another type. A question mark marks an optional field.

| Input | Fields |
| --- | --- |
| Manifest | `defaultEnvironment`, `projects` and `hubs` objects keyed by name, and a `repositories` array. |
| Manifest project | `id`, `path`, `repository` (canonical key or `null`), `environment?`, `hub?`. Use lowercase project keys. |
| Manifest hub | `project` (project key), `pin` (thread title), `pinAliases?` (array of alternate titles). |
| Manifest repository | `project` (project key), `repository` (canonical key), `hub?`, `checkoutAlias?`, `checkoutAliasIsProjectIdentity?` (boolean). |
| State | `projects` and `threads` arrays. |
| Live project | `id`, `workspaceRoot`, `environment`, `deletedAt?` and `archivedAt?` (date strings or `null`), `repositoryIdentity?` (an object with optional `canonicalKey` or `null`), `worktreePaths?` (array of verified paths). |
| Live thread | `threadId`, `projectId`, `title`, `environment`, `pinned` and `settled` (booleans), `archived?` (boolean). |
| Target | `project` (key or exact ID), `environment`, `path`, `repository?`, `hub?`, `threadId?`. |

The repository entry and project binding must agree on the canonical key.
Use lowercase `github.com/owner/repo` keys for repositories and aliases. The
target accepts either `owner/repo` or the full key, ignoring case. An alias
selects a route by default. Set `checkoutAliasIsProjectIdentity: true` to also
accept it as the live checkout identity.

The repository's explicit hub takes precedence over the project's explicit
hub. Otherwise, a hub that names the project owns it. A project without an
environment uses `defaultEnvironment`. The hub pin uses the hub project's
environment, which can differ from the dispatch environment.

The target path must match an absolute, normalized POSIX root or worktree
path registered to the project on that host. The owner must have a single
matching pinned thread that is active and has a nonblank ID.

## Bun library

```ts
import { validateDispatch } from "@xon333/magi/route";

const verdict = validateDispatch(target, manifest, state, "enforce");
```

The validator uses the given inputs and performs no I/O. Use the returned
`route.path` and `route.threadId` when the decision is `allow`.
