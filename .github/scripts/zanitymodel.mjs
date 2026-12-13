import assert from "node:assert/strict";

export const LAYERS = ["infer", "semantic"];

export const EXIT = { ok: 0, refusal: 1, usage: 2, skip: 3, partial: 4 };

const SEVERITY = { 0: 0, 3: 1, 4: 2, 2: 2, 1: 3 };

export const worst = (codes) => {
  assert(Array.isArray(codes), `worst ranks ${typeof codes}, and the ranking reads every exit code in it`);
  const w = codes.reduce((w, c) => ((SEVERITY[c] ?? -1) > SEVERITY[w] ? c : w), EXIT.ok);
  assert(w in SEVERITY, `worst returned the exit code ${w}, which has no severity, so a caller ranking runs by it would compare against undefined`);
  return w;
};

export const STATE = { measured: "measured", skipped: "skipped", partial: "partial" };

const LOOPBACK = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/.*)?$/;



export const EMBED_PATH = "/v1/embeddings";

export function baseUrl(url) {
  assert(typeof url === "string", `baseUrl trims ${typeof url} down to the server it should talk to`);
  const base = url.endsWith(EMBED_PATH) ? url.slice(0, -EMBED_PATH.length) : url;
  assert(!base.endsWith(EMBED_PATH), `baseUrl left ${base} ending in ${EMBED_PATH}, so the run would post its embeddings to ${EMBED_PATH}${EMBED_PATH}`);
  return base;
}

