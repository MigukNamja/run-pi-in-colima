import { rmSync } from "node:fs";
import { join } from "node:path";
import { deriveStoreFromModels, haproxyConfig, loadKeys, loadStore } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { FIXTURE_MODELS, tempDir, writeStoreDir } from "./proxylifecycle-fixture.mjs";

export { fakeDockerFor, tarOf, tarOfWithPax } from "./proxylifecycle-fixture.mjs";

const GREENPT_ONLY = { providers: { greenpt: FIXTURE_MODELS.providers.greenpt } };
const KEYS_GREENPT = "GREENPT_API_KEY=sk-greenpt-real\n";

export function lifeFixture() {
  const dir = tempDir("pl-life-");
  const storeDir = join(dir, "store");
  const store = deriveStoreFromModels(GREENPT_ONLY);
  writeStoreDir(storeDir, store, KEYS_GREENPT);
  const cfgText = haproxyConfig(loadStore(storeDir), loadKeys(storeDir));
  return {
    dir,
    storeDir,
    store,
    cfgText,
    dispose() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function certStub(version = "3.4.7-fake") {
  return () => ({ tool: "docker", version });
}
