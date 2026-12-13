// index.cjs — the stub's export surface: only what the extension imports.
// State lives on globalThis so module-instance identity (CJS require vs any
// other loader path) cannot hide calls from the child harness.
"use strict";

const assert = require("node:assert/strict");

globalThis.__COPYCODE_CLIPBOARD__ ??= { copies: [], failNext: false };

module.exports = {
	async copyToClipboard(text) {
		const state = globalThis.__COPYCODE_CLIPBOARD__;
		assert(typeof text === "string", `the stub was asked to put ${JSON.stringify(text)} on the clipboard, and the harness reads copies back to compare against what the extension meant to send — a value that is not text compares against nothing and the case passes on a write that carried no source`);
		assert(Array.isArray(state?.copies), `the stub read ${JSON.stringify(state)} as the clipboard state on globalThis, and every write appends to its copies list — anything else throws inside the extension's call and the harness reports a failure the clipboard never produced`);
		if (state.failNext) {
			state.failNext = false;
			throw new Error("stub clipboard failure");
		}
		state.copies.push(text);
	},
};
