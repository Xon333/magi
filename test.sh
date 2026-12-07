#!/bin/sh
set -eu

kit_dir=$(CDPATH='' cd -P -- "$(dirname -- "$0")" && pwd -P)
cd "$kit_dir"

export GOWORK=off GOPROXY=off GOTOOLCHAIN=local
go vet ./...
go test -race -count=20 ./...
bun install --frozen-lockfile --ignore-scripts
bun run test
bun run typecheck

scratch=$(mktemp -d "${TMPDIR:-/tmp}/magi fixtures.XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
spaced="$scratch/package with spaces"
mkdir "$spaced" "$scratch/foreign directory"
cp -R bin checkpin go.mod graphs quota route "$spaced/"
ln -s "$kit_dir/node_modules" "$spaced/node_modules"
ln -s "$kit_dir/bin/magi" "$scratch/foreign directory/magi linked"
ln -s '../package with spaces/bin/magi' "$scratch/foreign directory/magi spaced link"

check_cli() {
    command_path=$1
    for alias in pin checkpin; do
        GOTOOLCHAIN=invalid "$command_path" "$alias" > "$scratch/output"
        cmp "$kit_dir/checkpin/testdata/example.golden" "$scratch/output"
        GOTOOLCHAIN=invalid "$command_path" "$alias" --json > "$scratch/output"
        cmp "$kit_dir/checkpin/testdata/example.json.golden" "$scratch/output"
        code=0
        "$command_path" "$alias" --json extra > "$scratch/output" 2> "$scratch/error" || code=$?
        test "$code" -eq 2
        test ! -s "$scratch/output"
        test -s "$scratch/error"
    done
    for graph in hub neon sol luna codex; do
        for alias in route graph; do
            "$command_path" "$alias" "$graph" > "$scratch/output"
            cmp "$kit_dir/graphs/$graph.mmd" "$scratch/output"
        done
    done
    for alias in route graph; do
        "$command_path" "$alias" validate --json \
            --manifest "$kit_dir/route/testdata/manifest.json" \
            --state "$kit_dir/route/testdata/state.json" \
            --target "$kit_dir/route/testdata/target.json" > "$scratch/output"
        cmp "$kit_dir/route/testdata/allow.json" "$scratch/output"
        code=0
        "$command_path" "$alias" ../README.md > "$scratch/output" 2> "$scratch/error" || code=$?
        test "$code" -eq 2
        test ! -s "$scratch/output"
    done
    output=$(T3CODE_HOME=/dev/null XDG_STATE_HOME=/dev/null "$command_path" quota --model gpt-example --json)
    test "$output" = '{"schema":"magi.quota.v1","env":"local","model":"gpt-example","status":"unknown","reason":"t3-unavailable","recommendation":null,"candidates":[]}'
    printf 'CLI smoke passed for %s\n' "$2"
}

check_cli ./bin/magi 'direct execution from the package root'
cd "$scratch/foreign directory"
check_cli "$kit_dir/bin/magi" 'direct execution from a foreign directory'
check_cli './magi linked' 'an absolute symlink target from a foreign directory'
check_cli "$spaced/bin/magi" 'a package path with spaces'
check_cli './magi spaced link' 'a relative symlink target with spaces'

ln -s cycle-b "$scratch/cycle-a"
ln -s cycle-a "$scratch/cycle-b"
# Source the launcher with a cyclic $0 so the kernel's exec guard cannot mask ours.
code=0
# shellcheck disable=SC2016
timeout 5s sh -c '. "$1"' "$scratch/cycle-a" "$kit_dir/bin/magi" \
    > "$scratch/output" 2> "$scratch/error" || code=$?
test "$code" -eq 1
test ! -s "$scratch/output"
test "$(cat "$scratch/error")" = 'magi: too many symbolic links'
printf '%s\n' 'CLI smoke passed for a symbolic-link cycle'
