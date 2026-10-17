import { run, pi } from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";

// Security guard (docs/specs/install-refactor.md §6, ADR-0002): host env
// values must NEVER reach the container — keys come only from
// .sandcastle/.env (resolveEnv reads the file first). Deleting these
// kills the only leak path: an empty .env value falling through to an
// inherited host variable.
delete process.env.GREENPT_API_KEY;
delete process.env.GH_TOKEN;

// Blank template: customize this to build your own orchestration.
// Run this with: npx tsx .sandcastle/main.mts
// Or add to package.json scripts: "sandcastle": "npx tsx .sandcastle/main.mts"

await run({
  agent: pi("glm-5.3-flash:medium"),
  maxIterations: 3,
  branchStrategy: { type: "merge-to-head" },
  sandbox: docker({ imageName: "sandcastle:run-pi-in-colima-afk" }),
  promptFile: "./.sandcastle/prompt.md",
});
