export const LAYERS = ["infer", "semantic"];

export const EXIT = { ok: 0, refusal: 1, usage: 2, skip: 3, partial: 4 };

const SEVERITY = { 0: 0, 3: 1, 4: 2, 2: 2, 1: 3 };

export const worst = (codes) => codes.reduce((w, c) => ((SEVERITY[c] ?? -1) > SEVERITY[w] ? c : w), EXIT.ok);

export const STATE = { measured: "measured", skipped: "skipped", partial: "partial" };

const LOOPBACK = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/.*)?$/;



export const EMBED_PATH = "/v1/embeddings";

export function baseUrl(url) {
  return url.endsWith(EMBED_PATH) ? url.slice(0, -EMBED_PATH.length) : url;
}

export function configuredUrl(text, layer) {
  const section = text.split(/^\[/m).find((s) => s.startsWith(`${layer}]`)) ?? "";
  return section.match(/^\s*url\s*=\s*"([^"]+)"/m)?.[1] ?? "";
}

const unsetReason = (layer) =>
  layer === "infer"
    ? "no [infer] url in zanity.toml: an unset url is not a refusal, it sends the tree's code to https://api.typesafe.ai, which needs TYPESAFE_API_KEY"
    : "";

const DEFAULTS = { semantic: "http://127.0.0.1:8080" };

export function layerUrls({ overrides = {}, layers, treeConfigured = "" }) {
  return layers.map((layer) => {
    const fromTree = configuredUrl(treeConfigured, layer);
    const given = fromTree || overrides[layer] || "";
    const url = baseUrl(given || DEFAULTS[layer] || "");
    const source = fromTree ? "zanity.toml" : overrides[layer] ? "flag" : DEFAULTS[layer] ? "zanity's own default" : "none";
    const problem = !url ? unsetReason(layer) : !LOOPBACK.test(url) ? `${url} is not a loopback address: the run would send this tree's code to a server that is not on this machine` : "";
    return { layer, url, problem, source };
  });
}

export const key = (f) => `${f.path}:${f.line}:${f.rule}`;

export function modelFindings(flagged, deterministic) {
  const seen = new Set(deterministic.map(key));
  const taken = new Set();
  return flagged.filter((f) => {
    const k = key(f);
    if (seen.has(k) || taken.has(k)) return false;
    taken.add(k);
    return true;
  });
}

const lastLine = (text) => (text || "").trim().split("\n").filter(Boolean).pop() ?? "";

export const PROGRESS = {
  infer: /questions about (\d+) functions: (\d+) answered from the store, (\d+) asked of (\S+) in (.+)\./,
  semantic: /had (\d+) texts to embed: (\d+) from the store, (\d+) embedded by (\S+)\./,
};

export function progress(stderr, layer) {
  const m = PROGRESS[layer]?.exec(stderr || "");
  if (!m) return null;
  const [, total, cached, asked, model, duration] = m;
  return { layer, total: Number(total), cached: Number(cached), asked: Number(asked), model, duration: duration ?? "" };
}

export function countAnswers(statsText) {
  return (statsText || "").split("\n").reduce((sum, line) => sum + (Number(/answers=(\d+)/.exec(line)?.[1] ?? 0) || 0), 0);
}

export function outcome({ status, findings, timedOut, budgetSecs, answers, stderr }) {
  if (status === 0 && findings) return { state: STATE.measured, cause: "" };
  const cause = lastLine(stderr);
  if (timedOut) return { state: answers === 0 ? STATE.skipped : STATE.partial, cause: `the ${budgetSecs}s budget cut the run off${cause ? `: ${cause}` : ""}` };
  if (answers > 0) return { state: STATE.partial, cause: cause || `zanity exited ${status} partway and the store holds ${answers} answers` };
  return { state: STATE.skipped, cause: cause || `zanity exited ${status ?? "without running"} and nothing reached the store` };
}

export function agreement(current, previous) {
  if (!previous) return null;
  const now = new Set(current);
  const before = new Set(previous);
  const shared = [...now].filter((k) => before.has(k));
  const union = new Set([...now, ...before]).size;
  return {
    sameTree: previous.treeSha === current.treeSha,
    shared: shared.length,
    onlyNow: now.size - shared.length,
    onlyBefore: before.size - shared.length,
    jaccard: union ? shared.length / union : 1,
  };
}

const byRule = (findings) => {
  const tally = new Map();
  for (const f of findings) tally.set(f.rule, (tally.get(f.rule) ?? 0) + 1);
  return [...tally].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};

const table = (rows) => (rows.length ? rows.map(([rule, n]) => `| ${rule} | ${n} |`).join("\n") : "| — | 0 |");

const costLine = (r) => {
  const [unit, asked] = r.layer === "infer" ? ["functions", "asked"] : ["texts", "embedded"];
  return `- ${unit}: ${r.progress?.total ?? "n/a"}, ${asked}: ${r.progress?.asked ?? "n/a"}, from the store: ${r.progress?.cached ?? "n/a"}`;
};

const factLines = (r) => [
  `- url: ${r.url || "none configured"} (${r.source ?? "unknown source"})`,
  `- wall clock: ${r.secs}s; zanity reported ${r.progress?.duration || "no duration"}`,
  `- model: ${r.progress?.model ?? "n/a"}`,
  costLine(r),
];

function layerBlock(r) {
  const lines = [`### ${r.layer} — ${r.state}`, "", ...factLines(r)];
  if (r.cause) lines.push(`- why: ${r.cause}`);
  return [...lines, "", "| rule | model findings |", "| --- | --- |", table(byRule(r.model))].join("\n");
}

export function render(r) {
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

export const reportBody = (r) => `${MARKER}\n\n${render(r)}`;