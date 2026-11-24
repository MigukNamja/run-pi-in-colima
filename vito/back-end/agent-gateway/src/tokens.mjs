import crypto from "node:crypto";

export function generateToken() {
  return crypto.randomBytes(32).toString("hex");
}

export function constantTimeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) {
    crypto.timingSafeEqual(ab, ab);
    return false;
  }
  return crypto.timingSafeEqual(ab, bb);
}

export function createTokenRegistry() {
  const runs = new Map();
  return {
    issue(scope) {
      const token = generateToken();
      runs.set(scope.runId, { token, scope });
      return token;
    },
    revoke(runId) {
      runs.delete(runId);
    },
    resolve(presented) {
      let found;
      for (const entry of runs.values()) {
        if (constantTimeEqual(presented, entry.token)) found = entry.scope;
      }
      return found;
    },
  };
}
