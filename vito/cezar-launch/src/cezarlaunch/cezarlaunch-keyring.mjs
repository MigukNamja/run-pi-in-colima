import { join } from "node:path";
import * as nodeFs from "node:fs";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";

const SUFFIX = { darwin: "", linux: "-gnu" };

export function keyringPackage({ platform, arch }) {
  if (!(platform in SUFFIX)) throw new CezarLaunchError(`no keyring package is known for platform ${platform}/${arch}`);
  return `@napi-rs/keyring-${platform}-${arch}${SUFFIX[platform]}`;
}

export function packageResolves({ tree, name, fs = nodeFs }) {
  return fs.existsSync(join(tree, "node_modules", name, "package.json"));
}

export function requireKeyringPackage({ tree, platform = process.platform, arch = process.arch, resolves = (name) => packageResolves({ tree, name }) }) {
  const name = keyringPackage({ platform, arch });
  if (!resolves(name)) throw new CezarLaunchError(`the fork tree ${tree} has no ${name} for ${platform}/${arch}, so the secret store would read as skipped; it was installed on another OS. Run \`npm ci\` in ${tree} on this machine`);
  return name;
}
