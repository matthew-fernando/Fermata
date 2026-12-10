<script lang="ts">
  import type { Piece } from './calendar';

  // Work and break laid out by time of day between `from` and `to` (ms)
  let { pieces, from, to }: { pieces: Piece[]; from: number; to: number } = $props();

  let placed = $derived(
    pieces
      .map((p) => ({
        mode: p.mode,
        left: ((Math.max(p.from, from) - from) / (to - from)) * 100,
        width: ((Math.min(p.to, to) - Math.max(p.from, from)) / (to - from)) * 100
      }))
      .filter((p) => p.width > 0)
  );
</script>

<div class="strip">
  {#each placed as p}
    <span class={p.mode} style="left: {p.left}%; width: {p.width}%"></span>
  {/each}
</div>

<style>
  .strip {
    position: relative;
    width: 100%;
    height: 100%;
    background: var(--line);
    border-radius: 2px;
    overflow: hidden;
  }

  span {
    position: absolute;
    top: 0;
    bottom: 0;
    min-width: 1px;
  }

  .work { background: var(--work); }
  .break { background: var(--rest); }
</style>
