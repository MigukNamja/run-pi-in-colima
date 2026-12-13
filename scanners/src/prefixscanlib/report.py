import json
import shlex

from prefixscanlib.walk import entry_key


def fix_command(item):
    assert isinstance(item["files"], list), f"the move for the prefix {item['prefix']!r} joins the files it shares into one git mv and a {type(item['files']).__name__} joins into no command"
    target = entry_key(item)
    moved = " ".join(shlex.quote(f"{item['dir']}/{name}") for name in item["files"])
    assert moved, f"the git mv fix_command proposes for {target} assembled no source out of the names it was given, so the human would run a move that moves nothing"
    return f"mkdir -p {shlex.quote(target)} && git mv {moved} {shlex.quote(target)}/"


def view(item, baselined, derived):
    row = {
        "prefix": item["prefix"],
        "dir": item["dir"],
        "files": item["files"],
        "clash": item["clash"],
        "humanOnly": item["humanOnly"],
        "baselined": entry_key(item) in baselined,
        "followsSource": derived.get(entry_key(item), []),
    }
    assert all(isinstance(name, str) for name in row["files"]), f"the {len(row['files'])} names in the row for {row['prefix']} are the files the human moves and the JSON the run prints, and {[name for name in row['files'] if not isinstance(name, str)]} is not a file name"
    assert isinstance(row["followsSource"], list), f"the row for {row['prefix']} reports the generated copies under .sandcastle that follow it and a {type(row['followsSource']).__name__} reports none to the human"
    return row


def lines_for(item):
    prefix = item["prefix"]
    tags = [t for t, on in (("baselined", item["baselined"]), ("human-only, baselined permanently", item["humanOnly"])) if on]
    tag = f" [{'; '.join(tags)}]" if tags else ""
    if item["clash"]:
        head = f"name clash for prefix {prefix} in {item['dir']}: {item['clash']} already exists, no move proposed ({len(item['files'])} files){tag}"
        out = [head]
    else:
        out = [f"would move {len(item['files'])} files with prefix {prefix} to directory {prefix} (in {item['dir']}){tag}"]
        if not item["humanOnly"]:
            out.append(f"  fix: {fix_command(item)}")
    if item["followsSource"]:
        out.append(f"  .sandcastle copy follows its source ({len(item['followsSource'])} files)")
    assert out, f"lines_for renders the row for the prefix {prefix} and produced no line, so a violating prefix would vanish from the report that exists to name it"
    assert any(line.startswith("  fix:") for line in out) is (not item["humanOnly"] and not item["clash"]), f"the row for the prefix {prefix} offers a move command for humanOnly={item['humanOnly']} and clash={item['clash']!r} and printed {[line for line in out if line.startswith('  fix:')]}, and a human-only prefix is moved by a human, never proposed"
    return out


def render(views, problems, as_json):
    assert isinstance(views, list), f"render prints the rows report_run built and a {type(views).__name__} carries no row per violating prefix"
    if as_json:
        text = json.dumps({"violations": views, "problems": problems}, indent=2, sort_keys=True)
        assert json.loads(text) == {"violations": views, "problems": problems}, f"the {len(views)} rows and {len(problems)} problems the run renders parse back differently from what the scan found, so a violation would be dropped between the run and the human"
        return text
    out = []
    for item in views:
        out.extend(lines_for(item))
    out.extend(problems)
    return "\n".join(out)
