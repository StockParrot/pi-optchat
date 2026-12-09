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
    # A maintainer keeps origin=upstream and tracks published releases via fork.
    # Do not change repository remotes or detach development branches.
    remote=origin
    maintainer=false
    if [[ $(git -C "$opt" remote get-url origin) == https://github.com/jonaslsaa/pi-optchat.git ]]; then
        maintainer=true
        remote=fork
        [[ $mode == update ]] || { echo 'Use update for a maintainer checkout.' >&2; exit 1; }
        [[ $(git -C "$pi" remote get-url origin) == https://github.com/earendil-works/pi.git ]] || exit 1
        for repo in "$opt" "$pi"; do
            git -C "$repo" symbolic-ref -q HEAD >/dev/null || {
                echo 'Maintainer checkouts must be on branches.' >&2; exit 1;
            }
        done
        # The external recipe is editable but not a Git worktree. Compare only
        # versioned recipe files; preserve unrelated logs, backups and helpers.
        while IFS= read -r file; do
            cmp -s "$opt/$file" "$source_dir/$file" || {
                echo "Unpublished local recipe change: $file" >&2; exit 1;
            }
        done < <(git -C "$opt" ls-tree -r --name-only HEAD local-install)
    fi
    [[ $(git -C "$opt" remote get-url "$remote") == https://github.com/StockParrot/pi-optchat.git ]] || {
        echo 'OptChat update remote must be the StockParrot fork.' >&2; exit 1;
    }
    git -C "$opt" fetch "$remote" main
    target=$(git -C "$opt" rev-parse "$remote/main")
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
    [[ $(git -C "$pi" remote get-url "$remote") == https://github.com/StockParrot/pi.git ]] || {
        echo 'Pi update remote must be the StockParrot fork.' >&2; exit 1;
    }
    git -C "$pi" fetch "$remote" main
    git -C "$pi" cat-file -e "$pin^{commit}"
    git -C "$pi" merge-base --is-ancestor "$pin" "$remote/main" || {
        echo 'Pinned Pi commit is not on fork main.' >&2; exit 1;
    }
    if $maintainer; then
        git -C "$pi" merge-base --is-ancestor HEAD "$pin" || {
            echo 'Pi has unpublished commits or diverged; publish/review before updating.' >&2; exit 1;
        }
    fi
    # One helper preserves branch attachment in maintainer mode. Rollback uses
    # --keep, never --hard: concurrent edits cause refusal rather than data loss.
    select_commit() {
        local repo=$1 commit=$2 action=${3:-advance}
        if $maintainer; then
            if [[ $action == rollback ]]; then git -C "$repo" reset --keep "$commit"
            else git -C "$repo" merge --ff-only "$commit"; fi
        else git -C "$repo" checkout --detach "$commit"; fi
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
    select_commit "$opt" "$target"
    select_commit "$pi" "$pin"
    # Deploy only the allowlisted public recipe, never the author's logs/backups.
    mkdir -p "$source_dir/local-install"
    cp -a "$opt/local-install/." "$source_dir/local-install/"
    if ! bash "$source_dir/local-install/build.sh"; then
        echo 'Build failed; previous active release/data retained. Restoring source commits.' >&2
        select_commit "$opt" "$old_opt" rollback
        select_commit "$pi" "$old_pi" rollback
        cp -a "$opt/local-install/." "$source_dir/local-install/"
        exit 1
    fi
    install -m 644 "$opt/local-install/templates/update_optchat.sh" "$root/update_optchat.sh"
    install -m 644 "$opt/local-install/install_optchat.sh" "$root/install_optchat.sh"
    printf 'Installed OptChat %s + Pi %s\nClose/reopen Pi. Activate: source "%s/pi_on_path.sh"\n' "$target" "$pin" "$root"
)
main "$@"
