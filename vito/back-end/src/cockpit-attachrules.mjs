
const MAX_ATTACHMENTS_PER_MESSAGE = 20;
const MAX_ATTACHMENTS_TOTAL_BASE64 = 28_000_000;
const ATTACHMENT_UPLOAD_MISSING = "attachment upload expired — attach the file again";

export const EXTENSION_FOR_MEDIA_TYPE = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "application/json": "json",
  "application/zip": "zip",
  "text/html": "html",
};

export function attachmentsShapeError(images) {
  if (!Array.isArray(images)) return "images must be a list of attachments";
  if (images.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    return `${images.length} attachments exceed the limit of ${MAX_ATTACHMENTS_PER_MESSAGE} per message`;
  }
  return null;
}

export function attachmentShapeError(entry, totalBase64) {
  return (
    attachmentObjectError(entry) ??
    attachmentMediaTypeError(entry) ??
    attachmentDataError(entry) ??
    attachmentNameError(entry) ??
    attachmentTotalError(entry, totalBase64)
  );
}

function attachmentObjectError(entry) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    return "each attachment must be an object";
  }
  if (entry.uploadId !== undefined) {
    return `${ATTACHMENT_UPLOAD_MISSING} (this steward keeps no staged uploads — send the bytes inline)`;
  }
  return null;
}

function attachmentMediaTypeError(entry) {
  if (typeof entry.mediaType !== "string" || !/^[\w.+-]+\/[\w.+-]+$/.test(entry.mediaType)) {
    return "each attachment needs a mediaType like image/png";
  }
  return null;
}

function attachmentDataError(entry) {
  if (typeof entry.data !== "string" || entry.data.length === 0 || entry.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(entry.data)) {
    return "each attachment's data must be base64";
  }
  return null;
}

function attachmentNameError(entry) {
  if (entry.name !== undefined && (typeof entry.name !== "string" || entry.name.length > 255)) {
    return "attachment name must be a string of at most 255 characters";
  }
  return null;
}

function attachmentTotalError(entry, totalBase64) {
  if (totalBase64 + entry.data.length > MAX_ATTACHMENTS_TOTAL_BASE64) {
    return "attachments too large — the inline base64 crosses the contract's total";
  }
  return null;
}
