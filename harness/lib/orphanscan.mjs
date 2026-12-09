const TIMER_LINE = /set(?:Timeout|Interval)|timer|watchdog|heartbeat|interval/i;

export const RULES = [
  { id: "detached", re: /detached:\s*true/, remedy: "spawn without detached and wait for close (spawnJoined in .github/scripts/suite-spawn.mjs)" },
  { id: "unref", re: /\.unref\(\)/, skip: (line) => TIMER_LINE.test(line), remedy: "keep the handle referenced and wait for it" },
  { id: "nohup", re: /\bnohup\b/, remedy: "run the command in the foreground and wait for it" },
  { id: "newsession", re: new RegExp("\\bset" + "sid\\b"), remedy: "no new session: the supervisor joins descendants, a new-session child escapes the process group" },
  { id: "disown", re: /\bdisown\b/, remedy: "wait for the job instead of disowning it" },
  { id: "background-&", re: /\s&\s*(?:;|\)|$)/, remedy: "no shell background job: run it in the foreground or `wait` for it" },
  { id: "unawaited-spawn", re: /^\s*(?:child_process\.|cp\.)?(?:spawn|fork)\(/, remedy: "bind the child and wait for its close (spawnJoined)" },
  { id: "daemon-workload", re: /\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync)\(\s*["'`](?:docker|colima|nerdctl|systemd-run)\b/, remedy: "daemon-owned work outlives the supervisor: stub it, or record its container id in an integration test" },
];

const CAPTURE = /^\s*(?:local\s+)?([A-Za-z_]\w*)=\$!\s*(?:;|$)/;
const SUBSHELL = /^\s*\(/;

const waitsFor = (lines, from, name) => {
  const cmd = name ? new RegExp(`(?:^|[;&|({]|\\b(?:then|do)\\b)\\s*wait\\s+["']?\\$\\{?${name}\\b`) : null;
  const bare = /(?:^|[;&|({]|\b(?:then|do)\b)\s*wait\s*(?:$|[;&|)])/;
  return lines.slice(from).some((l) => !/^\s*#/.test(l) && ((cmd && cmd.test(l)) || (!name && bare.test(l))));
};

const joinedJob = (lines, i) => {
  if (SUBSHELL.test(lines[i])) return false;
  const next = lines.slice(i + 1).find((l) => l.trim() !== "");
  const name = next && CAPTURE.exec(next)?.[1];
  if (name) return waitsFor(lines, i + 2, name);
  return waitsFor(lines, i + 1, null);
};

const hits = (line) => RULES.filter((rule) => rule.re.test(line) && !(rule.skip && rule.skip(line)));

const finding = (rule, i, line) => ({ line: i + 1, rule: rule.id, remedy: rule.remedy, text: line.trim().slice(0, 120) });

const scanLine = (lines, i, shell) =>
  hits(lines[i])
    .filter((rule) => !(rule.id === "background-&" && shell && joinedJob(lines, i)))
    .map((rule) => finding(rule, i, lines[i]));

export const scanText = (text, file = "") => {
  const lines = text.split("\n");
  const shell = file.endsWith(".sh");
  return lines.flatMap((_, i) => scanLine(lines, i, shell));
};
