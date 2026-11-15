import { join, resolve } from "node:path";
import { ATTACHMENTS_DIR_NAME, AttachmentError } from "./attachments.mjs";
import { BranchClaimError } from "./run-record.mjs";
import { BaseBranchError } from "./spawn-git.mjs";
import { makeAbort, installCancelHandlers } from "./spawn-cancel.mjs";
import { configMounts, makeProviderFactory, missingModelsConfig, modelsJsonPath, spawnArgsOrUsage, startProxyIfRequested } from "./spawn-cli.mjs";
import { runSpawn } from "./spawn-run.mjs";
import { vitoDocker } from "./provider.mjs";
import { ProxyConfigError, proxySummaryOf } from "./proxy.mjs";

function orchestrationExit(e, err) {
  if (e instanceof BranchClaimError) {
    err.write(`${e.message}\n`);
    return 1;
  }
  if (e instanceof BaseBranchError) {
    err.write(`ERROR: ${e.message}\n`);
    return 1;
  }
  if (e instanceof AttachmentError) {
    err.write(`ERROR: ${e.message}\n`);
    return 1;
  }
  if (e instanceof ProxyConfigError) {
    err.write(`ERROR: ${e.message}\n`);
    return 1;
  }
  throw e;
}

async function teardownProxy(proxy, err) {
  if (!proxy) return;
  try {
    await proxy.teardown();
  } catch (e) {
    err.write(`proxy teardown failed: ${e?.message ?? e}\n`);
  }
}

function reportRunResult(result, err) {
  if (result.record.status === "failed") {
    err.write(`run ${result.record.id} failed: ${result.record.exitReason}\n`);
  }
  return 0;
}

async function orchestrateSpawn(args, ctx) {
  const abort = makeAbort();
  const detach = installCancelHandlers(abort, () => ctx.err.write(`cancel requested: closing run as cancelled\n`));
  let proxy = null;
  try {
    proxy = await startProxyIfRequested(args, ctx.deps);
    abort.stopProxy = () => void proxy?.teardown?.();
    const result = await runSpawn({
      task: args.task,
      runsDir: ctx.runsDir,
      repoRoot: ctx.repoRoot,
      model: args.model,
      close: args.close,
      runId: args.runId,
      base: args.base,
      attachments: args.attachments,
      providerFactory: makeProviderFactory({
        imageName: args.image,
        mounts: configMounts(ctx.repoRoot),
        attachmentsDirFor: (runId) => join(ctx.runsDir, runId, ATTACHMENTS_DIR_NAME),
        proxy,
        deps: ctx.deps.docker ?? {},
      }),
      proxySummary: proxySummaryOf(proxy),
      createSandboxImpl: ctx.deps.createSandboxImpl,
      now: ctx.deps.now,
      out: ctx.out,
      abort,
      handleSignals: false,
    });
    return reportRunResult(result, ctx.err);
  } catch (e) {
    return orchestrationExit(e, ctx.err);
  } finally {
    detach();
    await teardownProxy(proxy, ctx.err);
  }
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const orchestratorDir = resolve(import.meta.dirname, "..");
  const repoRoot = deps.repoRoot ?? resolve(orchestratorDir, "..", "..");
  const runsDir = deps.runsDir ?? join(orchestratorDir, ".runs");
  const out = deps.out ?? process.stdout;
  const err = deps.err ?? process.stderr;
  const args = spawnArgsOrUsage(argv, err);
  if (!args) return 2;
  if (missingModelsConfig(modelsJsonPath(repoRoot), err)) return 2;
  return orchestrateSpawn(args, { deps, repoRoot, runsDir, out, err });
}
