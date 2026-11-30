"""The census walk and its exclusions.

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
from pathlib import Path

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


def is_source(name):
    return Path(name).suffix in JS_SUFFIXES or name.endswith((".sh", ".py"))


def dir_sources(rel_dir, filenames):
    prefix = "" if rel_dir == "." else f"{rel_dir}/"
    return [f"{prefix}{name}" for name in sorted(filenames) if is_source(name)]


def source_files(root):
    out = []
    for dirpath, dirnames, filenames in os.walk(root):
        rel_dir = Path(dirpath).relative_to(root).as_posix()
        dirnames[:] = sorted(name for name in dirnames if not skip_entry(rel_dir, name))
        out.extend(dir_sources(rel_dir, filenames))
    return out


def scan_file(root, rel):
    text = (root / rel).read_text(errors="strict")
    suffix = Path(rel).suffix
    if suffix in JS_SUFFIXES:
        return js_functions(rel, text)
    if suffix == ".sh":
        return bash_functions(rel, text)
    return python_functions(rel, text)


def census(root):
    files = source_files(root)
    functions = []
    for rel in files:
        functions.extend(scan_file(root, rel))
    functions.sort(key=lambda f: (-f["ccn"], -f["lines"], f["path"], f["line"]))
    return functions, files
