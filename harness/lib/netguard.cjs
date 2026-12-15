"use strict";

/**
 * Seam: the suite's egress guard — a CommonJS preload composed by
 * .github/scripts/suite-guard.mjs as `NODE_OPTIONS --require`, so it runs in
 * the test runner, every test worker and every node subprocess the suite
 * spawns. It refuses non-loopback egress at the call site with
 * ERR_TEST_EGRESS_DENIED (the message names the host and the remedy) and lets
 * loopback (127.0.0.1, ::1, localhost) and unix sockets through, because
 * the contract tests dial servers they start themselves. A subprocess (curl,
 * gh, git) escapes the in-process hook; the kernel-level layer that once
 * covered that boundary was removed on purpose (#1472). Pin:
 * .github/scripts/test/netguard.test.mjs.
 */

const assert = require("node:assert/strict");

const CODE = "ERR_TEST_EGRESS_DENIED";
const REMEDY =
  "the default test suite denies non-loopback egress at the call site; dial a loopback address (127.0.0.1, ::1, localhost) or a unix socket";
const TRAILING_DOTS = /\.+$/;

function refused(what, where) {
  assert(typeof what === "string", `refused names the call it blocks as ${typeof what}, which is not a label`);
  const err = new Error(`${CODE}: ${what} to ${where} is refused — ${REMEDY}`);
  err.code = CODE;
  assert(err.code === CODE, `the refusal carries the code ${err.code} rather than ${CODE}, which is what the fixtures match on`);
  return err;
}

function isLoopbackIpv4(h) {
  assert(typeof h === "string", `the IPv4 loopback test reads the host ${JSON.stringify(h)}, which is ${typeof h} and not a string — isLoopbackIpv4 is reached only through normalizeHost, so that is where the host lost its string`);
  assert(!h.includes(":"), `the IPv4 loopback test reads the host ${JSON.stringify(h)}, which carries a colon and so belongs to the IPv6 test — isLoopbackHost splits the two tests on the colon, so a colon here means that split inverted`);
  return h === "127.0.0.1";
}

function isLoopbackIpv6(h) {
  assert(typeof h === "string", `the IPv6 loopback test reads the host ${JSON.stringify(h)}, which is ${typeof h} and not a string`);
  assert(h.includes(":"), `the IPv6 loopback test reads the host ${JSON.stringify(h)}, which carries no colon and so belongs to the IPv4 test`);
  const mapped = h.startsWith("::ffff:");
  return mapped ? h.slice(7) === "127.0.0.1" : h === "::1" || h === "0:0:0:0:0:0:0:1";
}

function normalizeLoopbackHost(host) {
  let h = String(host).toLowerCase().trim();
  if (h.startsWith("[") && h.includes("]")) h = h.slice(1, h.indexOf("]"));
  h = h.replace(TRAILING_DOTS, "");
  assert(!h.endsWith("."), `normalizeLoopbackHost leaves a trailing dot on ${JSON.stringify(h)}, so it never matches a loopback literal — TRAILING_DOTS above strips every trailing dot, so a survivor is a character that pattern does not cover`);
  assert(h === h.toLowerCase(), `normalizeLoopbackHost reports ${JSON.stringify(h)} as not lowercase, so it never matches a loopback literal — the toLowerCase above is the only lowercasing here, so the mismatch is a character it does not fold`);
  return h;
}

function isLoopbackHost(host) {
  if (host === undefined || host === null || host === "") return true;
  const h = normalizeLoopbackHost(host);
  assert(typeof h === "string", `isLoopbackHost judges a host that normalised to ${typeof h}, which is not a string — normalizeLoopbackHost returns a string by construction, so a non-string means that contract broke`);
  const loopback = h === "localhost" || h.endsWith(".localhost") || (h.includes(":") ? isLoopbackIpv6(h) : isLoopbackIpv4(h));
  assert(typeof loopback === "boolean", `isLoopbackHost answers ${String(loopback)} for ${JSON.stringify(h)}, which is not a verdict — the verdict is a boolean expression over the two literal tests, so a non-boolean means one of them stopped returning one`);
  return loopback;
}

