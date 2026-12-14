import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HAPROXY_MIN_VERSION, deriveStoreFromModels, haproxyConfig, haproxyValidate } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { FIXTURE_MODELS, tempDir } from "./proxylifecycle-fixture.mjs";

test("haproxyValidate: local haproxy happy path, version floor, parse failure, no-tool refusal", () => {
  const stubDir = tempDir("pl-stub-");
  try {
    const store = deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } });
    const config = haproxyConfig(store, { GREENPT_API_KEY: "sk-greenpt-real" });
    const stub = (versionLine, checkStatus) =>
      writeFileSync(
        join(stubDir, "haproxy"),
        `#!/bin/sh
case "$1" in
  -v) echo "${versionLine}" ;;
  -c) if [ "${checkStatus}" = "fail" ]; then echo "configuration file has errors" >&2; exit 1; fi
      echo "Configuration file is valid" ;;
esac
exit 0
`,
        { mode: 0o755 },
      );
    stub("HAProxy version 3.4.7-a1b2c3 2025/11/25");
    let res = haproxyValidate(config, { path: stubDir });
    assert.deepEqual(res, { tool: "haproxy", version: "3.4.7-a1b2c3" });
    stub(`HAProxy version ${HAPROXY_MIN_VERSION}.9 floor-ok`);
    assert.deepEqual(haproxyValidate(config, { path: stubDir }), { tool: "haproxy", version: `${HAPROXY_MIN_VERSION}.9` });
    stub("HAProxy version 2.4.25 old");
    assert.throws(() => haproxyValidate(config, { path: stubDir }), new RegExp(`normalize-uri needs >= ${HAPROXY_MIN_VERSION.replace(".", "\\.")}`));
    stub("HAProxy version 3.4.7", "fail");
    assert.throws(() => haproxyValidate(config, { path: stubDir }), /rejected the generated config[\s\S]*configuration file has errors/);
    stub("not a version banner at all");
    assert.throws(() => haproxyValidate(config, { path: stubDir }), /could not read the local haproxy version/);
    assert.throws(() => haproxyValidate(config, { path: join(stubDir, "empty") }), /no haproxy on PATH and docker unavailable/);
  } finally {
    rmSync(stubDir, { recursive: true, force: true });
  }
});

test("haproxyValidate: env-file vars reach the local haproxy process env", () => {
  const stubDir = tempDir("pl-stub-env-");
  const envDir = tempDir("pl-env-");
  try {
    writeFileSync(
      join(stubDir, "haproxy"),
      '#!/bin/sh\ncase "$1" in\n  -v) echo "HAProxy version 3.4.7 envcheck" ;;\n  -c) if [ "$GREENPT_API_KEY" = "sk-greenpt-real-from-envfile" ]; then echo "Configuration file is valid"; else echo "env not expanded" >&2; exit 1; fi ;;\nesac\nexit 0\n',
      { mode: 0o755 },
    );
    writeFileSync(join(envDir, "keys.env"), "GREENPT_API_KEY=sk-greenpt-real-from-envfile\n", { mode: 0o600 });
    const store = deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } });
    const config = haproxyConfig(store, { GREENPT_API_KEY: "sk-greenpt-real-from-envfile" });
    assert.deepEqual(haproxyValidate(config, { path: stubDir, envFile: join(envDir, "keys.env") }), { tool: "haproxy", version: "3.4.7" });
    assert.throws(() => haproxyValidate(config, { path: stubDir }), /env not expanded/);
  } finally {
    rmSync(stubDir, { recursive: true, force: true });
    rmSync(envDir, { recursive: true, force: true });
  }
});

test("haproxyValidate: a parse-failure message echoing an expanded key value is redacted", () => {
  const stubDir = tempDir("pl-stub-redact-");
  const envDir = tempDir("pl-env-redact-");
  try {
    const sentinel = "SK-LEAKY-EXPANDED-VALUE-12345";
    writeFileSync(
      join(stubDir, "haproxy"),
      `#!/bin/sh
case "$1" in
  -v) echo "HAProxy version 3.4.7 redact-probe" ;;
  -c) echo "parsing [haproxy.cfg:12]: 'http-request set-header Authorization Bearer ${sentinel}' : unknown argument" >&2; exit 1 ;;
esac
exit 0
`,
      { mode: 0o755 },
    );
    writeFileSync(join(envDir, "keys.env"), `GREENPT_API_KEY=${sentinel}\n`, { mode: 0o600 });
    try {
      const store = deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } });
      const config = haproxyConfig(store, { GREENPT_API_KEY: sentinel });
      haproxyValidate(config, { path: stubDir, envFile: join(envDir, "keys.env") });
      assert.fail("expected the parse failure to throw");
    } catch (e) {
      const msg = String(e.message);
      assert.ok(!msg.includes(sentinel), "the thrown message must not carry the expanded key value");
      assert.ok(msg.includes("<redacted:GREENPT_API_KEY>"), "the thrown message must carry the redacted marker");
      assert.ok(msg.includes("parsing [haproxy.cfg:12]"), "diagnostic context must survive redaction");
    }
  } finally {
    rmSync(stubDir, { recursive: true, force: true });
    rmSync(envDir, { recursive: true, force: true });
  }
});

test("haproxyValidate: docker branch passes --env-file to the certifying run", () => {
  const stubDir = tempDir("pl-stub-dkr-");
  const envDir = tempDir("pl-env-dkr-");
  try {
    writeFileSync(
      join(stubDir, "docker"),
      '#!/bin/sh\nif [ "$3" = "-i" ]; then\n  found=0\n  for a in "$@"; do [ "$a" = "--env-file" ] && found=1; done\n  if [ "$found" = "0" ]; then echo "env-file missing" >&2; exit 1; fi\n  exit 0\nfi\necho "HAProxy version 3.4.7 stub"\nexit 0\n',
      { mode: 0o755 },
    );
    writeFileSync(join(envDir, "keys.env"), "GREENPT_API_KEY=sk-greenpt-real\n", { mode: 0o600 });
    const store = deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } });
    const config = haproxyConfig(store, { GREENPT_API_KEY: "sk-greenpt-real" });
    assert.deepEqual(haproxyValidate(config, { path: stubDir, envFile: join(envDir, "keys.env") }), { tool: "docker", version: "3.4.7" });
  } finally {
    rmSync(stubDir, { recursive: true, force: true });
    rmSync(envDir, { recursive: true, force: true });
  }
});
