# ADR-0058: the image is human-authored — no unattended session edits or rebuilds it

**Status:** Accepted · 2026-11-14 · issue #628 (closed by this ruling) · relates ADR-0020 (the credential proxy states its own trust boundary as *the macOS host is trusted*), ADR-0044 (the launcher is a fifth floor token — the image build is part of its P0 preflight), ADR-0047 (a did-not-run gate outcome is a failure — the reason a "may not weaken the probe" rule has to live outside the session that edits it), ADR-0052 (the launcher's verification shape, whose P0 row names build-if-needed and the smoke battery) · amends nothing

#628 asked for bounded environment repair: when the container probe returns a `capability` red — a step the image cannot run at all, routed by #570's classification — the launcher spends the invocation's one repair session editing the image's own definition (`bin/lib/tpl/Dockerfile.afk.tpl`, the install set, the smoke battery), lands it through the boundary, rebuilds the image, and re-probes once. Its own second comment recorded the blocker: a session-editable image plus a rebuild loop is a threat-model decision before it is a code change.

Reading the pieces the ticket would have composed settles it against. The decision below is the ruling #628 was waiting on, and it refuses the mechanism rather than scheduling it.

## What the image actually is

`bin/lib/tpl/Dockerfile.afk.tpl` is not a tool list. It bakes enforcement: the `git-credential-sandcastle` helper that answers `git credential fill` **only** for `github.com` and only when `GH_TOKEN` is set (ADR-0012); the gitleaks release with per-architecture SHA256 pins, a `.tar.gz` fetched through a checksum-verifying `ghfetch`, and a version re-check that fails the build on drift; gh; node. `bin/lib/imagebuild.sh` then runs that definition as `npx @ai-hero/sandcastle docker build-image` **on the host**, so every `RUN` line executes as root with build-time network egress, and the smoke battery (`IMAGE_SMOKE`) is the assertion set that refuses an image whose binaries do not answer.

Four facts follow, and together they are the threat model the ticket needed:

1. **The build is a trusted-side program.** ADR-0020's stated boundary is that the macOS host is trusted and the *container* is the untrusted side. A Dockerfile is a program the host executes with its own authority — `curl … | sh`, a `COPY` of a host path into a layer, a build arg that survives into `docker history`. Handing a session authorship of it is a container→host promotion path the architecture otherwise does not have.
2. **The image is the gate's own substrate.** "A missing tool" and "un-pin the checksum", "widen the credential helper's host", "drop the arch check" are the same shape of diff. The only thing separating them is the smoke battery, which is itself a file in the same edit surface.
3. **The repair's verdict would be self-signed.** #628's acceptance criteria say the repair "may not weaken the probe: the rebuild's smoke battery stays as the floor". If one session may edit both the definition and the battery, the green verdict that authorizes the night is produced by the party under judgement — and a session that removed an assertion would be judged by the assertions it left behind. ADR-0047 makes a did-not-run outcome a failure at the gate; it cannot make a weakened-but-running assertion a failure without an anchor outside the edit.
4. **The upgrade is permanent.** Unlike a ticket's diff, the rebuilt image is what every subsequent night runs. A bad rebuild is not a rejected landing; it is a new baseline nobody reviewed, and nothing records which definition produced the running image, so there is no revert target.

## Decision

1. **The image is human-authored.** `bin/lib/tpl/Dockerfile.afk.tpl`, the install set it bakes, and the smoke battery are written by a human. No unattended session — ticket session, repair session, or the launcher's own repair paths (#606, #627) — authors them, and no such session triggers a rebuild on their behalf.
2. **The rebuild is a human act.** `build-if-needed`'s hash gate means a landed definition change rebuilds at the next launch; that is a human's edit propagating, not a session's verdict. The `capability` red keeps the routing it has: it files the `ready-for-human` capability bug with the probe's census (step, the anchored `install <hint>` line, the image's smoke-battery claim) and stops the night — the same evidence #628 wanted the session to receive, with the repair left where the trust boundary puts it.
3. **No second repair path is invented.** The invocation's one repair session stays what #627 defined — suite-shaped reds, `probe-red:` subjects, the boundary's whole-tree gate — and `capability` stays outside it. Where #628 would have added an exception, this ADR adds none: the absence of a session is the ruling, not an omission.
4. **The floor stays where it is enforced.** The smoke battery keeps its role as the build's own refusal (`IMAGE_SMOKE` named by `bin/lib/imagebuild.sh`), and the pins that already freeze parts of the definition — `test/repowisepin.test.mjs`'s version pin, `test/templategolden.test.mjs`'s byte-frozen render — keep holding. They are incidental protection, not the enforcement: an agent editing the template can edit its golden in the same commit, and that is stated here rather than relied on.
5. **The reverse reading is rejected.** Making the image session-editable in order to make a lost tool self-healing buys a bounded nightly failure at the price of an unbounded trust change. The `capability` red is a *slow* failure — a night lost — and slowness is the cheaper error class here.

## The residual this ADR does not close

Nothing today refuses a session's diff from touching the image definition: `build-if-needed` will rebuild from whatever lands on main, so the promotion path in fact 1 exists in a slower, human-reviewed form. This ADR rules that sessions must not author the image; it wires no refusal. That enforcement — a gate naming the image definition, the install set and the smoke battery as human-only paths, with an allowlisted human path and a named refusal — is the follow-up ticket #651, filed with #628's closure, and until it lands the rule is a convention backed by the pins in decision 4. Saying so here is deliberate: a ruling that reads as enforcement while nothing enforces would be the ADR-0047 shape in the other direction.

## Consequences

- **#628 closes as won't-do, with this ADR as the decision it was blocked on.** The shipped behaviour — a `capability` red files a `ready-for-human` bug and spends no session — is now *decided* rather than unfinished, matching `docs/architecture/afk-invocation-verification.md`'s probe-red row and the two pins in `afk-run/test/afkqueue.test.mjs` that assert no session is spent.
- **No code changes here.** This ADR and its design-doc row land the ruling; the enforcement ticket carries the gate.
- **A lost tool stays a human repair.** The cost is a night; the price of the alternative was the trust boundary, and that is the trade this ruling refuses.
