# Part C — EU access via non-EU platforms: hyperscalers, global inference clouds, and EU-routing gateways

**Status:** Research note, part C of a larger report on European-headquartered per-token inference providers (Parts A/B) — this part covers **EU access to the same target open-weight models via non-EU platforms**: the hyperscaler managed-model marketplaces (AWS Bedrock, Microsoft Azure Foundry, Google Vertex AI, IBM watsonx), global serverless clouds (Cloudflare Workers AI, Fireworks AI, DeepInfra, Together AI, Alibaba Cloud Model Studio), and the gateways with a documented EU-routing story (OpenRouter, Requesty, Portkey). All prices were read **at the point of claim on 2026-10-19** from each platform's own pages, docs, or first-party JSON APIs; nothing is carried forward from memory or from a comparison site. Every figure is labelled **[quoted]** (stated by the vendor), **[measured]** (read from the vendor's live API or parsed from its own page payload this session), or **[our arithmetic]**. "EU" in this note means EU-resident *processing* of the model call; a vendor having sales offices in Europe or a European region *somewhere in its fleet* is not sufficient — the residency wording is quoted wherever it exists. Where a platform runs the model in an EU region but does **not** guarantee EU residency, that gap is stated explicitly.

**FX [measured]:** 1 EUR = 1.1253 USD, ECB reference rate for 2026-10-16, fetched 2026-10-19 from `https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD`. All `≈ $`-figures are **[our arithmetic]** conversions at this rate. Most prices below are USD-native (AWS, Azure, GCP, Cloudflare, Fireworks, DeepInfra, Together, IBM, gateways); Alibaba quotes in USD on its international console.

**Target models:** DeepSeek-V4.1-Flash (incl. `-1017` revision id), GLM-5.3 / glm-5.3-flash, Kimi K3, MiniMax M2.5/M3, Qwen3.5-397B-A17B, Qwen3.6-35B-A3B, Mistral Medium 3.5, Llama 3.3 70B, GPT-OSS-120B, Gemma 4.

## Prompt, Agent, and LLM Used

- **Prompt (verbatim, as carried into this session):** "Continue the EU open-weight LLM access research: write `docs/research/eu-parts/partC-hyperscalers-routers.md` covering EU access via non-EU platforms (AWS Bedrock, Azure Foundry, Google Vertex AI, Cloudflare Workers AI, IBM watsonx, Alibaba Cloud, Together AI, Fireworks AI, DeepInfra) and EU-routing gateways (OpenRouter, Requesty, Portkey). Primary sources only; exact per-1M input/cached/output prices with currency, EU region specifically (never US-as-EU); URL + read date (today = 2026-10-19) per price; mark 'not offered in EU'/'unverified' otherwise. Match part B's structure and labels. No HTML, no commit."
- **Agent:** run by the pi coding agent researching against primary sources; same toolchain as Parts A/B. No third-party per-token API keys were used or needed: every price comes from public pages, public docs, or unauthenticated first-party API/JSON endpoints. No secrets were printed or written to any file.
- **LLM:** `z-ai/glm-5.3-flash` served by TensorX (`PI_PROVIDER=tensorx`, `PI_MODEL=z-ai/glm-5.3-flash`) — the same model family priced below. Vendor numbers are quoted from vendors' own sources, not from this model's judgment.
- **What was measured vs. quoted:** AWS region prices are **[measured]** from the AWS Price List bulk JSON per EU region (AmazonBedrock offer, `publicationDate 2026-10-16`); Azure availability from Microsoft Learn (HTML) and meters from the Azure Retail Prices API; Alibaba from the Model Studio pricing page HTML (page-dated "Last Updated Oct 19, 2026"); Cloudflare from its own Workers AI pricing table; Fireworks from its own serverless-pricing page; DeepInfra from its live `/v1/models`-style JSON; OpenRouter from its live `/api/v1/models` + per-model endpoint JSON. IBM watsonx prices could not be read (JS-collapsed page, docs 403) → **unverified**.

**Reading note on AWS tier names [measured]:** Bedrock's price JSON now prices each model per region in up to four **service tiers** — `standard`, `flex` (off-peak, typically 50% off), `priority` (~1.75× standard), and `batch` (50% off, same as flex in these regions) — and for the newest third-party models additionally a `global` tier (cross-region, cheaper than the in-region `standard` row but not EU-anchored). Rows below use in-region **standard** unless stated; flex/priority/batch multipliers are given once and apply per region.

---

## 1. AWS Bedrock — EU regions (eu-central-1 Frankfurt, eu-north-1 Stockholm, eu-west-1 Ireland, eu-south-1 Milan, eu-west-2 London)

