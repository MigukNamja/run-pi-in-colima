import { TERMINAL_STATUSES } from "../../orchestrator/src/run-record.mjs";
import { OP_CLOSE, OP_PING, OP_TEXT, WsFrameError, acceptKey, closeFrame, createFrameReader, pongFrame, textFrame } from "./wsframes-codec.mjs";

export { OP_CLOSE, OP_PING, OP_TEXT, WsFrameError, acceptKey, closeFrame, createFrameReader, pongFrame, textFrame } from "./wsframes-codec.mjs";

const RUN_TOPIC_PATTERN = /^run:(.+)$/;

export function parseRunTopic(topic) {
  if (typeof topic !== "string") return null;
  const hit = RUN_TOPIC_PATTERN.exec(topic);
  return hit ? hit[1] : null;
}

export function runStatusData(record) {
  return {
    kind: "run-status",
    id: record.id,
    status: record.status,
    startedAt: record.startedAt ?? null,
    closedAt: record.closedAt ?? null,
    exitReason: record.exitReason ?? null,
    updatedAt: record.updatedAt ?? null,
  };
}

export function runEventFrame(topic, record) {
  return textFrame(JSON.stringify({ type: "event", topic, data: runStatusData(record) }));
}

export function runErrorFrame(topic, error) {
  return textFrame(JSON.stringify({ type: "error", topic, error }));
}

export function isTerminalStatus(status) {
  return TERMINAL_STATUSES.includes(status);
}
