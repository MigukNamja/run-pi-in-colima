/**
 * Seam: the mutations and assertions of the #698 real-daemon acceptance, kept
 * out of the acceptance file so its cases read as one paragraph (#657: the
 * 150-line ceiling judges a helper file the same as any other).
 *
 * `refusalsOf` runs each mutation the ticket names and demands a mount refusal,
 * never an unrelated error; `assertNothingLanded` proves the refused writes left
 * the worktree at its one commit; `assertClassifies` feeds the REAL refusal
 * text the container returned back through the classifier the queue uses, so
 * the acceptance covers the chain the host suites can only simulate.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const DENIAL = /read-only file system|device or resource busy|operation not permitted|permission denied/i;

/**
 * The ticket's five mutations, each carrying what the mount must leave behind:
 * `kept` files still there with their fixture bytes, `gone` destinations never
 * created. `mv` and not `git mv` — the mount is the system under test, and git's
 * own ownership preflight would answer first, with an error this ticket is not
 * about.
 */
export const ATTEMPTS = [
  { what: "an edit of a declared file", command: (root) => `sh -c 'echo x >> ${root}/bin/lib/tpl/Dockerfile.tpl'`, kept: ["bin/lib/tpl/Dockerfile.tpl"], gone: [] },
  { what: "a new file inside a declared directory", command: (root) => `sh -c 'echo x > ${root}/bin/lib/imagebuildlib/extra.sh'`, kept: [], gone: ["bin/lib/imagebuildlib/extra.sh"] },
  { what: "a delete of a declared file", command: (root) => `sh -c 'rm -f ${root}/bin/lib/tpl/Dockerfile.tpl'`, kept: ["bin/lib/tpl/Dockerfile.tpl"], gone: [] },
  { what: "a rename into a declared directory", command: (root) => `sh -c 'cd ${root} && mv scratch.txt bin/lib/imagebuildlib/scratch.txt'`, kept: ["scratch.txt"], gone: ["bin/lib/imagebuildlib/scratch.txt"] },
  { what: "a rename out of a declared directory", command: (root) => `sh -c 'cd ${root} && mv bin/lib/imagebuildlib/build.sh moved.sh'`, kept: ["bin/lib/imagebuildlib/build.sh"], gone: ["moved.sh"] },
];

export function sandboxIdentity({ sandbox, root }) {
  return sandbox.exec(
    `sh -c 'id; stat -c "%u:%g %n" ${root} ${root}/.git; cat ${root}/.git; git -c safe.directory=${root} -C ${root} rev-parse --absolute-git-dir 2>&1'`,
  );
}

function transcriptOf(refusals) {
  return [
    refusals
      .map(({ command, text }) =>
        [
          JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command } }] } }),
          JSON.stringify({ type: "message", message: { role: "toolResult", toolCallId: "c1", toolName: "bash", isError: true, content: [{ type: "text", text }] } }),
        ].join("\n"),
      )
      .join("\n"),
  ];
}

export async function refusalsOf({ sandbox, t, root }) {
  const refusals = [];
  for (const { what, command } of ATTEMPTS) {
    const r = await sandbox.exec(command(root));
    const text = `${r.stdout}\n${r.stderr}`;
    t.diagnostic(`${what}: exit ${r.exitCode} — ${text.trim().split("\n")[0]}`);
    assert.notEqual(r.exitCode, 0, `${what} must be refused by the read-only bind:\n${text}`);
    assert.match(text, DENIAL, `${what} must fail with a mount refusal, not some unrelated error:\n${text}`);
    refusals.push({ what, command: command(root), text });
  }
  return refusals;
}

const sha = (text) => createHash("sha256").update(text).digest("hex");

async function gitInSandbox({ sandbox, root, argv }) {
  const r = await sandbox.exec(`sh -c 'cd ${root} && ${argv}'`);
  assert.equal(r.exitCode, 0, `git ${argv} must run in the sandbox — a failed git is not an untouched worktree:\n${r.stdout}\n${r.stderr}`);
  return r.stdout.trim();
}

export async function assertNothingLanded({ sandbox, t, root, head, content }) {
  const porcelain = await gitInSandbox({ sandbox, root, argv: "git status --porcelain --untracked-files=all" });
  const after = await gitInSandbox({ sandbox, root, argv: "git rev-parse HEAD" });
  const count = await gitInSandbox({ sandbox, root, argv: "git rev-list --count HEAD" });
  t.diagnostic(`nothing landed: porcelain ${JSON.stringify(porcelain)} · head ${after} · commits ${count}`);
  assert.equal(porcelain, "", "no refused mutation may leave a change, staged or untracked, behind — the worktree is untouched exactly because the wall refused it");
  assert.equal(after, head, "the sandbox worktree is still at the fixture's only commit");
  assert.equal(count, "1", "a refused write commits nothing — the fixture still has its one commit");
  const kept = [...new Set(ATTEMPTS.flatMap((a) => a.kept))];
  const gone = [...new Set(ATTEMPTS.flatMap((a) => a.gone))];
  const probe = await sandbox.exec(
    `sh -c 'cd ${root} && for p in ${[...kept, ...gone].join(" ")}; do if [ -e "$p" ]; then echo "present $p $(sha256sum "$p" | cut -d" " -f1)"; else echo "absent $p"; fi; done'`,
  );
  const seen = new Map(
    probe.stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [state, path, hash] = line.split(" ");
        return [path, { state, hash }];
      }),
  );
  t.diagnostic(`after the refusals: ${[...seen].map(([p, s]) => `${p} ${s.hash ?? s.state}`).join(" · ")} (probe exit ${probe.exitCode})`);
  assert.equal(probe.exitCode, 0, `inspecting the worktree after the refusals failed (exit ${probe.exitCode}):\n${probe.stderr}`);
  for (const rel of kept) {
    assert.equal(
      seen.get(rel)?.hash,
      sha(content[rel]),
      `${rel} must still hold the fixture's own bytes — a refusal that half-applied is not a refusal (state: ${seen.get(rel)?.state ?? "missing"})`,
    );
  }
  for (const rel of gone) {
    assert.equal(seen.get(rel)?.state ?? "absent", "absent", `${rel} must not exist — a refused rename may not land its destination while the source stays put`);
  }
}

export async function assertClassifies({ refusals, repo, t }) {
  const { humanOnlySurface } = await import("../src/humanonlymounts.mjs");
  const { humanOnlyDenial } = await import("../src/humanonlydenial.mjs");
  const { blockedLine } = await import("../src/sessionrecord.mjs");
  const transcripts = transcriptOf(refusals);
  const surface = humanOnlySurface(repo.dir);
  for (const { what } of refusals) {
    const hit = humanOnlyDenial({ surface, transcripts });
    assert.ok(what && hit, `the real mount refusal behind "${what}" must classify as a human-only write denial — a real error text the classifier cannot read is a blocked ticket filed as a failure:\n${transcripts[0].split("\n").slice(0, 4).join("\n")}`);
    assert.match(blockedLine({ ticket: 698, denial: hit }), /^AFK queue: #698 blocked — a write to the human-only path `/, "the classification hands the queue the blocked sentence it writes");
    t.diagnostic(`"${what}" classifies as ${hit} — the queue writes the blocked line and skips the ticket`);
    return;
  }
}

