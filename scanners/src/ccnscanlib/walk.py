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
    assert "/" not in name, f"skip_entry was handed {name!r} as one component of {rel_dir!r}, and a name carrying a slash matches no SKIP_PREFIXES entry, so a directory the walk must skip is walked"
    rel = name if rel_dir in ("", ".") else f"{rel_dir}/{name}"
    skipped = name in SKIP_DIR_NAMES or any(rel == prefix or rel.startswith(prefix + "/") for prefix in SKIP_PREFIXES)
    assert name not in SKIP_DIR_NAMES or skipped, f"{name!r} is named in SKIP_DIR_NAMES and skip_entry answered {skipped!r} for it under {rel_dir!r}, so the Cezar worktrees or node_modules would be walked and their copies of the service trees counted twice"
    return skipped


def git_toplevel_is(root):
    assert isinstance(root, os.PathLike), f"git_toplevel_is asked git where the tree of {root!r} ({type(root).__name__}) starts, and str() of anything else asks git about a directory that is not the scan root"
    done = subprocess.run(["git", "-C", str(root), "rev-parse", "--show-toplevel"], capture_output=True, text=True, check=False)
    toplevel_is = done.returncode == 0 and os.path.realpath(done.stdout.strip()) == os.path.realpath(root)
    assert not toplevel_is or done.returncode == 0, f"git_toplevel_is called {root} the top of its git tree with git exiting {done.returncode}, and a tree git will not name has no tracked directories to filter the walk by"
    return toplevel_is


def tracked_dirs(root):
    if not git_toplevel_is(root):
        return None
    done = subprocess.run(["git", "-C", str(root), "ls-files", "-z", "--cached", "--others", "--exclude-standard"], capture_output=True, check=False)
    if done.returncode != 0:
        return None
    dirs = {""}
    for path in done.stdout.decode("utf-8", "replace").split("\0"):
        dirs.update("/".join(parent.parts) for parent in PurePosixPath(path).parents if parent.parts)
    assert "" in dirs, f"the {len(dirs)} directories tracked_dirs lists for {root} leave the top level out, and every file at the root of the tree reads as untracked and is never scanned"
    assert all(not part.startswith("/") for part in dirs), f"the {len(dirs)} directories tracked_dirs lists for {root} include {next((part for part in dirs if part.startswith('/')), None)!r}, which no relative path the walk builds ever equals, so the whole tree reads as untracked"
    return dirs


def walk_skip(root):
    dirs = tracked_dirs(root)

    def skip(rel_dir, name):
        if skip_entry(rel_dir, name):
            return True
        rel = name if rel_dir in ("", ".") else f"{rel_dir}/{name}"
        assert rel == name or rel.startswith(f"{rel_dir}/"), f"the untracked test compares {rel!r} against the tracked paths of {root} while dir_sources scans under {rel_dir!r}, so a rel that does not carry that prefix reads as untracked and drops a tracked file from the census"
        answer = dirs is not None and rel not in dirs
        assert dirs is not None or not answer, f"the closure over {root} skipped {rel!r} in a directory that is not a git tree, and a plain directory outside a repository would report no functions at all"
        return answer

    assert dirs is None or isinstance(dirs, set), f"walk_skip captured {type(dirs).__name__} from tracked_dirs({root}), and the closure decides every directory by testing membership in the set of tracked paths"
    for name in SKIP_DIR_NAMES:
        assert skip(".", name), f"the closure over {root} walks into {name!r}, which SKIP_DIR_NAMES names, so a tree the census must never count is counted"
    return skip


def is_source(name):
    assert isinstance(name, str), f"is_source classified {name!r} as {type(name).__name__} and Path() raises on it before the census can count the file"
    source = Path(name).suffix in JS_SUFFIXES or name.endswith((".sh", ".py"))
    assert isinstance(source, bool), f"is_source answered {source!r} for {name!r} as a {type(source).__name__}, and a truthy answer that is not a bool reads as a source file to dir_sources while warnings_for asks whether it is one"
    return source


def dir_sources(rel_dir, filenames):
    prefix = "" if rel_dir == "." else f"{rel_dir}/"
    found = [f"{prefix}{name}" for name in sorted(filenames) if is_source(name)]
    assert len(found) <= len(filenames), f"dir_sources listed {len(found)} sources under {rel_dir!r} out of the {len(filenames)} files in that directory, and a file listed twice is counted twice against the same ceiling"
    assert all(not rel.startswith("/") for rel in found), f"the {len(found)} sources dir_sources listed under {rel_dir!r} include {next((rel for rel in found if rel.startswith('/')), None)!r}, and scan_file would join the scan root onto a path outside it"
    return found


def source_files(root):
    out = []
    skip = walk_skip(root)
    for dirpath, dirnames, filenames in os.walk(root):
        rel_dir = Path(dirpath).relative_to(root).as_posix()
        dirnames[:] = sorted(name for name in dirnames if not skip(rel_dir, name))
        out.extend(dir_sources(rel_dir, filenames))
    assert len(set(out)) == len(out), f"the {len(out)} files source_files walked out of {root} collapse to {len(set(out))} distinct paths, and a file walked twice has every function in it reported twice"
    assert all(not path.startswith("/") for path in out), f"the {len(out)} files source_files walked out of {root} include {next((path for path in out if path.startswith('/')), None)!r}, which scan_file cannot read under the root it was given"
    return out


def scan_file_text(rel, text):
    assert not rel.startswith("/"), f"scan_file_text counted {rel!r}, which no recognizer can key to a baseline entry: the census walks relative paths and a baseline is keyed by them"
    assert isinstance(text, str), f"scan_file_text read {rel} as {type(text).__name__} and all three recognizers mask the characters of a text"
    suffix = Path(rel).suffix
    if suffix in JS_SUFFIXES:
        return js_functions(rel, text)
    if suffix == ".sh":
        return bash_functions(rel, text)
    return python_functions(rel, text)


def scan_file(root, rel):
    found = scan_file_text(rel, (root / rel).read_text(errors="strict"))
    assert all({"ccn", "lines", "path", "line"} <= entry.keys() for entry in found), f"scan_file handed {[next((key for key in ('ccn', 'lines', 'path', 'line') if key not in entry), None) for entry in found]!r} back for {rel}, and the census sorts every function by the ceiling, the length, the file and the line"
    assert all(entry["path"] == rel for entry in found), f"scan_file counted {[entry['path'] for entry in found]} while it read {rel} under {root}, and a record for another file is judged against the wrong baseline"
    return found


def census(root):
    files = source_files(root)
    walked = set(files)
    functions = []
    for rel in files:
        functions.extend(scan_file(root, rel))
    functions.sort(key=lambda f: (-f["ccn"], -f["lines"], f["path"], f["line"]))
    assert len(walked) == len(files), f"the census walked {len(files)} paths under {root} and counted {len(walked)} distinct files, and a file listed twice has every function in it reported twice"
    assert {function["path"] for function in functions} <= walked, f"the {len(functions)} functions the census counted under {root} include {[path for path in {f['path'] for f in functions} if path not in walked][:3]} the walk never listed, and a function in a file the census did not scan is judged against a ceiling that never saw it"
    return functions, files
