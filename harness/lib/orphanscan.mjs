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

export const scanText = (text) => {
  const found = [];
  text.split("\n").forEach((line, i) => {
    for (const rule of RULES) {
      if (rule.re.test(line) && !(rule.skip && rule.skip(line))) found.push({ line: i + 1, rule: rule.id, remedy: rule.remedy, text: line.trim().slice(0, 120) });
    }
  });
  return found;
};
