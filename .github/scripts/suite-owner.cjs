"use strict";
const entry = process.argv[1] || "";
if (process.env.NODE_TEST_CONTEXT && entry.endsWith(".test.mjs")) process.env.SUITE_TEST_FILE = entry;
