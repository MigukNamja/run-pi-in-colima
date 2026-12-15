import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { KEYLESS_SENTINEL, haproxyConfig, loadKeys, loadStore } from "../../src/proxylifecycle/proxylifecycle.mjs";

process.env.HOME = mkdtempSync(join(tmpdir(), "pl-home-"));

export const MODULE = resolve(import.meta.dirname, "..", "..", "src", "proxylifecycle", "proxylifecycle.mjs");
export const SRC_DIR = resolve(import.meta.dirname, "..", "..", "src", "proxylifecycle");

export const FIXTURE_MODELS = {
  providers: {
    greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", api: "openai-completions", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
    kapitsa: { baseUrl: "http://host.docker.internal:8001/v1", api: "openai-completions", apiKey: "${KAPITSA_API_KEY}", models: [{ id: "qwen3-27b" }] },
    splash: { baseUrl: "http://host.docker.internal:8001/v1", api: "openai-completions", apiKey: KEYLESS_SENTINEL, models: [{ id: "splash" }] },
    tensorx: { baseUrl: "https://api.tensorx.example/v1", api: "openai-completions", apiKey: "${TENSORX_API_KEY}", models: [{ id: "tx-1" }] },
  },
};

export const FIXTURE_ENV = [
  "GREENPT_API_KEY=sk-greenpt-real",
  "KAPITSA_API_KEY=sk-kapitsa-real",
  "TENSORX_API_KEY=sk-tensorx-real",
  "GH_TOKEN=gho-github-token",
  "",
].join("\n");

export const KEYS_ALL = "GREENPT_API_KEY=sk-greenpt-real\nKAPITSA_API_KEY=sk-kapitsa-real\nTENSORX_API_KEY=sk-tensorx-real\n";

export function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

export async function withEnv(overrides, run) {
  let saved;
  try {
    saved = Object.keys(overrides).map((k) => [k, process.env[k]]);
    for (const [k, v] of Object.entries(overrides)) process.env[k] = v;
    return await run();
  } finally {
    for (const [k, v] of saved ?? []) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

export function writeModels(dir, doc = FIXTURE_MODELS) {
  const p = join(dir, "models.json");
  writeFileSync(p, JSON.stringify(doc, null, 2) + "\n");
  return p;
}

export function writeEnv(dir, text = FIXTURE_ENV) {
  const p = join(dir, ".env");
  writeFileSync(p, text, { mode: 0o600 });
  return p;
}

export function writeStoreDir(dir, store, keysText = KEYS_ALL) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "providers.json"), JSON.stringify(store, null, 2), { mode: 0o600 });
  writeFileSync(join(dir, "provider-keys.env"), keysText, { mode: 0o600 });
}

export function cfgFor(storeDir) {
  return haproxyConfig(loadStore(storeDir), loadKeys(storeDir));
}

export function proxylifecycleFakeDocker(pairs = []) {
  const calls = [];
  const fn = (args) => {
    const key = args.join(" ");
    calls.push(args);
    for (const [pattern, value] of pairs) {
      if (key.includes(pattern)) {
        if (value instanceof Error) throw value;
        return value;
      }
    }
    return "";
  };
  fn.calls = calls;
  return fn;
}

export function tarOf(content, name = "usr/local/etc/haproxy/haproxy.cfg", mode = 0o644) {
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write(mode.toString(8).padStart(7, "0") + "\0", 100, "ascii");
  header.write(content.length.toString(8).padStart(11, "0") + " ", 124, "ascii");
  header.write("ustar", 257, "ascii");
  header.write("00", 263, "ascii");
  const data = Buffer.from(content, "utf8");
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([header, data, pad]).toString("latin1");
}

export function tarOfWithPax(content, name = "usr/local/etc/haproxy/haproxy.cfg") {  const paxBody = Buffer.from(`30 path=${name}\n`, "utf8");
  const paxHeader = Buffer.alloc(512);
  paxHeader.write("pax", 0);
  paxHeader.write(paxBody.length.toString(8).padStart(11, "0") + " ", 124, "ascii");
  paxHeader.write("x", 156, "ascii");
  paxHeader.write("ustar", 257, "ascii");
  paxHeader.write("00", 263, "ascii");
  const paxPad = Buffer.alloc((512 - (paxBody.length % 512)) % 512);
  const fileHeader = Buffer.alloc(512);
  fileHeader.write(name, 0);
  fileHeader.write((0o644).toString(8).padStart(7, "0") + "\0", 100, "ascii");
  fileHeader.write(content.length.toString(8).padStart(11, "0") + " ", 124, "ascii");
  fileHeader.write("0", 156, "ascii");
  fileHeader.write("ustar", 257, "ascii");
  fileHeader.write("00", 263, "ascii");
  const data = Buffer.from(content, "utf8");
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([paxHeader, paxBody, paxPad, fileHeader, data, pad]).toString("latin1");
}

export function fakeDockerFor(cfgText, opts = {}) {
  return proxylifecycleFakeDocker([
    ["network create", opts.networkError ?? ""],
    ["create --name", opts.createError ?? ""],
    ["start", opts.startError ?? ""],
    [":/usr/local/etc/haproxy/haproxy.cfg -", opts.cpOut ?? tarOf(cfgText)],
    ["{{.State.Running}}", opts.running ?? "true\n"],
    ["rm -f", ""],
    ["network rm", ""],
    ["wget", opts.probe ?? "HTTP/1.1 200 OK\n"],
    ["{{.State.Status}}", opts.stateProbe ?? "exited exit=1 oom=false err="],
    ["logs", opts.logs ?? ""],
    ["cmd={{json", 'entrypoint=["haproxy"] cmd=["-f","/usr/local/etc/haproxy/haproxy.cfg","-db"]'],
    ["user='", 'image=["haproxytest:3.4.7"] user="" entrypoint=["haproxy"]'],
    ["events", ""],
  ]);
}
