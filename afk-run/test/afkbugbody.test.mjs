import { test } from "node:test";
import assert from "node:assert/strict";
import { findOpenMergeBlockedBugs } from "../src/afkbugbody.mjs";

const answer = async (body) => {
  try {
    await findOpenMergeBlockedBugs(async () => body);
  } catch (e) {
    return String(e?.message ?? e);
  }
  return "";
};

test("#1873: a tracker answer that is not an array names the command, the shape it got and the next step", async () => {
  const msg = await answer('{"message":"Not Found"}');
  assert.match(msg, /gh issue list --state open --limit 200 --json number,body,labels/);
  assert.match(msg, /exited 0 and answered object, not a JSON array/);
  assert.match(msg, /nothing is filed or swept on this pass/);
  assert.match(msg, /run that exact command by hand/);
});

test("#1873: a null tracker answer is named null, not object", async () => {
  assert.match(await answer("null"), /answered null, not a JSON array/);
});