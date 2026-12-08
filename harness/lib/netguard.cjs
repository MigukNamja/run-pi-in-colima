"use strict";

/**
 * Seam: the suite's egress guard — a CommonJS preload composed by
 * .github/scripts/suite-guard.mjs as `NODE_OPTIONS --require`, so it runs in
 * the test runner, every test worker and every node subprocess the suite
 * spawns. It refuses non-loopback egress at the call site with
 * ERR_TEST_EGRESS_DENIED (the message names the host and the remedy) and lets
 * loopback (127.0.0.1, ::1, localhost) and unix sockets through, because
 * the contract tests dial servers they start themselves. RPI_TEST_EGRESS=1 is
 * the integration-suite opt-out; a subprocess (curl, gh, git) escapes the
 * in-process hook — that boundary is #568's. Pin: test/noegress.test.mjs.
 */

const CODE = "ERR_TEST_EGRESS_DENIED";
const REMEDY =
  "the default test suite denies non-loopback egress at the call site; dial a loopback address (127.0.0.1, ::1, localhost) or a unix socket, or set RPI_TEST_EGRESS=1 in a marked integration suite";

function refused(what, where) {
  const err = new Error(`${CODE}: ${what} to ${where} is refused — ${REMEDY}`);
  err.code = CODE;
  return err;
}

function isLoopbackIpv4(h) {
  return h === "127.0.0.1";
}

function isLoopbackIpv6(h) {
  if (h.startsWith("::ffff:")) return h.slice(7) === "127.0.0.1";
  return h === "::1" || h === "0:0:0:0:0:0:0:1";
}

function normalizeHost(host) {
  let h = String(host).toLowerCase().trim();
  if (h.startsWith("[") && h.includes("]")) h = h.slice(1, h.indexOf("]"));
  while (h.endsWith(".")) h = h.slice(0, -1);
  return h;
}

function isLoopbackHost(host) {
  if (host === undefined || host === null || host === "") return true;
  const h = normalizeHost(host);
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (h.includes(":")) return isLoopbackIpv6(h);
  return isLoopbackIpv4(h);
}

function connectTarget(args) {
  const flat = Array.isArray(args[0]) ? args[0] : args;
  const [first, second] = flat;
  if (typeof first === "string") return { unix: true };
  if (typeof first === "number") return { host: typeof second === "string" ? second : undefined };
  if (first && typeof first === "object") {
    if (typeof first.path === "string") return { unix: true };
    return { host: first.host };
  }
  return null;
}

function guardSocketConnect(net) {
  const proto = net.Socket.prototype;
  const socketConnect = proto.connect;
  proto.connect = function (...args) {
    const target = connectTarget(args);
    if (target && !target.unix && !isLoopbackHost(target.host)) throw refused("connect", target.host);
    return socketConnect.apply(this, args);
  };
}

function guardTlsConnect(tls) {
  const tlsConnect = tls.connect;
  tls.connect = function (...args) {
    const [first, second] = args;
    let host;
    if (typeof first === "number") host = typeof second === "string" ? second : undefined;
    else if (first && typeof first === "object" && !first.socket) host = first.host ?? first.hostname;
    if (!isLoopbackHost(host)) throw refused("tls connect", host);
    return tlsConnect.apply(this, args);
  };
}

function optionsHost(options) {
  if (!options || typeof options !== "object") return undefined;
  const host = options.hostname ?? options.host;
  return typeof host === "string" ? host.replace(/:\d+$/, "") : undefined;
}

function requestHost(args) {
  const [first, second] = args;
  try {
    if (typeof first === "string" || first instanceof URL) return new URL(first).hostname;
    if (first && typeof first.url === "string") return new URL(first.url).hostname;
    return optionsHost(first && typeof first === "object" ? first : second);
  } catch {
    return undefined;
  }
}

function guardHttpModule(mod, label) {
  for (const method of ["request", "get"]) {
    const original = mod[method];
    mod[method] = function (...args) {
      const host = requestHost(args);
      if (!isLoopbackHost(host)) throw refused(`${label} ${method}`, host);
      return original.apply(this, args);
    };
  }
}

