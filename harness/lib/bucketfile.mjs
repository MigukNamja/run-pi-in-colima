import assert from "node:assert/strict";

export const readBucket = (txt, key) => {
  assert(typeof txt === "string", `readBucket was handed ${JSON.stringify(txt)} as the bucket file the phase wrote, and it splits that on newlines — a non-string carries no buckets at all, so every lookup reads as absent rather than as a failure`);
  assert(typeof key === "string" && key.length > 0, `readBucket looked for ${JSON.stringify(key)} in the phase's buckets, and the key prefixes the line it matches — an empty or non-text key matches the first line holding "=" and slices off one character, reporting the tail of an unrelated line as the value of a bucket that was never asked for`);
  const line = txt.split("\n").find((l) => l.startsWith(key + "="));
  return line ? line.slice(key.length + 1) : "";
};