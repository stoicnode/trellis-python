/** Exception-handling density, repeated handlers and the exception-class census. */
import { createHash } from "node:crypto";
import type { Finding } from "../contract/index.ts";
import type { HandlerFact } from "../python/aposd-fact-types.ts";
import { APOSD_THRESHOLDS, type AposdFile, baseFacts } from "./aposd-types.ts";

function digest(value: string): string {
	return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

/** Caught-type group key: whitespace and parentheses removed, members sorted, so tuple order is irrelevant. */
function typeKey(exceptionType: string | null): string {
	if (exceptionType === null) return "";
	return exceptionType
		.replace(/[\s()]/g, "")
		.split(",")
		.filter((part) => part !== "")
		.sort()
		.join(",");
}

const CATCH_ALL = new Set(["Exception", "BaseException"]);

/** A bare `except:` or any member of the caught type being `Exception` / `BaseException`. */
function isBroad(type: string | null): boolean {
	if (type === null) return true;
	return typeKey(type)
		.split(",")
		.some((part) => CATCH_ALL.has(part.split(".").at(-1) ?? part));
}

/** Broad handler that neither raises, calls anything nor uses the bound exception. */
function isSilentBroad(handler: HandlerFact): boolean {
	return (
		isBroad(handler.exceptionType) &&
		!handler.reraises &&
		handler.calls === 0 &&
		!handler.bodyKey.split(" ").includes("$e")
	);
}

export function densityFinding(file: AposdFile): Finding | null {
	const tries = file.facts.tries;
	const sloc = file.file.executableLines.code;
	const first = tries[0];
	const last = tries.at(-1);
	if (first === undefined || last === undefined || sloc === 0) return null;
	const silent = tries.flatMap((attempt) => attempt.handlers).filter(isSilentBroad);
	if (silent.length < APOSD_THRESHOLDS.silentBroadHandlers) return null;
	const rate = (tries.length / sloc) * 100;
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
		summary: `${silent.length} broad except handlers swallow errors silently (no raise, no call) among ${tries.length} try blocks; handle them, narrow the type or define the error out of existence`,
		facts: {
			...baseFacts(file),
			ownerKey: "module",
			identityState: "identified",
			identityReason: null,
			tryBlocks: tries.length,
			executableSloc: sloc,
			triesPer100Sloc: Math.round(rate * 100) / 100,
			silentBroadHandlers: silent.length,
			minSilentBroadHandlers: APOSD_THRESHOLDS.silentBroadHandlers,
			members: silent.map((handler) => ({
				startLine: handler.range.start.line,
				endLine: handler.range.end.line,
			})),
		},
	};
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
