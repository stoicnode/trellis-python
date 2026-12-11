/** Terminal and markdown renderings of a {@link ReviewResult}. */

import type { HaikuEvidence } from "./haiku/stage.ts";
import type { JevEvidence } from "./jev/stage.ts";
import type { ReviewResult } from "./review.ts";
import type { RuffEvidence } from "./ruff.ts";

function haikuLine(h: HaikuEvidence): string {
	if (h.state === "unavailable") return `haiku: unavailable (${h.reason})`;
	if (h.state === "dry-run")
		return `haiku dry run: ${h.packets.length} modules would be sent to ${h.model} (nothing sent)`;
	return `haiku ${h.model} (advisory, ${h.state}): ${h.findings.length} verified findings in ${h.files} modules, ${h.unverifiedDropped} dropped for unverifiable quotes${h.reason === undefined ? "" : ` (${h.reason})`}`;
}

function jevLine(jev: JevEvidence): string {
	if (jev.state === "unavailable") return `jev: unavailable (${jev.reason})`;
	if (jev.state === "dry-run")
		return `jev dry run: ${jev.packets.length} packets would be sent to ${jev.model} (nothing sent)`;
	const tally = { supports: 0, contradicts: 0, uncertain: 0 };
	for (const v of jev.verdicts) tally[v.verdict] += 1;
	return `jev ${jev.model} (advisory, uncalibrated, ${jev.state}): ${tally.supports} supports, ${tally.contradicts} contradicts, ${tally.uncertain} uncertain${jev.reason === undefined ? "" : ` (${jev.reason})`}`;
}

function ruffLine(ruff: RuffEvidence): string {
	if (ruff.state !== "complete") return `ruff: ${ruff.state} (${ruff.reason})`;
	const c = ruff.counts;
	return `ruff ${ruff.version} (unscored, ${ruff.files} files): ${c.naming} naming, ${c.annotations} annotations, ${c.docstrings} docstrings, ${c["commented-out-code"]} commented-out code`;
}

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
	if (result.ruff !== null) lines.push(ruffLine(result.ruff));
	if (result.jev !== null) lines.push(jevLine(result.jev));
	if (result.haiku !== null) lines.push(haikuLine(result.haiku));
	if (result.haiku?.state === "complete" || result.haiku?.state === "incomplete")
		for (const f of result.haiku.findings)
			lines.push(`HAIKU ${f.path}:${f.line} ${f.category}: ${f.explanation}`);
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
	if (result.ruff !== null) out.push("", `Evidence: ${ruffLine(result.ruff)}.`);
	if (result.jev !== null) out.push("", `Evidence: ${jevLine(result.jev)}.`);
	if (result.haiku !== null) out.push("", `Evidence: ${haikuLine(result.haiku)}.`);
	return `${out.join("\n")}\n`;
}
