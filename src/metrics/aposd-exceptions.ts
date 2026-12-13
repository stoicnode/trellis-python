/** Exception-handling density, repeated handlers and the exception-class census. */
import { createHash } from "node:crypto";
import type { Finding, Range } from "../contract/index.ts";
import type { HandlerFact } from "../python/aposd-fact-types.ts";
import {
	APOSD_THRESHOLDS,
	type AposdFile,
	baseFacts,
	CATCH_ALL,
	lastSegment,
} from "./aposd-types.ts";

function digest(value: string): string {
	return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

/** Caught-type group key: whitespace and parentheses removed, members sorted, so tuple order is irrelevant. */
export function typeKey(exceptionType: string | null): string {
	if (exceptionType === null) return "";
	return exceptionType
		.replace(/[\s()]/g, "")
		.split(",")
		.filter((part) => part !== "")
		.sort()
		.join(",");
}

/** A bare `except:` or any member of the caught type being `Exception` / `BaseException`. */
export function isBroad(type: string | null): boolean {
	if (type === null) return true;
	return typeKey(type)
		.split(",")
		.some((part) => CATCH_ALL.has(part.split(".").at(-1) ?? part));
}

/** The last-segment names a handler catches, empty for a bare `except:`. */
export const caughtNames = (handler: HandlerFact): string[] =>
	typeKey(handler.exceptionType)
		.split(",")
		.filter((part) => part !== "")
		.map(lastSegment);

/** A handler that neither raises, reads the exception, nor does anything but log. */
export const isDefault = (handler: HandlerFact): boolean =>
	!handler.reraises && !handler.usesBound && handler.nonLogCalls === 0;

/** Whole-function sites of blanket concealment: a silent broad handler or `suppress(Exception)`. */
export function blanketRanges(file: AposdFile): Range[] {
	const tries = file.facts.tries.filter(
		(attempt) => attempt.wholeFunction && attempt.handlers.some(isSilentBroad),
	);
	const suppressed = file.facts.suppresses.filter(
		(item) => item.wholeFunction && item.types.some((type) => CATCH_ALL.has(lastSegment(type))),
	);
	return [...tries, ...suppressed].map((item) => item.range);
}

/** Broad handler that neither raises, calls anything nor uses the bound exception. */
export function isSilentBroad(handler: HandlerFact): boolean {
	return (
		isBroad(handler.exceptionType) &&
		!handler.reraises &&
		handler.calls === 0 &&
		!handler.bodyKey.split(" ").includes("$e")
	);
}

interface HandlerMember {
	range: Finding["range"];
	callable: number;
	exceptionType: string | null;
}

/** Handlers grouped by caught type and body; helper-only and trivial handlers are skipped. */
function handlerGroups(file: AposdFile): Map<string, HandlerMember[]> {
	const groups = new Map<string, HandlerMember[]>();
	for (const handler of file.facts.tries.flatMap((attempt) => attempt.handlers)) {
		const trivial = handler.calls === 0 && handler.statements < 2;
		if (handler.callable === null || handler.delegates || trivial) continue;
		const key = `${typeKey(handler.exceptionType)}\0${handler.bodyKey}`;
		const members = groups.get(key) ?? [];
		members.push({
			range: handler.range,
			callable: handler.callable,
			exceptionType: handler.exceptionType,
		});
		groups.set(key, members);
	}
	return groups;
}

export function repeatedHandlerFindings(file: AposdFile): Finding[] {
	const groups = handlerGroups(file);
	const findings: Finding[] = [];
	for (const [key, members] of groups) {
		const functions = new Set(members.map((member) => member.callable));
		const first = members[0];
		if (first === undefined || functions.size < APOSD_THRESHOLDS.repeatedHandlerFunctions) continue;
		findings.push({
			kind: "aposd.repeated-handler",
			path: file.file.path,
			range: first.range,
			summary: `the same except ${first.exceptionType === null ? "" : `${first.exceptionType} `}body appears in ${functions.size} functions; aggregate the handling in one place`,
			facts: {
				...baseFacts(file),
				ownerKey: `handler:${digest(key)}`,
				identityState: "identified",
				identityReason: null,
				exceptionType: first.exceptionType,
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

export function exceptionalNames(files: readonly AposdFile[]): Set<string> {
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

function caughtInFiles(files: readonly AposdFile[]): Set<string> {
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
	const caught = caughtInFiles(files);
	return { classes: names.size, uncaught: [...names].filter((name) => !caught.has(name)).length };
}
