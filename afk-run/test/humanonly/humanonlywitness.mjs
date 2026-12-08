/**
 * Seam: what the daemon and the container say about a mount, kept beside the
 * mutation seam so each file stays under the ceiling (#657) and each answers one
 * question. `assertReadOnlyMounts` reads the container's own mount table;
 * `rawBindProbe` asks the daemon directly whether it can serve a path at all;
 * `diagnoseLiveSandbox` dumps the request and the result when a mount is missing,
 * because "never requested" and "requested and dropped" read differently.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const READ_ONLY = /(^|,)ro(,|$)/;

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
    timeout: spawnBackstopMs(),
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

export function sandboxIdentity({ sandbox, root }) {
  return sandbox.exec(
    `sh -c 'id; stat -c "%u:%g %n" ${root} ${root}/.git; cat ${root}/.git; git -c safe.directory=${root} -C ${root} rev-parse --absolute-git-dir 2>&1'`,
  );
}
