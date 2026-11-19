#!/usr/bin/env bash
status=/home/agent/outbox/setup-status.txt
skip_npm_ci=0
if [ "${1:-}" = "--probe-skip-npm-ci" ]; then skip_npm_ci=1; status=${2:?status path}; fi
start=$(date +%s)
if [ "$skip_npm_ci" = 1 ] || timeout 240 bash bin/lib/safeinstall.sh linux ci --no-audit --no-fund --loglevel=error --fetch-retries=3 >/tmp/afk-setup-npm.log 2>&1; then
  end=$(date +%s)
  line="ok in $((end - start))s"
  if [ "$skip_npm_ci" = 1 ]; then line="skipped npm ci: named exception sandbox-setup-npm-ci (egress probe, #894)"; fi
else
  code=$?
  end=$(date +%s)
  if [ "$code" = 124 ]; then
    line="failed after $((end - start))s: install timed out"
  else
    cause=$(grep -a -e "npm error" /tmp/afk-setup-npm.log | grep -v -e "complete log" | tr -d "\000-\010\013\014\016-\037\177" | tail -n 1 | cut -c 1-200)
    if [ -z "$cause" ]; then cause="npm ci exited $code"; fi
    line="failed after $((end - start))s: $cause"
  fi
fi
printf "%s" "$line" >"$status.tmp" && mv -f "$status.tmp" "$status"
exit 0
