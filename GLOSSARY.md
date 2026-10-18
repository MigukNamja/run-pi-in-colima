# GLOSSARY

Canonical vocabulary for the two-mode sandbox install. Source: wayfinder map [#1](docs/specs/install-refactor.md).

**interactive install** — A sandbox provisioning (default mode of `bin/init-repo.sh`) in which a human drives pi inside the container via the TUI launcher (`bin/tui.sh` → `tui.mts`). Full QoL image: gh, extensions, context files, fd/rg/uv.

**AFK install** — A sandbox provisioning (`bin/init-repo.sh --afk`) for unattended runs via the stock Sandcastle runner (`npm run sandcastle`). Minimal image, stock `github-issues` tracker, parameterized stock `main.mts` (`maxIterations: 3`, `merge-to-head`).

**interactive image** — The Docker image built from `.sandcastle/Dockerfile`, tagged `sandcastle:<repo>`. Contains pi, gh, the 7 npm extensions, loose extensions, context files, `models.json`, `advisor.json`, fd/rg/uv.

**AFK image** — The Docker image built from `.sandcastle/Dockerfile.afk`, tagged `sandcastle:<repo>-afk`. Contains pi, the stock gh snippet, and `models.json` — nothing else.

**scaffold** — The `.sandcastle/` directory an installer provisions: mode files (owned per spec §5), shared files (`models.json`, `.env`, `.env.example`, `.gitignore`), and both Dockerfiles. Both modes coexist in one scaffold.

**parameterization pass** — The single generation-time edit set the AFK installer applies to stock-init output: thinking-as-model-suffix, `maxIterations: 3`, `branchStrategy: merge-to-head`, `docker({imageName})`, and the no-inheritance security guard. All stock syntax, hand-editable afterwards.