function connectTarget(args) {
  assert(Array.isArray(args), `connectTarget reads the arguments of a dial as ${typeof args}, which is not a list — guardSocketConnect hands it Socket.prototype.connect's own rest array, so pass that through unchanged`);
  const flat = Array.isArray(args[0]) ? args[0] : args;
  assert(Array.isArray(flat), `connectTarget flattened a dial's arguments to ${typeof flat}, which is not a list — a dial carries either a flat list or one nested list, so anything else is an argument shape this guard has not seen`);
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
  assert(typeof socketConnect === "function", `the guard replaces Socket.prototype.connect, which is ${typeof socketConnect} and not callable`);
  proto.connect = function (...args) {
    const target = connectTarget(args);
    if (target && !target.unix && !isLoopbackHost(target.host)) throw refused("connect", target.host);
    return socketConnect.apply(this, args);
  };
  assert(proto.connect !== socketConnect, `Socket.prototype.connect holds ${typeof proto.connect} after the guard replaced the ${typeof socketConnect} it found there; the same function leaves egress open`);
}

function guardTlsConnect(tls) {
  const tlsConnect = tls.connect;
  assert(typeof tlsConnect === "function", `the guard replaces tls.connect, which is ${typeof tlsConnect} and not callable`);
  tls.connect = function (...args) {
    const [first, second] = args;
    let host;
    if (typeof first === "number") host = typeof second === "string" ? second : undefined;
    else if (first && typeof first === "object" && !first.socket) host = first.host ?? first.hostname;
    if (!isLoopbackHost(host)) throw refused("tls connect", host);
    return tlsConnect.apply(this, args);
  };
  assert(tls.connect !== tlsConnect, `tls.connect holds ${typeof tls.connect} after the guard replaced the ${typeof tlsConnect} it found there; the same function leaves egress open`);
}

function optionsHost(options) {
  if (!options || typeof options !== "object") return undefined;
  const host = options.hostname ?? options.host;
  const stripped = typeof host === "string" ? host.replace(/:\d+$/, "") : undefined;
  assert(stripped === undefined || typeof stripped === "string", `optionsHost reports ${typeof stripped} for a request host, which is neither a host nor an absent one — the strip below runs only when host is a string, so a third shape means that condition no longer covers it`);
  assert(stripped === undefined || host.startsWith(stripped), `optionsHost reports the host ${JSON.stringify(stripped)} for a ${typeof host} host, which is not the host with its port stripped — the replace above removes a trailing :port, so a host that no longer starts with it kept a colon the strip missed`);
  return stripped;
}

function requestHost(args) {
  assert(Array.isArray(args), `requestHost reads the arguments of a request as ${typeof args}, which is not a list — guardHttpModule hands it the request and get methods' own rest array, so pass that through unchanged`);
  const [first, second] = args;
  let host;
  try {
    if (typeof first === "string" || first instanceof URL) host = new URL(first).hostname;
    else if (first && typeof first.url === "string") host = new URL(first.url).hostname;
    else host = optionsHost(first && typeof first === "object" ? first : second);
  } catch {
    return undefined;
  }
  assert(["string", "undefined"].includes(typeof host), `requestHost reports ${typeof host} for the arguments of a request, which is neither a host nor an absent one — every branch above assigns a hostname string or defers to optionsHost, so a third type means one of those two changed`);
  return host;
}

function guardHttpModule(mod, label) {
  for (const method of ["request", "get"]) {
    const original = mod[method];
    assert(typeof original === "function", `the guard replaces ${label}.${method}, which is ${typeof original} and not callable`);
    mod[method] = function (...args) {
      const host = requestHost(args);
      if (!isLoopbackHost(host)) throw refused(`${label} ${method}`, host);
      return original.apply(this, args);
    };
    assert(mod[method] !== original, `${label}.${method} holds ${typeof mod[method]} after the guard replaced the ${typeof original} it found there; the same function leaves egress open`);
  }
}

function guardFetch() {
  const fetchImpl = globalThis.fetch;
  assert(fetchImpl === undefined || typeof fetchImpl === "function", `the guard replaces globalThis.fetch, which is ${typeof fetchImpl} and neither a function nor an absent one`);
  if (typeof fetchImpl !== "function") return;
  globalThis.fetch = function (...args) {
    const url = requestUrl(args[0]);
    if (url && !isLoopbackHost(url.hostname)) throw refused("fetch", url.hostname);
    return fetchImpl.apply(this, args);
  };
  assert(globalThis.fetch !== fetchImpl, `globalThis.fetch holds ${typeof globalThis.fetch} after the guard replaced the ${typeof fetchImpl} it found there; the same function leaves egress open`);
}

