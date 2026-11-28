import { SEED_TARGET } from "./cezarlaunch-clone.mjs";
import { PLACEHOLDER } from "./cezarlaunch-piauth.mjs";

export const PUSH_BLOCK_URL = "pushblocked://cockpit/";

const SLUG = /^(?:https:\/\/(?:[^/@]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/;

export function githubUrlOf(remote) {
  const m = SLUG.exec(String(remote ?? "").trim());
  if (!m || m[1] === "." || m[1] === ".." || m[2] === "." || m[2] === "..") return null;
  return `https://github.com/${m[1]}/${m[2]}.git`;
}

const quote = (s) => `'${s.replaceAll("'", "'\\''")}'`;

export function gitConfigParameters({ cloneTarget, remote }) {
  const bundle = `${SEED_TARGET}/seed.bundle`;
  const url = githubUrlOf(remote);
  const pairs = [["safe.directory", cloneTarget]];
  if (url) pairs.push([`url.${url}.insteadOf`, bundle]);
  if (url) pairs.push(["http.https://github.com/.extraHeader", `Authorization: Basic ${PLACEHOLDER}`]);
  else pairs.push([`url.${PUSH_BLOCK_URL}.pushInsteadOf`, bundle]);
  return pairs.map(([k, v]) => `${quote(k)}=${quote(v)}`).join(" ");
}
