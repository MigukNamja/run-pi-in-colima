import { existsSync, readFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { StewardHttpError } from "./supervisor.mjs";

export const PROTOTYPE_FILES = ["index.html", "app.js", "lib.mjs", "styles.css"];

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

function decodePath(pathname) {
  try {
    return decodeURIComponent(pathname);
  } catch {
    throw new StewardHttpError(404, `'${pathname}' is not a prototype path`);
  }
}

function relativeName(pathname) {
  const decoded = decodePath(pathname);
  return decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
}

export function staticTargetFor(prototypeDir, pathname) {
  const root = resolve(prototypeDir);
  const relative = relativeName(pathname);
  const target = resolve(root, relative);
  if (!target.startsWith(root + sep)) {
    throw new StewardHttpError(404, `'${pathname}' is outside the prototype folder`);
  }
  if (!PROTOTYPE_FILES.includes(relative)) {
    throw new StewardHttpError(404, `no prototype file at '${pathname}'`);
  }
  if (!existsSync(target)) {
    throw new StewardHttpError(404, `no prototype file at '${pathname}' (${prototypeDir} is incomplete)`);
  }
  return target;
}

export function serveStatic(req, res, prototypeDir, pathname) {
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    throw new StewardHttpError(405, `method not allowed on '${pathname}'`);
  }
  const target = staticTargetFor(prototypeDir, pathname);
  const body = readFileSync(target);
  res.writeHead(200, {
    "content-type": CONTENT_TYPES[extname(target)] ?? "application/octet-stream",
    "content-length": body.length,
    "cache-control": "no-store",
  });
  res.end(method === "HEAD" ? undefined : body);
}
