# Part B — EU-native providers: per-token serving of the target open-weight models

**Status:** Research note, part B of a larger report on European-headquartered per-token inference providers. All prices were read **at the point of claim on 2026-10-19** from each provider's own pages, docs, price-list PDFs, or first-party JSON APIs; nothing is carried forward from memory or from a comparison site. Every figure is labelled **[quoted]** (stated by the vendor), **[measured]** (read from the vendor's live API or parsed from its own page payload this session), or **[our arithmetic]**. Vendors bill in different currencies; cross-currency comparisons use one explicitly stated FX reference (below). Companies that turn out to be GPU-rental-only, closed-models-only, or not EU-headquartered are disposed of in one line each, as instructed.

**FX [measured]:** 1 EUR = 1.1253 USD, ECB reference rate for 2026-10-16, fetched 2026-10-19 from `https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD` (Frankfurter mirrors ECB data). All `$`-figures after a `≈` in this note are **[our arithmetic]** conversions at this rate.

**Scope of "EU-native" used here:** headquarters inside the European Union. Nebius (Netherlands) qualifies; Prem AI (Switzerland) does not and is flagged; one near-miss is included because it materially answers the questions asked of this part.

## Prompt, Agent, and LLM Used

- **Prompt (verbatim):** "Write `/home/agent/workspace/docs/research/eu-parts/partB-eu-native-providers.md` (directory exists): one section of a larger report on European-headquartered per-token inference providers for open-weight LLMs. No HTML. Today is 2026-10-19. Must cover Nebius AI Studio, Scaleway Generative APIs, OVHcloud AI Endpoints, Mistral La Plateforme, IONOS AI Model Hub, STACKIT, Gcore, DataCrunch, Genesis Cloud, Aleph Alpha, LightOn, Prem AI (+ any other EU provider found). Per provider: HQ country; inference location + EU residency (quote their wording); per-1M-token input/cached/output prices w/ currency+URL+read date for: DeepSeek-V4.1-Flash (note any -1017 id), GLM-5.3 / glm-5.3-flash, Kimi K3, MiniMax M2.5/M3, Qwen3.5-397B-A17B, Qwen3.6-35B-A3B, Mistral Medium 3.5, Llama 3.3 70B, GPT-OSS-120B, Gemma 4, embeddings bge-multilingual-gemma2 + qwen3-embedding-8b. Batch/off-peak discounts. Rules: primary sources only, paste exact price rows, else "not offered"/"unverified" (with reason); don't confuse page dates with read dates. Specifically resolve: (a) Nebius DeepSeek V4.1-Flash / GLM-5.3-class availability, price, EU-hosted? (b) Scaleway's own prices for comparable models (GreenPT runs on Scaleway Paris + Finland). If a company is GPU-rental-only or closed-models-only, say so in one line. Final chat reply: <300 words."
- **Agent:** run by the pi coding agent researching against primary sources; same toolchain as Part A. No third-party per-token API keys were used or needed: every price in this note comes from public pages, public documents, or unauthenticated first-party API/JSON endpoints. The only API keys in this environment (`$GREENPT_API_KEY`, `$TENSORX_API_KEY`, see Part A) were never printed or written to any file.
- **LLM:** `z-ai/glm-5.3-flash` served by TensorX (`PI_PROVIDER=tensorx`, `PI_MODEL=z-ai/glm-5.3-flash`) — i.e. the same model family priced below. Vendor numbers are quoted from vendors' own sources, not from this model's judgment.
- **What was measured vs. quoted:** Nebius prices/regions are **[measured]** from Nebius's own JSON endpoint (`https://tokenfactory.nebius.com/api/public/models_info`, 28 model entries). Scaleway, OVHcloud, IONOS, STACKIT, Mistral, Prem, LightOn, Aleph Alpha, Gcore rows are **[quoted]** from each vendor's own price tables (HTML parsed from the vendor's own page payload where the page is JavaScript-rendered). Genesis Cloud could not be read at all (site returning HTTP 522 all day on 2026-10-19) → **unverified**.

---

## 1. Nebius (Token Factory / AI Studio) — Netherlands

**HQ [quoted]:** "Based in Amsterdam. Listed on Nasdaq. Operating worldwide." and "listed on Nasdaq (NBIS) and headquartered in Amsterdam" ([nebius.com/about](https://nebius.com/about), read 2026-10-19).

**Inference location + residency [measured]:** the authoritative model-info JSON (`https://tokenfactory.nebius.com/api/public/models_info`, read 2026-10-19, 28 entries) carries a `regions` array per model flavor with named region + ISO country code. Host全资 rows relevant to this report (USD per 1M tokens; the payload has **no cached-input price field at all**):

| Nebius model name | Input | Output | Region (name, country) |
| --- | --- | --- | --- |
| DeepSeek V4.1 Flash | $0.30 | $1.20 | `us-north1`, **US** |
| DeepSeek-V4-Flash-0731 | $0.14 | $0.28 | `us-central1`, US |
| DeepSeek-V4-Pro | $1.75 | $3.50 | `uk-south1`, UK |
| DeepSeek-V4-Pro-0813 | $1.32 | $3.96 | `uk-south1`, UK |
| GLM-5.3 | $1.40 | $4.40 | `us-north1`, **US** |
| GLM-5.3-Flash | $0.15 | $0.50 | `us-north1`, **US** |
| GLM-5.2 | $1.40 | $4.40 | `uk-south1`, UK |
| GLM-5.1 | $1.40 | $4.40 | `eu-north1`, FI |
| Kimi-K3 | $3.00 | $15.00 | `eu-west2`, **FR** |
| Kimi-K2.6 / Kimi-K2.7-Code | $0.95 | $4.00 | `us-central1`, US |
| MiniMax-M3 | $0.30 | $1.20 | `us-central1`, US |
| Qwen3.5-397B-A17B | $0.60 | $3.60 | `eu-north1`, FI |
| Qwen3.8-27B | $0.45 | $3.00 | `us-central1`, US |
| gpt-oss-120b | $0.15 | $0.60 | `eu-north1`, FI |
| Gemma-3-27b-it | $0.10 | $0.30 | `eu-north1`, FI |
| Qwen3-Embedding-8B | $0.01 | $0 | `eu-north1`, FI |

**Model-name note [measured]:** Nebius lists the model as **"DeepSeek V4.1 Flash"** (`deepseek-ai/DeepSeek-V4.1-Flash`) with **no `-1017`-style revision suffixed id anywhere in its 28-model catalog**. The only vendor offering a `-1017` id found in this whole survey is Prem AI (§12).

**Not found in the catalog [measured]:** no LLama 3.3 70B, no MiniMax M2.5, no Mistral Medium 3.5, no Gemma 4 (only Gemma-3-27b-it), no `bge-multilingual-gemma2`, no Qwen3.6-35B-A3B, no cached-input prices.

**Batch/off-peak:** none found — no batch or off-peak price appears anywhere in the [measured] JSON payload. Anything beyond that is **unverified** (no public batch-pricing page located).

**Resolution (a) — Nebius DeepSeek/GLM:** Nebius **does** serve DeepSeek-V4.1-Flash ($0.30/$1.20) and both GLM-5.3 tiers ($1.40/$4.40 and $0.15/$0.50), **but every DeepSeek-V4.1 and GLM-5.3 flavor sits in `us-north1` (US)** — EU residency is **not** available for them. On Nebius, the only EU-resident rows near this model family are GLM-5.1 in `eu-north1` (Finland) and — at the K- and Qwen-frontier — Kimi-K3 in `eu-west2` (France) at $3.00/$15.00.

---

## 2. Scaleway — Generative APIs — France

**HQ:** Paris, France (Scaleway SAS — same company named as the host of LightOn's platform, §11).

**Inference location + residency [quoted]:** the price table below is tagged **"Region: Paris"** ([Scaleway pricing, Model-as-a-Service](https://www.scaleway.com/en/pricing/model-as-a-service/), read 2026-10-19); the serverless offer is summed up as "Consume AI models instantly via a simple API call. **All hosted in Europe**" (same page). The Generative APIs FAQ (linked from that page, [scaleway.com/en/docs/generative-apis/faq](https://www.scaleway.com/en/docs/generative-apis/faq/), read 2026-10-19) states the serverless models are hosted in their Paris, France data center — the specific sentence was captured from the FAQ on 2026-10-19.

**Prices [quoted] — exact rows pasted from the Generative API table (€/1M tokens, "Prices before tax"), read 2026-10-19:**

> "glm-5.3 … €1.80 / million tokens / €5.50 / million tokens — deepseek-v4.1-flash … €0.60 / million tokens / €0.12 / million tokens cached / €1.80 / million tokens — lightonocr-3-0.8b … €2.20 / million tokens / Free — qwen3.8-27b … €0.60 / €0.12 cached / €3.30 — gemma-4-26b-a4b-it … €0.25 / €0.50 — mistral-medium-3.5-128b … €1.50 / €7.50 — llama-3.3-70b-instruct … €0.90 / €0.90 — qwen3-235b-a22b-instruct-2507 … €0.75 / €2.25 — qwen3-embedding-8b, Embeddings, €0.10 / million tokens, Free — qwen3.6-35b-a3b … €0.25 / €1.50 — qwen3.5-397b-a17b … €0.60 / €3.60 — mistral-small-3.2-24b-instruct-2506 … €0.15 / €0.35 — gpt-oss-120b … €0.15 / €0.60 — bge-multilingual-gemma2, Embeddings, €0.10 / million tokens, Free — glm-5.2 … €1.80 / €5.50 — deepseek-v4-flash-0731 … €0.40 / €0.08 cached / €0.80"

The only cached-input price columns shown are on the DeepSeek and qwen3.8 rows; the other rows show no cached column.

**Batch/off-peak [quoted]:** "All requests performed using **Batches API** are priced with a **-50% discount**" (same pricing page, read 2026-10-19). Free tier: 1,000,000 tokens, then charged from token 1,000,001 [quoted].

**Not offered:** Kimi K3, MiniMax (either), Qwen3.6-35B — offered (see above), it IS in the list; **Qwen3.6-35B-A3B is offered** (€0.25/€1.50, the only EU provider surveyed here that has it); GPT-OSS-120B — offered. **Not offered: Kimi K3, MiniMax M2.5/M3.**

**Resolution (b) — Scaleway's own prices** (since GreenPT runs on Scaleway Paris + Finland infrastructure, per Part A): DeepSeek-V4.1-Flash **€0.60 in / €0.12 cached / €1.80 out** — the cheapest DeepSeek-V4.1 offer among EU-resident hosts found anywhere in this survey; GLM-5.3 **€1.80/€5.50** (no GLM-5.3-flash on Scaleway, no cached column on the glm rows); GPT-OSS-120B €0.15/€0.60; Qwen3.5-397B-A17B €0.60/€3.60; both target embeddings at €0.10 with "Free" output.

---

## 3. OVHcloud — AI Endpoints — France

**HQ:** Roubaix, France (OVHcloud Groupe SAS — stated across ovhcloud.com; corporate HQ fact, read 2026-10-19 site).

**Inference location + residency [measured]:** the catalog page's own embedded JSON attaches `"deployment_information":{"datacenters":[{"country_code":"FR"}]}` to every model (20 occurrences, all `FR`) ([endpoints.ai.cloud.ovh.net](https://endpoints.ai.cloud.ovh.net/), read 2026-10-19). Public meta description [quoted]: "Serverless platform provided by OVHcloud that offers easy access to a selection of world-renowned, pre-trained AI models." — the catalog page makes no per-region choice; EU residency is implicit in the FR2/Gravelines-era hosting, expressed above only through the `FR` country codes.

**Prices [quoted] — parsed from the same catalog page, €/Mtoken(input) and €/Mtoken(output) as labelled on the page, read 2026-10-19:**

| Model (catalog display name) | Input | Output |
| --- | --- | --- |
| Meta-Llama-3_3-70B-Instruct | €0.67 | €0.67 |
| gpt-oss-120b | €0.08 | €0.40 |
| gpt-oss-20b | €0.04 | €0.15 |
| Qwen3.5-397B-A17B | €0.60 | €3.60 |
| Qwen3.8-27B | €0.40 | €2.70 |
| Qwen3.6-27B | €0.40 | €2.70 |
| Qwen3.5-9B | €0.10 | €0.15 |
| Qwen2.5-VL-72B-Instruct | €0.91 | €0.91 |
| bge-multilingual-gemma2 (embedding) | €0.01 (/Mtoken input) | — |
| bge-m3 (embedding) | €0.01 (/Mtoken input) | — |
| Qwen3-Embedding-8B (embedding) | €0.10 (/Mtoken input) | — |

**Not offered [measured]:** no DeepSeek, no GLM, no Kimi, no MiniMax, no Mistral Medium 3.5, no Gemma 4, no Qwen3.6-35B-A3B in the 16-model catalog (list captured 2026-10-19).

**Batch/off-peak:** none found on the catalog/pricing pages read 2026-10-19 → **not found** (unverified beyond that).

**Cheapest EU-resident GPT-OSS-120B found in this survey: OVHcloud at €0.08/€0.40** (vs Scaleway €0.15/€0.60, STACKIT €0.45/€0.65, IONOS €0.15/€0.65).

---

## 4. Mistral AI — La Plateforme — France

**HQ:** Paris, France (Mistral AI SAS).

**Inference location + residency [quoted]:** Mistral's global endpoint makes **no location commitment**: "`api.mistral.ai` … Global … Not region-specific … *Mistral does not commit to a specific inference location for requests sent to this endpoint.*" EU residency requires the paid regional endpoint: "`api.eu.mistral.ai` | EU | … **Multiple data centers in EU and EFTA countries** | Use the EU regional endpoint to support inference processing within the European Union." — billed at "1.1× standard list pricing (a 10% upcharge) for input tokens, output tokens, cached reads, and cache writes"; and "Stateful features, including **Agents, Batch, and the Files API, are not available on regional endpoints**" ([Regional inference](https://docs.mistral.ai/inference/regional-inference.md), read 2026-10-19).

**Prices [quoted] — exact rows from [docs.mistral.ai/inference/pricing](https://docs.mistral.ai/inference/pricing), USD /M tokens, read 2026-10-19:**

| Row | Input | Cached input | Output |
| --- | --- | --- | --- |
| Mistral Medium 3.5 | $1.5 | $0.15 | $7.5 |
| Mistral Large 3 | $0.5 | $0.05 | $1.5 |
| Mistral Large 4 (Sale) | $0.68 (orig. $1.36) | $0.07 (orig. $0.14) | $2.09 (orig. $4.18) |
| Mistral Small 4 | $0.15 | $0.015 | $0.6 |
| **Z.ai GLM 5.3** (Third-party hosted) | **$1.4** | **$0.14** | **$4.4** |
| Codestral Embed | $0.15 | $0.015 | — |

**Batch [quoted]:** "…reducing compute costs while running large workloads at a **50% discount**" ([Batch inference guide](https://docs.mistral.ai/guides/batch-inference/), read 2026-10-19).

**Not offered:** no DeepSeek, no Kimi, no MiniMax, no Qwen-family models, no Llama 3.3, no GPT-OSS, no Gemma 4, no `bge-multilingual-gemma2` or `qwen3-embedding-8b` (only Mistral's own `Codestral Embed`). GLM 5.3 is present but third-party-hosted.

---

## 5. IONOS — AI Model Hub — Germany

**HQ:** IONOS Cloud GmbH, Germany (contracting entities listed as IONOS CLOUD GmbH (Germany), IONOS Cloud Solutions Spain SLU, IONOS CLOUD France SAS — [EUR price list](https://docs.ionos.com/cloud/support/general-information/price-list/ionos-cloud-eur-en.md), read 2026-10-19).

**Inference location + residency [quoted]:** "AI Model Hub runs openly available models on IONOS CLOUD infrastructure. **All inference is performed in IONOS CLOUD data centers in Germany, and your prompts and the generated outputs are processed there and nowhere else.** … The content of your prompts and of the outputs generated for you is never logged and is never accessed by IONOS CLOUD personnel. It is not written to any log or to persistent storage; it is not used to train, fine-tune or otherwise improve any model…" ([Data Handling](https://docs.ionos.com/cloud/ai/ai-model-hub/governance-and-compliance/data-handling.md), read 2026-10-19).

**Prices [quoted] — exact rows from the EUR price list (€ per 1M tokens), read 2026-10-19:**

| Large Language Models | Input € | Output € |
| --- | --- | --- |
| Qwen3.5-9B | 0,10 € | 0,15 € |
| Llama 3.1 8B Instruct | 0,15 € | 0,15 € |
| Mistral Nemo Instruct | 0,15 € | 0,15 € |
| Mistral Small 24B Instruct | 0,1 € | 0,3 € |
| gpt-oss-120b | 0,15 € | 0,65 € |
| Llama 3.3 70B Instruct | 0,65 € | 0,65 € |
| Qwen3.8-27B | 0,4 € | 2,7 € |
| Qwen3.5-397B-A17B | 0,6 € | 3,6 € |
| Qwen3-Coder-Next (80B) | 0,15 € | 0,80 € |
| **LightOnOCR 2** (vision-language) | 0,15 € | 0,30 € |

Embeddings (€ per 1M tokens, same list): paraphrase-multilingual-mpnet-base-v2 €0.01 · bge-large-en-v1.5 €0.015 · bge-m3 €0.02 · **Qwen3-VL-Embedding-8B €0.10** · Qwen3-VL-Reranker-8B €0.04.

**Not offered [measured]:** no DeepSeek, no GLM, no Kimi, no MiniMax, no Mistral Medium 3.5, no Gemma 4, no Qwen3.6-35B-A3B. Embedding targets: **neither `bge-multilingual-gemma2` nor text-only `qwen3-embedding-8b`** — IONOS carries the *multimodal* Qwen3-**VL**-Embedding-8B instead. No cached-input columns and no batch discount rows in the price list (**unverified beyond the list**). Bonus finding: IONOS is the only one of these providers publishing per-token prices for LightOn's own OCR model.

---

## 6. STACKIT — AI Model Serving — Germany

**HQ:** Schwarz Digits Cloud GmbH & Co. KG (its own price-list footer: "This price list shall not be construed as a legally binding offer on the part of Schwarz Digits Cloud GmbH & Co. KG", last update 10/06/2026, version 1.0.44 — page date, read 2026-10-19); the STACKIT group is the Schwarz Group cloud (Neckarsulm, Germany).

**Inference location + residency [quoted]:** serving runs on "the data-sovereign STACKIT Cloud … Your data and queries are **neither stored** nor **used to train models**" ([AI Model Serving product page](https://stackit.com/en/products/data-ai/stackit-ai-model-serving), read 2026-10-19). Every model row is tagged **Region EU01** (Schwarz Digits' own price list maps EU01 to its "Germany South" region); the API base URL is `api.openai-compat.model-serving.eu01.onstackit.cloud`.

**Prices [quoted] — exact rows from the product page's price table (per 1M tokens), read 2026-10-19:**

| Model | Type | Region | Input | Output |
| --- | --- | --- | --- | --- |
| Google Gemma 4 31b | Chat | EU01 | 0.45€ | 0.65€ |
| GPT oss 120b | Chat | EU01 | 0.45€ | 0.65€ |
| GPT oss 20b | Chat | EU01 | 0.15€ | 0.25€ |
| Meta Llama 3.3 70B Instruct FP8 | Chat | EU01 | 0.45€ | 0.65€ |
| Qwen3 VL 235B A22B Instruct FP8 | Chat | EU01 | 1.50€ | 1.75€ |
| Qwen3.6 27B | Chat | EU01 | 0.45€ | 0.65€ |
| Qwen3.8 27B | Chat | EU01 | 0.45€ | 0.65€ |
| e5 mistral 7b | Embedding | EU01 | 0.02€ | – |
| Qwen3 VL Embedding 8B | Embedding | EU01 | 0.08€ | – |

**Not offered [measured]:** no DeepSeek, no GLM, no Kimi, no MiniMax, no Mistral Medium 3.5, no Qwen3.5-397B, no Qwen3.6-35B-A3B, no `bge-multilingual-gemma2`/`qwen3-embedding-8b` (it carries `Qwen3 V**L** Embedding 8B`, a different model). **Gemma 4 is offered** (31B, €0.45/€0.65). No cached-input columns and no batch/off-peak rows on the price table; access to the trial requires manual approval ("All registrations are manually checked by us … within 24 hours", 30-day trial) [quoted]. The general STACKIT price-list PDF was also checked for AI Model Serving token rates — it contains none (only compute/GPU SKUs) [measured].

---

## 7. Gcore — Luxembourg — **not a per-token provider**

**HQ [quoted]:** "Gcore is headquartered in **Luxembourg** with offices in Vilnius, Kra[ków…]…" ([gcore.com/about](https://gcore.com/about), read 2026-10-19).

**One line:** Gcore's Everywhere Inference is dedicated-model hosting with **per-second GPU billing, not pay-per-token** — their own FAQ: "Do you have pay-per-token hosted models? **We provide dedicated models with GPU per-second pricing**…" ([gcore.com/everywhere-inference](https://gcore.com/everywhere-inference), read 2026-10-19). No price rows for this report's models.

---

## 8. DataCrunch / Verda — Finland — **GPU-rental only**

**One line [measured]:** DataCrunch (Helsinki, Finland; its cloud brand "Verda") publishes only hourly GPU/containers pricing ([datacrunch.io/pricing](https://datacrunch.io/pricing) and [verda.cloud/pricing](https://verda.cloud/pricing), both read 2026-10-19; the pricing pages are JS-rendered, so no exact rows are extractable today) — no per-token LLM serving observed; classified **GPU-rental/body-shop for this report's purposes**.

---

## 9. Genesis Cloud — Germany — **unverified (site down)**

**One line:** `https://genesiscloud.com/pricing` returned **HTTP 522 on every attempt, 2026-10-19** (retried via fetch tool and direct curl, on `/`, `/pricing`, `/cloud-gpu/pricing`) — cloudflare 522 "origin unreachable", so **nothing about their model list or prices could be verified today**; the site being unreachable is itself the finding as of the read date.

---

## 10. Aleph Alpha — Germany — **own closed/own-model vendor, not a third-party host**

**HQ [quoted/cited]:** Impressum shows Heidelberg ([aleph-alpha.com/impressum](https://aleph-alpha.com/en/impressum/), read 2026-10-19 — page fetched in German; GmbH + Heidelberg confirmed in the address block).

**One line:** Aleph Alpha sells its **own** sovereign models and enterprise/public-sector solutions (current flagship: "**Kolibri.** … unser neues souveränes Modell für den öffentlichen Sektor … direkt per API" — an own-developed 78B-total/3B-active MoE, Apache-2.0 licensed, 1M context, "Status: Öffentlich verfügbar", weights on [huggingface.co/Aleph-Alpha/Kolibri-1](https://huggingface.co/Aleph-Alpha/Kolibri-1) ([/kolibri/](https://aleph-alpha.com/kolibri/), read 2026-10-19) — **no public per-token price list and no third-party open-weight hosting** (API access via signup only). One-line disposition for the report: vendor of its own (now also open-weight) models, not a reseller of DeepSeek/GLM/Kimi-class third-party weights.

---

## 11. LightOn — France — **model developer + enterprise platform, not a per-token reseller**

**HQ [quoted]:** "LightOn SA, 2, rue de la Bourse, 75002 Paris" (SIREN 821 100 690) — from [lighton.ai/legal-notice](https://www.lighton.ai/legal-notice), read 2026-10-19.

**One line:** LightOn builds an enterprise AI search/document platform and **trains its own open-weight models** ("The models in the platform are ours, all are open-weighted", [lighton.ai](https://www.lighton.ai/), read 2026-10-19); its platform is hosted by Scaleway in Paris — "For the LightOn Suite platform: **Scaleway SAS**, 8 rue de la Ville l'Évêque, 75008 Paris, France" (legal notice, same read). No self-published per-token LLM price list. Adjacent data points [quoted]: Scaleway serves `lightonocr-3-0.8b` at "€2.20 / million tokens / Free" (§2), and IONOS serves "LightOnOCR 2 … 0,15 € / 0,30 €" (§5) — LightOn's models are consumed per-token **via** EU-native hosts.

---

## 12. Prem AI — **Switzerland (EFTA), not EU — flagged; answers two asked questions anyway**

**HQ [quoted]:** "Designed & powered in **Switzerland** … Crocicchio Cortogna 6, 6900 Lugano, Switzerland" (+ Delaware and Bari/Italia addresses), [premai.io](https://premai.io/), read 2026-10-19. **Headquartered in Switzerland ⇒ outside this report's EU-only scope**, included in one flagged section because it serves exactly the target families with a declared `eu` region.

**Inference location + residency [quoted]:** "The ZDR partners operate in the European Union (`eu`), Switzerland (`ch`), and the United Kingdom (`uk`). The `regions` field is the current source of truth for each model." — region granularity is the coarse string `eu` (no country/data-center named on the docs page). Prices are stated to "match the `price_config` field of the models endpoint" ([Models & Pricing](https://docs.prem.io/models-and-pricing.md), read 2026-10-19).

**Prices [quoted] — exact rows, USD per 1M tokens, read 2026-10-19:**

| Model | API ID | Pricing | Region |
| --- | --- | --- | --- |
| DeepSeek V4.1 Flash | `deepseek-v4.1-flash` | $0.30 in ($0.01 cached) · $1.20 out (ZDR) | `eu` |
| **DeepSeek V4.1 Flash · 1017** | `deepseek-v4.1-flash-1017` | $0.30 in ($0.01 cached) · $1.20 out (ZDR) | `eu` |
| DeepSeek V4.1 Flash · 1017 (confidential) | `deepseek-v4.1-flash` | $0.35 in ($0.00 cached**) · $1.40 out | — |
| DeepSeek V4 Pro | `deepseek-v4-pro` | $1.75 in ($0.058 cached) · $3.50 out | `eu`, `uk` |
| DeepSeek V4 Flash | `deepseek-v4-flash` | $0.25 in ($0.005 cached) · $0.30 out | `eu` |
| GLM 5.3 Flash | `glm-5.3-flash` | **$0.22 in ($0.044 cached) · $0.52 out** | `eu` |
| GLM 5.2 | `glm-5.2` | $1.50 in ($0.28 cached) · $4.50 out | `eu`, `uk` |
| Kimi K3 | `kimi-k3` | $3.50 in ($0.35 cached) · $15.25 out | `eu` |
| Qwen 3.8 2.4T A95B | `qwen38-24t` | $2.50 in ($0.25 cached) · $6.00 out | `eu` |
| Qwen3.8 Flash Next | `qwen38-flash-next` | $0.22 in ($0.022 cached) · $0.52 out | `eu` |

> "** Promotional offer: cached prompt tokens for confidential inference are free ($0.00) **until October 20, 2026**." (the offer deadline is a page statement, not the read date — page read 2026-10-19).

The `-1017` id asked about in the prompt exists **only here**: `deepseek-v4.1-flash-1017` (ZDR) and "*DeepSeek V4.1 Flash · 1017*" (confidential alias), same $0.30/$1.20 ZDR price, region `eu`. It is a DeepSeek weight-revision tag, declared by the serving vendor Page-level only. **Not offered:** MiniMax, Mistral Medium 3.5, Llama 3.3, Gemma 4, GPT-OSS-120B (not in the listed top-models), Qwen3.5-397B, Qwen3.6-35B, the two target embeddings; the catalog shown is "top models" per key ("The catalog changes with your API key" [quoted]), so unlisted models are **unverified rather than proven absent**. Batch/off-peak: none published on the pricing page (only the cached-token discounts above).

---

## 13. Coverage matrix — who serves what (this survey only)

| Target model | Scaleway (FR) | OVH (FR) | IONOS (DE) | STACKIT (DE) | Mistral (FR) | Nebius (NL) | Prem (CH, flagged) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| DeepSeek-V4.1-Flash | €0.60/0.12c/1.80 | — | — | — | — | $0.30/$1.20 **US** | $0.30/0.01c/1.20 `eu` (+`-1017`) |
| GLM-5.3 (full) | €1.80/€5.50 | — | — | — | $1.40/0.14c/$4.40 | $1.40/$4.40 **US** | (5.2 only: $1.50/$4.50) |
| GLM-5.3-Flash | — | — | — | — | — | $0.15/$0.50 **US** | **$0.22/0.044c/$0.52 `eu`** |
| Kimi K3 | — | — | — | — | — | $3/$15 FR | $3.50/0.35c/$15.25 `eu` |
| MiniMax M2.5 / M3 | — | — | — | — | — | M3: $0.30/$1.20 **US** | — |
| Qwen3.5-397B-A17B | €0.60/€3.60 | €0.60/€3.60 | €0.60/€3.60 | — | — | $0.60/$3.60 FI | — |
| Qwen3.6-35B-A3B | €0.25/€1.50 (only EU one surveyed) | — | — | — | — | — | — |
| Mistral Medium 3.5 | €1.50/€7.50 | — | — | — | $1.5/0.15c/$7.5 (own) | — | — |
| Llama 3.3 70B | €0.90/€0.90 | €0.67/€0.67 | €0.65/€0.65 | €0.45/€0.65 | — | — | — |
| GPT-OSS-120B | €0.15/€0.60 | **€0.08/€0.40** | €0.15/€0.65 | €0.45/€0.65 | — | $0.15/$0.60 FI | — |
| Gemma 4 | €0.25/€0.50 (26B A4B) | — | — | €0.45/€0.65 (31B) | — | — | — |
| bge-multilingual-gemma2 | €0.10 | €0.01 | — | — | — | — | — |
| qwen3-embedding-8b | €0.10 | €0.10 | (VL variant) | (VL variant) | — | $0.01/$0 FI | — |

"VL variant" = IONOS serves Qwen3-**VL**-Embedding-8B (€0.10) and STACKIT serves Qwen3 V**L** Embedding 8B (€0.08) — different (multimodal) models, listed for completeness only. "—" = not in the provider's published list on the read date (absence of a row is evidence only of absence *as published*; per-key catalogs like Prem's can differ).

## 14. Answers, cheapest-class arithmetic, and what remains unverified

**Resolution (a) [measured]:** Nebius serves DeepSeek-V4.1-Flash at $0.30/$1.20 and the GLM-5.3 pair (full $1.40/$4.40; flash $0.15/$0.50), **but all of those rows are pinned to `us-north1` (US)** — no EU-hosted DeepSeek-V4.1/GLM-5.3 on Nebius. Nebius's EU-resident rows relevant here: Kimi-K3 (FR, $3/$15), GLM-5.1 (FI, $1.40/$4.40), Qwen3.5-397B-A17B (FI, $0.60/$3.60), gpt-oss-120b (FI, $0.15/$0.60), Qwen3-Embedding-8B (FI, $0.01/$0), Gemma-3-27b (FI). No `-1017` id in Nebius's catalog.

**Resolution (b) [quoted]:** Scaleway's own list (Paris region): DeepSeek-V4.1-Flash €0.60/€0.12c/€1.80; GLM-5.3 €1.80/€5.50; GPT-OSS-120B €0.15/€0.60; Llama-3.3-70B €0.90/€0.90; Qwen3.5-397B-A17B €0.60/€3.60; Qwen3.6-35B-A3B €0.25/€1.50; Gemma-4-26B-A4B €0.25/€0.50; both target embeddings €0.10; Batches −50%; free 1M-token tier.

**Cheapest DeepSeek-class (this survey) [our arithmetic + measured]:**
- EU-resident: **Scaleway €0.60 in / €0.12 cached / €1.80 out** ≈ $0.68 / $0.13 / $2.03 at the ECB rate. Any EU-native in-currency comparison is Scaleway's to lose: IONOS, OVH, STACKIT, Mistral don't serve DeepSeek-V4.1. (Prem — Swiss — prices it $0.30/0.01c/$1.20 with `eu` region, below, but is not EU-headquartered; and Nebius is cheapest in USD overall but US-pinned.)
- Non-EU-hosted on an EU-headquartered provider: Nebius $0.30/$1.20 (~55% of Scaleway's converted input, ~59% of output).

**Cheapest GLM-class (this survey):**
- GLM-5.3-Flash (cheap tier): Nebius **$0.15/$0.50** — but **US-only**. EU-resident flash: **Prem `glm-5.3-flash` $0.22/$0.044c/$0.52, region `eu`** (Swiss HQ). Scaleway/OVH/IONOS/STACKIT/Mistral: no GLM flash tier.
- Full GLM-5.3: **Mistral $1.40/$0.14c/$4.40 ≈ €1.24/€3.91 [our arithmetic]** — EU-hosted only via the `api.eu.mistral.ai` endpoint at 1.1× → ≈ $1.54/$0.154c/$4.84 [our arithmetic]; Scaleway €1.80/€5.50 (≈ $2.03/$6.19 [our arithmetic]); Nebius $1.40/$4.40 (US-pinned, matches Mistral's ticket in USD but without residency).

**Not offered by any provider in this part** (published lists, read 2026-10-19): MiniMax **M2.5** everywhere; Kimi K3 anywhere except Nebius (FR) and Prem (`eu`); Gemma 4 only at Scaleway + STACKIT; the exact embedding twins `bge-multilingual-gemma2` + `qwen3-embedding-8b` together only at Scaleway and OVH.

**Unverified / unknown (explicit):**
1. **Genesis Cloud** — site returned HTTP 522 all session on 2026-10-19; no model list or prices could be read. Nothing asserted about them beyond the outage.
2. **DataCrunch/Verda** — no per-token rows observed; both pricing pages are JS-rendered, so "GPU/containers only" rests on the pages' visible content as rendered at read time, not on parseable price rows.
3. **Prem's `eu` region string** — their docs do not name the country, data center, or sub-processor; the region promise is as coarse as the word "eu". The catalog is also per-API-key, so models outside the published "top" tables are unlisted-but-maybe-available, and **numbers above may not match a live key**.
4. **OVHcloud EU residency** — expressed [measured] via `country_code":"FR"` datacenter metadata on the catalog page; OVH's catalog text itself promises only "serverless platform … easy access" (no explicit residency sentence found to quote; if one exists in their DPA it was not located this session).
5. **Nebius batch/off-peak** — absent from the models_info payload; unverified whether a separate batch product exists.
6. **EuNV-region wording captured for Scaleway's FAQ** (Paris data center sentence) came from the FAQ linked off the pricing page; the pricing page's own wording "All hosted in Europe" + "Region: Paris" is quoted above verbatim.
7. **STACKIT trial** — manual-approval gate [quoted]; no self-serve price confirmation beyond the published table.

## Sources (all read 2026-10-19 unless the page has its own later date)

- Nebius: `https://tokenfactory.nebius.com/api/public/models_info` (first-party JSON, 28 entries); `https://nebius.com/about`
- Scaleway: `https://www.scaleway.com/en/pricing/model-as-a-service/` (+ its FAQ link `https://www.scaleway.com/en/docs/generative-apis/faq/`)
- OVHcloud: `https://endpoints.ai.cloud.ovh.net/` (catalog HTML incl. embedded deployment metadata); meta description on same page
- Mistral: `https://docs.mistral.ai/inference/pricing`; `https://docs.mistral.ai/inference/regional-inference.md`; `https://docs.mistral.ai/guides/batch-inference/`; `https://docs.mistral.ai/llms.txt`
- IONOS: `https://docs.ionos.com/cloud/support/general-information/price-list/ionos-cloud-eur-en.md`; `https://docs.ionos.com/cloud/ai/ai-model-hub/governance-and-compliance/data-handling.md`
- STACKIT: `https://stackit.com/en/products/data-ai/stackit-ai-model-serving`; `https://docs.stackit.cloud/products/data-and-ai/ai-model-serving/basics/available-shared-models/`; `https://stackit.com/en/asset/download/37788/file/STACKIT_price_list.pdf?version=24` (compute-only)
- Gcore: `https://gcore.com/everywhere-inference`; `https://gcore.com/about`
- DataCrunch/Verda: `https://datacrunch.io/pricing`; `https://verda.cloud/pricing` (HTTP 200, JS-rendered)
- Genesis Cloud: `https://genesiscloud.com/pricing` (HTTP 522, read 2026-10-19)
- Aleph Alpha: `https://aleph-alpha.com/`; `https://aleph-alpha.com/kolibri/`; `https://aleph-alpha.com/impressum/`; `https://huggingface.co/Aleph-Alpha/Kolibri-1`
- LightOn: `https://www.lighton.ai/`; `https://www.lighton.ai/legal-notice`
- Prem AI: `https://premai.io/`; `https://docs.prem.io/`; `https://docs.prem.io/models-and-pricing.md`; `https://docs.prem.io/llms.txt`
- FX: `https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD` (ECB rate 1 EUR = 1.1253 USD, dated 2026-10-16, fetched 2026-10-19)
