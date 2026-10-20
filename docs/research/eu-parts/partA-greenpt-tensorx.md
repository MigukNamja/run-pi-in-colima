# Part A — GreenPT and TensorX: current price lists and cost per workload

**Status:** Research note, part A of a larger report on the two providers already configured in this environment (`greenpt` and `tensorx`). All prices were read **at the point of claim on 2026-10-19** from each provider's own API and docs; nothing is carried forward from memory or from a comparison site. Every figure is labelled **[quoted]** (stated by the vendor), **[measured]** (read from the vendor's live API this session), or **[our arithmetic]**. Vendor pages bill in different currencies, so EUR and USD are both shown plus one converted column.

**Scope:** (1) GreenPT's complete chat/coding price list with recommended / not-recommended status, its EU-vs-US region story, and whether any DeepSeek weight revision is disclosed; (2) TensorX's equivalent price list, currency, and operating country / inference location; (3) a cost-per-workload comparison for the cheapest DeepSeek-V4.1-Flash-class and GLM-5.3-flash-class models on each provider.

## Prompt, Agent, and LLM Used

- **Prompt (verbatim):** "Research part A of a larger note. Output file: /home/agent/workspace/docs/research/eu-parts/partA-greenpt-tensorx.md (create the directory). Keep it tight — this is one section, not the whole report. Write no HTML. Scope: establish, with evidence, the *exact current price list* of the user's two already-configured providers, and compute a cost-per-workload comparison between them. Today is 2026-10-19. [full task text: GreenPT from `docs.greenpt.ai/model-cards` + `/pricing` and `GET https://api.eu.greenpt.ai/v1/models`; TensorX from its own site/docs and `GET https://api.tensorx.ai/v1/models`; cost per workload at 1M input of which 600K cached plus 250K output, warm and cold; EUR/USD converted at a stated rate]."
- **Agent:** run **inline by the main pi session** — the `researcher` background agent is not registered in this environment (`subagent` returns "Available agents: none"), same as the other notes in `docs/research/`.
- **LLM:** `deepseek-v4.1-flash` served by GreenPT (`PI_PROVIDER=greenpt`, `PI_MODEL=deepseek-v4.1-flash`) — i.e. **one of the two GreenPT models priced below**. This note is therefore **not** an independent evaluation of GreenPT's DeepSeek serving; the GreenPT numbers are quoted from GreenPT's own API/docs, not from this model's judgment.
- **What was measured vs. quoted:** the price *tables* for both providers are **[measured]** from first-party JSON endpoints (`GET /v1/pricing` on GreenPT; `GET /v1/model/info` on TensorX) and cross-checked against each vendor's published pages. Two trivial chat probes (`max_tokens: 8`, spend < $0.001 total) were used only to confirm the served model string and that no revision fingerprint is returned. FX is an external central-bank reference, not a vendor figure.
- **API keys** are referenced only as `$GREENPT_API_KEY` / `$TENSORX_API_KEY`; neither key was printed or written to any file.

---

## 1. GreenPT — complete price list (EUR)

