import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAfkrunlogScript } from "../../../harness/lib/afkrunlogfixture.mjs";

test("#576 the Darwin locale pin is validated, not assumed — sourcing stays silent on a host that lacks the locale it names", () => {
  const dir = mkdtempSync(join(tmpdir(), "afkrunlog-locale-"));
  try {
    mkdirSync(join(dir, "stub"), { recursive: true });
    writeFileSync(join(dir, "stub", "uname"), "#!/bin/sh\nprintf '%s\\n' Darwin\n", { mode: 0o755 });
    const script = [
      "printf 'LC_ALL=%s\\n' \"${LC_ALL-}\"",
      "printf '%s\\n' 'AFK▶ #9 multibyte survives' | awk '{ print }'",
      "",
    ].join("\n");
    const r = runAfkrunlogScript(dir, script, { PATH: `${join(dir, "stub")}:${process.env.PATH}` });
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.equal(r.stderr, "", `an unpinned or invalid locale is refused by setlocale and warns on every subshell:\n${r.stderr}`);
    const pinned = r.stdout.match(/^LC_ALL=(.*)$/m)[1];
    assert.ok(
      pinned === "" || pinned === "en_US.UTF-8" || pinned === "UTF-8" || pinned === "C.UTF-8",
      `only a locale the host accepts is pinned, and a host with neither stays untouched — an already-valid ambient locale (#613: the deny wrap pins C.UTF-8) is left alone rather than guessed over (got ${JSON.stringify(pinned)})`,
    );
    assert.match(r.stdout, /^AFK▶ #9 multibyte survives$/m, "the pinned locale keeps the banner glyphs round-tripping through awk (#465)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#576 candidate order: a locale the host refuses falls through to the next — the pin is not a first-match guess", () => {
  const dir = mkdtempSync(join(tmpdir(), "afkrunlog-locale-order-"));
  try {
    mkdirSync(join(dir, "stub"), { recursive: true });
    writeFileSync(join(dir, "stub", "uname"), "#!/bin/sh\nprintf '%s\\n' Linux\n", { mode: 0o755 });
    writeFileSync(
      join(dir, "stub", "bash"),
      [
        "#!/bin/sh",
        'if [ "$#" -eq 2 ] && [ "$1" = "-c" ] && [ "$2" = ":" ]; then',
        '  case "${LC_ALL-}" in',
        "    en_US.UTF-8)",
        '      printf \'%s\\n\' "bash: warning: setlocale: LC_ALL: cannot change locale (en_US.UTF-8): No such file or directory" >&2',
        "      exit 0 ;;",
        "    *) exit 0 ;;",
        "  esac",
        "fi",
        'exec /bin/bash "$@"',
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const r = runAfkrunlogScript(dir, 'afkrunlog_pick_locale || printf \'%s\\n\' "none"\n', {
      PATH: `${join(dir, "stub")}:${process.env.PATH}`,
    });
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.equal(r.stdout.trim(), "UTF-8", "the refused candidate's warning is captured by the probe, and the next candidate is the one returned");
    assert.equal(r.stderr, "", `the refused candidate's warning is never emitted:\n${r.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
