#!/usr/bin/env bash
# A curated OptChat commit carries its tested Pi SHA. Never track upstream here.
# Keep the function parsed in memory: deploying scripts cannot alter a running update.
main() (
    set -euo pipefail
    mode=$1; root=$2; shift 2
    [[ $# == 0 && ( $mode == install || $mode == update ) ]] || exit 2
    root=$(cd -- "$root" && pwd -P)
    source_dir="$root/source"
    opt="$source_dir/pi-optchat"; pi="$source_dir/pi"
    mkdir -p "$root/build"
    lock="$root/build/.distribution-lock"
    mkdir "$lock" 2>/dev/null || { echo 'Another installation/update is running.' >&2; exit 1; }
    trap 'rmdir "$lock"' EXIT
    # Refuse rather than stash/reset: a remote machine may have valuable local work.
    for repo in "$opt" "$pi"; do
        if [[ -d "$repo/.git" && -n $(git -C "$repo" status --porcelain --untracked-files=all) ]]; then
            echo "Local changes in $repo; commit/preserve them before updating." >&2; exit 1
        fi
    done
    [[ $(git -C "$opt" remote get-url origin) == https://github.com/StockParrot/pi-optchat.git ]] || {
        echo 'OptChat origin must be the StockParrot fork.' >&2; exit 1;
    }
    git -C "$opt" fetch origin main
    target=$(git -C "$opt" rev-parse origin/main)
    # Only accept fast-forward distribution updates; no silent history replacement.
    git -C "$opt" merge-base --is-ancestor HEAD "$target" || {
        echo 'OptChat diverged from distribution; manual review required.' >&2; exit 1;
    }
    pin=$(git -C "$opt" show "$target:local-install/pi.commit")
    [[ $pin =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid Pi pin.' >&2; exit 1; }
    if [[ ! -d "$pi/.git" ]]; then
        [[ ! -e "$pi" ]] || { echo "Directory exists: $pi" >&2; exit 1; }
        git clone https://github.com/StockParrot/pi.git "$pi"
    fi
    [[ $(git -C "$pi" remote get-url origin) == https://github.com/StockParrot/pi.git ]] || {
        echo 'Pi origin must be the StockParrot fork.' >&2; exit 1;
    }
    git -C "$pi" fetch origin main
    git -C "$pi" cat-file -e "$pin^{commit}"
    git -C "$pi" merge-base --is-ancestor "$pin" origin/main || {
        echo 'Pinned Pi commit is not on fork main.' >&2; exit 1;
    }
    backup="$source_dir/local-install/update-backups/$(date -u +%Y-%m-%dT%H-%M-%SZ)-$$"
    mkdir -p "$backup"
    old_opt=$(git -C "$opt" rev-parse HEAD)
    old_pi=$(git -C "$pi" rev-parse HEAD)
    printf '%s\n' "$old_opt" > "$backup/optchat.commit"
    printf '%s\n' "$old_pi" > "$backup/pi.commit"
    # Save full histories and worktree inventories before changing either checkout.
    for name in pi pi-optchat; do
        git -C "$source_dir/$name" bundle create "$backup/$name.bundle" --all
        git -C "$source_dir/$name" diff --binary HEAD > "$backup/$name.patch"
        git -C "$source_dir/$name" status --porcelain > "$backup/$name.status"
    done
    git -C "$opt" checkout --detach "$target"
    git -C "$pi" checkout --detach "$pin"
    # Deploy only the allowlisted public recipe, never the author's logs/backups.
    mkdir -p "$source_dir/local-install"
    cp -a "$opt/local-install/." "$source_dir/local-install/"
    if ! bash "$source_dir/local-install/build.sh"; then
        echo 'Build failed; previous active release/data retained. Restoring source commits.' >&2
        git -C "$opt" checkout --detach "$old_opt"
        git -C "$pi" checkout --detach "$old_pi"
        cp -a "$opt/local-install/." "$source_dir/local-install/"
        exit 1
    fi
    install -m 644 "$opt/local-install/templates/update_optchat.sh" "$root/update_optchat.sh"
    install -m 644 "$opt/local-install/install_optchat.sh" "$root/install_optchat.sh"
    printf 'Installed OptChat %s + Pi %s\nClose/reopen Pi. Activate: source "%s/pi_on_path.sh"\n' "$target" "$pin" "$root"
)
main "$@"
