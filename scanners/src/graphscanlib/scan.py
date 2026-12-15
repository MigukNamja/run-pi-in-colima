"""The universe walk, function ownership, and the top-level scan."""

from .edges import scan_edges, scan_metrics
from .lex import FUNC_DEF_RE, raise_graph_fault, strip_lines
from .scc import find_cycles


def scan_modules(root):
    """Directory walk and the single I/O pass over the universe: each module
    file is read exactly once here and indexed (loc + stripped lines); the
    analysis steps below never touch the filesystem."""
    bindir = root / "bin"
    if not bindir.is_dir():
        raise_graph_fault(f"no bin/ directory under {root} — the universe is bin/**/*.sh")
    rel_to_module = {}
    modules = {}
    for p in sorted(bindir.rglob("*.sh")):
        rel = p.relative_to(root).as_posix()
        name = p.stem
        if name in modules:
            raise_graph_fault(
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
    assert all(meta["path"].startswith("bin/") for meta in modules.values()), f"the universe is bin/**/*.sh, and the {len(modules)} modules the walk of {bindir} read include {[meta['path'] for meta in modules.values() if not meta['path'].startswith('bin/')]} — a module outside bin/ would put the echelon rules on a file the gate does not own"
    assert len(modules) == len(rel_to_module), f"the walk of {bindir} found {len(rel_to_module)} module files and indexed {len(modules)} modules by basename — a module missing from the path map cannot be reached by a 'source' line, and its edges go unreported"
    return modules, rel_to_module


def scan_functions(modules):
    assert isinstance(modules, dict), f"scan_functions indexes the definitions of every scanned module and got {type(modules).__name__} where the {len(modules)} modules live — with anything else here no definition is found and every module reports zero functions"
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
                raise_graph_fault(
                    f"function '{fn}' is defined in both {other_path}:{other_line} and "
                    f"{meta['path']}:{lineno} — loud failure, never guess (name-collision)"
                )
            owners[fn] = (name, meta["path"], lineno)
            meta["function_names"].append(fn)
    assert len(owners) == sum(len(meta["function_names"]) for meta in modules.values()), f"the {sum(len(meta['function_names']) for meta in modules.values())} definitions scan_functions found across the {len(modules)} modules are each owned exactly once, and it indexed {len(owners)} — a definition dropped from the index loses every call edge to it"
    return owners


def scan(root):
    root = root.resolve()
    modules, rel_to_module = scan_modules(root)
    owners = scan_functions(modules)
    edges = scan_edges(modules, owners, rel_to_module)
    scan_metrics(modules, edges)
    result = {
        "modules": {name: modules[name] for name in sorted(modules)},
        "edges": [list(e) for e in edges],
        "cycles": find_cycles(edges),
    }
    assert all(len(cycle) > 1 for cycle in result["cycles"]), f"every cycle the scan reports holds more than one module, and {[cycle for cycle in result['cycles'] if len(cycle) <= 1]} does not — a one-module cycle is a self-edge, which the scan never reports and the baseline would refuse the graph over"
    assert len(result["cycles"]) <= len(result["modules"]), f"the scan reports one cycle per strongly-connected group of {root}'s {len(result['modules'])} modules, and it reported {len(result['cycles'])} — a module counted in two cycles would be refused twice by the baseline writer"
    return result
