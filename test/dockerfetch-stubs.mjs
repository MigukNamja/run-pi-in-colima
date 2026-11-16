/**
 * Dockerfetch family kit — the stubbed network binaries.
 *
 * Every install path the suites exercise runs against these: a curl stub that
 * logs every URL it sees and serves payload files or dies on cue (the
 * GHFETCH_STUB_* environment), a sha256sum shim for hosts without the real
 * one, and the writer that plants both in a fixture's PATH.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const STUB_CURL = `#!/bin/sh
set -u
log="$GHFETCH_CURL_LOG"; state="$GHFETCH_STUB_STATE"; payloads="$GHFETCH_STUB_PAYLOADS"
dest=""; hdr=""; url=""
prev=""
for a in "$@"; do
  if [ "$prev" = "-o" ]; then dest="$a"; fi
  if [ "$prev" = "-H" ]; then hdr="$a"; fi
  prev="$a"
done
for a in "$@"; do url="$a"; done
printf '%s\\n' "$url" >> "$log"
if [ -n "$hdr" ]; then printf 'header %s\\n' "$hdr" >> "$log"; fi
serve() {
  if [ -n "$dest" ]; then
    cat "$1" > "$dest"
  else
    cat "$1"
  fi
}
fail_direct() {
  if [ -n "$dest" ]; then printf 'partial' > "$dest"; fi
  exit 22
}
case "$url" in
  https://api.github.com/repos/*)
    if [ "\${STUB_API_DEAD:-0}" = "1" ]; then exit 22; fi
    case "$url" in
      */releases/tags/*)
        [ -f "$state/release.json" ] || exit 22
        serve "$state/release.json"
        exit 0
        ;;
      */releases/assets/*)
        id="\${url##*/}"
        f="$payloads/asset-$id"
        [ -f "$f" ] || exit 22
        serve "$f"
        exit 0
        ;;
      *)
        exit 22
        ;;
    esac
    ;;
  https://github.com/*)
    cf="$state/direct-count"
    n="$(cat "$cf" 2>/dev/null || printf '0')"
    n=$((n + 1))
    printf '%s\\n' "$n" > "$cf"
    if [ "\${STUB_DIRECT_DEAD:-0}" = "1" ]; then fail_direct; fi
    fails="\${STUB_DIRECT_FAILS:-0}"
    if [ "$n" -le "$fails" ]; then fail_direct; fi
    f="$payloads/\$(basename "$url")"
    [ -f "$f" ] || exit 22
    serve "$f"
    exit 0
    ;;
  *)
    exit 22
    ;;
esac
`;

const SHA256SUM_SHIM = `#!/bin/sh
set -u
target=""
prev=""
for a in "$@"; do
  if [ "$prev" = "-c" ]; then target="$a"; fi
  prev="$a"
done
if [ -z "$target" ]; then
  printf "sha256sum shim: only -c <file|-> is supported\\n" >&2
  exit 2
fi
status=0
check() {
  want="$1"; path="$2"
  got="$(shasum -a 256 "$path" | cut -d" " -f1)"
  if [ "$want" = "$got" ]; then
    printf "%s: OK\\n" "$path"
  else
    printf "%s: FAILED\\n" "$path" >&2
    printf "sha256sum: WARNING: 1 computed checksum did NOT match\\n" >&2
    status=1
  fi
}
if [ "$target" = "-" ]; then
  while read -r want path; do
    [ -n "$want" ] || continue
    check "$want" "$path"
  done
else
  while read -r want path; do
    [ -n "$want" ] || continue
    check "$want" "$path"
  done < "$target"
fi
exit "$status"
`;

function hasRealSha256sum() {
  return spawnSync("sha256sum", ["--version"], { encoding: "utf8" }).status === 0;
}

export function writeStubs(stubBin) {
  const stubs = [
    ["curl", STUB_CURL],
    ["sleep", "#!/bin/sh\nexit 0\n"],
    ["uname", '#!/bin/sh\nif [ -n "${STUB_UNAME_ARCH:-}" ]; then printf \'%s\\n\' "$STUB_UNAME_ARCH"; exit 0; fi\nexec /usr/bin/uname "$@"\n'],
  ];
  if (!hasRealSha256sum()) stubs.push(["sha256sum", SHA256SUM_SHIM]);
  stubs.forEach(([name, body]) => {
    writeFileSync(join(stubBin, name), body);
    chmodSync(join(stubBin, name), 0o755);
  });
}
