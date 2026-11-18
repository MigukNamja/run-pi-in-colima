let theme = { codeBlockBorder: (text) => text, codeBlock: (text) => text };

export function getMarkdownTheme() {
	return theme;
}

export function initTheme() {
	if (theme.ready) return;
	theme = { ...theme, ready: true };
}

export class Markdown {
	constructor(text, padX, padY, theme_, style, opts) {
		this.text = text;
		this.padX = padX;
		this.theme = theme_;
	}

	render(width) {
		const lines = [];
		const token = { type: "code", lang: "zsh" };
		const nextTokenType = undefined;
		const codeLines = this.text.split("\n").slice(1, -1);
		let indent=this.theme.codeBlockIndent??"  ";
		if(lines.push(this.theme.codeBlockBorder(`\`\`\`${token.lang||""}`)),this.theme.highlightCode){
			for (const codeLine of codeLines) lines.push(`${indent}${this.theme.codeBlock(codeLine)}`);
		} else {
			for (const codeLine of codeLines) lines.push(`${indent}${this.theme.codeBlock(codeLine)}`);
		}
		lines.push(this.theme.codeBlockBorder("```")),nextTokenType&&nextTokenType!=="space"&&lines.push("");
		return lines;
	}
}
