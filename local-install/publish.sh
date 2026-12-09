#!/usr/bin/env bash
# Publish the exact tested source pair. This is for the development machine only.
set -euo pipefail
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
source_dir=$(cd -- "$here/.." && pwd -P)
root=$(cd -- "$source_dir/.." && pwd -P)
[[ $# == 0 ]] || { echo 'Usage: bash local-install/publish.sh' >&2; exit 2; }
# Feature work must already be committed so the pin describes the actual build.
for repo in pi pi-optchat; do
    [[ -z $(git -C "$source_dir/$repo" status --porcelain) ]] || {
        echo "Commit local changes in $repo before publishing." >&2; exit 1;
    }
    expected="https://github.com/StockParrot/$repo.git"
    if git -C "$source_dir/$repo" remote get-url fork >/dev/null 2>&1; then
        [[ $(git -C "$source_dir/$repo" remote get-url fork) == "$expected" ]] || exit 1
    else
        git -C "$source_dir/$repo" remote add fork "$expected"
    fi
done
git -C "$source_dir/pi" rev-parse HEAD > "$here/pi.commit"
mkdir -p "$source_dir/pi-optchat/local-install/templates"
# Explicit allowlist: never recursively copy the development directory.
files=(README.md bootstrap-runtime.sh build.mjs build.sh smoke.mjs verify-install.sh
       install_optchat.sh distribute.sh publish.sh test-distribution.sh pi.commit)
for file in "${files[@]}"; do
    cp "$here/$file" "$source_dir/pi-optchat/local-install/$file"
done
for file in pi build_pi.sh pi_on_path.sh update_optchat.sh; do
    cp "$here/templates/$file" "$source_dir/pi-optchat/local-install/templates/$file"
done
git -C "$source_dir/pi-optchat" add local-install
if ! git -C "$source_dir/pi-optchat" diff --cached --quiet; then
    git -C "$source_dir/pi-optchat" commit -m 'build: publish portable recipe and tested Pi pin'
fi
bash "$here/test-distribution.sh"
bash "$here/build.sh"
bash "$here/verify-install.sh"
# Credentials are read as data by Node, and emitted only to Git's askpass pipe.
# The temporary file contains no token. No shell execution of .env content.
if [[ -f "$source_dir/.env" ]]; then
    case $(uname -m) in x86_64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) exit 1 ;; esac
    askdir=$(mktemp -d)
    trap 'rm -rf -- "$askdir"' EXIT
    cat > "$askdir/askpass" <<'ASK'
#!/usr/bin/env bash
exec "$OPTCHAT_AUTH_NODE" --input-type=module - "$1" <<'JS'
import {readFileSync} from 'node:fs';
const values={};
for(const line of readFileSync(process.env.OPTCHAT_AUTH_ENV,'utf8').split(/\r?\n/)) {
 const match=line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
 if(match) values[match[1]]=match[2].replace(/^(['"])(.*)\1$/,'$2');
}
const value=process.argv[2].toLowerCase().includes('username')?'x-access-token':values.GITHUB_ACTOK;
if(!value) process.exit(1);
process.stdout.write(value+'\n');
JS
ASK
    chmod 700 "$askdir/askpass"
    export GIT_ASKPASS="$askdir/askpass" GIT_TERMINAL_PROMPT=0
    export OPTCHAT_AUTH_NODE="$root/runtime/linux-$arch/bin/node" OPTCHAT_AUTH_ENV="$source_dir/.env"
fi
# Disable credential persistence for these two pushes; never alter global config.
git -C "$source_dir/pi" -c credential.helper= push fork HEAD:refs/heads/main
git -C "$source_dir/pi-optchat" -c credential.helper= push fork HEAD:refs/heads/main
echo 'Published curated Pi + OptChat pair.'
