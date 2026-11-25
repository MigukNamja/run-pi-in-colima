import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const text = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");
const lines = text.split("\n").filter((l) => /^\s*(COPY|ENV|ARG|ADD)\b/i.test(l));

test("no COPY, ADD, ENV or ARG names the cezar store, a key or a token", () => {
  for (const l of lines) {
    assert.doesNotMatch(l, /\.cezar|keychain|key|token|secret|password/i, l);
  }
});

test("only the pinned checkout and the entry sources are copied in", () => {
  const copies = lines.filter((l) => /^COPY/.test(l)).map((l) => l.trim());
  assert.deepEqual(copies, [
    "COPY cezar/ ./",
    "COPY --from=build /src /opt/cezar",
    "COPY src/cezarimage/cezarimage-entry.mjs src/cezarimage/cezarimage-shared.mjs /opt/entry/",
  ]);
});

test("the image runs as a non-root user through the entry", () => {
  assert.match(text, /^USER cezar$/m);
  assert.match(text, /adduser -D -u 10001 cezar/);
  assert.match(text, /^ENTRYPOINT \["node", "\/opt\/entry\/cezarimage-entry\.mjs"\]$/m);
});

test("the image is labelled with the pinned sha", () => {
  assert.match(text, /^ARG CEZAR_SHA$/m);
  assert.match(text, /LABEL runpi\.cezar-image\.sha=\$CEZAR_SHA/);
});

test("the src folder ships exactly the files the Dockerfile copies plus host-side build code", () => {
  const files = readdirSync(new URL("../src/cezarimage/", import.meta.url)).sort();
  assert.deepEqual(files, [
    "cezarimage-build.mjs",
    "cezarimage-cli.mjs",
    "cezarimage-entry.mjs",
    "cezarimage-plan.mjs",
    "cezarimage-shared.mjs",
  ]);
});
