#!/bin/sh
# git-credential-sandcastle — the sandbox git credential (ADR-0012).
# Answers `git credential fill` ONLY for github.com, ONLY when
# GH_TOKEN is set: the fine-grained PAT is a github.com credential,
# and a helper that answers every host would hand it to any remote
# a run points at. Empty output = git fails the request
# (GIT_TERMINAL_PROMPT=0 below keeps that a fast failure, never an
# interactive hang inside a non-interactive container).
case "$1" in
  get|fill|"") ;;
  *) exit 0 ;;
esac
[ -n "$GH_TOKEN" ] || exit 0
host="$(sed -n "s/^host=//p" | head -n 1)"
[ "$host" = github.com ] || exit 0
printf "username=x-access-token\npassword=%s\n" "$GH_TOKEN"
