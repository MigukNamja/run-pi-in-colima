# ADR-0066: a hook floors the agent's own tail output — it rewrites, never instructs or blocks

**Status:** Accepted · #678 · relates ADR-0016 (gates enforce, prose does not), ADR-0059 (per-file ceiling)

Across 532 session transcripts agents ran `tail` 4,069 times; 36% of consecutive tails were followed by a larger tail on the same pipeline. A short cap such as `tail -3` is a probe, but the task wanted a read, and the discarded evidence cost a second round trip.

## Decision

1. A project-scope `tool_call` extension, `.pi/extensions/tail-floor.ts`, rewrites the `bash` command through the pure `floorTail`. It never blocks: a block spends the round trip the rule exists to save.
2. The floor is 40 lines. Over-reading loses nothing, and a single-value producer still prints one line.
3. The discriminator is syntactic. A `tail -N` (N < 40) at the end of the outermost command goes to the model and becomes `tail -n 40`. A tail inside `$( )`, backticks, an assignment, or ahead of `xargs`/`read` consumes a value and is untouched. A numeric rule is wrong both ways: flooring every tail breaks value extraction, and flooring only small N breaks `v=$(… | tail -3)` while leaving `| tail -60`.
4. The rewrite is silent and enforcement lives in a hook, not prose. The standing-rule budget is capped at 8,200 characters; an extension costs zero prompt characters. One AGENTS.md line keeps the documented default and the hook in agreement.

## Consequences

- The cross-repo habit lives in host config (`~/.pi/agent/APPEND_SYSTEM.md`), applied by hand at landing.
- `test/tailfloor.test.mjs` pins the table; it fails if the floor is removed.
- Numbered 0066: 0063 was taken when the ticket was filed.
