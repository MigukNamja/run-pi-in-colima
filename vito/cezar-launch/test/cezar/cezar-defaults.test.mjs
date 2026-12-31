import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { makeCezarFixture } from "./cezar-fixture.mjs";

const embed = (f) => readFileSync(join(f.dir, "launch.embed"), "utf8").replace(/\n$/, "");
const systemOne = (f) => readFileSync(join(f.dir, "launch.systemone"), "utf8").replace(/\n$/, "");
const splash = (f) => readFileSync(join(f.dir, "launch.splash"), "utf8").replace(/\n$/, "");
const searxng = (f) => readFileSync(join(f.dir, "launch.searxng"), "utf8").replace(/\n$/, "");

test("start hands the launcher VITO_EMBED=host.docker.internal:8080 when the variable is unset", () => {
  const f = makeCezarFixture();
  assert.equal(f.run("start", { VITO_EMBED: undefined }).status, 0);
  assert.equal(embed(f), "host.docker.internal:8080");
  f.cleanup();
});

test("an explicit VITO_EMBED wins and an empty one turns the route off", () => {
  const f = makeCezarFixture();
  assert.equal(f.run("start", { VITO_EMBED: "h:1" }).status, 0);
  assert.equal(embed(f), "h:1");
  f.run("stop");
  assert.equal(f.run("start", { VITO_EMBED: "" }).status, 0);
  assert.equal(embed(f).split("\n").pop(), "");
  f.cleanup();
});

test("start hands the launcher VITO_SYSTEMONE=host.docker.internal:8009 when the variable is unset, and an empty one turns the route off", () => {
  const f = makeCezarFixture();
  assert.equal(f.run("start", { VITO_SYSTEMONE: undefined }).status, 0);
  assert.equal(systemOne(f), "host.docker.internal:8009");
  f.run("stop");
  assert.equal(f.run("start", { VITO_SYSTEMONE: "" }).status, 0);
  assert.equal(systemOne(f).split("\n").pop(), "");
  f.cleanup();
});

test("start hands the launcher the splash target and grant by default, and an empty target turns it off", () => {
  const f = makeCezarFixture();
  assert.equal(f.run("start", { VITO_SPLASH: undefined }).status, 0);
  assert.equal(splash(f), "host.docker.internal:8010");
  assert.match(readFileSync(join(f.dir, "launch.args"), "utf8"), /--grant SPLASH_API_KEY/);
  f.run("stop");
  assert.equal(f.run("start", { VITO_SPLASH: "" }).status, 0);
  assert.equal(splash(f).split("\n").pop(), "");
  f.cleanup();
});

test("start hands the launcher the SearXNG target by default, and an empty target turns the route off", () => {
  const f = makeCezarFixture();
  assert.equal(f.run("start", { VITO_SEARXNG: undefined }).status, 0);
  assert.equal(searxng(f), "host.docker.internal:8888");
  f.run("stop");
  assert.equal(f.run("start", { VITO_SEARXNG: "" }).status, 0);
  assert.equal(searxng(f).split("\n").pop(), "");
  f.cleanup();
});

test("tailnet mode is the default: an unset CEZAR_TAILNET runs the Tailscale preflight", () => {
  const f = makeCezarFixture();
  mkdirSync(join(f.dir, "minbin"), { recursive: true });
  const r = f.run("start", { CEZAR_TAILNET: undefined, PATH: `${join(f.dir, "bin")}:${join(f.dir, "minbin")}:${dirname(process.execPath)}:/usr/bin:/bin` });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no tailscale binary on PATH/);
  assert.ok(!existsSync(join(f.dir, "launch.args")));
  f.cleanup();
});
