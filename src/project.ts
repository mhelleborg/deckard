/** Where a session runs, for grouping: worktrees count as their repository. */
export type ProjectInfo = { project: string; worktree?: string };

/** <repo>/.claude/worktrees/<name>, <repo>/.worktrees/<name>, <repo>/worktrees/<name> */
const WORKTREE = /^(.*?)[\\/]+(?:\.claude[\\/]+worktrees|\.worktrees|worktrees)[\\/]+([^\\/]+)/i;
/** The Claude desktop app's worktrees: ~/.claude-worktrees/<repo>/<name> */
const APP_WORKTREE = /[\\/]\.claude-worktrees[\\/]+([^\\/]+)[\\/]+([^\\/]+)/i;

export function projectOf(cwd: string | undefined): ProjectInfo {
	if (!cwd) return { project: "unknown" };
	const app = APP_WORKTREE.exec(cwd);
	if (app) return { project: app[1], worktree: app[2] };
	const m = WORKTREE.exec(cwd);
	if (m) return { project: basename(m[1]) || m[1], worktree: m[2] };
	return { project: basename(cwd) || cwd };
}

/** True for a worktree folder (see projectOf): not a project of its own. */
export function isWorktreePath(p: string): boolean {
	return APP_WORKTREE.test(p) || WORKTREE.test(p);
}

export function basename(p: string): string {
	return p.split(/[\\/]+/).filter(Boolean).at(-1) ?? "";
}
