# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation (the AFK runner also swaps `ready-for-agent` → `ready-for-human` itself (#816) when it concludes a ticket needs a human, with one `<!-- afk:needs-human -->` comment) |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

Edit the "Label in our tracker" column to match whatever vocabulary you actually use.

## Supplementary lifecycle labels

The five rows above are a translation table: each exists because a triage skill says "apply the <role> label." Repo-specific states that no triage skill produces live outside that table, in this section. Same precedent as the `wayfinder:*` family (`docs/agents/issue-tracker.md`) and `Sandcastle`. A triage round never applies these labels as an outcome — it inherits or honors them.

### `do-not-close` (and its alias `hold`) — the close-implies-merged check must leave this ticket open

The push-straggler check (`.github/scripts/straggler-close.sh`, #260) closes any open issue whose `#<n>:` commit subjects land on `main`. That is right for landed work and wrong for a ticket deliberately kept open across follow-up commits — a vertical slice awaiting a retro, a ticket whose acceptance evidence is still arriving. Without the label, the check overrode an explicit human hold three times on #366, each reopen closed within the hour. The AFK pick (#873) honors the same two labels: a landed `ready-for-agent` ticket that carries one is left open and untouched, and a landed ticket without one is closed at pick time (or relabeled `ready-for-human` when the evidence is ambiguous), so the check is no longer the only closer.

- **`umbrella` (#1001).** A supplementary lifecycle label like `do-not-close`: it marks an umbrella ticket in place of `ready-for-agent`. The pick never starts it and scans it for closure; `do-not-close`/`hold` withhold its close and its reopen.
- **Umbrella close (#876).** The same two labels withhold the AFK pick's umbrella close: an umbrella whose children are all done stays open and logs that the label withholds it.
- **Which one to apply.** Either name works; `do-not-close` says the rule, `hold` is the shorthand. Both are honored, nothing else is.
- **Agent rules.** A triage round may APPLY this label when the ticket's own text says it stays open past its next landing (the human's words, quoted). It may REMOVE it only when that condition is gone — the retro done, the evidence landed — and the removal comment names what satisfied it. A close-implies-merged skip is never a reason in itself to remove the label.
- **What it does not do.** It never blocks work, never affects the AFK queue, and never changes the `#<n>:` subject convention: the commits still land and are still attributed; only the automatic close is withheld.

### `waiting-on-upstream` — parked: no local work; outcome gated by another repo's response

For tickets whose deliverable is complete and whose next event belongs to an external repo (typically `earendil-works/pi`, which this repo consumes). Deliberately not a canonical role: `ready-for-human` would ping the human for work that doesn't exist, and `wontfix` would resolve the ticket on upstream silence, which is not a decline. Genuine human work stays `ready-for-human` — this label never sweeps those.

- **Agent rules.** A triage round may read the watched upstream issue and may change labels **only along the routing below**, citing the upstream comment/URL that justifies the change; otherwise leave the label alone. Do not add `needs-triage` because the canonical roles are absent — this label replaces them for the ticket's current state. The AFK queue (`--label ready-for-agent` filter) never sees these tickets by construction.
- **Routing on upstream engagement.** Maintainer reply, PR invitation, or extension-hook pointer → relabel `ready-for-agent` or `ready-for-human` per who picks the work up. Explicit upstream decline → `wontfix`.
- **Exit ramp** (the label must not become a black hole): each triage round re-checks the watched upstream issue. Still silent ~2 weeks after the upstream filing → post one ping comment on the upstream issue. Still silent ~6 weeks after filing → close the ticket as `wontfix`, stating explicitly that upstream went silent (not declined) and that it reopens on engagement. Every ticket carrying this label must name its watched upstream issue (URL + re-check dates) in its own body or comments, so the parked state is readable without this doc.
