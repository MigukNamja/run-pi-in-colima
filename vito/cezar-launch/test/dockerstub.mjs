import { proxySourcesDigest } from "../src/cezarlaunch/cezarlaunch-inputs.mjs";
import { sourcesDigest } from "../../cezar-image/src/cezarimage/cezarimage-sources.mjs";
import { launchCockpit } from "../src/cezarlaunch/cezarlaunch-launch.mjs";

export const imageReply = (args, label) => (String(args[3] ?? "").includes("vito-proxy.sources") ? `${proxySourcesDigest()}\n` : String(args[3] ?? "").includes("sources") ? `${sourcesDigest()}\n` : `${label}\n`);
export const is = (args, a, b) => args[0] === a && args[1] === b;
export const inspects = (args, needle) => args[0] === "inspect" && String(args.at(-1)).includes(needle);
export const answer = (rules, args) => (rules.find(([hit]) => hit(args)) ?? [0, () => ""])[1](args);

export const SHA = "c".repeat(40);
export const CIPHER = "ciphertext-body-xyz";

function rules(o) {
  return [
    [(a) => a[0] === "image", (a) => imageReply(a, o.label)],
    [(a) => a[0] === "ps", () => o.leftovers],
    [(a) => is(a, "network", "ls"), () => o.nets],
    [(a) => a[0] === "create", () => "cid\n"],
    [(a) => a[0] === "logs", () => "entry: refusing to start\n"],
    [(a) => inspects(a, "State.Running"), () => o.running],
    [(a) => inspects(a, "publish-start"), () => `${o.started}\n`],
    [(a) => inspects(a, "{{.Id}}"), (a) => stuckReply(o, a)],
    [(a) => is(a, "network", "inspect"), () => `${o.members}\n`],
  ];
}

const stuckReply = (o, args) => {
  if (!o.stuck || args[1] !== o.stuck) return "";
  o.onStuck?.();
  return "alive-id\n";
};

export const removals = (calls, name) => calls.filter((a) => a[0] === "rm" && a[1] === "-f" && a[2] === name).length;

export const isProbe = (a) => a.some((x) => String(x).includes(":/probe"));
export const binds = (args) => args.flatMap((a, i) => (args[i - 1] === "-v" || args[i - 1] === "--mount" ? [a] : []));

const orderTag = (args, probe) => (args[0] !== "run" ? args[0] : probe ? "share" : "export");

function failure(o, args, probe) {
  const call = `docker ${args.join(" ")}`;
  if (args[0] === o.failOn && !probe) throw new Error(`${call} failed: injected by the test rig (failOn: "${o.failOn}"); drop failOn from the rig call to get the stub's normal reply`);
  if (o.failShare && probe) throw new Error(`${call} failed: injected by the test rig (failShare); drop failShare from the rig call to get the stub's normal reply`);
  if (o.failOnConnect && is(args, "network", "connect")) throw new Error(`${call} failed: injected by the test rig (failOnConnect); drop failOnConnect from the rig call to get the stub's normal reply`);
}

export function rig(opts = {}) {
  const o = { label: SHA, running: "true\n", leftovers: "", nets: "", started: "0", members: "0", ...opts };
  const table = rules(o);
  const calls = [];
  const inputs = [];
  const order = [];
  const docker = (args, extra = {}) => {
    calls.push(args);
    inputs.push(extra.input);
    const probe = isProbe(args);
    order.push(orderTag(args, probe));
    if (args[0] === "attach" && o.onAttach) o.onAttach();
    failure(o, args, probe);
    return answer(table, args);
  };
  const withProxyCa = async (opts, fn) => {
    order.push("proxy-up");
    try {
      return await fn({ network: "vito-net-r1", env: { HTTPS_PROXY: "http://vitoproxy:3128", NODE_EXTRA_CA_CERTS: "/ca/ca.crt" }, sandboxMount: "/tmp/ca:/ca:ro" });
    } finally {
      order.push("proxy-down");
    }
  };
  const readdir = () => ["workspace.json", ".keychain-account"];
  const readFile = () => CIPHER;
  const run = (extra = {}) => launchCockpit({ platform: "darwin", inSandbox: false, sha: SHA, argv: [], runId: "r1", docker, withProxyCa, proxyOptions: {}, home: "/Users/m", fs: { mkdirSync() {}, writeFileSync() {}, rmSync() {} }, readdir, readFile, ...extra });
  return { calls, inputs, order, run };
}
