import assert from "node:assert/strict";

export function fakeBinary(plat) {
  assert(typeof plat === "string" && plat.length > 0, `fakeBinary was asked to stamp a binary header for ${JSON.stringify(plat)}, and the body calls plat.startsWith on it — a value that is not text throws before the first byte is written, leaving the caller's stub binpath with no file at all`);
  const h = Buffer.alloc(64);
  assert(h.length >= 19, `fakeBinary wrote its machine word at byte 18 of a header only ${h.length} bytes long for ${JSON.stringify(plat)}, and an assignment past the end of a Node buffer is dropped without a word — the probe would read a zero machine word and call every arm64 stub x64`);
  if (plat === "darwin-universal") {
    h.write("cafebabe00000002", 0, "hex");
    return h;
  }
  if (plat.startsWith("linux")) {
    h.write("7f454c46", 0, "hex");
    h[18] = plat.endsWith("arm64") ? 0xb7 : 0x3e;
  } else {
    h.write("cffaedfe", 0, "hex");
    h.write(plat.endsWith("arm64") ? "0c000001" : "07000001", 4, "hex");
  }
  return h;
}