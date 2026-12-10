<script lang="ts">
  import TimeStrip from './TimeStrip.svelte';
  import { addDays, dayData, startOfDay } from './calendar';
  import { sessionEnd, sessionStart, summarize, type SessionLog } from './session';
  import { formatClock, formatDuration, formatPercent } from './utils';

  // The sessions of one day; each opens its summary. Arrows step through days.
  let { logs, dayStart = $bindable(), onopen, ondelete }: {
    logs: SessionLog[];
    dayStart: number;
    onopen: (log: SessionLog) => void;
    ondelete: (log: SessionLog) => void;
  } = $props();

  const today = startOfDay(Date.now());

  let day = $derived(dayData(logs, dayStart));
  let title = $derived(new Date(dayStart).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }));
</script>

<section class="day">
  <div class="day-head">
    <!-- Arrows first, so they stay put while the date's length changes -->
    <div class="nav">
      <button class="arrow" onclick={() => dayStart = addDays(dayStart, -1)} aria-label="Previous day">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6 L8.5 12 L14.5 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
      </button>
      <button class="arrow" onclick={() => dayStart = addDays(dayStart, 1)} disabled={dayStart >= today} aria-label="Next day">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 6 L15.5 12 L9.5 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
      </button>
      <span class="title">{title}</span>
    </div>
    <span class="totals">
      <span><span class="dot work"></span>{formatDuration(day.work)}</span>
      <span><span class="dot break"></span>{formatDuration(day.break)}</span>
    </span>
  </div>

  {#each day.sessions as log (log.id)}
    {@const s = summarize(log)}
    <div class="session">
      <button class="open" onclick={() => onopen(log)}>
        <span class="time">{formatClock(sessionStart(log))} – {formatClock(sessionEnd(log))}</span>
        <span class="strip">
          <TimeStrip pieces={log.segments.map((seg) => ({ mode: seg.mode, from: seg.start, to: seg.start + seg.seconds * 1000 }))} from={sessionStart(log)} to={sessionEnd(log)} />
        </span>
        <span class="num">{formatDuration(s.work)}</span>
        <span class="num muted">{formatPercent(s.efficiency)}</span>
      </button>
      <button class="delete" onclick={() => ondelete(log)} aria-label="Delete this session" title="Delete Session">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5.5 7.5 H18.5 M10 7.5 V5.5 H14 V7.5 M7.5 7.5 L8.3 18.5 H15.7 L16.5 7.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
    </div>
  {:else}
    <p class="empty">No sessions this day.</p>
  {/each}
</section>

<style>
  .day {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .day-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 6px;
  }

  .nav {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .arrow {
    width: 20px;
    height: 20px;
    padding: 2px;
    border-radius: 5px;
    color: var(--muted);
  }

  .arrow:hover:not(:disabled) { color: var(--fg); background: var(--hover); }
  .arrow:disabled { opacity: 0.3; cursor: default; }
  .arrow svg,
  .delete svg { width: 100%; height: 100%; display: block; }

  .title { margin-left: 6px; font-size: 0.95rem; font-style: italic; }

  .totals {
    display: flex;
    gap: 9px;
    font-size: 0.74rem;
    font-variant-numeric: lining-nums tabular-nums;
  }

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

  .session {
    display: flex;
    align-items: center;
    gap: 4px;
    margin: 0 -6px;
    border-radius: 6px;
    transition: background 0.15s ease;
  }

  .session:hover { background: var(--hover); }

  .open {
    flex: 1;
    min-width: 0;
    display: grid;
    grid-template-columns: 124px 1fr 50px 32px;
    align-items: center;
    gap: 10px;
    padding: 6px 0 6px 6px;
    text-align: left;
  }

  .delete {
    flex-shrink: 0;
    width: 22px;
    height: 22px;
    margin-right: 4px;
    padding: 3px;
    border-radius: 5px;
    color: var(--muted);
    opacity: 0;
    transition: opacity 0.15s ease, color 0.15s ease;
  }

  .session:hover .delete,
  .delete:focus-visible { opacity: 1; }
  .delete:hover { color: var(--negative); }

  @media (hover: none) {
    .delete { opacity: 1; }
  }

  .time {
    font-size: 0.78rem;
    white-space: nowrap;
    font-variant-numeric: lining-nums tabular-nums;
  }

  .strip { height: 8px; }

  .num {
    font-size: 0.78rem;
    text-align: right;
    font-variant-numeric: lining-nums tabular-nums;
    white-space: nowrap;
  }

  .muted { color: var(--muted); }

  .empty {
    font-size: 0.8rem;
    font-style: italic;
    color: var(--muted);
  }
</style>
