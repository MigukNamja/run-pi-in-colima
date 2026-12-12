import { fileURLToPath } from "node:url";

export const OWNER_PATH = fileURLToPath(new URL("./suite-owner.cjs", import.meta.url));

export const withOwner = (nodeOptions) => `${nodeOptions} --require ${OWNER_PATH}`.trim();
