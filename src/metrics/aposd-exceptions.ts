/** Exception-handling density, repeated handlers and the exception-class census. */
import { createHash } from "node:crypto";
import type { Finding } from "../contract/index.ts";
import { APOSD_THRESHOLDS, type AposdFile, baseFacts } from "./aposd-types.ts";

function digest(value: string): string {
	return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

export function densityFinding(file: AposdFile): Finding | null {
	const tries = file.facts.tries;
	const sloc = file.file.executableLines.code;
	const first = tries[0];
	const last = tries.at(-1);
	if (first === undefined || last === undefined || sloc === 0) return null;
	const rate = (tries.length / sloc) * 100;
	if (tries.length < APOSD_THRESHOLDS.tryMinCount || rate < APOSD_THRESHOLDS.triesPer100Sloc)
		return null;
	return {
		kind: "aposd.exception-density",
		path: file.file.path,
		range: {
			start: first.range.start,
			end: tries.reduce(
				(end, t) => (t.range.end.line > end.line ? t.range.end : end),
				last.range.end,
			),
		},
		summary: `${tries.length} try blocks in ${sloc} executable lines (${rate.toFixed(1)} per 100); consider defining the errors out of existence`,
		facts: {
			...baseFacts(file),
			ownerKey: "module",
			identityState: "identified",
			identityReason: null,
			tryBlocks: tries.length,
			executableSloc: sloc,
			triesPer100Sloc: Math.round(rate * 100) / 100,
			minTries: APOSD_THRESHOLDS.tryMinCount,
			minTriesPer100Sloc: APOSD_THRESHOLDS.triesPer100Sloc,
		},
	};
}

export function repeatedHandlerFindings(file: AposdFile): Finding[] {
	const groups = new Map<string, { range: Finding["range"]; callable: number }[]>();
	for (const attempt of file.facts.tries)
		for (const handler of attempt.handlers) {
			if (handler.callable === null || (handler.calls === 0 && handler.statements < 2)) continue;
			const members = groups.get(handler.bodyKey) ?? [];
			members.push({ range: handler.range, callable: handler.callable });
			groups.set(handler.bodyKey, members);
		}
	const findings: Finding[] = [];
	for (const [key, members] of groups) {
		const functions = new Set(members.map((member) => member.callable));
		const first = members[0];
		if (first === undefined || functions.size < APOSD_THRESHOLDS.repeatedHandlerFunctions) continue;
		findings.push({
			kind: "aposd.repeated-handler",
			path: file.file.path,
			range: first.range,
			summary: `the same except body appears in ${functions.size} functions; aggregate the handling in one place`,
			facts: {
				...baseFacts(file),
				ownerKey: `handler:${digest(key)}`,
				identityState: "identified",
				identityReason: null,
				functions: functions.size,
				members: members.map((member) => ({
					startLine: member.range.start.line,
					endLine: member.range.end.line,
				})),
				minFunctions: APOSD_THRESHOLDS.repeatedHandlerFunctions,
			},
		});
	}
	return findings;
}

const EXCEPTION_BASE = /(?:^|\.)[A-Za-z0-9_]*(?:Error|Exception|Warning)$/;

export interface ExceptionCensus {
	classes: number;
	uncaught: number;
}

function exceptionalNames(files: readonly AposdFile[]): Set<string> {
	const classes = files.flatMap((file) => file.facts.classes);
	const names = new Set<string>();
	for (let changed = true; changed; ) {
		changed = false;
		for (const cls of classes) {
			const derived = cls.bases.some((base) => EXCEPTION_BASE.test(base) || names.has(base));
			if (derived && !names.has(cls.name)) {
				names.add(cls.name);
				changed = true;
			}
		}
	}
	return names;
}

function caughtNames(files: readonly AposdFile[]): Set<string> {
	const caught = new Set<string>();
	const handlers = files.flatMap((file) => file.facts.tries.flatMap((attempt) => attempt.handlers));
	for (const handler of handlers)
		for (const part of (handler.exceptionType ?? "").split(/[^A-Za-z0-9_.]+/))
			if (part !== "") caught.add(part.split(".").at(-1) ?? part);
	return caught;
}

/** Custom exception classes (by base-name heuristic, transitive over local classes) never named in an except clause. */
export function exceptionCensus(files: readonly AposdFile[]): ExceptionCensus {
	const names = exceptionalNames(files);
	const caught = caughtNames(files);
	return { classes: names.size, uncaught: [...names].filter((name) => !caught.has(name)).length };
}
