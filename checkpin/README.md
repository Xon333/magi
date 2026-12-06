# Checkpin

Checkpin binds a request, verdict and approval to the same project, change, head
and base. It records at most one final result per comparison.

Run `magi pin` or `magi checkpin` for the synthetic demo. You can also run
`go run ./checkpin/cmd/example` from the package root. The six scenarios cover
an approved pass, stale base, late verdict, duplicate delivery with replay,
rejection and missing approval. Each run uses the same synthetic data.

## Read the demo as JSON

Run `magi pin --json` or `magi checkpin --json` for one JSON object with
`schema: "magi.pin.v1"`, `mode: "demo"` and a `scenarios` array. Scenarios
have integer `id` values from 1 to 6 and list their `decisions` in ledger
finish order.

Each decision carries a `key` with `project`, `change`, `head` and `base`
strings, plus a `runId` string. A decision with status `final` or `replayed`
includes the ledger's `seq` as an unsigned decimal string. A replay keeps
the original sequence. A `refused` decision has a machine-readable `reason`
and may include `detail` for display.

The demo exits 0 after a valid run, including its synthetic refusals. Invalid
arguments exit 2 with usage on stderr and empty stdout.

## Use the ledger

Import `github.com/Xon333/magi/checkpin`.

1. Call `Begin(comparison, runID)` to claim the comparison. A repeat delivery
   returns the winning request with `claimed=false`. Only the winner should
   start the check.
2. Call `SetCurrent(comparison)` when the subject's revisions move. If they
   return to an unfinished comparison, use a fresh run ID. An earlier result
   stays recorded.
3. Call `Finish(request, verdict, approval)` with a passing verdict and granted
   approval for that request. A replay returns the original sequence with
   `Replayed=true`.

Comparisons trim all four fields. They lowercase the project, head and base
and preserve change case. Run IDs are opaque and must contain a non-space
character. The zero-value ledger is ready to use.

When more than one condition applies, `Finish` uses this order:

1. Invalid request (`invalid_comparison`).
2. Existing result. Matching inputs replay. Other inputs give `conflicting_final`.
3. Missing, lost or invalidated claim (`duplicate_run`).
4. Moved revisions (`stale_head`, then `stale_base`).
5. Verdict key or run mismatch (`late_verdict`).
6. Outcome other than pass (`rejected_verdict`).
7. Missing or denied approval (`approval_missing`).
8. Granted approval for a different key or run (`approval_mismatch`).

Use `ReasonOf(err)` or `errors.Is(err, checkpin.ErrStaleBase)` to act on a refusal.
The ledger stores its state in memory for the life of one process. Its caller
supplies current revisions, verifies approval identity, and controls external
effects such as merging a change.
