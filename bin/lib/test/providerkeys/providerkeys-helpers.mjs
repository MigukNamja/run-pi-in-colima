import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

export const ROOT = resolve(import.meta.dirname, "..", "..", "..", "..");
export const OWNER = resolve(ROOT, "bin", "lib", "providerkeys.sh");
export const ENVCHECK = resolve(ROOT, "bin", "lib", "envcheck.sh");
export const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");
export const LAUNCHERS = resolve(ROOT, "bin", "lib", "launchers.sh");
export const KEYGATE = resolve(ROOT, "bin", "lib", "keygate.sh");
export const MODELS = resolve(ROOT, "bin", "lib", "modelsfile.sh");
export const TPL_AFK = resolve(ROOT, "bin", "lib", "slice", "tpl", "afk.sh.tpl");
export const TPL_TUI = resolve(ROOT, "bin", "lib", "slice", "tpl", "tui.sh.tpl");
export const SECRETS = resolve(ROOT, "bin", "lib", "secretgate.sh");

const PK_SCRIPT =
  'set -euo pipefail\n' +
  'source "$LIB"\n' +
  'file="$1"; out="$2"; shift 2\n' +
  'if [ "$CMD" = pk_translate ]; then\n' +
  '  if pk_translate "$file" "$out"; then st=ok; else st=$?; fi\n' +
  'else\n' +
  '  if pk_parse "$file" "$@"; then st=ok; else st=$?; fi\n' +
  'fi\n' +
  'flat() { printf "%s" "$1" | tr "\\n" "|" | sed -e "s/|$//"; }\n' +
  'printf "st=%s\\nrequired=%s\\nlist=%s\\nkeyless=%s\\nnocred=%s\\nviol=%s\\ntr=%s\\nll=%s\\n" \\\n' +
  '  "$st" "$(flat "$PK_REQUIRED")" "$(flat "$PK_REQUIRED_LIST")" \\\n' +
  '  "$(flat "$PK_KEYLESS")" "$(flat "$PK_NO_CREDENTIAL")" "$(flat "$PK_VIOLATIONS")" \\\n' +
  '  "$(flat "$PK_TRANSLATED")" "$(flat "$PK_LINKLOCAL")"\n';

const MREF_SCRIPT =
  'set -euo pipefail\n' +
  'source "$LIB"\n' +
  'file="$1"; model="$3"\n' +
  'if pk_model_ref "$file" "$model"; then st=ok; else st=$?; fi\n' +
  'printf "st=%s\\nref=%s\\nerr=%s\\n" "$st" "${PK_MODEL_REF-}" "${PK_MODEL_ERR-}"\n';

export function runProviderkeysScript(script, fixture, cmd, args) {
  const dir = mkdtempSync(join(tmpdir(), "providerkeys-"));
  const file = join(dir, "models.json");
  if (fixture !== null) writeFileSync(file, typeof fixture === "string" ? fixture : JSON.stringify(fixture));
  try {
    const outFile = join(dir, "translated.json");
    const r = spawnSync("bash", ["-c", script, "pk", file, outFile, ...args], {
      encoding: "utf8",
      env: { ...process.env, LIB: OWNER, CMD: cmd },
    });
    assert.equal(r.status, 0, `harness failed: ${r.stderr}`);
    const out = {};
    for (const line of r.stdout.trim().split("\n")) {
      const i = line.indexOf("=");
      out[line.slice(0, i)] = line.slice(i + 1);
    }
    out.stderr = r.stderr;
    out.translatedJson = existsSync(outFile) ? readFileSync(outFile, "utf8") : null;
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const parse = (fixture, scope = []) => runProviderkeysScript(PK_SCRIPT, fixture, "pk_parse", scope);
export const translate = (fixture) => runProviderkeysScript(PK_SCRIPT, fixture, "pk_translate", []);
export const mref = (fixture, model) => runProviderkeysScript(MREF_SCRIPT, fixture, "pk_model_ref", [model]);
export const greenpt = (apiKey) => ({ providers: { greenpt: { baseUrl: "https://example.invalid", apiKey, models: [] } } });
