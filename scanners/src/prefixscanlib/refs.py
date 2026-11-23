import posixpath
import re

JS_SUFFIXES = (".mjs", ".js", ".cjs", ".ts", ".mts", ".tsx", ".jsx")
SH_SUFFIXES = (".sh", ".bash", ".bats", "")
BLANK = r"[^\S\n]"
SPEC = re.compile(r"((?:from|import|require)" + BLANK + r"*\(?" + BLANK + r"*)([\"'])(\.\.?/[^\"'\n]*)\2")
SOURCE = re.compile(r"^(" + BLANK + r"*(?:source|\.)" + BLANK + r"+)([\"']?)(\.\.?/[^\"'\s]+)\2", re.M)
JOIN = re.compile(r"((?:join|resolve)\(" + BLANK + r"*(?:import\.meta\.dirname|__dirname))((?:" + BLANK + r"*,"
                  + BLANK + r"*(?:\"[^\"\n]*\"|'[^'\n]*'))+)(" + BLANK + r"*\))")
SEGMENT = re.compile(r"\"([^\"\n]*)\"|'([^'\n]*)'")


def suffix_of(path):
    return posixpath.splitext(path)[1]


def retarget(old_dir, new_dir, rel, mapping):
    target = posixpath.normpath(posixpath.join(old_dir, rel))
    return posixpath.relpath(mapping.get(target, target), new_dir or ".")


def spec_text(original, relative):
    shown = relative if relative.startswith(".") else "./" + relative
    if original.endswith("/"):
        shown += "/"
    return original if posixpath.normpath(shown) == posixpath.normpath(original) else shown


def line_of(text, offset):
    return text.count("\n", 0, offset) + 1


def sub_tracked(pattern, text, handled, build):
    def swap(match):
        handled.add(line_of(text, match.start()))
        return build(match)

    return pattern.sub(swap, text)


def rewrite_specs(pattern, text, ctx, handled):
    old_dir, new_dir, mapping = ctx

    def build(m):
        return f"{m.group(1)}{m.group(2)}{spec_text(m.group(3), retarget(old_dir, new_dir, m.group(3), mapping))}{m.group(2)}"

    return sub_tracked(pattern, text, handled, build)


def rewrite_joins(text, ctx, handled):
    old_dir, new_dir, mapping = ctx

    def build(m):
        segments = [a if a is not None else b for a, b in SEGMENT.findall(m.group(2))]
        rel = retarget(old_dir, new_dir, "/".join(segments), mapping)
        if posixpath.normpath("/".join(segments)) == posixpath.normpath(rel):
            return m.group(0)
        return m.group(1) + "".join(f', "{part}"' for part in rel.split("/")) + m.group(3)

    return sub_tracked(JOIN, text, handled, build)


def rewrite_paths(text, mapping, handled):
    for old in sorted(mapping, key=len, reverse=True):
        pattern = re.compile(r"(?<![\w./-])" + re.escape(old) + r"(?![\w-])")
        text = sub_tracked(pattern, text, handled, lambda m, new=mapping[old]: new)
    return text


def rewrite_text(text, old_rel, new_rel, mapping):
    handled = set()
    ctx = (posixpath.dirname(old_rel), posixpath.dirname(new_rel), mapping)
    suffix = suffix_of(old_rel)
    if suffix in JS_SUFFIXES:
        text = rewrite_joins(rewrite_specs(SPEC, text, ctx, handled), ctx, handled)
    if suffix in SH_SUFFIXES:
        text = rewrite_specs(SOURCE, text, ctx, handled)
    return rewrite_paths(text, mapping, handled), handled


def leftover(text, handled, needle):
    return [(n, line.strip()) for n, line in enumerate(text.split("\n"), 1) if n not in handled and needle.search(line)]


def needle_for(mapping):
    names = sorted({posixpath.basename(path) for path in mapping}, key=len, reverse=True)
    return re.compile(r"(?<![\w-])(?:" + "|".join(re.escape(n) for n in names) + r")(?![\w-])")
