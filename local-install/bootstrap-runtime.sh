#!/usr/bin/env bash
# Install official Node distributions, including npm, without using system Node/npm.
set -euo pipefail
root=${1:?Usage: bootstrap-runtime.sh INSTALL_ROOT}
version=22.23.5
mkdir -p "$root/runtime"
for platform in linux-x64 linux-arm64; do
    destination="$root/runtime/$platform"
    [[ -x "$destination/bin/node" && -f "$destination/.optchatpi-$version" ]] && continue
    case "$platform" in
        linux-x64) checksum=cdeb8670a0c81f51b4dc4ac61919f9b1ad917b304bf8221eb939570663d240f8 ;;
        linux-arm64) checksum=2babb9eb5264860d540849f4b064a6fbdebcdc323657d9d382ce23d313fd5e09 ;;
    esac
    # Extract on the same filesystem, then rename only after checksum verification.
    temporary=$(mktemp -d "$root/runtime/.download-XXXXXX")
    trap 'rm -rf -- "$temporary"' EXIT
    archive="node-v$version-$platform.tar.xz"
    echo "==> Downloading official Node $version ($platform), with npm"
    curl --fail --location --retry 3 "https://nodejs.org/dist/v$version/$archive" -o "$temporary/$archive"
    printf '%s  %s\n' "$checksum" "$temporary/$archive" | sha256sum --check
    tar -xJf "$temporary/$archive" -C "$temporary"
    [[ ! -e "$destination" ]] || { echo "Runtime already exists but has a different version: $destination" >&2; exit 1; }
    touch "$temporary/node-v$version-$platform/.optchatpi-$version"
    mv "$temporary/node-v$version-$platform" "$destination"
    rm -rf -- "$temporary"
    trap - EXIT
done
