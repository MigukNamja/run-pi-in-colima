import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, manifest, domainMapGit, tracked, sitsUnder, sweptByRootSuite, contractPaths } from "../../../harness/lib/domainmapkit.mjs";

function pinTexts(domains) {
  const pins = [...new Set(domains.flatMap((d) => (d.contracts || []).filter((c) => c.pin).map((c) => c.pin)))];
  return new Map(
    pins.map((pin) => [
      pin,
      domainMapGit(["ls-files", "--", pin]).trim() ? readFileSync(join(ROOT, pin), "utf8") : null,
    ]),
  );
}

function assertContractPin(domain, contract, pinText) {
  assert.ok(pinText !== null, `${domain.name}'s contract ${contract.path} names pin ${contract.pin}, which is not tracked`);
  assert.ok(
    pinText.includes(contract.path) || pinText.includes(domain.name),
    `${contract.pin} is declared as the pin for ${contract.path} but names neither the contract nor ${domain.name}`,
  );
}

function assertContract(domain, contract, names, pins) {
  assert.ok(contract.because && contract.because.length > 20, `${domain.name}'s contract ${contract.path} needs a because`);
  assert.ok(domain.paths.some((p) => sitsUnder(p, contract.path)), `${domain.name}'s contract ${contract.path} lies outside its own paths`);
  for (const consumer of contract.consumers || []) {
    assert.ok(names.includes(consumer), `${domain.name}'s contract ${contract.path} names consumer ${consumer}, which is no domain`);
    assert.notEqual(consumer, domain.name, `${domain.name}'s contract ${contract.path} names itself as its consumer`);
  }
  if ((contract.consumers || []).length === 0) {
    assert.ok(contract.unconsumedBecause && contract.unconsumedBecause.length > 20, `${domain.name}'s contract ${contract.path} has no consumer and no unconsumedBecause`);
  }
  if (contract.pin) assertContractPin(domain, contract, pins.get(contract.pin));
}

test("every service folder's README is a declared contract, and every contract has a because, a tracked path and real consumers", () => {
  const map = manifest();
  const names = map.domains.map((d) => d.name);
  const pins = pinTexts(map.domains);
  const readmeTracked = new Set(
    map.domains.map((d) => d.name).filter((name) => domainMapGit(["ls-files", "--", `${name}/README.md`]).trim()),
  );
  for (const domain of map.domains) {
    if (readmeTracked.has(domain.name)) {
      const folded = contractPaths(domain);
      assert.ok(
        folded.includes(`${domain.name}/README.md`),
        `${domain.name}/README.md is tracked but is not one of ${domain.name}'s declared contracts — a folder contract that is not declared is not escalated to anyone`,
      );
    }
    for (const contract of domain.contracts || []) {
      assertContract(domain, contract, names, pins);
    }
    if ((domain.contracts || []).length === 0) {
      assert.ok(domain.contractlessBecause && domain.contractlessBecause.length > 20, `${domain.name} publishes no contract and says nothing about why`);
    }
  }
});

test("the always-run contract group is non-empty, tracked, swept and argues for each member", () => {
  const map = manifest();
  assert.ok(map.contractSuites.length > 0, "the contract group is what a domain-only run still verifies — it may not be empty");
  const trackedSuites = new Set(
    map.contractSuites.map((entry) => entry.path).filter((p) => domainMapGit(["ls-files", "--", p]).trim()),
  );
  for (const entry of map.contractSuites) {
    assert.ok(trackedSuites.has(entry.path), `the contract group names ${entry.path}, which is not tracked`);
    assert.ok(sweptByRootSuite(entry.path), `the contract group names ${entry.path}, which no npm-test glob sweeps`);
    assert.ok(entry.because && entry.because.length > 20, `the contract group names ${entry.path} without saying what it pins`);
  }
  for (const domain of map.domains) {
    for (const contract of domain.contracts || []) {
      if (!contract.pin || !contract.pin.startsWith("test/")) continue;
      assert.ok(
        map.contractSuites.some((s) => s.path === contract.pin),
        `${contract.pin} pins ${contract.path} but is a root test outside the always-run contract group, so a domain-only diff would never run it`,
      );
    }
  }
});
