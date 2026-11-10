import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSteward } from "../src/server.mjs";
import { StewardHttpError } from "../src/supervisor.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const REAL_FIXTURES = join(ROOT, "vito", "front-end", "server", "fixtures");

function recordingSupervisor({ throwOnStart = null, id = "20261109-111111-run01" } = {}) {
  const calls = [];
  return {
    calls,
    activeRunId: null,
    dispose: async () => {},
    cancel: () => {},
    failureFor: () => null,
    startReadiness: () => ({ ok: true }),
    start(task, options = {}) {
      if (throwOnStart) throw throwOnStart;
      calls.push({ task, model: options.model, base: options.base, attachments: options.attachments });
      return id;
    },
  };
}

function makeSteward(supervisor) {
  return createSteward({
    port: 0,
    runsDir: mkdtempSync(join(tmpdir(), "steward-runs-create-")),
    repoRoot: ROOT,
    fixturesDir: REAL_FIXTURES,
    supervisor,
  });
}

async function listen(steward) {
  const bound = await steward.listen();
  return `http://127.0.0.1:${bound.port}`;
}

async function post(base, body, { method = "POST", headers = { "content-type": "application/json" } } = {}) {
  const res = await fetch(`${base}/api/v1/p/workspace/runs`, {
    method,
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const raw = Buffer.from(await res.arrayBuffer());
  return { status: res.status, text: raw.toString("utf8"), body: raw.length ? JSON.parse(raw.toString("utf8")) : null };
}

const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function stagedBytes(paths) {
  return paths.map((p) => ({ path: p, bytes: readFileSync(p).toString("base64"), name: p.split("/").pop() }));
}

test("#520 a minimal task starts a run through supervisor.start and answers the contract's id", async () => {
  const supervisor = recordingSupervisor();
  const steward = makeSteward(supervisor);
  try {
    const base = await listen(steward);
    const res = await post(base, { task: "  ship the cockpit  " });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body, { id: "20261109-111111-run01" });
    assert.equal(supervisor.calls.length, 1);
    assert.equal(supervisor.calls[0].task, "ship the cockpit");
    assert.equal(supervisor.calls[0].model, undefined);
    assert.equal(supervisor.calls[0].base, undefined);
    assert.deepEqual(supervisor.calls[0].attachments, []);
  } finally {
    await steward.close();
  }
});

test("#520 model and baseBranch ride into the child's argv options", async () => {
  const supervisor = recordingSupervisor();
  const steward = makeSteward(supervisor);
  try {
    const base = await listen(steward);
    const res = await post(base, { task: "t", model: "greenpt/kimi-k3", baseBranch: "afk/staging" });
    assert.equal(res.status, 201);
    assert.equal(supervisor.calls[0].model, "greenpt/kimi-k3");
    assert.equal(supervisor.calls[0].base, "afk/staging");
  } finally {
    await steward.close();
  }
});

test("#520 the built-in workflow name is the accepted default; every other workflow, a skill, variants, dispatch, Ask and a foreign runner refuse with the field named", async () => {
  const supervisor = recordingSupervisor();
  const steward = makeSteward(supervisor);
  try {
    const base = await listen(steward);
    const accepted = await post(base, { task: "t", workflow: "quick-task", runner: "pi" });
    assert.equal(accepted.status, 201, "the composer's default body starts a run");
    for (const [body, field] of [
      [{ task: "t", workflow: "review-pr" }, /workflow 'review-pr' is not wired/],
      [{ task: "t", steps: [{ id: "task", skill: "triage" }] }, /steps \(skills\) are not wired/],
      [{ task: "t", variants: 3 }, /variants 3 is not wired/],
      [{ task: "t", variants: 0 }, /variants must be a positive integer/],
      [{ task: "t", dispatch: {} }, /dispatch is not wired/],
      [{ task: "t", readOnly: true }, /readOnly \(Ask\) is not wired/],
      [{ task: "t", runner: "claude" }, /runner 'claude' is not wired/],
    ]) {
      const res = await post(base, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(res.body.error, field);
      assert.match(res.body.error, /run was not created|only 'pi'|positive integer/);
    }
    assert.equal(supervisor.calls.length, 1, "a refused body never reaches supervisor.start");
  } finally {
    await steward.close();
  }
});

test("#520 unwired inert keys are ignored with an explicit warning in the response body", async () => {
  const supervisor = recordingSupervisor();
  const steward = makeSteward(supervisor);
  try {
    const base = await listen(steward);
    const res = await post(base, { task: "t", autonomous: true, generateFollowups: false, todoId: "todo-9", reasoningEffort: "high" });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.warnings, [
      "autonomous is not wired in the Vito steward — the run started without it",
      "generateFollowups is not wired in the Vito steward — the run started without it",
      "reasoningEffort is not wired in the Vito steward — the run started without it",
      "todoId is not wired in the Vito steward — the run started without it",
    ]);
    assert.equal(supervisor.calls.length, 1);
    const quiet = await post(base, { task: "t", worktree: undefined });
    assert.equal(quiet.body.warnings, undefined, "no warning when nothing unwired was sent");
  } finally {
    await steward.close();
  }
});

test("#520 one inline attachment decodes to a real file handed to supervisor.start as --attachment", async () => {
  const supervisor = recordingSupervisor();
  const steward = makeSteward(supervisor);
  try {
    const base = await listen(steward);
    const res = await post(base, { task: "read the screenshot", images: [{ mediaType: "image/png", data: PNG_BASE64, name: "shot one.png" }] });
    assert.equal(res.status, 201);
    assert.equal(supervisor.calls[0].attachments.length, 1);
    const [staged] = stagedBytes(supervisor.calls[0].attachments);
    assert.equal(staged.bytes, PNG_BASE64, "the spawned child receives the exact bytes the browser sent");
    assert.match(staged.name, /^shot one\.png$/);
    assert.ok(existsSync(staged.path));
  } finally {
    await steward.close();
  }
});

test("#520 a nameless inline attachment is named from its media type, and duplicates never collide", async () => {
  const supervisor = recordingSupervisor();
  const steward = makeSteward(supervisor);
  try {
    const base = await listen(steward);
    const res = await post(base, {
      task: "t",
      images: [
        { mediaType: "image/png", data: PNG_BASE64 },
        { mediaType: "image/png", data: PNG_BASE64, name: "shot one.png" },
        { mediaType: "image/png", data: PNG_BASE64, name: "shot one.png" },
      ],
    });
    assert.equal(res.status, 201);
    const names = stagedBytes(supervisor.calls[0].attachments).map((s) => s.name);
    assert.deepEqual(names, ["attachment-1.png", "shot one.png", "shot one-2.png"]);
  } finally {
    await steward.close();
  }
});

test("#520 a staged upload reference refuses with the contract's wording, so the composer re-stages inline and retries", async () => {
  const supervisor = recordingSupervisor();
  const steward = makeSteward(supervisor);
  try {
    const base = await listen(steward);
    const res = await post(base, { task: "t", images: [{ uploadId: "a".repeat(24) }] });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /attachment upload expired — attach the file again/);
    assert.equal(supervisor.calls.length, 0);
  } finally {
    await steward.close();
  }
});

