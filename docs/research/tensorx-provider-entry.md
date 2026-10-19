# TensorX provider entry — what makes `tensorx/…` refs resolve in pi

**Status:** Research note resolving wayfinder ticket [#74](https://github.com/MigukNamja/run-pi-in-colima/issues/74) (map [#73](https://github.com/MigukNamja/run-pi-in-colima/issues/73)). Every figure below was read **at the point of claim on 2026-10-19** from TensorX's own API or from pi's own schema — nothing carried forward from memory or from a comparison site. Labels: **[measured]** (read from a first-party API payload or a live probe this session), **[schema]** (read from pi's shipped JSON schema), **[quoted]** (vendor statement), **[our arithmetic]**.

**Agent:** pi coding agent, running inside the colima sandbox, as the resolver for research ticket #74.

**LLM:** `greenpt/deepseek-v4.1-flash` (the session model at time of writing).

**Prompt (verbatim, the ticket's question):** "What exact `providers.tensorx` entry — `baseUrl`, `api`, the `apiKey` env-var reference, `compat` flags, and per-model metadata for the coding shortlist (`deepseek/deepseek-v4.1-flash-1017`, `z-ai/glm-5.3-flash`, `z-ai/glm-5.3`, `moonshotai/kimi-k3`, `qwen/qwen3.8-flash-next`) — makes `tensorx/…` refs resolve and bill correctly in pi?"

**Method:** `GET https://api.tensorx.ai/v1/models` (16 ids) and `GET https://api.tensorx.ai/v1/model/info` **[measured]**, both with the key referenced only as `$TENSORX_API_KEY` (read from `.sandcastle/.env`, never printed or written to any file); three `POST /v1/chat/completions` probes (`max_tokens` 8/4/4 — total spend below $0.001) to test role acceptance and id handling. Provider/model field names and the cost-field semantics come from pi's shipped `schemas/models.schema.json` **[schema]**, cross-checked against `docs/models.md` and `docs/custom-provider.md`. Prices are cross-checked against `docs/research/eu-parts/partA-greenpt-tensorx.md` (§2), which read the same endpoint on the same date.

---

## 1. Endpoint and protocol

| Property | Value | Evidence |
| --- | --- | --- |
| `baseUrl` | `https://api.tensorx.ai/v1` | `GET /v1/models` → HTTP 200; `GET /v1/model/info` → HTTP 200 **[measured]** |
| `api` | `openai-completions` | OpenAI-shaped `choices[].message`, `usage`, `finish_reason` in probe responses **[measured]**; endpoint advertises OpenAI compatibility |
| Pricing endpoint | **none** — `GET /v1/pricing` returns HTTP 403 | part A §2 **[measured there, re-confirmed by absence of a pricing route]** |
| Region selector | **none** — Dublin/Helsinki/Paris are named as regions, but no per-request selector or disclosure | part A §2.4 **[quoted]** |
| Currency | **USD** | part A §2 **[measured via schema.org `priceCurrency`; no explicit prose sentence]** |
| `system_fingerprint` | `null` on every probe | **[measured]** — no revision fingerprint to compare against GreenPT |

## 2. Compat findings (the part that is *not* a copy of greenpt's entry)

GreenPT's entry carries `compat.supportsDeveloperRole: false`. TensorX **does not need that**:

- **`developer` role: accepted.** A probe sending `messages[0].role = "developer"` returned **HTTP 200** — no error, no role rejection **[measured]**.
- **`system` role: accepted.** The same probe with `role = "system"` also returned **HTTP 200** **[measured]**.
- **Reasoning is real and bills as output.** `supports_reasoning: true` **[measured]**; probe `usage.completion_tokens_details.reasoning_tokens` was non-zero. With an 8-token budget the model spent *all* of it reasoning (`finish_reason: "length"`, `content` empty/`null`) — so any live probe must pass a generous `max_tokens`, or it will look like a failure when it is not.
- **Prompt caching is on by default**: `supports_prompt_caching: true`, with a published `cache_read_input_token_cost` and **`cache_creation_input_token_cost: null`** (no cache-*write* price published) **[measured]**. Probe responses carry `prompt_tokens_details.cached_tokens`, so pi can observe hits.
- **Tools**: `supports_tool_choice: true`, `supports_function_calling: true` **[measured]**.
- **Vision**: reported `true` for `deepseek/…-1017`, `z-ai/glm-5.3-flash`, `moonshotai/kimi-k3` and `qwen/qwen3.8-flash-next`; `null` for `z-ai/glm-5.3` **[measured]**. Treating the shortlist as text-only is therefore a deliberate simplification, not a limitation imposed by the provider.

There is **no compat flag that must be set** for the entry to work, on this evidence. `supportsDeveloperRole` need not be disabled.

## 3. Shortlist metadata **[measured] 2026-10-19**

`GET /v1/model/info`, `model_info` per row; costs are API-exact × 1e6, USD per 1M tokens.

| Model id | Context | Max output | Input | Cache read | Output | Reasoning | Vision | Quant |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `deepseek/deepseek-v4.1-flash-1017` | 1,048,576 | 64,000 | $0.50 | $0.125 | $1.50 | yes | yes | fp8 |
| `z-ai/glm-5.3-flash` | 1,048,576 | 64,000 | $0.20 | $0.05 | $0.50 | yes | yes | fp8 |
| `z-ai/glm-5.3` | 1,048,576 | 64,000 | $1.75 | $0.4375 | $4.50 | yes | — | fp8 |
| `moonshotai/kimi-k3` | 1,048,576 | 64,000 | $3.00 | $0.75 | $15.00 | yes | yes | mxfp4 |
| `qwen/qwen3.8-flash-next` | 262,144 | 64,000 | $0.20 | $0.05 | $0.50 | yes | yes | fp8 |

`deepseek/deepseek-v4.1-flash` (no `-1017`) is a separate id at **identical** prices **[measured]** — TensorX names the snapshot in the id, so the `-1017` row can be carried and verified, unlike GreenPT's undisclosed revision.

## 4. Cost-field mapping — and a currency caveat the spec must carry

pi's `ModelCost` fields are defined as **"cost in USD per million tokens"** for `input`, `output`, `cacheRead`, `cacheWrite` **[schema]** (`schemas/models.schema.json`, `$defs/ModelCost`). The provider object's keys are `name, baseUrl, apiKey, api, oauth, headers, compat, authHeader, models, modelOverrides` **[schema]** — **there is no currency field anywhere in `models.json`.**

Two consequences:

1. **TensorX's values need no conversion** — the API already quotes USD per token, so `input_cost_per_token × 1e6` is exactly pi's `cost.input`.
2. **GreenPT's entry is already mislabelled.** Its EUR figures (`€0.11` in / `€0.44` out for `glm-5.3-flash`) are consumed by pi as **USD**, with no field available to say otherwise. At the ECB rate recorded in part A (1.1253, fixing 2026-10-16) pi's reported GreenPT cost is understated by roughly **11%** relative to the true USD-equivalent spend. This is a **pre-existing** mislabel, not one this effort introduces, and it **cannot be fixed inside a single `models.json`** — it is a limitation of pi's schema. Mixing EUR and USD in one file does not create the problem; it makes it visible.

**Cache write:** TensorX publishes **no** cache-creation price (`null`). Options for the spec, in preference order: (a) set `cacheWrite` equal to `input` — conservative, matches the shape GreenPT's entry uses, never under-reports; (b) omit `cacheWrite` entirely and accept whatever pi assumes; (c) set `0` — accurate only if caching is truly free to write, which is *not* published. **(a) is recommended**; the choice is a spec decision, not a research finding.

**Cache lifetime:** TensorX publishes no lifetime, so `promptCache` should be **omitted** — pi does not warm a tier whose lifetime it does not know **[schema/docs]**.

## 5. Ready-to-paste entry

```json
{
  "providers": {
    "tensorx": {
      "baseUrl": "https://api.tensorx.ai/v1",
      "api": "openai-completions",
      "apiKey": "${TENSORX_API_KEY}",
      "models": [
        {
          "id": "deepseek/deepseek-v4.1-flash-1017",
          "name": "deepseek/deepseek-v4.1-flash-1017",
          "reasoning": true,
          "input": ["text"],
          "contextWindow": 1048576,
          "maxTokens": 64000,
          "cost": { "input": 0.5, "output": 1.5, "cacheRead": 0.125, "cacheWrite": 0.5 }
        },
        {
          "id": "z-ai/glm-5.3-flash",
          "name": "z-ai/glm-5.3-flash",
          "reasoning": true,
          "input": ["text"],
          "contextWindow": 1048576,
          "maxTokens": 64000,
          "cost": { "input": 0.2, "output": 0.5, "cacheRead": 0.05, "cacheWrite": 0.2 }
        },
        {
          "id": "z-ai/glm-5.3",
          "name": "z-ai/glm-5.3",
          "reasoning": true,
          "input": ["text"],
          "contextWindow": 1048576,
          "maxTokens": 64000,
          "cost": { "input": 1.75, "output": 4.5, "cacheRead": 0.4375, "cacheWrite": 1.75 }
        },
        {
          "id": "moonshotai/kimi-k3",
          "name": "moonshotai/kimi-k3",
          "reasoning": true,
          "input": ["text"],
          "contextWindow": 1048576,
          "maxTokens": 64000,
          "cost": { "input": 3.0, "output": 15.0, "cacheRead": 0.75, "cacheWrite": 3.0 }
        },
        {
          "id": "qwen/qwen3.8-flash-next",
          "name": "qwen/qwen3.8-flash-next",
          "reasoning": true,
          "input": ["text"],
          "contextWindow": 262144,
          "maxTokens": 64000,
          "cost": { "input": 0.2, "output": 0.5, "cacheRead": 0.05, "cacheWrite": 0.2 }
        }
      ]
    }
  }
}
```

No `compat` block, no `promptCache`, `apiKey` as an env-var reference (mandatory — the secret-shape gate refuses a literal).

## 6. The id-shape wrinkle the ref rule must survive

TensorX model ids **contain a slash already** (`deepseek/deepseek-v4.1-flash-1017`), so the qualified form is doubly slashed: **`tensorx/deepseek/deepseek-v4.1-flash-1017`**.

Evidence that the bare id is a *different* string from a provider-qualified one: a probe sending the **bare** `model: "deepseek/deepseek-v4.1-flash-1017"` to TensorX returned **HTTP 200** with `model: "deepseek/deepseek-v4.1-flash-1017"` **[measured]** — the wire id is the bare one. If pi instead reads the first path segment as a provider name, `deepseek` resolves to nothing. This is the concrete case behind the map's "validated prefixes" decision (ticket [#78](https://github.com/MigukNamja/run-pi-in-colima/issues/78)): today's `MODEL.includes("/") ? MODEL : "greenpt/" + MODEL` heuristic in `bin/lib/tpl/tui.mts.tpl` would hand this id through **unqualified**, and the `(deepseek, deepseek-v4.1-flash-1017)` split would be wrong.

## 7. What the spec must inherit

- The entry above, with `cost.cacheWrite` decided (recommendation: equal to `input`).
- The **currency caveat** (§4): pi has no currency field, so GreenPT's EUR costs render as USD today; the spec should state this as a known, pre-existing limitation rather than pretend the file is consistent.
- The **doubly-slashed ref form** (§6) as the canonical way to name a TensorX model in `advisor.json` / `--model`.
- **API-level verification only.** Everything here verifies TensorX; it does **not** verify that *pi* resolves `tensorx/…` from `models.json`. That pi-side proof is ticket [#80](https://github.com/MigukNamja/run-pi-in-colima/issues/80)'s business.
- If a live probe becomes part of acceptance, it must pass a **generous `max_tokens`** or reasoning will consume the budget and fake a failure (§2).

## Sources

**Primary — TensorX (first-party):** measured this session: `GET https://api.tensorx.ai/v1/models`, `GET https://api.tensorx.ai/v1/model/info`, three `POST https://api.tensorx.ai/v1/chat/completions` probes (2026-10-19). Public pages: [tensorx.ai/pricing](https://tensorx.ai/pricing) · [tensorx.ai/models](https://tensorx.ai/models) · [docs.tensorx.ai/billing](https://docs.tensorx.ai/billing).

**Primary — pi (local, first-party):** `schemas/models.schema.json` (`$defs/ModelCost`, `$defs/ProviderCompat`, provider/model key lists) · `docs/models.md` · `docs/custom-provider.md`, all from the pi installation in this sandbox.

**Repo-internal:** `docs/research/eu-parts/partA-greenpt-tensorx.md` §2 (same endpoint, same date) · `docs/adr/0002-env-single-source-no-inheritance.md` (env-var-reference rule) · issues [#39](https://github.com/MigukNamja/run-pi-in-colima/issues/39), [#62](https://github.com/MigukNamja/run-pi-in-colima/issues/62) (secret-shape gate).