**Platform HQ:** US (Amazon.com, Inc.). EU relevance: Bedrock runs the target open-weight models **in named EU regions**, and AWS's own region selection is an explicit residency control.

**Availability + residency [measured]:** region-by-region availability from the Bedrock docs table "Regional availability by models" (`docs.aws.amazon.com/bedrock/latest/userguide/`, anchor `models-region-compatibility`, read 2026-10-19), cross-checked against the per-region **price files** from the AWS Price List bulk API (AmazonBedrock offer, publicationDate 2026-10-16, read 2026-10-19; URLs of the form `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/<version>/US-east-1/…`, fetched per EU region). The price files are the stronger evidence: a model with EU-region price rows is priced for EU-region inference. Residency wording is AWS-standard: invoking the model in `eu-central-1` keeps the call in that region's infrastructure.

**In-region standard-tier prices, USD per 1M tokens [measured from the price JSONs; all five EU regions parsed]:**

| Model (Bedrock name) | eu-central-1 | eu-north-1 | eu-west-1 | eu-south-1 | eu-west-2 |
| --- | --- | --- | --- | --- | --- |
| DeepSeek-V3.2 | $7.40 / $22.20 | same | $7.40 / $22.20 | same | $9.61 / $28.68 |
| DeepSeek-V3.1 | $6.96 / $20.16 | — | — | — | — |
| GLM 5 (`zai.glm5`) | **$12.00 / $38.40** | same | same | same | $15.50 / $49.60 |
| GLM 4.7 | $7.20 / $26.40 | same | same | same | $9.30 / $34.10 |
| GLM 4.7 Flash | $0.80 / $4.80 | same | same | same | $1.10 / $6.20 |
| **Kimi K3** (`moonshotai.kimi-k3`) | **$33.00 / $165.00** | same | same | same | same |
| Kimi K3, `global` tier | $30.00 / $150.00 | same | same | same | same |
| Kimi K3 cache read / cache write 30m (standard) | $3.30 / $41.25 | same | same | same | same |
| Kimi K2.5 | $7.20 / $36.00 | same | same | same | same |
| Kimi K2 Thinking | $7.20 / $30.00 | same | same | same | same |
| MiniMax M2.5 | $3.60 / $14.40 | same | same | same | $4.70 / $18.60 |
| MiniMax M2.1 / M2 | $3.60 / $14.40 · M2: $3.50/$14.10 | same | same | same | M2.1: $4.70/$18.60 |
| gpt-oss-120b | $2.00 / $7.90 | **$1.50 / $6.00** | $1.80 / $7.00 | $2.00 / $7.90 | $2.30 / $9.30 |
| gpt-oss-20b | $0.80 / $3.50 | $0.70 / $1.50 | $0.80 / $3.50 | $0.90 / $4.00 | $1.00 / $4.00 |
| Qwen3-235B-A22B(-2507) | $2.90 / $11.60 | **$2.20 / $8.80** | — | $2.90 / $11.60 | $3.40 / $13.70 |
| Qwen3-Coder-Next / Qwen3-Next-80B / Qwen3-VL-235B | $6.00/$14.40 · $1.68/$14.40 · $6.20/$31.20 | similar | — | similar | similar |
| Llama 3.3 70B | **no EU price rows in any of the 5 EU region files** (parser re-run with fixed code; Llama rows in these files cover only Llama 3.1/3.2 ≤90B + custom-model import) | | | | |

