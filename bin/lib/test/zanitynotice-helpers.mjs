/**
 * Seam: bin/lib/test/zanitynotice-helpers.mjs — the zanity release-notice module fixture: the
 * scrubbed-PATH harness over the shipped module, a tools.list manifest whose zanity row the
 * notice reads its pin from, the cache path and notice-line vocabulary, and the seed/log spies.
 */

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BASH, ROOT, linkBoringTools, removeTree, dateSpy, sleepSpy } from "./gitleakspin-helpers.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const SHA = "32d338592f1fc5da81f30295cb1d8c453ca9bac651f540079c2816bacbc92ac6";

const MODULE = resolve(ROOT, "bin", "lib", "zanitynotice.sh");
const CACHE_REL = join(".sandcastle", ".zanity-release-check");
const PINNED = "0.7.1";
const MANIFEST = [
  `rg|release|15.2.0|15.2.0|BurntSushi/ripgrep|x|y|${SHA}|${SHA}|-`,
  `zanity|binary|${PINNED}|v${PINNED}|benomahony/zanity|zanity-linux-{arch}|-|${SHA}|${SHA}|-`,
  "",
].join("\n");
const NO_ZANITY_MANIFEST = MANIFEST.split("\n").filter((l) => !l.startsWith("zanity|")).join("\n");
const NOW = () => String(Math.floor(Date.now() / 1000));
const noticeLine = (pinned, latest) => `zanity update available: ${pinned} -> ${latest.replace(/^v/, "")} (pinned in tools.list)`;

const GH_STUB = [
  "#!/usr/bin/env bash",
  'printf \'%s\\n\' "$*" >> "${ZC_GH_LOG:?}"',
  'case "$1 $2" in',
  '  "auth status")',
  '    case "${ZC_GH_MODE:-answer}" in',
  "      hang) exec sleep 30 ;;",
  "      noauth) exit 1 ;;",
  "      *) exit 0 ;;",
  "    esac ;;",
  '  *"releases/latest"*)',
  '    case "${ZC_MODE:-answer}" in',
  "      hang) exec sleep 30 ;;",
  "      fail) exit 1 ;;",
  "      limited) printf '%s\\n' '{\"message\":\"API rate limit exceeded\"}' ;;",
  "      junk) printf '%s\\n' 'not json at all' ;;",
  "      *) printf '%s\\n' \"${ZC_TAG:-v0.8.0}\" ;;",
  "    esac ;;",
  "  *) exit 0 ;;",
  "esac",
  "",
].join("\n");

const CURL_STUB = [
  "#!/usr/bin/env bash",
  'printf \'%s\\n\' "$*" >> "${ZC_CURL_LOG:?}"',
  'case "${ZC_MODE:-answer}" in',
  "  hang) exec sleep 30 ;;",
  "  dead) exit 7 ;;",
  "  limited) printf '%s\\n' '{\"message\":\"API rate limit exceeded for 1.2.3.4.\"}'; exit 0 ;;",
  "  junk) printf '%s\\n' '<html>rate limited</html>'; exit 0 ;;",
  "esac",
  `printf '%s\\n' ${JSON.stringify('{"tag_name": "${ZC_TAG:-v0.8.0}", "name": "0.8.0"}')}`,
].join("\n");

function harness({ stubs = [], manifest = MANIFEST, writeManifest = true, cache = null, env = {}, now = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "zanitynotice-"));
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, "vito", "cezar", "lib"), { recursive: true });
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  mkdirSync(join(dir, "tools"), { recursive: true });
  mkdirSync(join(dir, "home"), { recursive: true });
  linkBoringTools(join(dir, "tools"));
  for (const [name, body] of stubs) writeFileSync(join(dir, "tools", name), body, { mode: 0o755 });
  const sleepLog = join(dir, "sleep.log");
  sleepSpy(join(dir, "tools"), sleepLog);
  if (now !== null) dateSpy(join(dir, "tools"), join(dir, "date.log"), now);
  copyFileSync(MODULE, join(dir, "bin", "lib", "zanitynotice.sh"));
  copyFileSync(resolve(ROOT, "bin", "lib", "boundedrun.sh"), join(dir, "bin", "lib", "boundedrun.sh"));
  if (writeManifest) writeFileSync(join(dir, "vito", "cezar", "lib", "tools.list"), manifest);
  const cachePath = join(dir, CACHE_REL);
  if (cache !== null) seedCache(cachePath, cache.attempt, cache.latest);
  const h = {
    dir,
    cachePath,
    manifestPath: join(dir, "vito", "cezar", "lib", "tools.list"),
    ghLog: join(dir, "gh.log"),
    curlLog: join(dir, "curl.log"),
    sleepLog,
    env: () => ({ ...process.env, PATH: join(dir, "tools"), HOME: join(dir, "home"), ZC_GH_LOG: h.ghLog, ZC_CURL_LOG: h.curlLog, ...env }),
    run: (script) =>
      spawnSync(BASH, ["-c", `set -euo pipefail\nsource bin/lib/zanitynotice.sh\n${script}`], {
        cwd: dir,
        encoding: "utf8",
        env: h.env(),
        timeout: spawnBackstopMs(),
      }),
    cleanup: () => removeTree(dir),
  };
  return h;
}

function seedCache(path, attempt, latest) {
  mkdirSync(join(path, ".."), { recursive: true });
  let body = `attempt=${attempt}\n`;
  if (latest !== null && latest !== undefined) body += `latest=${latest}\n`;
  writeFileSync(path, body);
  return path;
}

const cacheBody = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);
const logLines = (path, needle) => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((l) => l.includes(needle)) : []);

export { MODULE, CACHE_REL, PINNED, MANIFEST, NO_ZANITY_MANIFEST, NOW, noticeLine, GH_STUB, CURL_STUB, harness, seedCache, cacheBody, logLines };