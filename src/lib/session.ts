// A session's history: what happened each second it was running, so it can be
// summarized, graphed and trimmed after it ends. Paused time is never recorded.

type SegmentMode = "work" | "break";

// A stretch of one mode without a pause. Times are wall clock milliseconds.
interface Segment {
	mode: SegmentMode;
	start: number;
	seconds: number;
	// Work ratio in effect (a change mid-session starts a new segment)
	ratio: number;
}

// A bonus break, placed by running (not paused) seconds since the session started
interface Bonus {
	at: number;
	amount: number;
}

interface SessionLog {
	id: string;
	// Balance carried in when the log started (0 except for a session already
	// running when this was added)
	startBalance: number;
	segments: Segment[];
	bonuses: Bonus[];
	activeSeconds: number;
	// Minutes the start was moved back with "Forgot to start your Fermata?"
	backdated?: number;
}

function newSession(startBalance: number): SessionLog {
	return {
		id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
		startBalance,
		segments: [],
		bonuses: [],
		activeSeconds: 0
	};
}

// Adds the second that ended at `now`. A gap (a pause) or a change of mode or
// ratio starts a new segment.
function recordSecond(log: SessionLog, mode: SegmentMode, ratio: number, now: number): void {
	const start = now - 1000;
	const last = log.segments[log.segments.length - 1];
	if (last && last.mode === mode && last.ratio === ratio && Math.abs(last.start + last.seconds * 1000 - start) < 1500) {
		last.seconds++;
	} else {
		log.segments.push({ mode, start, seconds: 1, ratio });
	}
	log.activeSeconds++;
}

function sessionStart(log: SessionLog): number {
	return log.segments[0]?.start ?? 0;
}

function segmentEnd(seg: Segment): number {
	return seg.start + seg.seconds * 1000;
}

function sessionEnd(log: SessionLog): number {
	const last = log.segments[log.segments.length - 1];
	return last ? segmentEnd(last) : 0;
}

interface SessionSummary {
	work: number;
	break: number;
	efficiency: number | null;
	finalBalance: number;
	longestFocus: number;
	bonuses: number;
	focusPeriods: number;
	breakPeriods: number;
}

// Runs of one mode, joining segments split only by a pause or a ratio change
function periods(log: SessionLog): { mode: SegmentMode; seconds: number }[] {
	const runs: { mode: SegmentMode; seconds: number }[] = [];
	for (const seg of log.segments) {
		const last = runs[runs.length - 1];
		if (last && last.mode === seg.mode) last.seconds += seg.seconds;
		else runs.push({ mode: seg.mode, seconds: seg.seconds });
	}
	return runs;
}

function summarize(log: SessionLog): SessionSummary {
	let work = 0;
	let rest = 0;
	let balance = log.startBalance;
	for (const seg of log.segments) {
		if (seg.mode === "work") {
			work += seg.seconds;
			balance += seg.seconds / seg.ratio;
		} else {
			rest += seg.seconds;
			balance -= seg.seconds;
		}
	}
	for (const bonus of log.bonuses) balance += bonus.amount;

	const runs = periods(log);
	const focus = runs.filter((r) => r.mode === "work");
	return {
		work,
		break: rest,
		efficiency: work + rest > 0 ? work / (work + rest) : null,
		finalBalance: balance,
		longestFocus: Math.max(0, ...focus.map((r) => r.seconds)),
		bonuses: log.bonuses.length,
		focusPeriods: focus.length,
		breakPeriods: runs.length - focus.length
	};
}

// Work time across sessions divided by their total running time
function averageEfficiency(logs: SessionLog[]): number | null {
	let work = 0;
	let total = 0;
	for (const log of logs) {
		const s = summarize(log);
		work += s.work;
		total += s.work + s.break;
	}
	return total > 0 ? work / total : null;
}

// Cuts everything after `at` running seconds. Time can only be removed.
function trimSession(log: SessionLog, at: number): SessionLog {
	const cut = Math.max(1, Math.min(log.activeSeconds, Math.round(at)));
	const segments: Segment[] = [];
	let elapsed = 0;
	for (const seg of log.segments) {
		if (elapsed >= cut) break;
		const seconds = Math.min(seg.seconds, cut - elapsed);
		segments.push({ ...seg, seconds });
		elapsed += seconds;
	}
	return {
		...log,
		segments,
		bonuses: log.bonuses.filter((b) => b.at <= cut),
		activeSeconds: elapsed
	};
}

// Points for the balance graph, x in running seconds. Each piece is one mode,
// and a bonus is its own vertical piece.
interface GraphPiece {
	kind: SegmentMode | "bonus";
	x0: number;
	x1: number;
	y0: number;
	y1: number;
}

