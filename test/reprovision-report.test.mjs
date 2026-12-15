import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFixture, OWNER, OLD_SET, SAME_SET, NEW_SET } from "./reprovision-fixture.mjs";

function runReport(oldContent, newContent) {
  const dir = mkdtempSync(join(tmpdir(), "reprov-report-"));
  try {
    const oldF = oldContent === null ? null : writeFixture(dir, "old.json", oldContent);
    const newF = writeFixture(dir, "new.json", newContent);
    const r = spawnSync(
      "bash",
      [
        "-c",
        'set -euo pipefail\n' +
        'source "$LIB"\n' +
        'if pk_report "$1" "$2"; then st=ok; else st=$?; fi\n' +
        'printf "st=%s\\nkind=%s\\nchanged=%s\\nwrite=%s\\n" "$st" "$PK_REPORT_KIND" "$PK_REPORT_CHANGED" "$PK_REPORT_WRITE"\n' +
        'while IFS= read -r line; do printf "line=%s\\n" "$line"; done <<< "$PK_REPORT_TEXT"\n',
        "x", oldF, newF,
      ],
      { encoding: "utf8", env: { ...process.env, LIB: OWNER } },
    );
    assert.equal(r.status, 0, `harness failed: ${r.stderr}`);
    return r.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("pk_report: no baseline on disk reports a first copy-all run, not a previous count", () => {
  const out = runReport(null, OLD_SET);
  assert.match(out, /st=ok/);
  assert.match(out, /kind=first/);
  assert.match(out, /changed=0/, "a first run invalidates no existing image");
  assert.match(out, /write=1/, "the write verdict is the kind's, not the build flag's (#96)");
  assert.match(out, /line=models\.json: first copy-all run — greenpt gone copied verbatim from the host set \(no baseline on disk\)/);
});

test("pk_report: an unchanged run collapses to one line", () => {
  const out = runReport(SAME_SET, OLD_SET);
  assert.match(out, /kind=unchanged/);
  assert.match(out, /changed=0/);
  assert.match(out, /write=0/, "unchanged is the only kind that discards the pending copy");
  assert.equal((out.match(/^line=/gm) || []).length, 1, "collapsed = exactly one report line");
  assert.match(out, /line=models\.json: unchanged — provider set still greenpt gone \(collapsed; nothing to do\)/);
});

test("pk_report: a provider delta reports added/removed plus the rebuild consequence", () => {
  const out = runReport(OLD_SET, NEW_SET);
  assert.match(out, /kind=set_changed/);
  assert.match(out, /changed=1/);
  assert.match(out, /write=1/);
  assert.match(out, /line=models\.json: provider set changed — added: fresh; removed: gone \(now: greenpt fresh\)/);
  assert.match(out, /line=a changed models\.json takes effect on the next container launch — no image rebuild needed \(config is mounted \+ copied at start\)/);
});

test("pk_report: removal-only deltas say added: none; content-only changes keep the set line", () => {
  const removalOnly = {
    providers: { greenpt: { baseUrl: "https://a.invalid", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] } },
  };
  let out = runReport(OLD_SET, removalOnly);
  assert.match(out, /kind=set_changed/);
  assert.match(out, /added: none; removed: gone/);
  out = runReport(
    OLD_SET,
    (() => {
      const c = JSON.parse(JSON.stringify(OLD_SET));
      c.providers.greenpt.models.push({ id: "kimi-k3" });
      return c;
    })(),
  );
  assert.match(out, /kind=content_changed/);
  assert.match(out, /changed=1/);
  assert.match(out, /write=1/);
  assert.match(out, /line=models\.json: provider set unchanged \(greenpt gone\) but content changed — takes effect on the next container launch; no image rebuild needed \(config is mounted \+ copied at start\)/);
});

test("the write verdict applied end to end: only `unchanged` discards the generated models.json (#96)", () => {
  const render = (c) => (typeof c === "string" ? c : JSON.stringify(c, null, 2) + "\n");
  const applyVerdict = (oldContent, newContent, check) => {
    const dir = mkdtempSync(join(tmpdir(), "reprov-apply-"));
    try {
      const baseline = join(dir, "models.json");
      const pending = join(dir, "models.json.new");
      if (oldContent !== null) writeFileSync(baseline, render(oldContent));
      writeFileSync(pending, render(newContent));
      const r = spawnSync(
        "bash",
        [
          "-c",
          'set -euo pipefail\n' +
          'source "$LIB"\n' +
          'pk_report "$1" "$2"\n' +
          'printf "kind=%s\\nchanged=%s\\nwrite=%s\\n" "$PK_REPORT_KIND" "$PK_REPORT_CHANGED" "$PK_REPORT_WRITE"\n' +
          'while IFS= read -r line; do printf "line=%s\\n" "$line"; done <<< "$PK_REPORT_TEXT"\n' +
          'if [[ "$PK_REPORT_WRITE" == "1" ]]; then mv "$2" "$1"; else rm -f "$2"; fi\n' +
          '[[ -f "$1" ]] && echo "baseline=present" || echo "baseline=absent"\n' +
          '[[ -f "$2" ]] && echo "pending=present" || echo "pending=gone"\n',
          "x", baseline, pending,
        ],
        { encoding: "utf8", env: { ...process.env, LIB: OWNER } },
      );
      assert.equal(r.status, 0, `harness failed: ${r.stderr}`);
      check(r.stdout, baseline);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  applyVerdict(null, OLD_SET, (out, baseline) => {
    assert.match(out, /kind=first/);
    assert.match(out, /changed=0/, "a first run invalidates no existing image");
    assert.match(out, /write=1/);
    assert.match(out, /first copy-all run/);
    assert.match(out, /baseline=present/, "the generated models.json must be left behind — the image build COPYs it");
    assert.match(out, /pending=gone/);
    assert.equal(readFileSync(baseline, "utf8"), render(OLD_SET), "the baseline is the generated copy, byte-identical");
  });
  applyVerdict(SAME_SET, SAME_SET, (out) => {
    assert.match(out, /kind=unchanged/);
    assert.match(out, /changed=0/);
    assert.match(out, /write=0/);
    assert.match(out, /baseline=present/);
    assert.match(out, /pending=gone/, "byte-identical — the pending copy carries nothing new");
  });
  applyVerdict(
    OLD_SET,
    (() => {
      const c = JSON.parse(JSON.stringify(OLD_SET));
      c.providers.greenpt.models.push({ id: "kimi-k3" });
      return c;
    })(),
    (out) => {
      assert.match(out, /kind=content_changed/);
      assert.match(out, /changed=1/);
      assert.match(out, /write=1/);
    },
  );
  applyVerdict(OLD_SET, NEW_SET, (out) => {
    assert.match(out, /kind=set_changed/);
    assert.match(out, /changed=1/);
    assert.match(out, /write=1/);
  });
});

test("pk_report: a missing NEW file is a caller bug — status 3", () => {
  const dir = mkdtempSync(join(tmpdir(), "reprov-"));
  try {
    const oldF = writeFixture(dir, "old.json", OLD_SET);
    const r = spawnSync(
      "bash",
      ["-c", 'set -euo pipefail\nsource "$LIB"\npk_report "$1" "$2" && echo ok || echo "rc=$?"\n', "x", oldF, join(dir, "nope.json")],
      { encoding: "utf8", env: { ...process.env, LIB: OWNER } },
    );
    assert.match(r.stdout, /rc=3/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
