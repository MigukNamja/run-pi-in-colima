# Sandbox provider reachability — which copied providers the sandbox can actually dial

**Status:** Research note resolving wayfinder ticket [#83](https://github.com/MigukNamja/run-pi-in-colima/issues/83) (map [#73](https://github.com/MigukNamja/run-pi-in-colima/issues/73)). Every figure below was measured **from inside the running sandbox on 2026-10-19**, at the point of claim — nothing carried from memory. Labels: **[measured]** (live probe this session), **[code]** (read from shipped source), **[repo]** (read from this repo), **[inference]** (reasoned from the above; said plainly where it is not proof).

**Agent:** pi coding agent, running inside the colima sandbox (Docker container), as the resolver for research ticket #83.

**LLM:** `greenpt/deepseek-v4.1-flash` (the session model at time of writing).

**Prompt (verbatim, the ticket's question):** "The charting decision **copies every provider** from the host `~/.pi/agent/models.json` into the sandbox. That makes some copied providers unusable in ways a missing `.env` key never covers. Establish, with evidence from inside a real sandbox, which provider baseUrls actually work and what pi does when they don't — loopback, host alias, LAN peer, providers with no chat models, and pi's failure surface."

**Method:** raw TCP dials (`/dev/tcp`, 3 s timeout) from inside the sandbox against a positive control (`1.1.1.1:443`), a negative control (`192.0.2.1:80`, TEST-NET-1, unroutable), and a set of host/LAN/neighbour addresses; a listener bound inside the container to measure the loopback-vs-network-address distinction; DNS resolution for the four well-known host aliases; `pi --list-models` and four `pi -p` completions under a throwaway `HOME` whose `models.json` held one reachable provider (`greenpt`, copied from the real file) plus deliberately unreachable and non-chat providers; the repository's own container launch lines. No key was printed or written; the TensorX catalog was read only to enumerate non-chat ids.

---

## 1. The environment these measurements describe

| Fact | Value | Evidence |
| --- | --- | --- |
| Container | Docker, `/.dockerenv` present, hostname `25bee20bbf5a` | **[measured]** |
| Address | `172.17.0.2` on Docker's default bridge; DNS/gateway side `192.168.5.1` | **[measured]** |
| How the scaffold's container is launched | `docker run --rm --entrypoint … -e HOME=/home/agent "$IMAGE"` — no `--network`, `--add-host`, or `--publish` anywhere in the repo | **[repo]** (`bin/init-repo.sh` 780, 792–799, 1024–1102) |
| Container runtimes inside the sandbox | none (`docker`, `podman`, `nerdctl`, `colima`, `limactl` absent; no `/var/run/docker.sock`) | **[measured]** |

The scaffold's own container is launched with the same default-bridge flags and from the same daemon as this one, so the network view below transfers to it **[repo + measured]**. What does *not* transfer is DNS: `host.docker.internal` is injected by the daemon, not built into the image — it resolves here **[measured]**, and would not on a bare daemon that does not publish the alias. The `192.168.5.2` literal is the fallback that does not depend on DNS.

## 2. Loopback — the container's own, and the host's is invisible

| Probe | Result | Evidence |
| --- | --- | --- |
| `127.0.0.1:11434`, nothing listening | refused | **[measured]** |
| listener started *inside* the container on `127.0.0.1:11434` | answers at `127.0.0.1:11434`; killed → refused again | **[measured]** |
| listener bound `127.0.0.1:11435`, dialed at the container's own network address `172.17.0.2:11435` | refused | **[measured]** |
| listener bound `0.0.0.0:11436`, dialed at `172.17.0.2:11436` | **open** | **[measured]** |

A baseUrl of `http://localhost:11434/v1` or `http://127.0.0.1:11434/v1` therefore points at the *container's* loopback namespace, and nothing on the host can appear there **[measured + inference: `lo` is per network namespace]**. The scaffold's own herdr channel corroborates the design consequence: the host-side broker is reached at the routable `192.168.5.2`, never at `127.0.0.1` **[measured]**.

The second pair of rows isolates the other half of the trap, and it applies to *every* case below, not just loopback: **a server bound to loopback is unreachable from another network namespace even when the address is right; a server bound to `0.0.0.0` is reachable.**

## 3. Host alias — works, with a binding caveat

| Probe | Result | Evidence |
| --- | --- | --- |
| `host.docker.internal` → | `192.168.5.2` | **[measured]** |
| `host.lima.internal` → | `192.168.5.2` | **[measured]** |
| `gateway.docker.internal`, `docker.for.mac.host.internal` → | no resolution | **[measured]** |
| Host-side listener reached end to end (this environment's herdr broker, `192.168.5.2:54088`) | **open**, 1–3 ms connect | **[measured]** |
| Any model server currently exposed on the host's VM-facing interface (`192.168.5.2:11434`, `192.168.5.1:11434`) | refused (path exists, no listener) | **[measured]** |

So a model server running **on the host** is reachable from the sandbox at `host.docker.internal:<port>`, *provided the server binds a non-loopback interface* — which by §2 is the same requirement as for any other machine, and the reason an ordinary `ollama serve` (loopback default) still looks dead from the container. The remedy is on the serving side, not in the scaffold: `OLLAMA_HOST=0.0.0.0` (or the equivalent), plus the firewall allowance. The path itself is proven by the host-side broker that this environment already uses; no model server was exposed on the host during these measurements.

## 4. LAN peer — not settleable from here, and not statically classifiable

| Probe | Result | Evidence |
| --- | --- | --- |
| Egress control `1.1.1.1:443` / `https://api.tensorx.ai/v1/models` | open / HTTP 401 | **[measured]** |
| Negative control `192.0.2.1:80` (unroutable) | timeout | **[measured]** |
| Addresses that demonstrably exist: `172.17.0.1:80`, `192.168.5.1:80` | refused (path works, no listener) | **[measured]** |
| Plausible LAN peers `192.168.1.1:80`, `192.168.0.1:80`, `10.0.0.1:80`, `192.168.1.50:80` | timeout — identical to the negative control | **[measured]** |

The probe distinguishes the two outcomes cleanly (refused = path exists; timeout = nothing routed back), and **no LAN address showed a working path** — but no LAN peer existed in this environment to dial, so this is *absence of evidence*, not proof that a container cannot reach the Mac's LAN **[measured + honest limit]**. What can be said: a LAN model server must meet the same two serving-side conditions as §3 — bind a non-loopback interface and admit the port — and after that the container's path to it passes through the same NAT that already carries this container to the internet **[measured]**. Latency is not the deciding factor: the container→host hop measured 1–3 ms **[measured]**, and inference time dominates.

A dev can settle their own LAN case in one step from inside the sandbox:

```bash
bash -c 'timeout 3 bash -c "exec 3<>/dev/tcp/192.168.x.y/11434" && echo reachable || echo unreachable'
```

Replace `192.168.x.y` with the serving machine's address. `reachable` means the sandbox can open a TCP connection to that model server; `unreachable` means check the server's bind address and that machine's firewall before blaming the scaffold.

**The consequence for policy is the shape of this table, not the result:** LAN addresses cannot be classified as usable or unusable without dialing, so any install-time warning keyed on "looks like a LAN address" would be wrong about half the time. The map treats the LAN case as first-class; warning on it by shape would contradict that.

## 5. Providers that serve no chat

| Probe | Result | Evidence |
| --- | --- | --- |
| Non-chat ids in the live TensorX catalog | 3 of 16: `Systran/faster-whisper-large-v3`, `chatterbox-turbo`, `qwen/qwen3-embedding-8b` | **[measured]** |
| Provider carrying only an embedding model, in `pi --list-models` | listed like any other model | **[measured]** |
| Selecting it: `pi -p --model embedonly/qwen/qwen3-embedding-8b` | `400: {"message":"This model only supports the embeddings endpoint.", …}` in ~0 s | **[measured]** |

Copying such a provider is harmless: pi lists it, and selecting it fails fast and cheaply with the provider's own error, with no retry storm and no fallback. Nothing at install time needs to inspect model capabilities for reachability's sake **[inference]**. The one trap worth naming is indirect: a model that cannot serve chat is a poor `advisorFallbackModel` — the fallback chain only fires on failure, so such a model would convert one failure into two.

## 6. pi's failure surface

| Question | Answer | Evidence |
| --- | --- | --- |
| Startup validation of reachability? | **None.** Unreachable providers and their models are listed normally by `pi --list-models` | **[measured]** |
| Refused endpoint (nothing listening) | `Connection error.`, exit **1**, after ~14 s of retries | **[measured]** |
| Endpoint that swallows packets (routeless peer) | **hangs** — no output at 20 s or 45 s, killed by the harness | **[measured]** |
| Silent fallback to another configured model? | **No.** With a working `greenpt` provider in the same `models.json`, the failed run's output contained no answer from it | **[measured]** |
| `advisorFallbackModel` fire? | **Yes — on request-time failure of the primary.** `runAdvisorAttempt` is tried first; on throw, the fallback ref is resolved (`resolveConfiguredModel(ctx, fallbackModel, "Advisor fallback")`) and attempted; if that also fails, the error names both (`Advisor model X failed: … Fallback … failed: …`). Skipped with a specific error only when it equals the primary model or the same-model guard trips | **[code]** (`pi-advisor-flow/dist/index.js` 4307–4380) |

Two operational readings. First, **failure is deferred to request time**, so a copied provider can sit broken indefinitely without anyone learning it — which is precisely why install time is the only cheap place to say something. Second, the advisor's fallback is the mechanism the map already relies on: it fires on failure, which is why an unresolvable `tensorx/z-ai/glm-5.3-flash` leaves the fallback inert, and why #76 (host provider entry) and the copy-all path matter for liveness rather than for drift.

## 7. The decision

**Copy verbatim, and warn only where it provably cannot work.**

1. **No omission.** The copied set stays #77's verbatim copy, including providers this sandbox cannot use. Omitting silently removes a provider the user is entitled to see, and reachability cannot be established from the address shape (§4).
2. **Warn at install time, statically, for exactly the addresses that cannot work from any container:** `localhost`, `127.0.0.0/8`, `::1`, `169.254.0.0/16`. Nothing else. The check is pure string classification over the copied `baseUrl` — no network I/O, so it costs nothing and can be asserted offline.
3. **The warning is informational (warn-and-continue), never a refusal.** The copy remains valid; the user may fix the host file and re-run, or edit the scaffold directly.
4. **The warning names the provider and its `host:port`, and prints the remedy:** the container has its own loopback, so a host runtime must be reached at `host.docker.internal:<port>` and must bind a non-loopback interface. Echoing `host:port` rather than the whole URL keeps a credential embedded in a baseUrl out of the installer's output.
5. **No rewriting of `baseUrl`.** Verbatim copy is the decided rule; a rewrite would invent a host that may be running nothing, and would falsify the "copied verbatim" property the key-gate work depends on. Print the replacement; let the user decide.
6. **No install-time reachability probe and no launcher check.** A refused endpoint already fails cleanly (`Connection error.`, exit 1); a probe would add network I/O and false alarms to every install (the server may simply not be started yet) and to every launch. The launchers stay key-gate-only.
7. **Known limitation, recorded not papered over:** an endpoint that swallows packets hangs pi with no output (§6). That is pi's behaviour, not the scaffold's; the address classes we warn about are the ones that would otherwise show up as this hang or as a dead model with no explanation.

Cheap, reversible, and consistent with the existing warn-and-continue policy for `advisor.json` and context files **[repo]** — so **no ADR**, and **no new GLOSSARY terms** (the vocabulary for copied sets and key names landed in #79; this decision adds a warning rule, not a domain concept). The map's fog item about *provider-set changes surfaced in the launchers* is untouched: this decision acts at install time on the set as copied, and leaves change-time reporting to the build hash.

## 8. What the spec must inherit

- An **offline** acceptance item in the spirit of #80's checklist: a copied provider whose `baseUrl` is loopback or link-local yields the warning line (provider name + `host:port`), a copied provider with a remote or host-alias `baseUrl` yields none — asserted without network access.
- A live, by-hand counterpart is optional and cheap: with a model server bound `0.0.0.0` on the host, `pi -p` inside the sandbox against the provider copied from the host's `models.json` completes — the end-to-end proof that the host-alias path plus copy-all is a working pair.
- The remedy sentence in the warning (bind a non-loopback interface; dial `host.docker.internal:<port>`) is part of the deliverable, because it is the only place the user learns why a working host-side runtime looks dead in the sandbox.

**Not settled here:** whether a real LAN peer is reachable (needs a peer; the one-liner in §4 settles it), the host's wider pi config (`settings.json` cycling, scoped models — still map fog), and anything about running local inference *as a capability* — the map rules that out of scope unless it graduates into a map of its own.
