import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { planEnv } from "../src/forwards.mjs";
import { renderedEntryPath } from "../../harness/lib/renderedentry.mjs";
import { STOCK_CLI_SKIP } from "../../harness/lib/stockcli.mjs";

const RENDERED = new Set([".sandcastle/main.mts", ".sandcastle/tui.mts"]);
const pathOf = (file) => (RENDERED.has(file) ? renderedEntryPath(file.slice(12)) : join(import.meta.dirname, "..", "..", file));

test("planEnv: static contract — the runners wire planEnv after the proxy lifecycle, keeping the literal deletes as floor", { skip: STOCK_CLI_SKIP }, () => {
  for (const [file, hasDeletes] of [
    [".sandcastle/tui.mts", "literal"],
    ["tui-run/src/tui.mts.tpl", "placeholder"],
    [".sandcastle/main.mts", "literal"],
  ]) {
    const text = readFileSync(pathOf(file), "utf8");
    if (hasDeletes === "placeholder") {
      assert.ok(text.includes("GUARD_DELETES"), `${file} lost the GUARD_DELETES placeholder that renders the literal floor deletes`);
    } else {
      assert.ok(/delete process\.env\.GREENPT_API_KEY/.test(text), `${file} lost the literal floor deletes`);
    }
  }
  for (const [file, plan, envLine] of [
    [".sandcastle/tui-launch.mts", "proxyPlan", "env: { ...passthroughEnv, ...forwarded, ...(githubRw?.env ?? {}) },"],
    ["tui-run/src/tui-launch.mts", "proxyPlan", "env: { ...passthroughEnv, ...forwarded, ...(githubRw?.env ?? {}) },"],
    [".sandcastle/main.mts", "AFK_PLAN", "env: AFK_PLAN.forwarded,"],
  ]) {
    const text = readFileSync(pathOf(file), "utf8");
    const dieAt = text.indexOf("no forwards in the credential-proxy store");
    const forwardsAt = text.indexOf("await loadForwards");
    const planAt = text.indexOf("= planEnv(");
    const lifecycleAt = text.indexOf("await startProxyLifecycle(");
    const deleteAt = text.indexOf(`for (const name of ${plan}.toDelete) delete process.env[name];`);
    const envAt = text.indexOf(envLine);
    assert.ok(dieAt > -1 && dieAt < lifecycleAt, `${file}: the missing-manifest die must fail fast before the proxy lifecycle starts (process.exit would leak a running proxy)`);
    assert.ok(dieAt > forwardsAt && planAt > forwardsAt, `${file}: the plan must be derived from the manifest and the forwards`);
    assert.ok(lifecycleAt > planAt, `${file}: the lifecycle must start after the plan (the advisor's fail-fast ordering)`);
    assert.ok(deleteAt > lifecycleAt, `${file}: the ambient delete must follow the plan and bracket only the sandbox window`);
    assert.ok(envAt > -1 && envAt > deleteAt, `${file}: the sandbox env must consume ${plan}.forwarded`);
    assert.ok(
      !text.includes("...FORWARDS }") && !text.includes("env: AFK_FORWARDS,"),
      `${file}: the env assembly still injects raw forwards — a planEnv revert would pass every presence guard`,
    );
    if (plan === "proxyPlan") assert.ok(text.includes("proxyPlan.forwarded"), `${file}: the sandbox env must derive from proxyPlan.forwarded`);
    assert.ok(text.includes(`${plan}.toDelete) {`), `${file}: the finally must restore the ambient snapshot`);
  }
});
