/**
 * Pairing of a commit's findings of one kind across its parent and child versions (research only):
 * the same place, the same unit elsewhere, or the same structure under new names, one to one.
 */

import { callSites } from "./commit-fix-defs.ts";
import type { FindingKind, KindFinding, SideFacts } from "./commit-fix-facts.ts";
import { MERGE_SHARE, normalise } from "./survival-text.ts";

export const nameOf = (owner: string): string =>
	(owner.split("/").pop() ?? owner).replace(/^(?:class|function):/, "").replace(/#.*$/, "");

function lines(text: string, f: KindFinding): string[] {
	return text.split("\n").slice(f.line - 1, f.endLine);
}

/** The body of a finding with its own name masked, so a pure rename compares equal. */
function masked(text: string, f: KindFinding): Set<string> {
	const name = nameOf(f.owner);
	const body = normalise(lines(text, f));
	if (f.owner.startsWith("handler:") || name === "") return new Set(body);
	const pattern = new RegExp(`\\b${name.replace(/[^\w]/g, "")}\\b`, "g");
	return new Set(body.map((line) => line.replace(pattern, "$NAME")));
}

function shares(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	if (a.size === 0) return false;
	let hit = 0;
	for (const line of a) if (b.has(line)) hit++;
	return hit / a.size >= MERGE_SHARE;
}

const keyOf = (path: string, owner: string): string => `${path}\0${owner}`;

export interface Pairing {
	survived: Array<[KindFinding, KindFinding]>;
	moved: KindFinding[];
	gone: KindFinding[];
	added: KindFinding[];
}

/** Pair parent and child findings of one kind: same place, then same unit elsewhere, then renamed. */
export function pair(
	parent: SideFacts,
	child: SideFacts,
	kind: FindingKind,
	renames: ReadonlyMap<string, string>,
): Pairing {
	const before = parent.findings.filter((f) => f.kind === kind);
	const pool = new Map(
		child.findings.filter((f) => f.kind === kind).map((f) => [keyOf(f.path, f.owner), f]),
	);
	const survived: Array<[KindFinding, KindFinding]> = [];
	const rest: KindFinding[] = [];
	for (const p of before) {
		const key = keyOf(renames.get(p.path) ?? p.path, p.owner);
		const c = pool.get(key);
		if (c === undefined) rest.push(p);
		else {
			survived.push([p, c]);
			pool.delete(key);
		}
	}
	const moved: KindFinding[] = [];
	const gone: KindFinding[] = [];
	const links = assign(rest, pool, parent, child, renames);
	for (const p of rest) {
		const link = links.get(p);
		if (link === undefined) gone.push(p);
		else {
			pool.delete(keyOf(link.c.path, link.c.owner));
			if (link.how === "moved") moved.push(p);
			else survived.push([p, link.c]);
		}
	}
	return { survived, moved, gone, added: [...pool.values()] };
}

/** Whether the callers of `p` now call `c` from the same places (a rename that kept its callers). */
function callersFollow(
	p: KindFinding,
	c: KindFinding,
	parent: SideFacts,
	child: SideFacts,
	renames: ReadonlyMap<string, string>,
): boolean {
	const [from, to] = [p.defs[0], c.defs[0]];
	if (from === undefined || to === undefined) return false;
	const sites = callSites(parent.tree, from);
	const now = callSites(child.tree, to);
	return (
		sites.length > 0 &&
		sites.every((s) =>
			now.some(
				(n) =>
					n.path === (renames.get(s.path) ?? s.path) &&
					n.region?.name === s.region?.name &&
					n.region?.cls === s.region?.cls,
			),
		)
	);
}

interface Link {
	c: KindFinding;
	/** `moved`: the same unit elsewhere (or renamed, by body); `same`: the same structure in place. */
	how: "moved" | "same";
}

/** How a child finding relates to a parent one: a twin (moved), the same structure, or not at all. */
function linkKind(
	p: KindFinding,
	c: KindFinding,
	mine: ReadonlySet<string>,
	child: SideFacts,
	renames: ReadonlyMap<string, string>,
): Link["how"] | null {
	if (c.owner === p.owner || shares(mine, masked(child.tree.get(c.path) ?? "", c))) return "moved";
	const home = renames.get(p.path) ?? p.path;
	return p.shape !== null && c.path === home && c.shape === p.shape ? "same" : null;
}

/**
 * Link each unmatched parent finding to at most one child finding. A link is a twin (same owner
 * elsewhere, or the same body with its own name masked: `moved`) or the parent's own structure
 * under new callee names (same file, class, receiver, forwarded parameters, arity and size:
 * `same`; renaming what a finding calls does not change what it forwards, so it persists). The
 * assignment is one to one and deterministic, best link first: the same owner, then callers that
 * follow the rename, then the nearest position, then names. So exact renames are resolved before
 * shapes, and dead forwarders cannot borrow an unrelated renamed forwarder as their survivor.
 */
function assign(
	left: readonly KindFinding[],
	pool: ReadonlyMap<string, KindFinding>,
	parent: SideFacts,
	child: SideFacts,
	renames: ReadonlyMap<string, string>,
): Map<KindFinding, Link> {
	const options = left.flatMap((p) => {
		const mine = masked(parent.tree.get(p.path) ?? "", p);
		return [...pool.values()].flatMap((c) => {
			const how = linkKind(p, c, mine, child, renames);
			if (how === null) return [];
			const follows = callersFollow(p, c, parent, child, renames) ? 0 : 1;
			const exact = c.owner === p.owner ? 0 : 1;
			return [{ p, c, how, rank: [exact, follows, Math.abs(p.line - c.line)] as const }];
		});
	});
	options.sort(
		(a, b) =>
			a.rank[0] - b.rank[0] ||
			a.rank[1] - b.rank[1] ||
			a.rank[2] - b.rank[2] ||
			a.p.line - b.p.line ||
			a.p.owner.localeCompare(b.p.owner) ||
			a.c.owner.localeCompare(b.c.owner),
	);
	const out = new Map<KindFinding, Link>();
	const taken = new Set<KindFinding>();
	for (const o of options) {
		if (out.has(o.p) || taken.has(o.c)) continue;
		out.set(o.p, { c: o.c, how: o.how });
		taken.add(o.c);
	}
	return out;
}
