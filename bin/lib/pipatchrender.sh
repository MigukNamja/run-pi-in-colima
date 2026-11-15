
render_pipatch_assembled() {
	local PIPATCH_SRC_DIR PIPATCH_PART
	PIPATCH_SRC_DIR="$SCRIPT_DIR/../tui-run/src"
	for PIPATCH_PART in pipatch-shared.mjs pipatch-verify.mjs pipatch-cli.mjs; do
		[[ -f "$PIPATCH_SRC_DIR/$PIPATCH_PART" ]] || { printf 'render_pipatch: source missing: %s/%s\n' "$PIPATCH_SRC_DIR" "$PIPATCH_PART" >&2; return 1; }
	done
	{
		printf '%s\n' \
			'#!/usr/bin/env node' \
			'import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";' \
			'import { join } from "node:path";' \
			'import { spawnSync } from "node:child_process";' \
			'import { pathToFileURL } from "node:url";'
		grep -vE '^(import |export |#!)' "$PIPATCH_SRC_DIR/pipatch-shared.mjs" || return 1
		grep -vE '^(import |export |#!)' "$PIPATCH_SRC_DIR/pipatch-verify.mjs" || return 1
		grep -vE '^(import |export |#!)' "$PIPATCH_SRC_DIR/pipatch-cli.mjs" || return 1
	} > .sandcastle/pipatch.mjs
}
