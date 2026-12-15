<script lang="ts">
  import BalanceGraph from './BalanceGraph.svelte';
  import { summarize, sessionStart, sessionEnd, type SessionLog } from './session';
  import { formatClock, formatDuration, formatPercent, formatTime } from './utils';

  // `live`: the session still running, opened with the Stats button. It has no
  // final balance yet and no extra stats. The arrows step to the sessions
  // before and after this one.
  let { log, averageEfficiency, live = false, editable = false, ontrim, ondelete, onprev, onnext }: {
    log: SessionLog;
    averageEfficiency: number | null;
    live?: boolean;
    editable?: boolean;
    ontrim?: (at: number) => void;
    ondelete?: () => void;
    onprev?: () => void;
    onnext?: () => void;
  } = $props();

  let showMore = $state(false);
  let s = $derived(summarize(log));
  let date = $derived(
    new Date(sessionStart(log)).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
  );
</script>

<section class="summary">
  <div class="when">
    <button class="arrow" onclick={onprev} disabled={!onprev} aria-label="Previous session" title="Previous Session">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6 L8.5 12 L14.5 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
    </button>
    <span class="when-text">
      {#if live}
        <span class="live-dot"></span>{date} · {formatClock(sessionStart(log))} – Now
      {:else}
        {date} · {formatClock(sessionStart(log))} – {formatClock(sessionEnd(log))}
      {/if}
    </span>
    <button class="arrow" onclick={onnext} disabled={!onnext} aria-label="Next session" title="Next Session">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 6 L15.5 12 L9.5 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
    </button>
    {#if ondelete}
      <button class="delete" onclick={ondelete} aria-label="Delete this session" title="Delete Session">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5.5 7.5 H18.5 M10 7.5 V5.5 H14 V7.5 M7.5 7.5 L8.3 18.5 H15.7 L16.5 7.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
    {/if}
  </div>

  <div class="headline" class:live>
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
    {#if !live}
      <div class="metric">
        <span class="label">Final Balance</span>
        <span class="value" class:negative={s.finalBalance <= -1}>{formatTime(s.finalBalance)}</span>
      </div>
    {/if}
  </div>

  <BalanceGraph {log} {editable} {ontrim} />

  {#if !live}
  <button class="more-toggle" onclick={() => showMore = !showMore} aria-expanded={showMore}>
    {showMore ? 'Show fewer stats' : 'Show more stats'}
  </button>

  {#if showMore}
    <div class="more">
      <div class="more-row"><span>Longest focus stretch</span><span>{formatDuration(s.longestFocus)}</span></div>
      <div class="more-row"><span>Bonus breaks</span><span>{s.bonuses}</span></div>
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
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 4px;
    font-size: 0.72rem;
    font-style: italic;
    color: var(--muted);
  }

  /* Fixed width so the arrows stay put from one session to the next */
  .when-text {
    width: 236px;
    overflow: hidden;
    text-align: center;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .live-dot {
    display: inline-block;
    width: 6px;
    height: 6px;
    margin-right: 5px;
    border-radius: 50%;
    background: var(--work);
    vertical-align: 1px;
    animation: live-pulse 2s ease-in-out infinite;
  }

  @keyframes live-pulse { 50% { opacity: 0.35; } }

  .arrow {
    width: 18px;
    height: 18px;
    padding: 2px;
    border-radius: 5px;
    color: var(--muted);
  }

  .arrow:hover:not(:disabled) { color: var(--fg); background: var(--hover); }
  .arrow:disabled { opacity: 0.3; cursor: default; }
  .arrow svg { width: 100%; height: 100%; display: block; }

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

  @media (prefers-reduced-motion: reduce) {
    .live-dot { animation: none; }
  }

  .headline {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 6px;
  }

  .headline.live { grid-template-columns: repeat(3, minmax(0, 1fr)); }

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
