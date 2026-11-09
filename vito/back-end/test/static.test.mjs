import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import http from "node:http";
import { createSteward } from "../src/server.mjs";
import { PROTOTYPE_FILES } from "../src/static.mjs";

const REAL_FIXTURES = resolve(import.meta.dirname, "..", "..", "..", "vito", "front-end", "server", "fixtures");

function prototypeDir() {
  const parent = mkdtempSync(join(tmpdir(), "steward-static-"));
  const root = join(parent, "prototype");
  mkdirSync(join(root, "deep"), { recursive: true });
  writeFileSync(join(root, "index.html"), "<!doctype html><title>vito</title>\n");
  writeFileSync(join(root, "app.js"), "export const page = true;\n");
  writeFileSync(join(root, "lib.mjs"), "export const helper = 1;\n");
  writeFileSync(join(root, "styles.css"), "body { margin: 0; }\n");
  writeFileSync(join(root, "deep", "styles.css"), "body { color: red; }\n");
  writeFileSync(join(parent, "secret.txt"), "not yours\n");
  return { root, parent };
}

async function staticSteward() {
  const { root, parent } = prototypeDir();
  const runsDir = join(parent, "runs");
  const steward = createSteward({ port: 0, runsDir, repoRoot: parent, prototypeDir: root, fixturesDir: REAL_FIXTURES });
  const { port } = await steward.listen();
  return { steward, port };
}

function request(port, method, path, { headers = {} } = {}) {
  return new Promise((resolveRequest, rejectRequest) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => resolveRequest({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on("error", rejectRequest);
    req.end();
  });
}

test("the four prototype files are served with their content types", async () => {
  const { steward, port } = await staticSteward();
  try {
    for (const name of PROTOTYPE_FILES) {
      const res = await request(port, "GET", `/${name}`);
      assert.equal(res.status, 200, `${name} did not serve: ${res.text.slice(0, 200)}`);
      assert.match(String(res.headers["content-type"]), /charset=utf-8$/);
      assert.equal(res.headers["cache-control"], "no-store");
      assert.ok(Number(res.headers["content-length"]) > 0);
    }
    const root = await request(port, "GET", "/");
    assert.match(root.text, /<!doctype html>/);
    const html = await request(port, "GET", "/index.html");
    assert.equal(html.text, root.text);
    assert.match(String(html.headers["content-type"]), /^text\/html/);
    const css = await request(port, "GET", "/styles.css");
    assert.match(String(css.headers["content-type"]), /^text\/css/);
  } finally {
    await steward.close();
  }
});

test("HEAD answers like GET without a body", async () => {
  const { steward, port } = await staticSteward();
  try {
    const head = await request(port, "HEAD", "/styles.css");
    const get = await request(port, "GET", "/styles.css");
    assert.equal(head.status, get.status);
    assert.equal(head.text, "");
    assert.equal(head.headers["content-length"], get.headers["content-length"]);
    assert.equal(head.headers["content-type"], get.headers["content-type"]);
  } finally {
    await steward.close();
  }
});

test("traversal escapes, nested paths and unknown names are 404 JSON", async () => {
  const { steward, port } = await staticSteward();
  try {
    const attempts = ["/nope.txt", "/deep/styles.css", "/%2e%2e/secret.txt", "/%2e%2e%2fsecret.txt", "/..%2Fsecret.txt"];
    for (const attempt of attempts) {
      const res = await request(port, "GET", attempt);
      assert.equal(res.status, 404, `${attempt} answered ${res.status}`);
      assert.match(String(res.headers["content-type"]), /^application\/json/);
      assert.ok(!res.text.includes("not yours"), `${attempt} leaked a file outside the prototype folder`);
    }
  } finally {
    await steward.close();
  }
});

test("methods other than GET and HEAD under / are 405", async () => {
  const { steward, port } = await staticSteward();
  try {
    assert.equal((await request(port, "POST", "/")).status, 405);
    assert.equal((await request(port, "PUT", "/app.js")).status, 405);
    assert.equal((await request(port, "DELETE", "/styles.css")).status, 405);
  } finally {
    await steward.close();
  }
});

test("an incomplete prototype folder fails loud with the 404 body", async () => {
  const { root } = prototypeDir();
  const empty = mkdtempSync(join(tmpdir(), "steward-static-empty-"));
  const steward = createSteward({ port: 0, runsDir: join(empty, "runs"), repoRoot: empty, prototypeDir: join(empty, "absent"), fixturesDir: REAL_FIXTURES });
  const { port } = await steward.listen();
  try {
    const res = await request(port, "GET", "/");
    assert.equal(res.status, 404);
    assert.match(JSON.parse(res.text).error, /is incomplete/);
    const served = join(root, "index.html");
    assert.ok(served.endsWith("index.html"));
  } finally {
    await steward.close();
  }
});
