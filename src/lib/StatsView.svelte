<script lang="ts">
  import TimeStrip from './TimeStrip.svelte';
  import DayGraph from './DayGraph.svelte';
  import DaySessions from './DaySessions.svelte';
  import { addDays, addMonths, dayData, firstHour, hourOf, startOfDay, startOfMonth, startOfWeek, type DayData } from './calendar';
  import type { SessionLog } from './session';
  import { formatDuration, formatPercent } from './utils';

  // Day: the whole day on one balance graph, with its sessions listed below.
  // Week: a row per day with its work and breaks by time of day.
  // Month: a calendar with the same strip in miniature. Tapping a day opens it.
  type Range = 'day' | 'week' | 'month';
  let { logs, range = $bindable('week'), anchor = $bindable(Date.now()), onopenday, onrange, onopen, ondelete }: {
    logs: SessionLog[];
    range?: Range;
    anchor?: number;
    onopenday: (dayStart: number) => void;
    // The range was picked with the D / W / M buttons
    onrange?: (range: Range) => void;
    onopen: (log: SessionLog) => void;
    ondelete: (log: SessionLog) => void;
  } = $props();

  const today = startOfDay(Date.now());
  const ranges: { id: Range; name: string }[] = [
    { id: 'day', name: 'Day' },
    { id: 'week', name: 'Week' },
    { id: 'month', name: 'Month' }
  ];

  let periodStart = $derived(range === 'day' ? startOfDay(anchor) : range === 'week' ? startOfWeek(anchor) : startOfMonth(anchor));
  let periodEnd = $derived(range === 'day' ? addDays(periodStart, 1) : range === 'week' ? addDays(periodStart, 7) : addMonths(periodStart, 1));
  // The session hovered in the Day list or graph
  let highlight = $state<string | null>(null);

  let days = $derived.by(() => {
    const list: DayData[] = [];
    for (let d = periodStart; d < periodEnd; d = addDays(d, 1)) list.push(dayData(logs, d));
    return list;
  });

  let totals = $derived(days.reduce((t, d) => ({ work: t.work + d.work, break: t.break + d.break }), { work: 0, break: 0 }));
  let startHour = $derived(firstHour(days));
  let hourMarks = $derived([startHour, ...[8, 12, 16, 20].filter((h) => h >= startHour + 3)]);

  // Blank cells before the 1st so the month lines up under its weekdays
  let leadingBlanks = $derived(range === 'month' ? new Date(periodStart).getDay() : 0);
  const weekdays = Array.from({ length: 7 }, (_, i) =>
    new Date(2026, 0, 4 + i).toLocaleDateString([], { weekday: 'narrow' })
  );

  let label = $derived.by(() => {
    if (range === 'month') return new Date(periodStart).toLocaleDateString([], { month: 'long', year: 'numeric' });
    if (range === 'day') {
      const d = new Date(periodStart);
      const thisYear = d.getFullYear() === new Date().getFullYear();
      return d.toLocaleDateString([], thisYear ? { weekday: 'short', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
    }
    const last = addDays(periodStart, 6);
    const a = new Date(periodStart);
    const b = new Date(last);
    const startText = a.toLocaleDateString([], { month: 'short', day: 'numeric' });
    const endText = a.getMonth() === b.getMonth() ? b.getDate() : b.toLocaleDateString([], { month: 'short', day: 'numeric' });
    return `${startText} – ${endText}`;
  });

  let isCurrent = $derived(today >= periodStart && today < periodEnd);

  // Month and year picker
  let pickerOpen = $state(false);
  let pickerYear = $state(new Date().getFullYear());
  const thisYear = new Date().getFullYear();
  const monthNames = Array.from({ length: 12 }, (_, m) => new Date(2026, m, 1).toLocaleDateString([], { month: 'short' }));

  function openPicker() {
    pickerYear = new Date(periodStart).getFullYear();
    pickerOpen = !pickerOpen;
  }

  function pickMonth(m: number) {
    anchor = new Date(pickerYear, m, 1).getTime();
    pickerOpen = false;
  }

  function step(direction: number) {
    anchor = range === 'day' ? addDays(periodStart, direction) : range === 'week' ? addDays(periodStart, 7 * direction) : addMonths(periodStart, direction);
    highlight = null;
  }

  function hourLabel(h: number) {
    return new Date(2026, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' }).replace(':00', '').replace(/\s/g, '').toLowerCase();
  }
</script>

<svelte:window
  onclick={(e) => { if (!(e.target as HTMLElement).closest('.picker-anchor')) pickerOpen = false; }}
  onkeydown={(e) => { if (e.key === 'Escape') pickerOpen = false; }}
/>

<section class="stats-view">
  <div class="toolbar">
    <div class="segmented" role="group" aria-label="Range">
      <!-- Only the selected range is spelled out: Day | W | M -->
      {#each ranges as r}
        <button
          class:selected={range === r.id}
          onclick={() => { range = r.id; onrange?.(r.id); }}
          aria-label={r.name}
          title={range === r.id ? undefined : r.name}
        >{range === r.id ? r.name : r.name[0]}</button>
      {/each}
    </div>
    <div class="nav">
      <button class="arrow" onclick={() => step(-1)} aria-label="Previous {range}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6 L8.5 12 L14.5 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
      </button>
      {#if range === 'month'}
        <!-- Click the month to jump straight to any month and year -->
        <div class="picker-anchor">
          <button class="period period-btn" class:open={pickerOpen} onclick={openPicker} aria-expanded={pickerOpen}>{label}</button>
          {#if pickerOpen}
            <div class="picker" role="dialog" aria-label="Choose a month">
              <div class="picker-year">
                <button class="arrow" onclick={() => pickerYear--} aria-label="Previous year">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6 L8.5 12 L14.5 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
                </button>
                <span>{pickerYear}</span>
                <button class="arrow" onclick={() => pickerYear++} disabled={pickerYear >= thisYear} aria-label="Next year">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 6 L15.5 12 L9.5 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
                </button>
              </div>
              <div class="picker-months">
                {#each monthNames as name, m}
                  <button
                    class:selected={pickerYear === new Date(periodStart).getFullYear() && m === new Date(periodStart).getMonth()}
                    disabled={new Date(pickerYear, m, 1).getTime() > today}
                    onclick={() => pickMonth(m)}
                  >{name}</button>
                {/each}
              </div>
            </div>
          {/if}
        </div>
      {:else}
        <span class="period">{label}</span>
      {/if}
      <button class="arrow" onclick={() => step(1)} disabled={isCurrent} aria-label="Next {range}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 6 L15.5 12 L9.5 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
      </button>
    </div>
    <!-- Work over break, so long totals stay in their column and never push the date -->
    <div class="totals">
      <span class="totals-stack">
        <span title="Work"><span class="dot work"></span>{formatDuration(totals.work)}</span>
        <span title="Break"><span class="dot break"></span>{formatDuration(totals.break)}</span>
      </span>
      <span class="muted" title="Efficiency">{formatPercent(totals.work + totals.break > 0 ? totals.work / (totals.work + totals.break) : null)}</span>
    </div>
  </div>

  {#if range === 'day'}
    {@const day = days[0]}
    {#if day.sessions.length > 0}
      <DayGraph logs={day.sessions} dayStart={day.start} bind:highlight {onopen} />
    {/if}
    <DaySessions sessions={day.sessions} bind:highlight {onopen} {ondelete} />
  {:else if range === 'week'}
    <div class="week">
      <div class="week-row axis">
        <span></span>
        <div class="hours">
          {#each hourMarks as h}
            <span style="left: {((h - startHour) / (24 - startHour)) * 100}%">{hourLabel(h)}</span>
          {/each}
        </div>
        <span></span>
      </div>
      {#each days as day}
        <button
          class="week-row day"
          class:today={day.start === today}
          class:future={day.start > today}
          disabled={day.sessions.length === 0}
          onclick={() => onopenday(day.start)}
        >
          <span class="day-name">{new Date(day.start).toLocaleDateString([], { weekday: 'short' })} {new Date(day.start).getDate()}</span>
          <span class="strip"><TimeStrip pieces={day.pieces} from={hourOf(day.start, startHour)} to={hourOf(day.start, 24)} /></span>
          <span class="day-total">{day.work > 0 ? formatDuration(day.work) : ''}</span>
        </button>
      {/each}
    </div>
  {:else}
    <div class="month">
      {#each weekdays as w}
        <span class="weekday">{w}</span>
      {/each}
      {#each { length: leadingBlanks } as _}
        <span></span>
      {/each}
      {#each days as day}
        <button
          class="cell"
          class:today={day.start === today}
          class:future={day.start > today}
          disabled={day.sessions.length === 0}
          onclick={() => onopenday(day.start)}
        >
          <span class="cell-top">
            <span class="date">{new Date(day.start).getDate()}</span>
            <span class="cell-total">{day.work > 0 ? formatDuration(day.work) : ''}</span>
          </span>
          <span class="mini"><TimeStrip pieces={day.pieces} from={hourOf(day.start, startHour)} to={hourOf(day.start, 24)} /></span>
        </button>
      {/each}
    </div>
  {/if}
</section>

<style>
  .stats-view {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .toolbar {
    display: grid;
    /* Equal side columns keep the date centered whatever is beside it (minmax
       stops wide totals from growing their column), and the date's fixed width
       keeps the arrows still */
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    align-items: center;
    gap: 10px;
    min-height: 30px;
  }

  .segmented {
    display: flex;
    border: 1px solid var(--line);
    border-radius: 7px;
    overflow: hidden;
  }

  .segmented button {
    min-width: 26px;
    padding: 2px 8px;
    font-size: 0.74rem;
    transition: background 0.15s ease, color 0.15s ease;
  }

  .segmented button:hover { background: var(--hover); }
  .segmented button.selected { background: var(--fg); color: var(--bg); }

  .nav {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .segmented { justify-self: start; }
  .totals { justify-self: end; }

  /* One width for every range, with room for the longest month name, so the
     arrows sit in the same place on Day, Week and Month */
  .period {
    display: block;
    width: 124px;
    overflow: hidden;
    text-align: center;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: 0.82rem;
    font-style: italic;
  }

  .arrow {
    width: 20px;
    height: 20px;
    padding: 2px;
    border-radius: 5px;
    color: var(--muted);
  }

  .period-btn {
    padding: 2px 0;
    border-radius: 5px;
    transition: background 0.15s ease;
  }

  .period-btn:hover,
  .period-btn.open { background: var(--hover); }

  .picker-anchor { position: relative; }

  .picker {
    position: absolute;
    top: calc(100% + 4px);
    left: 50%;
    transform: translateX(-50%);
    z-index: 5;
    width: 180px;
    padding: 6px;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 10px;
    box-shadow: 0 10px 24px rgba(0, 0, 0, 0.25);
  }

  .picker-year {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 4px;
    font-size: 0.82rem;
    font-variant-numeric: lining-nums tabular-nums;
  }

  .picker-months {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 2px;
  }

  .picker-months button {
    padding: 4px 0;
    font-size: 0.76rem;
    border-radius: 5px;
  }

  .picker-months button:hover:not(:disabled) { background: var(--hover); }
  .picker-months button.selected { background: var(--fg); color: var(--bg); }
  .picker-months button:disabled { opacity: 0.3; cursor: default; }

  .arrow:hover:not(:disabled) { color: var(--fg); background: var(--hover); }
  .arrow:disabled { opacity: 0.3; cursor: default; }
  .arrow svg { width: 100%; height: 100%; display: block; }

  .totals {
    display: flex;
    align-items: center;
    gap: 8px;
    white-space: nowrap;
    font-size: 0.7rem;
    font-variant-numeric: lining-nums tabular-nums;
  }

  .totals-stack {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    line-height: 1.25;
  }

  .muted { color: var(--muted); }

  .dot {
    display: inline-block;
    width: 6px;
    height: 6px;
    margin-right: 4px;
    border-radius: 50%;
    vertical-align: 1px;
  }

  .dot.work { background: var(--work); }
  .dot.break { background: var(--rest); }

  /* Week */
  .week {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .week-row {
    display: grid;
    grid-template-columns: 46px 1fr 50px;
    align-items: center;
    gap: 8px;
    width: 100%;
    text-align: left;
  }

  .week-row.axis { height: 12px; }

  .hours {
    position: relative;
    height: 100%;
  }

  .hours span {
    position: absolute;
    top: 0;
    font-size: 0.6rem;
    color: var(--muted);
    transform: translateX(-2px);
  }

  .week-row.day {
    padding: 3px 4px;
    margin: 0 -4px;
    width: calc(100% + 8px);
    border-radius: 6px;
    transition: background 0.15s ease;
  }

  .week-row.day:hover:not(:disabled) { background: var(--hover); }
  .week-row.day:disabled { cursor: default; }
  .week-row.future { opacity: 0.4; }

  .day-name {
    font-size: 0.76rem;
    color: var(--muted);
    white-space: nowrap;
  }

  .today .day-name,
  .today .date { color: var(--fg); font-style: italic; }

  .strip { height: 8px; }

  .day-total {
    font-size: 0.76rem;
    text-align: right;
    font-variant-numeric: lining-nums tabular-nums;
    white-space: nowrap;
  }

  /* Month */
  .month {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 3px;
  }

  .weekday {
    font-size: 0.6rem;
    text-align: center;
    color: var(--muted);
  }

  .cell {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 3px;
    height: 32px;
    padding: 3px 4px;
    border: 1px solid var(--line);
    border-radius: 5px;
    text-align: left;
    transition: background 0.15s ease, border-color 0.15s ease;
  }

  .cell:hover:not(:disabled) { background: var(--hover); border-color: var(--muted); }
  .cell:disabled { cursor: default; }
  .cell.today { border-color: var(--muted); }
  .cell.future { opacity: 0.4; }

  .cell-top {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 2px;
    font-variant-numeric: lining-nums tabular-nums;
  }

  .date {
    font-size: 0.62rem;
    color: var(--muted);
  }

  .cell-total {
    font-size: 0.6rem;
    white-space: nowrap;
    overflow: hidden;
  }

  .mini { height: 3px; }
</style>
