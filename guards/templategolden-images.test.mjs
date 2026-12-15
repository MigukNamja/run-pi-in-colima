import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { FIXTURES, LIVE, TPL_DIR, TUI_RUN_SRC, discard, goldenBytes, renderGolden, seamValues } from "./templategolden-kit.mjs";

const NPM_EXTENSIONS = [
  "@shuhaowu/pi-tps-report",
  "pi-agentsmd",
  "pi-context-tools",
  "pi-web-access",
];
const NPM_LIST = NPM_EXTENSIONS.map((p) => `"${p}"`).join(" ") + " ";

const PINNED_CLI = "@earendil-works/pi-coding-agent@9.9.9";
const PINNED_NPM_LIST = NPM_EXTENSIONS.map((p) => `"${p}@9.9.9"`).join(" ") + " ";
const PROVIDER_KEY_NAMES = "GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY";

const freshnessSkip = (name) => ({ skip: existsSync(join(LIVE, name)) ? false : "the provisioned copy is not tracked: bin/init-repo.sh writes it, so a clean tree has nothing to compare against and the freshness of the live Dockerfile went unchecked" });
const LIVE_CLI = /^RUN npm install -g (\S+)$/;
const LIVE_EXTENSIONS = /^RUN cd \S+ && for p in (.*?) ; do pi install /;
const LIVE_PROVIDER_KEYS = /^ *'  unset (.+)' \\$/;

function pimirrorStamp(tplName) {
  const r = spawnSync(
    "bash",
    ["-c", [
      "set -euo pipefail",
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "image", "pimirror.sh"))}`,
      `printf '%s\\n' "$PIMIRROR_TPL_SHA_DOCKERFILE" "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK"`,
    ].join("\n")],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `pimirror stamp probe failed: ${r.stderr}`);
  const [shaDf, shaAf] = r.stdout.split("\n");
  const sha = { "Dockerfile.tpl": shaDf, "Dockerfile.afk.tpl": shaAf }[tplName];
  assert.ok(sha, `no stamp constant for ${tplName}`);
  return `# render stamp: tpl ${tplName} sha256:${sha} — template changed? run bin/init-repo.sh\n`;
}

function recoverLiveValue(live, label, shape) {
  const hits = [...readFileSync(live, "utf8").matchAll(new RegExp(shape, "gm"))];
  assert.equal(
    hits.length,
    1,
    `${live}: expected exactly one ${label} line matching ${shape.source}, found ${hits.length} — the provisioned shape changed, so teach this recovery the new line rather than trusting a stale artifact`,
  );
  return hits[0][1];
}

