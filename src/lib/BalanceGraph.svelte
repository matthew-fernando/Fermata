<script lang="ts">
  import { balancePieces, clockAt, sessionStart, sessionEnd, type SessionLog } from './session';
  import { formatClock } from './utils';

  // Break balance over the session: rises while working, falls on breaks, jumps
  // with each long break bonus. x is running time, so pauses take no room.
  let { log, editable = false, ontrim }: {
    log: SessionLog;
    editable?: boolean;
    ontrim?: (at: number) => void;
  } = $props();

  const HEIGHT = 84;
  const PAD = 6;
  let width = $state(440);
  let trimming = $state(false);
  let hoverAt = $state<number | null>(null);
  // Unique per graph, for the clip paths and glow filter
  const uid = Math.random().toString(36).slice(2, 8);

  let pieces = $derived(balancePieces(log));
  let total = $derived(Math.max(1, log.activeSeconds));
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

  const x = (s: number) => (s / total) * width;
  const y = (b: number) => PAD + (1 - (b - yRange.lo) / (yRange.hi - yRange.lo)) * (HEIGHT - PAD * 2);

  let zeroY = $derived(y(0));
  let linePath = $derived(
    pieces.length === 0
      ? ''
      : `M${x(pieces[0].x0)},${y(pieces[0].y0)} ` + pieces.map((p) => `L${x(p.x1)},${y(p.y1)}`).join(' ')
  );
  let areas = $derived(
    pieces
      .filter((p) => p.kind !== 'bonus')
      .map((p) => ({
        kind: p.kind,
        points: `${x(p.x0)},${zeroY} ${x(p.x0)},${y(p.y0)} ${x(p.x1)},${y(p.y1)} ${x(p.x1)},${zeroY}`
      }))
  );
  let bonuses = $derived(pieces.filter((p) => p.kind === 'bonus'));

  function handleMove(e: MouseEvent) {
    if (!trimming) return;
    const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    hoverAt = Math.max(1, Math.round(fraction * total));
  }

  function handleClick() {
    if (!trimming || hoverAt === null) return;
    // Nothing to cut at the very end
    if (hoverAt < total) ontrim?.(hoverAt);
    stopTrimming();
  }

  function stopTrimming() {
    trimming = false;
    hoverAt = null;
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
    onmouseleave={() => hoverAt = null}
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
    <path class="line" d={linePath} clip-path="url(#above-{uid})" />
    <path class="line negative" d={linePath} clip-path="url(#below-{uid})" />
    {#each bonuses as b}
      <line class="bonus" x1={x(b.x0)} x2={x(b.x0)} y1={y(b.y0)} y2={y(b.y1)} filter="url(#glow-{uid})" />
    {/each}

    {#if trimming && hoverAt !== null}
      <rect class="cut" x={x(hoverAt)} y="0" width={Math.max(0, width - x(hoverAt))} height={HEIGHT} />
      <line class="cursor" x1={x(hoverAt)} x2={x(hoverAt)} y1="0" y2={HEIGHT} />
    {/if}
  </svg>

  {#if editable}
    <button
      class="pencil"
      class:on={trimming}
      onclick={() => trimming ? stopTrimming() : trimming = true}
      aria-label={trimming ? 'Cancel trim' : 'Trim the end of this session'}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 19 L5.8 15.4 L15.6 5.6 A1.6 1.6 0 0 1 17.9 5.6 L18.4 6.1 A1.6 1.6 0 0 1 18.4 8.4 L8.6 18.2 Z M14.2 7 L17 9.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" />
      </svg>
    </button>
  {/if}

  <div class="axis">
    {#if trimming}
      <span class="hint">{hoverAt === null ? 'Click where you stopped. Everything after is cut.' : `Stopped at ${formatClock(clockAt(log, hoverAt))}`}</span>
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
    stroke: var(--fg);
    stroke-width: 1;
  }

  .pencil {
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

  .graph:hover .pencil,
  .pencil.on,
  .pencil:focus-visible { opacity: 1; }
  .pencil:hover,
  .pencil.on { color: var(--fg); }

  .pencil svg { width: 100%; height: 100%; }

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
    .pencil { opacity: 1; }
  }
</style>
