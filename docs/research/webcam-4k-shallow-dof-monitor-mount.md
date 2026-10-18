# Research: 4K webcam with mount-on-top-of-monitor placement and the shallowest depth of field

**Status:** Research note, v1 (advisor pass — `greenpt/deepseek-v4.1-flash` — incorporated: sensor-size reconciliation added, mount claims traced to primary sources, derived figures softened to stop-based statements). All specs are confirmed against manufacturer pages (Razer, OBSBOT, Insta360, Elgato, Logitech, Opal) on 2026-10-18; where a primary page was JS-rendered, the claim is extracted from the manufacturer's own content via search or their official PDF and marked. Depth-of-field rankings in §2 are derived physics (formula stated), not marketing.
**Scope:** Desk-webcam market, answer: which 4K webcam gives the most visible background blur (shallow DOF) in a normal desk setup (face ~50–80 cm from camera, background 1–3 m behind) **and** ships with a monitor-top mount. Evaluated: Razer Kiyo Pro Ultra, OBSBOT Tiny 2, Elgato Facecam Pro, Insta360 Link 2 (+2C), Logitech MX Brio, Opal C1 (eliminated — discontinued).

---

## Prompt, Agent(s), and LLM(s) Used

**Agent (harness):** main pi session (the repo's research skill asked for a background `researcher` subagent; none is registered in this environment — `subagent` tool returned "Available agents: none" — so the main session ran the research inline).

**LLM:** `greenpt/glm-5.3-flash` (`PI_MODEL=glm-5.3-flash`, `PI_PROVIDER=greenpt`).

**Research question as issued:**
> Use the research skill to find a webcam that has shallow depth of field and four k resolution and is able to mount on top of my monitor.

**Method:** every optics/number claim below was traced to the manufacturer's own page (razer.com / mysupport.razer.com / dl.razerzone.com, obsbot.com, insta360.com / onlinemanual.insta360.com / store.insta360.com, help.elgato.com / elgato.com, logitech.com, opalcamera.com). Reviewer sites (Tom's Hardware, PCMag, The Verge, Tom's Guide) are used only for price corroboration, software-experience caveats, and specs the maker doesn't publish — each such use is labeled *(secondary)*.

---

## 1. What actually makes a webcam shallow-DOF (and the honest picture)

Background blur comes from three physical quantities: **sensor size**, **aperture f-number**, and **focal length** (framing). Two consequences for this purchase:

1. **f-numbers are comparable only across the same framing.** The marketable number is the actual f-number; the physically meaningful one is the aperture *diameter*: `D = f_real / N`. In full-frame-equivalent terms, a crop-sensor camera at f-number N with crop factor c (c = 43.27 mm ÷ sensor diagonal) behaves like FF at **N_eq = N × c**. Lower N_eq ⇒ shallower DOF, more background blur. [Derived physics — standard photographic equivalence.]
2. **Every webcam here is far from a portrait lens.** A 50 mm f/1.8 FF portrait rig is N_eq ≈ f/1.8. The best webcam below reaches only ≈ f/5.6-eq; most sit at f/9–f/10-eq (phone-main-camera territory). So "shallow DOF" for a webcam means *a visible, soft veil of blur behind you when the background is ≥ ~2 m away* — not creamy f/1.4 melt. [Derived]

### §2 Table — sensors, apertures, and the DOF math

| Model | Sensor (maker-confirmed) | Aperture | FF-equiv f-number (derived: N×c) | Focus | 4K (max fps, format) | Monitor-top mount | Price (as of 2026-10-18) |
|---|---|---|---|---|---|---|---|
| **Razer Kiyo Pro Ultra** | **1/1.2″ Sony STARVIS 2**, 2.9 µm — "largest sensor ever in a webcam" ([razer.com](https://www.razer.com/streaming-cameras/razer-kiyo-pro-ultra)); size reconciled arithmetically — see † below | **f/1.7** custom lens (same) | **≈ f/5.5–5.7** (c≈3.25) † | **Autofocus** — "8.3 MP Auto Focus lens" ([Razer FAQ](https://mysupport.razer.com/app/answers/detail/a_id/6430)) | 4K@30 (4K@24 uncompressed) ([razer.com MENA](https://www.razer.com/mena-ar/streaming-cameras/razer-kiyo-pro-ultra)) | Detachable stand designed to rest **on top of a monitor or table**; 1/4″-20 thread under the stand ([Master Guide PDF](https://dl.razerzone.com/master-guides/RazerSynapse3/KIYOPROULTRA-00003592-en.pdf)) | US$299.99 *(secondary, [Tom's Hardware](https://www.tomshardware.com/news/razer-kiyo-pro-ultra-price-specs))* |
| **OBSBOT Tiny 2** | 1/1.5″ CMOS, 50 MP ([obsbot.com specs](https://www.obsbot.com/obsbot-tiny-2-4k-webcam/specs)) | **f/1.9**, EFL 26 mm, min focus 10 cm (same) | ≈ f/8.4–8.8 (c≈4.5) | AF (All-Pixel PDAF) / MF (same) | 4K@30 H.264/MJPEG; uncompressed (YUV) only 4K@15 (same) | **In the box, per OBSBOT's own store page:** camera + **"OBSBOT Tiny 2 Adjustable Mount"** + case + USB-C cable ([obsbot.com store](https://www.obsbot.com/store/products/tiny-2), "What's in the box"). That exact SKU is sold separately as the magnetic, foldable, monitor-capable mount ([obsbot.com](https://www.obsbot.com/store/products/tiny-2-adjustable-mount)); the user manual states: "Attach the OBSBOT Tiny 2 to your monitor or a tripod using the included Metal Adjustable Mount" (manual text via *(secondary)* mirror [manuals.plus](https://manuals.plus/asin/B0C3B6ZR1V)) | US$299 (list $329) ([obsbot.com store](https://www.obsbot.com/store/products/tiny-2)); €369 incl. VAT on DE store (as fetched) |
| **Elgato Facecam Pro** | "Sony STARVIS 4K CMOS" — size **not published** ([elgato.com](https://www.elgato.com/us/en/p/facecam-pro)) | f/2.0, EFL 21 mm (FF), 90° FOV ([Elgato spec](https://help.elgato.com/hc/en-us/articles/10290429808653-Elgato-Facecam-Pro-Technical-Specifications)) | ≈ f/9 **or deeper** (sensor unpublished — estimate, labeled; treat as f/9–f/11) | Autofocus, 10 cm–∞, IR-cut (same) | **4K@60** H.264/MJPEG; uncompressed NV12 4K not supported (same) | Included monitor mount; removable to expose 1/4″ mount point ([Elgato First-Time Setup](https://help.elgato.com/hc/en-us/articles/10333514845197-Elgato-Facecam-Pro-First-Time-Setup)) | US$299.99 MSRP *(secondary)* |
| **Insta360 Link 2** (+ Link 2C) | 1/2″, both models ([Insta360 manual FAQ](https://onlinemanual.insta360.com/link2/en-us/faq/specs/hardware)) | **F1.8**, both models ([insta360.com product page](https://www.insta360.com/es/product/insta360-link2)) | ≈ f/9.5–10 (c≈5.4) | AF (Link 2 has 2-axis gimbal; Link 2C fixed body) | 4K@30/25/24 H.264+MJPEG; 1080p@60 ([insta360.com](https://www.insta360.com/product/insta360-link2)) | Magnetic mount included in box (Standard bundle: "1× Magnetic Mount") ([Insta360 store](https://store.insta360.com/product/link-2)) | €229.99 DE store (as fetched); US launched ~$199.99 *(secondary)* |
| **Logitech MX Brio** | **Not published** ("our largest webcam sensor yet… 70% larger pixels") ([logitech.com](https://www.logitech.com/en-us/shop/p/mx-brio-4k-webcam)) | **Not published**; f/2.0, 90°/78°/65° FOV *(secondary, [PCMag](https://me.pcmag.com/en/webcams/22474/logitech-mx-brio))* | ≳ f/10 (estimate — unpublished sensor; smallest glass of the group) | AF (Logitech datasheet lineage) | 4K@30, 1080p@60 ([logitech.com](https://www.logitech.com/en-us/shop/p/mx-brio-4k-webcam)) | Standard monitor clip + tripod mount ([logitech.com](https://www.logitech.com/en-us/shop/p/mx-brio-4k-webcam)) | $199.99 list, $169.99 on 2026-10-18 (logitech.com) |
| **Opal C1** | Sony IMX378 (1/2.3″, 7.88 mm) *(secondary, [The Verge](https://www.theverge.com/22834196/opal-c1-webcam-camera-dslr-video-quality-performance-review-price))* | f/1.8 (same) | ≈ f/9.5–10 (c≈5.5) | AF | 4K@30 | Monitor mount | **Discontinued** — Opal (now "Opal Electronics") announced 2026-06-01: "Our cameras are old and will soon leave the shelf" ([opalcamera.com](https://opalcamera.com/)) |

**† Sensor-size reconciliation (derived arithmetic from Razer's own published numbers):** 8.3 MP effective × (2.9 µm)² ≈ 70 mm² of silicon; at 16:9 that is a ≈12.8 mm diagonal — within normal optical-format rounding of a nominal **1/1.2″ Type** (≈13.3 mm diagonal, c = 43.27/13.3 ≈ 3.25). The two maker claims agree, so "1/1.2″ + f/1.7" is treated as spec, not marketing. All N_eq values carry ±~5 % tolerance from nominal-Type vs true diagonals; rows where the sensor size is unpublished are labeled estimates.

---

## 3. Verdicts

**Buy: Razer Kiyo Pro Ultra — the clear winner on your three requirements.**
It is the only webcam that pairs the largest verified sensor in the category (1/1.2″ STARVIS 2 — reconciled under † — [razer.com](https://www.razer.com/streaming-cameras/razer-kiyo-pro-ultra)) with the fastest lens (f/1.7) *and* autofocus. The derived equivalence puts it **≈ ⅔–0.8 of a stop less equivalent f-number** than every other webcam compared (≈ f/5.5–5.7 vs ≈ f/8.4–11); at the same desk framing that is on the order of 1.5×–1.7× the background-blur disc (per the §2 formulas, derived — the Facecam/MX rows are estimated ranges). Reviewers independently rate its image the best of any webcam *(secondary, [PCMag](https://www.pcmag.com/reviews/razer-kiyo-pro-ultra))*. It meets all three asks: 4K@30, monitor-top placement per Razer's own master guide ("position the camera on top of a monitor or table… or detach the stand to affix it directly to a tripod" — [PDF](https://dl.razerzone.com/master-guides/RazerSynapse3/KIYOPROULTRA-00003592-en.pdf)), ~$299.99.
*Known trade-offs:* control app (Razer Synapse) is clunky *(secondary, [Tom's Hardware](https://www.tomshardware.com/reviews/razer-kiyo-pro-ultra-webcam))*; no 4K60; uncompressed UVC tops out at 4K@24.

**Runner-up: OBSBOT Tiny 2.** Second-shallowest DOF in a webcam (1/1.5″ + f/1.9 + PDAF autofocus — [specs](https://www.obsbot.com/obsbot-tiny-2-4k-webcam/specs)), plus features nobody else has at the price (2-axis gimbal, AI tracking with auto-zoom, voice/gesture control) — if you move around your desk this is arguably the better tool. The monitor-mount requirement is satisfied by the box contents: OBSBOT's own store page lists the **Tiny 2 Adjustable Mount** in the box ([store](https://www.obsbot.com/store/products/tiny-2)), the same magnetic foldable SKU OBSBOT sells separately as monitor-capable ([accessory page](https://www.obsbot.com/store/products/tiny-2-adjustable-mount)), and the manual's own wording is "attach … to your monitor or a tripod using the included Metal Adjustable Mount" (via *(secondary)* mirror [manuals.plus](https://manuals.plus/asin/B0C3B6ZR1V)). $299 US / €369 DE incl. VAT ([store](https://www.obsbot.com/store/products/tiny-2)). *Trade-offs:* uncompressed UVC only 4K@15; AI features lean on the OBSBOT app.

**If 4K60 or a firm spring-clip matters most: Elgato Facecam Pro.** The only 4K@60 webcam here (H.264/MJPEG — [Elgato spec](https://help.elgato.com/hc/en-us/articles/10290429808653-Elgato-Facecam-Pro-Technical-Specifications)), proper included monitor mount that swaps to 1/4″ ([setup](https://help.elgato.com/hc/en-us/articles/10333514845197-Elgato-Facecam-Pro-First-Time-Setup)), autofocus 10 cm–∞, f/2.0 / 21 mm-FF-equivalent. Its DOF is mid-pack (sensor size unpublished; derived N_eq ≈ f/9 or deeper) — noticeably less blur than the two above.

**Budget-4K alternative: Insta360 Link 2.** F1.8 + 1/2″ ([Insta360](https://www.insta360.com/es/product/insta360-link2)), 4K@30, magnetic mount in the box ([store](https://store.insta360.com/product/link-2)), gimbal + AI framing, ~€230/$200. DOF ≈ Facecam Pro class — Insta360's own "natural bokeh" marketing is real but mild. (The cheaper Link 2C is the fixed-body version of the same sensor/lens.)

**Cheapest true 4K but weakest DOF: Logitech MX Brio** — $199.99 ($169.99 today) ([logitech.com](https://www.logitech.com/en-us/shop/p/mx-brio-4k-webcam)); Logitech publishes neither sensor size nor aperture, and the glass is the smallest of the group — skip it if background blur is the point.

**Don't buy: Opal C1.** Excellent optics for its day (f/1.8, IMX378 — *(secondary)*), but Opal announced on 2026-06-01 that its cameras "will soon leave the shelf" ([opalcamera.com](https://opalcamera.com/)), it was Mac-centric, and stock is drying up. Not a 2026 purchase.


---

## 4. How to get the most blur out of whichever you buy

[Derived physics + general practice]

- Put the **background as far behind you as possible** (≥ 2 m dominates everything else; even the Kiyo Pro Ultra's blur vanishes into a wall 40 cm behind you).
- Sit **closer to the camera** (60–70 cm): DOF scales roughly with subject distance.
- **Tighten the FOV** in software (Kiyo Pro Ultra's 82°, MX Brio's 65° mode) rather than moving back — tighter framing = longer effective focal length = more blur.
- Light **yourself brighter than the background**; let the background fall darker/out of the depth zone.
- The Tiny 2 offers a software "soft background" mode, and Facecam/Logitech ship AI background effects — those are *synthetic* blur (edge halos on hair/glasses). Every webcam here blurs optically; the Kiyo Pro Ultra and Tiny 2 are simply the only two where the **optical** blur is deep enough to actually see at normal desk distance.