function balancePieces(log: SessionLog): GraphPiece[] {
	const pieces: GraphPiece[] = [];
	const bonuses = [...log.bonuses].sort((a, b) => a.at - b.at);
	let bonusIndex = 0;
	let x = 0;
	let y = log.startBalance;

	const addBonuses = (upTo: number) => {
		while (bonusIndex < bonuses.length && bonuses[bonusIndex].at <= upTo) {
			const b = bonuses[bonusIndex++];
			pieces.push({ kind: "bonus", x0: b.at, x1: b.at, y0: y, y1: y + b.amount });
			y += b.amount;
		}
	};

	for (const seg of log.segments) {
		const rate = seg.mode === "work" ? 1 / seg.ratio : -1;
		const end = x + seg.seconds;
		// Split the segment wherever a bonus lands inside it
		while (bonusIndex < bonuses.length && bonuses[bonusIndex].at < end) {
			const at = Math.max(x, bonuses[bonusIndex].at);
			if (at > x) {
				pieces.push({ kind: seg.mode, x0: x, x1: at, y0: y, y1: y + (at - x) * rate });
				y += (at - x) * rate;
				x = at;
			}
			addBonuses(at);
		}
		pieces.push({ kind: seg.mode, x0: x, x1: end, y0: y, y1: y + (end - x) * rate });
		y += (end - x) * rate;
		x = end;
		addBonuses(x);
	}
	return pieces;
}

// The same balance line on the wall clock, for the Day graph: x is time of day,
// so a pause is a flat stretch between segments
interface TimelinePiece {
	kind: SegmentMode | "bonus" | "pause";
	t0: number;
	t1: number;
	y0: number;
	y1: number;
}

function balanceTimeline(log: SessionLog): TimelinePiece[] {
	const pieces: TimelinePiece[] = [];
	const bonuses = [...log.bonuses].sort((a, b) => a.at - b.at);
	let bonusIndex = 0;
	let run = 0;
	let y = log.startBalance;
	let lastEnd: number | null = null;

	const addBonuses = (upTo: number, t: number) => {
		while (bonusIndex < bonuses.length && bonuses[bonusIndex].at <= upTo) {
			const b = bonuses[bonusIndex++];
			pieces.push({ kind: "bonus", t0: t, t1: t, y0: y, y1: y + b.amount });
			y += b.amount;
		}
	};

	for (const seg of log.segments) {
		if (lastEnd !== null && seg.start > lastEnd) {
			pieces.push({ kind: "pause", t0: lastEnd, t1: seg.start, y0: y, y1: y });
		}
		const rate = seg.mode === "work" ? 1 / seg.ratio : -1;
		const segRun = run;
		const end = run + seg.seconds;
		const clock = (r: number) => seg.start + (r - segRun) * 1000;
		while (bonusIndex < bonuses.length && bonuses[bonusIndex].at < end) {
			const at = Math.max(run, bonuses[bonusIndex].at);
			if (at > run) {
				pieces.push({ kind: seg.mode, t0: clock(run), t1: clock(at), y0: y, y1: y + (at - run) * rate });
				y += (at - run) * rate;
				run = at;
			}
			addBonuses(at, clock(at));
		}
		pieces.push({ kind: seg.mode, t0: clock(run), t1: clock(end), y0: y, y1: y + (end - run) * rate });
		y += (end - run) * rate;
		run = end;
		lastEnd = segmentEnd(seg);
		addBonuses(run, lastEnd);
	}
	return pieces;
}

// Where the session was paused: after `at` running seconds, from `from` to `to` (ms)
interface Pause {
	at: number;
	from: number;
	to: number;
}

// Segments are split by pauses, ratio changes and mode changes; only a gap in
// the clock between them is a pause (the same 1.5 s slack recordSecond allows)
function sessionPauses(log: SessionLog): Pause[] {
	const pauses: Pause[] = [];
	let elapsed = 0;
	for (let i = 0; i < log.segments.length; i++) {
		const seg = log.segments[i];
		if (i > 0) {
			const prevEnd = segmentEnd(log.segments[i - 1]);
			if (seg.start - prevEnd >= 1500) pauses.push({ at: elapsed, from: prevEnd, to: seg.start });
		}
		elapsed += seg.seconds;
	}
	return pauses;
}

// Work or break at a number of running seconds in (the second ending then)
function modeAt(log: SessionLog, at: number): SegmentMode | null {
	let elapsed = 0;
	for (const seg of log.segments) {
		elapsed += seg.seconds;
		if (at <= elapsed) return seg.mode;
	}
	return log.segments[log.segments.length - 1]?.mode ?? null;
}

// Wall clock time at a number of running seconds into the session
function clockAt(log: SessionLog, at: number): number {
	let elapsed = 0;
	for (const seg of log.segments) {
		if (at <= elapsed + seg.seconds) return seg.start + (at - elapsed) * 1000;
		elapsed += seg.seconds;
	}
	return sessionEnd(log);
}

function sanitizeSession(value: unknown): SessionLog | null {
	const log = value as SessionLog | null;
	if (!log || typeof log !== "object" || !Array.isArray(log.segments) || !Array.isArray(log.bonuses)) return null;
	if (!Number.isFinite(log.startBalance)) log.startBalance = 0;
	log.activeSeconds = log.segments.reduce((sum, seg) => sum + seg.seconds, 0);
	return log;
}

export {
	newSession, recordSecond, sessionStart, sessionEnd, segmentEnd, summarize, averageEfficiency,
	trimSession, balancePieces, balanceTimeline, clockAt, sessionPauses, modeAt, sanitizeSession
};
export type { SegmentMode, Segment, Bonus, SessionLog, SessionSummary, GraphPiece, TimelinePiece, Pause };
