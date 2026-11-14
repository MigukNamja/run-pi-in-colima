import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export const ATTACHMENTS_DIR_NAME = "attachments";
export const ATTACHMENTS_SANDBOX_PATH = "/home/agent/attachments";

export const MAX_ATTACHMENT_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENT_TOTAL_BYTES = 50 * 1024 * 1024;
export const MAX_ATTACHMENT_COUNT = 10;

export class AttachmentError extends Error {}

const MEDIA_TYPES = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  zip: "application/zip",
  html: "text/html",
};

export function safeAttachmentName(sourcePath) {
  const raw = String(sourcePath);
  if (raw.includes("\0")) {
    throw new AttachmentError(`'${raw}' has no safe file name — pass a real file path (basename only is kept)`);
  }
  const trimmed = raw.replace(/[\\/]+$/, "");
  const base = trimmed.split(/[\\/]/).pop() ?? "";
  if (!base || base === "." || base === "..") {
    throw new AttachmentError(`'${raw}' has no safe file name — pass a real file path (basename only is kept)`);
  }
  return base;
}

export function uniqueName(name, taken) {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 2; ; n++) {
    const candidate = `${stem}-${n}${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export function mediaTypeFor(name) {
  const dot = String(name).lastIndexOf(".");
  if (dot < 0) return null;
  return MEDIA_TYPES[String(name).slice(dot + 1).toLowerCase()] ?? null;
}

function attachmentLimits(limits = {}) {
  return {
    maxCount: limits.maxCount ?? MAX_ATTACHMENT_COUNT,
    maxFileBytes: limits.maxFileBytes ?? MAX_ATTACHMENT_FILE_BYTES,
    maxTotalBytes: limits.maxTotalBytes ?? MAX_ATTACHMENT_TOTAL_BYTES,
  };
}

function assertStagedBytes(source, total, maxFileBytes, maxTotalBytes) {
  let stats;
  try {
    stats = statSync(source);
  } catch (e) {
    throw new AttachmentError(`attachment source '${source}' is missing or unreadable (${e?.code ?? e?.message ?? e})`);
  }
  if (!stats.isFile()) {
    throw new AttachmentError(`attachment source '${source}' is not a regular file`);
  }
  if (stats.size > maxFileBytes) {
    throw new AttachmentError(`attachment '${source}' is ${stats.size} bytes — over the per-file limit of ${maxFileBytes}`);
  }
  total += stats.size;
  if (total > maxTotalBytes) {
    throw new AttachmentError(`attachments total ${total} bytes — over the total limit of ${maxTotalBytes}`);
  }
  return total;
}

function planAttachments(list, targetDir, maxFileBytes, maxTotalBytes) {
  const taken = new Set(existsSync(targetDir) ? readdirSync(targetDir) : []);
  const planned = [];
  let total = 0;
  for (const source of list) {
    const name = uniqueName(safeAttachmentName(source), taken);
    total = assertStagedBytes(source, total, maxFileBytes, maxTotalBytes);
    taken.add(name);
    planned.push({ source, name });
  }
  return planned;
}

export function stageAttachments(runsDir, runId, sources, limits = {}) {
  const list = (sources ?? []).map((s) => String(s));
  const { maxCount, maxFileBytes, maxTotalBytes } = attachmentLimits(limits);
  if (list.length > maxCount) {
    throw new AttachmentError(`${list.length} attachments exceed the limit of ${maxCount} per run`);
  }
  const targetDir = join(runsDir, runId, ATTACHMENTS_DIR_NAME);
  const planned = planAttachments(list, targetDir, maxFileBytes, maxTotalBytes);
  if (planned.length === 0) return [];
  mkdirSync(targetDir, { recursive: true });
  return planned.map(({ source, name }) => {
    const target = join(targetDir, name);
    copyFileSync(source, target);
    const entry = { name, bytes: statSync(target).size };
    const mediaType = mediaTypeFor(name);
    if (mediaType) entry.mediaType = mediaType;
    return entry;
  });
}

export function attachmentMounts(hostDir) {
  if (!hostDir || !existsSync(hostDir)) return [];
  return [{ hostPath: hostDir, sandboxPath: ATTACHMENTS_SANDBOX_PATH, readonly: true }];
}

export function attachmentsPreamble(attachments) {
  if (!attachments?.length) return "";
  const lines = attachments.map((a) => `- ${join(ATTACHMENTS_SANDBOX_PATH, a.name)}`);
  return [
    `The files attached to this task are mounted read-only at ${ATTACHMENTS_SANDBOX_PATH}:`,
    ...lines,
    "Read them where they are; they cannot be modified.",
    "",
    "",
  ].join("\n");
}
