# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root, or
- **`GLOSSARY-MAP.md`** at the repo root if it exists: it points at one `GLOSSARY.md` per context. Read each one relevant to the topic.
- **The tests for the area you're about to touch**: they, and the code they pin, are the record of what the area does.
- **`docs/agents/prefill.md`**: read it before measuring or trimming the session prompt prefix — the cold-prefix measurement command, the recorded baseline, and the lever table.

If any of these files don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates them lazily when terms actually get resolved.

## File structure

Single-context repo: one `GLOSSARY.md` at the root, and `src/` beside it. Vocabulary lives in the glossary and nowhere else; behaviour lives in code and tests.

## Where a decision goes

A decision goes in a test that pins it, in the code that enacts it, or in the commit message that explains why. It never goes in a new document: the repo's Markdown is a closed inventory (`.github/scripts/doc-scope.json`), and a new file there is refused.

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Contradicting the code

If your output contradicts what the code and its tests do, that is a code question — say so, and treat the code as the claim under scrutiny.
