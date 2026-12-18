# shellcheck shell=bash
#
# Shared by welcome.sh and post-start.sh: read BASE_URL from the root .env the
# way scripts/lib.mjs does, and classify it the way backendInfo() does.

# The last BASE_URL in $1, with surrounding whitespace (a CRLF file's \r too)
# and enclosing quotes removed. Empty when there is none.
read_base_url() {
  [ -f "$1" ] || return 0
  sed -n 's/^[[:space:]]*BASE_URL[[:space:]]*=//p' "$1" | tail -n 1 |
    tr -d '\r' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//' | tr -d "\"'"
}

# True for a loopback URL, the PHP server drupal/.devtools runs. DDEV, Lando
# and remote hosts keep their own hostnames, so they count as external.
base_url_is_managed() {
  local rest="${1#*://}"
  rest="${rest%%/*}"
  rest="${rest##*@}"
  local host
  if [[ "$rest" == \[* ]]; then
    host="${rest#[}"
    host="${host%%]*}"
  else
    host="${rest%%:*}"
  fi
  case "$host" in
    localhost | 127.0.0.1 | ::1) return 0 ;;
    *) return 1 ;;
  esac
}
