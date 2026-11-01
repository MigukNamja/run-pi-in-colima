// index.cjs — the stub's export surface: only what the extension imports.
// State lives on globalThis so module-instance identity (CJS require vs any
// other loader path) cannot hide calls from the child harness.
"use strict";

globalThis.__COPYCODE_CLIPBOARD__ ??= { copies: [], failNext: false };

module.exports = {
	async copyToClipboard(text) {
		const state = globalThis.__COPYCODE_CLIPBOARD__;
		if (state.failNext) {
			state.failNext = false;
			throw new Error("stub clipboard failure");
		}
		state.copies.push(text);
	},
};
