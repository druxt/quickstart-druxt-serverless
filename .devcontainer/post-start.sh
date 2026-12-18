#!/usr/bin/env bash
#
# Start the Drupal backend on every container start. Without this, stopping and
# resuming a container leaves the frontend pointing at a backend that is no
# longer listening, which looks like a broken install rather than a stopped
# process.
#
# Skipped when BASE_URL points at an external backend, and, with a pointer,
# when the site was never provisioned (a post-create that failed part way),
# so one broken create does not also fail every start.
#
# Never fails the container start either: a backend that is slow or fails to
# come up is something to fix from a terminal, not a reason to refuse to
# open the container. So no `set -e` - the start's own exit code is
# reported, then this exits 0.
set -uo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=SCRIPTDIR/base-url.sh
. "$root/.devcontainer/base-url.sh"

cd "$root/drupal" || exit 0
if [ ! -f web/sites/default/settings.local.php ]; then
  echo "The Drupal backend is not provisioned. Run: npm run setup" >&2
  exit 0
fi
# A BASE_URL pointed at another backend after provisioning is the user's
# choice. Starting the local backend would write its own URL over it.
base_url="$(read_base_url "$root/.env")"
if [ -n "$base_url" ] && ! base_url_is_managed "$base_url"; then
  echo "BASE_URL points at an external backend at $base_url, so the local one is not started."
  exit 0
fi
if ! .devtools/start; then
  echo "The Drupal backend did not start. Run: npm run devtools -- start" >&2
fi
exit 0
