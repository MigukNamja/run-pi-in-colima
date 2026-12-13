import assert from "node:assert/strict";

const HEADS = { ">=": (c) => c >= 0, ">": (c) => c > 0, "<=": (c) => c <= 0, "<": (c) => c < 0 };

export function parseVersion(text) {
  assert(text === undefined || text === null || typeof text === "string", `parseVersion was handed ${typeof text} where a tools.list pin, an npm answer or a release tag is text; a number would be read as a version and lose its digits`);
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.+-]+))?/.exec(String(text ?? "").trim());
  const parsed = m ? { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ?? "" } : null;
  assert(parsed === null || Number.isInteger(parsed.major) && Number.isInteger(parsed.minor) && Number.isInteger(parsed.patch), `parseVersion returned ${JSON.stringify(parsed)}; compareVersions orders pins by those three fields, and a field that is not an integer orders a pin behind itself`);
  return parsed;
}

export function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return null;
  for (const key of ["major", "minor", "patch"]) {
    assert([x[key], y[key]].every(Number.isInteger), `compareVersions orders ${JSON.stringify(a)} against ${JSON.stringify(b)} on ${key} as integers, and a non-integer there would report a stale row current`);
    if (x[key] !== y[key]) return x[key] < y[key] ? -1 : 1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  assert(typeof x.pre === "string" && typeof y.pre === "string", `compareVersions hands the suffixes ${JSON.stringify(x.pre)} and ${JSON.stringify(y.pre)} down to prereleaseOrder, which splits them on dots; a suffix that is not text would order two prereleases as equal`);
  return prereleaseOrder(x.pre, y.pre);
}

function prereleaseOrder(a, b) {
  assert(typeof a === "string", `prereleaseOrder compares the pre-release of ${JSON.stringify(b)} against this one, and compareVersions hands it the tag's own suffix — a suffix that is not text has no ordering`);
  assert(typeof b === "string", `prereleaseOrder compares ${JSON.stringify(a)} against the pre-release ${JSON.stringify(b)}, and a non-text suffix would compare by string coercion instead of by segment`);
  const x = a.split("."), y = b.split(".");
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    const cmp = /^\d+$/.test(x[i]) && /^\d+$/.test(y[i]) ? +x[i] - +y[i] : x[i] < y[i] ? -1 : x[i] > y[i] ? 1 : 0;
    if (cmp !== 0) return cmp < 0 ? -1 : 1;
  }
  return 0;
}

export function allows(range, version) {
  assert(typeof range === "string", `allows judges the version ${JSON.stringify(version)} against the declared range ${JSON.stringify(range)}, and every caller hands it the constraint text of a row — a range that is not text would read as "*" and allow anything`);
  assert(typeof version === "string", `allows judges ${JSON.stringify(version)} against the range ${JSON.stringify(range)}; a version that is not text would fail the comparison and come back null, which constraintOf reports as an unreadable range`);
  const r = String(range ?? "").trim();
  if (r === "" || r === "*" || r === "latest") return true;
  const base = parseVersion(r.replace(/^[\^~><=]+/, ""));
  if (!base || !parseVersion(version)) return null;
  const head = /^[<>=~^]/.exec(r)?.[0] ?? "";
  const cmp = compareVersions(version, `${base.major}.${base.minor}.${base.patch}`);
  if (HEADS[head]) return HEADS[head](cmp);
  if (!head) return compareVersions(version, r) === 0;
  return compareVersions(version, upperOf(r, base)) < 0;
}

function upperOf(range, base) {
  assert(typeof range === "string" && range !== "", `upperOf widens ${JSON.stringify(range)} to the next version its head excludes, so allows can judge a range that names no upper bound`);
  assert(Number.isInteger(base?.minor) && Number.isInteger(base?.patch), `upperOf widens ${JSON.stringify(range)} from the parsed base ${JSON.stringify(base)}; a base without integer fields would widen to NaN and allow every version`);
  if (range[0] !== "^") return `${base.major}.${base.minor + 1}.0`;
  if (base.major > 0) return `${base.major + 1}.0.0`;
  return base.minor > 0 ? `0.${base.minor + 1}.0` : `0.0.${base.patch + 1}`;
}