test("#520 the attachment contract's bounds hold at the steward: count 20, base64 total 28MB, base64 shape", async () => {
  const supervisor = recordingSupervisor();
  const steward = makeSteward(supervisor);
  try {
    const base = await listen(steward);
    const twentyOne = Array.from({ length: 21 }, () => ({ mediaType: "image/png", data: PNG_BASE64 }));
    const tooMany = await post(base, { task: "t", images: twentyOne });
    assert.equal(tooMany.status, 400);
    assert.match(tooMany.body.error, /exceed the limit of 20 per message/);

    const half = "A".repeat(14_000_004);
    const tooLarge = await post(base, { task: "t", images: [{ mediaType: "image/png", data: half }, { mediaType: "image/png", data: half }] });
    assert.equal(tooLarge.status, 400);
    assert.match(tooLarge.body.error, /attachments too large/);

    const badBase64 = await post(base, { task: "t", images: [{ mediaType: "image/png", data: "not base64!!" }] });
    assert.equal(badBase64.status, 400);
    assert.match(badBase64.body.error, /base64/);

    const badType = await post(base, { task: "t", images: [{ mediaType: "png", data: PNG_BASE64 }] });
    assert.equal(badType.status, 400);
    assert.match(badType.body.error, /mediaType/);

    const edge = await post(base, { task: "t", images: Array.from({ length: 20 }, (_, i) => ({ mediaType: "image/png", data: PNG_BASE64, name: `f${i}.png` })) });
    assert.equal(edge.status, 201, "twenty attachments, the contract's cap, start the run");
  } finally {
    await steward.close();
  }
});

