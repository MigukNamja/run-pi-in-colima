import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeCezarFixture } from "./cezar-fixture.mjs";

const launched = (f) => readFileSync(join(f.dir, "launch.args"), "utf8").trim().split("\n")[0];

test("start passes --web and the Brave grant by default", () => {
  const f = makeCezarFixture();
  assert.equal(f.run("start").status, 0);
  const line = launched(f);
  assert.match(line, /^start \. --web --grant GH_GIT /);
  assert.match(line, /--grant BRAVE_API_KEY/);
  f.cleanup();
});

test("CEZAR_WEB=0 starts with neither --web nor the Brave grant", () => {
  const f = makeCezarFixture();
  assert.equal(f.run("start", { CEZAR_WEB: "0" }).status, 0);
  const line = launched(f);
  assert.doesNotMatch(line, /--web|BRAVE/);
  assert.match(line, /^start \. --grant GH_GIT /);
  f.cleanup();
});

test("VITO_GRANTS replaces the grants but --web still goes with it", () => {
  const f = makeCezarFixture();
  assert.equal(f.run("start", { VITO_GRANTS: "GH_GIT,BRAVE_API_KEY" }).status, 0);
  const line = launched(f);
  assert.match(line, /^start \. --web\s*$/);
  f.cleanup();
});

test("dry-run and help say web is on by default and how to turn it off", () => {
  const f = makeCezarFixture();
  assert.match(f.run("start --dry-run").stdout, /web search on.*CEZAR_WEB=0/);
  assert.match(f.run("start --dry-run", { CEZAR_WEB: "0" }).stdout, /web search off/);
  assert.match(f.run("--help").stdout, /CEZAR_WEB/);
});
