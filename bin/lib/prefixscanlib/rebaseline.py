from ccnscanlib.common import die
from prefixscanlib.baseline import write_entries
from prefixscanlib.walk import entry_key


def refuse_raise(added, args):
    reason = (args.grew_because or "").strip()
    if not args.reset:
        die("--rebaseline refuses to add " + ", ".join(added) + ' — the ratchet is shrink-only; a deliberate raise is --rebaseline --reset --grew-because "<why>"')
    if not reason:
        die('--reset needs --grew-because "<what grew and why>"')
    print(f"reset: adds {len(added)} entries — reason: {reason}")


def rebaseline(path, previous, items, args):
    keys = sorted({entry_key(item) for item in items})
    held = set(previous or [])
    added = [key for key in keys if key not in held]
    if added:
        refuse_raise(added, args)
    write_entries(path, keys)
    return 0
