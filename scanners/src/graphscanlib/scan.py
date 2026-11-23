"""The universe walk, function ownership, and the top-level scan."""

from .edges import scan_edges, scan_metrics
from .lex import FUNC_DEF_RE, die, strip_lines
from .scc import find_cycles


def scan_modules(root):
    """Directory walk and the single I/O pass over the universe: each module
    file is read exactly once here and indexed (loc + stripped lines); the
    analysis steps below never touch the filesystem."""
    bindir = root / "bin"
    if not bindir.is_dir():
        die(f"no bin/ directory under {root} — the universe is bin/**/*.sh")
    rel_to_module = {}
    modules = {}
    for p in sorted(bindir.rglob("*.sh")):
        rel = p.relative_to(root).as_posix()
        name = p.stem
        if name in modules:
            die(
                f"module name '{name}' is ambiguous — {modules[name]['path']} and {rel} "
                "share a basename; module identity must be unique"
            )
        text = p.read_text()
        modules[name] = {
            "path": rel,
            "loc": len(text.splitlines()),
            "stripped": strip_lines(text),
        }
        rel_to_module[rel] = name
    return modules, rel_to_module


def scan_functions(modules):
    owners = {}
    for name, meta in modules.items():
        meta["function_names"] = []
        for lineno, line in meta["stripped"]:
            m = FUNC_DEF_RE.match(line)
            if not m:
                continue
            fn = m.group(1)
            if fn in owners:
                other_name, other_path, other_line = owners[fn]
                die(
                    f"function '{fn}' is defined in both {other_path}:{other_line} and "
                    f"{meta['path']}:{lineno} — loud failure, never guess (name-collision)"
                )
            owners[fn] = (name, meta["path"], lineno)
            meta["function_names"].append(fn)
    return owners


def scan(root):
    root = root.resolve()
    modules, rel_to_module = scan_modules(root)
    owners = scan_functions(modules)
    edges = scan_edges(modules, owners, rel_to_module)
    scan_metrics(modules, edges)
    return {
        "modules": {name: modules[name] for name in sorted(modules)},
        "edges": [list(e) for e in edges],
        "cycles": find_cycles(edges),
    }
