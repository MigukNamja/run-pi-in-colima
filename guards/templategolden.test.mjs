import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  FIXTURES,
  HERDR_SRC,
  LIVE,
  PROVIDER_KEY_NAMES,
  TPL_DIR,
  TUI_RUN_SRC,
  dispose,
  goldenBytes,
  renderGolden,
  seamValues,
} from "./templategolden-kit.mjs";

const BROKER_MODULES = [
  "herdr-broker/herdr-broker.mjs",
  "herdr-broker/herdr-broker-auth.mjs",
  "herdr-broker/herdr-broker-connection.mjs",
  "herdr-broker/herdr-broker-context.mjs",
  "herdr-broker/herdr-broker-inspect.mjs",
  "herdr-broker/herdr-broker-listen.mjs",
  "herdr-broker/herdr-broker-pause.mjs",
  "herdr-broker/herdr-broker-report.mjs",
  "herdr-broker/herdr-broker-request.mjs",
  "herdr-broker/herdr-broker-resume.mjs",
  "herdr-broker/herdr-broker-session-meta.mjs",
  "herdr-broker/herdr-broker-upstream.mjs",
  "herdr-broker/herdr-broker-watchdog.mjs",
  "herdr-broker/herdr-broker-wire.mjs",
];

const MODEL_REF = "greenpt/glm-5.3-flash";
const THINKING = "medium";
const IMAGE = "sandcastle:run-pi-in-colima";

test("afk.sh renders byte-identical to the heredoc generator's output (#357: no key-name render value)", () => {
  const { bytes, dir } = renderGolden(join(TPL_DIR, "afk.sh.tpl"));
  try {
    assert.ok(bytes.equals(goldenBytes("afk.sh.golden")), "afk.sh render drifted from the frozen golden");
  } finally {
    dispose(dir);
  }
});

test("tui.sh renders byte-identical to the heredoc generator's output (#357: no key-name render value)", () => {
  const { bytes, dir } = renderGolden(join(TPL_DIR, "tui.sh.tpl"));
  try {
    assert.ok(bytes.equals(goldenBytes("tui.sh.golden")), "tui.sh render drifted from the frozen golden");
  } finally {
    dispose(dir);
  }
});

test("herdr-working.mjs renders byte-identical to the heredoc generator's output (folder source)", () => {
  const { bytes, dir } = renderGolden(join(HERDR_SRC, "herdr/herdr-working.mjs"));
  try {
    assert.ok(bytes.equals(goldenBytes("herdr-working.mjs.golden")), "herdr-working.mjs render drifted");
  } finally {
    dispose(dir);
  }
});

for (const name of ["herdr/herdr-ladder-wire.mjs", "herdr/herdr-ladder-tier.mjs", "herdr/herdr-ladder-channel.mjs"]) {
  test(`${name} renders byte-identical to its frozen golden (#662, folder source)`, (t) => {
    const { bytes, dir } = renderGolden(join(HERDR_SRC, name));
    t.after(() => dispose(dir));
    assert.ok(bytes.equals(goldenBytes(`${name}.golden`)), `${name} render drifted`);
    assert.ok(bytes.equals(readFileSync(join(LIVE, name))), `${name} render diverged from the live provisioned copy`);
  });
}

for (const name of BROKER_MODULES) {
  test(`${name} renders byte-identical to its frozen golden (folder source)`, () => {
    const { bytes, dir } = renderGolden(join(HERDR_SRC, name));
    try {
      assert.ok(bytes.equals(goldenBytes(`${name}.golden`)), `${name} render drifted from the golden frozen at #409's split (the render is a verified copy: no substitution pairs)`);
    } finally {
      dispose(dir);
    }
  });
}

test("herdr-ladder.mjs renders byte-identical to the frozen golden (#67, folder source)", () => {
  const { bytes, dir } = renderGolden(join(HERDR_SRC, "herdr/herdr-ladder.mjs"));
  try {
    assert.ok(bytes.equals(goldenBytes("herdr-ladder.mjs.golden")), "herdr-ladder.mjs render drifted");
    assert.ok(bytes.equals(readFileSync(join(LIVE, "herdr/herdr-ladder.mjs"))), "herdr-ladder.mjs render diverged from the live provisioned copy");
  } finally {
    dispose(dir);
  }
});

test("SETUP_ISSUE_TRACKER.md renders byte-identical to the heredoc generator's output", () => {
  const { bytes, dir } = renderGolden(join(TPL_DIR, "SETUP_ISSUE_TRACKER.md.tpl"));
  try {
    assert.ok(bytes.equals(goldenBytes("SETUP_ISSUE_TRACKER.md.golden")), "setup-doc render drifted");
  } finally {
    dispose(dir);
  }
});

test("tui.mts renders byte-identical to the heredoc generator's output (frozen values, folder source)", () => {
  const guardDeletes = [...PROVIDER_KEY_NAMES.split(" "), "GH_TOKEN", "TAILSCALE_AUTHKEY"]
    .map((k) => `delete process.env.${k};`)
    .join("\n");
  const { bytes, dir } = renderGolden(join(TUI_RUN_SRC, "tui.mts.tpl"), [
    `MODEL_REF=${MODEL_REF}`,
    `THINKING=${THINKING}`,
    `IMAGE=${IMAGE}`,
    `GUARD_DELETES=${guardDeletes}`,
    ...seamValues("seam_tui_render_values"),
  ]);
  try {
    assert.ok(bytes.equals(goldenBytes("tui.mts.golden")), "tui.mts render drifted from the frozen golden");
  } finally {
    dispose(dir);
  }
});

test("every template file has a frozen golden (and vice versa)", () => {
  const tpls = ["afk.sh.tpl", "Dockerfile.afk.tpl", "tui.sh.tpl", "SETUP_ISSUE_TRACKER.md.tpl", "Dockerfile.tpl", "entrypoint.sh.tpl"];
  for (const t of tpls) {
    const g = t.replace(/\.tpl$/, ".golden");
    assert.ok(existsSync(join(TPL_DIR, t)), `template missing: ${t}`);
    assert.ok(existsSync(join(FIXTURES, g)), `golden missing: ${g}`);
  }
  const folderSources = [
    [HERDR_SRC, "herdr/herdr-working.mjs", "herdr/src"],
    ...BROKER_MODULES.map((name) => [HERDR_SRC, name, "herdr/src"]),
    [HERDR_SRC, "herdr/herdr-ladder.mjs", "herdr/src"],
    ...["herdr/herdr-ladder-wire.mjs", "herdr/herdr-ladder-tier.mjs", "herdr/herdr-ladder-channel.mjs"].map((name) => [HERDR_SRC, name, "herdr/src"]),
    [TUI_RUN_SRC, "tui.mts.tpl", "tui-run/src"],
  ];
  for (const [srcDir, s, rel] of folderSources) {
    const g = `${s.split("/").pop().replace(/\.tpl$/, "")}.golden`;
    assert.ok(existsSync(join(srcDir, s)), `folder source missing: ${rel}/${s}`);
    assert.ok(existsSync(join(FIXTURES, g)), `golden missing: ${g}`);
  }
});
