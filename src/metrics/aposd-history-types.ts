/** The Git history snapshot the APOSD history evidence consumes (read by the audit, never by the metrics). */

export interface HistoryCommit {
	sha: string;
	/** Paths (relative to the audited root) the commit touched, after renames. */
	files: string[];
	/** Paths the commit created; their first appearance is not co-change. */
	added: string[];
}

export interface AposdHistory {
	state: "available" | "incomplete" | "unavailable";
	reason?: string;
	head: string | null;
	/** Non-merge, non-bot commits in the window, newest first. */
	commits: HistoryCommit[];
	windowDays: number;
}
