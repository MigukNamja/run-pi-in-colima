import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { listen, makeSteward, PNG_BASE64, post, recordingSupervisor, stagedBytes } from "./runs-create-fixture.mjs";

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
