#!/usr/bin/env bash
# Resolve this installation, even when sourced from another working directory.
_optchat_update() (
    set -euo pipefail
    root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P) || exit 1
    bash "$root/source/pi-optchat/local-install/distribute.sh" update "$root" "$@"
)
if _optchat_update "$@"; then
    unset -f _optchat_update
else
    unset -f _optchat_update
    return 1 2>/dev/null || exit 1
fi
