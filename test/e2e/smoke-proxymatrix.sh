step "3b/6 proxy-mode matrix (#334/#357): migrate the fixture to the credential-proxy store, then refusal + ambient-net probes"
(
  cd "$FIXTURE" || exit 1
  STORE="$WORK/store"
  export RPI_PROXY_STORE_DIR="$STORE"
  cp "$ROOT/bin/migrate-proxy-stage1.sh" bin/migrate-proxy-stage1.sh || exit 1
  bash bin/migrate-proxy-stage1.sh || exit 1
  rm -f bin/migrate-proxy-stage1.sh
  umask 077
  printf 'GH_TOKEN=%s\n' "$E2E_TOKEN" > "$STORE/forwards.env"
  chmod 600 "$STORE/forwards.env"
  umask 022
  umask 077
  sed 's/^GH_TOKEN=.*/GH_TOKEN=/' "$FIXTURE/.sandcastle/.env" > "$WORK/.env.dekey" || { printf 'ERROR: the stage-2 de-key sed failed on the fixture .env\n' >&2; exit 1; }
  mv "$WORK/.env.dekey" "$FIXTURE/.sandcastle/.env"
  chmod 600 "$FIXTURE/.sandcastle/.env"
  umask 022
  grep -q '^GH_TOKEN=$' "$FIXTURE/.sandcastle/.env" || { printf 'ERROR: the stage-2 de-key did not leave the name-only GH_TOKEN= marker in the fixture .env\n' >&2; exit 1; }
  source bin/lib/launcherlib.sh || exit 1
  launcher_preflight || exit 1
) || fail "#334 proxy-mode preflight failed on the migrated fixture (its ERROR lines name the violated gate)"
step "    migrated fixture: store check + stage-2 de-key (.env names-only, value only in forwards.env) + GH_TOKEN forward all pass in proxy mode"
(
  cd "$FIXTURE" || exit 1
  export RPI_PROXY_STORE_DIR="$WORK/store"
  source bin/lib/launcherlib.sh || exit 1
  cp .sandcastle/.env "$WORK/.env.clean"
  printf 'GREENPT_API_KEY=\n' >> .sandcastle/.env
  if ( launcher_preflight ) >/dev/null 2>"$WORK/refusal.err"; then
    printf 'ERROR: re-adding an empty GREENPT_API_KEY= line did not refuse the launch — the #334 ambient channel is open through the runner env fallback\n' >&2
    exit 1
  fi
  grep -q "GREENPT_API_KEY" "$WORK/refusal.err" || { printf 'ERROR: refusal does not name the offending key\n' >&2; exit 1; }
  grep -q '^GREENPT_API_KEY=$' .sandcastle/.env || { printf 'ERROR: the refusal path edited .env in place — the gate must refuse, never repair\n' >&2; exit 1; }
  umask 077
  grep -v '^GREENPT_API_KEY=$' .sandcastle/.env > "$WORK/.env.undo" || { printf 'ERROR: could not recompute .env without the appended line\n' >&2; exit 1; }
  mv "$WORK/.env.undo" .sandcastle/.env
  umask 022
  cmp -s .sandcastle/.env "$WORK/.env.clean" || { printf 'ERROR: the refusal probe left its empty-line edit in .env — restore failed (the 5/6 re-provision would snapshot the polluted file)\n' >&2; exit 1; }
) || fail "#334 refusal probe failed (its ERROR lines name the contract: an empty re-added provider line must refuse, and .env must be restored)"
step "    refusal probe: empty re-added provider line refuses the launch; .env restored byte-identical"
(
  cd "$FIXTURE" || exit 1
  export RPI_PROXY_STORE_DIR="$WORK/store"
  source bin/lib/launcherlib.sh || exit 1
  cp "$WORK/store/forwards.env" "$WORK/forwards.clean"
  umask 077
  printf 'GREENPT_API_KEY=e2e-poison-DO-NOT-SHIP\n' >> "$WORK/store/forwards.env"
  chmod 600 "$WORK/store/forwards.env"
  umask 022
  if ( launcher_preflight ) >/dev/null 2>"$WORK/fwd-refusal.err"; then
    printf 'ERROR: a provider key in forwards.env did not refuse the launch — the #343 forward channel is open at the preflight\n' >&2
    exit 1
  fi
  grep -q "GREENPT_API_KEY" "$WORK/fwd-refusal.err" || { printf 'ERROR: the forwards refusal does not name the offending key\n' >&2; exit 1; }
  grep -q 'forwards.env' "$WORK/fwd-refusal.err" || { printf 'ERROR: the forwards refusal does not name the offending file\n' >&2; exit 1; }
  FWD_KEYS="$(FIXTURE_FORWARDS="$FIXTURE/.sandcastle/forwards.mjs" RPI_PROXY_STORE_DIR="$WORK/store" node --input-type=module -e 'const { loadForwards } = await import(process.env.FIXTURE_FORWARDS); process.stdout.write(Object.keys(loadForwards()).sort().join(",") + "\n");')" \
    || { printf 'ERROR: the runner-side #343 probe could not load the provisioned forwards.mjs\n' >&2; exit 1; }
  [[ "$FWD_KEYS" == "GH_TOKEN" ]] || { printf 'ERROR: the provisioned forwards.mjs forwarded [%s] from a poisoned forwards.env — the allowlist did not drop the provider key (expected exactly GH_TOKEN)\n' "$FWD_KEYS" >&2; exit 1; }
  umask 077
  cp "$WORK/forwards.clean" "$WORK/store/forwards.env"
  chmod 600 "$WORK/store/forwards.env"
  umask 022
  cmp -s "$WORK/store/forwards.env" "$WORK/forwards.clean" || { printf 'ERROR: the #343 probe left its poison line in forwards.env — restore failed\n' >&2; exit 1; }
) || fail "#343 forwards probe failed (its ERROR lines name the contract: a provider key in forwards.env refuses the preflight AND the provisioned runner's forward map drops it)"
step "    forwards probe: poisoned forwards.env refuses the preflight and the provisioned forwards.mjs drops the key (map = GH_TOKEN only); forwards.env restored byte-identical"
(
  cd "$FIXTURE" || exit 1
  export RPI_PROXY_STORE_DIR="$WORK/store"
  source bin/lib/launcherlib.sh || exit 1
  cp .sandcastle/.env "$WORK/.env.clean"
  cp "$WORK/store/forwards.env" "$WORK/forwards.clean"
  umask 077
  printf 'ZZPROBE_CANARY=\n' >> .sandcastle/.env
  printf 'ZZPROBE_CANARY=e2e-poison-DO-NOT-SHIP\n' >> "$WORK/store/forwards.env"
  chmod 600 .sandcastle/.env "$WORK/store/forwards.env"
  umask 022
  if ( launcher_preflight ) >/dev/null 2>"$WORK/fwd-vocab-refusal.err"; then
    printf 'ERROR: a name-only line supplied off the forwardable vocabulary did not refuse the launch — the #347 pass-then-discard hole is open at the preflight (the runner would drop the forward and the name would resolve to an ambient value)\n' >&2
    exit 1
  fi
  grep -q "ZZPROBE_CANARY" "$WORK/fwd-vocab-refusal.err" || { printf 'ERROR: the supply refusal does not name the offending name\n' >&2; exit 1; }
  grep -q 'forwards.env' "$WORK/fwd-vocab-refusal.err" || { printf 'ERROR: the supply refusal does not name the offending file\n' >&2; exit 1; }
  grep -q "FORWARDABLE_NAMES" "$WORK/fwd-vocab-refusal.err" || { printf 'ERROR: the supply refusal does not name the deliberate-vocabulary remedy\n' >&2; exit 1; }
  grep -q "GH_TOKEN" "$WORK/fwd-vocab-refusal.err" || { printf 'ERROR: the supply refusal does not list the current vocabulary — the positive control proving GH_TOKEN itself is still forwardable\n' >&2; exit 1; }
  umask 077
  grep -v '^ZZPROBE_CANARY=' .sandcastle/.env > "$WORK/.env.undo" || { printf 'ERROR: could not recompute .env without the canary line\n' >&2; exit 1; }
  mv "$WORK/.env.undo" .sandcastle/.env
  grep -v '^ZZPROBE_CANARY=' "$WORK/store/forwards.env" > "$WORK/forwards.undo" || { printf 'ERROR: could not recompute forwards.env without the canary line\n' >&2; exit 1; }
  mv "$WORK/forwards.undo" "$WORK/store/forwards.env"
  chmod 600 .sandcastle/.env "$WORK/store/forwards.env"
  umask 022
  cmp -s .sandcastle/.env "$WORK/.env.clean" || { printf 'ERROR: the #347 probe left its canary line in .env — restore failed (the 5/6 re-provision would snapshot the polluted file)\n' >&2; exit 1; }
  cmp -s "$WORK/store/forwards.env" "$WORK/forwards.clean" || { printf 'ERROR: the #347 probe left its canary line in forwards.env — restore failed\n' >&2; exit 1; }
  launcher_preflight || exit 1
) || fail "#347 supply probe failed (its ERROR lines name the contract: a name-only line supplied off the forwardable vocabulary refuses the preflight; the refusal must name FORWARDABLE_NAMES and list the vocabulary with GH_TOKEN in it)"
step "    #347 supply probe: name-only .env line + off-vocabulary forwards value refuses pre-launch, remedy names FORWARDABLE_NAMES and the vocabulary (GH_TOKEN visible); files restored byte-identical, preflight passes again (names-only manifest — the store's forwards.env is the one source, stage 2)"
( cd "$FIXTURE" && source bin/lib/image/imagebuild.sh && image_tag_from_runner .sandcastle/tui.mts ) > "$WORK/img_tui_334" || fail "cannot parse the interactive image tag for the #334 ambient-net probe"
IMG_TUI_334="$(tr -d '[:space:]' < "$WORK/img_tui_334")"
[[ -n "$IMG_TUI_334" ]] || fail "empty interactive image tag for the #334 ambient-net probe"
UID_GID="$(id -u):$(id -g)"
mkdir -p "$WORK/fakebin"
printf '#!/bin/sh\nenv\n' > "$WORK/fakebin/pi"
chmod 755 "$WORK/fakebin/pi"
umask 077
printf 'GREENPT_API_KEY=\nAMBIENTPROBE_SENTINEL=\n' > "$WORK/probe.env"
chmod 600 "$WORK/probe.env"
umask 022
printf '[e2e]     ambient-net probe hand-builds the runner -e injection (resolveEnv approximation: file keys with ambient fallback; resolveEnv is unexported)\n'
[[ -f "$FIXTURE/.sandcastle/.env" ]] || fail "#334 ambient-net probe: the fixture lost .sandcastle/.env before the probe (restoration failed) — this is a fixture bug, not a docker problem"
docker run --rm --entrypoint sh --user "$UID_GID" -v "$FIXTURE:/home/agent/workspace" "$IMG_TUI_334" -c 'test -f /home/agent/workspace/.sandcastle/.env' 2>"$WORK/vis.err" \
  || fail "#334 ambient-net probe: the daemon mounted an empty or divergent workspace — colima does not share $FIXTURE with the VM (its default share is your home dir; the file exists on your host). Re-run with RPI_E2E_WORK_DIR set to a daemon-visible directory, or add this path to colima's mounts (colima start --mount …). Daemon said: $(cat "$WORK/vis.err")"
