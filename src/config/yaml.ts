import { load } from "js-yaml";

/**
 * Parse one YAML document with js-yaml's default (YAML 1.2 core) schema.
 *
 * js-yaml 5 throws on empty input where 4.x returned `undefined`; callers rely
 * on the old behavior (an empty file is "no content", not a parse error), so a
 * document holding only blank lines and comments yields `undefined` here.
 */
export function parseYaml(text: string): unknown {
	const hasContent = text.split(/\r?\n/).some((line) => {
		const trimmed = line.trim();
		return trimmed !== "" && !trimmed.startsWith("#");
	});
	return hasContent ? load(text) : undefined;
}
