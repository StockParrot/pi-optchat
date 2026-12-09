# Source this file in Bash: source ./pi_on_path.sh
# Only PATH changes in the caller; Pi's data paths are scoped to the pi process.
if [[ -z "${BASH_VERSION:-}" ]]; then
    printf '%s\n' 'Use Bash to source pi_on_path.sh.' >&2
    return 1
fi
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
    printf '%s\n' 'Use: source ./pi_on_path.sh' >&2
    exit 1
fi
_optchatpi_activate() {
    local root
    root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P) || return
    [[ -x "$root/bin/pi" ]] || { echo 'Run ./build_pi.sh first.' >&2; return 1; }
    # Repeated sourcing must not accumulate PATH entries or overwrite the original.
    if [[ -n "${_OPTCHATPI_SAVED_PATH+x}" ]]; then
        PATH=$_OPTCHATPI_SAVED_PATH
    else
        _OPTCHATPI_SAVED_PATH=$PATH
    fi
    export PATH="$root/bin:$PATH"
    hash -r
}
pi_off_path() {
    if [[ -n "${_OPTCHATPI_SAVED_PATH+x}" ]]; then
        export PATH=$_OPTCHATPI_SAVED_PATH
        unset _OPTCHATPI_SAVED_PATH
        hash -r
    fi
    unset -f pi_off_path
}
if ! _optchatpi_activate; then
    unset -f _optchatpi_activate pi_off_path
    return 1
fi
unset -f _optchatpi_activate
