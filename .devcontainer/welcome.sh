#!/usr/bin/env bash
#
# Print the welcome guide, then the backend's state as it is right now.
# The status is checked, never assumed: a post-create setup can fail part
# way (npm install still succeeds, see scripts/postinstall.mjs), and a
# backend can be stopped or fail to restart.
#
# BASE_URL is only written by drupal/.devtools/start after a provisioned
# site served its first page, so no BASE_URL means setup never finished.

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

cat "$root/.devcontainer/WELCOME.txt"
echo

base_url=""
if [ -f "$root/.env" ]; then
  base_url="$(sed -n 's/^[[:space:]]*BASE_URL[[:space:]]*=[[:space:]]*//p' "$root/.env" | tail -n 1 | tr -d "\"'")"
fi

if [ -z "$base_url" ]; then
  echo "Backend: not set up - setup did not finish. Run: npm run setup"
elif curl -s -o /dev/null --max-time 2 "$base_url"; then
  echo "Backend: running at $base_url"
else
  echo "Backend: not answering at $base_url. Start it: npm run devtools -- start"
fi
echo
