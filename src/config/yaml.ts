import { CORE_SCHEMA, load, mergeTag } from "js-yaml";

/** YAML 1.2 core plus `<<` merge keys, which js-yaml 4 honoured and 5 turned off by default. */
const SCHEMA = CORE_SCHEMA.withTags(mergeTag);

/**
 * Parse one YAML document.
 *
 * js-yaml 5 throws on empty input where 4.x returned `undefined`; callers rely
 * on the old behavior (an empty file is "no content", not a parse error), so a
 * document holding only blank lines, comments and document markers yields
 * `undefined` here.
 */
export function parseYaml(text: string): unknown {
	const hasContent = text.split(/\r?\n/).some((line) => {
		const trimmed = line.trim();
		return trimmed !== "" && !trimmed.startsWith("#") && trimmed !== "---" && trimmed !== "...";
	});
	return hasContent ? load(text, { schema: SCHEMA }) : undefined;
}
