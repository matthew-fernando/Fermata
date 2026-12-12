<script lang="ts">
  import TimeStrip from './TimeStrip.svelte';
  import { sessionEnd, sessionStart, summarize, type SessionLog } from './session';
  import { formatClock, formatDuration, formatPercent } from './utils';

  // The sessions of one day, under the Day graph; each opens its summary.
  // Hovering a row highlights that session on the graph, and the other way round.
  let { sessions, highlight = $bindable(null), onopen, ondelete }: {
    sessions: SessionLog[];
    highlight?: string | null;
    onopen: (log: SessionLog) => void;
    ondelete: (log: SessionLog) => void;
  } = $props();
</script>

<section class="day">
  {#each sessions as log (log.id)}
    {@const s = summarize(log)}
    <div
      class="session"
      class:lit={highlight === log.id}
      role="presentation"
      onmouseenter={() => highlight = log.id}
      onmouseleave={() => { if (highlight === log.id) highlight = null; }}
    >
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

  .delete svg { width: 100%; height: 100%; display: block; }

  .session {
    display: flex;
    align-items: center;
    gap: 4px;
    margin: 0 -6px;
    border-radius: 6px;
    transition: background 0.15s ease;
  }

  .session:hover,
  .session.lit { background: var(--hover); }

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
  .session.lit .delete,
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
