"""The census walk and its exclusions.

In a git work tree whose root is the scan root, a directory holding no tracked
or unignored file is also skipped; a plain directory scans by the list below.

EXCLUSIONS, pinned in scanners/test/ccnscan/census.test.mjs:
  .ai/ (the Cezar sandbox state: its nested worktrees are whole repo copies) ·
  node_modules/ · tmp/ · coverage/ · .git/ · .scratch/ · dist/ ·
  .venv/ · __pycache__/ · harness/fixtures/ ·
  .sandcastle/ (provisioned output — it carries rendered copies of
  afk-run/src, herdr/src, credential-proxy/src, vmguard/src and tui-run/src,
  byte-identical to their sources and refused on drift by
  guards/servicefolder.test.mjs; editing one is never the fix, so counting one
  would double-count the tree).
"""

import os
import subprocess
from pathlib import Path, PurePosixPath

from ccnscanlib.jsfun import js_functions
from ccnscanlib.bashdef import bash_functions
from ccnscanlib.pyscan import python_functions

CCN_CEILING = 10
LINES_CEILING = 75
JS_SUFFIXES = (".mjs", ".cjs", ".js", ".ts", ".mts")
SKIP_DIR_NAMES = frozenset(
    {
        ".git",
        "node_modules",
        "tmp",
        "coverage",
        ".scratch",
        ".ai",
        ".sandcastle",
        "dist",
        ".venv",
        "__pycache__",
        ".repowise",
        ".repowise-workspace",
    }
)
SKIP_PREFIXES = ("harness/fixtures",)


def skip_entry(rel_dir, name):
    if name in SKIP_DIR_NAMES:
        return True
    rel = name if rel_dir in ("", ".") else f"{rel_dir}/{name}"
    return any(rel == prefix or rel.startswith(prefix + "/") for prefix in SKIP_PREFIXES)


def git_toplevel_is(root):
    done = subprocess.run(["git", "-C", str(root), "rev-parse", "--show-toplevel"], capture_output=True, text=True, check=False)
    return done.returncode == 0 and os.path.realpath(done.stdout.strip()) == os.path.realpath(root)


def tracked_dirs(root):
    if not git_toplevel_is(root):
        return None
    done = subprocess.run(["git", "-C", str(root), "ls-files", "-z", "--cached", "--others", "--exclude-standard"], capture_output=True, check=False)
    if done.returncode != 0:
        return None
    dirs = {""}
    for path in done.stdout.decode("utf-8", "replace").split("\0"):
        dirs.update("/".join(parent.parts) for parent in PurePosixPath(path).parents if parent.parts)
    return dirs


def walk_skip(root):
    dirs = tracked_dirs(root)

    def skip(rel_dir, name):
        if skip_entry(rel_dir, name):
            return True
        rel = name if rel_dir in ("", ".") else f"{rel_dir}/{name}"
        return dirs is not None and rel not in dirs

    return skip


def is_source(name):
    return Path(name).suffix in JS_SUFFIXES or name.endswith((".sh", ".py"))


def dir_sources(rel_dir, filenames):
    prefix = "" if rel_dir == "." else f"{rel_dir}/"
    return [f"{prefix}{name}" for name in sorted(filenames) if is_source(name)]


def source_files(root):
    out = []
    skip = walk_skip(root)
    for dirpath, dirnames, filenames in os.walk(root):
        rel_dir = Path(dirpath).relative_to(root).as_posix()
        dirnames[:] = sorted(name for name in dirnames if not skip(rel_dir, name))
        out.extend(dir_sources(rel_dir, filenames))
    return out


def scan_file_text(rel, text):
    suffix = Path(rel).suffix
    if suffix in JS_SUFFIXES:
        return js_functions(rel, text)
    if suffix == ".sh":
        return bash_functions(rel, text)
    return python_functions(rel, text)


def scan_file(root, rel):
    return scan_file_text(rel, (root / rel).read_text(errors="strict"))


def census(root):
    files = source_files(root)
    functions = []
    for rel in files:
        functions.extend(scan_file(root, rel))
    functions.sort(key=lambda f: (-f["ccn"], -f["lines"], f["path"], f["line"]))
    return functions, files
