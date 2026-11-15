import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { safeAttachmentName } from "../../orchestrator/src/attachments.mjs";
import { EXTENSION_FOR_MEDIA_TYPE, attachmentShapeError, attachmentsShapeError } from "./cockpit-attachrules.mjs";

export function decodeAttachments(images, stagingDir) {
  if (images === undefined) return { paths: [] };
  const shapeError = attachmentsShapeError(images);
  if (shapeError) return { error: shapeError };
  const state = {
    taken: new Set(existsSync(stagingDir) ? readdirSync(stagingDir) : []),
    paths: [],
    totalBase64: 0,
  };
  for (const entry of images) {
    const error = stageAttachment(entry, stagingDir, state);
    if (error) return { error };
  }
  return { paths: state.paths };
}

function stageAttachment(entry, stagingDir, state) {
  const shapeError = attachmentShapeError(entry, state.totalBase64);
  if (shapeError) return shapeError;
  state.totalBase64 += entry.data.length;
  const name = attachmentStagingName(entry, state);
  let bytes;
  try {
    bytes = Buffer.from(entry.data, "base64");
  } catch {
    return "each attachment's data must be base64";
  }
  const file = join(stagingDir, name);
  writeFileSync(file, bytes);
  state.paths.push(file);
  return null;
}

function attachmentStagingName(entry, state) {
  let name = null;
  try {
    name = entry.name !== undefined ? safeAttachmentName(entry.name) : null;
  } catch {
    name = null;
  }
  if (!name || name === "." || name === "..") {
    const ext = EXTENSION_FOR_MEDIA_TYPE[entry.mediaType] ?? "bin";
    name = `attachment-${state.paths.length + 1}.${ext}`;
  }
  name = uniqueStagingName(name, state.taken);
  state.taken.add(name);
  return name;
}

function uniqueStagingName(name, taken) {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 2; ; n++) {
    const candidate = `${stem}-${n}${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export function removeStaging(dir) {
  if (!dir) return;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
}