function guardFetch() {
  const fetchImpl = globalThis.fetch;
  if (typeof fetchImpl !== "function") return;
  globalThis.fetch = function (...args) {
    const url = requestUrl(args[0]);
    if (url && !isLoopbackHost(url.hostname)) throw refused("fetch", url.hostname);
    return fetchImpl.apply(this, args);
  };
}

function requestUrl(input) {
  try {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input && typeof input === "object" && typeof input.url === "string" ? input.url : "";
    return href ? new URL(href) : null;
  } catch {
    return null;
  }
}

function wrapNameFn(obj, key) {
  const original = obj[key];
  if (typeof original !== "function") return;
  obj[key] = function (name, ...rest) {
    if (!isLoopbackHost(name)) throw refused("name resolution", name);
    return original.call(obj, name, ...rest);
  };
}

function guardDnsNamespace(obj) {
  if (!obj) return;
  if (typeof obj.lookup === "function") wrapNameFn(obj, "lookup");
  for (const key of Object.keys(obj)) {
    if (key.startsWith("resolve") && typeof obj[key] === "function") wrapNameFn(obj, key);
  }
}

function guardDns(dns) {
  guardDnsNamespace(dns);
  guardDnsNamespace(dns.promises);
  const promiseResolver = dns.promises?.Resolver;
  for (const proto of [dns.Resolver?.prototype, promiseResolver?.prototype]) {
    if (!proto) continue;
    for (const key of Object.getOwnPropertyNames(proto)) {
      if ((key === "lookup" || key.startsWith("resolve")) && typeof proto[key] === "function") wrapNameFn(proto, key);
    }
  }
}

function dgramAddress(args) {
  const rest = [...args];
  if (typeof rest[rest.length - 1] === "function") rest.pop();
  return typeof rest[rest.length - 1] === "string" ? rest[rest.length - 1] : undefined;
}

function guardDgram(dgram) {
  const proto = dgram.Socket.prototype;
  const dgramSend = proto.send;
  proto.send = function (...args) {
    const address = dgramAddress(args);
    if (address !== undefined && !isLoopbackHost(address)) throw refused("dgram send", address);
    return dgramSend.apply(this, args);
  };
  const dgramConnect = proto.connect;
  proto.connect = function (port, address, ...rest) {
    if (!isLoopbackHost(address)) throw refused("dgram connect", address);
    return dgramConnect.call(this, port, address, ...rest);
  };
}

(() => {
  const repoLocal = [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_PREFIX",
    "GIT_IMPLICIT_WORK_TREE",
    "GIT_INTERNAL_SUPER_PREFIX",
  ];
  for (const name of repoLocal) delete process.env[name];
})();

(() => {
  if (process.env.RPI_TEST_EGRESS === "1") return;
  const installed = Symbol.for("rpi.test.egressGuard.installed");
  if (globalThis[installed]) return;
  globalThis[installed] = true;
  guardSocketConnect(require("node:net"));
  guardTlsConnect(require("node:tls"));
  guardHttpModule(require("node:http"), "http");
  guardHttpModule(require("node:https"), "https");
  guardFetch();
  guardDns(require("node:dns"));
  guardDgram(require("node:dgram"));
})();

(() => {
  const fs = require("node:fs");
  let admin;
  try {
    const path = require("node:path");
    const dotGit = path.join(process.cwd(), ".git");
    if (!fs.statSync(dotGit).isFile()) return;
    const match = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, "utf8"));
    if (!match) return;
    admin = path.resolve(process.cwd(), match[1].trim());
    if (!fs.existsSync(admin)) return;
  } catch {
    return;
  }
  process.on("exit", () => {
    if (fs.existsSync(admin)) return;
    process.stderr.write(`ERR_TEST_WORKTREE_ADMIN_LOST: ${admin} vanished while pid ${process.pid} ran (${process.argv.slice(1).join(" ")}) — a registered worktree lost its admin dir (#933); repair with git worktree repair, never prune\n`);
    process.exitCode = 1;
  });
})();
