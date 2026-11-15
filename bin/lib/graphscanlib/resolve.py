"""Resolution of a `source` path token to a module name."""

import re

from .lex import strip_quotes


def source_token_unresolvable(c):
    return not c or "$" in c or "*" in c or "{" in c


def unique_source_hit(c, rel_to_module):
    hits = [m for rel, m in sorted(rel_to_module.items()) if rel == c or rel.endswith("/" + c)]
    return hits[0] if len(hits) == 1 else None


def resolve_source(token, rel_to_module):
    """Resolve a `source` path token to a module name, or None.

    Strips surrounding quotes, removes ${VAR}/$VAR segments (both the
    `$SCRIPT_DIR/lib/b.sh` and `$PROVIDERKEYS_DIR/envcheck.sh` shapes), then
    suffix-matches the remainder against the known module paths. Only a
    UNIQUE resolution edges — ambiguity is never guessed."""
    c = strip_quotes(token.strip())
    c = re.sub(r"\$\{[^}]*\}", "", c)
    c = re.sub(r"\$[A-Za-z_][A-Za-z0-9_]*", "", c)
    c = c.strip().lstrip("/")
    if source_token_unresolvable(c):
        return None
    return unique_source_hit(c, rel_to_module)
