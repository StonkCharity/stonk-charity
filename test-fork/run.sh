#!/usr/bin/env bash
# Each fork test file gets a FRESH fork: program state (config, terms) must not leak between files.
set -euo pipefail
cd "$(dirname "$0")/.."
fail=0
for f in test-fork/*.test.mjs; do
  test-fork/fork.sh restart >/dev/null
  node --experimental-strip-types --test "$f" || fail=1
done
test-fork/fork.sh stop >/dev/null
exit $fail
