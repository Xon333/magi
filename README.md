# Magi

Magi provides an in-process Checkpin ledger, local quota reporting, and five
static Mermaid routing examples.

| Command | Behavior |
| --- | --- |
| `magi pin` or `magi checkpin` | Run six synthetic Checkpin scenarios and print their results. |
| `magi quota` | Read and rank quota for explicitly selected models on a local T3 server. |
| `magi route` or `magi graph` | Print the Mermaid source for `hub`, `neon`, `sol`, `luna` or `codex`. |

## Run from a checkout

Use Go 1.27 or later for Checkpin. Use Bun 1.3.14 for the quota package. Live
quota reads require Linux, a local T3 installation and `ss` from iproute2.

~~~sh
bun install --frozen-lockfile --ignore-scripts
./bin/magi pin
./bin/magi route hub
./bin/magi quota --model MODEL --json
~~~

Replace `MODEL` with a slug your T3 provider lists. The [quota guide](quota/README.md)
covers grants, pins and snapshots. The [Checkpin guide](checkpin/README.md)
describes the ledger and the caller's responsibilities.

Run `./test.sh` on Linux with Go race support, Bun, and iproute2. It checks Go,
quota, TypeScript, and the CLI with synthetic fixtures.

## Prepare a Git release

The proposed first Git tag is `v0.1.0`, which matches the Bun package version.
The package is private in Bun metadata. Releases use Git.

Review the exact commit, tree and license with the repository owner before
release. With approval, tag the reviewed commit and archive its tracked files.

~~~sh
git archive --prefix=magi-0.1.0/ --format=tar.gz -o magi-0.1.0.tar.gz v0.1.0
sha256sum magi-0.1.0.tar.gz
~~~

Check the archive manifest against the reviewed tree. Unpack it in a clean
directory and run `./test.sh` before distributing the archive and checksum.
