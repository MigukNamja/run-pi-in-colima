"use strict";
const { strict: assert } = require("node:assert");

const UNKNOWN = "?";
const PID_RE = /^\d+$/;

const argvShown = (pid, joined, limit) => {
  assert(PID_RE.test(pid) && Number.isInteger(limit) && limit > 0, `pid ${JSON.stringify(pid)} was asked for ${JSON.stringify(limit)} characters of its command line; the dump truncates a decimal pid to a positive whole number`);
  assert(typeof joined === "string", `pid ${pid} was handed ${typeof joined} as its command line; a backend reads it from /proc or from ps, and the dump truncates text`);
  const shown = joined.length > limit ? joined.slice(0, limit) : joined || UNKNOWN;
  assert(shown.length <= limit, `pid ${pid} shows a ${shown.length}-character command line under the ${limit}-character limit`);
  return shown;
};

module.exports = { argvShown };
