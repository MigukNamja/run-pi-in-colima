import assert from "node:assert/strict";
import { cliSmoke } from "../../src/proxylifecycle/proxylifecycle.mjs";

export function smokeFixture() {
  const url = (port) => `http://llmproxy:${port}/v1/models`;
  const cert = { tool: "fake", version: "3.4.7" };
  const certLine = "smoke: config certified via fake (HAProxy 3.4.7, env-file expansion exercised)";
  const banner5xx = "a 5xx came back — a listener is up but its upstream path is broken; do NOT proceed to the TUI";
  const banner2xx = "at least one listener did not answer 2xx on /v1/models — do NOT proceed to the TUI";
  const probe = (provider, port, over = {}) => ({ provider, port, url: url(port), code: 200, output: "HTTP/1.1 200 OK\n\n{\"data\":[]}", ok: true, ...over });
  const runSmoke = async (result, rest = []) => {
    let orig;
    try {
      orig = process.stdout.write;
      const seen = [];
      const chunks = [];
      const capture = (chunk) => {
        chunks.push(String(chunk));
        return true;
      };
      process.stdout.write = capture;
      const rc = await cliSmoke(rest, (name) => (name === "store-dir" ? "/fake/store" : undefined), (options) => {
        seen.push(options);
        return Promise.resolve(result);
      });
      return { rc, out: chunks.join(""), seen };
    } finally {
      process.stdout.write = orig;
    }
  };
  return { url, cert, certLine, banner5xx, banner2xx, probe, runSmoke };
}
