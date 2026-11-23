import io
import subprocess
import tarfile
import tempfile
from pathlib import Path


def git(root, *args):
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)


def merge_base(root, ref):
    r = git(root, "merge-base", ref, "HEAD")
    out = r.stdout.strip()
    return out if r.returncode == 0 and out else None


def show(root, rev, path):
    r = git(root, "show", f"{rev}:{path}")
    return r.stdout if r.returncode == 0 else None


def export_paths(root, rev, paths):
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
    return dest


def renames(root, base):
    r = git(root, "diff", "-M", "--name-status", base, "HEAD", "--", "bin")
    out = {}
    for line in r.stdout.splitlines():
        parts = line.split("\t")
        if parts[0].startswith("R") and len(parts) == 3 and parts[1].endswith(".sh") and parts[2].endswith(".sh"):
            out[Path(parts[2]).stem] = Path(parts[1]).stem
    return out
