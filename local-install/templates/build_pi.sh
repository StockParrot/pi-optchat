#!/usr/bin/env bash
# This entry point stays outside upstream repositories.
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
exec bash "$root/source/local-install/build.sh" "$@"
