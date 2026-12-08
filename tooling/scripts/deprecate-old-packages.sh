#!/bin/bash
#
# Deprecate the @rebasepro packages on npm that this repo stopped publishing
# while that was still its scope.
#
# @rebasepro is the retired scope: the packages are @corabase/* since 0.39, and
# every name this script reads or writes is under @rebasepro. The names listed
# below were renamed, folded into another package or abandoned before the move.
# They are still installable and still serve code, and `@rebasepro/server-core@0.9.0` is a  # version-pin: ignore — a package that no longer exists, named as it shipped
# perfectly working install of a package that is no longer built. Deprecating
# puts a pointer to the replacement in front of anyone who installs one.
#
# It never writes to @corabase. The rename to Corabase rewrote the scope in this
# file with every other one, which pointed the audit at the live scope: each old
# name read "not on npm", and `cms`, the one name the two scopes share, was the
# live @corabase/cms, queued as "Never released". So the scope is stated once,
# in OLD_SCOPE, and the script refuses to start when any name it would deprecate
# is one `publishable-packages.mjs` says this repo publishes.
#
# Not covered: the packages that kept their name and moved scope at 0.39
# (@rebasepro/server is @corabase/server, and so on). `cms` is the exception,
# listed because the name was here first as an abandoned prototype.
#
#   ./tooling/scripts/deprecate-old-packages.sh --dry-run   # audit; writes nothing
#   ./tooling/scripts/deprecate-old-packages.sh             # npm opens a browser once
#
# Deprecation is reversible: `npm deprecate <pkg>@'*' ""` clears it.

set -e

DRY_RUN=false
ASSUME_YES=false

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=true; shift ;;
    -y|--yes) ASSUME_YES=true; shift ;;
    -h|--help)
      echo "Usage: $0 [--dry-run] [-y]"
      echo ""
      echo "Deprecates the @rebasepro packages this repo no longer publishes,"
      echo "each pointing at what replaced it in @corabase. npm opens a browser for the"
      echo "passkey; no code is needed. Already-deprecated packages are skipped."
      echo ""
      echo "  --dry-run   Read each package's state and print what would change."
      echo "  -y, --yes   Skip the confirmation prompt."
      exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

# The scope this script audits and writes to, and the scope the replacements
# are published in. Two scopes, never the same one: see the header.
OLD_SCOPE="@rebasepro"
NEW_SCOPE="@corabase"

# Removed name -> what replaced it.
#
# This mirrors RENAMED in tooling/scripts/headless-guard/check-package-names.mjs, which
# is the reference. It is duplicated rather than imported because that file runs
# its check at import time and exits. The two must agree: a name here that the
# guard does not know is a name the guard will not stop from creeping back into
# the source.
#
# The trailing entries are not renames. They are early prototypes from Mar-Apr
# 2026 that only ever had canary builds and were abandoned, not superseded, so
# they point at nothing.
#
# `cms` was one of them, and stopped being one: @rebasepro/admin was renamed to
# @rebasepro/cms in 0.17.0, which was released under that name until 0.38.x and
# is @corabase/cms today. So it points at its successor like any rename.
#
# client-postgresql became client-postgres, which was removed in turn: what it
# did is what the `client` package does, so that is where it points.
#
# server-mongo is neither: it was published, and retired with MongoDB support,
# so it has no successor — `retired_message` says why instead (as it does for
# the two older names that once pointed at it).
# data_export, data_import and editor are already deprecated; they stay listed so
# this is an audit of the names rather than of the work outstanding.
RENAMED_KEYS=(
  server-core server-postgresql server-mongodb server-mongo client-postgresql client-firebase
  plugin-data-enhancement schema-inference sdk-generator mcp-server formex core auth
  schema_inference data_enhancement mongodb
  backend cms datatalk data_import_export
  data_export data_import editor
)
renamed_to() {
  case "$1" in
    server-core)              echo "server" ;;
    server-postgresql)        echo "server-postgres" ;;
    client-postgresql)        echo "client" ;;
    client-firebase)          echo "firebase" ;;
    plugin-data-enhancement)  echo "plugin-ai" ;;
    schema-inference)         echo "inference" ;;
    sdk-generator)            echo "codegen" ;;
    mcp-server)               echo "mcp" ;;
    formex)                   echo "forms" ;;
    core)                     echo "app" ;;
    auth)                     echo "app" ;;
    # Underscore-era duplicates of the same moves.
    schema_inference)         echo "inference" ;;
    data_enhancement)         echo "plugin-ai" ;;
    # Released as @rebasepro/cms from 0.17.0 to 0.38.x; same name in the new scope.
    cms)                      echo "cms" ;;
    # Abandoned, never released: no successor to name.
    backend|datatalk|data_import_export|data_export|data_import|editor) echo "" ;;
    *) echo "" ;;
  esac
}

# Published packages that were retired with the feature they served, not renamed.
retired_message() {
  case "$1" in
    server-mongo|server-mongodb|mongodb)
      echo "MongoDB support was removed from Corabase: Postgres is the only server engine. Use $NEW_SCOPE/server-postgres. This package is no longer built or published." ;;
    *) echo "" ;;
  esac
}

message_for() {
  local old="$1" new retired
  retired=$(retired_message "$old")
  if [ -n "$retired" ]; then
    echo "$retired"
    return
  fi
  new=$(renamed_to "$old")
  if [ -n "$new" ]; then
    echo "Renamed to $NEW_SCOPE/$new — install that instead. This package is no longer built or published."
  else
    echo "Never released — an early prototype that is not part of Corabase. See https://www.npmjs.com/org/corabase for the current packages."
  fi
}

