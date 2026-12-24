// REPO-OWNED SKILL-TOOL SHIM — source of truth is this repo; host copies are provisioned, never mirrored.
/**
 * Skill Tool shim
 *
 * Pi has no "Skill" tool: skills are advertised by name/description/path and
 * the model loads them with `read`. Skills ported from harnesses that DO have
 * one (e.g. Claude Code) say "Call the Skill tool with `X`" — which, until
 * now, pointed at a nonexistent tool.
 *
 * This extension registers a real `skill` tool so that phrasing works
 * verbatim: calling it with name=X returns the contents of
 * <skills-root>/X/SKILL.md. Search order: <cwd>/.agents/skills/ first
 * (project overrides global), then ~/.agents/skills/. The result names the
 * file it loaded so relative references inside the skill
 * ("References are relative to ...") stay resolvable.
 *
 * Host-local: lives outside any repo, applies to every project on this
 * machine. The portable alternative is rewording the skills themselves.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { Type } from "typebox";

const SKILL_PARAMS = Type.Object({
	name: Type.String({
		description:
			"Skill name (the directory under the skills root), e.g. 'grilling'. Lowercase letters, numbers, hyphens.",
	}),
});

const NAME_RE = /^[a-z0-9][a-z0-9._-]*$/;

type SkillToolResult = {
	content: Array<{ type: "text"; text: string }>;
	isError?: boolean;
	details?: { name?: string; path?: string };
};

function loadSkillFromRoot(root: string, name: string): SkillToolResult | undefined {
	const path = join(root, name, "SKILL.md");
	if (!existsSync(path)) return undefined;
	try {
		const real = realpathSync(path);
		if (!real.startsWith(realpathSync(root) + sep)) {
			return {
				content: [{ type: "text", text: `Skill '${name}' resolves outside the skills root; refused.` }],
				isError: true,
			};
		}
		const text = readFileSync(real, "utf8");
		return {
			content: [
				{
					type: "text",
					text: `Loaded skill '${name}' from ${path}. References inside the skill are relative to ${join(root, name)}:\n\n${text}`,
				},
			],
			details: { name, path },
		};
	} catch (err) {
		return {
			content: [{ type: "text", text: `Failed to read ${path}: ${String(err)}` }],
			isError: true,
			details: { path },
		};
	}
}

export default function skillToolExtension(pi: ExtensionAPI) {
	const roots = (): string[] =>
		[
			join(process.cwd(), ".agents", "skills"),
			join(homedir(), ".agents", "skills"),
		].filter((dir) => existsSync(dir));

	const available = (): string[] =>
		roots().flatMap((root) =>
			readdirSync(root, { withFileTypes: true })
				.filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, "SKILL.md")))
				.map((entry) => entry.name),
		);

	const register = () => {
		pi.registerTool({
			name: "skill",
			label: "Skill",
			description:
				"Load an installed skill's instructions by name and return its SKILL.md contents. Project .agents/skills/ overrides ~/.agents/skills/. Compatibility shim for documents that say 'call the Skill tool with <skill>'.",
			promptSnippet:
				"The skill tool loads an installed skill's SKILL.md by name — use it whenever a document says to call 'the Skill tool' with a skill.",
			promptGuidelines: [
				"Use the skill tool when a document or skill says to 'call the Skill tool with <skill>' or 'invoke the skill <skill>': pass the named skill as `name` (lowercase, e.g. 'grilling').",
			],
			parameters: SKILL_PARAMS,
			async execute(_toolCallId, params): Promise<SkillToolResult> {
				const name = params.name.trim().toLowerCase();
				if (!NAME_RE.test(name)) {
					return {
						content: [
							{
								type: "text",
								text: `Invalid skill name '${params.name}'. Use lowercase letters, numbers, dots or hyphens (e.g. 'grilling'). Available: ${available().join(", ") || "(none)"}.`,
							},
						],
						isError: true,
					};
				}
				for (const root of roots()) {
					const loaded = loadSkillFromRoot(root, name);
					if (loaded) return loaded;
				}
				return {
					content: [
						{
							type: "text",
							text: `Skill '${name}' not found in: ${roots().join(", ") || "(no skills roots exist)"}. Available skills: ${available().join(", ") || "(none)"}.`,
						},
					],
					isError: true,
				};
			},
		});
	};

	try {
		register();
	} catch (err) {
		console.error("[skill-tool] registration failed:", err);
	}
}
