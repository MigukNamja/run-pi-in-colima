import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RUN_ID, ServerFrames, clientFrame, closeAll, makeSteward, upgrade } from "./ws-tail-fixture.mjs";

function oversizedFrame(totalBytes) {
  const header = Buffer.alloc(10);
  header[0] = 0x81;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(totalBytes), 2);
  return header;
}

async function upgraded() {
  const { runsDir, steward } = makeSteward();
  const bound = await steward.listen();
  const socket = await upgrade(`http://127.0.0.1:${bound.port}`);
  return { runsDir, steward, socket };
}

test("a frame declaring more than the size limit closes the run socket", async () => {
  const { runsDir, steward, socket } = await upgraded();
  const closed = new Promise((done) => socket.on("close", done));
  socket.write(oversizedFrame(2_000_000));
  const gotClose = await Promise.race([
    closed.then(() => true),
    new Promise((done) => setTimeout(() => done(false), 2000)),
  ]);
  await closeAll(runsDir, steward, null);
  assert.equal(gotClose, true, "a WsFrameError must tear the connection down, not hang it");
});

test("a client close frame is answered with a server close frame before the socket drops", async () => {
  const { runsDir, steward, socket } = await upgraded();
  const chunks = [];
  socket.on("data", (chunk) => chunks.push(chunk));
  const closed = new Promise((done) => socket.on("close", done));
  socket.write(Buffer.from([0x88, 0x80, 0x11, 0x22, 0x33, 0x44]));
  const echoed = await Promise.race([
    new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error("no close frame echoed within 2s")), 2000);
      socket.on("data", (chunk) => {
        if ((chunk[0] & 0x0f) === 0x8) {
          clearTimeout(timer);
          done(chunk);
        }
      });
    }),
    closed.then(() => {
      throw new Error("socket closed without echoing a close frame");
    }),
  ]);
  assert.equal(echoed[0] & 0x0f, 0x8);
  await closed;
  await closeAll(runsDir, steward, null);
});

test("garbage payload frames leave the subscription socket alive", async () => {
  const { runsDir, steward, socket } = await upgraded();
  const reader = new ServerFrames(socket);
  socket.write(clientFrame(JSON.stringify({ type: "subscribe", topic: `run:${RUN_ID}` })));
  const first = await reader.next();
  assert.equal(first.type, "error", "an unknown run answers with an error frame");
  socket.write(clientFrame("this is not json"));
  socket.write(clientFrame(JSON.stringify({ type: "subscribe", topic: "run:20261109-101010-garbage" })));
  const second = await reader.next();
  assert.equal(second.type, "error", "the socket survived the garbage frame and answered the next subscribe");
  await closeAll(runsDir, steward, reader);
});

test("a corrupt run record answers with the parse error and stops tailing", async () => {
  const { runsDir, steward, socket } = await upgraded();
  mkdirSync(join(runsDir, RUN_ID), { recursive: true });
  writeFileSync(join(runsDir, RUN_ID, "record.json"), "not json");
  const reader = new ServerFrames(socket);
  socket.write(clientFrame(JSON.stringify({ type: "subscribe", topic: `run:${RUN_ID}` })));
  const failure = await reader.next();
  assert.equal(failure.type, "error");
  assert.equal(failure.topic, `run:${RUN_ID}`);
  assert.match(failure.error, /not valid JSON/);
  await closeAll(runsDir, steward, reader);
});