function bakedValues() {
  const r = spawnSync(
    "bash",
    ["-c", [
      "set -euo pipefail",
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "slice", "render.sh"))}`,
      `printf '%s\\0' "GITLEAKS_RUN=$(cat ${JSON.stringify(join(TPL_DIR, "gitleaks.tpl"))})"`,
      `printf '%s\\0' "RW_VERSION=$(source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "repowisepin.sh"))} && repowise_pin)"`,
      `printf '%s\\0' "GHFETCH_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(join(TPL_DIR, "ghfetch.sh.tpl"))})"`,
      `printf '%s\\0' "GITCRED_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(join(TPL_DIR, "gitcred.sh.tpl"))})"`,
      `printf '%s\\0' "HOLD_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(join(TPL_DIR, "hold.sh.tpl"))})"`,
      `printf '%s\\0' "PIWORK_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(join(TPL_DIR, "piwork.sh.tpl"))})"`,
    ].join("\n")],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `baked-script render-value probe failed: ${r.stderr}`);
  return r.stdout.split("\0").filter(Boolean);
}

test("Dockerfile.afk renders byte-identical to the frozen golden (#127, synthetic pin — determinism)", () => {
  const { bytes, dir } = renderGolden(join(TPL_DIR, "Dockerfile.afk.tpl"), [`PI_CLI_PKG=${PINNED_CLI}`, ...bakedValues(), ...seamValues("seam_dockerfile_render_values")]);
  try {
    assert.ok(Buffer.concat([bytes, Buffer.from(pimirrorStamp("Dockerfile.afk.tpl"))]).equals(goldenBytes("Dockerfile.afk.golden")), "Dockerfile.afk render drifted from the frozen golden");
  } finally {
    discard(dir);
  }
});

test("Dockerfile.afk tracks the live provisioned copy with the pin recovered from it (freshness)", freshnessSkip("Dockerfile.afk"), () => {
  const live = join(LIVE, "Dockerfile.afk");
  const { bytes, dir } = renderGolden(join(TPL_DIR, "Dockerfile.afk.tpl"), [
    `PI_CLI_PKG=${recoverLiveValue(live, "pi CLI install", LIVE_CLI)}`,
    ...bakedValues(),
    ...seamValues("seam_dockerfile_render_values"),
  ]);
  try {
    assert.ok(
      Buffer.concat([bytes, Buffer.from(pimirrorStamp("Dockerfile.afk.tpl"))]).equals(readFileSync(live)),
      "the provisioned Dockerfile.afk diverged from the current template render at its own pins — re-run: ./bin/init-repo.sh . --skip-build",
    );
  } finally {
    discard(dir);
  }
});

test("Dockerfile renders byte-identical to the frozen golden (synthetic pins — determinism)", () => {
  const { bytes, dir } = renderGolden(join(TPL_DIR, "Dockerfile.tpl"), [
    ...bakedValues(),
    `NPM_EXTENSIONS=${PINNED_NPM_LIST}`,
    `PI_CLI_PKG=${PINNED_CLI}`,
    `PROVIDER_KEY_NAMES=${PROVIDER_KEY_NAMES}`,
    ...seamValues("seam_dockerfile_render_values"),
  ]);
  try {
    assert.ok(Buffer.concat([bytes, Buffer.from(pimirrorStamp("Dockerfile.tpl"))]).equals(goldenBytes("Dockerfile.golden")), "Dockerfile render drifted from the frozen golden");
  } finally {
    discard(dir);
  }
});

test("Dockerfile tracks the live provisioned copy with the pins recovered from it (freshness)", freshnessSkip("Dockerfile"), () => {
  const live = join(LIVE, "Dockerfile");
  const { bytes, dir } = renderGolden(join(TPL_DIR, "Dockerfile.tpl"), [
    ...bakedValues(),
    `NPM_EXTENSIONS=${recoverLiveValue(live, "extension install list", LIVE_EXTENSIONS)}`,
    `PI_CLI_PKG=${recoverLiveValue(live, "pi CLI install", LIVE_CLI)}`,
    `PROVIDER_KEY_NAMES=${recoverLiveValue(live, "provider-key unset", LIVE_PROVIDER_KEYS)}`,
    ...seamValues("seam_dockerfile_render_values"),
  ]);
  try {
    assert.ok(
      Buffer.concat([bytes, Buffer.from(pimirrorStamp("Dockerfile.tpl"))]).equals(readFileSync(live)),
      "the provisioned Dockerfile diverged from the current template render at its own pins — re-run: ./bin/init-repo.sh . --skip-build",
    );
  } finally {
    discard(dir);
  }
});

test("entrypoint.sh renders byte-identical to its golden (+ #364 seam-contract placeholders)", () => {
  const { bytes, dir } = renderGolden(join(TPL_DIR, "entrypoint.sh.tpl"), seamValues("seam_entrypoint_render_values"));
  try {
    assert.ok(bytes.equals(goldenBytes("entrypoint.sh.golden")), "entrypoint.sh render drifted from the frozen golden");
    assert.ok(bytes.equals(readFileSync(join(LIVE, "entrypoint.sh"))), "entrypoint.sh render diverged from the live provisioned copy");
  } finally {
    discard(dir);
  }
});

test("#244: every tmux client path grants the utf8 terminal feature (glyph corruption regression guard)", () => {
  const ep = readFileSync(join(TPL_DIR, "entrypoint.sh.tpl"), "utf8");
  assert.ok(
    ep.includes('set -as terminal-features ",*:utf8"'),
    "entrypoint.sh.tpl lost the server-side utf8 terminal feature — #244 glyph corruption returns",
  );
  const tui = readFileSync(join(TUI_RUN_SRC, "tui.mts.tpl"), "utf8");
  assert.ok(
    tui.includes("tmux -L pi-work -u attach") && tui.includes("tmux -L pi-work -u new-session"),
    "tui-run/src/tui.mts.tpl wrap lost the client-side -u flag on a tmux invocation — #244 glyph corruption returns",
  );
  const piWork = readFileSync(join(TPL_DIR, "piwork.sh.tpl"), "utf8");
  assert.ok(
    piWork.includes("exec tmux -L pi-work -u new-session -A -s pi-work pi"),
    "piwork.sh.tpl pi-work spawner lost the client-side -u flag — #244 glyph corruption returns",
  );
});

test("#332: every herdr CLI invocation in tui.mts carries a timeout (wedged-CLI session-freeze regression guard)", () => {
  const tui = readFileSync(join(TUI_RUN_SRC, "tui.mts.tpl"), "utf8");
  assert.ok(tui.includes("const HERDR_CLI_TIMEOUT_MS = "), "the shared herdr CLI timeout constant must be defined in tui-run/src/tui.mts.tpl");
  const sites = tui.match(/spawnSync\("herdr"[^\n]*/g) ?? [];
  assert.ok(sites.length >= 2, `expected the startup probe and the ladder's herdrRun call site, found ${sites.length}`);
  for (const site of sites) {
    assert.ok(
      site.includes("timeout: HERDR_CLI_TIMEOUT_MS"),
      `herdr CLI call without a timeout — a wedged CLI would freeze the whole interactive session: ${site}`,
    );
  }
});

test("#337/#357: pi-work never sources .sandcastle/.env — every container-env value arrives via the launcher's forwards", () => {
  const piWork = readFileSync(join(TPL_DIR, "piwork.sh.tpl"), "utf8");
  assert.ok(!piWork.includes(".sandcastle/.env"), "pi-work must not reference .sandcastle/.env at all (#357: the credential-proxy store's forwards.env is the one value source — a sourced .env could clobber the forwarded GH_TOKEN/TAILSCALE_AUTHKEY)");
  assert.ok(!piWork.includes('set -a'), "no set -a source block may remain — the filtered-.env copy is gone");
  const golden = readFileSync(join(FIXTURES, "Dockerfile.golden"), "utf8");
  assert.ok(!golden.includes(".sandcastle/.env"), "the frozen golden must carry the same absence");
});
