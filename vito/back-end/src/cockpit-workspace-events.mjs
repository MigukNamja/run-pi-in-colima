import { EventEmitter } from "node:events";
import { itemListeners, readItems } from "./promptbox-store.mjs";
import { readRunRecordOr } from "./runs.mjs";
import { messageOf, summaryOf } from "./cockpit-manager-view.mjs";

export function createWorkspaceBus(runsDir) {
  const bus = new EventEmitter();
  bus.setMaxListeners(0);
  const listener = (dir, managerId, item) => {
    if (dir !== runsDir) return;
    bus.emit("frame", { event: "manager-message", data: { managerId, message: messageOf(item) } });
    const record = readRunRecordOr(runsDir, managerId);
    if (record) bus.emit("frame", { event: "manager-change", data: { id: managerId, manager: summaryOf(runsDir, record) } });
  };
  itemListeners.add(listener);
  bus.dispose = () => {
    itemListeners.delete(listener);
    bus.removeAllListeners();
  };
  return bus;
}

export function serveWorkspaceEvents(res, ctx) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
  res.write(": steward workspace stream\n\n");
  const send = ({ event, data }) => {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {}
  };
  const keepAlive = setInterval(() => {
    try {
      res.write(": keep-alive\n\n");
    } catch {}
  }, 25_000);
  const cleanup = () => {
    clearInterval(keepAlive);
    ctx.workspaceBus.off("frame", send);
    ctx.streams.delete(cleanup);
    try {
      res.end();
    } catch {}
  };
  ctx.workspaceBus.on("frame", send);
  ctx.streams.add(cleanup);
  res.on("close", cleanup);
  return true;
}
