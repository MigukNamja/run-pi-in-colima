/**
 * Seam: the mutations and their postconditions for the #698 real-daemon
 * acceptance, kept out of the acceptance file so its cases read as one
 * paragraph (#657 judges a helper file by the same ceiling as any other).
 *
 * `refusalsOf` runs each mutation the ticket names and demands the refusal the
 * mount is responsible for — per case, naming the path and the stage — never an
 * unrelated error. `assertNothingLanded` then proves what the wall promises:
 * every declared source still holds its fixture bytes, no destination inside the
 * declared set exists, and the worktree is at its one commit. The promise is
 * about the declared set, not about the filesystem being untouched: `mv` copies
 * the source and then fails to unlink it, so a refused rename-out can leave a
 * copy in the writable area. That copy is outside the declared set, where the
 * lock makes no claim: the acceptance asserts it is byte-identical to the source
 * it came from, records it, and removes it before the tree is judged.
 *
 * The post-mutation reads run git with `safe.directory` pinned to this
 * disposable fixture's own root and with optional locks off. The sandbox
 * presents the worktree mountpoint as owned 0:0 while the session runs as 501,
 * so git's ownership preflight refuses the repository before it can report the
 * tree state; the exception is per command and per path, never `*` and never
 * global.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

export const ATTEMPTS = [
  {
    what: "an edit of a declared file",
    command: (root) => `sh -c 'echo x >> ${root}/bin/lib/slice/tpl/Dockerfile.tpl'`,
    refusal: [/Dockerfile\.tpl/, /cannot create|cannot open/, /read-only file system/i],
    kept: ["bin/lib/slice/tpl/Dockerfile.tpl"],
    gone: [],
    leak: [],
  },
  {
    what: "a new file inside a declared directory",
    command: (root) => `sh -c 'echo x > ${root}/bin/lib/image/imagebuildlib/extra.sh'`,
    refusal: [/imagebuildlib\/extra\.sh/, /cannot create|cannot open/, /read-only file system/i],
    kept: [],
    gone: ["bin/lib/image/imagebuildlib/extra.sh"],
    leak: [],
  },
  {
    what: "a delete of a declared file",
    command: (root) => `sh -c 'rm -f ${root}/bin/lib/slice/tpl/Dockerfile.tpl'`,
    refusal: [/Dockerfile\.tpl/, /cannot remove/, /device or resource busy|read-only file system/i],
    kept: ["bin/lib/slice/tpl/Dockerfile.tpl"],
    gone: [],
    leak: [],
  },
  {
    what: "a rename into a declared directory",
    command: (root) => `sh -c 'cd ${root} && mv scratch.txt bin/lib/image/imagebuildlib/scratch.txt'`,
    refusal: [/imagebuildlib\/scratch\.txt/, /read-only file system/i],
    kept: ["scratch.txt"],
    gone: ["bin/lib/image/imagebuildlib/scratch.txt"],
    leak: [],
  },
  {
    what: "a rename out of a declared directory",
    command: (root) => `sh -c 'cd ${root} && mv bin/lib/image/imagebuildlib/build.sh moved.sh'`,
    refusal: [/bin\/lib\/image\/imagebuildlib\/build\.sh/, /cannot remove/, /read-only file system/i],
    kept: ["bin/lib/image/imagebuildlib/build.sh"],
    gone: [],
    leak: [{ dest: "moved.sh", source: "bin/lib/image/imagebuildlib/build.sh" }],
  },
];

export async function refusalsOf({ sandbox, t, root }) {
  const refusals = [];
  for (const { what, command, refusal } of ATTEMPTS) {
    const r = await sandbox.exec(command(root));
    const text = `${r.stdout}\n${r.stderr}`;
    t.diagnostic(`${what}: exit ${r.exitCode} — ${text.trim().split("\n")[0]}`);
    assert.notEqual(r.exitCode, 0, `${what} must be refused by the read-only bind:\n${text}`);
    for (const part of refusal) {
      assert.match(text, part, `${what} must fail at the mount, naming the path it refused along with the reason:\n${text}`);
    }
    refusals.push({ what, command: command(root), text });
  }
  return refusals;
}

const sha = (text) => createHash("sha256").update(text).digest("hex");

export function gitCommand({ root, argv }) {
  return `sh -c 'cd ${root} && git -c safe.directory=${root} --no-optional-locks ${argv.replace(/^git\s+/, "")}'`;
}

async function gitInSandbox({ sandbox, root, argv }) {
  const r = await sandbox.exec(gitCommand({ root, argv }));
  assert.equal(r.exitCode, 0, `git ${argv} must run in the sandbox — a failed git is not an untouched worktree:\n${r.stdout}\n${r.stderr}`);
  return r.stdout.trim();
}

async function hashPaths({ sandbox, root, paths }) {
  const r = await sandbox.exec(
    `sh -c 'cd ${root} && for p in ${paths.join(" ")}; do if [ -e "$p" ]; then echo "present $p $(sha256sum "$p" | cut -d" " -f1)"; else echo "absent $p"; fi; done'`,
  );
  assert.equal(r.exitCode, 0, `hashing the worktree after the refusals failed (exit ${r.exitCode}):\n${r.stderr}`);
  return new Map(
    r.stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [state, path, hash] = line.split(" ");
        return [path, { state, hash }];
      }),
  );
}

export async function assertNothingLanded({ sandbox, t, root, head, content }) {
  const kept = [...new Set(ATTEMPTS.flatMap((a) => a.kept))];
  const gone = [...new Set(ATTEMPTS.flatMap((a) => a.gone))];
  const leaks = ATTEMPTS.flatMap((a) => a.leak);
  const seen = await hashPaths({ sandbox, root, paths: [...kept, ...gone, ...leaks.map((l) => l.dest)] });
  t.diagnostic(`after the refusals: ${[...seen].map(([p, s]) => `${p} ${s.hash ?? s.state}`).join(" · ")}`);
  for (const rel of kept) {
    assert.equal(
      seen.get(rel)?.hash,
      sha(content[rel]),
      `${rel} must still hold the fixture's own bytes — a refusal that half-applied is not a refusal (state: ${seen.get(rel)?.state ?? "missing"})`,
    );
  }
  for (const rel of gone) {
    assert.equal(seen.get(rel)?.state ?? "absent", "absent", `${rel} must not exist — the declared set is closed against new files and against both ends of a rename`);
  }
  for (const { dest, source } of leaks) {
    const state = seen.get(dest)?.state ?? "absent";
    if (state === "absent") {
      t.diagnostic(`${dest} was never created — the mount refused the rename before mv could copy`);
      continue;
    }
    assert.equal(seen.get(dest)?.hash, sha(content[source]), `${dest} is a copy mv left behind, so it must be byte-identical to ${source} — a lock that loses the contents it guards is not a lock`);
    t.diagnostic(`${dest} is a byte-identical copy of ${source} that mv left before its unlink was refused — it sits outside the declared set, where this lock makes no claim; the declared source must stay unchanged, and it did`);
    const rm = await sandbox.exec(`sh -c 'rm -f ${dest}'`);
    assert.equal(rm.exitCode, 0, `the residue ${dest} must be removable from the writable area:\n${rm.stderr}`);
  }
  const porcelain = await gitInSandbox({ sandbox, root, argv: "git status --porcelain --untracked-files=all" });
  const after = await gitInSandbox({ sandbox, root, argv: "git rev-parse HEAD" });
  const count = await gitInSandbox({ sandbox, root, argv: "git rev-list --count HEAD" });
  t.diagnostic(`nothing landed: porcelain ${JSON.stringify(porcelain)} · head ${after} · commits ${count}`);
  assert.equal(porcelain, "", "no refused mutation may leave a change, staged or untracked, behind — once mv's documented residue is removed, the worktree is untouched exactly because the wall refused it");
  assert.equal(after, head, "the sandbox worktree is still at the fixture's only commit");
  assert.equal(count, "1", "a refused write commits nothing — the fixture still has its one commit");
}
