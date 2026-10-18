# PROTOTYPE: forked extension → broker → herdr (throwaway spike, never merge)

Answers the design question on the prototype ticket: **does the locked broker
architecture actually work end-to-end, live?** Probe-grade code. Phases are
copy-paste; bundles are pasted back to the agent.

## What's here

| file | role |
|---|---|
| `fork/herdr-agent-state-colima.ts` | endpoint-substitution fork of the official extension v9 (hello-token, stripped session metadata, channel marker) |
| `broker.mjs` | host-side narrow broker: `--bind <addr>` (kit runs a bind matrix — 127.0.0.1 vs 192.168.5.2 — and records which the container dials), token, allowlist, pane/source/agent/**seq** rewrite, session-key strip, SIGINT release |
| `probe-negative.mjs` | rogue clients: wrong-token / bad-method / bad-state |
| `run-kit-part1.sh` | **scratch pane**: preflight, scratch container, G1/G2/G3/G6 probes, negatives, broker up, fork synced, prints the pi command |
| `run-kit-part2.sh` | **other terminal, while pi runs**: authority snapshot, kill -9 broker, marker check, fallback-tier report, broker recovery, hand-back |
| `finish.sh` | **scratch pane, after exiting pi**: safety-net clear, quiesce, cleanup |

## Run order

```
git fetch origin prototype/broker-channel
rm -rf /tmp/proto && mkdir -p /tmp/proto && git archive origin/prototype/broker-channel prototype/broker-channel | tar -x -C /tmp/proto
```
1. **scratch herdr pane**, repo root:  `bash /tmp/proto/prototype/broker-channel/run-kit-part1.sh`
2. launch pi with the printed command; drive a short turn (approval prompt = `blocked` gold if one appears)
3. **other terminal**:  `bash /tmp/proto/prototype/broker-channel/run-kit-part2.sh` (it pauses when you must act in the pane)
4. **scratch pane, exit pi**:  `bash /tmp/proto/prototype/broker-channel/finish.sh`
5. paste `/tmp/broker-proto/bundle1.txt`, `bundle2.txt`, `bundle3.txt` back.

Scratch container + scratch pane only; the real session is untouched.
Restore-semantics items (resume_argv exec path, stopped-container restore,
TERM baking, staleness-vs-argv) are **deferred**: they need a herdr-restart
window that would disturb the running agent — they are already acceptance
items on the spec draft.
