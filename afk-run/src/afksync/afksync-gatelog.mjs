import { readFileSync } from "node:fs";

export function readGateLog(logPath) {
  try {
    return readFileSync(logPath, "utf8");
  } catch {
    return "";
  }
}

export function tailOf(logPath, maxLines = 40) {
  try {
    return readFileSync(logPath, "utf8").trimEnd().split("\n").slice(-maxLines).join("\n");
  } catch {
    return "(no captured output)";
  }
}
