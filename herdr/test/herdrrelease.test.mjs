import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderableModelsFiles } from "../../harness/lib/modelsmodes.mjs";
import { LIB } from "./herdrrelease-fixture.mjs";
const PHASE = resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "afkslicelib", "shipgate.sh");
const TUI_SH = resolve(import.meta.dirname, "..", "..", "bin", "tui.sh");
const TPL_TUI = resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "tpl", "tui.sh.tpl");

test("seam exists: bin/lib/herdrrelease.sh with run_with_herdr_release", () => {
  assert.ok(existsSync(LIB), "bin/lib/herdrrelease.sh must exist");
  const src = readFileSync(LIB, "utf8");
  assert.match(src, /run_with_herdr_release\(\)/, "the seam function must be defined");
  assert.match(src, /trap ':' INT/, "the launcher must keep surviving SIGINT (ctrl+c path, #20)");
});

test("bin/tui.sh (live + template, in lockstep) wires the seam; plain exec path unchanged", () => {
  const live = readFileSync(TUI_SH, "utf8");
  const tpl = readFileSync(TPL_TUI, "utf8");
  const root = resolve(import.meta.dirname, "..", "..");
  const modelsFiles = renderableModelsFiles(root);
  assert.ok(modelsFiles.length > 0, "no models.json to render from — the committed fixture must exist");
  const MARK = "<<<herdrrelease-lockstep-render>>>";
  const rendered = spawnSync(
    "bash",
    [
      "-c",
      'set -euo pipefail\n' +
      'cd "$1"; shift\n' +
      'source bin/lib/slice/render.sh\n' +
      'source bin/lib/sentences.sh\n' +
      'source bin/lib/providerkeys.sh\n' +
      'tpl="$1"; mark="$2"; shift 2\n' +
      'for models in "$@"; do\n' +
      '  pk_parse "$models"\n' +
      '  [[ -z "$PK_REFUSAL_TEXT" && -n "$PK_REQUIRED_LIST" ]] || { echo "$models is not provisionable: $PK_REFUSAL_TEXT" >&2; exit 1; }\n' +
      '  tmp="$(mktemp)"\n' +
      '  render_template "$tmp" "$tpl" "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST" "${SENTENCE_ARGS[@]}"\n' +
      '  printf \'%s\\n\' "$mark"\n' +
      '  cat "$tmp"; rm -f "$tmp"\n' +
      'done\n',
      "lockstep", root, TPL_TUI, MARK, ...modelsFiles,
    ],
    { encoding: "utf8" },
  );
  assert.equal(rendered.status, 0, `render failed: ${rendered.stderr}`);
  const renders = rendered.stdout.split(`${MARK}\n`).slice(1);
  assert.equal(renders.length, modelsFiles.length, "one render per models file");
  renders.forEach((bytes, i) => {
    assert.equal(bytes, live, `live bin/tui.sh must stay byte-identical to its template rendered from ${modelsFiles[i]}`);
  });

  assert.match(live, /source bin\/lib\/herdrrelease\.sh/, "tui.sh must source the release seam");
  assert.match(live, /run_with_herdr_release "\$HERDR_PANE_ID" npx --yes tsx \.sandcastle\/tui\.mts/, "the Herdr branch must run the TUI through the seam");
  assert.match(live, /exec npx --yes tsx \.sandcastle\/tui\.mts/, "non-Herdr runs keep the plain exec");

  assert.ok(!live.includes("herdr pane release-agent"), "tui.sh must not inline the release call anymore (it lives in the seam)");
  assert.ok(!tpl.includes("herdr pane release-agent"), "template must not inline the release call anymore");

  assert.match(
    readFileSync(PHASE, "utf8"),
    /shipmanifest_ship "\$SCRIPT_DIR"/,
    "the installer must ship the seam into provisioned repos (next to envcheck.sh, #39; by the AFK phase via the shipped-set module)",
  );
});
