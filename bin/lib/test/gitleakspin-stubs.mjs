/**
 * Seam: bin/lib/test/gitleakspin-stubs.mjs — the network stubs and sandbox assets the gitleakspin
 * families share: the curl and gh stubs with their hang/fail/limited modes, the sha256
 * helper, and the sandbox's tui.mts/main.mts, Dockerfile pair, entrypoint and models.json.
 */

import { createHash } from "node:crypto";
import { tplSha } from "../../../harness/lib/tplsha.mjs";

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const TUI_MTS = 'import { interactive } from "@ai-hero/sandcastle";\ninteractive({ docker: { imageName: "sandcastle:gitleakspin" } });\n';
const MAIN_MTS = 'const AFK_AGENT = pi("greenpt/glm-5.3-flash:medium");\nrun({ docker: { imageName: "sandcastle:gitleakspin-afk" } });\n';
const stamp = (tpl) => `# render stamp: tpl ${tpl} sha256:${tplSha(tpl)} — template changed? run bin/init-repo.sh\n`;
const DF =
  "FROM scratch\n" +
  "RUN npm install -g @earendil-works/pi-coding-agent@9.9.9\n" +
  "RUN cd /home/agent && for p in \"pi-web-access@9.9.9\"  ; do pi install \"npm:$p\" --no-approve || exit 1; done\n" +
  "COPY entrypoint.sh /usr/local/bin/sandcastle-entrypoint.sh\n" +
  stamp("Dockerfile.tpl");
const DF_AFK =
  "FROM scratch\n" +
  "RUN npm install -g @earendil-works/pi-coding-agent@9.9.9\n" +
  "COPY entrypoint.sh /usr/local/bin/sandcastle-entrypoint.sh\n" +
  stamp("Dockerfile.afk.tpl");
const EPI = "#!/bin/sh\nexec \"$@\"\n";
const MODELS = JSON.stringify({
  providers: {
    greenpt: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
    kapitsa: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
    tensorx: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
  },
});

const CURL_STUB = [
  "#!/usr/bin/env bash",
  'printf \'%s\\n\' "$*" >> "${GL_LOG:?}"',
  'case "${GL_MODE:-answer}" in',
  "  hang) sleep 30 </dev/null >/dev/null 2>&1 ;;",
  "  fail22) exit 22 ;;",
  "  limited) printf '%s\\n' '{\"message\":\"API rate limit exceeded for 1.2.3.4.\",\"documentation_url\":\"https://docs.github.com\"}'; exit 0 ;;",
  "esac",
  'case "${GL_MODE:-answer}" in slow) sleep 0.5 ;; esac',
  "printf '%s\\n' '{\"tag_name\": \"v8.31.0\", \"name\": \"8.31.0\"}'",
].join("\n");

const GH_STUB = [
  "#!/usr/bin/env bash",
  'printf \'%s\\n\' "$*" >> "${GH_LOG:?}"',
  'case "$1 $2" in',
  '  "auth status")',
  '    case "${GH_AUTH_MODE:-answer}" in',
  "      hang) sleep 30 </dev/null >/dev/null 2>&1 ;;",
  '      *) exit "${GH_AUTH_EXIT:-0}" ;;',
  "    esac ;;",
  '  "issue list") printf \'%s\\n\' $\'186\\tstub title\' ;;',
  '  *"releases/latest"*)',
  '    case "${GH_MODE:-answer}" in',
  "      hang) sleep 30 </dev/null >/dev/null 2>&1 ;;",
  "      fail) exit 1 ;;",
  "      limited) printf '%s\\n' '{\"message\":\"API rate limit exceeded\"}' ;;",
  "      *) printf '%s\\n' 'v8.31.0' ;;",
  "    esac ;;",
  "  *) exit 0 ;;",
  "esac",
  "",
].join("\n");

export {
  CURL_STUB, GH_STUB, sha256, TUI_MTS, MAIN_MTS, stamp, DF, DF_AFK, EPI, MODELS,
};