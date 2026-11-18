export function fakeBinary(plat) {
  const h = Buffer.alloc(64);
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
