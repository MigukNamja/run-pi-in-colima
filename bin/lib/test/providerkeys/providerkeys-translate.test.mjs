import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MODELS, translate } from "./providerkeys-helpers.mjs";

test("loopback hosts are translated, host component only (scheme/port/path preserved)", () => {
  const r = translate({
    providers: {
      a: { baseUrl: "http://localhost:1234/v1" },
      b: { baseUrl: "http://127.0.0.1:8001/v1" },
      c: { baseUrl: "http://0.0.0.0:5678" },
      d: { baseUrl: "http://[::1]:9/v2" },
      e: { baseUrl: "https://keep.example.com:8443/path?q=1" },
    },
  });
  assert.equal(r.st, "ok");
  assert.equal(r.tr, "a|b|c|d");
  const doc = JSON.parse(r.translatedJson);
  assert.equal(doc.providers.a.baseUrl, "http://host.docker.internal:1234/v1");
  assert.equal(doc.providers.b.baseUrl, "http://host.docker.internal:8001/v1");
  assert.equal(doc.providers.c.baseUrl, "http://host.docker.internal:5678");
  assert.equal(doc.providers.d.baseUrl, "http://host.docker.internal:9/v2");
  assert.equal(doc.providers.e.baseUrl, "https://keep.example.com:8443/path?q=1", "non-loopback passes verbatim");
});

test("link-local addresses cannot be translated: classified, warn-and-continue", () => {
  const r = translate({ providers: { ll: { baseUrl: "http://169.254.1.5:8080/v1" } } });
  assert.equal(r.st, "ok");
  assert.equal(r.tr, "");
  assert.equal(r.ll, "ll\t169.254.1.5:8080", "the record carries the provider and the host:port for the warn line");
  const doc = JSON.parse(r.translatedJson);
  assert.match(doc.providers.ll.baseUrl, /^http:\/\/169\.254\./, "link-local stays verbatim");
});

test("invalid input to pk_translate: status 3", () => {
  const r = translate("not json");
  assert.equal(r.st, "3");
});

test("pk_translate produces the copy-all shape (translated, sentinel verbatim) on a synthetic host set", () => {
  const host = {
    providers: {
      greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
      splash: { baseUrl: "http://127.0.0.1:8001/v1", apiKey: "no key required", models: [{ id: "splash-mini" }] },
      tensorx: { baseUrl: "https://api.tensorx.invalid/v1", apiKey: "${TENSORX_API_KEY}", models: [{ id: "tensorx-1" }] },
    },
  };
  const r = translate(host);
  assert.equal(r.st, "ok", `pk_translate failed: ${r.stderr}`);
  const m = JSON.parse(r.translatedJson);
  const names = Object.keys(m.providers);
  assert.ok(names.includes("greenpt") && names.includes("splash") && names.includes("tensorx"), "all three providers copied");
  assert.equal(m.providers.splash.apiKey, "no key required", "the sentinel is copied verbatim");
  assert.equal(m.providers.splash.baseUrl, "http://host.docker.internal:8001/v1", "loopback translated, port/path preserved");
  assert.equal(m.providers.greenpt.baseUrl, "https://api.eu.greenpt.ai/v1", "remote hosts untouched");
  assert.equal(m.providers.greenpt.apiKey, "${GREENPT_API_KEY}", "references copied verbatim");
});

test("the translated-provider note names both host-service requirements; link-local warns", () => {
  const src = readFileSync(MODELS, "utf8");
  assert.match(src, /loopback address translated to host\.docker\.internal/, "translation is reported");
  assert.match(src, /\(1\) bind where the container can reach it and \(2\) accept host\.docker\.internal/, "one note line, both requirements");
  assert.match(src, /link-local address .* cannot be translated/, "link-local warns and continues");
});
