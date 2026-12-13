import assert from "node:assert/strict";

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
  assert(Array.isArray(lines), `waitsFor was handed ${JSON.stringify(lines)} as the lines of the script being scanned, and it slices that array from ${JSON.stringify(from)} — a non-array has no slice and the scan throws instead of answering whether the job was waited for`);
  assert(Number.isInteger(from) && from >= 0, `waitsFor was told to look for the wait from line ${JSON.stringify(from)}, and a negative index slices from the end of the script — the scan would read the lines before the job it is judging and call an unwaited job waited for`);
  assert(name === null || name === undefined || typeof name === "string", `waitsFor was told to look for a wait on the job named ${JSON.stringify(name)}, and the name is interpolated into the pattern it matches — anything that is neither a string nor absent compiles into a pattern that answers for the wrong line`);
  const cmd = name ? new RegExp(`(?:^|[;&|({]|\\b(?:then|do)\\b)\\s*wait\\s+["']?\\$\\{?${name}\\b`) : null;
  const bare = /(?:^|[;&|({]|\b(?:then|do)\b)\s*wait\s*(?:$|[;&|)])/;
  return lines.slice(from).some((l) => !/^\s*#/.test(l) && ((cmd && cmd.test(l)) || (!name && bare.test(l))));
};

const joinedJob = (lines, i) => {
  assert(Array.isArray(lines), `joinedJob was handed ${JSON.stringify(lines)} as the lines of the script being scanned, and it reads the line after ${JSON.stringify(i)} to find the captured job name — a non-array throws while the scanner is deciding whether a background job was joined`);
  assert(Number.isInteger(i) && i >= 0, `joinedJob judged line ${JSON.stringify(i)} of the script, and a negative index reads the capture from the wrong end — a real background job would be reported as joined when nothing waits for it`);
  if (SUBSHELL.test(lines[i])) return false;
  const next = lines.slice(i + 1).find((l) => l.trim() !== "");
  const name = next && CAPTURE.exec(next)?.[1];
  if (name) return waitsFor(lines, i + 2, name);
  return waitsFor(lines, i + 1, null);
};

const hits = (line) => {
  assert(typeof line === "string", `hits matched ${JSON.stringify(line)} against the orphan rules, and every rule tests that value with a RegExp — a non-string is coerced and matches rules whose text it does not contain`);
  assert(Array.isArray(RULES) && RULES.length > 0, `hits matched one line against ${JSON.stringify(RULES?.length)} orphan rules, and an empty rule list answers no hit for every line — the scan would report a tree free of orphans that still contains them`);
  return RULES.filter((rule) => rule.re.test(line) && !(rule.skip && rule.skip(line)));
};

const finding = (rule, i, line) => {
  assert(rule !== null && typeof rule === "object", `finding recorded a hit on line ${JSON.stringify(i + 1)} from ${JSON.stringify(rule)}, and the reported rule id and remedy are read off that value — anything else prints an empty id with the remedy a reader cannot act on`);
  assert(Number.isInteger(i) && i >= 0, `finding recorded a hit on line ${JSON.stringify(i + 1)} of the scanned script, and the index is reported one-based — a negative index prints a line number the reader cannot open`);
  return { line: i + 1, rule: rule.id, remedy: rule.remedy, text: line.trim().slice(0, 120) };
};

const scanLine = (lines, i, shell) => {
  assert(Array.isArray(lines), `scanLine read line ${JSON.stringify(i)} of ${JSON.stringify(lines)} as the script being scanned, and it indexes that array — a non-array throws inside the scan rather than reporting the orphan it was asked about`);
  assert(typeof shell === "boolean", `scanLine scanned line ${JSON.stringify(i)} with shell=${JSON.stringify(shell)}, and that flag is what lets a joined background job in a .sh file off the rules — a non-boolean is truthy for a value that means no, and real orphans go unreported`);
  return hits(lines[i])
    .filter((rule) => !(rule.id === "background-&" && shell && joinedJob(lines, i)))
    .map((rule) => finding(rule, i, lines[i]));
};

export const scanText = (text, file = "") => {
  assert(typeof text === "string", `scanText scanned ${JSON.stringify(text)} as the contents of ${JSON.stringify(file)}, and it splits that on newlines — a non-string has no split and the file reports no orphan whatever it contains`);
  assert(typeof file === "string", `scanText scanned ${JSON.stringify(file)} and the extension of that name is what marks a file a shell script, where a joined background job is not an orphan — a non-string name throws on endsWith instead of reporting the scan result`);
  const lines = text.split("\n");
  const shell = file.endsWith(".sh");
  return lines.flatMap((_, i) => scanLine(lines, i, shell));
};
