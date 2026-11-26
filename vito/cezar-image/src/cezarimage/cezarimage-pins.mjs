import { CezarImageError } from "./cezarimage-shared.mjs";

export const PIN_NAMES = ["PI_CLI_PKG", "GITLEAKS_VERSION", "GITLEAKS_SHA256_X64", "GITLEAKS_SHA256_ARM64", "RW_VERSION"];

const READ_SCRIPT = [
  'cd "$1"',
  ". bin/lib/gitleakspin.sh",
  ". bin/lib/repowisepin.sh",
  ". bin/lib/image/pimirror.sh",
  'printf "PI_CLI_PKG=%s\\n" "$(pimirror_cli_pkg 2>/dev/null)"',
  'printf "GITLEAKS_VERSION=%s\\n" "$GITLEAKS_VERSION"',
  'printf "GITLEAKS_SHA256_X64=%s\\n" "$GITLEAKS_SHA256_X64"',
  'printf "GITLEAKS_SHA256_ARM64=%s\\n" "$GITLEAKS_SHA256_ARM64"',
  'printf "RW_VERSION=%s\\n" "$(repowise_pin)"',
].join("\n");

export function parsePins(text) {
  const pins = {};
  for (const line of text.split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) pins[m[1]] = m[2].trim();
  }
  return pins;
}

export function requirePins(pins) {
  for (const name of PIN_NAMES) {
    if (!pins[name]) throw new CezarImageError(`refusing to build: pin ${name} is empty`);
  }
  if (!/^@[^/@]+\/[^@]+@\d/.test(pins.PI_CLI_PKG)) {
    throw new CezarImageError(`refusing to build: PI_CLI_PKG must pin a version, got ${JSON.stringify(pins.PI_CLI_PKG)}`);
  }
  return pins;
}

export function readPins({ repoRoot, run }) {
  return requirePins(parsePins(run("bash", ["-c", READ_SCRIPT, "bash", repoRoot])));
}
