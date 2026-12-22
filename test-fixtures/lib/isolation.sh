# Sourced by every test-fixtures/test-*.sh, before it runs `ref`:
#   source "$SCRIPT_DIR/lib/isolation.sh"
#
# Keeps the script away from the user's files. It sets:
#   TEST_DIR  a new temporary directory, removed when the script exits (do not set another trap,
#             and do not change TEST_DIR or CONFIG)
#   CONFIG    a config file in TEST_DIR, with backups and attachments in TEST_DIR
#   native_path <path>  the path as `ref` reads it in a file: C:/... in Git Bash, as is elsewhere
# and points HOME, the XDG directories, the temp directory and the lock directory into TEST_DIR,
# so that `ref` finds no config, library, cache or lock of the user even where a command forgets
# an option. The lock directory does not follow HOME, so it needs its own variable.
# It also changes to TEST_DIR: `ref` reads .reference-manager.config.toml in the working
# directory. Use absolute paths ($SCRIPT_DIR, $PROJECT_DIR) after it, and `cd` only within TEST_DIR.
# Pass --config "$CONFIG" and --library <a file in TEST_DIR> to every `ref` all the same (#155).
# Put `set -euo pipefail` before it: a failing mktemp then stops the script.
# src/test-isolation.test.ts checks this file and the scripts.

TEST_DIR="$(cd "$(mktemp -d)" && pwd -P)" # -P: the temp directory of macOS is behind a symlink
# The value now, not at exit: a script that changed TEST_DIR must not remove another directory
# shellcheck disable=SC2064
trap "rm -rf '$TEST_DIR'" EXIT

# Settings the caller may have in the environment: their library, config, attachments, e-mail
# addresses and API keys, and the test-only switch that pretends to have a terminal
for name in $(compgen -A export REFERENCE_MANAGER_) PUBMED_EMAIL PUBMED_API_KEY UNPAYWALL_EMAIL \
  CORE_API_KEY NCBI_EMAIL NCBI_TOOL REF_SKIP_TTY_CHECK; do
  unset "$name"
done

export HOME="$TEST_DIR/home" USERPROFILE="$TEST_DIR/home" # macOS and Windows ignore the XDG variables
export XDG_CONFIG_HOME="$TEST_DIR/xdg-config" XDG_DATA_HOME="$TEST_DIR/xdg-data"
export XDG_CACHE_HOME="$TEST_DIR/xdg-cache" XDG_STATE_HOME="$TEST_DIR/xdg-state"
export APPDATA="$TEST_DIR/appdata" LOCALAPPDATA="$TEST_DIR/localappdata"
export TMPDIR="$TEST_DIR/tmp" TEMP="$TEST_DIR/tmp" TMP="$TEST_DIR/tmp"
export REFERENCE_MANAGER_LOCK_DIR="$TEST_DIR/locks"
export REFERENCE_MANAGER_NO_OPEN=1 # open nothing with the system's apps
export REFERENCE_MANAGER_NO_UPDATE_CHECK=1 # ask GitHub for no new version
mkdir -p "$HOME" "$TMPDIR"

# Git Bash converts the paths of arguments for Windows programs, but not those in files
native_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s\n' "$1"; fi
}

# [server]: a binary of an older version may still start a server; newer ones ignore it
CONFIG="$TEST_DIR/config.toml"
printf '[backup]\ndirectory = "%s"\n[attachments]\ndirectory = "%s"\n[server]\nauto_start = false\n' \
  "$(native_path "$TEST_DIR/backups")" "$(native_path "$TEST_DIR/attachments")" > "$CONFIG"

cd "$TEST_DIR"
