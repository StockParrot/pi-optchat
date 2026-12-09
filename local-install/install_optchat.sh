#!/usr/bin/env bash
# May be sourced: all work stays in a child shell; caller options/cwd survive.
_optchat_install() (
    set -euo pipefail
    local root=${1:-$PWD}
    mkdir -p -- "$root" || exit 1
    root=$(cd -- "$root" && pwd -P) || exit 1
    local repo="$root/source/pi-optchat"
    if [[ ! -d "$repo/.git" ]]; then
        [[ ! -e "$repo" ]] || { echo "Directory already exists: $repo" >&2; exit 1; }
        mkdir -p "$root/source" || exit 1
        git clone https://github.com/StockParrot/pi-optchat.git "$repo" || exit 1
    fi
    bash "$repo/local-install/distribute.sh" install "$root"
)
if _optchat_install "$@"; then
    unset -f _optchat_install
else
    unset -f _optchat_install
    return 1 2>/dev/null || exit 1
fi
