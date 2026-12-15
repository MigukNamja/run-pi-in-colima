from ccnscanlib.common import raise_fault
from prefixscanlib.baseline import write_entries
from prefixscanlib.walk import entry_key


def refuse_raise(added, args):
    assert added, f"refuse_raise refuses a raise and was called with no prefix added, which would print a reset of 0 entries and let the ratchet grow"
    assert isinstance(args.grew_because, str) or args.grew_because is None, f"the reset of {len(added)} prefixes is recorded against the reason {args.grew_because!r} and only the reason typed for --grew-because, or nothing at all, is one this run can print"
    reason = (args.grew_because or "").strip()
    if not args.reset:
        raise_fault("--rebaseline refuses to add " + ", ".join(added) + ' — the ratchet is shrink-only; a deliberate raise is --rebaseline --reset --grew-because "<why>"')
    if not reason:
        raise_fault('--reset needs --grew-because "<what grew and why>"')
    print(f"reset: adds {len(added)} entries — reason: {reason}")


def rebaseline(path, previous, items, args):
    assert isinstance(items, list), f"{path} is rewritten from the prefixes the scan found and only a {type(items).__name__} carries one entry per violation"
    keys = sorted({entry_key(item) for item in items})
    held = set(previous or [])
    added = [key for key in keys if key not in held]
    if added:
        refuse_raise(added, args)
    assert keys == sorted(set(keys)), f"{path} is written back as the {len(keys)} prefixes the scan found, and a baseline written in scan order or carrying a repeat churns the file on every run"
    write_entries(path, keys)
    return 0
