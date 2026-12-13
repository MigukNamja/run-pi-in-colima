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
    assert isinstance(path, str), f"the suffix decides which rewrites a file gets and {path!r} is a {type(path).__name__}, which has no suffix to read"
    suffix = posixpath.splitext(path)[1]
    assert suffix.startswith(".") or suffix == "", f"the {len(path)}-character path {path} splits to the suffix {suffix!r} and a suffix that is neither empty nor a dot-extension is not one of the sets this module rewrites by"
    return suffix


def retarget(old_dir, new_dir, rel, mapping):
    assert isinstance(mapping, dict), f"the reference {rel} is retargeted through the moves under {new_dir} and a {type(mapping).__name__} maps nothing to retarget through"
    target = posixpath.normpath(posixpath.join(old_dir, rel))
    rewritten = posixpath.relpath(mapping.get(target, target), new_dir or ".")
    assert not rewritten.startswith("/"), f"the reference {rel} in {old_dir} was rewritten to {rewritten!r} and an absolute target resolves outside the file that imports it"
    return rewritten


def spec_text(original, relative):
    assert isinstance(original, str), f"the import spec {relative!r} is rewritten in place in {original!r} and a {type(original).__name__} carries no spec to rewrite"
    shown = relative if relative.startswith(".") else "./" + relative
    if original.endswith("/"):
        shown += "/"
    rewritten = original if posixpath.normpath(shown) == posixpath.normpath(original) else shown
    assert not original.endswith("/") or rewritten.endswith("/"), f"the spec {original!r} names a directory and the import rewritten to {rewritten!r} would resolve to a module beside it instead of the directory's index"
    return rewritten


def line_of(text, offset):
    assert isinstance(text, str), f"the offset {offset} names a line of the file being rewritten and a {type(text).__name__} has no lines to count"
    line = text.count("\n", 0, offset) + 1
    assert line <= text.count("\n") + 1, f"the offset {offset} into the file names line {line} and the file holds {text.count(chr(10)) + 1} lines, so the report would point the human past the end of it"
    return line


def sub_tracked(pattern, text, handled, build):
    assert isinstance(text, str), f"every match the rewrite replaces is a line of {type(text).__name__} and the lines it touched are recorded against it"
    assert isinstance(handled, set), f"the {len(handled)} lines the rewrite already touched are recorded in a set so a line two patterns touch is reported once, and a {type(handled).__name__} records nothing"

    def swap(match):
        assert isinstance(match, re.Match), f"the rewrite replaces one match at a time and got {type(match).__name__} in its place"
        built = build(match)
        assert isinstance(built, str), f"the match for {match.group(0)!r} was replaced by {type(built).__name__} and the rewritten file would not be text"
        handled.add(line_of(text, match.start()))
        return built

    return pattern.sub(swap, text)


def rewrite_specs(pattern, text, ctx, handled):
    assert isinstance(handled, set), f"the lines the import rewrite touched are handed back to the caller in a set and a {type(handled).__name__} hands back none"
    assert isinstance(pattern, re.Pattern), f"the imports rewritten are the ones {getattr(pattern, 'pattern', pattern)!r} finds and a {type(pattern).__name__} finds no import to rewrite"
    old_dir, new_dir, mapping = ctx

    def build(m):
        assert isinstance(m.group(3), str), f"the import spec {m.group(0)!r} was matched by a pattern whose spec group is a {type(m.group(3)).__name__}, so the rewritten file would name no module"
        shown = spec_text(m.group(3), retarget(old_dir, new_dir, m.group(3), mapping))
        built = f"{m.group(1)}{m.group(2)}{shown}{m.group(2)}"
        assert built.startswith(m.group(1)) and built.endswith(m.group(2)), f"the import rebuilt as {built!r} lost the {m.group(1)!r} it was written under or the quote {m.group(2)!r} it closes with"
        return built

    return sub_tracked(pattern, text, handled, build)


def rewrite_joins(text, ctx, handled):
    assert isinstance(ctx, tuple) and len(ctx) == 3, f"the join rewrite unpacks the old directory, the new directory and the moves out of one context and got {ctx!r}"
    assert isinstance(handled, set), f"the join call the rewrite touched is recorded by its line so the leftover scan skips it and a {type(handled).__name__} records no line"
    old_dir, new_dir, mapping = ctx

    def build(m):
        segments = [a if a is not None else b for a, b in SEGMENT.findall(m.group(2))]
        assert all(isinstance(segment, str) for segment in segments), f"the join call {m.group(0)!r} was read as the {len(segments)} path segments {[segment for segment in segments if not isinstance(segment, str)]} and a segment that is not text joins into no path"
        rel = retarget(old_dir, new_dir, "/".join(segments), mapping)
        if posixpath.normpath("/".join(segments)) == posixpath.normpath(rel):
            return m.group(0)
        built = m.group(1) + "".join(f', "{part}"' for part in rel.split("/")) + m.group(3)
        assert built.startswith(m.group(1)), f"the join call rebuilt as {built!r} lost the {m.group(1)!r} it resolves against, so it would resolve beside the importing file instead of beside the moved one"
        return built

    return sub_tracked(JOIN, text, handled, build)


def rewrite_paths(text, mapping, handled):
    assert isinstance(mapping, dict), f"every path the rewrite replaces maps to the path it moved to and a {type(mapping).__name__} replaces nothing"
    assert isinstance(text, str), f"the {len(mapping)} moved paths are replaced where they stand in the file being rewritten and a {type(text).__name__} stands nowhere"
    for old in sorted(mapping, key=len, reverse=True):
        pattern = re.compile(r"(?<![\w./-])" + re.escape(old) + r"(?![\w-])")
        text = sub_tracked(pattern, text, handled, lambda m, new=mapping[old]: new)
    return text


def rewrite_text(text, old_rel, new_rel, mapping):
    assert isinstance(text, str), f"the references in {old_rel} are rewritten where they stand and a {type(text).__name__} holds no references"
    handled = set()
    ctx = (posixpath.dirname(old_rel), posixpath.dirname(new_rel), mapping)
    suffix = suffix_of(old_rel)
    if suffix in JS_SUFFIXES:
        text = rewrite_joins(rewrite_specs(SPEC, text, ctx, handled), ctx, handled)
    if suffix in SH_SUFFIXES:
        text = rewrite_specs(SOURCE, text, ctx, handled)
    rewritten = rewrite_paths(text, mapping, handled), handled
    assert len(rewritten) == 2, f"the caller unpacks the rewritten text and the lines it touched out of one result and got {len(rewritten)} of them for {old_rel}"
    return rewritten


def leftover(text, handled, needle):
    assert isinstance(handled, set), f"the lines the rewrite already touched are the ones the leftover scan skips and a {type(handled).__name__} skips none of them"
    assert isinstance(needle, re.Pattern), f"every line left over is one the scan still finds a moved name in and a {type(needle).__name__} finds none, so every line would read as clean"
    return [(n, line.strip()) for n, line in enumerate(text.split("\n"), 1) if n not in handled and needle.search(line)]


def needle_for(mapping):
    assert isinstance(mapping, dict), f"the leftover scan looks for the names the rewrite moved and a {type(mapping).__name__} names none of them"
    names = sorted({posixpath.basename(path) for path in mapping}, key=len, reverse=True)
    assert names, f"the leftover scan is built from the {len(mapping)} paths the rewrite moved and none of them carries a name, so the pattern would match every position of every line"
    return re.compile(r"(?<![\w-])(?:" + "|".join(re.escape(n) for n in names) + r")(?![\w-])")
