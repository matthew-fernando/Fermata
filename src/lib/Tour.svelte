<script lang="ts" module>
  // One stop on the guided tour. `target` names the [data-tour] elements to
  // spotlight (space-separated; the spotlight covers them all); without one the card sits in the middle. An interactive step
  // waits for the spotlit control to be clicked instead of showing a button.
  export interface TourStep {
    id: string;
    target?: string;
    title: string;
    body: string;
    // Label of the card's button; interactive steps show `prompt` instead
    action?: string;
    interactive?: boolean;
    prompt?: string;
    // Another [data-tour] element the card must stay above, to keep it in view
    points?: { icon: 'end' | 'stats'; text: string }[];
    above?: string;
  }
</script>

<script lang="ts">
  import { fade, fly } from 'svelte/transition';

  // The spotlight and the card that explain each step. The app runs the
  // demo itself and moves the tour along.
  let { step, index, total, root, hidden = false, resting = false, onnext, onskip }: {
    step: TourStep;
    index: number;
    total: number;
    // The app's window; targets are measured inside it
    root: HTMLElement;
    // Out of the way while something else (the bonus reward) has the stage
    hidden?: boolean;
    // A beat between steps: the card steps aside and nothing can be pressed
    resting?: boolean;
    onnext: () => void;
    onskip: () => void;
  } = $props();

  const PAD = 6;
  const CARD_WIDTH = 248;
  const GAP = 10;

  let size = $state({ width: 470, height: 310 });
  let hole = $state<{ x: number; y: number; w: number; h: number; r: number } | null>(null);
  // The element the card stays above (and centers on), if any: its top and center
  let ceiling = $state<{ top: number; centerX: number } | null>(null);
  let cardHeight = $state(110);
  let probe = $state<HTMLDivElement>();

  // Measure the target whenever the step changes, and keep following it
  // (the window can resize on the web)
  $effect(() => {
    const target = step.target;
    const above = step.above;
    let frame = 0;
    const measure = () => {
      // The web version is zoomed on big screens, so screen pixels from
      // getBoundingClientRect are larger than the CSS pixels used to place
      // things here. The probe is 100 CSS px wide, so it gives the ratio.
      const scale = probe ? probe.getBoundingClientRect().width / 100 || 1 : 1;
      const base = root.getBoundingClientRect();
      size = { width: base.width / scale, height: base.height / scale };
      const keep = above ? root.querySelector<HTMLElement>(`[data-tour="${above}"]`) : null;
      const keepRect = keep?.getBoundingClientRect();
      ceiling = keepRect
        ? { top: (keepRect.top - base.top) / scale, centerX: (keepRect.left + keepRect.width / 2 - base.left) / scale }
        : null;
      const els = (target ?? '').split(' ').filter(Boolean)
        .map((name) => root.querySelector<HTMLElement>(`[data-tour="${name}"]`))
        .filter((el): el is HTMLElement => !!el);
      if (els.length === 0) {
        hole = null;
      } else {
        const rects = els.map((el) => el.getBoundingClientRect());
        const r = {
          left: Math.min(...rects.map((x) => x.left)),
          top: Math.min(...rects.map((x) => x.top)),
          right: Math.max(...rects.map((x) => x.right)),
          bottom: Math.max(...rects.map((x) => x.bottom))
        };
        const w = (r.right - r.left) / scale + PAD * 2;
        const h = (r.bottom - r.top) / scale + PAD * 2;
        hole = { x: (r.left - base.left) / scale - PAD, y: (r.top - base.top) / scale - PAD, w, h, r: Math.min(h / 2, 14) };
      }
      frame = requestAnimationFrame(measure);
    };
    measure();
    return () => cancelAnimationFrame(frame);
  });

  // Below the spotlight when it's in the top half, above it otherwise
  let card = $derived.by(() => {
    if (!hole) return { left: (size.width - CARD_WIDTH) / 2, top: (size.height - cardHeight) / 2 };
    const centerX = ceiling?.centerX ?? hole.x + hole.w / 2;
    const left = Math.min(size.width - CARD_WIDTH - 10, Math.max(10, centerX - CARD_WIDTH / 2));
    const below = hole.y + hole.h / 2 < size.height / 2;
    const top = below ? hole.y + hole.h + GAP : Math.min(hole.y, ceiling?.top ?? Infinity) - GAP - cardHeight;
    return { left, top: Math.min(size.height - cardHeight - 8, Math.max(8, top)) };
  });

  // Everything but the spotlight takes the clicks, so only the control being
  // taught can be pressed
  let blockerClip = $derived(
    hole && step.interactive && !resting
      ? `path(evenodd, "M0 0 H${size.width} V${size.height} H0 Z M${hole.x} ${hole.y} h${hole.w} v${hole.h} h${-hole.w} Z")`
      : 'none'
  );

  // A click outside the spotlight nudges the card instead
  let nudge = $state(false);
</script>

