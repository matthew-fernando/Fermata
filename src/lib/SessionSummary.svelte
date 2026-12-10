<script lang="ts">
  import BalanceGraph from './BalanceGraph.svelte';
  import { summarize, sessionStart, sessionEnd, type SessionLog } from './session';
  import { formatClock, formatDuration, formatPercent, formatTime } from './utils';

  let { log, averageEfficiency, editable = false, ontrim, ondelete }: {
    log: SessionLog;
    averageEfficiency: number | null;
    editable?: boolean;
    ontrim?: (at: number) => void;
    ondelete?: () => void;
  } = $props();

  let showMore = $state(false);
  let s = $derived(summarize(log));
  let date = $derived(
    new Date(sessionStart(log)).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
  );
</script>

<section class="summary">
  <div class="when">
    <span>{date} · {formatClock(sessionStart(log))} – {formatClock(sessionEnd(log))}</span>
    {#if ondelete}
      <button class="delete" onclick={ondelete} aria-label="Delete this session" title="Delete Session">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5.5 7.5 H18.5 M10 7.5 V5.5 H14 V7.5 M7.5 7.5 L8.3 18.5 H15.7 L16.5 7.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
    {/if}
  </div>

  <div class="headline">
    <div class="metric">
      <span class="label">Total Work</span>
      <span class="value">{formatDuration(s.work)}</span>
    </div>
    <div class="metric">
      <span class="label">Total Break</span>
      <span class="value">{formatDuration(s.break)}</span>
    </div>
    <div class="metric">
      <span class="label">Efficiency</span>
      <span class="value">{formatPercent(s.efficiency)}</span>
      <span class="sub">avg {formatPercent(averageEfficiency)}</span>
    </div>
    <div class="metric">
      <span class="label">Final Balance</span>
      <span class="value" class:negative={s.finalBalance <= -1}>{formatTime(s.finalBalance)}</span>
    </div>
  </div>

  <BalanceGraph {log} {editable} {ontrim} />

  <button class="more-toggle" onclick={() => showMore = !showMore} aria-expanded={showMore}>
    {showMore ? 'Show fewer stats' : 'Show more stats'}
  </button>

  {#if showMore}
    <div class="more">
      <div class="more-row"><span>Longest focus stretch</span><span>{formatDuration(s.longestFocus)}</span></div>
      <div class="more-row"><span>Long break bonuses</span><span>{s.bonuses}</span></div>
      <div class="more-row">
        <span>Focus periods</span>
        <span>{s.focusPeriods}{#if s.focusPeriods}<em> · avg {formatDuration(s.work / s.focusPeriods)}</em>{/if}</span>
      </div>
      <div class="more-row">
        <span>Break periods</span>
        <span>{s.breakPeriods}{#if s.breakPeriods}<em> · avg {formatDuration(s.break / s.breakPeriods)}</em>{/if}</span>
      </div>
    </div>
  {/if}
</section>

<style>
  .summary {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .when {
    position: relative;
    font-size: 0.72rem;
    font-style: italic;
    color: var(--muted);
    text-align: center;
  }

  .delete {
    position: absolute;
    top: 50%;
    right: 0;
    width: 20px;
    height: 20px;
    padding: 2px;
    border-radius: 5px;
    color: var(--muted);
    transform: translateY(-50%);
    opacity: 0;
    transition: opacity 0.15s ease, color 0.15s ease;
  }

  .summary:hover .delete,
  .delete:focus-visible { opacity: 1; }
  .delete:hover { color: var(--negative); }
  .delete svg { width: 100%; height: 100%; display: block; }

  @media (hover: none) {
    .delete { opacity: 1; }
  }

  .headline {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 6px;
  }

  .metric {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1px;
  }

  .label {
    font-size: 0.6rem;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--muted);
    white-space: nowrap;
  }

  .value {
    font-size: 1.15rem;
    font-variant-numeric: lining-nums tabular-nums;
  }

  .value.negative { color: var(--negative); }

  .sub {
    font-size: 0.66rem;
    font-style: italic;
    color: var(--muted);
  }

  .more-toggle {
    align-self: center;
    font-size: 0.74rem;
    font-style: italic;
    color: var(--muted);
    transition: color 0.15s ease;
  }

  .more-toggle:hover { color: var(--fg); }

  .more {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px 20px;
    padding-bottom: 4px;
  }

  .more-row {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    font-size: 0.76rem;
    padding: 3px 0;
    border-bottom: 1px solid var(--line);
  }

  .more-row span:first-child { color: var(--muted); }
  .more-row span:last-child { font-variant-numeric: lining-nums tabular-nums; white-space: nowrap; }
  .more-row em { color: var(--muted); }
</style>
