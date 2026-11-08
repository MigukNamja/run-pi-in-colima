import { copyToClipboard } from "../../utils/clipboard.js";

export function createInteractiveTui() {
	return {
		copySelection: async (text) => {
			await copyToClipboard(text);
		},
	};
}