export function configuredUrl(text, layer) {
  assert(typeof text === "string", `configuredUrl reads ${typeof text} as the zanity.toml the tree carries, and the section split below cuts its text`);
  assert(typeof layer === "string" && layer !== "", `configuredUrl looks for the [${JSON.stringify(layer)}] section, and an empty layer name matches the first section that is not another`);
  const section = text.split(/^\[/m).find((s) => s.startsWith(`${layer}]`)) ?? "";
  const url = section.match(/^\s*url\s*=\s*"([^"]+)"/m)?.[1] ?? "";
  assert(url === "" || !/[\s"]/u.test(url), `configuredUrl read "${url}" out of the [${layer}] section, and a url holding a quote or a space is a misreading of the file, not a server`);
  return url;
}

const unsetReason = (layer) => {
  assert(typeof layer === "string", `unsetReason explains an unset ${typeof layer}, and its message names the section of zanity.toml to open`);
  const reason = layer === "infer"
    ? "no [infer] url in zanity.toml: an unset url is not a refusal, it sends the tree's code to https://api.typesafe.ai, which needs TYPESAFE_API_KEY"
    : "";
  assert(reason === "" || reason.includes(`[${layer}]`), `unsetReason said "${reason}" about the ${layer} layer without naming a section a reader can check`);
  return reason;
};

const DEFAULTS = { semantic: "http://127.0.0.1:8080" };

export function layerUrls({ overrides = {}, layers, treeConfigured = "" }) {
  assert(Array.isArray(layers), `layerUrls resolves ${typeof layers} to a url per layer, and only a list of layers can be resolved`);
  assert(typeof treeConfigured === "string", `layerUrls reads the tree's zanity.toml out of ${typeof treeConfigured}, which takes precedence over every flag`);
  assert(typeof overrides === "object", `layerUrls takes the url flags out of ${typeof overrides}, and a flag that is not a record would override a layer with undefined`);
  return layers.map((layer) => {
    const fromTree = configuredUrl(treeConfigured, layer);
    const given = fromTree || overrides[layer] || "";
    const url = baseUrl(given || DEFAULTS[layer] || "");
    const source = fromTree ? "zanity.toml" : overrides[layer] ? "flag" : DEFAULTS[layer] ? "zanity's own default" : "none";
    const problem = !url ? unsetReason(layer) : !LOOPBACK.test(url) ? `${url} is not a loopback address: the run would send this tree's code to a server that is not on this machine` : "";
    return { layer, url, problem, source };
  });
}

export const key = (f) => {
  assert(typeof f.rule === "string" && typeof f.path === "string", `key identifies a finding by its rule and its path, and this one carries ${typeof f.rule} at ${typeof f.path}`);
  const k = `${f.path}:${f.line}:${f.rule}`;
  assert(!k.includes("undefined"), `key built "${k}", and a finding with no line in it would agree with every other finding of that rule in the file`);
  return k;
};

export function modelFindings(flagged, deterministic) {
  assert(Array.isArray(flagged) && Array.isArray(deterministic), `modelFindings takes ${typeof flagged} against the ${typeof deterministic} the deterministic run already reported`);
  const seen = new Set(deterministic.map(key));
  const taken = new Set();
  const out = flagged.filter((f) => {
    const k = key(f);
    if (seen.has(k) || taken.has(k)) return false;
    taken.add(k);
    return true;
  });
  assert(taken.size === out.length, `modelFindings kept ${out.length} findings under ${taken.size} keys, so the report counts one finding twice`);
  return out;
}

export const PROGRESS = {
  infer: /questions about (\d+) functions: (\d+) answered from the store, (\d+) asked of (\S+) in (.+)\./,
  semantic: /had (\d+) texts to embed: (\d+) from the store, (\d+) embedded by (\S+)\./,
};

export function progress(stderr, layer) {
  assert(typeof layer === "string" && layer !== "", `progress reads the ${JSON.stringify(layer)} layer's line out of zanity's output, and an empty layer has no line to read`);
  const m = PROGRESS[layer]?.exec(stderr || "");
  if (!m) return null;
  const [, total, cached, asked, model, duration] = m;
  const out = { layer, total: Number(total), cached: Number(cached), asked: Number(asked), model, duration: duration ?? "" };
  assert(out.cached + out.asked === out.total, `zanity's ${layer} line says ${out.total} functions with ${out.cached} from the store and ${out.asked} asked, which do not add up to the total the report prints`);
  return out;
}

export function countAnswers(statsText) {
  assert(typeof statsText === "string", `countAnswers counts ${typeof statsText}, and the answer lines it sums are text`);
  const n = (statsText || "").split("\n").reduce((sum, line) => sum + (Number(/answers=(\d+)/.exec(line)?.[1] ?? 0) || 0), 0);
  assert(Number.isInteger(n) && n >= 0, `countAnswers counted ${n} answers, which is not a count the report can print`);
  return n;
}

export const CATALOGUE_PREFIX = "The rules are: ";
const RULE_NAME = /^[a-z0-9][a-z0-9-]*$/;

export function ruleCatalogue(text) {
  assert(typeof text === "string", `ruleCatalogue reads ${typeof text} for the refusal that names the rules, and that name is text`);
  const line = (text || "").split("\n").find((l) => l.startsWith(CATALOGUE_PREFIX));
  if (!line) return [];
  const body = line.slice(CATALOGUE_PREFIX.length).replace(/^all\s*(\([^)]*\))?\s*/, "");
  const rules = body.trim().split(/\s+/).filter(Boolean);
  const odd = rules.find((r) => !RULE_NAME.test(r));
  assert(odd === undefined, `ruleCatalogue read '${odd}' as a rule name, which is not one --rules accepts, so the list is a sentence and not a catalogue`);
  return rules;
}

export function chunkRules(rules, size) {
  assert(Array.isArray(rules), `chunkRules slices ${typeof rules}, and the slices are the rule names --rules takes`);
  assert(Number.isInteger(size) && size >= 0, `chunkRules was asked for ${size} rules per request, which is not a whole count`);
  if (rules.length === 0) return [];
  const groups = size < 1 || rules.length <= size
    ? [rules.join(",")]
    : Array.from({ length: Math.ceil(rules.length / size) }, (_, i) => rules.slice(i * size, i * size + size).join(","));
  const strayed = groups.flatMap((g) => g.split(",")).find((r) => !rules.includes(r));
  assert(strayed === undefined, `chunkRules sent the rule '${strayed}', which was not in the catalogue it was given`);
  return groups;
}

export function mergeRuns(runs) {
  assert(Array.isArray(runs) && runs.length > 0, `mergeRuns merges ${runs?.length} runs of one layer, and a layer that ran nothing has no verdict to merge`);
  const parsed = runs.filter((r) => Array.isArray(r.findings));
  const merged = {
    status: runs.every((r) => r.status === 0) ? 0 : Math.max(...runs.map((r) => r.status ?? 1)),
    findings: parsed.length ? parsed.flatMap((r) => r.findings) : null,
    timedOut: runs.some((r) => r.timedOut),
    stderr: runs.map((r) => r.stderr).filter(Boolean).join("\n"),
  };
  assert(Number.isInteger(merged.status), `mergeRuns reported status ${merged.status}, and outcome() reads that as an exit code`);
  return merged;
}

export function outcome({ status, findings, timedOut, budgetSecs, answers, stderr }) {
  assert(typeof answers === "number", `outcome reads ${typeof answers} as the answers the store holds, and a partial run and a skipped one differ by exactly that count`);
  assert(typeof stderr === "string", `outcome reads the reason out of ${typeof stderr}, and the tail of what zanity printed is the only account of why the run stopped`);
  if (status === 0 && findings) return { state: STATE.measured, cause: "" };
  const cause = stderr.trim().split("\n").filter(Boolean).pop();
  if (timedOut) return { state: answers === 0 ? STATE.skipped : STATE.partial, cause: `the ${budgetSecs}s budget cut the run off${cause ? `: ${cause}` : ""}` };
  if (answers > 0) return { state: STATE.partial, cause: cause || `zanity exited ${status} partway and the store holds ${answers} answers` };
  return { state: STATE.skipped, cause: cause || `zanity exited ${status ?? "without running"} and nothing reached the store` };
}

export function agreement(current, previous) {
  if (!previous) return null;
  assert(Array.isArray(current), `agreement compares this run's ${typeof current} against the last one's, and both are lists of finding keys`);
  const now = new Set(current);
  const before = new Set(previous);
  const shared = [...now].filter((k) => before.has(k));
  const union = new Set([...now, ...before]).size;
  const out = {
    sameTree: previous.treeSha === current.treeSha,
    shared: shared.length,
    onlyNow: now.size - shared.length,
    onlyBefore: before.size - shared.length,
    jaccard: union ? shared.length / union : 1,
  };
  assert(out.jaccard >= 0 && out.jaccard <= 1, `agreement put two runs at Jaccard ${out.jaccard}, which is outside the range the report prints as overlap`);
  return out;
}

const byRule = (findings) => {
  assert(Array.isArray(findings), `byRule tallies ${typeof findings} per rule for the report's table`);
  const tally = new Map();
  for (const f of findings) tally.set(f.rule, (tally.get(f.rule) ?? 0) + 1);
  const rows = [...tally].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const total = rows.reduce((sum, [, n]) => sum + n, 0);
  assert(total === findings.length, `byRule tallied ${total} findings out of the ${findings.length} it was given, so the table does not add up to the run`);
  return rows;
};

const table = (rows) => {
  assert(Array.isArray(rows), `table renders ${typeof rows} as the per-rule rows of the report's markdown`);
  const body = rows.length ? rows.map(([rule, n]) => `| ${rule} | ${n} |`).join("\n") : "| — | 0 |";
  assert(body.split("\n").length === (rows.length || 1), `table rendered ${rows.length} rules as ${body.split("\n").length} rows, so the markdown table has a row per finding instead of per rule`);
  return body;
};

const costLine = (r) => {
  assert(LAYERS.includes(r.layer), `costLine picks its nouns by the ${JSON.stringify(r.layer)} layer, and anything else would be reported with the wrong unit`);
  const [unit, asked] = r.layer === "infer" ? ["functions", "asked"] : ["texts", "embedded"];
  const line = `- ${unit}: ${r.progress?.total ?? "n/a"}, ${asked}: ${r.progress?.asked ?? "n/a"}, from the store: ${r.progress?.cached ?? "n/a"}`;
  assert(!line.includes("NaN") && !line.includes("undefined"), `costLine wrote "${line}", and a count that is not a number lands in the nightly report as it is`);
  return line;
};

const factLines = (r) => {
  assert(typeof r === "object", `factLines reads the run record ${typeof r}, and every line below is a field of it`);
  const lines = [
    `- url: ${r.url || "none configured"} (${r.source ?? "unknown source"})`,
    `- wall clock: ${r.secs}s; zanity reported ${r.progress?.duration || "no duration"}`,
    `- model: ${r.progress?.model ?? "n/a"}`,
    costLine(r),
  ];
  assert(lines.length === 4, `factLines wrote ${lines.length} facts about the run instead of 4, so a line went missing from the report`);
  return lines;
};

function layerBlock(r) {
  assert(typeof r === "object", `layerBlock renders the run record ${typeof r} as a section of the report`);
  assert(Array.isArray(r.model), `layerBlock tables ${typeof r.model} per rule, and the table iterates every finding the model returned`);
  const lines = [`### ${r.layer} — ${r.state}`, "", ...factLines(r)];
  if (r.chunks > 1) lines.push(`- rule chunks: ${r.chunks} at ${r.width} rules each, asked one after another on one store; the progress line above is one chunk, not the run`);
  if (r.cause) lines.push(`- why: ${r.cause}`);
  return [...lines, "", "| rule | model findings |", "| --- | --- |", table(byRule(r.model))].join("\n");
}

export function render(r) {
  assert(Array.isArray(r.layers), `render writes ${typeof r.layers} out as one section per model layer`);
  assert(Array.isArray(r.deterministic), `render counts the ${typeof r.deterministic} the deterministic run reported, and that count is the report's baseline`);
  const head = [
    `# zanity model layers — ${r.date}`,
    "",
    `- tree: \`${r.treeSha}\` — scope: ${r.scope.join(" ")}`,
    `- zanity: ${r.version || "unknown version"}`,
    `- deterministic baseline: ${r.deterministic.length} findings in ${r.deterministicSecs}s`,
    ...r.layers.map((l) => `- ${l.layer}: ${l.state}${l.measured ? `, ${l.model.length} model findings` : ""}`),
  ];
  const a = r.agreement;
  const tail = [
    "",
    "## Run-to-run",
    "",
    a
      ? `- against \`${r.previousSha}\` (${a.sameTree ? "the same tree, so the difference is the model's" : "a different tree, so the difference is tree churn plus the model's"}): ${a.shared} shared, ${a.onlyNow} only this run, ${a.onlyBefore} only that run, Jaccard ${a.jaccard.toFixed(3)}`
      : "- no earlier report to compare against",
    "",
    "## What this is not",
    "",
    "- A run against a developer's own store: this one keeps its own under --store-dir, so `zanity mark` labels a developer made are not applied and the counts differ from a warm local run.",
    "- Not a gate: a measurement is not a failure, and nothing here refuses a push.",
  ];
  return [...head, "", ...r.layers.map(layerBlock), ...tail].join("\n");
}

export const MARKER = "zanity-model-check: nightly report";

export const reportBody = (r) => {
  assert(typeof r === "object", `reportBody posts ${typeof r} to the tracker as the nightly report`);
  const body = `${MARKER}\n\n${render(r)}`;
  assert(body.trim().length > MARKER.length, `reportBody posted ${MARKER} with nothing under it, so the tracker would hold a marker and no report`);
  return body;
};