test("#520 the live-run 409 and the preflight 503 surface as the contract's error shape", async () => {
  const busy = recordingSupervisor({ throwOnStart: new StewardHttpError(409, "a run is already live (run x) — cancel it or wait for it to finish before starting another") });
  const stewardBusy = makeSteward(busy);
  try {
    const base = await listen(stewardBusy);
    const res = await post(base, { task: "t" });
    assert.equal(res.status, 409);
    assert.deepEqual(res.body, { error: "a run is already live (run x) — cancel it or wait for it to finish before starting another" });
  } finally {
    await stewardBusy.close();
  }

  const unready = recordingSupervisor({ throwOnStart: new StewardHttpError(503, "ERROR: /repo/.sandcastle/models.json missing — run bin/init-repo.sh to provision (it copies your host provider config into the repo).") });
  const stewardUnready = makeSteward(unready);
  try {
    const base = await listen(stewardUnready);
    const res = await post(base, { task: "t" });
    assert.equal(res.status, 503);
    assert.match(res.body.error, /models\.json missing/);
  } finally {
    await stewardUnready.close();
  }
});

test("#520 staging is cleaned up: a refused or failed start leaves no bytes, a started run's dir goes when the next run starts or the steward closes", async () => {
  const supervisor = recordingSupervisor();
  const steward = makeSteward(supervisor);
  try {
    const base = await listen(steward);
    const first = await post(base, { task: "t", images: [{ mediaType: "image/png", data: PNG_BASE64, name: "a.png" }] });
    assert.equal(first.status, 201);
    const firstPath = supervisor.calls[0].attachments[0];
    assert.ok(existsSync(firstPath), "the started run's child still needs its staged bytes");
    const second = await post(base, { task: "t", images: [{ mediaType: "image/png", data: PNG_BASE64, name: "b.png" }] });
    assert.equal(second.status, 201);
    assert.ok(!existsSync(firstPath), "the previous run's staging dir is gone once the next run starts");
    assert.ok(existsSync(supervisor.calls[1].attachments[0]));
  } finally {
    await steward.close();
  }
  assert.ok(!existsSync(supervisor.calls.at(-1).attachments[0]), "closing the steward removes the last staging dir");
});

test("#520 tmp staging names are unique per request, so concurrent-looking bodies never overwrite", async () => {
  const supervisor = recordingSupervisor();
  const steward = makeSteward(supervisor);
  try {
    const base = await listen(steward);
    await post(base, { task: "t", images: [{ mediaType: "text/plain", data: "aGVsbG8=", name: "notes.txt" }] });
    const first = supervisor.calls[0].attachments[0];
    assert.equal(readFileSync(first, "utf8"), "hello");
    await post(base, { task: "t", images: [{ mediaType: "text/plain", data: "d29ybGQ=", name: "notes.txt" }] });
    const second = supervisor.calls[1].attachments[0];
    assert.notEqual(first, second, "each POST stages into its own temp dir");
    assert.equal(readFileSync(second, "utf8"), "world");
  } finally {
    await steward.close();
  }
});
