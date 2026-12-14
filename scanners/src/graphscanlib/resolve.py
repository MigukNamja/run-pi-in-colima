"""Resolution of a `source` path token to a module name."""

import posixpath
import re

from .lex import strip_quotes

ASSIGN_RE = re.compile(r'^([A-Za-z_][A-Za-z0-9_]*)="\$\(cd "(.*)" && pwd\)"$')
LEADING_VAR_RE = re.compile(r"^(?:\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*))(/.*)?$")
SELF_DIRNAME = '$(dirname "${BASH_SOURCE[0]}")'
BASH_SELF = "${BASH_SOURCE[0]%/*}"


def source_token_unresolvable(c):
    assert isinstance(c, str), f"the unresolvable test reads the cleaned path token and got {c!r} of type {type(c).__name__} — a token that is not text would test '$' inside it against integers and answer for a path that was never a path"
    verdict = not c or "$" in c or "*" in c or "{" in c
    assert isinstance(verdict, bool), f"the unresolvable test answers yes or no for the token {c!r} and returned {verdict!r} of type {type(verdict).__name__} — a truthy non-bool drops a real source line, and a falsy one edges a token that names no module"
    return verdict


def unique_source_hit(c, rel_to_module):
    assert isinstance(rel_to_module, dict), f"the source hit is looked up in the path-to-module map the walk built and got {type(rel_to_module).__name__} — iterating anything else yields no (path, module) pairs, so the hit resolves to a path instead of a module"
    hits = [m for rel, m in sorted(rel_to_module.items()) if rel == c or rel.endswith("/" + c)]
    out = hits[0] if len(hits) == 1 else None
    assert out is None or out in set(rel_to_module.values()), f"a source hit names a module the walk found, and {c!r} resolved to {out!r}, which is no module among the {len(rel_to_module)} paths — the graph would carry an edge to a module that does not exist"
    return out


def assigned_dir(mod_dir, inner):
    """The directory one `$(cd "…" && pwd)` body denotes, or None when no
    shape proves it. Two shapes are read, both anchored at the module's own
    directory: `$(dirname "${BASH_SOURCE[0]}")` is that directory, and
    `${BASH_SOURCE[0]%/*}/SUB` is SUB below it."""
    assert isinstance(mod_dir, str) and isinstance(inner, str), f"a directory is proved from the assignment body and the module that writes it, and got {inner!r} against {mod_dir!r} — a body that is not text proves no directory"
    if inner == SELF_DIRNAME:
        assert mod_dir, f"the module's own directory proved by {inner!r} is {mod_dir!r}, which is no directory for assignment_dirs to anchor a token at"
        return mod_dir
    if inner.startswith(BASH_SELF) and inner[len(BASH_SELF):].startswith("/"):
        sub = posixpath.normpath(posixpath.join(mod_dir, inner[len(BASH_SELF):].lstrip("/")))
        assert sub and isinstance(sub, str), f"the body {inner!r} joined against the module directory {mod_dir!r} proved the directory {sub!r}, which names no path below it"
        anchor = posixpath.normpath(mod_dir)
        assert anchor == "." or posixpath.normpath(sub) == anchor or posixpath.normpath(sub).startswith(anchor + "/"), f"the proved directory is anchored at the directory of the module that writes the assignment, and the body {inner!r} proved {sub!r} beside {mod_dir!r}, which is neither that directory nor below it — an escaping proof hangs a graph edge on a module the walk never found"
        return sub
    return None