function requestUrl(input) {
  let url = null;
  try {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input && typeof input === "object" && typeof input.url === "string" ? input.url : "";
    url = href ? new URL(href) : null;
  } catch {
    url = null;
  }
  assert(["[object URL]", "[object Null]"].includes(Object.prototype.toString.call(url)), `requestUrl reports the fetch target as ${Object.prototype.toString.call(url)}, which is not a parsed target for the loopback test to judge — the parse above assigns a URL or null, so a third tag means that assignment changed`);
  assert(["string", "undefined"].includes(typeof url?.hostname), `requestUrl reads the hostname ${typeof url?.hostname} off the fetch target, which is not a string for the loopback test to judge — a parsed URL always carries a string hostname, so a non-string means url is not one`);
  return url;
}

function wrapNameFn(obj, key) {
  const original = obj[key];
  assert(typeof key === "string", `the guard reads the resolver off the namespace at ${String(key)}, which is ${typeof key} and not a string key — guardDns and guardDnsNamespace hand it only Object.keys and getOwnPropertyNames entries`);
  if (typeof original !== "function") return;
  obj[key] = function (name, ...rest) {
    if (!isLoopbackHost(name)) throw refused("name resolution", name);
    return original.call(obj, name, ...rest);
  };
  assert(obj[key] !== original, `${key} holds ${typeof obj[key]} after the guard replaced the ${typeof original} it found there; the same function leaves egress open`);
}

function guardDnsNamespace(obj) {
  if (!obj) return;
  assert(typeof obj === "object", `the guard walks the DNS namespace as ${typeof obj}, which has no keys to wrap`);
  const lookup = obj.lookup;
  if (typeof lookup === "function") wrapNameFn(obj, "lookup");
  for (const key of Object.keys(obj)) {
    if (key.startsWith("resolve") && typeof obj[key] === "function") wrapNameFn(obj, key);
  }
  assert(typeof lookup !== "function" || obj.lookup !== lookup, `the namespace's lookup holds ${typeof obj.lookup} after the guard walked it, where it found ${typeof lookup}; the same function leaves egress open`);
}

function guardDns(dns) {
  assert(typeof dns === "object", `the guard walks the DNS module as ${typeof dns}, which has no namespaces to wrap`);
  const resolverProto = dns.Resolver?.prototype;
  const lookupBefore = resolverProto?.lookup;
  guardDnsNamespace(dns);
  guardDnsNamespace(dns.promises);
  const promiseResolver = dns.promises?.Resolver;
  for (const proto of [resolverProto, promiseResolver?.prototype]) {
    if (!proto) continue;
    for (const key of Object.getOwnPropertyNames(proto)) {
      if ((key === "lookup" || key.startsWith("resolve")) && typeof proto[key] === "function") wrapNameFn(proto, key);
    }
  }
  const lookupAfter = resolverProto?.lookup;
  assert(typeof lookupBefore !== "function" || lookupAfter !== lookupBefore, `Resolver.prototype.lookup holds ${typeof lookupAfter} after the guard wrapped it, where it found ${typeof lookupBefore}; the same function leaves egress open`);
}

function dgramAddress(args) {
  assert(Array.isArray(args), `dgramAddress reads the arguments of a send as ${typeof args}, which is not a list — guardDgram hands it Socket.prototype.send's own rest array, so pass that through unchanged`);
  const rest = [...args];
  if (typeof rest[rest.length - 1] === "function") rest.pop();
  const address = typeof rest[rest.length - 1] === "string" ? rest[rest.length - 1] : undefined;
  assert(address === undefined || typeof address === "string", `dgramAddress reports ${typeof address} for the arguments of a send, which is neither an address nor an absent one — the address is the last argument before an optional callback, so a non-string there is a send shape this guard has not seen`);
  return address;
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
  assert(proto.send !== dgramSend, `Socket.prototype.send holds ${typeof proto.send} after the guard replaced the ${typeof dgramSend} it found there; the same function leaves egress open`);
  assert(proto.connect !== dgramConnect, `Socket.prototype.connect holds ${typeof proto.connect} after the guard replaced the ${typeof dgramConnect} it found there; the same function leaves egress open`);
}

(() => {
  const path = require("node:path");
  const fs = require("node:fs");
  const file = path.join(__dirname, "..", "..", ".github", "scripts", "verifylocallib", "repo-location.txt");
  const keys = fs.readFileSync(file, "utf8").split("\n").map((line) => line.trim()).filter(Boolean);
  assert(keys.length > 0, `${file} names no git location key, so the preload strips nothing and a hook's GIT_DIR reaches every fixture's git`);
  for (const name of keys) delete process.env[name];
})();

(() => {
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
