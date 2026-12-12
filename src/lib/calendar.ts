import { segmentEnd, type SegmentMode, type SessionLog } from './session';

// Work and break time placed on the calendar, for the Day, Week and Month views

const HOUR = 3600 * 1000;

export interface Piece {
	mode: SegmentMode;
	from: number;
	to: number;
}

export interface DayData {
	start: number;
	pieces: Piece[];
	work: number;
	break: number;
	sessions: SessionLog[];
}

export function startOfDay(ms: number): number {
	const d = new Date(ms);
	d.setHours(0, 0, 0, 0);
	return d.getTime();
}

export function addDays(ms: number, days: number): number {
	const d = new Date(ms);
	d.setDate(d.getDate() + days);
	return d.getTime();
}

// Weeks start on Sunday, as in the macOS calendar
export function startOfWeek(ms: number): number {
	const d = new Date(startOfDay(ms));
	return addDays(d.getTime(), -d.getDay());
}

export function startOfMonth(ms: number): number {
	const d = new Date(startOfDay(ms));
	d.setDate(1);
	return d.getTime();
}

export function addMonths(ms: number, months: number): number {
	const d = new Date(startOfMonth(ms));
	d.setMonth(d.getMonth() + months);
	return d.getTime();
}

// The hour `hour` (0 to 24) on the day starting at `dayStart`
export function hourOf(dayStart: number, hour: number): number {
	const d = new Date(dayStart);
	d.setHours(hour, 0, 0, 0);
	return hour >= 24 ? addDays(dayStart, 1) : d.getTime();
}

export function dayData(logs: SessionLog[], dayStart: number): DayData {
	const dayEnd = addDays(dayStart, 1);
	const data: DayData = { start: dayStart, pieces: [], work: 0, break: 0, sessions: [] };
	for (const log of logs) {
		let touched = false;
		for (const seg of log.segments) {
			const from = Math.max(seg.start, dayStart);
			const to = Math.min(segmentEnd(seg), dayEnd);
			if (to <= from) continue;
			touched = true;
			data.pieces.push({ mode: seg.mode, from, to });
			data[seg.mode] += (to - from) / 1000;
		}
		if (touched) data.sessions.push(log);
	}
	return data;
}

// Strips run from 8 AM to midnight, starting earlier if any of these days need it
export function firstHour(days: DayData[]): number {
	let hour = 8;
	for (const day of days) {
		for (const piece of day.pieces) {
			hour = Math.min(hour, Math.floor((piece.from - day.start) / HOUR));
		}
	}
	return Math.max(0, hour);
}