def assignment_dirs(mod_dir, stripped):
    """{VAR: {"dir": …, "line": …}} that one module's own assignments prove.

    A variable assigned two different directories is dropped — a conflict
    proves nothing. Any other assignment shape proves nothing either, so a
    variable that points somewhere else — `bin/report.sh`'s REPORTLIB_DIR, a
    level down — is never joined against the sourcing file's own directory."""
    assert isinstance(mod_dir, str), f"the assignment walk proves a directory against the module that writes it and got {mod_dir!r} of type {type(mod_dir).__name__} — a base that is not text would join into a path no module has"
    assert all(isinstance(line, str) for _, line in stripped), f"the assignment walk reads the sourcing module's stripped lines and got a line of type {next((type(line).__name__ for _, line in stripped if not isinstance(line, str)), 'ok')} — an assignment that is not text proves no variable and must be read as none"
    found, conflicted = {}, set()
    for lineno, line in stripped:
        m = ASSIGN_RE.match(line)
        if not m:
            continue
        name, d = m.group(1), assigned_dir(mod_dir, m.group(2))
        if d is None:
            continue
        if name in found and found[name]["dir"] != d:
            conflicted.add(name)
        found[name] = {"dir": d, "line": lineno}
    for name in sorted(conflicted):
        del found[name]
    assert all(v["dir"] for v in found.values()), f"every variable assignment_dirs reports names a non-empty directory derived from {mod_dir!r}, and {found} is not — an empty base would join a relative token into a path the resolver cannot match"
    return found


def expanded_token(token, var_dirs, before=None):
    """The token with a leading $VAR joined against that variable's proven
    directory, or None when the token carries no such variable. A variable
    assigned at or after line `before` is not yet set when the line runs, so
    it proves nothing for that line."""
    assert isinstance(var_dirs, dict), f"a leading $VAR is expanded against the sourcing module's proven assignments and got {type(var_dirs).__name__} — without that map nothing is proven, and every token would fall back to the strip rule"
    c = strip_quotes(token.strip())
    m = LEADING_VAR_RE.match(c)
    if not m:
        return None
    name = m.group(1) or m.group(2)
    rest = m.group(3)
    entry = var_dirs.get(name)
    if entry is None or not rest or not rest.startswith("/"):
        return None
    if before is not None and entry["line"] >= before:
        return None
    out = posixpath.normpath(posixpath.join(entry["dir"], rest.lstrip("/")))
    assert out and isinstance(out, str), f"expanding {token!r} against the proven directory for ${name} and the remainder {rest!r} produced {out!r}, which names no path — an empty join would edge the token to the module map's root"
    return out


def resolve_source(token, rel_to_module, var_dirs=None, before=None):
    """Resolve a `source` path token to a module name, or None.

    Strips surrounding quotes, removes ${VAR}/$VAR segments (both the
    `$SCRIPT_DIR/lib/b.sh` and `$PROVIDERKEYS_DIR/envcheck.sh` shapes), then
    suffix-matches the remainder against the known module paths. A token whose
    leading variable the sourcing module's assignment proves is expanded and
    joined against that variable's directory instead, so a `$VAR/../x.sh`
    token reaches its target rather than going unseen. Only a UNIQUE
    resolution edges — ambiguity is never guessed. `before` is the sourcing
    line's number, so a variable assigned after it proves nothing."""
    assert isinstance(token, str), f"resolve_source reads one 'source' line's token out of a module and was handed {token!r} of type {type(token).__name__} — stripping quotes from a token that is not text raises inside the regex instead of answering None for a line that names no module"
    assert isinstance(rel_to_module, dict), f"resolve_source matches a cleaned path against the walk's path-to-module map and got {type(rel_to_module).__name__} — matching against anything else answers None for every token and every source edge goes unseen"
    c = expanded_token(token, var_dirs if var_dirs else {}, before)
    if c is None:
        c = strip_quotes(token.strip())
        c = re.sub(r"\$\{[^}]*\}", "", c)
        c = re.sub(r"\$[A-Za-z_][A-Za-z0-9_]*", "", c)
        c = c.strip().lstrip("/")
    out = None if source_token_unresolvable(c) else unique_source_hit(c, rel_to_module)
    assert out is None or out in set(rel_to_module.values()), f"resolve_source answers a module the walk found or None for the token {token!r}, and it answered {out!r}, which is no module among the {len(rel_to_module)} paths — an ambiguous or invented name would edge to a module that does not exist"
    return out
