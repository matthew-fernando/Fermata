<script lang="ts">
  import { balancePieces, clockAt, modeAt, sessionPauses, sessionStart, sessionEnd, type Pause, type SessionLog } from './session';
  import { formatClock, formatDuration, formatTime } from './utils';

  // Break balance over the session: rises while working, falls on breaks, jumps
  // with each bonus break. x is running time; each pause is a small gap of the
  // same width however long it was, so pauses show without taking over the graph.
  let { log, editable = false, ontrim }: {
    log: SessionLog;
    editable?: boolean;
    ontrim?: (at: number) => void;
  } = $props();

  const HEIGHT = 84;
  const PAD = 6;
  const PAUSE_GAP = 6;
  let width = $state(440);
  let trimming = $state(false);
  // Pointer position across the graph, 0 to 1. Kept as a fraction so a live
  // session's readout follows along as the graph grows.
  let pointer = $state<number | null>(null);
  // Unique per graph, for the clip paths and glow filter
  const uid = Math.random().toString(36).slice(2, 8);

  let pieces = $derived(balancePieces(log));
  let pauses = $derived(sessionPauses(log));
  let total = $derived(Math.max(1, log.activeSeconds));
  // Many pauses share at most an eighth of the width
  let gap = $derived(pauses.length ? Math.min(PAUSE_GAP, (width * 0.125) / pauses.length) : 0);
  let scale = $derived((width - gap * pauses.length) / total);

  let yRange = $derived.by(() => {
    let lo = 0;
    let hi = 0;
    for (const p of pieces) {
      lo = Math.min(lo, p.y0, p.y1);
      hi = Math.max(hi, p.y0, p.y1);
    }
    // Fit the height to this session, however short; just keep it from dividing by zero
    if (hi - lo < 1) hi = lo + 1;
    return { lo, hi };
  });

  // Running seconds to x: before or after the gap of a pause at exactly `s`
  const pausesBefore = (s: number, inclusive: boolean) => {
    let n = 0;
    for (const p of pauses) if (inclusive ? p.at <= s : p.at < s) n++;
    return n;
  };
  const xBefore = (s: number) => s * scale + gap * pausesBefore(s, false);
  const xAfter = (s: number) => s * scale + gap * pausesBefore(s, true);
  const y = (b: number) => PAD + (1 - (b - yRange.lo) / (yRange.hi - yRange.lo)) * (HEIGHT - PAD * 2);

  let zeroY = $derived(y(0));

  // The line breaks at each pause and starts again after the gap
  let linePath = $derived.by(() => {
    let d = '';
    let lastX: number | null = null;
    let lastY: number | null = null;
    for (const p of pieces) {
      const x0 = p.kind === 'bonus' ? xBefore(p.x0) : xAfter(p.x0);
      const x1 = xBefore(p.x1);
      const y0 = y(p.y0);
      const joined = lastX !== null && lastY !== null && Math.abs(lastX - x0) < 0.01 && Math.abs(lastY - y0) < 0.01;
      d += `${joined ? '' : `M${x0},${y0} `}L${x1},${y(p.y1)} `;
      lastX = x1;
      lastY = y(p.y1);
    }
    return d;
  });

  let areas = $derived(
    pieces
      .filter((p) => p.kind !== 'bonus')
      .map((p) => ({
        kind: p.kind,
        points: `${xAfter(p.x0)},${zeroY} ${xAfter(p.x0)},${y(p.y0)} ${xBefore(p.x1)},${y(p.y1)} ${xBefore(p.x1)},${zeroY}`
      }))
  );
  let bonuses = $derived(pieces.filter((p) => p.kind === 'bonus'));

  // Balance after `s` running seconds, counting a bonus that lands right then
  function balanceAt(s: number): number {
    let b = log.startBalance;
    for (const p of pieces) {
      if (p.x0 > s) break;
      if (p.kind === 'bonus' || s >= p.x1) b = p.y1;
      else b = p.y0 + ((s - p.x0) / (p.x1 - p.x0)) * (p.y1 - p.y0);
    }
    return b;
  }

  // x back to running seconds; inside a pause's gap, that pause
  function locate(px: number): { at: number; pause: Pause | null } {
    for (let k = 0; k <= pauses.length; k++) {
      const from = k === 0 ? 0 : pauses[k - 1].at;
      const to = k < pauses.length ? pauses[k].at : total;
      if (k === pauses.length || px <= xBefore(to)) {
        const s = (px - gap * k) / scale;
        return { at: Math.min(to, Math.max(from, s)), pause: null };
      }
      if (px < xAfter(to)) return { at: to, pause: pauses[k] };
    }
    return { at: total, pause: null };
  }

  // What the hover line reads out
  let hover = $derived.by(() => {
    if (pointer === null) return null;
    const px = pointer * width;
    const { at, pause } = locate(px);
    const bonus = pause ? null : bonuses.find((b) => Math.abs(xBefore(b.x0) - px) <= 3);
    const balance = balanceAt(bonus ? bonus.x0 : at);
    const mode = pause ? null : modeAt(log, Math.max(1, Math.ceil(at)));
    return {
      px,
      at,
      time: pause ? `${formatClock(pause.from)} – ${formatClock(pause.to)}` : formatClock(clockAt(log, at)),
      status: pause ? 'Paused' : bonus ? `Bonus break +${formatDuration(bonus.y1 - bonus.y0)}` : mode === 'break' ? 'On break' : 'Working',
      kind: pause ? 'pause' : bonus ? 'bonus' : mode ?? 'work',
      balance,
      dotY: y(balance)
    };
  });

  // Where trimming would cut: whole running seconds, never all of it
  let cutAt = $derived(hover ? Math.max(1, Math.round(hover.at)) : null);

  function handleMove(e: MouseEvent) {
    const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
    pointer = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  }

  function handleClick() {
    if (!trimming || cutAt === null) return;
    // Nothing to cut at the very end
    if (cutAt < total) ontrim?.(cutAt);
    stopTrimming();
  }

  function stopTrimming() {
    trimming = false;
  }
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape') stopTrimming(); }} />