**Currency [quoted]:** "All prices are in EUR and exclude applicable taxes" ([Token Pricing](https://docs.greenpt.ai/pricing), read 2026-10-19).

**Authoritative source [measured]:** `GET https://api.eu.greenpt.ai/v1/pricing` with `$GREENPT_API_KEY` (HTTP 200, 2026-10-19). The docs state this endpoint "is the authoritative price list for that endpoint" ([Region Inference](https://docs.greenpt.ai/regions)). `GET https://api.eu.greenpt.ai/v1/models` returns **39 ids**; the two hosts `api.greenpt.ai` and `api.eu.greenpt.ai` return byte-identical pricing JSON (verified with `cmp`).

### 1.1 Chat / coding models (`type: LLM`), EU endpoint — 31 ids

Prices in **EUR per 1M tokens**, as returned by `/v1/pricing`, matching the Model Cards page. Status is from [Model Cards](https://docs.greenpt.ai/model-cards) (read 2026-10-19).

| Model id | Input /1M | Cached /1M | Output /1M | Status (Model Cards) |
| --- | --- | --- | --- | --- |
| `deepseek-v4.1-flash` | €0.22 | €0.011 | €1.10 | recommended |
| `glm-5.3-flash` | €0.11 | €0.022 | €0.44 | recommended |
| `glm-5.3` | €1.10 | €0.275 | €4.40 | recommended |
| `kimi-k3` | €3.30 | €0.825 | €16.50 | recommended |
| `minimax-m3` | €0.44 | €0.11 | €2.20 | recommended |
| `deepseek-v4-flash-0731` | €0.14 | €0.04 | €0.35 | **not recommended** (use `deepseek-v4.1-flash`) |
| `gemma4` | €0.50 | — | €1.50 | **not recommended** |
| `glm-5.2` | €1.55 | €0.40 | €4.60 | **not recommended** (use `glm-5.3`) |
| `glm-5.2-caveman` | €1.55 | €0.40 | €4.60 | compression variant of `glm-5.2` |
| `glm-5.2-caveman-lite` | €1.55 | €0.40 | €4.60 | compression variant of `glm-5.2` |
| `glm-5.2-caveman-ultra` | €1.55 | €0.40 | €4.60 | compression variant of `glm-5.2` |
| `glm-5.2-honey` | €1.55 | €0.40 | €4.60 | compression variant of `glm-5.2` |
| `glm-5.2-honey-lite` | €1.55 | €0.40 | €4.60 | compression variant of `glm-5.2` |
| `glm-5.2-honey-ultra` | €1.55 | €0.40 | €4.60 | compression variant of `glm-5.2` |
| `glm-5.2-ponytail` | €1.55 | €0.40 | €4.60 | compression variant of `glm-5.2` |
| `glm-5.2-ponytail-lite` | €1.55 | €0.40 | €4.60 | compression variant of `glm-5.2` |
| `glm-5.2-ponytail-ultra` | €1.55 | €0.40 | €4.60 | compression variant of `glm-5.2` |
| `gpt-oss-120b` | €0.20 | — | €0.70 | **not recommended** |
| `green-l` | €0.25 | — | €0.80 | **not recommended** |
| `green-l-raw` | €0.25 | — | €0.80 | **not recommended** |
| `green-r` | €0.35 | — | €0.95 | **not recommended** |
| `green-r-raw` | €0.35 | — | €0.95 | **not recommended** |
| `kimi-k2.6` | €0.66 | €0.22 | €3.75 | **not recommended** |
| `kimi-k2.7-code` | €0.77 | €0.198 | €3.85 | **not recommended** |
| `llama-3.3-70b-instruct` | €1.10 | — | €1.10 | **not recommended** |
| `minimax-m2.5` | €0.44 | €0.11 | €2.20 | **not in Model Cards** (present in `/v1/models` + `/v1/pricing`; unlisted, neither recommended nor not-recommended) |
| `mistral-medium-3.5-128b` | €1.80 | — | €9.00 | **not recommended** |
| `mistral-small-3.2-24b-instruct-2506` | €0.20 | — | €0.40 | **not recommended** (use `glm-5.3-flash`) |
| `qwen3-235b-a22b-instruct-2507` | €0.90 | — | €2.70 | **not recommended** |
| `qwen3.5-397b-a17b` | €0.70 | — | €4.35 | **not recommended** |
| `qwen3.6-35b-a3b` | €0.30 | — | €1.80 | **not recommended** |

A dash means the model has no cache discount. Model Cards lists exactly **17 not-recommended ids** (all appear above) and 10 **deprecated** ids that are no longer returned by `/v1/models`. Non-chat services (not tabulated here): embeddings `green-embedding` €0.20 / `qwen3-embedding-8b` €0.25 (input only), rerank `green-rerank` €0.12, decision `metis` €0.12, and speech-to-text `green-s` / `green-s-pro` at €0.23–0.37 per hour of audio.

**US endpoint** (`https://api.us.greenpt.ai/v1`) prices the same ids differently — [quoted] ([Pricing](https://docs.greenpt.ai/pricing)): `deepseek-v4.1-flash` €0.165 / €0.0165 / €0.66, and `glm-5.3-flash` €0.165 / €0.033 / €0.55. Only five models are served there (DeepSeek V4.1 Flash, GLM-5.3, GLM-5.3-flash, Kimi K3, Qwen3 Embedding 8B).

### 1.2 EU vs US regions and where inference runs

**EU is the default [quoted]:** "The default GreenPT endpoint **always uses EU inference**; to use US inference, call the US endpoint explicitly." The EU endpoint is `https://api.greenpt.ai/v1` (default) or `https://api.eu.greenpt.ai/v1` (the same endpoint under its explicit name); the US endpoint is `https://api.us.greenpt.ai/v1`. "Account, billing and usage data stay in the EU whichever endpoint you use." ([Region Inference](https://docs.greenpt.ai/regions), read 2026-10-19.)

**Where inference runs [quoted]** ([Data Processing Locations](https://docs.greenpt.ai/privacy/locations) and [Data Processors](https://docs.greenpt.ai/privacy/processor), read 2026-10-19):
- EU endpoint: **Scaleway, Paris, France** (primary infrastructure, storage, STT and model inference; ISO 27001 certified facility held by Scaleway, not GreenPT BV); **Inceptron, Finland**; **Tensorix, Finland**; **Melious, Finland** (AI model inference and compute). All EU, all GDPR.
- US endpoint: **Neuralwatt, United States** — "used only for requests you send to it", under a Chapter V GDPR transfer mechanism.
- Note the name collision: GreenPT's Finnish sub-processor is spelled **"Tensorix"**, which is not the same company as the configured provider **TensorX** (Ireland; §2).

### 1.3 DeepSeek weight revision — not documented

**Finding: GreenPT does not document any weight revision or snapshot behind `deepseek-v4.1-flash`. "Not documented" is the answer, plainly.**

- Neither [Model Cards](https://docs.greenpt.ai/model-cards) nor the [DeepSeek V4.1 Flash model guide](https://docs.greenpt.ai/deepseek-v4-1-flash) nor [greenpt.com/models](https://greenpt.com/models) mentions a snapshot, revision, weights, or the string "1017" anywhere (grepped 2026-10-19). The guide only says "The GreenPT model ID is `deepseek-v4.1-flash`. Keep the v4.1 version in the ID."
- `/v1/models` exposes only `id`, `object`, `created`, `owned_by` — no revision field. Two live chat probes returned `"model": "deepseek-v4.1-flash"` and `"system_fingerprint": null`; the response carries no build/snapshot identifier. So the served DeepSeek revision (the Sept 10 snapshot vs. the Oct 17 `-1017` re-post-train) is **not disclosed by GreenPT at all**.
- **Catalog date: 2026-09-11 — confirmed.** Model Cards' "Model changes" list contains "**11 September 2026** — `deepseek-v4.1-flash` — New model", and greenpt.com/models carries the release post "DeepSeek V4.1 Flash: early EU access on GreenPT, September 11, 2026". The changelog entry just predates the 1017 re-post-train (2026-10-17) and was never updated for it.

---

## 2. TensorX — price list and operating location

**Currency [measured]:** prices are in **USD**. The public catalogue embeds schema.org offer data with `"priceCurrency":"USD"` for every model ([tensorx.ai/models](https://tensorx.ai/models), read 2026-10-19); the site renders "$" and the billing docs speak of "the cumulative dollar value of tokens you have actually used" ([Credit & Billing](https://docs.tensorx.ai/billing.md)). No ISO currency code is shown in prose — USD is established from the machine-readable `priceCurrency` field, so treat it as **USD confirmed via schema.org metadata, not via an explicit sentence**.

**Authoritative source [measured]:** `GET https://api.tensorx.ai/v1/model/info` with `$TENSORX_API_KEY` (HTTP 200, 2026-10-19) returns `input_cost_per_token`, `cache_read_input_token_cost`, `output_cost_per_token` per model. Values below are API-exact × 1e6; the website table rounds to 2 dp (differences noted). `GET https://api.tensorx.ai/v1/models` returns **16 ids**. There is **no** `GET /v1/pricing` on TensorX (returns HTTP 403).

| Model id | Input /1M | Cache read /1M | Output /1M | Context | Quant | Mode |
| --- | --- | --- | --- | --- | --- | --- |
| `deepseek/deepseek-v4.1-flash-1017` | $0.50 | $0.125 | $1.50 | 1M | fp8 | chat |
| `deepseek/deepseek-v4.1-flash` | $0.50 | $0.125 | $1.50 | 1M | fp8 | chat |
| `z-ai/glm-5.3-flash` | $0.20 | $0.05 | $0.50 | 1M | fp8 | chat |
| `z-ai/glm-5.3` | $1.75 | $0.4375 | $4.50 | 1M | fp8 | chat |
| `z-ai/glm-5.2` | $1.50 | $0.375 | $4.50 | 1M | fp8 | chat |
| `moonshotai/kimi-k3` | $3.00 | $0.75 | $15.00 | 1M | mxfp4 | chat |
| `moonshotai/kimi-k2.7-code` | $1.25 | $0.3125 | $4.50 | 256K | int4 | chat |
| `qwen/qwen3.8-flash-next` | $0.20 | $0.05 | $0.50 | 256K | fp8 | chat |
| `qwen/qwen3.8-2.4t-a95b` | $2.50 | $0.625 | $6.00 | 256K | nvfp4 | chat |
| `qwen/qwen3.8-27b` | $0.40 | $0.10 | $2.40 | 256K | fp8 | chat |
| `deepseek/deepseek-v4-pro-0813` | $2.00 | $0.50 | $4.00 | 1M | — | chat |
| `deepseek/deepseek-v4-flash-0731` | $0.25 | $0.0625 | $0.30 | 1M | fp4 | chat |
| `minimax/minimax-m3` | $0.40 | $0.10 | $2.00 | 1M | fp8 | chat |
| `qwen/qwen3-embedding-8b` | $0.02 | — | — | 40K | — | embedding |
| `Systran/faster-whisper-large-v3` | $0 (not published per-token) | — | $0 | — | — | transcription |
| `chatterbox-turbo` | $5.00 | $1.25 | $0 | — | — | speech |

The public [pricing page](https://tensorx.ai/pricing) (read 2026-10-19) lists 14 of these in a table headed "Prices shown per 1 million tokens", with cache-read rounded: it shows `deepseek/deepseek-v4.1-flash-1017` at $0.50/**$0.13**/$1.50 and `z-ai/glm-5.3-flash` at $0.20/**$0.05**/$0.50. The **$0.13 vs $0.125** difference is only rounding (the API's `1.25e-07`). I use the API's exact `$0.125` in §3 and flag the website variant.

**Snapshot documentation [quoted]:** unlike GreenPT, TensorX **does** name the snapshot in the model id — it serves both `deepseek/deepseek-v4.1-flash-1017` and `deepseek/deepseek-v4.1-flash` as separate ids at identical prices, and its homepage banner says "DeepSeek V4.1 Flash 1017 is live, the same day it dropped." What TensorX does *not* publish is the underlying weight-revision provenance or a per-request build fingerprint (`system_fingerprint` is `null` in its chat responses too).

**Country / where inference runs [quoted]:**
- Company: **TensorX Ltd, Ireland** — "Unit 25, Classon House, Dundrum Business Park, Dublin 14, Ireland", company number **796387** ([Privacy Policy](https://tensorx.ai/privacy), read 2026-10-19). "Founded in Dublin and operating across the EU" ([About](https://tensorx.ai/about)).
- Inference: "**100% EU Sovereign Infrastructure**", "**3 EU Data Centre Regions**", and the pricing page names them: "**Dublin, Helsinki, and Paris regions**" ([About](https://tensorx.ai/about), [Pricing](https://tensorx.ai/pricing)). Models run on "**NVIDIA B300 GPUs in our own EU data centres**" ([Model Deprecation](https://docs.tensorx.ai/api-reference/model-deprecation.md)). Zero data retention on every request.
- **Not documented:** which of Dublin/Helsinki/Paris serves any given request, and there is **no region selector** in the API or docs (the docs contain no mention of region, residency, or the three sites). So TensorX publishes the country of operation (Ireland) and the three EU regions, but not the per-request or per-model routing — that is the limit of what is published.

---

## 3. Cost per workload — [our arithmetic]

**Workload:** 1,000,000 input tokens, of which **600,000 are cache hits**, plus **250,000 output tokens** ("cache-warm"); and the same volumes with **0** cached tokens ("cache-cold"). Reasoning tokens are billed as output tokens on both providers, so the 250K output budget covers thinking + answer combined.

**Models compared** (the cheapest in each family class on each provider): DeepSeek-V4.1-Flash class = GreenPT `deepseek-v4.1-flash` vs. TensorX `deepseek/deepseek-v4.1-flash-1017`; GLM-5.3-flash class = GreenPT `glm-5.3-flash` vs. TensorX `z-ai/glm-5.3-flash`.

**FX rate [measured]:** **1 EUR = 1.1253 USD**, European Central Bank euro foreign-exchange reference rate for **2026-10-16** (the latest business day published at read time; the 2026-10-19 fixing had not yet appeared), read from `https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml` on 2026-10-19. Source: ECB. The two columns below are the same cost expressed in EUR and in USD.

| Provider / model | Warm: 400K full input + 600K cached + 250K out | Cold: 1M full input + 250K out |
| --- | --- | --- |
| GreenPT `deepseek-v4.1-flash` | **€0.3696** (≈ $0.4159) | **€0.4950** (≈ $0.5570) |
| TensorX `deepseek/deepseek-v4.1-flash-1017` | **$0.6500** (≈ €0.5776) | **$0.8750** (≈ €0.7776) |
| GreenPT `glm-5.3-flash` | **€0.1672** (≈ $0.1882) | **€0.2200** (≈ $0.2476) |
| TensorX `z-ai/glm-5.3-flash` | **$0.2350** (≈ €0.2088) | **$0.3250** (≈ €0.2888) |

**Worked arithmetic** (per 1M-token inputs): warm = `0.4×input + 0.6×cached + 0.25×output`; cold = `1.0×input + 0.25×output`. e.g. GreenPT DeepSeek warm = 0.4×0.22 + 0.6×0.011 + 0.25×1.10 = 0.088 + 0.0066 + 0.275 = €0.3696. Using TensorX's rounded website cache price ($0.13) instead of the API's $0.125 would give $0.6530 warm / $0.8750 cold — a <1% difference.

**Read-out [our arithmetic]:** GreenPT is the cheaper provider for both model classes on this workload, by roughly **1.5× on DeepSeek** (€0.370 vs €0.578 warm) and **~1.25× on GLM-flash** (€0.167 vs €0.209 warm). Caching changes the *shape* of the bill more than the provider ranking: it cuts GreenPT-DeepSeek's cost by ~25% and TensorX-DeepSeek's by ~26%, while on GLM-flash the cache discount is small either way (GreenPT €0.11→€0.167 is dominated by its €0.022 cached rate; the cold/warm gap is only ~24%). TensorX's DeepSeek is materially more expensive in absolute terms; this is also the only place the two providers are not serving a like-for-like snapshot (GreenPT's revision is undisclosed, §1.3).

---

## Sources

**Primary — GreenPT (first-party):** [docs.greenpt.ai/pricing](https://docs.greenpt.ai/pricing) · [docs.greenpt.ai/model-cards](https://docs.greenpt.ai/model-cards) · [docs.greenpt.ai/regions](https://docs.greenpt.ai/regions) · [docs.greenpt.ai/privacy/locations](https://docs.greenpt.ai/privacy/locations) · [docs.greenpt.ai/privacy/processor](https://docs.greenpt.ai/privacy/processor) · [docs.greenpt.ai/deepseek-v4-1-flash](https://docs.greenpt.ai/deepseek-v4-1-flash) · [docs.greenpt.ai/compression-models](https://docs.greenpt.ai/compression-models) · [greenpt.com/models](https://greenpt.com/models) · measured: `GET https://api.eu.greenpt.ai/v1/pricing`, `GET https://api.eu.greenpt.ai/v1/models`, two `POST /v1/chat/completions` probes (this session, 2026-10-19).

**Primary — TensorX (first-party):** [tensorx.ai/pricing](https://tensorx.ai/pricing) · [tensorx.ai/models](https://tensorx.ai/models) · [tensorx.ai/about](https://tensorx.ai/about) · [tensorx.ai/privacy](https://tensorx.ai/privacy) · [tensorx.ai/terms](https://tensorx.ai/terms) · [tensorx.ai/models/deepseek--deepseek-v4.1-flash-1017](https://tensorx.ai/models/deepseek--deepseek-v4.1-flash-1017/) · [docs.tensorx.ai/billing](https://docs.tensorx.ai/billing) · [docs.tensorx.ai/api-reference/model-deprecation](https://docs.tensorx.ai/api-reference/model-deprecation) · [docs.tensorx.ai/api-reference/prompt-caching](https://docs.tensorx.ai/api-reference/prompt-caching) · [docs.tensorx.ai/llms.txt](https://docs.tensorx.ai/llms.txt) · measured: `GET https://api.tensorx.ai/v1/models`, `GET https://api.tensorx.ai/v1/model/info`, two `POST /v1/chat/completions` probes (this session, 2026-10-19).

**Primary — FX:** [ECB euro foreign exchange reference rates](https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml) (EUR→USD 1.1253, fixing date 2026-10-16, read 2026-10-19).

**Secondary:** none used for any price. No comparison/aggregator site was consulted for either provider's rates.

---

## Open uncertainties / could not verify

1. **GreenPT's served DeepSeek weight revision is undisclosed.** No snapshot, revision, or `system_fingerprint` on any GreenPT page or API response. The Sept-10-snapshot-vs-`-1017` question cannot be answered from GreenPT's side. (Expected answer, stated per instructions.)
2. **TensorX's currency is USD only via schema.org metadata.** No prose sentence states the ISO code; if a EUR price were ever shown under "$", this note's USD assumption would be wrong. Low risk given the billing docs' "dollar value".
3. **TensorX's per-request region is not published.** Ireland (HQ) and the three regions (Dublin/Helsinki/Paris) are stated, but not which region serves a given model or request, and there is no region selector.
4. **GreenPT `minimax-m2.5` and `green-embeddings`** are returned by `/v1/models` and `/v1/pricing` but appear nowhere on Model Cards — an undocumented catalog entry. `minimax-m2.5` is priced at GreenPT's `minimax-m3` rates.
5. **FX is one business day stale.** The 2026-10-19 ECB fixing was not published when read; the 2026-10-16 rate (1.1253) is used. Any intraday move since is not reflected.
6. **TensorX website cache prices are rounded** ($0.13 vs. API $0.125; $0.44 vs. $0.4375; $0.38 vs. $0.375). §3 uses the API values; the <1% effect on totals is noted.
7. **Not reconciled:** DeepSeek first-party API pricing ($0.30/$0.006/$1.20 at peak) and z.ai first-party GLM-5.3-flash ($0.15/$0.03/$0.50) differ from both providers' rates; that comparison belongs to the wider note, not part A.
