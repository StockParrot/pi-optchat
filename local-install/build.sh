#!/usr/bin/env bash
# Build from the two local checkouts. No clone, pull, global npm install or lifecycle hooks.
set -euo pipefail
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
root=$(cd -- "$here/../.." && pwd -P)
case "${1:-}" in
    --help|-h)
        echo 'Usage: ./build_pi.sh [--offline-model-data]'
        echo 'Builds local sources with embedded Node/npm; dependencies may require the registry.'
        exit 0 ;;
    ''|--offline-model-data) ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
esac
[[ $# -le 1 ]] || { echo 'Too many arguments.' >&2; exit 1; }
case "$(uname -sm)" in
    'Linux x86_64') platform=linux-x64 ;;
    'Linux aarch64'|'Linux arm64') platform=linux-arm64 ;;
    *) echo 'Build supported on Linux x86-64 and ARM64 (glibc).' >&2; exit 1 ;;
esac
# Serialize builders across machines sharing this Dropbox folder. A lock left after
# a crash is deliberately not auto-deleted: another machine may still be building.
mkdir -p "$root/build"
lock="$root/build/.build-lock"
mkdir "$lock" 2>/dev/null || { echo "Build already locked: $lock (remove only if no builder is running)." >&2; exit 1; }
trap 'rmdir "$lock"' EXIT
printf 'Host: %s; PID: %s\n' "$(hostname)" "$$"
bash "$here/bootstrap-runtime.sh" "$root"
export PATH="$root/runtime/$platform/bin:$PATH"
export npm_config_cache="$root/.cache/npm"
export npm_config_userconfig=/dev/null
export npm_config_prefix="$root/runtime/$platform"
export npm_config_ignore_scripts=true
export npm_config_audit=false
export npm_config_fund=false
# npm is always the one distributed with our Node, not an ambient system command.
exec_node="$root/runtime/$platform/bin/node"
"$exec_node" "$here/build.mjs" "$root" "$@"
# Deploy small launchers only after the full release has passed its smoke tests.
mkdir -p "$root/bin"
install -m 755 "$here/templates/pi" "$root/bin/pi"
install -m 755 "$here/templates/build_pi.sh" "$root/build_pi.sh"
install -m 644 "$here/templates/pi_on_path.sh" "$root/pi_on_path.sh"
install -m 644 "$here/templates/update_optchat.sh" "$root/update_optchat.sh"
install -m 644 "$here/install_optchat.sh" "$root/install_optchat.sh"
cp "$here/README.md" "$root/README.md"
echo 'Ready: source ./pi_on_path.sh; cd /your/project; pi'
