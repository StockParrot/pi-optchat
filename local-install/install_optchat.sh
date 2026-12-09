#!/usr/bin/env bash
# May be sourced: all work stays in a child shell; caller options/cwd survive.
_optchat_install() (
    set -euo pipefail
    local root=${1:-$PWD}
    mkdir -p -- "$root"
    root=$(cd -- "$root" && pwd -P)
    local repo="$root/source/pi-optchat"
    if [[ ! -d "$repo/.git" ]]; then
        [[ ! -e "$repo" ]] || { echo "Directory already exists: $repo" >&2; exit 1; }
        mkdir -p "$root/source"
        git clone https://github.com/StockParrot/pi-optchat.git "$repo"
    fi
    bash "$repo/local-install/distribute.sh" install "$root"
)
if _optchat_install "$@"; then
    unset -f _optchat_install
else
    unset -f _optchat_install
    return 1 2>/dev/null || exit 1
fi