<div class="tour" class:hidden transition:fade={{ duration: 180 }}>
  <div class="probe" bind:this={probe} aria-hidden="true"></div>
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="blocker" style="clip-path: {blockerClip}" onclick={() => { nudge = false; requestAnimationFrame(() => nudge = true); }}></div>

  {#if hole}
    <div
      class="hole"
      class:pulse={step.interactive && !resting}
      style="left: {hole.x}px; top: {hole.y}px; width: {hole.w}px; height: {hole.h}px; border-radius: {hole.r}px"
    ></div>
  {:else}
    <div class="dim"></div>
  {/if}

  {#key step.id}
    <div
      class="card"
      class:nudge
      class:away={resting}
      role="dialog"
      aria-live="polite"
      aria-label={step.title}
      style="left: {card.left}px; top: {card.top}px; width: {CARD_WIDTH}px"
      bind:clientHeight={cardHeight}
      in:fly={{ y: 6, duration: 220, delay: 60 }}
      onanimationend={() => nudge = false}
    >
      <h2 class="title">{step.title}</h2>
      {#if step.points}
        <ul class="points">
          {#each step.points as point}
            <li>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                {#if point.icon === 'end'}
                  <rect x="6.5" y="6.5" width="11" height="11" rx="2.6" fill="none" stroke="currentColor" stroke-width="1.6" />
                {:else}
                  <path d="M6 18.5 V12.5 M12 18.5 V6 M18 18.5 V9.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
                {/if}
              </svg>
              <span>{point.text}</span>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="body">{step.body}</p>
      {/if}
      <div class="footer">
        <span class="dots" aria-label="Step {index + 1} of {total}">
          {#each { length: total } as _, i}
            <span class="dot" class:on={i === index}></span>
          {/each}
        </span>
        <span class="actions">
          {#if index < total - 1}
            <button class="skip" onclick={onskip}>Exit</button>
          {/if}
          {#if step.interactive}
            <span class="prompt">{step.prompt}</span>
          {:else}
            <!-- svelte-ignore a11y_autofocus -->
            <button class="next" onclick={onnext} autofocus>{step.action ?? 'Next'}</button>
          {/if}
        </span>
      </div>
    </div>
  {/key}
</div>

<style>
  .probe {
    position: absolute;
    left: 0;
    top: 0;
    width: 100px;
    height: 0;
    visibility: hidden;
    pointer-events: none;
  }

  .tour {
    position: absolute;
    inset: 0;
    z-index: 12;
    pointer-events: none;
  }

  .tour.hidden { visibility: hidden; }

  .blocker {
    position: absolute;
    inset: 0;
    pointer-events: auto;
  }

  .dim {
    position: absolute;
    inset: 0;
    background: rgba(0, 0, 0, 0.55);
  }

  /* The spotlight: everything around it darkens */
  .hole {
    position: absolute;
    box-shadow: 0 0 0 1000px rgba(0, 0, 0, 0.55);
    outline: 1.5px solid var(--fg);
    outline-offset: 0;
    transition: left 0.35s cubic-bezier(0.3, 0.7, 0.4, 1), top 0.35s cubic-bezier(0.3, 0.7, 0.4, 1),
      width 0.35s cubic-bezier(0.3, 0.7, 0.4, 1), height 0.35s cubic-bezier(0.3, 0.7, 0.4, 1);
  }

  :global(.app[data-theme="light"]) .hole { box-shadow: 0 0 0 1000px rgba(0, 0, 0, 0.38); }
  :global(.app[data-theme="light"]) .dim { background: rgba(0, 0, 0, 0.38); }

  /* Waiting for a click: the ring breathes */
  .hole.pulse { animation: ring 1.6s ease-in-out infinite; }

  @keyframes ring {
    50% { outline-offset: 4px; outline-color: transparent; }
  }

  .card {
    position: absolute;
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 11px 13px 10px;
    background: var(--bg);
    color: var(--fg);
    border: 1px solid var(--line);
    border-radius: 12px;
    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.35);
    pointer-events: auto;
    transition: left 0.35s cubic-bezier(0.3, 0.7, 0.4, 1), top 0.35s cubic-bezier(0.3, 0.7, 0.4, 1);
  }

  .card.nudge { animation: nudge 0.35s ease; }

  .card.away {
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.2s ease;
  }

  @keyframes nudge {
    25% { transform: translateX(-4px); }
    75% { transform: translateX(4px); }
  }

  .title {
    margin: 0;
    font-size: 0.98rem;
    font-weight: 400;
    font-style: italic;
  }

  /* Bullets that use the buttons' own icons */
  .points {
    margin: 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: 5px;
    font-size: 0.76rem;
    line-height: 1.38;
    color: var(--muted);
  }

  .points li {
    display: grid;
    grid-template-columns: 16px 1fr;
    gap: 7px;
    align-items: start;
  }

  .points svg {
    width: 16px;
    height: 16px;
    margin-top: 1px;
    color: var(--fg);
  }

  .body {
    margin: 0;
    font-size: 0.76rem;
    line-height: 1.38;
    color: var(--muted);
  }

  .footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: 6px;
  }

  .dots { display: flex; gap: 3px; flex-shrink: 0; }

  .dot {
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: var(--line);
    transition: background 0.2s ease;
  }

  .dot.on { background: var(--fg); }

  .actions {
    display: flex;
    align-items: center;
    gap: 10px;
    white-space: nowrap;
  }

  .skip {
    font-size: 0.7rem;
    font-style: italic;
    color: var(--muted);
    transition: color 0.15s ease;
  }

  .skip:hover { color: var(--fg); }

  .next {
    padding: 4px 12px;
    font-size: 0.76rem;
    font-style: italic;
    background: var(--fg);
    color: var(--bg);
    border-radius: 999px;
    transition: opacity 0.15s ease;
  }

  .next:hover { opacity: 0.85; }

  .prompt {
    font-size: 0.72rem;
    font-style: italic;
    color: var(--fg);
  }

  @media (prefers-reduced-motion: reduce) {
    .hole.pulse,
    .card.nudge { animation: none; }
    .hole,
    .card { transition: none; }
  }
</style>
