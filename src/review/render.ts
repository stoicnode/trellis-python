/** Terminal and markdown renderings of a {@link ReviewResult}. */
import type { ReviewResult } from "./review.ts";

function summary(result: ReviewResult): string {
	const c = result.counts;
	return `${c.blocking + c.changeBlocking} blocking, ${c["ask-agent"]} ask-agent, ${c["ask-jev"]} ask-jev, ${c["non-blocking"]} non-blocking, ${c.dismiss} dismissed`;
}

export function renderReviewTerminal(result: ReviewResult): string {
	const lines = [`APOSD review (rules ${result.ruleDigest}): ${summary(result)}`];
	if (result.gate !== null)
		lines.push(`gate: ${result.gate.status} (${result.gate.reasons.join("; ")})`);
	for (const item of result.changeItems)
		lines.push(`BLOCKING ${item.kind}${item.path === null ? "" : ` ${item.path}`}: ${item.cost}`);
	for (const f of result.findings.filter((x) => x.outcome !== "dismiss"))
		lines.push(
			`${f.outcome.toUpperCase()} ${f.path}:${f.line} ${f.kind} [${f.rule ?? "no rule"}] ${f.cost ?? f.summary}`,
		);
	if (result.priorityBasis === "uniform")
		lines.push("priority: uniform (no history evidence in the report)");
	return `${lines.join("\n")}\n`;
}

export function renderReviewMarkdown(result: ReviewResult): string {
	const out = ["# APOSD review", "", `Rules \`${result.ruleDigest}\`: ${summary(result)}.`, ""];
	if (result.gate !== null)
		out.push(`**Gate:** ${result.gate.status}: ${result.gate.reasons.join("; ")}.`, "");
	if (result.changeItems.length > 0) {
		out.push("## Change-level blockers", "");
		for (const item of result.changeItems)
			out.push(`- **${item.kind}**${item.path === null ? "" : ` \`${item.path}\``}: ${item.cost}`);
		out.push("");
	}
	out.push(
		"## Findings",
		"",
		"| Outcome | Location | Kind | Rule | Why |",
		"| --- | --- | --- | --- | --- |",
	);
	for (const f of result.findings)
		out.push(
			`| ${f.outcome} | \`${f.path}:${f.line}\` | ${f.kind} | ${f.rule ?? "none"} | ${(f.cost ?? f.summary).replaceAll("|", "\\|")} |`,
		);
	out.push("", `Priority basis: ${result.priorityBasis}.`);
	return `${out.join("\n")}\n`;
}
