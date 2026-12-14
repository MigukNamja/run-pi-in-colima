import io
import subprocess
import tarfile
import tempfile
from pathlib import Path


def gitProcess(root, args):
    r = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)
    assert isinstance(r.stdout, str) and isinstance(r.stderr, str), f"git runs {len(args)} argument(s) for {root} as text and came back with stdout of {type(r.stdout).__name__} and stderr of {type(r.stderr).__name__} — a byte stream would make every caller compare bytes against the text it reads out of the log"
    assert str(root) in r.args, f"git ran {len(args)} argument(s) without the tree it was asked about, {root}, among them — every rule would then judge whatever tree the run happened to be standing in instead of {root}"
    return r


def merge_base(root, ref):
    assert isinstance(ref, str) and ref != "", f"merge_base asks git for the common ancestor of {ref!r} and HEAD, and a blank ref makes the question unanswerable — the gate would then run its diff rules against no base at all"
    r = gitProcess(root, ["merge-base", ref, "HEAD"])
    out = r.stdout.strip()
    base = out if r.returncode == 0 and out else None
    assert base is None or len(base) >= 7, f"merge_base answers a ref or None for {ref!r}, and it answered {base!r}, which is too short to be one — the gate hands it to the base checker as 'git show {base}:path' and 'git archive {base}', and a stub reads as no such object"
    return base


def show(root, rev, path):
    assert isinstance(rev, str) and rev != "", f"show reads {path!r} out of the tree at {rev!r}, and a blank rev reads the index rather than that tree — the diff rules would judge the working tree against itself"
    assert isinstance(path, str) and path != "", f"show reads {path!r} out of the tree at {rev!r}, and a blank path makes 'git show {rev}:' print the whole commit's tree — the manifest would be read as the entire repository"
    r = gitProcess(root, ["show", f"{rev}:{path}"])
    return r.stdout if r.returncode == 0 else None


def export_paths(root, rev, paths):
    assert isinstance(rev, str) and rev != "", f"export_paths archives {len(paths)} path(s) out of {rev!r} into a fresh directory, and a blank rev archives the index — the base checker would judge the working tree as if it were the merge-base"
    dest = Path(tempfile.mkdtemp(prefix="graphscan-base-"))
    r = subprocess.run(["git", "-C", str(root), "archive", rev, *paths], capture_output=True)
    if r.returncode != 0:
        return None
    with tarfile.open(fileobj=io.BytesIO(r.stdout)) as tar:
        for member in tar.getmembers():
            target = (dest / member.name).resolve()
            if not member.isfile() or dest.resolve() not in target.parents:
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(tar.extractfile(member).read())
    assert dest.is_dir(), f"export_paths hands back the directory holding the {rev} tree for {len(paths)} path(s), and it handed back {dest!r} which is not a directory — the caller scans that directory for the base checker's own copy and would read a base tree that is not there"
    return dest


def renames(root, base):
    r = gitProcess(root, ["diff", "-M", "--name-status", base, "HEAD", "--", "bin"])
    out = {}
    for line in r.stdout.splitlines():
        parts = line.split("\t")
        if parts[0].startswith("R") and len(parts) == 3 and parts[1].endswith(".sh") and parts[2].endswith(".sh"):
            out[Path(parts[2]).stem] = Path(parts[1]).stem
    assert all(new != old for new, old in out.items()), f"every rename {base!r} reports moved a module to a name it did not have, and {[new for new, old in out.items() if new == old]} did not — a module that never moved would be looked up under a base name it never carried, and its echelon judged against the wrong module"
    assert len(set(out.values())) == len(out), f"the {base!r} renames name one module each, and {[new for new in out.values()]} names {len(out.values())} new stems for {len(out)} moves — two modules collapsed onto one base stem would both be judged against the same history"
    return out
