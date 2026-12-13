"""Resolution of a `source` path token to a module name."""

import re

from .lex import strip_quotes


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


def resolve_source(token, rel_to_module):
    """Resolve a `source` path token to a module name, or None.

    Strips surrounding quotes, removes ${VAR}/$VAR segments (both the
    `$SCRIPT_DIR/lib/b.sh` and `$PROVIDERKEYS_DIR/envcheck.sh` shapes), then
    suffix-matches the remainder against the known module paths. Only a
    UNIQUE resolution edges — ambiguity is never guessed."""
    assert isinstance(token, str), f"resolve_source reads one 'source' line's token out of a module and was handed {token!r} of type {type(token).__name__} — stripping quotes from a token that is not text raises inside the regex instead of answering None for a line that names no module"
    c = strip_quotes(token.strip())
    c = re.sub(r"\$\{[^}]*\}", "", c)
    c = re.sub(r"\$[A-Za-z_][A-Za-z0-9_]*", "", c)
    c = c.strip().lstrip("/")
    out = None if source_token_unresolvable(c) else unique_source_hit(c, rel_to_module)
    assert out is None or out in set(rel_to_module.values()), f"resolve_source answers a module the walk found or None for the token {token!r}, and it answered {out!r}, which is no module among the {len(rel_to_module)} paths — an ambiguous or invented name would edge to a module that does not exist"
    return out
