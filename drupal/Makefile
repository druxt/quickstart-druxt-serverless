SHELL=/bin/bash

WEBSERVER_HOST ?= 127.0.0.1
WEBSERVER_PORT ?= 8888
# Runtime files live in this checkout (gitignored), never a shared /tmp
# name - see runtime_dir() in .devtools/helpers.php.
DB_FILE ?= $(CURDIR)/.data/site.sqlite
# Recipes read these from the environment (.devtools/*) - a plain
# `make start WEBSERVER_PORT=9000` sets only the Make variable otherwise.
export WEBSERVER_HOST WEBSERVER_PORT DB_FILE

.PHONY: build assemble provision start stop info describe drush login debug reset delete destroy

help:
	@echo "COMMANDS"
	@echo "========"
	@echo "build           - Assemble, provision, and start (full local setup)."
	@echo "assemble        - Install Composer dependencies."
	@echo "provision       - Install the site (SQLite + committed Tome config/content)."
	@echo "start           - Start the PHP built-in development server."
	@echo "stop            - Stop the development server."
	@echo "info            - Print a read-only summary of the current environment (alias: describe)."
	@echo "drush           - Run a Drush command."
	@echo "login           - Run Drush uli (one-time login link)."
	@echo "debug           - Enable PHP XDebug step-debugging for the development server."
	@echo "reset           - Stop the server and wipe the throwaway database (aliases: delete, destroy)."

# Sequential on purpose: provision needs vendor/ (assemble) and start
# needs a provisioned site - `make -j build` must not interleave them.
build:
	$(MAKE) stop && $(MAKE) assemble && $(MAKE) provision && $(MAKE) start

assemble:
	./.devtools/assemble

provision:
	./.devtools/provision

start:
	./.devtools/start

stop:
	./.devtools/stop

info:
	@./.devtools/info

# DDEV uses `describe` for the equivalent of our `info`. Kept as an alias for
# muscle memory coming from DDEV.
describe: info

# Enable PHP XDebug step-debugging by restarting the PHP server with
# `-d xdebug.mode=debug -d xdebug.start_with_request=yes`. Run `make start`
# to disable.
debug:
	@[ "$$(./.devtools/info xdebug)" = "enabled" ] && echo "XDebug is already enabled. Run 'make start' to disable." || \
		(XDEBUG=1 ./.devtools/start && sleep 1 && [ "$$(./.devtools/info xdebug)" = "enabled" ] && echo "Enabled XDebug. Run 'make start' to disable." || (echo "Failed to enable XDebug." && exit 1))

# Allow running Drush commands with `make drush <command>`.
#
# Every target this Makefile defines, so a Drush argument that collides with
# one can be caught below.
MAKE_TARGETS := help build assemble provision start stop info describe debug \
                drush login delete destroy reset

ifeq (drush,$(firstword $(MAKECMDGOALS)))
  DRUSH_RUN_ARGS := $(wordlist 2,$(words $(MAKECMDGOALS)),$(MAKECMDGOALS))

  # Swallow the trailing goals so make does not try to build them. This uses a
  # match-anything rule rather than `$(eval $(DRUSH_RUN_ARGS):;@:)`, because
  # almost every Drush command is namespaced with a colon and make reads
  # `tome:export:` as a rule of its own, failing with "target pattern contains
  # no '%'". Make cannot have a colon in a target name at all, so a
  # match-anything rule is the only way to accept those goals.
  #
  # It only applies to goals with no rule of their own, though, so a Drush
  # argument that happens to share a name with a real target (`make drush help`)
  # would run Drush *and* that target. Refuse that rather than quietly do both.
  # Check the goals, not DRUSH_RUN_ARGS: a DRUSH_RUN_ARGS given on the command
  # line overrides the assignment above, and is the escape hatch below.
  DRUSH_GOAL_CLASH := $(filter $(MAKE_TARGETS),$(wordlist 2,$(words $(MAKECMDGOALS)),$(MAKECMDGOALS)))
  ifneq ($(DRUSH_GOAL_CLASH),)
    $(error `$(DRUSH_GOAL_CLASH)` is also a make target, so `make drush \
      $(DRUSH_RUN_ARGS)` would run both. Use: make drush \
      DRUSH_RUN_ARGS="$(DRUSH_RUN_ARGS)")
  endif

  # Flags cannot be goals either, because make claims them for itself, so
  # `make drush tome:export --yes` never reaches Drush. Same escape hatch.
  %:
	@:
endif

drush:
	vendor/bin/drush -r $(CURDIR)/web $(DRUSH_RUN_ARGS)

login:
	vendor/bin/drush -r $(CURDIR)/web uli

# DDEV uses `delete` and Lando uses `destroy` for what our `reset` does.
delete destroy: reset

reset: stop
	rm -f "$(DB_FILE)" .data/php-server.log .data/php-server.pid > /dev/null 2>&1 || true

.DEFAULT_GOAL := build
