# Research: DeepSeek-V4.1-Flash-1017 vs DeepSeek-V4.1-Flash, GLM-5.3-Flash, and Sonnet 5.5

**Status:** Research note, v1 (advisor pass — `greenpt/deepseek-v4.1-flash` — incorporated: snapshot attribution made conditional in §3.2's header, secondhand AA figures labeled with index version + read date, cost-per-task assumptions made explicit, vendor-reported deltas re-flagged in §5, probe sample size disclosed). All figures were checked against the sources cited at the point of claim on 2026-10-18 — one day after the 1017 snapshot shipped, so independent re-measurements are still thin and vendor-reported numbers are flagged as such. Speed (§3) and cost (§4) mix *published* figures with **our own controlled measurements against our configured greenpt endpoint** (method and caveat in §3.2). Intelligence (§5) reconciles vendor benchmarks with Artificial Analysis' independent index, which currently ranks these four very differently than the vendor coding benchmarks do.

**Scope:** PP (prefill/processing throughput), TG (decode/output throughput), TTFT (time to first token), cost per task, and intelligence for `deepseek-v4.1-flash-1017` (DeepSeek's Oct 17, 2026 snapshot) against (a) the previous `deepseek-v4.1-flash` snapshot, (b) `glm-5.3-flash`, and (c) Claude Sonnet 5.5. Framed for our stack: greenpt is the provider configured in this environment's `models.json`, which serves `deepseek-v4.1-flash` and `glm-5.3-flash` but no Claude model.

## Prompt, Agent(s), and LLM(s) Used

- **Prompt (verbatim):** "What is the performance of DeepSeek-V4.1-Flash-1017 in terms of PP, TG, TTFT, cost per task, and intelligence when compared to DeepSeek-V4.1-Flash, GLM5.3-Flash, and Sonnet 5.5?"
- **Agent:** run **inline by the main pi session** — the `researcher` background agent is not registered in this environment (`subagent` returns "Available agents: none"), same as the earlier webcam note in this directory.
- **LLM:** `glm-5.3-flash` served by GreenPT (`PI_PROVIDER=greenpt`, `PI_MODEL=glm-5.3-flash`) — i.e. one of the models under comparison. This note therefore **cannot** be treated as an independent evaluation of GLM-5.3-Flash's own benchmark claims; every GLM figure below is quoted from its source, not from this model's judgment.
- **First-party measurement:** a ~10-request streaming probe against `https://api.eu.greenpt.ai/v1` (our configured provider, key from env; total spend ≈ $0.02) measuring client TTFT, server-reported `inferenceTiming.ttftMs`, and decode tok/s. Script inline in the session transcript; method and limits in §3.2.
- **Search stack:** DuckDuckGo web search (Exa rate-limited, 429); content via direct fetch. LLM-distilled page extractions were spot-checked against stored raw page text where the figure matters (pricing, benchmarks); the raw pages fetched this session (deepseek.com news, api-docs pricing + 1017 news, HF model card, docs.z.ai pricing, greenpt.com/models, platform.claude.com overview, openrouter llms.txt, AA model page, llm-stats, aider leaderboards) remain citable from this note's source list at the URLs shown.
- **Advisor pass:** `greenpt/deepseek-v4.1-flash` reviewed the draft; its six concerns (snapshot attribution, AA provenance dating, cost-assumption exposure, vendor-vs-measured labeling, probe n, self-reference disclosure) are incorporated as noted in **Status**.

---

## 1. What DeepSeek-V4.1-Flash-1017 is (official facts)

- **1017 is a same-price, same-name snapshot upgrade**, live on web/app/API under the model name `deepseek-flash`; "legacy names `deepseek-v4-flash` and `deepseek-v4-flash-vision-exp` are still accepted, but the corresponding models have been retired, their requests are served by the DeepSeek-V4.1-Flash-1017 model and billed at the Flash price" ([DeepSeek API pricing](https://api-docs.deepseek.com/quick_start/pricing)). DeepSeek's announcement: "Stronger benchmark performance, faster task completion, and shorter outputs than the previous version—a Pareto improvement in performance and cost. Now live on our website, app, and API." ([api-docs news, 2026-10-17](https://api-docs.deepseek.com/news/news261017/))
- **Weights are open, MIT-licensed**, on Hugging Face and ModelScope ([HF model card](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1017)).
- **Context 1M tokens, max output ≥ 256K (API allows 384K)** — HF card "context_window = 1M tokens", "max_tokens ≥ 256K" (same); API docs table "Context length: 1M", "MAXIMUM: 384K", concurrency 2500 ([pricing](https://api-docs.deepseek.com/quick_start/pricing)).
- **Architecture (the V4.1-Flash family, Sept 2026):** "552B-parameter MoE", "New Causal Encoder–Decoder architecture: just 8B active parameters for input, 16B for output"; KV cache needs "1/4 the HBM, 1/8 the SSD storage" vs the previous generation ([deepseek.com news](https://www.deepseek.com/en/news/deepseek-v4-1-flash/)). Parameter counts for the 1017 snapshot itself are not restated in the HF card.
- The 1017 release also **opened DeepSeek's Search/Fetch APIs** to all developers at "$0.75 per 1,000 calls" per endpoint ([api-docs news](https://api-docs.deepseek.com/news/news261017/)).

## 2. Intelligence: two very different stories

**The headline conflict:** on vendor agentic-coding benchmarks the 1017 snapshot leads this group; on Artificial Analysis' broad independent index it trails both GLM-5.3-Flash and Sonnet 5.5 by ~16 index points. Both are real; they measure different things.

| Model | AA Intelligence Index v4.3.2 (**secondhand** — AA's own pages are client-rendered; every figure here is via the cited secondary, all read 2026-10-18) | DeepSWE v1.1 (coding agent) | Terminal-Bench | HLE |
| --- | --- | --- | --- | --- |
| **DeepSeek-V4.1-Flash-1017** | ≈ 39.5 ([benchlm](https://benchlm.ai/models/deepseek-v4-1-flash), citing AA v4.3.2; AA has not visibly re-ranked the 1-day-old snapshot — predecessor scored 39–40) | **77.0** (vendor, HF card) | **42.3** TB4.0 (vendor, HF card); 90.6% TB2.1 ([benchlm](https://benchlm.ai/models/deepseek-v4-1-flash)) | 42.6 (44.0 text-only †) (vendor, HF card) |
| **DeepSeek-V4.1-Flash** (previous snapshot) | 39–40 — "(Max) at 39" ([AA release page](https://artificialanalysis.ai/models/releases/deepseek-v4-1-flash)); "40 … (Reasoning, Max Effort)" ([deepinfra](https://deepinfra.com/blog/deepseek-v4-1-flash-api-benchmarks), [Dataconomy](https://dataconomy.com/ai-models/deepseek-v4-1-flash/), both citing AA) | 74.2 (vendor-reported, via [aicoder](https://aicoder.com/news/news-20261017-deepseek-v4-1-flash-1017-open-weights-search-fetch-api)) | 31.2 TB4.0 (vendor-reported, same) | — |
| **GLM-5.3-Flash** | **57** (AA, via [buildfastwithai](https://blog.buildfastwithai.com/glm-5-3-flash-review-benchmarks-price-is-it-worth-it-2026) and [ampere.sh](https://www.ampere.sh/blog/glm-5-3-flash-vs-glm-5-2)) | 63.4 (vendor, z.ai via [opper.ai](https://opper.ai/zhipu/glm-5-3-flash)) | 84.3 TB2.1 (vendor, same) | 55.3 w/ tools (vendor, same) |
| **Claude Sonnet 5.5** | 56 at max effort (AA, via [metapress](https://metapress.com/claude-sonnet-5-5-the-new-number-one-on-the-intelligence-index/), [tabbit](https://go.tabbit.ai/model/claude-sonnet-5-5/reviews/artificialanalysis-intelligence-index-and-agent-benchmarks); 47 at high effort — [AA model page](https://artificialanalysis.ai/models/claude-sonnet-5-5-high) via search snippet) | not published (Anthropic docs pages checked — [overview](https://platform.claude.com/docs/en/models/sonnet-5-5/overview)) | not published | not published |

† "text-only subset of HLE. We use the Claude Code harness for Terminal-Bench 4.0 and the Mini-SWE-V2 harness for DeepSWE v1.1." ([HF card](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1017))

AA's index version shifts with methodology updates; the 39.5 reading cites v4.3.2 ([benchlm](https://benchlm.ai/models/deepseek-v4-1-flash)), while the 57/56 readings predate or match that version but were not re-verified against AA directly — none of the three should be quoted as if read off artificialanalysis.ai itself.

**How to read this:**

- The 1017-vs-predecessor delta is **vendor-reported and consistent**: DeepSWE 74.2→77.0, TB4.0 31.2→42.3, plus "faster task completion, and shorter outputs" ([HF card](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1017), [api-docs news](https://api-docs.deepseek.com/news/news261017/), [aicoder](https://aicoder.com/news/news-20261017-deepseek-v4-1-flash-1017-open-weights-search-fetch-api)). On AA's index the movement so far is ≈ nil (39–40 → ≈39.5, within measurement noise).
- AA II context: the current open-weight median is ~18–27 depending on cohort ([Dataconomy](https://dataconomy.com/ai-models/deepseek-v4-1-flash/), [AA](https://artificialanalysis.ai/models/claude-sonnet-5-5-high) via snippet) — DeepSeek's ~40 is far above typical open weight flash-tier models, but GLM-5.3-Flash (57) and Sonnet 5.5 (56) sit near the top of the whole index.
- Benchmarks are **not interchangeable**: DeepSWE/TB are harness-scored coding-agent runs (harness choice matters — DeepSeek footnotes theirs), while AA II blends 10 agentic/knowledge evals (AA-Briefcase, GDPval-AA, Terminal-Bench 4.0, HLE, etc. — [AA](https://artificialanalysis.ai/models/deepseek-v4-1-flash-1017)). A model can gain on one axis and stay flat on the other; that is exactly what 1017 did.

## 3. Speed: PP, TG, TTFT

### 3.1 Published figures

No vendor in this comparison publishes PP/TG/TTFT for their first-party API in text form: DeepSeek's news pages carry benchmarks/pricing as images only ([news page](https://www.deepseek.com/en/news/deepseek-v4-1-flash/)), Anthropic publishes only a qualitative "Comparative latency: Fast" label for Sonnet 5.5 ([docs](https://platform.claude.com/docs/en/models/sonnet-5-5/overview)). What third parties measured:

| Model | Output speed (TG) | TTFT | Source quality |
| --- | --- | --- | --- |
| DeepSeek-V4.1-Flash-1017 | not yet independently published (snapshot is 1 day old) | not yet independently published | — |
| DeepSeek-V4.1-Flash | ~271 tok/s latest / 210 tok/s 24-h avg, TTFT 298 ms — **Ollama Pro's hosting**, not DeepSeek first-party ([ollamatps](https://ollamatps.com/models/ollama/deepseek-v4.1-flash/)); AA tracks it but numbers aren't extractable ([AA model page](https://artificialanalysis.ai/models/deepseek-v4-1-flash)) | 298 ms (same, same caveat) | secondary, third-party host |
| GLM-5.3-Flash | ~50 tok/s; "slower than average and very verbose" (AA, via [buildfastwithai](https://blog.buildfastwithai.com/glm-5-3-flash-review-benchmarks-price-is-it-worth-it-2026)) | — | secondary citing AA |
| Claude Sonnet 5.5 | 140 tok/s (fastest Sonnet-5.5 variant, "Max, Default Fallback" — [AA release page](https://artificialanalysis.ai/models/releases/claude-sonnet-5-5)) | 0.40 s p95 via Anthropic, trailing 7 days ([llm-stats telemetry](https://llm-stats.com/models/claude-sonnet-5-5)) | secondary citing AA / aggregator telemetry |

### 3.2 Our own measurements (greenpt EU — **endpoint as served; DeepSeek snapshot unconfirmed**)

The endpoint's responses report the model string verbatim as `deepseek-v4.1-flash` — no snapshot suffix — and greenpt's catalog does not disclose which DeepSeek snapshot that maps to ([greenpt.com/models](https://greenpt.com/models) lists no snapshot). Given DeepSeek's model-name policy (§1) it is *presumably* 1017, but **every number in this section measures whatever greenpt serves today, not a confirmed 1017 build**, and the 1017-vs-predecessor comparison below is explicitly conditional on that assumption.

Method: streaming chat completions to our configured greenpt endpoint, temperature 0; two prompt sizes (~0.7k and ~5.5k real tokens) for TTFT scaling, plus a fixed 400-word generation for decode speed; server-reported `inferenceTiming.ttftMs` used as TTFT (client-observed TTFT additionally includes network + queueing + reasoning-to-first-*visible*-token). **Sample size: n ≈ 10 requests total, a single run per condition — no spread/min/max available; treat every figure as indicative of *our provider*, not of the model families generally.** Both models ran with reasoning enabled (provider default; `reasoning_effort=low` still produced 381–1,099 reasoning tokens on DeepSeek), which inflates any client-visible TTFT — that is why the server-reported `ttftMs` is preferred here.

| Metric (greenpt EU) | `deepseek-v4.1-flash` | `glm-5.3-flash` |
| --- | --- | --- |
| TTFT @ ~0.7k-token prompt | **0.32 s** | **1.25 s** |
| TTFT @ ~5.5k-token prompt | **0.88 s** | **5.06 s** |
| **PP ≈ prefill rate** (uncached delta) | **≈ 5.7k tok/s** | **≈ 1.0k tok/s** |
| **TG ≈ decode rate** (content phase) | **≈ 112 tok/s** | **≈ 34 tok/s** |
| Reasoning-token overhead | heavy: 209–1,099 tokens even on short asks | light: 0–20 tokens on same asks |

Both snapshots/models on greenpt are 5.5k-prompt-friendly (sub-second DeepSeek prefill; GLM ~5 s), but **greenpt's DeepSeek decodes ~3× faster than its GLM** — consistent with AA's "slower than average" verdict on GLM-5.3-Flash and with the CED architecture's 16B-active output stage. Note greenpt does **not** disclose which DeepSeek snapshot `deepseek-v4.1-flash` maps to (see §3.2 header); given DeepSeek's model-name policy (§1) it is presumably 1017, but that is unverified from greenpt's side — the greenpt-relative *DeepSeek-vs-GLM speed* conclusions stand regardless of snapshot, the *1017-specific* ones do not.

### 3.3 PP/TG/TTFT verdict

- **TTFT:** Sonnet 5.5 (0.40 s p95, Anthropic) and DeepSeek (0.3–0.9 s on greenpt, similar scale on first-party per the KV-cache design) are in the same class; GLM-5.3-Flash is the laggard (~1.25 s at 1k, ~5 s at 5.5k on greenpt).
- **TG:** Sonnet 5.5 ≈ 140 tok/s (AA) and greenpt-DeepSeek ≈ 112 tok/s lead; GLM-5.3-Flash ≈ 34–50 tok/s trails.
- **PP:** our greenpt prefill estimates put DeepSeek ≈ 5–6× GLM; no published first-party PP exists for any of the four, and 1017's CED/KV-cache changes (§1) are specifically pitched at prefill/cache efficiency.
- **1017 vs predecessor:** DeepSeek claims faster task completion + shorter outputs, no published tok/s delta; independent speed re-measurement doesn't exist yet (as of 2026-10-18).

## 4. Cost per task

### 4.1 Official pricing (peak rates, USD per 1M tokens)

| Model | Input | Cached input | Output | Context / max out | Source |
| --- | --- | --- | --- | --- | --- |
| DeepSeek-V4.1-Flash-1017 (`deepseek-flash`) | $0.30 | $0.006 | $1.20 | 1M / 384K | [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing) |
| — off-peak (half price) | $0.15 | $0.003 | $0.60 | — | same (off-peak = "all other hours, incl. weekends") |
| GLM-5.3-Flash (z.ai first-party) | $0.15 | $0.03 | $0.50 | 1M / — | [docs.z.ai pricing](https://docs.z.ai/guides/overview/pricing) |
| Claude Sonnet 5.5 | $2.00 | $0.10 (cache read) | $10.00 | 1M / 128K (300K batch beta) | [Anthropic docs](https://platform.claude.com/docs/en/models/sonnet-5-5/overview) |

Third-party-hosted variants differ (e.g. OpenRouter lists GLM-5.3-Flash at $0.048/$0.20 — [openrouter.ai](https://openrouter.ai/z-ai/glm-5.3-flash); greenpt serves glm-5.3-flash at **€0.11/€0.44** and deepseek-v4.1-flash at **€0.22/€1.10** — [greenpt.com/models](https://greenpt.com/models), matching our `models.json` entries).

### 4.2 Derived cost-per-task example (our arithmetic, not a benchmark — assumptions stated for recompute)

AA publishes a weighted "cost per Intelligence Index task" but the per-model values are not extractable from its pages (client-rendered) and no citing secondary gave USD figures for these four. Derived illustration instead, with every assumption explicit: **rate cards as read 2026-10-18 at peak rates** (§4.1 table; DeepSeek off-peak halves input+output), **cache-hit assumption 80% of the 100k input** (cached at each vendor's cache-hit/read price), **output 8k tokens billed as completion tokens — and on greenpt's and DeepSeek's APIs reasoning tokens are billed as completion tokens, so in a reasoning-heavy run the 8k output budget is consumed by thinking+answer combined; a reasoning-heavy task needing 8k of *answer* plus reasoning would cost proportionally more**:

- **DeepSeek-1017:** 20k×$0.30 + 80k×$0.006 + 8k×$1.20 = **$16.08** (off-peak: **$8.04**)
- **GLM-5.3-Flash:** 20k×$0.15 + 80k×$0.03 + 8k×$0.50 = **$9.40**
- **Sonnet 5.5:** 20k×$2.00 + 80k×$0.10 + 8k×$10.00 = **$128.00**

Two adjustments matter in practice: (1) agentic loops multiply *output* tokens, which penalizes Sonnet 5.5 hardest (10× DeepSeek's output rate) and rewards 1017's vendor-claimed "shorter outputs than the previous version" ([api-docs news](https://api-docs.deepseek.com/news/news261017/)); (2) DeepSeek's off-peak schedule (half price, ~most hours) is unique among the three. Directionally this matches AA's cost-per-task commentary: GLM-5.3-Flash sits on the intelligence-vs-cost Pareto frontier, ~⅐ the cost per task of comparable-intelligence models (AA via [qubrid](https://www.qubrid.com/blog/glm-53-flash-benchmarks-official-and-independent-results)), while Sonnet 5.5 shows "the highest output token usage measured by the site and a higher per-task cost" (AA via [tabbit](https://go.tabbit.ai/model/claude-sonnet-5-5/reviews/artificialanalysis-intelligence-index-and-agent-benchmarks)).

## 5. Verdict for our stack

- **DeepSeek-V4.1-Flash-1017** is a Pareto bump over its predecessor on **vendor-reported** coding-agent benchmarks (DeepSWE 74.2→77.0, TB4.0 31.2→42.3, per [aicoder](https://aicoder.com/news/news-20261017-deepseek-v4-1-flash-1017-open-weights-search-fetch-api) quoting DeepSeek) at an identical price and model name as of 2026-10-18 ([DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing)), with MIT weights and the fastest prefill+decode we can measure on our own provider (snapshot unconfirmed, §3.2). It remains behind GLM-5.3-Flash and Sonnet 5.5 on AA's broad intelligence index — for general agentic/knowledge work, not coding-agent runs, the gap is real (~16 points).
- **GLM-5.3-Flash** is the intelligence-per-dollar pick (AA 57, cheapest published pricing) but the slowest of the three on every speed axis we measured or found.
- **Sonnet 5.5** is the intelligence-and-speed pick (AA 56 at max effort, 140 tok/s, 0.40 s TTFT) at ~8–13× the per-task cost of the other two — and greenpt doesn't serve it, so using it here means adding a second provider (which is exactly what [#71](https://github.com/MigukNamja/run-pi-in-colima/issues/71) is triaging).
- For pi on greenpt: `deepseek-v4.1-flash` (presumably 1017) is the right default for coding/agent loops (speed + cost + DeepSWE lead); keep `glm-5.3-flash` where its broader intelligence matters and latency is acceptable. **This recommendation is scoped to greenpt-hosted serving as measured in §3.2 — it is not a model-family verdict, and this note (authored by glm-5.3-flash itself) deliberately draws no GLM-vs-DeepSeek intelligence conclusion from our probe.**

## Sources

Primary (vendor/first-party): [DeepSeek V4.1-Flash news](https://www.deepseek.com/en/news/deepseek-v4-1-flash/) · [DeepSeek 1017 news](https://api-docs.deepseek.com/news/news261017/) · [DeepSeek API pricing](https://api-docs.deepseek.com/quick_start/pricing) · [HF: DeepSeek-V4.1-Flash-1017](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1017) · [z.ai pricing](https://docs.z.ai/guides/overview/pricing) · [z.ai GLM-5.3-Flash blog](https://z.ai/blog/glm-5.3-flash) (quoted via [opper.ai](https://opper.ai/zhipu/glm-5-3-flash); page itself not text-extractable) · [Anthropic Sonnet 5.5 overview](https://platform.claude.com/docs/en/models/sonnet-5-5/overview) · [Anthropic pricing docs](https://platform.claude.com/docs/en/about-claude/pricing) · [greenpt.com/models](https://greenpt.com/models) · greenpt API probe (this session).

Secondary (independent measurement/aggregation, labeled where used): Artificial Analysis pages and release pages (via citing articles and search snippets; numbers not directly extractable) · [benchlm.ai](https://benchlm.ai/models/deepseek-v4-1-flash) · [llm-stats.com](https://llm-stats.com/models/claude-sonnet-5-5) · [ollamatps.com](https://ollamatps.com/models/ollama/deepseek-v4.1-flash/) · [deepinfra blog](https://deepinfra.com/blog/deepseek-v4-1-flash-api-benchmarks) · [aicoder](https://aicoder.com/news/news-20261017-deepseek-v4-1-flash-1017-open-weights-search-fetch-api) · [metapress](https://metapress.com/claude-sonnet-5-5-the-new-number-one-on-the-intelligence-index/) · [tabbit](https://go.tabbit.ai/model/claude-sonnet-5-5/reviews/artificialanalysis-intelligence-index-and-agent-benchmarks) · [buildfastwithai](https://blog.buildfastwithai.com/glm-5-3-flash-review-benchmarks-price-is-it-worth-it-2026) · [ampere.sh](https://www.ampere.sh/blog/glm-5-3-flash-vs-glm-5-2) · [qubrid](https://www.qubrid.com/blog/glm-53-flash-benchmarks-official-and-independent-results) · [opper.ai](https://opper.ai/zhipu/glm-5-3-flash) · [Dataconomy](https://dataconomy.com/ai-models/deepseek-v4-1-flash/).

**Known gaps:** (1) AA's per-model Output Speed / TTFT / cost-per-task values for these four could not be extracted (client-rendered pages; only secondaries quoting AA are cited). (2) No independent benchmark or speed re-measurement of the 1017 snapshot existed at research time (shipped 2026-10-17). (3) greenpt does not disclose the DeepSeek snapshot behind `deepseek-v4.1-flash`. (4) Vendor benchmarks use vendor-chosen harnesses (DeepSeek footnotes Claude Code / Mini-SWE-V2) — cross-vendor deltas carry harness bias.
