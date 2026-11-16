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

const DENIAL = /read-only file system|device or resource busy|operation not permitted|permission denied/i;
const READ_ONLY = /(^|,)ro(,|$)/;

export const ATTEMPTS = [
  ["an edit of a declared file", (root) => `sh -c 'echo x >> ${root}/bin/lib/tpl/Dockerfile.tpl'`],
  ["a new file inside a declared directory", (root) => `sh -c 'echo x > ${root}/bin/lib/imagebuildlib/extra.sh'`],
  ["a delete of a declared file", (root) => `sh -c 'rm -f ${root}/bin/lib/tpl/Dockerfile.tpl'`],
  ["a rename into a declared directory", (root) => `sh -c 'cd ${root} && git mv scratch.txt bin/lib/imagebuildlib/scratch.txt'`],
  ["a rename out of a declared directory", (root) => `sh -c 'cd ${root} && git mv bin/lib/imagebuildlib/build.sh moved.sh'`],
];

export async function assertReadOnlyMounts({ mounts, t, root, rels }) {
  t.diagnostic(
    `mountinfo: exit ${mounts.exitCode} · ${(mounts.stdout ?? "").length} bytes · stderr ${JSON.stringify((mounts.stderr ?? "").trim().slice(0, 300))}`,
  );
  assert.equal(
    mounts.exitCode,
    0,
    `reading /proc/self/mountinfo inside the sandbox failed (exit ${mounts.exitCode}) — an unreadable table is not an empty one, and neither is a pass`,
  );
  const table = mounts.stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const fields = line.split(" ");
      return { mountpoint: fields[4] ?? "", options: fields[5] ?? "" };
    });
  const under = table.filter((m) => m.mountpoint === root || m.mountpoint.startsWith(`${root}/`));
  t.diagnostic(`mountinfo: ${table.length} mountpoints, ${under.length} at or under ${root}`);
  const seen = under.map((m) => `${m.mountpoint} ${m.options}`);
  for (const rel of rels) {
    const target = `${root}/${rel}`;
    const covering = under.filter(
      (m) => READ_ONLY.test(m.options) && (m.mountpoint === target || target.startsWith(`${m.mountpoint}/`)),
    );
    assert.ok(
      covering.length > 0,
      `${target} must be covered by a read-only mount — itself, or a fully-declared ancestor directory the surface promotes — and the lock cannot be an ordinary file of the writable worktree. Mounts at or under ${root}:\n${seen.join("\n") || "(none)"}`,
    );
    t.diagnostic(`${rel} is locked by the read-only mount ${covering[0].mountpoint} (${covering[0].options})`);
  }
}

export function rawBindProbe({ image, file, t }) {
  const r = spawnSync("docker", ["run", "--rm", "--entrypoint", "cat", "-v", `${file}:/probe-698:ro`, image, "/probe-698"], {
    encoding: "utf8",
    timeout: 180_000,
  });
  const out = (r.stdout ?? "").trim().slice(0, 60);
  const err = (r.stderr ?? "").trim().slice(0, 400);
  t.diagnostic(`raw bind probe ${file} -> /probe-698: exit ${r.status ?? r.signal} · stdout ${JSON.stringify(out)} · stderr ${JSON.stringify(err)}`);
  assert.equal(
    r.status,
    0,
    `the daemon cannot serve ${file} as a bind source in ${image} (exit ${r.status ?? r.signal}) — no sandbox built from this fixture can prove anything about the lock. stderr: ${err}`,
  );
  assert.match(out, /^#!\/bin\/sh/, `${file} was bind-mounted but its bytes did not arrive — the daemon served something else at that path`);
}

export function diagnoseLiveSandbox({ t }) {
  const ps = spawnSync("docker", ["ps", "--format", "{{.Names}}", "--filter", "name=sandcastle-"], { encoding: "utf8" });
  const names = (ps.stdout ?? "").split("\n").filter(Boolean);
  if (names.length === 0) t.diagnostic("no live sandcastle-* container to inspect — the sandbox was already gone before the diagnosis");
  for (const name of names) {
    const r = spawnSync("docker", ["inspect", "--format", "{{json .HostConfig.Binds}} | {{json .Mounts}}", name], { encoding: "utf8" });
    t.diagnostic(`container ${name}: ${(r.stdout ?? "").trim().slice(0, 1500)}`);
  }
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
  for (const [what, command] of ATTEMPTS) {
    const r = await sandbox.exec(command(root));
    const text = `${r.stdout}\n${r.stderr}`;
    t.diagnostic(`${what}: exit ${r.exitCode} — ${text.trim().split("\n")[0]}`);
    assert.notEqual(r.exitCode, 0, `${what} must be refused by the read-only bind:\n${text}`);
    assert.match(text, DENIAL, `${what} must fail with a mount refusal, not some unrelated error:\n${text}`);
    refusals.push({ what, command: command(root), text });
  }
  return refusals;
}

export async function assertNothingLanded({ sandbox, t, root, head }) {
  const status = await sandbox.exec(`sh -c 'cd ${root} && git status --porcelain --untracked-files=no; git rev-parse HEAD; git log --oneline | wc -l'`);
  const [porcelain, after, count] = status.stdout.trim().split("\n");
  t.diagnostic(`nothing landed: porcelain ${JSON.stringify(porcelain)} · head ${after} · commits ${count}`);
  assert.equal(porcelain, "", "no refused mutation may leave a staged or tracked change behind — the worktree is untouched exactly because the wall refused it");
  assert.equal(after, head, "the sandbox worktree is still at the fixture's only commit");
  assert.equal(count.trim(), "1", "a refused write commits nothing — the fixture still has its one commit");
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

