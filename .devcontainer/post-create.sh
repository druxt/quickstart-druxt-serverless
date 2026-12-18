#!/usr/bin/env bash
#
# Dev container setup. The official PHP feature (ghcr.io/devcontainers/
# features/php) builds PHP from source with no "extensions" option -
# gd isn't compiled in at all. Drupal core needs it regardless of what
# any composer.json platform override was told (its own installer does
# an independent runtime check). No sodium needed here - unlike
# quickstart/quickstart-druxt-site-tome, this repo has no simple_oauth/
# consumers (and so no lcobucci/jwt) at all.
set -euo pipefail

echo "==> Installing system dependencies"
sudo apt-get update
# python3-setuptools: trixie ships Python 3.13, which dropped the
# distutils stdlib module entirely - old node-gyp (bundled with this
# repo's pinned Node 16's npm) still imports it, and setuptools ships a
# compatible shim. Same fix this project's own CI pipeline already
# needed for the same reason.
sudo apt-get install -y python3 python3-setuptools build-essential libjpeg-dev libpng-dev libwebp-dev libfreetype-dev zlib1g-dev

CONF_DIR=$(php --ini | grep 'Scan for additional .ini files' | sed 's/.*: *//')
# The PHP feature ships Xdebug globally active - every php/composer run
# stalls trying to reach a debug client and logs a warning. Off by
# default; `npm run xdebug` re-enables it per-process with -d flags.
echo 'xdebug.mode=off' | sudo tee "$CONF_DIR/zz-xdebug-off.ini" > /dev/null


echo "==> Building gd (not compiled in by the PHP feature at all)"
# gd is not a real standalone PECL package for current PHP versions -
# it is a bundled core extension that only gets built via a configure
# flag (--with-jpeg/--with-webp/--with-freetype) during PHP's own
# compile. `pecl install gd` fails with "No releases available" even
# with a fully up-to-date channel, because there is nothing there to
# install. Build ext/gd directly from PHP's own source tree instead -
# the same technique the PHP feature itself uses as its xdebug fallback.
PHP_FULL_VERSION=$(php -r 'echo PHP_VERSION;')
# mktemp, not a fixed /tmp path: predictable names are open to symlink
# swaps by any local process between download and extract.
PHP_SRC_TMP="$(mktemp -d)"
trap 'rm -rf "$PHP_SRC_TMP"' EXIT
GD_BUILD_DIR="$PHP_SRC_TMP/gd"
mkdir -p "$GD_BUILD_DIR"
curl -fsSL "https://www.php.net/distributions/php-${PHP_FULL_VERSION}.tar.gz" -o "$PHP_SRC_TMP/php-src.tar.gz"
tar -xzf "$PHP_SRC_TMP/php-src.tar.gz" -C "$GD_BUILD_DIR" --strip-components=3 "php-${PHP_FULL_VERSION}/ext/gd"
(
  cd "$GD_BUILD_DIR"
  phpize
  ./configure --with-jpeg --with-webp --with-freetype
  make -j"$(nproc)"
  make install
)
echo 'extension=gd' | sudo tee "$CONF_DIR/gd.ini" > /dev/null

# Fail fast if the gd build above didn't actually take - composer and
# Drupal's installer both hard-require it, and a broken build surfacing
# here beats a confusing failure mid-provision.
php -r "exit(extension_loaded('gd') ? 0 : 1);" || { echo "gd extension failed to load" >&2; exit 1; }


echo "==> Greeting new terminals with the welcome guide"
# postAttachCommand output goes to whatever launched the container - DevPod
# prints it to its own CLI log, outside the container - so someone opening a
# terminal never sees it. The shell's own rc file is the only place that
# reliably reaches them.
#
# Both rc files, because the base image ships bash and zsh and which one a
# terminal opens depends on the client. Every interactive shell, not once: a
# one-shot marker gets spent by whichever shell the editor opens first, which
# is rarely the one the user is looking at.
#
# The marker line keeps a re-run (a rebuild that reuses the home volume, or
# running this script by hand) from appending a second greeting.
WELCOME_MARKER="# druxt-quickstart-serverless welcome guide"
for rc in "$HOME/.bashrc" "$HOME/.zshrc"; do
  if [ -f "$rc" ] && grep -qxF "$WELCOME_MARKER" "$rc"; then
    continue
  fi
  cat >> "$rc" <<SH

$WELCOME_MARKER
case \$- in
  *i*) bash "$(pwd)/.devcontainer/welcome.sh" ;;
esac
SH
done

echo "==> Trusting this repo's mise.toml"
mise trust

echo "==> Running npm install (triggers the full setup pipeline)"
# --loglevel=error: the root devDependencies are lint tooling that
# requires Node 22 (CI runs them there); installing them under the
# app's pinned Node 16 works fine but emits a wall of EBADENGINE
# warnings that drowns the real setup output on first run.
npm install --loglevel=error

echo "==> Ready"
bash .devcontainer/welcome.sh
