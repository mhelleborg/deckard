/** Where a session runs, for grouping: worktrees count as their repository. */
export type ProjectInfo = { project: string; worktree?: string };

const WORKTREE = /^(.*?)[\\/]+(?:\.claude[\\/]+worktrees|\.worktrees|worktrees)[\\/]+([^\\/]+)/i;

export function projectOf(cwd: string | undefined): ProjectInfo {
	if (!cwd) return { project: "unknown" };
	const m = WORKTREE.exec(cwd);
	if (m) return { project: basename(m[1]) || m[1], worktree: m[2] };
	return { project: basename(cwd) || cwd };
}

function basename(p: string): string {
	return p.split(/[\\/]+/).filter(Boolean).at(-1) ?? "";
}
