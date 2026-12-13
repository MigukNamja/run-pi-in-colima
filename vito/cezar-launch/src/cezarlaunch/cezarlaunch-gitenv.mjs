import assert from "node:assert/strict";
import { SEED_TARGET } from "./cezarlaunch-clone.mjs";
import { PLACEHOLDER } from "./cezarlaunch-piauth.mjs";

export const PUSH_BLOCK_URL = "pushblocked://cockpit/";

const SLUG = /^(?:https:\/\/(?:[^/@]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/;

export function githubUrlOf(remote) {
  const m = SLUG.exec(String(remote ?? "").trim());
  if (!m || m[1] === "." || m[1] === ".." || m[2] === "." || m[2] === "..") return null;
  const url = `https://github.com/${m[1]}/${m[2]}.git`;
  assert(url.endsWith(".git"), `githubUrlOf rewrote ${JSON.stringify(remote)} to ${JSON.stringify(url)}, and the insteadOf rewrite only fires on the exact .git form the clone was pushed as`);
  assert(SLUG.test(url) !== null, `githubUrlOf answered ${JSON.stringify(url)} for ${JSON.stringify(remote)}, and git has to read that url back into an owner and a repo for the rewrite to apply`);
  return url;
}

const quote = (s) => {
  assert(typeof s === "string", `quote turns ${JSON.stringify(s)} into one git config word, and its caller quotes every key and value of the parameter string`);
  const out = `'${s.replaceAll("'", "'\\''")}'`;
  assert(out.length >= s.length + 2, `quote answered ${out} for ${JSON.stringify(s)}, and the shell word has to carry the whole value plus the quotes around it`);
  return out;
};

export function gitConfigParameters({ cloneTarget, remote }) {
  assert(typeof cloneTarget === "string", `gitConfigParameters marks ${JSON.stringify(cloneTarget)} as safe, and the container's git refuses to touch a repository whose path it did not accept`);
  const bundle = `${SEED_TARGET}/seed.bundle`;
  const url = githubUrlOf(remote);
  const pairs = [["safe.directory", cloneTarget]];
  if (url) pairs.push([`url.${url}.insteadOf`, bundle]);
  if (url) pairs.push(["http.https://github.com/.extraHeader", `Authorization: Basic ${PLACEHOLDER}`]);
  else pairs.push([`url.${PUSH_BLOCK_URL}.pushInsteadOf`, bundle]);
  const params = pairs.map(([k, v]) => `${quote(k)}=${quote(v)}`).join(" ");
  assert(!params.includes("\n"), `gitConfigParameters answered ${JSON.stringify(params)}, and a newline in a setting would split it when the launcher hands the parameter string to the container`);
  return params;
}
