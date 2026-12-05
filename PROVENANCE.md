# Magi source and dependencies

The [MIT license](LICENSE) covers the Magi source and documentation.

| Component | Origin and attribution |
| --- | --- |
| Checkpin and its demo | Magi project code with synthetic examples. |
| Routing graphs | Magi project diagrams reproduced as static examples. |
| Quota library and CLI | Magi project code. The optional local adapter uses the T3 Code runtime and quota protocol and its managed Antigravity CLI. |
| Test and release setup | Magi project build and package configuration. |

The Bun runtime dependency is Undici 7.30.2, installed under the
`undici-websocket` alias. Its MIT license names Matteo Collina and Undici
contributors. Bun installs it from the lockfile. The Magi source archive
contains only first-party source and package metadata. [Undici license](https://github.com/nodejs/undici/blob/v7.30.2/LICENSE)

The Go module uses the standard library. The Bun lockfile records the
TypeScript compiler and type packages used for development checks.
