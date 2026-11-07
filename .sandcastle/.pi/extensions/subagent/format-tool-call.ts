import * as os from "node:os";
import { formatReadLineRange } from "@earendil-works/pi-coding-agent";

export type ThemeFg = (color: any, text: string) => string;

type Formatter = (args: Record<string, unknown>, fg: ThemeFg) => string;

export function shortenPath(p: string): string {
	const home = os.homedir();
	return p.startsWith(home) ? `~${p.slice(home.length)}` : p;
}

function bashText(args: Record<string, unknown>, fg: ThemeFg): string {
	const command = (args.command as string) || "...";
	const preview = command.length > 60 ? `${command.slice(0, 60)}...` : command;
	return fg("muted", "$ ") + fg("toolOutput", preview);
}

function readText(args: Record<string, unknown>, fg: ThemeFg): string {
	const rawPath = (args.file_path || args.path || "...") as string;
	const lineRange = formatReadLineRange(args.offset, args.limit);
	let text = fg("accent", shortenPath(rawPath));
	if (lineRange) text += fg("warning", lineRange);
	return fg("muted", "read ") + text;
}

function writeText(args: Record<string, unknown>, fg: ThemeFg): string {
	const rawPath = (args.file_path || args.path || "...") as string;
	const content = (args.content || "") as string;
	const lines = content.split("\n").length;
	let text = fg("muted", "write ") + fg("accent", shortenPath(rawPath));
	if (lines > 1) text += fg("dim", ` (${lines} lines)`);
	return text;
}

function editText(args: Record<string, unknown>, fg: ThemeFg): string {
	const rawPath = (args.file_path || args.path || "...") as string;
	return fg("muted", "edit ") + fg("accent", shortenPath(rawPath));
}

function lsText(args: Record<string, unknown>, fg: ThemeFg): string {
	return fg("muted", "ls ") + fg("accent", shortenPath((args.path || ".") as string));
}

function findText(args: Record<string, unknown>, fg: ThemeFg): string {
	const pattern = (args.pattern || "*") as string;
	const rawPath = (args.path || ".") as string;
	return fg("muted", "find ") + fg("accent", pattern) + fg("dim", ` in ${shortenPath(rawPath)}`);
}

function grepText(args: Record<string, unknown>, fg: ThemeFg): string {
	const pattern = (args.pattern || "") as string;
	const rawPath = (args.path || ".") as string;
	return fg("muted", "grep ") + fg("accent", `/${pattern}/`) + fg("dim", ` in ${shortenPath(rawPath)}`);
}

function defaultText(toolName: string, args: Record<string, unknown>, fg: ThemeFg): string {
	const argsStr = JSON.stringify(args);
	const preview = argsStr.length > 50 ? `${argsStr.slice(0, 50)}...` : argsStr;
	return fg("accent", toolName) + fg("dim", ` ${preview}`);
}

const FORMATTERS: Record<string, Formatter> = {
	bash: bashText,
	read: readText,
	write: writeText,
	edit: editText,
	ls: lsText,
	find: findText,
	grep: grepText,
};

export function formatToolCall(toolName: string, args: Record<string, unknown>, fg: ThemeFg): string {
	const formatter = FORMATTERS[toolName];
	return formatter ? formatter(args, fg) : defaultText(toolName, args, fg);
}