# Refuse before anything is read or written if a name on the list is a package
# this repo publishes, or if a replacement it would name is not one. The set is
# derived from the workspace by publishable-packages.mjs; when it cannot be read
# there is nothing to compare with, and that is a refusal too.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PUBLISHABLE=$(node "$SCRIPT_DIR/publishable-packages.mjs" 2>/dev/null) || PUBLISHABLE=""
if [ -z "$PUBLISHABLE" ]; then
  echo "❌ Refusing: could not read the set of packages this repo publishes" >&2
  echo "   (node $SCRIPT_DIR/publishable-packages.mjs), so no name on the list" >&2
  echo "   can be shown to be retired." >&2
  exit 1
fi
is_publishable() { printf '%s\n' "$PUBLISHABLE" | grep -qxF -- "$1"; }

LIVE=()
MISSING=()
for old in "${RENAMED_KEYS[@]}"; do
  if is_publishable "$OLD_SCOPE/$old"; then
    LIVE+=("$OLD_SCOPE/$old")
  fi
  new=$(renamed_to "$old")
  if [ -n "$new" ] && ! is_publishable "$NEW_SCOPE/$new"; then
    MISSING+=("$OLD_SCOPE/$old -> $NEW_SCOPE/$new")
  fi
done
if [ ${#LIVE[@]} -gt 0 ]; then
  echo "❌ Refusing: this repo publishes a package this script would deprecate:" >&2
  for p in "${LIVE[@]}"; do
    echo "     - $p" >&2
  done
  echo "   Nothing was read from npm and nothing was written. The script works on" >&2
  echo "   the retired @rebasepro scope only; OLD_SCOPE is '$OLD_SCOPE'." >&2
  exit 1
fi
if [ ${#MISSING[@]} -gt 0 ]; then
  echo "❌ Refusing: a replacement this script would name is not a package this repo publishes:" >&2
  for p in "${MISSING[@]}"; do
    echo "     - $p" >&2
  done
  echo "   Nothing was read from npm and nothing was written." >&2
  exit 1
fi

# Every state read below is a curl against the public registry, so the audit
# needs no npm session at all — --dry-run works logged out. Only the writes need
# auth, and `npm deprecate` runs its own 2FA browser flow when it keeps the
# terminal (which is why its output is not captured either).
if ! $DRY_RUN; then
  if ! npm whoami >/dev/null 2>&1; then
    echo "❌ Not logged in to npm. Run 'npm login'." >&2
    exit 1
  fi
  echo "🔓 npm will open a browser once for your passkey."
  echo ""
fi

echo "🔍 Reading the current state of each package from npm..."
echo ""

TO_DO=()
for old in "${RENAMED_KEYS[@]}"; do
  state=$(curl -sS "https://registry.npmjs.org/$OLD_SCOPE%2f$old" 2>/dev/null | node -e '
    let s = "";
    process.stdin.on("data", (d) => (s += d)).on("end", () => {
      let j;
      try { j = JSON.parse(s) } catch { console.log("unreadable"); return }
      if (j.error) { console.log("absent"); return }
      const vers = Object.values(j.versions || {});
      if (vers.length === 0) { console.log("absent"); return }
      // Every version deprecated is the end state this script is for.
      console.log(vers.every((v) => v.deprecated) ? "done" : "todo");
    })')

  new=$(renamed_to "$old")
  label="$OLD_SCOPE/$old"
  case "$state" in
    done)      printf "  ✓ %-38s already deprecated\n" "$label" ;;
    absent)    printf "  ∅ %-38s not on npm\n" "$label" ;;
    todo)      if [ -n "$new" ]; then
                 printf "  → %-38s will point at %s/%s\n" "$label" "$NEW_SCOPE" "$new"
               else
                 printf "  → %-38s will be marked never-released\n" "$label"
               fi
               TO_DO+=("$old") ;;
    # A read that failed is not a package needing nothing. Say so and stop.
    *)         printf "  ✗ %-38s could not read its state from npm\n" "$label"
               echo "" >&2
               echo "❌ Aborting: npm's state for $label is unknown, and guessing" >&2
               echo "   would either skip a live package or re-deprecate a done one." >&2
               exit 1 ;;
  esac
done

echo ""
if [ ${#TO_DO[@]} -eq 0 ]; then
  echo "✅ Nothing to do — every stale package is already deprecated."
  exit 0
fi

echo "${#TO_DO[@]} package(s) to deprecate."
if $DRY_RUN; then
  echo "🧪 Dry run — nothing was written."
  exit 0
fi

if ! $ASSUME_YES; then
  echo ""
  read -p "Deprecate these ${#TO_DO[@]} package(s)? (y/N) " -r < /dev/tty
  if [[ ! $REPLY =~ ^[Yy]$ ]]; then
    echo "Aborted."
    exit 1
  fi
fi

echo ""
FAILED=()
for old in "${TO_DO[@]}"; do
  echo "------------------------------------------------------------"
  echo "🚫 $OLD_SCOPE/$old"
  echo "   $(message_for "$old")"
  # Not captured: npm must keep the terminal to run its own 2FA. '*' covers
  # every published version, not just latest — an install of any of them should
  # say so.
  if ! npm deprecate "$OLD_SCOPE/$old@*" "$(message_for "$old")" < /dev/tty; then
    echo "   ✗ Failed." >&2
    FAILED+=("$old")
  fi
done

echo ""
if [ ${#FAILED[@]} -gt 0 ]; then
  echo "⚠️  ${#FAILED[@]} of ${#TO_DO[@]} failed:"
  for p in "${FAILED[@]}"; do
    echo "     - $OLD_SCOPE/$p"
  done
  echo "   Re-running is safe: deprecated packages are skipped."
  exit 1
fi
echo "✅ Deprecated ${#TO_DO[@]} package(s). Re-run with --dry-run to confirm."
