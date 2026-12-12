<script lang="ts">
  import { addDays } from './calendar';
  import { balanceTimeline, sessionEnd, sessionStart, type SessionLog } from './session';

  // Every session of one day on a single balance graph, placed by time of day.
  // Hovering a session (here or in the list below) highlights it; clicking opens it.
  let { logs, dayStart, highlight = $bindable(null), onopen }: {
    logs: SessionLog[];
    dayStart: number;
    highlight?: string | null;
    onopen: (log: SessionLog) => void;
  } = $props();

  const HOUR = 3600 * 1000;
  const HEIGHT = 80;
  const PAD = 6;
  let width = $state(440);
  const uid = Math.random().toString(36).slice(2, 8);

  // Whole hours around the day's sessions, at least two hours wide
  let span = $derived.by(() => {
    const dayEnd = addDays(dayStart, 1);
    if (logs.length === 0) return { from: dayStart + 9 * HOUR, to: dayStart + 17 * HOUR };
    const first = Math.max(dayStart, Math.min(...logs.map(sessionStart)));
    const last = Math.min(dayEnd, Math.max(...logs.map(sessionEnd)));
    let from = dayStart + Math.floor((first - dayStart) / HOUR) * HOUR;
    let to = dayStart + Math.ceil((last - dayStart) / HOUR) * HOUR;
    if (to - from < 2 * HOUR) {
      to = Math.min(dayEnd, from + 2 * HOUR);
      from = Math.max(dayStart, to - 2 * HOUR);
    }
    return { from, to };
  });

  let sessions = $derived(logs.map((log) => ({ log, pieces: balanceTimeline(log) })));

  let yRange = $derived.by(() => {
    let lo = 0;
    let hi = 0;
    for (const s of sessions) {
      for (const p of s.pieces) {
        lo = Math.min(lo, p.y0, p.y1);
        hi = Math.max(hi, p.y0, p.y1);
      }
    }
    if (hi - lo < 1) hi = lo + 1;
    return { lo, hi };
  });

  const x = (t: number) => ((t - span.from) / (span.to - span.from)) * width;
  const y = (b: number) => PAD + (1 - (b - yRange.lo) / (yRange.hi - yRange.lo)) * (HEIGHT - PAD * 2);
  let zeroY = $derived(y(0));

  // Hour marks: every 1, 2, 3 or 4 hours so they never crowd
  let ticks = $derived.by(() => {
    const hours = (span.to - span.from) / HOUR;
    const every = hours <= 5 ? 1 : hours <= 10 ? 2 : hours <= 15 ? 3 : 4;
    const list: number[] = [];
    for (let t = span.from; t <= span.to; t += every * HOUR) list.push(t);
    return list;
  });

  function hourLabel(t: number) {
    return new Date(t).toLocaleTimeString([], { hour: 'numeric' }).replace(':00', '').replace(/\s/g, '').toLowerCase();
  }

  function linePath(pieces: ReturnType<typeof balanceTimeline>) {
    if (pieces.length === 0) return '';
    return `M${x(pieces[0].t0)},${y(pieces[0].y0)} ` + pieces.map((p) => `L${x(p.t1)},${y(p.y1)}`).join(' ');
  }

  // The session under the pointer, or the nearest one within a few pixels
  function sessionAt(e: MouseEvent): SessionLog | null {
    const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
    const t = span.from + ((e.clientX - rect.left) / rect.width) * (span.to - span.from);
    const slack = (6 / Math.max(1, rect.width)) * (span.to - span.from);
    let best: SessionLog | null = null;
    let bestDistance = Infinity;
    for (const log of logs) {
      const a = sessionStart(log);
      const b = sessionEnd(log);
      const distance = t < a ? a - t : t > b ? t - b : 0;
      if (distance <= slack && distance < bestDistance) {
        best = log;
        bestDistance = distance;
      }
    }
    return best;
  }
</script>

<div class="day-graph" bind:clientWidth={width}>
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
  <svg
    viewBox="0 0 {width} {HEIGHT}"
    height={HEIGHT}
    role="img"
    aria-label="Break balance through the day"
    class:pointing={highlight !== null}
    onmousemove={(e) => highlight = sessionAt(e)?.id ?? null}
    onmouseleave={() => highlight = null}
    onclick={(e) => { const log = sessionAt(e); if (log) onopen(log); }}
  >
    <defs>
      <clipPath id="plot-{uid}"><rect x="0" y="-4" width={width} height={HEIGHT + 8} /></clipPath>
      <clipPath id="above-{uid}"><rect x="0" y="-4" width={width} height={zeroY + 4} /></clipPath>
      <clipPath id="below-{uid}"><rect x="0" y={zeroY} width={width} height={HEIGHT} /></clipPath>
      <filter id="glow-{uid}" x="-200%" y="-20%" width="500%" height="140%">
        <feGaussianBlur stdDeviation="3" result="blur" />
        <feMerge><feMergeNode in="blur" /><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
      </filter>
    </defs>

    {#each ticks as t}
      <line class="tick" x1={x(t)} x2={x(t)} y1="0" y2={HEIGHT} />
    {/each}

    <g clip-path="url(#plot-{uid})">
      {#each sessions as s (s.log.id)}
        {@const on = highlight === s.log.id}
        {#if on}
          <rect class="band" x={x(sessionStart(s.log))} y="0" width={Math.max(2, x(sessionEnd(s.log)) - x(sessionStart(s.log)))} height={HEIGHT} rx="3" />
        {/if}
      {/each}

      <line class="zero" x1="0" x2={width} y1={zeroY} y2={zeroY} />

      {#each sessions as s (s.log.id)}
        {@const path = linePath(s.pieces)}
        <g class="session" class:dim={highlight !== null && highlight !== s.log.id}>
          {#each s.pieces as p}
            {#if p.kind === 'work' || p.kind === 'break'}
              <polygon class="area {p.kind}" points="{x(p.t0)},{zeroY} {x(p.t0)},{y(p.y0)} {x(p.t1)},{y(p.y1)} {x(p.t1)},{zeroY}" />
            {/if}
          {/each}
          <path class="line" d={path} clip-path="url(#above-{uid})" />
          <path class="line negative" d={path} clip-path="url(#below-{uid})" />
          {#each s.pieces as p}
            {#if p.kind === 'bonus'}
              <line class="bonus" x1={x(p.t0)} x2={x(p.t0)} y1={y(p.y0)} y2={y(p.y1)} filter="url(#glow-{uid})" />
            {/if}
          {/each}
        </g>
      {/each}
    </g>
  </svg>

  <div class="axis">
    {#each ticks as t}
      <span style="left: {((t - span.from) / (span.to - span.from)) * 100}%">{hourLabel(t)}</span>
    {/each}
  </div>
</div>

<style>
  .day-graph {
    position: relative;
    width: 100%;
  }

  svg {
    display: block;
    width: 100%;
    overflow: visible;
  }

  svg.pointing { cursor: pointer; }

  .tick {
    stroke: var(--line);
    stroke-width: 1;
  }

  .band {
    fill: var(--fg);
    opacity: 0.06;
  }

  .session { transition: opacity 0.15s ease; }
  .session.dim { opacity: 0.35; }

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

  .axis {
    position: relative;
    height: 12px;
    margin-top: 3px;
    font-size: 0.6rem;
    color: var(--muted);
    font-variant-numeric: lining-nums tabular-nums;
  }

  .axis span {
    position: absolute;
    top: 0;
    transform: translateX(-50%);
    white-space: nowrap;
  }

  .axis span:first-child { transform: none; }
  .axis span:last-child { transform: translateX(-100%); }
</style>
