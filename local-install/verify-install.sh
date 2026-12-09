#!/usr/bin/env bash
# Exercise activation, cwd preservation, missing system npm/Node, and relocation.
# This test uses no credentials and sends no prompts to a model.
set -euo pipefail
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
root=$(cd -- "$here/../.." && pwd -P)
temporary=$(mktemp -d /tmp/optchatpi-verify-XXXXXX)
trap 'rm -rf -- "$temporary"' EXIT
original_path=$PATH
source "$root/pi_on_path.sh"
[[ "$(command -v pi)" == "$root/bin/pi" ]]
activated_path=$PATH
source "$root/pi_on_path.sh"
[[ "$PATH" == "$activated_path" ]]
cd "$temporary"
version=$(pi --version)
[[ "$PWD" == "$temporary" ]]
pi_off_path
[[ "$PATH" == "$original_path" ]]
printf 'Activation, repeated source, working directory, deactivation: OK (%s)\n' "$version"

# The launcher must leave `mcp` first for the administrative dispatcher. Isolate
# its config so this check neither connects personal servers nor needs a model.
mkdir -p "$temporary/mcp-agent" "$temporary/optchat"
printf '{"mcpServers":{}}\n' > "$temporary/mcp-agent/mcp.json"
PI_CODING_AGENT_DIR="$temporary/mcp-agent" OPTCHAT_HOME="$temporary/optchat" \
    "$root/bin/pi" mcp list --json > "$temporary/mcp-list.json"
grep -q '"servers"' "$temporary/mcp-list.json"
echo 'MCP administrative dispatch without model credentials: OK'

case "$(uname -m)" in x86_64) platform=linux-x64 ;; aarch64|arm64) platform=linux-arm64 ;; esac
# Copy only the runnable installation (not the source, npm cache, or private data).
# A path containing spaces also exercises shell quoting and relative symlinks.
relocated="$temporary/relocated installation"
mkdir -p "$relocated/runtime" "$relocated/build/releases" "$relocated/bin" "$temporary/system-tools"
cp -a --reflink=auto "$root/runtime/$platform" "$relocated/runtime/"
release=$(readlink "$root/build/current")
cp -a --reflink=auto "$root/build/$release" "$relocated/build/$release"
ln -s "$release" "$relocated/build/current"
cp "$root/bin/pi" "$relocated/bin/"
# Deliberately exclude node and npm from the simulated system PATH.
for command in bash uname dirname git; do
    ln -s "$(command -v "$command")" "$temporary/system-tools/$command"
done
# Invoke the launcher with only the simulated system utilities available.
PATH="$temporary/system-tools" "$relocated/bin/pi" --version
PATH="$temporary/system-tools" "$relocated/runtime/$platform/bin/node" \
    "$here/smoke.mjs" "$relocated/build/current/app"
echo 'Relocation (including spaces), no source checkout and no system Node/npm: OK'
