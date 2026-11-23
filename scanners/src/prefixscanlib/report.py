import json
import shlex

from prefixscanlib.walk import entry_key


def fix_command(item):
    target = entry_key(item)
    moved = " ".join(shlex.quote(f"{item['dir']}/{name}") for name in item["files"])
    return f"mkdir -p {shlex.quote(target)} && git mv {moved} {shlex.quote(target)}/"


def view(item, baselined, derived):
    return {
        "prefix": item["prefix"],
        "dir": item["dir"],
        "files": item["files"],
        "clash": item["clash"],
        "humanOnly": item["humanOnly"],
        "baselined": entry_key(item) in baselined,
        "followsSource": derived.get(entry_key(item), []),
    }


def lines_for(item):
    tags = [t for t, on in (("baselined", item["baselined"]), ("human-only, baselined permanently", item["humanOnly"])) if on]
    tag = f" [{'; '.join(tags)}]" if tags else ""
    if item["clash"]:
        head = f"name clash for prefix {item['prefix']} in {item['dir']}: {item['clash']} already exists, no move proposed ({len(item['files'])} files){tag}"
        out = [head]
    else:
        out = [f"would move {len(item['files'])} files with prefix {item['prefix']} to directory {item['prefix']} (in {item['dir']}){tag}"]
        if not item["humanOnly"]:
            out.append(f"  fix: {fix_command(item)}")
    if item["followsSource"]:
        out.append(f"  .sandcastle copy follows its source ({len(item['followsSource'])} files)")
    return out


def render(views, problems, as_json):
    if as_json:
        return json.dumps({"violations": views, "problems": problems}, indent=2, sort_keys=True)
    out = []
    for item in views:
        out.extend(lines_for(item))
    out.extend(problems)
    return "\n".join(out)
