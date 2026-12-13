/**
 * Seam: the fake gh the queue loop runs against — every subcommand the queue
 * can spawn answers from one in-memory tracker (issues, blockers, states,
 * failures), and fakeRun/agentSession stand in for the agent session.
 */
const ghFlag = (args, name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};

const issueNumber = (s) => Number(String(s).match(/(\d+)$/)?.[1]);

function applyIssueEdit(issue, { body, addLabel, removeLabel }) {
  if (body !== null) issue.body = body;
  if (addLabel !== null) issue.labels = [...(issue.labels ?? []), addLabel];
  if (removeLabel !== null) issue.labels = (issue.labels ?? []).filter((l) => l !== removeLabel);
}

function allIssues(t) {
  if (t.failSearch) throw new Error("gh: simulated search failure");
  return JSON.stringify(t.children);
}

function subIssues(args, t) {
  if (t.failSubIssues) throw new Error("gh: simulated sub-issues failure");
  return JSON.stringify(t.subIssues[issueNumber(args[1].replace(/\/sub_issues.*$/, ""))] ?? []);
}

const GH_HANDLERS = {
  "issue list": (args, t) => (ghFlag(args, "--state") === "all" ? allIssues(t) : JSON.stringify(
    t.issues.filter((i) => ghFlag(args, "--label") !== "umbrella" || (i.labels ?? []).includes("umbrella")).map((i) => ({ number: i.number, title: i.title, body: i.body ?? "", comments: [], labels: (i.labels ?? []).map((name) => ({ name })) })),
  )),
  api: (args, t) => {
    if (/\/sub_issues/.test(args[1])) return subIssues(args, t);
    if (/\/parent$/.test(args[1])) {
      const parent = t.parents[issueNumber(args[1].replace(/\/parent$/, ""))];
      if (parent === undefined) throw new Error("gh: HTTP 404");
      return JSON.stringify({ number: parent });
    }
    const n = issueNumber(String(args[1]).replace(/\/dependencies\/blocked_by$/, ""));
    if (/\/dependencies\/blocked_by$/.test(args[1])) return JSON.stringify(t.blockers[n] ?? []);
    return JSON.stringify({ number: n, issue_dependencies_summary: { blocked_by: t.blocked[n] ?? 0 } });
  },
  "issue view": (args, t) => {
    const n = issueNumber(args[2]);
    if (t.failView.includes(n)) throw new Error("gh: simulated view failure");
    const issue = t.issues.find((i) => i.number === n);
    const labels = (issue?.labels ?? ["ready-for-agent"]).map((name) => ({ name }));
    const comments = t.comments.filter((c) => c.number === n).map((c) => ({ body: c.body }));
    return JSON.stringify({ state: t.states[n] ?? "OPEN", labels, comments, title: issue?.title, body: issue?.body ?? "" });
  },
  "issue create": (args, t) => {
    if (t.failCreate) throw new Error("gh: simulated create failure");
    const label = ghFlag(args, "--label");
    const issue = {
      number: 400 + t.creates.length,
      title: args[args.indexOf("--title") + 1],
      body: args[args.indexOf("--body") + 1],
      labels: label === null ? [] : [label],
    };
    t.creates.push(issue);
    t.issues.push(issue);
    return `https://github.com/t/t/issues/${issue.number}`;
  },
  "issue comment": (args, t) => {
    const n = issueNumber(args[2]);
    if (t.failComment.includes(n)) throw new Error("gh: simulated comment failure");
    t.comments.push({ number: n, body: args[args.indexOf("--body") + 1] });
    return "";
  },
  "issue edit": (args, t) => {
    const n = issueNumber(args[2]);
    if (t.failEdit.includes(n)) throw new Error("gh: simulated edit failure");
    const edit = { number: n, body: ghFlag(args, "--body"), addLabel: ghFlag(args, "--add-label"), removeLabel: ghFlag(args, "--remove-label") };
    t.edits.push(edit);
    const issue = t.issues.find((i) => i.number === n);
    if (issue) applyIssueEdit(issue, edit);
    return "";
  },
  "issue reopen": (args, t) => {
    const n = issueNumber(args[2]);
    t.reopens.push({ number: n, comment: ghFlag(args, "--comment") ?? "" });
    t.states[n] = "OPEN";
    return "";
  },
  "issue close": (args, t) => {
    const n = issueNumber(args[2]);
    t.closes.push({ number: n, comment: ghFlag(args, "--comment") ?? "" });
    if (t.failClose.includes(n)) throw new Error("gh: simulated close failure");
    t.states[n] = "CLOSED";
    return "";
  },
};

function handlerFor(args) {
  if (args[0] === "issue") return GH_HANDLERS[`issue ${args[1]}`];
  if (args[0] === "api") return GH_HANDLERS.api;
  return GH_HANDLERS[args[0]];
}

function fakeGh({ issues = [], blocked = {}, blockers = {}, states = {}, failView = [], failClose = [], failCreate = false, failComment = [], failEdit = [], comments = [], children = [], subIssues = {}, parents = {}, failSearch = false, failSubIssues = false } = {}) {
  const t = { parents, children, subIssues, failSearch, failSubIssues, issues, blocked, blockers, states, failView, failClose, failCreate, failComment, failEdit, calls: [], closes: [], reopens: [], creates: [], comments: [...comments], edits: [] };
  const gh = async (args) => {
    t.calls.push(args);
    const handle = handlerFor(args);
    if (!handle) throw new Error(`fake gh: unexpected call ${args.join(" ")}`);
    return handle(args, t);
  };
  gh.calls = t.calls;
  gh.closes = t.closes;
  gh.reopens = t.reopens;
  gh.creates = t.creates;
  gh.comments = t.comments;
  gh.edits = t.edits;
  return gh;
}

function fakeRun(h, handlers = [], prompts = [], result = null) {
  let i = 0;
  return async ({ prompt }) => {
    prompts.push(prompt);
    const handler = handlers[Math.min(i, handlers.length - 1)];
    i++;
    if (handler) handler(prompt);
    return result ?? { iterations: [{ sessionId: "s1" }] };
  };
}

const agentSession = (jsonl) => ({ sessionStorage: { readHostSession: async () => jsonl } });
const HEALTHY_SESSION = `${JSON.stringify({ type: "message", message: { role: "assistant", stopReason: "stopTool" } })}\n`;
const ERRORED_SESSION = `${JSON.stringify({ type: "message", message: { role: "assistant", stopReason: "error", errorMessage: "model exploded" } })}\n`;
export const SESSION = { iterations: [{ sessionId: "s1" }] };

export function sessionOf({ h, events = [], commit = true }) {
  return async ({ logging }) => {
    for (const event of events) logging.onAgentStreamEvent(event);
    if (commit) h.commitStaging("#1: the work");
    return SESSION;
  };
}

export { ghFlag, issueNumber, applyIssueEdit, GH_HANDLERS, fakeGh, fakeRun, agentSession, HEALTHY_SESSION, ERRORED_SESSION };
