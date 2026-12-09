#!/usr/bin/env bash
# Offline integration tests using real Git histories and tiny fake builds.
set -euo pipefail
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
tmp=$(mktemp -d /tmp/optchat-distribution-XXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
real_git=$(command -v git)
mkdir -p "$tmp/bin" "$tmp/remotes"
export FIXTURE_ROOT="$tmp" FIXTURE_GIT="$real_git"
cat > "$tmp/bin/git" <<'WRAPPER'
#!/usr/bin/env bash
# Keep canonical remote URLs visible, but route transport to local bare repos.
if [[ ${1:-} == -C && ${3:-} == remote && ${4:-} == get-url ]]; then
    exec "$FIXTURE_GIT" -C "$2" config --get "remote.${5}.url"
fi
exec "$FIXTURE_GIT" -c protocol.file.allow=always \
    -c "url.file://$FIXTURE_ROOT/remotes/pi.git.insteadOf=https://github.com/StockParrot/pi.git" \
    -c "url.file://$FIXTURE_ROOT/remotes/pi-optchat.git.insteadOf=https://github.com/StockParrot/pi-optchat.git" "$@"
WRAPPER
chmod +x "$tmp/bin/git"
export PATH="$tmp/bin:$PATH"
for name in pi pi-optchat; do
    git init -q -b main "$tmp/$name"
    git -C "$tmp/$name" config user.name Fixture
    git -C "$tmp/$name" config user.email fixture@example.invalid
    echo initial > "$tmp/$name/content"
    git -C "$tmp/$name" add .
    git -C "$tmp/$name" commit -qm initial
    git init -q --bare -b main "$tmp/remotes/$name.git"
    git -C "$tmp/$name" remote add origin "https://github.com/StockParrot/$name.git"
done
recipe="$tmp/pi-optchat/local-install"
mkdir -p "$recipe/templates"
cp "$here/distribute.sh" "$here/install_optchat.sh" "$recipe/"
cp "$here/templates/update_optchat.sh" "$recipe/templates/"
git -C "$tmp/pi" rev-parse HEAD > "$recipe/pi.commit"
cat > "$recipe/build.sh" <<'BUILD'
#!/usr/bin/env bash
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd -P)
[[ ! -f "$root/fail-build" ]] || exit 1
mkdir -p "$root/bin" "$root/build/releases/fixture" "$root/data"
ln -sfn releases/fixture "$root/build/current"
echo preserved > "$root/bin/pi"
cp "$(dirname "$0")/templates/update_optchat.sh" "$root/update_optchat.sh"
BUILD
git -C "$tmp/pi-optchat" add .; git -C "$tmp/pi-optchat" commit -qm recipe
for name in pi pi-optchat; do git -C "$tmp/$name" push -q origin main; done
root="$tmp/installation with spaces"
mkdir -p "$root/data"; echo secret > "$root/data/private"
# Installer sourced in a child Bash must preserve options, cwd and PATH.
ROOT="$root" INSTALLER="$here/install_optchat.sh" bash -c '
    set +e +u; before=$PWD; path=$PATH; opts=$-
    source "$INSTALLER" "$ROOT" || exit 1
    [[ $PWD == "$before" && $PATH == "$path" && $- == "$opts" ]]
'
[[ $(cat "$root/data/private") == secret ]]
old=$(git -C "$root/source/pi" rev-parse HEAD)
echo second >> "$tmp/pi/content"; git -C "$tmp/pi" commit -qam second; git -C "$tmp/pi" push -q origin main
new=$(git -C "$tmp/pi" rev-parse HEAD)
echo "$new" > "$recipe/pi.commit"; git -C "$tmp/pi-optchat" commit -qam pair; git -C "$tmp/pi-optchat" push -q origin main
bash "$root/update_optchat.sh"
[[ $(git -C "$root/source/pi" rev-parse HEAD) == "$new" && $old != "$new" ]]
echo dirty >> "$root/source/pi/content"
if bash "$root/update_optchat.sh"; then echo 'Dirty update wrongly succeeded'; exit 1; fi
# Restore only this known fixture edit, never any user checkout.
git -C "$root/source/pi" restore content
before_opt=$(git -C "$root/source/pi-optchat" rev-parse HEAD)
echo third >> "$tmp/pi-optchat/content"; git -C "$tmp/pi-optchat" commit -qam third; git -C "$tmp/pi-optchat" push -q origin main
touch "$root/fail-build"
if bash "$root/update_optchat.sh"; then echo 'Failed build wrongly succeeded'; exit 1; fi
[[ $(git -C "$root/source/pi-optchat" rev-parse HEAD) == "$before_opt" ]]
[[ $(cat "$root/data/private") == secret && $(readlink "$root/build/current") == releases/fixture ]]
echo 'PASS: fresh install, sourced-shell preservation, spaces, paired update, dirty refusal, rollback and private data.'
