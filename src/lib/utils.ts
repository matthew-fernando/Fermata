/**
 * Formats a duration in seconds into MM:SS or H:MM:SS.
 * Always rounds down to the nearest whole second and prevents `-00:00`.
 */
export function formatTime(seconds: number): string {
	const absSeconds = Math.floor(Math.abs(seconds));
	
	// Only show negative sign if we actually have at least 1 second of debt to display
	const isNegative = seconds < 0 && absSeconds > 0;

	const hrs = Math.floor(absSeconds / 3600);
	const mins = Math.floor((absSeconds % 3600) / 60);
	const secs = absSeconds % 60;

	const pad = (n: number) => n.toString().padStart(2, '0');

	let formatted = `${pad(mins)}:${pad(secs)}`;
	if (hrs > 0) {
		formatted = `${hrs}:${formatted}`;
	}

	return isNegative ? `-${formatted}` : formatted;
}

/**
 * Formats a duration for stats: 45s, 12m, 1h 05m.
 */
export function formatDuration(seconds: number): string {
	const total = Math.max(0, Math.round(seconds));
	if (total < 60) return `${total}s`;
	const hrs = Math.floor(total / 3600);
	const mins = Math.floor((total % 3600) / 60);
	if (hrs === 0) return `${mins}m`;
	return `${hrs}h ${mins.toString().padStart(2, '0')}m`;
}

/**
 * Clock time such as 9:05 AM, in the user's locale.
 */
export function formatClock(ms: number): string {
	return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function formatPercent(fraction: number | null): string {
	return fraction === null ? '–' : `${Math.round(fraction * 100)}%`;
}
