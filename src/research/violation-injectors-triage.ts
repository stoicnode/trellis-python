/**
 * Two mid-band injectors for the model harness (research only; nothing here feeds `trellis audit`
 * or scoring). Unlike the injectors in violation-injectors.ts, which sit at the flag thresholds,
 * these aim at the bands triage routes to a model:
 *
 * - blanket handlers: wrap two function bodies in `try/except Exception: return None` (the N1/N2
 *   exception-density bands);
 * - two-method facade: append a class forwarding two public methods of an existing class (M2).
 *
 * Each returns the injected source plus the unit that was changed and the unit it came from, so a
 * harness can pair the clean and the injected version. Behaviour preservation is NOT claimed.
 */
import { headerEnd } from "./injection-eligibility.ts";
import {
	type Injection,
	indentOf,
	injectFacade,
	parse,
	seededOrder,
} from "./violation-injectors.ts";

export interface TriageInjection extends Injection {
	/** The scored unit after injection: the module, or the appended facade class. */
	unit: { type: "module" | "class"; name: string };
	/** The unit it is paired with in the unmodified source. */
	clean: { type: "module" | "class"; name: string };
}

export const TRIAGE_INJECTION_KINDS = ["blanket-handlers", "two-method-facade"] as const;
export type TriageInjectionKind = (typeof TRIAGE_INJECTION_KINDS)[number];

const BLANKET_FUNCTIONS = 2;
const SKIP_BODY = /"""|'''|\byield\b|\btry\s*:|\bawait\b/;

/** Wrap the body of the function at `start` (0-based def line) to `last` (0-based) in a blanket handler. */
function wrapBody(lines: readonly string[], start: number, last: number): string[] | null {
	const header = headerEnd(lines, start);
	if (header === null || header >= last) return null;
	const body = lines.slice(header + 1, last + 1);
	const first = body.find((line) => line.trim() !== "");
	if (first === undefined || SKIP_BODY.test(body.join("\n"))) return null;
	const indent = indentOf(first);
	if (indent.length <= indentOf(lines[start] ?? "").length) return null;
	return [
		`${indent}try:`,
		...body.map((line) => (line.trim() === "" ? line : `    ${line}`)),
		`${indent}except Exception:`,
		`${indent}    return None`,
	];
}

/** `blanket-handlers`: two (seeded) function bodies wrapped in `except Exception: return None`. */
export function injectBlanketHandlers(source: string, seed: string): TriageInjection | null {
	const parsed = parse(source);
	if (parsed === null) return null;
	const sites = seededOrder(
		parsed.callables.filter((fn) => fn.parentCallable === null && !fn.isAsync && !fn.stub),
		seed,
		"blanket-handlers",
		(fn) => fn.ownerKey,
	).flatMap((fn) => {
		const start = fn.range.start.line - 1;
		const wrapped = wrapBody(parsed.lines, start, fn.range.end.line - 1);
		return wrapped === null ? [] : [{ start, end: fn.range.end.line - 1, wrapped }];
	});
	const chosen = sites.slice(0, BLANKET_FUNCTIONS).sort((a, b) => b.start - a.start);
	if (chosen.length < BLANKET_FUNCTIONS) return null;
	const lines = [...parsed.lines];
	for (const site of chosen) {
		const header = headerEnd(lines, site.start) ?? site.start;
		lines.splice(header + 1, site.end - header, ...site.wrapped);
	}
	const out = lines.join("\n");
	if (parse(out) === null) return null;
	const first = chosen.at(-1);
	return {
		source: out,
		kind: "aposd.exception-density",
		line: (first?.start ?? 0) + 1,
		endLine: lines.length,
		unit: { type: "module", name: "module" },
		clean: { type: "module", name: "module" },
	};
}

/** `two-method-facade`: a facade class forwarding two public methods of a class with at least two. */
export function injectTwoMethodFacade(source: string, seed: string): TriageInjection | null {
	const out = injectFacade(source, seed, 2, 2, "aposd.shallow-module");
	if (out === null) return null;
	const added = parse(out.source)?.classes.find((c) => c.range.start.line === out.line);
	const name = added?.name;
	if (name === undefined) return null;
	return {
		...out,
		unit: { type: "class", name },
		clean: { type: "class", name: name.replace(/Facade$/, "") },
	};
}

export const TRIAGE_INJECTORS: Record<
	TriageInjectionKind,
	(source: string, seed: string) => TriageInjection | null
> = {
	"blanket-handlers": injectBlanketHandlers,
	"two-method-facade": injectTwoMethodFacade,
};