<div class="graph" class:trimming bind:clientWidth={width}>
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
  <svg
    viewBox="0 0 {width} {HEIGHT}"
    height={HEIGHT}
    role="img"
    aria-label="Break balance over the session"
    onmousemove={handleMove}
    onmouseleave={() => pointer = null}
    onclick={handleClick}
  >
    <defs>
      <clipPath id="above-{uid}"><rect x="0" y="0" width={width} height={zeroY} /></clipPath>
      <clipPath id="below-{uid}"><rect x="0" y={zeroY} width={width} height={HEIGHT} /></clipPath>
      <filter id="glow-{uid}" x="-200%" y="-20%" width="500%" height="140%">
        <feGaussianBlur stdDeviation="3" result="blur" />
        <feMerge><feMergeNode in="blur" /><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
      </filter>
    </defs>

    {#each areas as area}
      <polygon class="area {area.kind}" points={area.points} />
    {/each}
    <line class="zero" x1="0" x2={width} y1={zeroY} y2={zeroY} />
    <!-- Pauses: a faint dotted bridge across the gap, at the balance it held -->
    {#each pauses as p}
      <line class="pause" x1={xBefore(p.at)} x2={xAfter(p.at)} y1={y(balanceAt(p.at))} y2={y(balanceAt(p.at))} />
    {/each}
    <path class="line" d={linePath} clip-path="url(#above-{uid})" />
    <path class="line negative" d={linePath} clip-path="url(#below-{uid})" />
    {#each bonuses as b}
      <line class="bonus" x1={xBefore(b.x0)} x2={xBefore(b.x0)} y1={y(b.y0)} y2={y(b.y1)} filter="url(#glow-{uid})" />
    {/each}

    {#if trimming && hover && cutAt !== null}
      <rect class="cut" x={hover.px} y="0" width={Math.max(0, width - hover.px)} height={HEIGHT} />
    {/if}
    {#if hover}
      <line class="cursor" class:trim={trimming} x1={hover.px} x2={hover.px} y1="0" y2={HEIGHT} />
      <circle class="dot {hover.kind}" cx={hover.px} cy={hover.dotY} r="3" />
    {/if}
  </svg>

  {#if hover}
    <!-- Beside the line, on whichever side has more room -->
    <div
      class="readout"
      class:flip={hover.px > width * 0.62}
      style="left: {(hover.px / width) * 100}%"
      aria-hidden="true"
    >
      <span class="readout-time">{hover.time}</span>
      <span class="readout-status">
        <span class="swatch {hover.kind}"></span>{hover.status}
        <span class="readout-balance" class:negative={hover.balance <= -1}>{formatTime(hover.balance)}</span>
      </span>
    </div>
  {/if}

  {#if editable}
    <button
      class="trim-btn"
      class:on={trimming}
      onclick={() => trimming ? stopTrimming() : trimming = true}
      aria-label={trimming ? 'Cancel trim' : 'Trim the end of this session'}
      title={trimming ? 'Cancel Trim' : 'Trim Session'}
    >
      <!-- Scissors -->
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="6.5" cy="6.5" r="2.7" fill="none" stroke="currentColor" stroke-width="1.5" />
        <circle cx="6.5" cy="17.5" r="2.7" fill="none" stroke="currentColor" stroke-width="1.5" />
        <path d="M8.6 8.1 L19.5 17.8 M8.6 15.9 L19.5 6.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
      </svg>
    </button>
  {/if}

  <div class="axis">
    {#if trimming}
      <span class="hint">{cutAt === null ? 'Click where you stopped. Everything after is cut.' : `Stopped at ${formatClock(clockAt(log, cutAt))}`}</span>
      <span class="hint">Esc to cancel</span>
    {:else}
      <span>{formatClock(sessionStart(log))}</span>
      <span>{formatClock(sessionEnd(log))}</span>
    {/if}
  </div>
</div>

<style>
  .graph {
    position: relative;
    width: 100%;
  }

  svg {
    display: block;
    width: 100%;
    overflow: visible;
  }

  .trimming svg { cursor: crosshair; }

  .area { stroke: none; opacity: 0.32; }
  .area.work { fill: var(--work); }
  .area.break { fill: var(--rest); }

  .zero {
    stroke: var(--muted);
    stroke-width: 0.75;
    stroke-dasharray: 2 3;
    opacity: 0.6;
  }

  .pause {
    stroke: var(--muted);
    stroke-width: 1;
    stroke-dasharray: 1 2;
    opacity: 0.55;
  }

  .line {
    fill: none;
    stroke: var(--fg);
    stroke-width: 1.4;
    stroke-linejoin: round;
  }

  .line.negative { stroke: var(--negative); }

  .bonus {
    stroke: var(--fg);
    stroke-width: 3;
    stroke-linecap: round;
  }

  .cut { fill: var(--bg); opacity: 0.7; }

  .cursor {
    stroke: var(--muted);
    stroke-width: 1;
    opacity: 0.7;
    pointer-events: none;
  }

  .cursor.trim { stroke: var(--fg); opacity: 1; }

  .dot {
    stroke: var(--bg);
    stroke-width: 1.5;
    pointer-events: none;
  }

  .dot.work { fill: var(--work); }
  .dot.break { fill: var(--rest); }
  .dot.pause { fill: var(--muted); }
  .dot.bonus { fill: var(--fg); }

  /* Hover readout: time, then status and balance */
  .readout {
    position: absolute;
    top: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 3px 7px;
    margin-left: 8px;
    font-size: 0.66rem;
    line-height: 1.25;
    white-space: nowrap;
    font-variant-numeric: lining-nums tabular-nums;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 6px;
    pointer-events: none;
  }

  .readout.flip {
    margin-left: 0;
    transform: translateX(calc(-100% - 8px));
  }

  .readout-time { color: var(--fg); }

  .readout-status {
    display: flex;
    align-items: center;
    gap: 4px;
    color: var(--muted);
    font-style: italic;
  }

  .readout-balance {
    margin-left: 4px;
    font-style: normal;
    color: var(--fg);
  }

  .readout-balance.negative { color: var(--negative); }

  .swatch {
    width: 6px;
    height: 6px;
    border-radius: 50%;
  }

  .swatch.work { background: var(--work); }
  .swatch.break { background: var(--rest); }
  .swatch.pause { background: var(--muted); }
  .swatch.bonus { background: var(--fg); }

  .trim-btn {
    position: absolute;
    top: 0;
    right: 0;
    width: 22px;
    height: 22px;
    padding: 3px;
    border-radius: 6px;
    color: var(--muted);
    background: var(--bg);
    border: 1px solid var(--line);
    opacity: 0;
    transition: opacity 0.15s ease, color 0.15s ease;
  }

  .graph:hover .trim-btn,
  .trim-btn.on,
  .trim-btn:focus-visible { opacity: 1; }
  .trim-btn:hover,
  .trim-btn.on { color: var(--fg); }

  .trim-btn svg { width: 100%; height: 100%; }

  .axis {
    display: flex;
    justify-content: space-between;
    margin-top: 3px;
    font-size: 0.68rem;
    color: var(--muted);
    font-variant-numeric: lining-nums tabular-nums;
  }

  .hint { font-style: italic; }

  @media (hover: none) {
    .trim-btn { opacity: 1; }
  }
</style>