docker run --rm --entrypoint /usr/local/bin/pi-work --user "$UID_GID" -e HOME=/home/agent -e TMUX=probe \
  -e PATH=/tmp/fakebin:/usr/local/bin:/usr/bin:/bin \
  -e GREENPT_API_KEY=ambient-sentinel -e AMBIENTPROBE_SENTINEL=here \
  -v "$WORK/fakebin:/tmp/fakebin:ro" \
  -v "$FIXTURE:/home/agent/workspace" \
  -v "$WORK/probe.env:/home/agent/workspace/.sandcastle/.env:ro" \
  "$IMG_TUI_334" > "$WORK/ambient.out" 2>"$WORK/ambient.err" \
  || fail "#334 ambient-net probe: pi-work run failed: $(cat "$WORK/ambient.err")"
grep -q '^AMBIENTPROBE_SENTINEL=here$' "$WORK/ambient.out" \
  || fail "#334 ambient-net probe: positive control absent — the harness cannot demonstrate the ambient fill (probe invalid, not a pass)"
if grep -q 'ambient-sentinel' "$WORK/ambient.out"; then
  fail "#334 ambient-net probe: provider key leaked from the ambient env through the baked pi-work (the conditional unset did not fire)"
fi
step "    ambient-net: baked pi-work unsets the re-added provider name; sentinel control survives"
