import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const text = readFileSync(new URL("../../Dockerfile", import.meta.url), "utf8");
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
    "COPY image/ /opt/image/",
    "COPY --from=build /src /opt/cezar",
    "COPY src/cezarimage/cezarimage-entry.mjs src/cezarimage/cezarimage-forward.mjs src/cezarimage/cezarimage-shared.mjs /opt/entry/",
  ]);
});

test("the image runs as a non-root user through the entry", () => {
  assert.match(text, /^USER cezar$/m);
  assert.match(text, /useradd -m -u 10001 cezar/);
  assert.match(text, /^ENTRYPOINT \["node", "\/opt\/entry\/cezarimage-entry\.mjs"\]$/m);
});

test("the image is labelled with the pinned sha", () => {
  assert.match(text, /^ARG CEZAR_SHA$/m);
  assert.match(text, /LABEL runpi\.cezar-image\.sha=\$CEZAR_SHA/);
});

test("the src folder ships exactly the files the Dockerfile copies plus host-side build code", () => {
  const files = readdirSync(new URL("../../src/cezarimage/", import.meta.url)).sort();
  assert.deepEqual(files, [
    "cezarimage-build.mjs",
    "cezarimage-cli.mjs",
    "cezarimage-entry.mjs",
    "cezarimage-forward.mjs",
    "cezarimage-pins.mjs",
    "cezarimage-plan.mjs",
    "cezarimage-shared.mjs",
    "cezarimage-sources.mjs",
  ]);
});

test("both stages share one glibc base and no stage is alpine", () => {
  const froms = [...text.matchAll(/^FROM (\S+)/gm)].map((m) => m[1]);
  assert.equal(froms.length, 2);
  assert.equal(froms[0], froms[1]);
  assert.doesNotMatch(text, /alpine|apk /);
});

test("the image installs bash, git, jq, gh, pi and runs the image-build part of the installer", () => {
  for (const tool of ["bash", "git", "jq", "gh"]) assert.match(text, new RegExp(`\\b${tool}\\b`));
  assert.match(text, /npm install -g .*"\$PI_CLI_PKG"/);
  assert.match(text, /bash \/opt\/image\/image-install\.sh/);
  assert.match(text, /PI_CLI_PKG must pin a version/);
});

test("the image disables pi's runtime tool downloads", () => {
  assert.match(text, /^ENV PI_OFFLINE=1$/m);
});

test("the image points zanity's vector store at the always-present tmpfs, because $HOME is read-only and has no .cache", () => {
  assert.match(text, /^ENV ZANITY_STORE=\/tmp\/zanity-vectors\.db$/m);
});

test("the pins arrive as build args, never as literals", () => {
  for (const name of ["PI_CLI_PKG", "GITLEAKS_VERSION", "GITLEAKS_SHA256_X64", "GITLEAKS_SHA256_ARM64", "RW_VERSION", "NPM_VERSION", "MARKDOWN_VERSION"]) {
    assert.match(text, new RegExp(`^ARG ${name}$`, "m"));
  }
});

test("each stage installs the pinned npm behind the node floor guard, before any other npm use", () => {
  const stages = text.split(/^FROM /m).slice(1);
  assert.equal(stages.length, 2);
  for (const stage of stages) {
    assert.match(stage, /^ARG NPM_VERSION$/m);
    const guard = stage.indexOf("npm install -g --no-audit --no-fund \"npm@$NPM_VERSION\"");
    assert.ok(guard > 0, "stage installs npm@$NPM_VERSION");
    assert.ok(stage.indexOf("node -e") > 0 && stage.indexOf("node -e") < guard, "node check precedes the install");
    assert.match(stage, /npm needs node \^22\.22\.2 \|\| \^24\.15\.0 \|\| >=26\.0\.0/);
    const first = stage.search(/npm (ci|install -g .*PI_CLI_PKG)/);
    assert.ok(guard < first, "npm is replaced before ci or the pi install");
  }
});

test("no literal npm version, no pull, no notifier switch, no allow-scripts", () => {
  assert.doesNotMatch(text, /npm@\d/);
  assert.doesNotMatch(text, /UPDATE_NOTIFIER|allow-scripts|--pull/i);
});

test("the image carries the github placeholder header in the system gitconfig, because a task's scrubbed environment drops the launcher's GIT_CONFIG_PARAMETERS", () => {
  assert.match(text, /^RUN git config --system http\.https:\/\/github\.com\/\.extraHeader 'Authorization: Basic placeholder'$/m);
});

test("the image installs a pinned pi-web-access outside the read-only state dir and checks its entry", () => {
  assert.match(text, /^ARG WEB_ACCESS_PKG$/m);
  assert.match(text, /WEB_ACCESS_PKG must pin a version/);
  assert.match(text, /npm install .*--legacy-peer-deps --prefix \/opt\/web-access "\$WEB_ACCESS_PKG"/);
  assert.match(text, /test -f \/opt\/web-access\/node_modules\/pi-web-access\/dist\/index\.js/);
});
