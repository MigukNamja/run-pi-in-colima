import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GOLDEN_PIN } from "../harness/lib/humanonlypins.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const DOC = resolve(ROOT, "docs", "architecture", "scaffold-payload.md");
const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");

function installerNpmExtensions() {
  const src = readFileSync(INSTALLER, "utf8");
  const m = /NPM_EXTENSIONS=\(\n((?:  "[^"]+"\n)+)\)/.exec(src);
  assert.ok(m, "bin/init-repo.sh must carry the NPM_EXTENSIONS array literal");
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

function censusKeptSet() {
  const doc = readFileSync(DOC, "utf8");
  const m = /```text\n((?:@?[\w./-]+\n)+)```/.exec(
    doc.slice(doc.indexOf("## The npm package census")),
  );
  assert.ok(m, "the census must carry the fenced kept-set block");
  return m[1].trim().split("\n");
}

test("#552: the census's kept set is NPM_EXTENSIONS, order-exactly — a package cannot join or leave the image undocumented", () => {
  const installed = installerNpmExtensions();
  const kept = censusKeptSet();
  assert.deepEqual(kept, installed);
});

test("#552: the dropped packages are gone from every copy of the list, not just the installer", () => {
  const dropped = ["pi-web-fetch", "@juicesharp/rpiv-ask-user-question", "pi-advisor-flow"];
  const installer = readFileSync(INSTALLER, "utf8");
  const arrayMatch = /NPM_EXTENSIONS=\(\n((?:  "[^"]+"\n)+)\)/.exec(installer);
  assert.ok(arrayMatch, "bin/init-repo.sh must carry the NPM_EXTENSIONS array literal");
  const copies = [
    resolve(ROOT, "test", "compatroundtrip.test.mjs"),
    resolve(ROOT, GOLDEN_PIN),
    resolve(ROOT, "bin", "lib", "image", "test", "imagebuild", "imagebuild.test.mjs"),
    resolve(ROOT, "README.md"),
    resolve(ROOT, ".sandcastle", ".pi", "agent", "settings.json"),
  ];
  const copyTexts = new Map(copies.map((file) => [file, readFileSync(file, "utf8")]));
  dropped.forEach((name) => {
    assert.ok(!arrayMatch[0].includes(name), `bin/init-repo.sh: the dropped package must not rejoin NPM_EXTENSIONS — re-run the census first (docs/architecture/scaffold-payload.md)`);
    copies.forEach((file) => {
      if (file.endsWith("README.md")) {
        const list = /npm pi-packages \(([^)]*)\)/s.exec(copyTexts.get(file));
        assert.ok(list, "README.md must carry the npm pi-packages list");
        assert.ok(!list[1].includes(name), `README.md: the dropped package must not rejoin the npm pi-packages list — re-run the census first (docs/architecture/scaffold-payload.md)`);
        return;
      }
      assert.ok(!copyTexts.get(file).includes(name), `${file}: the dropped package must not reappear in a list copy — re-run the census first (docs/architecture/scaffold-payload.md)`);
    });
  });
});

test("#552: the census keeps its reconciliation anchors — the numbers must move together with the list", () => {
  const doc = readFileSync(DOC, "utf8");
  for (const anchor of ["15,639", "13,028", "2,611", "13,517", "4.45"]) {
    assert.ok(doc.includes(anchor), `the census must keep its reconciliation anchor ${anchor} — re-measure (docs/agents/prefill.md) and update the table if the set changed`);
  }
});