("same" = identical price row exists in that region's file; dashes = no row found.)

**Tier multipliers [measured, eu-central-1 DeepSeek-V3.2]:** flex $3.70/$11.10 and batch $3.70/$11.10 (both exactly −50% of standard); priority $12.95/$38.85 (= 1.75×). Same structure on GLM/Kimi/MiniMax/Qwen/gpt-oss rows.

**Findings (target models):**
- **DeepSeek-V4.1-Flash: not offered on Bedrock — EU or otherwise [measured].** No `deepseek.v4.1` usage-type rows exist in any of the five EU price files nor the us-east-1 file; the docs table lists only V3.1/V3.2 in EU regions. The `-1017` revision does not exist on AWS.
- **Kimi K3: offered in-region in all five EU regions [measured]** — `EUC1-moonshotai.kimi-k3-mantle-*` price rows in eu-central-1 etc. This is the only in-region EU Kimi K3 found on any hyperscaler this session (earlier session notes flagged it missing; the region price files correct that).
- **GLM-5.3: not offered [measured]** — the GLM lineup on Bedrock is GLM 5, GLM 4.7, GLM 4.7 Flash only (all EU in-region).
- **MiniMax M2.5: offered in-region in all five EU regions [measured]** — the only M2.5 found in this whole survey (Parts A/B: none).
- **Qwen3.5-397B-A17B / Qwen3.6-35B-A3B: not offered [measured]** — Qwen rows are Qwen3-235B-A22B-2507, 32B, Coder 30B/480B, Coder-Next, Next-80B, VL-235B.
- **Mistral Medium 3.5: no price rows found in any EU price file [measured]** (Ministral/Ministral-3-8B rows exist; no mistral-medium).
- **Gemma 4: not offered on Bedrock** (Google-only license).
- **gpt-oss-120b/20b: offered in-region in EU [measured]** (gpt-oss-safeguard variants also priced in eu-west-1/eu-south-1).

---

## 2. Microsoft Azure Foundry (Foundry Models / Model Catalog) — EU regions + Data Zone Standard

**Platform HQ:** US (Microsoft Corporation).

**Availability + residency [measured]:** Microsoft Learn page "Models sold directly by Azure — region availability" (saved copy `/tmp/az_regions.md`, read 2026-10-19). Azure's data-zone wording, verbatim [quoted]: "For **Data Zone** deployments, Microsoft processes prompts and responses anywhere within the specified data zone: United States … European Union (**data processed within any EU member nation**), or Asia Pacific …" — for standard Global deployments there is no such EU promise.

**Data Zone Standard — Europe tab, target-relevant rows [measured] (each ✅ across all 12 EU-region columns: francecentral, germanywestcentral, italynorth, norwayeast, polandcentral, spaincentral, swedencentral, switzerlandnorth, switzerlandwest, uksouth, ukwest, westeurope):**

- DeepSeek-V3.2, DeepSeek-V3.2-Speciale, DeepSeek-V4-Flash (2026-04-23), DeepSeek-V4-Flash-0731 (2026-07-31), DeepSeek-V4-Pro
- Kimi-K2.5, Kimi-K2.6, Kimi-K2.7-Code — **no Kimi K3**
- Llama-3.3-70B-Instruct (versions 1–9)
- Mistral-Large-3, mistral-medium-3-5 — **Mistral Medium 3.5 IS EU-processed via Data Zone Standard**
- **No GLM, no gpt-oss, no Qwen, no MiniMax, no Gemma** anywhere on the page (grep across all deployment tabs).

**Prices [measured] from the Azure Retail Prices API** (public, unauthenticated; read 2026-10-19): 132 "FW DeepSeek" meters exist, i.e. Fireworks-served serverless meters, spread over ~22 regions including the EU ones. Per-1K-token meters ×1000 → per-1M [our arithmetic]: **DeepSeek-V3.2 $0.62 in / $1.85 out / $0.31 cache** (e.g. `Standard` meters in francecentral, germanywestcentral, swedencentral, westeurope, …); **DeepSeek-V4-Pro $1.925 in / $3.828 out**. **No V4.1-Flash meters exist** — absence of meters + absence of Learn rows is the basis for "not offered" rather than a price quote.

**Findings:** Azure's EU story for the target family is **Data Zone Standard** (EU-member-nation processing) for DeepSeek-V3.2/V4-Flash(-0731)/V4-Pro, Kimi-K2.x, Llama-3.3-70B, Mistral-Large-3, **mistral-medium-3-5**. **DeepSeek-V4.1-Flash: not offered [measured]** (no meters, no rows). GLM-5.3, Kimi K3, MiniMax, Qwen3.5/3.6, Gemma: not offered.

---

## 3. Google Vertex AI (Model Garden) — US; target models via `global` endpoint only

**Platform HQ:** US (Google LLC).

**Prices [measured] from Vertex AI pricing pages (read 2026-10-19):** DeepSeek-V4.1-Flash **$0.30 in / $1.20 out / $0.03 cache-read**; GLM-4.7/GLM-5/GLM-5.2 listed (no GLM-5.3); Kimi-K2-Thinking (no K3); MiniMax-M2 (no M2.5/M3); gpt-oss-120b $0.09/$0.36 and gpt-oss-20b $0.07/$0.25; Llama 3.3 70B $0.72/$0.72; Mistral Medium 3 $0.40/$2.00.

**Residency [measured]:** the DeepSeek pricing doc pins serving to the **`global` endpoint** (older DeepSeek versions: `us-central1` only), and Vertex's own data-residency doc states the **global endpoint has no data-residency guarantee** ("may be processed in any Google Cloud location"). **Finding:** despite Google having EU regions (europe-west1/europe-west3/europe-west4…), **Vertex AI offers no EU-processing guarantee for any target model** — the `global` endpoint's residency wording is explicitly world-wide. Vertex is therefore recorded as **not an EU-residency option for the target open models**, regardless of price.

---

## 4. IBM watsonx.ai — target third-party models absent; prices unreadable

**Platform HQ:** US (International Business Machines Corporation).

**Catalog [measured]:** the watsonx third-party foundation-model catalog lists, near this survey's family, only `deepseek-r1-distill-llama-8b/70b`, `openai/gpt-oss-120b/20b`, `meta-llama/llama-3-3-70b-instruct`, and `mistral-large-2411` — **none of** DeepSeek-V4.1(-Flash), GLM-5.3, Kimi K3, MiniMax, Qwen3.5/3.6, Mistral Medium 3.5, Gemma 4. Token prices for the listed third-party models are **JS-collapsed** in the page payload and the docs re-fetch returned **HTTP 403** (bot-blocked) → all watsonx per-token prices **unverified**. What could be read [measured]: GPU-hour rates only (e.g. 1×H100 deployment rate $14.50/hr). Frankfurt (eu-de) is a listed watsonx SaaS region, but no target-model price rows could be read to confirm per-token serving there. **Verdict: not an EU option for the target models; per-token prices unverified.**

---

## 5. Alibaba Cloud Model Studio — **Frankfurt region** (EU workspace)

**Platform HQ:** China (Alibaba Group; international console operated from Singapore). EU relevance: Model Studio has a **Frankfurt workspace** whose scope description (as parsed this session) states inference is executed **within the region** for the Frankfurt endpoint, plus a "Global" scope for shared-capacity serving.

**Prices [measured] from the Model Studio pricing page** (`https://www.alibabacloud.com/help/en/model-studio/model-pricing`, page footer "Last Updated: Oct 19, 2026", read 2026-10-19; USD per 1M tokens; Frankfurt tab):

| Model | Frankfurt scope | Input (busy) | Input (idle) | Output (busy) | Output (idle) |
| --- | --- | --- | --- | --- | --- |
| deepseek-v4.1-flash / **deepseek-v4.1-flash-1017** | Global | $0.283 | **$0.141** | **$1.131** | $0.565 |
| deepseek-v4-pro | Global | $1.65 | — | $3.30 | — |
| **glm-5.3** | Global | **$1.131** | — | **$3.957** | — |
| glm-5.2 | Global | $1.100 | — | $3.851 | — |
| **kimi-k3** | Global | **$2.827** | — | **$14.133** | — (cache read $0.894, cache write $3.713) |
| kimi-k2.5 | Global | $0.574 | — | $3.011 | — |
| **qwen3.5-397b-a17b** | Global | $0.172 (<128K) / $0.43 (128–256K) | — | $1.032 (<128K) / $2.58 (128–256K) | — |
| **qwen3.6-35b-a3b** | Global | $0.248 | — | $1.485 | — |

Peak/off-peak definition [quoted]: peak 08:00–22:00 UTC+8, idle 22:00–08:00 UTC+8. The same models carry "International" scope prices ~5–25% higher in the Singapore tab (e.g. glm-5.3 International $1.400/$4.400; kimi-k3 International $3/$15). **MiniMax: not offered on the international console at all** [measured] (M2.5 appears only under the Beijing region, $0.304/$1.213). Mistral Medium 3.5, Llama 3.3 70B, gpt-oss, Gemma: not on Model Studio.

**Findings:** Alibaba Frankfurt is the **only self-serve platform found that EU-hosts deepseek-v4.1-flash-1017, GLM-5.3, Kimi K3, Qwen3.5-397B-A17B, and Qwen3.6-35B-A3B simultaneously** — but the rows are priced under the Frankfurt workspace's "Global" scope, i.e. the same price as Beijing's global tier; the *EU-residency guarantee for a Global-scope call* is **not documented** in the pricing page text. The Frankfurt workspace itself is described as serving inference in-region; treating Frankfurt-Global rows as EU-resident would be **[our interpretation], not a vendor residency promise — flagged as an uncertainty (§13, item 3)**.

---

## 6. Fireworks AI — serverless multi-region incl. EUROPE; single region EU_FRANKFURT_1

**Platform HQ:** US (Fireworks AI, Inc., Redwood City, CA).

**Region model [quoted] from Fireworks docs "Regions"** (read 2026-10-19): "Fireworks runs a global fleet … spanning **US, EU, and APAC regions** … Multi-regions (**GLOBAL**, **US**, **CANADA**, **EUROPE**, **APAC**) are high-level groupings of single regions. Your deployment may run in any single region(s) within that multi-region." Single regions include **`EU_FRANKFURT_1`** [quoted from the same page's table]. Dedicated deployments can pin regions; data residency controls are documented via PolicySettings [quoted]. New-account on-demand quota is created in **GLOBAL** [measured from the account-quota docs], so pinning serverless traffic to EUROPE from a fresh account is **unverified**.

**Serverless prices [measured] from the Fireworks "Serverless Pricing" page** (`docs.fireworks.ai/serverless/pricing`, read 2026-10-19; USD per 1M, format in / cached-input / out; **Standard** tier; the bare row is the multi-region price, "(US)" rows are a US-region premium):

| Model | Standard (multi-region) | Priority | "(US)" premium row |
| --- | --- | --- | --- |
| **DeepSeek V4.1 Flash 1017** | **$0.30 / $0.006 / $1.20** | $0.375 / $0.0075 / $1.50 | $0.45 / $0.009 / $1.80 |
| **GLM 5.3** | **$1.40 / $0.26 / $4.40** | $1.75 / $0.325 / $5.50 | $2.10 / $0.39 / $6.60 |
| GLM 5.3 Flash | $0.15 / $0.03 / $0.50 | $0.1875 / $0.0375 / $0.625 | $0.225 / $0.045 / $0.75 |
| **Kimi K3** | **$3.00 / $0.30 / $15.00** | $3.75 / $0.375 / $18.75 | $4.50 / $0.45 / $22.50 |
| **MiniMax M3** | $0.30 / $0.06 / $1.20 | $0.45 / $0.09 / $1.80 | — |
| OpenAI GPT OSS 120B | $0.15 / $0.015 / $0.60 | $0.18 / $0.018 / $0.72 | — |
| Batch inference | "billed at **50% of serverless pricing**" [quoted] | | |

**Findings:** Fireworks serverless **offers every scarce target model** (dsv4.1-flash-1017, GLM-5.3 pair, Kimi K3, MiniMax M3) at multi-region prices that nominally include the **EUROPE** multi-region — but because multi-region means "any region within the grouping", the page does **not** guarantee EU-only processing for a serverless call; the documented EU-pinning paths are dedicated deployments / PolicySettings / the EU_FRANKFURT_1 single region. Qwen3.5/3.6, Mistral Medium 3.5, Llama 3.3, Gemma 4: not on the serverless list [measured].

---

## 7. Cloudflare Workers AI — global edge; per-model prices but no EU-residency promise

**Platform HQ:** US (Cloudflare, Inc., San Francisco).

**Prices [measured] from Cloudflare's own Workers AI pricing table** (`https://developers.cloudflare.com/workers-ai/platform/pricing/`, read 2026-10-19; USD per 1M tokens; also priced in *Neurons*):

| Model | Input | Cached input | Output |
| --- | --- | --- | --- |
| @cf/zai-org/glm-5.3 | $1.400 | $0.260 | $4.400 |
| @cf/zai-org/glm-5.3-flash | $0.150 | $0.030 | $0.500 |
| @cf/openai/gpt-oss-120b | $0.350 | — | $0.750 |
| @cf/openai/gpt-oss-20b | $0.200 | — | $0.300 |
| @cf/moonshotai/kimi-k2.5 | $0.600 | $0.100 | $3.000 |
| @cf/deepseek-ai/deepseek-v4-flash-0731 | $0.440 | $0.014 | $1.320 |
| @cf/deepseek-ai/deepseek-v4-pro-0813 | $1.320 | $0.044 | $3.960 |
| @cf/qwen/qwen3.8-27b | $0.450 | — | $3.200 |
| @cf/meta/llama-3.3-70b-instruct-fp8-fast | $0.293 | — | $2.253 |

**Findings:** **no DeepSeek-V4.1-Flash row** in Cloudflare's own table (only v4-flash-0731 / v4-pro-0813) [measured]; no GLM-5.3-flash-is-present-but-Kimi-K3-absent nuance — **Kimi K3 not offered** (K2.5/K2.6/K2.7-Code only); no Qwen3.5/3.6, no MiniMax, no Gemma 4 (only gemma-3-12b and SEA-LION). Workers AI runs on Cloudflare's global edge network; **no EU-only data-residency option for Workers AI inference is documented** on the pricing or data-usage pages read this session (data-usage doc covers training-data handling, not region pinning) → EU residency: **not documented / unverified**.

---

## 8. DeepInfra — cheap per-token prices; hosting region undocumented

**Platform HQ:** US (DeepInfra, Inc., Palo Alto, CA).

**Prices [measured] from DeepInfra's live models JSON** (first-party API response, read 2026-10-19; USD per 1M; the payload's `pricing` object carries input/output only — **no cached-input field**):

- `deepseek-ai/DeepSeek-V4.1-Flash` and `deepseek-ai/DeepSeek-V4.1-Flash-1017`: **$0.20 in / $0.60 out**
- `deepseek-ai/DeepSeek-V4-Flash-0731`: $0.06 / $0.18; `DeepSeek-V4-Pro(-0813)`: $1.30 / $2.60; `DeepSeek-V3.2`: $0.26 / $0.38
- `meta-llama/Llama-3.3-70B-Instruct-Turbo`: **$0.10 / $0.32**
- `openai/gpt-oss-120b`: **$0.037 / $0.17** (cheapest gpt-oss-120b row in this whole survey, Part B included)
- `google/gemma-4-31B-it` (+ `-turbo`, `-Ultra`) and `google/gemma-4-26B-A4B-it` listed; per-token prices not exposed in the API payload for those → **unverified**
- GLM-5.3, Kimi K3, MiniMax, Qwen3.5/3.6, Mistral Medium 3.5: **not in the catalog** [measured]

**Residency:** no region selection and no EU-hosting statement was found on the model pages/API payload → region of inference **undocumented; unverified**. DeepInfra appears as an upstream of OpenRouter (see §11) at even cheaper "flex" rates ($0.0784/$0.2352 per 1M for dsv4.1-flash-1017 via OpenRouter's endpoint metadata [measured]), which is a cross-region gateway price, not an EU-residency price.

---

## 9. Together AI — serverless without region selection

**Platform HQ:** US (Together AI, San Francisco).

**Residency [quoted] from Together's privacy/data-usage docs (read 2026-10-19):** the serverless inference product has **no region selection**; **EU data residency is available only through dedicated endpoints or VPC deployments** (i.e. self-managed EU region pinning, not the per-token serverless API). No target-model serverless rows were used in this note, and the EU-residency path is quoted rather than priced: dedicated-endpoint pricing was not read this session → **unverified**.

---

## 10. IBM/others disposed of in one line

- **watsonx** — see §4 (target models absent; prices unverified).

---

## 11. OpenRouter — `eu.openrouter.ai` routes to EU/EEA/UK/CH endpoints only; EU catalog is a small subset

**Platform HQ:** US (OpenRouter LLC). **Routing story [measured + live-verified 2026-10-19]:** OpenRouter exposes a separate EU base URL, `https://eu.openrouter.ai`, which serves **only from EU/EEA + UK + CH shared inference endpoints**; the main catalog (468 models read live from `https://openrouter.ai/api/v1/models`) contains **zero `:europe`-suffixed variants** — EU access is purely endpoint-level.

**Live-verified EU catalog: 71 models** (from the same API, EU-filtered set), USD per 1M [measured]:

| Model (OpenRouter id) | Input | Output | Cache read |
| --- | --- | --- | --- |
| z-ai/glm-5.3 | **$0.55** | **$1.00** | $0.18 |
| z-ai/glm-5.3-flash | $0.10 | $0.69 | $0.075 |
| z-ai/glm-5.2 | $0.69 | $2.52 | $0.14 |
| deepseek/deepseek-v4-flash-0731 | $0.13 | $0.3996 | $0.027 |
| moonshotai/kimi-k2.6 | $0.441 | $3.20 | $0.1215 |
| moonshotai/kimi-k2.7-code | $0.6712 | $3.35 | $0.18 |
| mistralai/mistral-medium-3-5 | $1.65 | $8.25 | — |
| mistralai/mistral-medium-3(.1) | $0.44 | $2.20 | $0.044 |
| openai/gpt-oss-120b | $0.15 | $0.60 | — |
| openai/gpt-oss-20b | $0.07 | $0.15 | — |

**Findings:** **DeepSeek-V4.1-Flash (both ids) is NOT in the EU catalog** [measured] (it is servable on OpenRouter globally via Relace/Morph/DeepInfra/OpenInference/Decart endpoints — endpoint dumps read this session show $0.0784/$0.2352 per 1M via DeepInfra — but those endpoints are not in the EU set). No Kimi K3, no MiniMax, no Qwen3.5/3.6, no Llama 3.3 70B, no Gemma 4 in the EU set. OpenRouter's EU list is nonetheless the **cheapest EU-routed GLM-5.3 row found anywhere in this survey** ($0.55/$1.00 [measured]).

---

## 12. Requesty and Portkey — one documents EU routing, the other does not

**Requesty (US HQ).** **[quoted] from Requesty's docs "EU Routing" page** (`https://docs.requesty.ai/`, read 2026-10-19): "Route your AI traffic through Requesty's EU infrastructure in **Frankfurt, Germany (AWS `eu-central-1`)**. All processing and storage by Requesty stays in the EU. Combine with EU-only approved models for full end-to-end data residency." Endpoints: `https://router.eu.requesty.ai/v1` (OpenAI-compatible) / `https://router.eu.requesty.ai` (Anthropic-compatible). The two-layer caveat, verbatim: "Using the EU endpoint alone only guarantees that **Requesty's processing** stays in the EU. To ensure your data never leaves the EU, you **must also use an EU model** (e.g. `bedrock/claude-sonnet-5-5@eu-central-1` …). If you use a global model …, your request will be forwarded outside the EU for inference." No Requesty-specific per-token target-model prices were quoted this session (their EU tier's target-model coverage tracks the upstream EU-hosted catalogs above).

**Portkey (US HQ).** Docs searched end-to-end this session (`portkey.ai/docs` full text): **no EU-routing / EU-residency feature is documented** [measured by absence]. Gateway-level EU pinning would have to come from the upstream provider selection. Marked: **not documented**.

---

## 13. Answers, cheapest-class arithmetic, and what remains unverified

**Which non-EU platforms give EU-resident (in-EU-region) access to the target models? [measured]**

- **AWS Bedrock** (5 EU regions, in-region standard): Kimi K3, MiniMax M2.5, GLM 5 + GLM 4.7(+Flash), DeepSeek V3.1/V3.2, gpt-oss-120b/20b, Qwen3-235B-A22B(-2507). **Not**: DeepSeek-V4.1-Flash, GLM-5.3, Qwen3.5/3.6, Mistral Medium 3.5, Llama 3.3 70B (no EU rows), Gemma.
- **Azure Foundry Data Zone Standard (Europe)**: DeepSeek-V3.2/-Speciale/V4-Flash(-0731)/V4-Pro, Kimi-K2.5/K2.6/K2.7-Code, Llama-3.3-70B, Mistral-Large-3, **mistral-medium-3-5** — with the explicit EU-member-nation processing promise [quoted]. **Not**: V4.1-Flash, GLM, gpt-oss, Qwen, MiniMax, Gemma, Kimi K3.
- **Alibaba Model Studio Frankfurt**: the only platform EU-hosting **deepseek-v4.1-flash-1017, GLM-5.3, Kimi K3, Qwen3.5-397B-A17B, Qwen3.6-35B-A3B** together — under a "Global" scope whose residency is not documented (uncertainty).
- **Fireworks**: EUROPE multi-region + EU_FRANKFURT_1 single region; every scarce target model serverless-priced, but serverless multi-region does **not** pin to EU; EU-pinning documented for dedicated deployments only.
- **Vertex AI**: target models priced on the `global` endpoint with an explicit **no-residency** statement → **not an EU-residency option**.
- **Cloudflare Workers AI**: target models priced per-token on a global edge; **no EU-residency option documented**.
- **DeepInfra / Together**: cheap per-token or no-region serverless; EU only via undocumented (DeepInfra) or dedicated/VPC (Together) paths.
- **Gateways**: OpenRouter `eu.openrouter.ai` (EU/EEA/UK/CH endpoints, 71-model EU catalog, **no dsv4.1-flash**); Requesty `router.eu.requesty.ai` (Frankfurt, two-layer residency model); Portkey (nothing documented).

**Cheapest DeepSeek-class, EU-resident [our arithmetic over measured quotes]:**
- In-EU-region per-token: **AWS Bedrock eu-central-1 DeepSeek-V3.2 flex/batch $3.70 in / $11.10 out per 1M** [measured] (standard $7.40/$22.20); **Azure Data Zone V3.2 $0.62 / $1.85** [our arithmetic from $0.00062/$0.00185 per-1K meters] — the cheapest EU-processed DeepSeek-row found; **Alibaba Frankfurt deepseek-v4.1-flash-1017 idle $0.141 in / busy $1.131 out** (peak in $0.283) [measured] — the cheapest **V4.1** row, residency-caveated; Fireworks V4.1-Flash-1017 $0.30/$0.006c/$1.20 multi-region (EU-pinning not guaranteed).
- Cross-check vs Part B: Scaleway Paris DeepSeek-V4.1-Flash €0.60/€0.12c/€1.80 ≈ $0.68/$0.13/$2.03 [our arithmetic] remains the best *documented-EU-resident* V4.1 price; Alibaba Frankfurt's idle-tier beats it on input only under the Global-scope caveat.

**Cheapest GLM-class, EU-routed:** **OpenRouter EU z-ai/glm-5.3 $0.55/$1.00** [measured] — roughly half of Cloudflare's own $1.40/$4.40 and Alibaba Frankfurt's $1.131/$3.957; GLM-5.3-flash: OpenRouter EU $0.10/$0.69 vs Fireworks multi-region $0.15/$0.03c/$0.50 (EU pinning unverified) vs Cloudflare $0.15/$0.03c/$0.50. On Bedrock EU the GLM-5.3-class substitutes are GLM 4.7 Flash $0.80/$4.80 and GLM 5 $12.00/$38.40 standard (flex/batch −50%) [measured].

**Kimi K3, EU-resident [measured]:** AWS Bedrock in-region $33.00/$165.00 standard (flex/batch $16.50/$82.50; global-tier rows $30/$150 / $15/$75 are not EU-anchored) vs Alibaba Frankfurt $2.827/$14.133 (Global scope, residency-caveated) — the Alibaba row is ~12× cheaper on input and EU-workspace-hosted, but only Bedrock's carries an unambiguous EU-region anchoring.

**Not offered anywhere in Part C [measured]:** MiniMax M2.5 outside AWS Bedrock EU (and Beijing on Alibaba); Gemma 4 on any non-Google platform surveyed; DeepSeek-V4.1-Flash on AWS/Azure/Vertex/Cloudflare/watsonx.

**Unverified / unknown (explicit):**
1. **IBM watsonx prices** — page JS-collapsed, docs HTTP 403 on re-fetch; no per-token target-model rows read. Nothing asserted beyond catalog membership.
2. **Alibaba Frankfurt "Global"-scope residency** — the Frankfurt workspace is region-scoped in the console UI, but the pricing page does not state that Global-scope calls are processed only in Frankfurt. Interpretation, not a vendor promise.
3. **Fireworks serverless EU pinning** — quota docs say new accounts get GLOBAL only; whether a new account can pin serverless to EUROPE (or pay for EU_FRANKFURT_1 serverless) is unverified; documented EU paths are dedicated deployments / PolicySettings.
4. **Cloudflare Workers AI residency** — global edge; no EU-only option found in the docs read; absence-of-documentation, not a documented negative.
5. **DeepInfra hosting regions** — nothing published on the payload/pages read; unverified.
6. **Together dedicated-endpoint EU pricing** — not read this session.
7. **Azure V4.1-Flash** — "not offered" rests on absence from both the Retail Prices API meters and the Learn availability tables as of 2026-10-19.
8. **AWS "mantle" row semantics** — Kimi K3/K2.x/GLM rows carry `mantle` usage-type labels alongside plain rows; both were priced identically per region, and both were counted as in-region evidence; AWS does not document the label's meaning on the pages read.

## Sources (all read 2026-10-19 unless the page has its own later date)

- AWS: Price List bulk JSON per region, AmazonBedrock offer, publicationDate 2026-10-16 (files parsed for eu-central-1, eu-north-1, eu-west-1, eu-south-1, eu-west-2, us-east-1; e.g. `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/20261016171432/eu-central-1/index.json`); Bedrock docs "Regional availability by models" (anchor `models-region-compatibility`)
- Azure: Microsoft Learn "Models sold directly by Azure — region availability" (saved copy `/tmp/az_regions.md`; Data Zone Standard wording quoted from the same page); Azure Retail Prices API (public JSON, meters for "FW DeepSeek" family)
- Google Vertex AI: DeepSeek/GLM/Kimi/MiniMax/gpt-oss/Llama/Mistral pricing pages; Vertex data-residency documentation (global endpoint, no residency guarantee)
- IBM watsonx: third-party foundation-model catalog page; docs (HTTP 403 on re-fetch)
- Alibaba: `https://www.alibabacloud.com/help/en/model-studio/model-pricing` ("Last Updated: Oct 19, 2026"; Frankfurt/Singapore/Beijing tabs parsed from page payload)
- Fireworks: `https://docs.fireworks.ai/regions`; `https://docs.fireworks.ai/serverless/pricing`; account-quota docs (GLOBAL quota)
- Cloudflare: `https://developers.cloudflare.com/workers-ai/platform/pricing/`; `https://developers.cloudflare.com/workers-ai/platform/data-usage/` (dateModified 2026-10-16)
- DeepInfra: first-party live models JSON (180 entries, read 2026-10-19)
- Together: privacy/data-usage docs (serverless region statement)
- OpenRouter: `https://openrouter.ai/api/v1/models` (468 models) + EU-filtered set (71) + per-model endpoint dumps (`deepseek/deepseek-v4.1-flash-1017` etc.)
- Requesty: `https://docs.requesty.ai/` — "EU Routing" page (Frankfurt/eu-central-1, two-layer table quoted)
- Portkey: `https://portkey.ai/docs` full-text (no EU-routing feature found)
- FX: `https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD` (ECB rate 1 EUR = 1.1253 USD, dated 2026-10-16, fetched 2026-10-19)
