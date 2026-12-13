/** Terminal and markdown renderings of a {@link ReviewResult}. */

import type { HaikuEvidence } from "./haiku/stage.ts";
import type { JevEvidence } from "./jev/stage.ts";
import type { ReviewResult } from "./review.ts";
import type { RuffEvidence } from "./ruff.ts";

/** Model text is data: one line, printable characters only. */
const clean = (text: string): string =>
	[...text]
		.map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch))
		.join("")
		.replace(/ {2,}/g, " ")
		.trim()
		.slice(0, 400);

function spend(usage: { cost: number; costEstimated?: boolean }, elapsedMs: number): string {
	const cost =
		usage.cost > 0 ? `${usage.costEstimated ? "up to " : ""}$${usage.cost.toFixed(5)}, ` : "";
	return `${cost}${(elapsedMs / 1000).toFixed(1)}s`;
}

function haikuLine(h: HaikuEvidence): string {
	if (h.state === "unavailable") return `haiku: unavailable (${h.reason})`;
	if (h.state === "dry-run")
		return `haiku dry run: ${h.requests.length} requests would be sent to ${h.model} (nothing sent): ${h.requests.map((r) => r.files.join(" + ")).join(", ")}`;
	const ran = h.resolvedModels.length === 0 ? "" : ` [ran ${h.resolvedModels.join(", ")}]`;
	return `haiku ${h.model}${ran} (advisory, ${h.state}): ${h.findings.length} verified findings from ${h.requests} requests${h.cachedRequests > 0 ? ` (${h.cachedRequests} cached)` : ""}, ${h.unverifiedDropped} dropped for unverifiable quotes, ${h.skipped.length} skipped, ${spend(h.usage, h.elapsedMs)}${h.reason === undefined ? "" : ` (${clean(h.reason)})`}`;
}

function jevLine(jev: JevEvidence): string {
	if (jev.state === "unavailable") return `jev: unavailable (${jev.reason})`;
	if (jev.state === "dry-run") {
		const tooLarge = jev.packets.filter((p) => p.truncated).length;
		return `jev dry run: ${jev.packets.length - tooLarge} packets would be sent to ${jev.model} (nothing sent), ${jev.notAsked} not asked (cap), ${tooLarge} not sent (too large)`;
	}
	const tally = { supports: 0, contradicts: 0, uncertain: 0 };
	let tooLarge = 0;
	// A verdict with a reason was never put to the model; only the rest count as its uncertainty.
	for (const v of jev.verdicts)
		if (v.reason === undefined) tally[v.verdict] += 1;
		else tooLarge += 1;
	return `jev ${jev.model} (advisory, uncalibrated, ${jev.state}): ${tally.supports} supports, ${tally.contradicts} contradicts, ${tally.uncertain} uncertain, ${jev.notAsked} not asked (cap), ${tooLarge} not sent (too large), ${spend(jev.usage, jev.elapsedMs)}${jev.reason === undefined ? "" : ` (${jev.reason})`}`;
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
			lines.push(`HAIKU ${f.path}:${f.line} ${f.category}: ${clean(f.explanation)}`);
	if (result.priorityBasis === "uniform")
		lines.push("priority: uniform (no history evidence in the report)");
	return `${lines.join("\n")}\n`;
}

function evidenceMarkdown(result: ReviewResult): string[] {
	const out: string[] = [];
	if (result.ruff !== null) out.push("", `Evidence: ${ruffLine(result.ruff)}.`);
	if (result.jev !== null) out.push("", `Evidence: ${jevLine(result.jev)}.`);
	if (result.haiku === null) return out;
	out.push("", `Evidence: ${haikuLine(result.haiku)}.`);
	if (result.haiku.state === "complete" || result.haiku.state === "incomplete")
		for (const f of result.haiku.findings)
			out.push(
				`- \`${f.path}:${f.line}\` ${f.category}: ${clean(f.explanation).replaceAll("|", "\\|")}`,
			);
	return out;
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
	out.push(...evidenceMarkdown(result));
	return `${out.join("\n")}\n`;
}
