import assert from "node:assert/strict";
import { join } from "node:path";
import * as nodeFs from "node:fs";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";

const SUFFIX = { darwin: "", linux: "-gnu" };

export function keyringPackage({ platform, arch }) {
  assert(typeof platform === "string", `keyringPackage is asked about the host ${JSON.stringify(platform)}, and the table below reports an unknown platform rather than throwing on a lookup of a non-string`);
  assert(typeof arch === "string", `keyringPackage builds the package name out of the architecture ${JSON.stringify(arch)}, and process.arch answers a string on every host the launcher runs on`);
  if (!(platform in SUFFIX)) throw new CezarLaunchError(`no keyring package is known for platform ${platform}/${arch}`);
  const name = `@napi-rs/keyring-${platform}-${arch}${SUFFIX[platform]}`;
  assert(name.includes(arch), `keyringPackage answered ${name} for ${platform}/${arch}, and the prebuilt package the fork tree installs is named after the architecture it was built for`);
  return name;
}

export function packageResolves({ tree, name, fs = nodeFs }) {
  assert(typeof tree === "string", `packageResolves looks inside ${JSON.stringify(tree)}, and every caller hands it the fork tree the keyring package must already be installed in`);
  assert(typeof name === "string", `packageResolves looks for ${JSON.stringify(name)} under node_modules, and requireKeyringPackage asks about the package keyringPackage named`);
  return fs.existsSync(join(tree, "node_modules", name, "package.json"));
}

export function requireKeyringPackage({ tree, platform = process.platform, arch = process.arch, resolves = (name) => packageResolves({ tree, name }) }) {
  assert(typeof resolves === "function", `requireKeyringPackage asks ${typeof resolves} whether the package is installed, and the default probe reads the fork tree's node_modules`);
  const name = keyringPackage({ platform, arch });
  const installed = resolves(name);
  assert(installed === true || installed === false, `requireKeyringPackage was told ${name} resolves as ${JSON.stringify(installed)}, and the refusal below turns on a plain false, so a truthy non-boolean would pass it`);
  if (!installed) throw new CezarLaunchError(`the fork tree ${tree} has no ${name} for ${platform}/${arch}, so the secret store would read as skipped; it was installed on another OS. Run \`npm ci\` in ${tree} on this machine`);
  return name;
}
