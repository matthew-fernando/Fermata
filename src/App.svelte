<script lang="ts">
  import { tick, startWork, startBreak, startIdle, resetTimers, restStage, POMODORO_SETTINGS, MAX_RATIO, type TimerState } from './lib/timer';
  import { loadState, saveState } from './lib/store';
  import { formatClock, formatDuration, formatTime } from './lib/utils';
  import { ensureNotificationPermission, sendSystemNotification } from './lib/notify';
  import { updateBrowserTab } from './lib/browserTab';
  import { averageEfficiency, sessionEnd, sessionStart, trimSession, type SessionLog } from './lib/session';
  import { startOfDay } from './lib/calendar';
  import { deleteSession, loadSessions, saveSession } from './lib/history';
  import SessionSummary from './lib/SessionSummary.svelte';
  import StatsView from './lib/StatsView.svelte';
  import Tour, { type TourStep } from './lib/Tour.svelte';
  import { untrack } from 'svelte';
  import { fade } from 'svelte/transition';
  import { getVersion } from '@tauri-apps/api/app';
  import { invoke, isTauri } from '@tauri-apps/api/core';
  import { listen } from '@tauri-apps/api/event';
  import { check, type Update } from '@tauri-apps/plugin-updater';
  import { relaunch } from '@tauri-apps/plugin-process';
  import { ask, message } from '@tauri-apps/plugin-dialog';

  // Mac app or the web version at app.fermata.study; both run this same code
  const isDesktop = isTauri();

  let state = $state<TimerState>({
    mode: "idle",
    workElapsed: 0,
    workSinceBreak: 0,
    breakBalance: 0,
    wasOnBreak: false,
    sinceLongBreak: 0,
    longBreakEarned: false,
    longBreakToCelebrate: false,
    ...POMODORO_SETTINGS,
    trayMode: "breakBalance",
    // The web version starts out matching the visitor's system
    theme: !isDesktop && matchMedia('(prefers-color-scheme: light)').matches ? "light" : "dark",
    alwaysOnTop: false,
    notifyBreakOver: false,
    hasSeenIntro: false,
    progressShowsThreshold: false,
    updateSnooze: null,
    session: null
  });

  type View = 'main' | 'settings' | 'howItWorks' | 'summary' | 'stats' | 'backdate';
  let currentView = $state<View>('main');

  // Ended sessions, loaded when the summary or stats need them
  let history = $state<SessionLog[]>([]);
  // The summary on screen; only the one just ended can be trimmed.
  // `live` shows the session still running, straight from the timer.
  let summary = $state<{ log: SessionLog; editable: boolean } | null>(null);
  let summaryLive = $state(false);
  // Where Back goes from a summary: the timer, or the stats it was opened from
  let summaryFrom = $state<'main' | 'stats'>('main');
  let justEndedId: string | null = null;
  let statsRange = $state<'day' | 'week' | 'month'>('week');
  let statsAnchor = $state(Date.now());
  // A day opened from the Week or Month view goes back there
  let dayOpenedFrom = $state<'week' | 'month' | null>(null);

  let liveSession = $derived(state.session && state.session.activeSeconds > 0 ? state.session : null);
  let shownLog = $derived(summaryLive ? liveSession : summary?.log ?? null);
  // Every session in order, the running one last, for the summary's arrows
  let sessionOrder = $derived(liveSession ? [...history.filter((l: SessionLog) => l.id !== liveSession.id), liveSession] : history);
  let shownIndex = $derived(shownLog ? sessionOrder.findIndex((l: SessionLog) => l.id === shownLog.id) : -1);

  // The running session was discarded while its stats were open
  $effect(() => {
    if (currentView === 'summary' && !shownLog) {
      summaryLive = false;
      currentView = 'main';
    }
  });
  let webMenuOpen = $state(false);

  // Bonus break reward: what's on screen now, and whether the balance is doing its
  // little pop after the reward closes
  type CelebrationSymbol = { icon: 'note' | 'quarter' | 'fermata'; style: string };
  let celebration = $state<{ minutes: number; symbols: CelebrationSymbol[] } | null>(null);
  let balancePop = $state(false);
  let celebrationTimeoutId: ReturnType<typeof setTimeout> | undefined;
  // document.hidden can lag behind hiding the window, so track that directly too
  let windowVisible = true;
  // After closing with the ✕, the webview still thinks the pointer is over it
  // when the window comes back; ignore hover until the mouse actually moves
  let hoverStale = $state(false);

  // Update found by the launch check or the menu's Check for Updates.
  let availableUpdate = $state<Update | null>(null);
  // Version whose banner was closed; a newer version shows the banner again
  // Later snoozes the banner for a day; a newer version shows it right away.
  // `now` ticks each minute so the banner comes back when the day is up.
  const UPDATE_SNOOZE_MS = 24 * 60 * 60 * 1000;
  let now = $state(Date.now());
  let showUpdateBanner = $derived(
    !!availableUpdate &&
      !(state.updateSnooze && state.updateSnooze.version === availableUpdate.version && now < state.updateSnooze.until)
  );

  function snoozeUpdate() {
    if (!availableUpdate) return;
    state.updateSnooze = { version: availableUpdate.version, until: Date.now() + UPDATE_SNOOZE_MS };
    saveState(state);
  }
  let updating = $state(false);
  // null so the first update always replaces the "Fermata" placeholder the
  // menu bar item starts with, even when the text to show is empty
  let lastTrayText: string | null = null;
  let lastTrayIcon = "fermata";
  let lastTrayDimmed = false;

  $effect(() => {
    // untrack: reading `state` here must not make this effect re-run when the
    // loaded state is assigned, or it would reload forever and never tick
    untrack(() => loadState(state)).then((loaded) => {
      // Every launch starts paused; hiding and reopening the window doesn't
      state = startIdle(loaded);
      if (!state.hasSeenIntro) {
        currentView = 'howItWorks';
        state.hasSeenIntro = true;
      }
      saveState(state);
      if (isDesktop) {
        invoke('set_always_on_top', { enabled: state.alwaysOnTop })
          .then(() => invoke('bring_to_front'))
          .catch(() => {});
      }
      celebrateIfVisible();
    });
    let lastTickTime = Date.now();

    // Runs every whole second since the last tick, reading the time from the clock.
    // True if any seconds were counted.
    const catchUp = () => {
      const now = Date.now();
      const elapsedSeconds = Math.floor((now - lastTickTime) / 1000);
      if (elapsedSeconds < 1) return false;
      let breakRanOut = false;
      for (let i = 0; i < elapsedSeconds; i++) {
        const before = state.breakBalance;
        state = tick(state, lastTickTime + (i + 1) * 1000);
        // The break just used up the last of the balance
        if (state.mode === "onBreak" && before > 0 && state.breakBalance <= 0) breakRanOut = true;
      }
      lastTickTime += elapsedSeconds * 1000;
      if (state.mode !== "idle") saveState(state);
      if (breakRanOut && state.notifyBreakOver) {
        sendSystemNotification("Break Over", "You've used up your break balance. Time to get back to work.");
      }
      return true;
    };

    const intervalId = setInterval(() => {
      if (catchUp()) {
        celebrateIfVisible();
        updateTray();
      }
    // Faster than once a second so hidden-window timer throttling can't make the
    // menu bar skip seconds; the time itself is always read from the clock
    }, 250);

    const handleVisibilityChange = () => {
      if (!document.hidden) {
        catchUp();
        celebrateIfVisible();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    // Sent by the native three dots menu
    const unlisteners = !isDesktop ? [] : [
      listen('open-settings', () => { currentView = 'settings'; }),
      listen('open-how-it-works', () => { currentView = 'howItWorks'; }),
      listen('check-updates', () => checkForUpdates(true)),
      listen('discard-session', () => discardSession()),
      // Sent whenever the window is shown from the menu bar or by reopening the app
      listen('window-shown', () => {
        windowVisible = true;
        catchUp();
        celebrateIfVisible();
      }),
      // Closed from the menu bar icon, by clicking into another app or by
      // switching desktops; the same as the ✕
      listen('window-hidden', () => {
        windowVisible = false;
        hoverStale = true;
        confirmingEnd = false;
      })
    ];

    // Check quietly on launch, then every 6 hours for long-running sessions
    if (isDesktop) checkForUpdates(false);
    const clockId = setInterval(() => now = Date.now(), 60 * 1000);
    const updateCheckId = isDesktop ? setInterval(() => checkForUpdates(false), 6 * 60 * 60 * 1000) : undefined;

    return () => {
      clearInterval(intervalId);
      clearInterval(updateCheckId);
      clearInterval(clockId);
      unlisteners.forEach((unlistener) => unlistener.then((unlisten) => unlisten()));
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  });

  // Quiet checks only update the banner; a manual check always answers with a dialog
  async function checkForUpdates(manual: boolean) {
    let update: Update | null;
    try {
      // Without a limit, a network that never answers would leave a manual check hanging
      update = await check({ timeout: 15000 });
    } catch {
      if (manual) {
        await message(`You're on Fermata ${await getVersion()}. Couldn't check for updates, so check your internet connection and try again.`, {
          title: 'Update Check Failed',
          kind: 'error'
        });
      }
      return;
    }

    availableUpdate = update;
    if (!manual) return;

    if (update) {
      const wantsUpdate = await ask(`Fermata ${update.version} is available. You're on ${update.currentVersion}.`, {
        title: 'Update Available',
        okLabel: 'Update',
        cancelLabel: 'Later'
      });
      if (wantsUpdate) installUpdate();
    } else {
      await message(`You're on Fermata ${await getVersion()}, the latest version.`, { title: "You're Up to Date" });
    }
  }

  // Downloads, verifies against the updater public key, installs, then restarts
  async function installUpdate() {
    if (!availableUpdate || updating) return;
    updating = true;
    try {
      await availableUpdate.downloadAndInstall();
      await relaunch();
    } catch {
      updating = false;
      await message("The update couldn't be installed. Try again later.", {
        title: 'Update Failed',
        kind: 'error'
      });
    }
  }

  function updateTray() {
    if (!isDesktop) return;

    let trayText = "";
    if (state.trayMode === "breakBalance") trayText = formatTime(state.breakBalance);
    else if (state.trayMode === "currentPeriod") trayText = formatTime(state.workSinceBreak);
    else if (state.trayMode === "totalSession") trayText = formatTime(state.workElapsed);
    // "longBreak" is the bonus break progress (saved settings keep the old name)
    else if (state.trayMode === "longBreak") trayText = `${Math.floor((state.sinceLongBreak / state.longBreakThreshold) * 100)}%`;
    // Nothing started yet (the same time "Forgot to start your Fermata?" shows): just the icon
    if (!state.session && state.mode === "idle") trayText = "";

    if (trayText !== lastTrayText) {
      // Red in the menu bar too, but only when it's showing the negative balance
      const negative = trayText !== "" && state.trayMode === "breakBalance" && state.breakBalance <= -1;
      invoke('update_tray_text', { text: trayText, negative }).catch(() => {});
      lastTrayText = trayText;
    }

    const trayIcon = restStage(state);
    if (trayIcon !== lastTrayIcon) {
      invoke('set_tray_icon', { stage: trayIcon }).catch(() => {});
      lastTrayIcon = trayIcon;
    }

    // Paused dims the whole menu bar item, icon and text
    const dimmed = state.mode === "idle";
    if (dimmed !== lastTrayDimmed) {
      invoke('set_tray_dimmed', { dimmed }).catch(() => {});
      lastTrayDimmed = dimmed;
    }
  }

  function handleAction(actionFn: (s: TimerState) => TimerState) {
    state = actionFn(state);
    saveState(state);
    updateTray();
  }

  // End Session asks first, so a stray click can't end a session
  let confirmingEnd = $state(false);

  function askToEndSession() {
    if (state.session) confirmingEnd = true;
  }

  function confirmEndSession() {
    confirmingEnd = false;
    endSession();
  }

  // Saves the session to the stats, starts a fresh one and shows the summary
  async function endSession() {
    const log: SessionLog | null = state.session ? JSON.parse(JSON.stringify(state.session)) : null;
    handleAction(resetTimers);
    if (!log || log.activeSeconds === 0) return;
    await saveSession(log);
    history = await loadSessions();
    justEndedId = log.id;
    summary = { log, editable: true };
    summaryLive = false;
    summaryFrom = 'main';
    currentView = 'summary';
    playEndAnimation();
  }

  // Ending a session: the window floods like the bonus break reward, a final
  // barline settles in, then its two lines slide apart to reveal the summary
  let endAnimation = $state(false);
  let endAnimationTimeoutId: ReturnType<typeof setTimeout> | undefined;

  function playEndAnimation() {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    clearTimeout(endAnimationTimeoutId);
    endAnimation = true;
    endAnimationTimeoutId = setTimeout(() => endAnimation = false, 2700);
  }

  function skipEndAnimation() {
    clearTimeout(endAnimationTimeoutId);
    endAnimation = false;
  }

  // Starts over without saving anything to the stats
  async function discardSession() {
    if (state.session || state.workElapsed > 0 || state.breakBalance !== 0) {
      const text = "Discard this session? It won't be saved to your stats.";
      const confirmed = isDesktop
        ? await ask(text, { title: 'Discard Session', okLabel: 'Discard', cancelLabel: 'Cancel', kind: 'warning' })
        : confirm(text);
      if (!confirmed) return;
    }
    handleAction(resetTimers);
  }

  // Cuts the end off the summary's session and saves it again
  async function trimSummary(at: number) {
    if (!summary) return;
    const log = trimSession(summary.log, at);
    summary = { log, editable: true };
    await saveSession(log);
    history = await loadSessions();
  }

  // Removes a saved session from the stats, after asking
  async function removeSession(log: SessionLog) {
    const text = "Delete this session? It will be removed from your stats.";
    const confirmed = isDesktop
      ? await ask(text, { title: 'Delete Session', okLabel: 'Delete', cancelLabel: 'Cancel', kind: 'warning' })
      : confirm(text);
    if (!confirmed) return;
    await deleteSession(log.id);
    history = await loadSessions();
    if (currentView === 'summary') {
      // Back to wherever the summary was opened from
      currentView = summaryFrom === 'stats' ? 'stats' : 'main';
      summary = null;
    }
  }

  // "Forgot to start your Fermata?": start a fresh session from an earlier time,
  // picked with a preset or the time field. Up to 2 hours back, and never
  // before the last session ended. The start can't be changed afterward.
  const BACKDATE_PRESETS = [5, 10, 15, 30];
  const MAX_BACKDATE_MS = 2 * 60 * 60 * 1000;
  let backdatePreset = $state<number | null>(null);
  let backdateTime = $state('');
  let lastSessionEnd = $state(0);

  async function openBackdate() {
    history = await loadSessions();
    lastSessionEnd = Math.max(0, ...history.map(sessionEnd));
    backdatePreset = null;
    // Starts out at the current time, so Start Working works right away
    backdateTime = clockValue(Date.now());
    currentView = 'backdate';
  }

  function chooseBackdatePreset(minutes: number) {
    backdatePreset = minutes;
    backdateTime = clockValue(Date.now() - minutes * 60 * 1000);
  }

  // HH:MM for the time field
  function clockValue(ms: number): string {
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  // The chosen start in ms; a time later than now means yesterday (just after midnight)
  function backdateStartTime(): number | null {
    if (backdatePreset !== null) return Date.now() - backdatePreset * 60 * 1000;
    const match = /^(\d{1,2}):(\d{2})$/.exec(backdateTime);
    // A blank or half-filled field just means now
    if (!match) return Date.now();
    const d = new Date();
    d.setHours(Number(match[1]), Number(match[2]), 0, 0);
    if (d.getTime() > Date.now()) d.setDate(d.getDate() - 1);
    return d.getTime();
  }

  let backdateProblem = $derived.by(() => {
    // Read so the check reruns when the choice changes
    void backdatePreset; void backdateTime; void now;
    const start = backdateStartTime();
    if (start === null) return 'Pick a time';
    if (Date.now() - start > MAX_BACKDATE_MS) return 'You can go back up to 2 hours';
    if (start < lastSessionEnd) return `That's before your last session ended at ${formatClock(lastSessionEnd)}`;
    return '';
  });

  function startBackdated() {
    const start = backdateStartTime();
    if (start === null || backdateProblem || state.session || state.mode !== 'idle') return;
    const seconds = Math.floor((Date.now() - start) / 1000);
    state = startWork(state);
    // Run the missed seconds through the timer, so break time and bonus
    // breaks come out as if it had been started on time
    for (let i = 0; i < seconds; i++) state = tick(state, start + (i + 1) * 1000);
    if (state.session && seconds >= 60) state.session.backdated = Math.round(seconds / 60);
    saveState(state);
    updateTray();
    currentView = 'main';
    celebrateIfVisible();
  }

  // During a session the Stats button shows that session as it runs;
  // otherwise (or from there) all stats
  async function openStats() {
    history = await loadSessions();
    if (liveSession && currentView === 'main') {
      summary = null;
      summaryLive = true;
      summaryFrom = 'main';
      currentView = 'summary';
      return;
    }
    statsAnchor = Date.now();
    dayOpenedFrom = null;
    currentView = 'stats';
  }

  // Opens a session's summary; the running session shows live
  function showSession(log: SessionLog) {
    if (liveSession && log.id === liveSession.id) {
      summary = null;
      summaryLive = true;
    } else {
      summary = { log, editable: log.id === justEndedId };
      summaryLive = false;
    }
    // Back from a summary opened in the stats lands on that session's day
    if (summaryFrom === 'stats') {
      statsRange = 'day';
      statsAnchor = startOfDay(sessionStart(log));
    }
  }

  function stepSession(direction: number) {
    const log = sessionOrder[shownIndex + direction];
    if (shownIndex >= 0 && log) showSession(log);
  }

  function goBack() {
    if (currentView === 'summary' && summaryFrom === 'stats') {
      currentView = 'stats';
    } else if (currentView === 'stats' && statsRange === 'day' && dayOpenedFrom) {
      statsRange = dayOpenedFrom;
      dayOpenedFrom = null;
    } else {
      // Only right after ending can a session be trimmed
      if (currentView === 'summary') justEndedId = null;
      summaryLive = false;
      currentView = 'main';
    }
  }

  // 1 min rest per 5 min work, plus a 20 min bonus break every 100 min
  function usePomodoroRatio() {
    Object.assign(state, POMODORO_SETTINGS);
    saveState(state);
  }

  // Applies from the next second on; break time already earned is kept. Half-typed
  // values (empty, 0) are ignored so the timer never divides by nothing.
  function setRatio(ratio: number) {
    if (ratio >= 1 && ratio <= MAX_RATIO) {
      state.ratio = ratio;
      saveState(state);
    }
  }

  // When the field is left, clamp over-limit values and undo invalid ones
  function commitRatio(input: HTMLInputElement) {
    setRatio(Math.min(input.valueAsNumber, MAX_RATIO));
    input.value = String(state.ratio);
  }

  function commitMinutes(input: HTMLInputElement, field: 'longBreakThreshold' | 'longBreakLength') {
    if (input.valueAsNumber >= 1) {
      state[field] = Math.round(input.valueAsNumber * 60);
      saveState(state);
    }
    input.value = String(Math.round(state[field] / 60));
  }

  function minutesText(minutes: number) {
    return minutes === 1 ? '1 minute' : `${minutes} minutes`;
  }

  // Plays the bonus break reward once the user can see it. If the window is hidden
  // the reward waits, and this runs again when the window comes back.
  function celebrateIfVisible() {
    if (!state.longBreakToCelebrate || !windowVisible || document.hidden) return;
    state.longBreakToCelebrate = false;
    saveState(state);
    showCelebration(Math.round(state.longBreakLength / 60));
  }

  function showCelebration(minutes: number) {
    const icons: CelebrationSymbol['icon'][] = ['note', 'quarter', 'fermata'];
    const symbols = Array.from({ length: 18 }, (_, i) => ({
      icon: icons[i % icons.length],
      style: `left: ${Math.random() * 96}%; --size: ${14 + Math.random() * 16}px; --delay: ${Math.random() * 1.4}s; --duration: ${2 + Math.random() * 1.2}s; --drift: ${-30 + Math.random() * 60}px; --spin: ${-40 + Math.random() * 80}deg;`
    }));
    clearTimeout(celebrationTimeoutId);
    celebration = { minutes, symbols };
    celebrationTimeoutId = setTimeout(dismissCelebration, 4000);
  }

  function dismissCelebration() {
    clearTimeout(celebrationTimeoutId);
    if (!celebration) return;
    celebration = null;
    balancePop = true;
    // The tour's bonus step moves on once its reward has played
    if (tourStep?.id === 'bonus') goToTourStep(tourIndex! + 1);
  }

  // Guided tour, from How It Works. It runs on a practice copy of the timer,
  // sped up, so the real one (still counting underneath) is never touched.
  let tourIndex = $state<number | null>(null);
  let demo = $state<TimerState | null>(null);
  // Timer seconds the practice timer runs every 100 ms
  let demoSpeed = 0;
  let demoClock = 0;
  // The bonus step's fast-forward: the card steps aside so the bar and logo show
  let fastForwarding = $state(false);
  let demoIntervalId: ReturnType<typeof setInterval> | undefined;
  let appEl = $state<HTMLElement>();

  // What the main view shows: the practice timer during the tour
  let view = $derived(demo ?? state);

  let tourSteps = $derived.by((): TourStep[] => {
    const every = minutesText(Math.round(state.longBreakThreshold / 60));
    const length = minutesText(Math.round(state.longBreakLength / 60));
    const steps: TourStep[] = [
      { id: 'welcome', title: 'Welcome to Fermata', body: "Let me show you how it works! This demo uses a practice timer, so your real one isn't touched.", action: "Let's Go" },
      { id: 'work', target: 'work', title: 'Start working', body: 'Press Work when you sit down to focus.', interactive: true, prompt: 'Press Work' },
      { id: 'earning', target: 'balance', title: 'Earn break time', body: `Every ${minutesText(state.ratio)} of work adds 1 minute to your break balance. The demo runs fast so you can watch it grow.` },
      { id: 'break', target: 'break', title: 'Take a break', body: 'Rest whenever you like, for as long as you like.', interactive: true, prompt: 'Press Break' },
      { id: 'spending', target: 'balance', title: 'Spend it', body: "A break counts your balance down. Stay past zero and it turns red, so you know you owe a little work." },
      { id: 'pause', target: 'break', title: 'Pause', body: 'Press the lit button again to pause. Everything stops until you pick Work or Break.', interactive: true, prompt: 'Press it again' },
      { id: 'bonus', target: 'work', above: 'progress', title: 'Bonus breaks', body: `Keep working and every ${every} earns an extra ${length}. The bar shows how close you are.`, interactive: true, prompt: 'Press Work' },
      { id: 'session', target: 'session', title: 'See how it went', body: '', points: [
        { icon: 'end', text: 'End the session when you’re done and see how it went.' },
        { icon: 'stats', text: 'Check your stats anytime, live or from past sessions.' }
      ] }
    ];
    if (isDesktop) {
      steps.push(
        { id: 'menubar', target: 'close', title: 'Lives in your menu bar', body: 'Close the window and Fermata keeps running in the menu bar. Click its icon to bring it back.' },
        { id: 'settings', target: 'more', title: 'One size doesn’t fit all', body: 'By default, Fermata uses the same ratio as the Pomodoro method. But everyone works differently, so you can adjust your timer and app settings in Settings.' }
      );
    } else {
      steps.push(
        { id: 'settings', target: 'more', title: 'One size doesn’t fit all', body: 'By default, Fermata uses the same ratio as the Pomodoro method. But everyone works differently, so you can adjust your timer and app settings in Settings.' },
        { id: 'tab', title: 'Keep this tab open', body: 'Fermata runs in this tab, so closing it stops the timer. Your progress is saved in this browser.' }
      );
    }
    steps.push({ id: 'done', title: "You're all set", body: "That's Fermata. Let's get to work!", action: 'Finish' });
    return steps;
  });

  // The short beat after pausing in the demo
  let tourResting = $state(false);
  let tourRestTimeoutId: ReturnType<typeof setTimeout> | undefined;

  let tourStep = $derived(tourIndex === null ? null : tourSteps[tourIndex] ?? null);

  function startTour() {
    const practice: TimerState = resetTimers(structuredClone($state.snapshot(state)) as TimerState);
    demo = practice;
    demoSpeed = 0;
    demoClock = Date.now();
    webMenuOpen = false;
    confirmingEnd = false;
    currentView = 'main';
    tourIndex = 0;
    clearInterval(demoIntervalId);
    demoIntervalId = setInterval(runDemo, 100);
  }

  function endTour() {
    clearInterval(demoIntervalId);
    clearTimeout(tourRestTimeoutId);
    tourResting = false;
    tourIndex = null;
    demo = null;
    demoSpeed = 0;
    fastForwarding = false;
    // A practice reward still on screen goes with the tour
    if (celebration) {
      clearTimeout(celebrationTimeoutId);
      celebration = null;
    }
  }

  function runDemo() {
    if (!demo || demoSpeed <= 0) return;
    let next = demo;
    for (let i = 0; i < demoSpeed; i++) {
      demoClock += 1000;
      next = tick(next, demoClock);
      if (next.longBreakToCelebrate) {
        // Fast-forward reached the bonus: stop and play the reward
        next.longBreakToCelebrate = false;
        next = startIdle(next);
        demoSpeed = 0;
        fastForwarding = false;
        demo = next;
        showCelebration(Math.round(next.longBreakLength / 60));
        return;
      }
    }
    demo = next;
  }

  function goToTourStep(index: number) {
    if (index >= tourSteps.length) {
      endTour();
      return;
    }
    tourIndex = index;
    if (!demo) return;
    const id = tourSteps[index].id;
    if (id === 'earning') demoSpeed = 20;
    // Fast enough to cross zero and go a little red in a few seconds
    if (id === 'spending') demoSpeed = Math.max(10, Math.ceil((demo.breakBalance + 45) / 30));
    // Give the bar some progress to point at (and the logo its quarter rest)
    if (id === 'bonus') demo.sinceLongBreak = Math.max(demo.sinceLongBreak, Math.round(demo.longBreakThreshold * 0.4));
  }

  // The card's button
  function nextTourStep() {
    if (tourIndex === null || !demo) return;
    goToTourStep(tourIndex + 1);
  }

  // Bonus step: back to work, run to the next bonus in about two and a half
  // seconds, then the reward plays and the tour moves on
  function fastForwardToBonus() {
    if (!demo) return;
    fastForwarding = true;
    demoSpeed = Math.max(1, Math.ceil((demo.longBreakThreshold - demo.sinceLongBreak) / 25));
  }

  // Work and Break buttons, on the real timer or the practice one
  function pressControl(which: 'work' | 'break') {
    if (tourResting) return;
    const current = view;
    const action = which === 'break'
      ? (current.mode === 'onBreak' ? startIdle : startBreak)
      : (current.mode === 'working' ? startIdle : startWork);
    if (!demo) {
      handleAction(action);
      return;
    }
    demo = action(demo);
    const id = tourStep?.id;
    if (id === 'work' && which === 'work') goToTourStep(tourIndex! + 1);
    else if (id === 'break' && which === 'break') goToTourStep(tourIndex! + 1);
    else if (id === 'pause' && which === 'break') {
      // Hold on the paused timer for a moment so the pause is easy to see
      demoSpeed = 0;
      tourResting = true;
      clearTimeout(tourRestTimeoutId);
      tourRestTimeoutId = setTimeout(() => {
        tourResting = false;
        if (tourStep?.id === 'pause') goToTourStep(tourIndex! + 1);
      }, 1200);
    }
    // Bonus step: Work runs the fast-forward; pausing (or a break) stops it
    // and brings the card back to ask for Work again
    else if (id === 'bonus') {
      if (demo.mode === 'working') fastForwardToBonus();
      else {
        fastForwarding = false;
        demoSpeed = 0;
      }
    }
  }

  function setAlwaysOnTop(enabled: boolean) {
    state.alwaysOnTop = enabled;
    invoke('set_always_on_top', { enabled }).catch(() => {});
    saveState(state);
  }

  function setTheme(theme: TimerState['theme']) {
    state.theme = theme;
    saveState(state);
  }

  // Turning notifications on asks the system for permission first
  let notificationsBlocked = $state(false);

  async function setNotifyBreakOver(enabled: boolean) {
    notificationsBlocked = false;
    if (enabled) {
      // Show the switch on right away, while the permission prompt is up
      state.notifyBreakOver = true;
      if (!(await ensureNotificationPermission())) {
        state.notifyBreakOver = false;
        notificationsBlocked = true;
      }
    } else {
      state.notifyBreakOver = false;
    }
    saveState(state);
  }

  // Shown at the bottom of the settings
  let appVersion = $state('');
  if (isDesktop) getVersion().then((v) => appVersion = v).catch(() => {});

  async function hideWindow() {
    windowVisible = false;
    confirmingEnd = false;
    hoverStale = true;
    await invoke('hide_window');
  }

  // Native popup menu under the three dots button
  async function openMenu(e: MouseEvent) {
    if (!isDesktop) {
      webMenuOpen = !webMenuOpen;
      return;
    }
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    await invoke('show_menu', { x: rect.left, y: rect.bottom + 4 });
  }

  // Header tips wait 1.5 s the first time. Once one has shown, the user is
  // reading labels, so the next button's tip shows right away. Leaving the
  // buttons for a second resets the wait.
  const TIP_DELAY_MS = 1500;
  const TIP_COOLDOWN_MS = 1000;
  let tipsWarm = $state(false);
  let tipWarmTimeoutId: ReturnType<typeof setTimeout> | undefined;
  let tipCoolTimeoutId: ReturnType<typeof setTimeout> | undefined;

  function tipOver(e: PointerEvent) {
    if (!(e.target as HTMLElement).closest('.chrome-btn')) return;
    clearTimeout(tipCoolTimeoutId);
    if (tipsWarm) return;
    clearTimeout(tipWarmTimeoutId);
    tipWarmTimeoutId = setTimeout(() => tipsWarm = true, TIP_DELAY_MS);
  }

  function tipOut(e: PointerEvent) {
    const from = (e.target as HTMLElement).closest('.chrome-btn');
    if (!from || from.contains(e.relatedTarget as Node | null)) return;
    clearTimeout(tipWarmTimeoutId);
    clearTimeout(tipCoolTimeoutId);
    tipCoolTimeoutId = setTimeout(() => tipsWarm = false, TIP_COOLDOWN_MS);
  }

  // No native app menu in a menu bar only app, so shortcuts are handled here
  function handleKeydown(e: KeyboardEvent) {
    // During the tour, Escape leaves it and only closing and quitting work
    if (tourIndex !== null) {
      if (e.key === 'Escape') {
        endTour();
        e.preventDefault();
        return;
      }
      if (!(e.metaKey && isDesktop && ['q', 'w'].includes(e.key.toLowerCase()))) return;
    }
    if (e.key === 'Escape') webMenuOpen = false;
    // While End Session is being confirmed, Escape keeps going and Return ends
    // (or presses whichever button has focus); other keys wait
    if (confirmingEnd) {
      if (e.key === 'Escape') {
        confirmingEnd = false;
        e.preventDefault();
        return;
      }
      if (e.key === 'Enter' && !(e.target as HTMLElement).closest('button')) {
        confirmEndSession();
        e.preventDefault();
        return;
      }
      if (!e.metaKey) return;
    }
    // Left and right arrows step through sessions on a summary
    if (currentView === 'summary' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.metaKey && !e.altKey && !e.ctrlKey
      && !(e.target as HTMLElement).closest('input, select, textarea')) {
      stepSession(e.key === 'ArrowLeft' ? -1 : 1);
      e.preventDefault();
      return;
    }
    // Browsers keep Cmd+W and Cmd+Q for themselves, so the web version leaves them alone
    if (!isDesktop && e.key !== ',') return;
    if (!e.metaKey || e.ctrlKey || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === ',') currentView = 'settings';
    else if (key === 'q') invoke('quit_app');
    else if (key === 'w') hideWindow();
    else return;
    e.preventDefault();
  }

  // The whole window drags, except its interactive parts
  function handleDrag(e: MouseEvent) {
    if (!isDesktop) return;
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('button, input, select, label, textarea, .confirm, .tour .card')) return;
    if (!target.closest('.tour')) {
      invoke('start_drag');
      return;
    }
    // The demo's dimming still drags the window, but only once the mouse
    // moves, so a plain click there still nudges the card
    const startX = e.clientX;
    const startY = e.clientY;
    const move = (m: MouseEvent) => {
      if (Math.abs(m.clientX - startX) + Math.abs(m.clientY - startY) < 3) return;
      stop();
      invoke('start_drag');
    };
    const stop = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', stop);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', stop);
  }

  let logoStage = $derived(restStage(view));

  // Nothing left to confirm once the session is gone or the timer is out of view
  $effect(() => {
    if (confirmingEnd && (!state.session || currentView !== 'main')) confirmingEnd = false;
  });

  $effect(() => {
    if (isDesktop) return;
    updateBrowserTab(formatTime(state.breakBalance));
    document.documentElement.dataset.theme = state.theme;
  });

  // Progress toward the next bonus break
  let longBreakProgress = $derived(
    Math.min(100, (view.sinceLongBreak / view.longBreakThreshold) * 100)
  );

  function toggleProgressEnd() {
    state.progressShowsThreshold = !state.progressShowsThreshold;
    saveState(state);
  }
</script>

{#snippet time(seconds: number)}
  {#each formatTime(seconds).split(':') as part, i}{#if i > 0}<span class="colon">:</span>{/if}{part}{/each}
{/snippet}

{#snippet quarterRestIcon()}
  <svg viewBox="0.5 0.4 23 23" aria-hidden="true">
    <path d="M10.3 3 L14.9 8.3 C13.4 9.6 12.6 11 13.1 12.7 L15.6 16.4 C13.4 15.6 11.1 16 10.9 18 C10.8 19.4 11.7 20.6 12.9 21.6 C10.5 21 8.8 19.5 9 17.4 C9.2 15.6 10.8 14.6 12.4 14.7 L9.2 10.6 C10.8 9.3 11.6 8 11.6 6.4 Z" fill="currentColor" />
  </svg>
{/snippet}

<!-- Half rest sits on its line; whole rest hangs below it -->
{#snippet halfRestIcon()}
  <svg viewBox="0.5 0.4 23 23" aria-hidden="true">
    <rect x="3.5" y="13.2" width="17" height="1.5" rx="0.4" fill="currentColor" />
    <rect x="7" y="8.4" width="10" height="5" rx="0.4" fill="currentColor" />
  </svg>
{/snippet}

{#snippet wholeRestIcon()}
  <svg viewBox="0.5 0.4 23 23" aria-hidden="true">
    <rect x="3.5" y="9.3" width="17" height="1.5" rx="0.4" fill="currentColor" />
    <rect x="7" y="10.6" width="10" height="5" rx="0.4" fill="currentColor" />
  </svg>
{/snippet}

{#snippet fermataIcon()}
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M2 17 A10 10 0 0 1 22 17 L20.4 17 A8.4 7.6 0 0 0 3.6 17 Z" fill="currentColor" />
    <circle cx="12" cy="15.2" r="1.7" fill="currentColor" />
  </svg>
{/snippet}

{#snippet stageIcon(stage: string)}
  {#if stage === 'whole'}
    {@render wholeRestIcon()}
  {:else if stage === 'half'}
    {@render halfRestIcon()}
  {:else if stage === 'quarter'}
    {@render quarterRestIcon()}
  {:else}
    {@render fermataIcon()}
  {/if}
{/snippet}

{#snippet noteIcon()}
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <ellipse cx="9" cy="17.6" rx="3.6" ry="2.7" transform="rotate(-22 9 17.6)" fill="currentColor" />
    <rect x="11.6" y="3.5" width="1.5" height="14" fill="currentColor" />
    <path d="M13.1 3.5 C13.6 6.4 18.6 7.4 17.4 12.6 C17 10 15.4 8.9 13.1 8.6 Z" fill="currentColor" />
  </svg>
{/snippet}

{#snippet endIcon()}
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <rect x="6.5" y="6.5" width="11" height="11" rx="2.6" fill="none" stroke="currentColor" stroke-width="1.6" />
  </svg>
{/snippet}

{#snippet pauseIcon()}
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <rect x="7" y="5" width="3.2" height="14" rx="0.6" fill="currentColor" />
    <rect x="13.8" y="5" width="3.2" height="14" rx="0.6" fill="currentColor" />
  </svg>
{/snippet}

<svelte:window
  onkeydown={handleKeydown}
  onclick={(e) => {
    if (!(e.target as HTMLElement).closest('.menu-anchor')) webMenuOpen = false;
  }}
/>

<main bind:this={appEl} class="app" class:touring={tourIndex !== null} class:web={!isDesktop} class:hover-stale={hoverStale} class:tips-warm={tipsWarm} data-theme={state.theme} onmousedown={handleDrag} onmousemove={() => { if (hoverStale) hoverStale = false; }} role="presentation">
  {#if availableUpdate && showUpdateBanner}
    <div class="update-banner" role="status">
      <span class="banner-text">Update available <span class="banner-version">v{availableUpdate.version}</span></span>
      <button class="banner-action" onclick={installUpdate} disabled={updating}>
        {updating ? 'Updating…' : 'Update Now'}
      </button>
      <button class="banner-later" onclick={snoozeUpdate} title="Remind me in a day">Later</button>
    </div>
  {/if}

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <header onpointerover={tipOver} onpointerout={tipOut}>
    {#if currentView !== 'main'}
      <button class="chrome-btn" onclick={goBack} aria-label="Back" title="Back">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M14.5 6 L8.5 12 L14.5 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
    {:else if !isDesktop}
      <!-- Nothing to close in a browser tab; keeps the logo centered -->
      <span></span>
    {:else}
      <button class="chrome-btn" data-tour="close" onclick={hideWindow} aria-label="Close window">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M7 7 L17 17 M17 7 L7 17" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
        </svg>
        <span class="tip tip-start">Close Window ⌘W</span>
      </button>
    {/if}

    <div class="brand">
      <span class="brand-mark">{@render stageIcon(logoStage)}</span>
      <h1>Fermata</h1>
    </div>

    <div class="header-right">
      {#if currentView === 'main'}
        <span class="header-group" data-tour="session">
        <button class="chrome-btn" class:menu-open={confirmingEnd} onclick={askToEndSession} disabled={!view.session} aria-label="End session">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="6.5" y="6.5" width="11" height="11" rx="2.6" fill="none" stroke="currentColor" stroke-width="1.6" />
          </svg>
          <span class="tip tip-end">End Session</span>
        </button>
        <button class="chrome-btn" onclick={openStats} aria-label="Stats">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 18.5 V12.5 M12 18.5 V6 M18 18.5 V9.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          </svg>
          <span class="tip tip-end">Stats</span>
        </button>
        </span>
      {:else if currentView === 'summary' && summaryFrom === 'main'}
        <!-- From the running or just-ended session, the same button opens all stats -->
        <button class="chrome-btn" onclick={openStats} aria-label="All stats">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 18.5 V12.5 M12 18.5 V6 M18 18.5 V9.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          </svg>
          <span class="tip tip-end">All Stats</span>
        </button>
      {/if}
      <div class="menu-anchor" data-tour="more">
        <button class="chrome-btn" class:menu-open={webMenuOpen} onclick={openMenu} aria-label="More" aria-expanded={webMenuOpen}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="5.5" cy="12" r="1.6" fill="currentColor" />
            <circle cx="12" cy="12" r="1.6" fill="currentColor" />
            <circle cx="18.5" cy="12" r="1.6" fill="currentColor" />
          </svg>
          <span class="tip tip-end">More</span>
        </button>
        {#if webMenuOpen}
          <div class="web-menu" role="menu">
            <button role="menuitem" onclick={() => { currentView = 'settings'; webMenuOpen = false; }}>Settings</button>
            <button role="menuitem" onclick={() => { currentView = 'howItWorks'; webMenuOpen = false; }}>How It Works</button>
            <div class="web-menu-rule"></div>
            <button role="menuitem" onclick={() => { webMenuOpen = false; discardSession(); }}>Discard Session…</button>
            <div class="web-menu-rule"></div>
            <a role="menuitem" href="https://fermata.study">Get the Mac App</a>
          </div>
        {/if}
      </div>
    </div>
  </header>

  {#if currentView === 'main'}
    <section class="main-view" class:paused={view.mode === 'idle'}>
      <div class="balance" data-tour="balance">
        <span class="eyebrow">Break Balance</span>
        <span class="balance-value" class:pop={balancePop} class:negative={view.breakBalance <= -1} onanimationend={() => balancePop = false}>{@render time(view.breakBalance)}</span>
      </div>

      <div class="stats">
        <div class="stat">
          <span class="eyebrow">Current Period</span>
          <span class="stat-value">{@render time(view.workSinceBreak)}</span>
        </div>
        <div class="stat-divider"></div>
        <div class="stat">
          <span class="eyebrow">Total Work</span>
          <span class="stat-value">{@render time(view.workElapsed)}</span>
        </div>
      </div>

      {#if !view.session && view.mode === 'idle'}
        <!-- Fresh session: nothing to show on the bar yet, so offer a late start -->
        <div class="progress-row">
          <span></span>
          <button class="forgot-link" onclick={openBackdate}>Forgot to start your Fermata?</button>
          <span></span>
        </div>
      {:else}
      <!-- Like a playback bar: time worked toward the bonus break on the left,
           time left (or the goal itself, when clicked) on the right -->
      <div class="progress-row" class:lifted={tourStep?.id === 'bonus' && !fastForwarding && !celebration} data-tour="progress">
        <span class="progress-time start">{@render time(view.sinceLongBreak)}</span>
        <div class="progress-hit">
        <div class="progress" class:glow={tourStep?.id === 'bonus'} role="progressbar" aria-label="Progress to the next bonus break" aria-valuenow={Math.round(longBreakProgress)} aria-valuemin={0} aria-valuemax={100}>
          <div class="progress-fill" style="width: {longBreakProgress}%"></div>
        </div>
        </div>
        <button
          class="progress-time end"
          onclick={toggleProgressEnd}
          aria-label={view.progressShowsThreshold ? 'Show time left until the bonus break' : 'Show the bonus break goal'}
        >
          {#if view.progressShowsThreshold}
            {@render time(view.longBreakThreshold)}
          {:else}
            {@render time(-Math.max(0, view.longBreakThreshold - view.sinceLongBreak))}
          {/if}
        </button>
      </div>
      {/if}

      <div class="controls">
        <!-- The current mode is highlighted; hovering it shows pause, and clicking pauses -->
        <button
          class="control"
          data-tour="break"
          class:active={view.mode === 'onBreak'}
          onclick={() => pressControl('break')}
          aria-label={view.mode === 'onBreak' ? 'Pause' : 'Break'}
        >
          <span class="icon-normal">{@render fermataIcon()}</span>
          <span class="icon-pause">{@render pauseIcon()}</span>
          <span class="tip">{view.mode === 'onBreak' ? 'Pause' : 'Break'}</span>
        </button>
        <button
          class="control"
          data-tour="work"
          class:active={view.mode === 'working'}
          onclick={() => pressControl('work')}
          aria-label={view.mode === 'working' ? 'Pause' : 'Work'}
        >
          <span class="icon-normal">{@render noteIcon()}</span>
          <span class="icon-pause">{@render pauseIcon()}</span>
          <span class="tip">{view.mode === 'working' ? 'Pause' : 'Work'}</span>
        </button>
      </div>
    </section>

  {:else if currentView === 'howItWorks'}
    <section class="intro-view">
      <div class="intro-symbols" aria-hidden="true">
        <span>{@render noteIcon()}</span>
        <span>{@render fermataIcon()}</span>
        <span>{@render wholeRestIcon()}</span>
      </div>
      <p class="intro-lead">Work earns break time.</p>
      <p class="intro-sub">Take it whenever you like, and keep going for bonus breaks.</p>
      <button class="show-me" onclick={startTour}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 6.2 L18 12 L8.5 17.8 Z" fill="currentColor" /></svg>
        Show Me
      </button>
      <button class="intro-skip" onclick={() => currentView = 'main'}>Skip</button>
    </section>

  {:else if currentView === 'backdate'}
    <section class="backdate-view">
      <h2 class="backdate-title">When did you start working?</h2>
      <div class="backdate-options">
        <div class="chips" role="group" aria-label="Started this long ago">
          {#each BACKDATE_PRESETS as minutes}
            <button class="chip" class:selected={backdatePreset === minutes} onclick={() => chooseBackdatePreset(minutes)}>{minutes} min ago</button>
          {/each}
        </div>
        <span class="backdate-at">
          <span class="backdate-or">or at</span>
          <input class="backdate-time" type="time" aria-label="Start time" bind:value={backdateTime} oninput={() => backdatePreset = null} />
        </span>
      </div>
      <span class="hint backdate-hint" class:problem={backdateProblem && backdateTime}>
        {backdateProblem && backdateTime ? backdateProblem : 'Up to 2 hours back. Break time and bonus breaks count from then.'}
      </span>
      <div class="guide-footer">
        <span class="hint">The start time can't be changed once the session starts.</span>
        <button class="preset" onclick={startBackdated} disabled={!!backdateProblem}>Start Working</button>
      </div>
    </section>

  {:else if currentView === 'summary' && shownLog}
    <section class="scroll-view">
      {#key shownLog.id}
        <SessionSummary
          log={shownLog}
          live={summaryLive}
          averageEfficiency={averageEfficiency(history)}
          editable={!summaryLive && !!summary?.editable}
          ontrim={trimSummary}
          ondelete={summaryLive ? undefined : () => summary && removeSession(summary.log)}
          onprev={shownIndex > 0 ? () => stepSession(-1) : undefined}
          onnext={shownIndex >= 0 && shownIndex < sessionOrder.length - 1 ? () => stepSession(1) : undefined}
        />
      {/key}
    </section>

  {:else if currentView === 'summary'}
    <!-- Nothing to show (the running session was discarded); the effect above goes back -->
    <section class="scroll-view"></section>

  {:else if currentView === 'stats'}
    <section class="scroll-view">
      <StatsView
        logs={history}
        bind:range={statsRange}
        bind:anchor={statsAnchor}
        onopenday={(day) => { dayOpenedFrom = statsRange === 'day' ? null : statsRange; statsRange = 'day'; statsAnchor = day; }}
        onrange={() => dayOpenedFrom = null}
        onopen={(log) => { summaryFrom = 'stats'; showSession(log); currentView = 'summary'; }}
        ondelete={removeSession}
      />
    </section>

  {:else}
    <section class="scroll-view settings-view">
      <div class="settings-group">
        <div class="settings-heading">
          <h2 class="eyebrow">Timer</h2>
          <button class="settings-reset" onclick={usePomodoroRatio} title="5 min work per 1 min break, and a 20 minute bonus break every 100 minutes">Use Pomodoro Ratio</button>
        </div>
        <div class="settings-list">
          <div class="setting">
            <label class="setting-text" for="ratio">
              <span class="setting-name">Work Ratio</span>
              <span class="setting-hint">{minutesText(state.ratio)} of work earns 1 minute of break</span>
            </label>
            <span class="number-field">
              <input id="ratio" type="number" min="1" max={MAX_RATIO} value={state.ratio}
                oninput={(e) => setRatio(e.currentTarget.valueAsNumber)}
                onchange={(e) => commitRatio(e.currentTarget)} />
              <span class="unit">: 1</span>
            </span>
          </div>
          <div class="setting">
            <label class="setting-text" for="threshold">
              <span class="setting-name">Bonus Break Every</span>
            </label>
            <span class="number-field">
              <input id="threshold" type="number" min="1" value={Math.round(state.longBreakThreshold / 60)}
                onchange={(e) => commitMinutes(e.currentTarget, 'longBreakThreshold')} />
              <span class="unit">min</span>
            </span>
          </div>
          <div class="setting">
            <label class="setting-text" for="length">
              <span class="setting-name">Bonus Break Length</span>
              <span class="setting-hint">Added to your break balance</span>
            </label>
            <span class="number-field">
              <input id="length" type="number" min="1" value={Math.round(state.longBreakLength / 60)}
                onchange={(e) => commitMinutes(e.currentTarget, 'longBreakLength')} />
              <span class="unit">min</span>
            </span>
          </div>
        </div>
      </div>

      <div class="settings-group">
        <div class="settings-heading">
          <h2 class="eyebrow">App</h2>
        </div>
        <div class="settings-list">
          <div class="setting">
            <span class="setting-text">
              <span class="setting-name" id="theme-label">Appearance</span>
            </span>
            <button
              class="switch theme-switch"
              class:on={state.theme === 'dark'}
              role="switch"
              aria-checked={state.theme === 'dark'}
              aria-labelledby="theme-label"
              onclick={() => setTheme(state.theme === 'dark' ? 'light' : 'dark')}
            >
              <span class="knob">
                {#if state.theme === 'dark'}
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M19 14.6 A7.4 7.4 0 1 1 9.4 5 A5.9 5.9 0 0 0 19 14.6 Z" fill="currentColor" />
                  </svg>
                {:else}
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="12" cy="12" r="4" fill="currentColor" />
                    <path d="M12 3.2 V5.4 M12 18.6 V20.8 M3.2 12 H5.4 M18.6 12 H20.8 M5.8 5.8 L7.3 7.3 M16.7 16.7 L18.2 18.2 M5.8 18.2 L7.3 16.7 M16.7 7.3 L18.2 5.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
                  </svg>
                {/if}
              </span>
            </button>
          </div>

          <div class="setting">
            <span class="setting-text">
              <span class="setting-name" id="notify-label">Notify When Break Ends</span>
              <span class="setting-hint" class:problem={notificationsBlocked}>
                {notificationsBlocked
                  ? (isDesktop ? 'Turned off in System Settings › Notifications' : 'Blocked in your browser settings')
                  : 'When a break uses up your balance'}
              </span>
            </span>
            <button
              class="switch"
              class:on={state.notifyBreakOver}
              role="switch"
              aria-checked={state.notifyBreakOver}
              aria-labelledby="notify-label"
              onclick={() => setNotifyBreakOver(!state.notifyBreakOver)}
            ><span class="knob"></span></button>
          </div>

          {#if isDesktop}
          <div class="setting">
            <span class="setting-text">
              <span class="setting-name" id="pin-label">Always on Top</span>
              <span class="setting-hint">Pin this window so it’s always visible</span>
            </span>
            <button
              class="switch"
              class:on={state.alwaysOnTop}
              role="switch"
              aria-checked={state.alwaysOnTop}
              aria-labelledby="pin-label"
              onclick={() => setAlwaysOnTop(!state.alwaysOnTop)}
            ><span class="knob"></span></button>
          </div>

          <div class="setting">
            <label class="setting-text" for="trayMode">
              <span class="setting-name">Menu Bar Text</span>
            </label>
            <span class="select-field">
              <select id="trayMode" bind:value={state.trayMode} onchange={() => { saveState(state); updateTray(); }}>
                <option value="icon">None (icon only)</option>
                <option value="breakBalance">Break balance</option>
                <option value="currentPeriod">Current period</option>
                <option value="totalSession">Total work</option>
                <option value="longBreak">Bonus break progress</option>
              </select>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 10 L12 14 L16 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </span>
          </div>
          {/if}
        </div>
      </div>

      {#if appVersion}
        <p class="settings-footer">Fermata {appVersion}</p>
      {/if}
    </section>
  {/if}

  {#if confirmingEnd}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="confirm" transition:fade={{ duration: 120 }} onclick={(e) => { if (e.target === e.currentTarget) confirmingEnd = false; }}>
      <div class="confirm-card" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-detail">
        <span class="confirm-mark">{@render endIcon()}</span>
        <h2 id="confirm-title" class="confirm-title">End this session?</h2>
        <p id="confirm-detail" class="confirm-detail">
          {state.workElapsed > 0 ? `${formatDuration(state.workElapsed)} of work` : 'It'} will be saved to your stats, and the timers start fresh.
        </p>
        <div class="confirm-actions">
          <button class="preset" onclick={() => confirmingEnd = false}>Keep Going</button>
          <!-- svelte-ignore a11y_autofocus -->
          <button class="preset primary" onclick={confirmEndSession} autofocus>End Session</button>
        </div>
      </div>
    </div>
  {/if}

  {#if endAnimation}
    <button class="session-end" onclick={skipEndAnimation} aria-label="Session ended. Show the summary.">
      <span class="end-panel left"><span class="end-line thin"></span></span>
      <span class="end-panel right"><span class="end-line thick"></span></span>
      <span class="end-title">Fine</span>
    </button>
  {/if}

  {#if tourStep && appEl}
    <Tour
      step={tourStep}
      index={tourIndex ?? 0}
      total={tourSteps.length}
      root={appEl}
      hidden={!!celebration || fastForwarding}
      resting={tourResting}
      onnext={nextTourStep}
      onskip={endTour}
    />
  {/if}

  {#if celebration}
    <button class="celebration" onclick={dismissCelebration} out:fade={{ duration: 350 }} aria-label="Bonus break earned. Dismiss.">
      {#each celebration.symbols as symbol}
        <span class="floating-symbol" style={symbol.style}>
          {#if symbol.icon === 'note'}
            {@render noteIcon()}
          {:else if symbol.icon === 'quarter'}
            {@render quarterRestIcon()}
          {:else}
            {@render fermataIcon()}
          {/if}
        </span>
      {/each}
      <span class="celebration-mark">{@render wholeRestIcon()}</span>
      <span class="celebration-title">Bonus break earned</span>
      <span class="celebration-detail">{minutesText(celebration.minutes)} added to your break balance</span>
    </button>
  {/if}
</main>

<style>
  .app {
    --bg: #0c0c0c;
    --fg: #f4f4f2;
    --muted: #8c8c8a;
    --line: #2a2a2a;
    --hover: #1a1a1a;
    --negative: #ff6b6b;
    /* Stats: work and break, kept apart from the negative balance red */
    --work: #63b77c;
    --rest: #e7834a;

    --serif: "Iowan Old Style", "Palatino", "Palatino Linotype", "Book Antiqua", Georgia, serif;

    position: relative;
    width: 100vw;
    height: 100vh;
    display: flex;
    flex-direction: column;
    padding: 10px 14px 14px;
    background: var(--bg);
    color: var(--fg);
    font-family: var(--serif);
    border-radius: 16px;
    border: 1px solid var(--line);
    overflow: hidden;
  }

  /* Web version: a card on the page instead of a whole window */
  .app.web {
    width: min(470px, 100%);
    height: auto;
    min-height: 310px;
  }

  /* Plenty of room on a desktop browser, so show it larger */
  @media (min-width: 900px) and (min-height: 620px) {
    .app.web { zoom: 1.35; }
  }

  /* Touchscreens can't hover to reveal these. (Not a width rule: the Mac
     window is 470px wide and would match it.) */
  @media (hover: none) {
    .app .chrome-btn { opacity: 1; }
  }

  /* Touchscreens can't hover the progress bar either */
  @media (hover: none) {
    .app .progress-time { opacity: 1; }
  }

  .app[data-theme="light"] {
    --bg: #fbfbf9;
    --fg: #111111;
    --muted: #767674;
    --line: #dcdcda;
    --hover: #efefed;
    --negative: #d92d20;
    --work: #2f9a56;
    --rest: #d9692c;
  }

  button {
    font-family: inherit;
    color: inherit;
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
  }

  /* Keep keyboard focus rings black and white instead of the system accent color */
  button:focus-visible {
    outline: 1px solid var(--muted);
    outline-offset: 2px;
  }

  svg { display: block; width: 100%; height: 100%; }

  /* Update banner: inverted colors (white in dark mode, black in light) so it stands out */
  .update-banner {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: -10px -14px 4px;
    padding: 6px 8px 6px 16px;
    background: var(--fg);
    color: var(--bg);
    font-size: 0.8rem;
  }

  .banner-text {
    flex: 1;
    font-style: italic;
  }

  .banner-version {
    font-style: normal;
    opacity: 0.7;
    margin-left: 2px;
  }

  .banner-action {
    padding: 3px 11px;
    font-size: 0.75rem;
    background: var(--bg);
    color: var(--fg);
    border-radius: 999px;
    transition: opacity 0.15s ease;
  }

  .banner-action:hover { opacity: 0.85; }
  .banner-action:disabled { opacity: 0.6; cursor: default; }

  .banner-later {
    padding: 3px 6px;
    font-size: 0.75rem;
    font-style: italic;
    opacity: 0.75;
    transition: opacity 0.15s ease;
  }

  .banner-later:hover { opacity: 1; }

  /* Header: no banner, just floating controls */
  header {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    height: 38px;
  }

  .header-right {
    display: flex;
    justify-content: flex-end;
    gap: 2px;
  }

  .chrome-btn {
    position: relative;
    width: 26px;
    height: 26px;
    padding: 4px;
    border-radius: 7px;
    color: var(--muted);
    opacity: 0;
    transition: opacity 0.18s ease, color 0.15s ease, background 0.15s ease;
  }

  .app:hover .chrome-btn { opacity: 1; }

  /* Until the mouse moves after the window reopens, show nothing as hovered */
  .app.hover-stale .chrome-btn,
  .app.hover-stale:hover .chrome-btn { opacity: 0; background: none; }
  .app.hover-stale .tip { display: none; }
  .chrome-btn:hover { color: var(--fg); background: var(--hover); }
  .chrome-btn:focus-visible { opacity: 1; outline: 1px solid var(--muted); }
  .chrome-btn.menu-open { opacity: 1; color: var(--fg); background: var(--hover); }
  .chrome-btn.menu-open .tip { display: none; }

  /* Web version's menu, standing in for the Mac app's native one */
  .menu-anchor { position: relative; }

  .web-menu {
    position: absolute;
    top: calc(100% + 4px);
    right: 0;
    z-index: 5;
    display: flex;
    flex-direction: column;
    min-width: 150px;
    padding: 5px;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 10px;
    box-shadow: 0 10px 24px rgba(0, 0, 0, 0.25);
  }

  .web-menu button,
  .web-menu a {
    padding: 5px 9px;
    font-size: 0.85rem;
    text-align: left;
    text-decoration: none;
    color: var(--fg);
    border-radius: 6px;
  }

  .web-menu button:hover,
  .web-menu a:hover { background: var(--hover); }

  .web-menu-rule {
    height: 1px;
    margin: 4px 5px;
    background: var(--line);
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 9px;
    pointer-events: none;
  }

  .brand-mark { width: 28px; height: 28px; }

  h1 {
    margin: 0;
    font-size: 1.45rem;
    font-weight: 400;
    font-style: italic;
    letter-spacing: 0.04em;
  }

  .eyebrow {
    font-size: 0.66rem;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--muted);
  }

  /* Main view */
  .main-view {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    padding-top: 2px;
  }

  .balance {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
  }

  .balance-value {
    font-size: 3.75rem;
    line-height: 1;
    font-weight: 400;
    font-variant-numeric: lining-nums tabular-nums;
    letter-spacing: -0.01em;
  }

  /* After the bonus break reward closes, draw the eye to the new balance */
  .balance-value.pop { animation: balance-pop 0.7s ease; }

  /* The one color in the app: a negative balance means you're over on breaks */
  .balance-value.negative { color: var(--negative); }

  /* Paused: the timers dim, like the menu bar icon */
  .balance-value,
  .stat-value { transition: opacity 0.2s ease; }
  .main-view.paused .balance-value,
  .main-view.paused .stat-value,
  .main-view.paused .progress { opacity: 0.4; }

  @keyframes balance-pop {
    40% { transform: scale(1.1); }
  }

  .stats {
    display: flex;
    align-items: center;
    gap: 28px;
  }

  .stat {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1px;
    min-width: 110px;
  }

  .stat-value {
    font-size: 1.25rem;
    font-variant-numeric: lining-nums tabular-nums;
  }

  .stat-divider {
    width: 1px;
    height: 28px;
    background: var(--line);
  }

  .progress-row {
    display: grid;
    grid-template-columns: 1fr 60% 1fr;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 4px 0;
  }

  .progress {
    height: 4px;
    background: var(--line);
    border-radius: 2px;
    overflow: hidden;
    transition: height 0.15s ease;
  }

  /* Taller than the bar so it's easy to hover */
  .progress-hit {
    display: flex;
    align-items: center;
    height: 18px;
  }

  .progress-hit .progress { width: 100%; }

  .progress-hit:hover .progress { height: 6px; border-radius: 3px; }

  .progress-time {
    font-size: 0.72rem;
    color: var(--muted);
    font-variant-numeric: lining-nums tabular-nums;
    white-space: nowrap;
    opacity: 0;
    transition: opacity 0.15s ease, color 0.15s ease;
  }

  /* The times show while hovering the bar, and stay while moving to the right one to click it */
  .progress-row:has(.progress-hit:hover) .progress-time,
  .progress-row:has(.progress-time.end:hover) .progress-time,
  .progress-time:focus-visible { opacity: 1; }

  .progress-time.start { justify-self: end; }
  .progress-time.end { justify-self: start; }
  .progress-time.end:hover { color: var(--fg); }

  /* The tour's bonus step: the bar's progress glows to draw the eye */
  .progress.glow {
    overflow: visible;
    animation: progress-glow 1.6s ease-in-out infinite;
  }

  .progress.glow .progress-fill { border-radius: 2px; }
  .main-view.paused .progress.glow { opacity: 1; }

  /* Above the tour's dimming, so the glow shows outside the spotlight */
  .progress-row.lifted {
    position: relative;
    z-index: 13;
    pointer-events: none;
  }

  @keyframes progress-glow {
    50% {
      height: 6px;
      box-shadow: 0 0 10px 1px color-mix(in srgb, var(--fg) 45%, transparent);
    }
  }

  .progress-fill {
    height: 100%;
    background: var(--fg);
    transition: width 0.3s ease;
  }

  .controls {
    display: flex;
    gap: 22px;
    padding-bottom: 12px;
  }

  /* Serif colons sit low, near the x-height; lift them to the middle of the digits */
  .colon {
    display: inline-block;
    transform: translateY(-0.1em);
  }

  .control {
    position: relative;
    width: 46px;
    height: 46px;
    padding: 11px;
    border-radius: 50%;
    border: 1px solid var(--line);
    transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
  }

  .control:hover { background: var(--hover); border-color: var(--muted); }

  .control.active {
    background: var(--fg);
    color: var(--bg);
    border-color: var(--fg);
  }

  .tip {
    position: absolute;
    top: calc(100% + 4px);
    left: 50%;
    transform: translateX(-50%);
    font-size: 0.72rem;
    font-style: italic;
    color: var(--muted);
    white-space: nowrap;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.15s ease;
  }

  .control:hover .tip { opacity: 1; }

  .icon-normal,
  .icon-pause { display: block; width: 100%; height: 100%; }
  .icon-pause { display: none; }
  .control.active:hover .icon-normal { display: none; }
  .control.active:hover .icon-pause { display: block; }

  .chrome-btn:disabled { cursor: default; }
  .chrome-btn:disabled:hover { color: var(--muted); background: none; }
  .app:hover .chrome-btn:disabled { opacity: 0.35; }
  .chrome-btn:disabled .tip { display: none; }

  /* Summary and stats: anything that doesn't fit scrolls */
  .scroll-view {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding-top: 2px;
    scrollbar-width: none;
  }

  .scroll-view::-webkit-scrollbar { display: none; }

  /* Header tips wait 1.5s before fading in, and vanish right away on mouse out */
  .chrome-btn:hover .tip {
    opacity: 1;
    transition-delay: 1.5s;
  }

  /* Once a tip has shown, the next button's shows right away */
  .app.tips-warm .chrome-btn:hover .tip { transition-delay: 0s; }

  /* Corner buttons: anchor tips to the outer edge so they stay inside the window */
  .tip-start {
    left: 0;
    transform: none;
  }

  .tip-end {
    left: auto;
    right: 0;
    transform: none;
  }

  /* How It Works: a short pitch and the way into the tour */
  .intro-view {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    padding-bottom: 8px;
    text-align: center;
  }

  .intro-symbols {
    display: flex;
    gap: 14px;
    margin-bottom: 6px;
    color: var(--muted);
  }

  .intro-symbols span { width: 22px; height: 22px; }

  .intro-lead {
    margin: 0;
    font-size: 1.3rem;
    font-style: italic;
  }

  .intro-sub {
    margin: 0 0 14px;
    font-size: 0.8rem;
    color: var(--muted);
  }

  .show-me {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 9px 22px 9px 18px;
    font-size: 1rem;
    font-style: italic;
    background: var(--fg);
    color: var(--bg);
    border-radius: 999px;
    animation: show-me-glow 2.4s ease-in-out infinite;
    transition: transform 0.15s ease;
  }

  .show-me svg { width: 15px; height: 15px; }
  .show-me:hover { transform: scale(1.04); }
  .show-me:active { transform: scale(0.98); }

  /* A soft halo that breathes, to invite the click */
  @keyframes show-me-glow {
    0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--fg) 30%, transparent); }
    50% { box-shadow: 0 0 0 7px color-mix(in srgb, var(--fg) 0%, transparent); }
  }

  .intro-skip {
    margin-top: 8px;
    font-size: 0.76rem;
    font-style: italic;
    color: var(--muted);
    transition: color 0.15s ease;
  }

  .intro-skip:hover { color: var(--fg); }

  .header-group {
    display: flex;
    gap: 2px;
  }

  /* The tour points at the header buttons, so keep them in view */
  .app.touring .chrome-btn { opacity: 1; }

  /* Footer row of the late start view */
  .guide-footer .preset { flex-shrink: 0; white-space: nowrap; }

  .guide-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  /* Bonus break reward: the window floods with the inverse color while symbols
     drift up behind a whole rest settling onto its line */
  .celebration {
    position: absolute;
    inset: 0;
    z-index: 10;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    overflow: hidden;
    background: var(--fg);
    color: var(--bg);
    cursor: pointer;
    animation: celebration-flood 0.7s cubic-bezier(0.22, 1, 0.36, 1);
  }

  @keyframes celebration-flood {
    from { clip-path: circle(0% at 50% 45%); }
    to { clip-path: circle(120% at 50% 45%); }
  }

  .floating-symbol {
    position: absolute;
    bottom: -40px;
    width: var(--size);
    height: var(--size);
    opacity: 0;
    animation: symbol-float var(--duration) ease-out var(--delay) forwards;
  }

  @keyframes symbol-float {
    15% { opacity: 0.45; }
    70% { opacity: 0.35; }
    to {
      opacity: 0;
      transform: translate(var(--drift), -340px) rotate(var(--spin));
    }
  }

  .celebration-mark {
    position: relative;
    width: 76px;
    height: 76px;
    animation: rest-settle 0.8s cubic-bezier(0.34, 1.56, 0.64, 1) 0.25s backwards;
  }

  @keyframes rest-settle {
    from {
      opacity: 0;
      transform: translateY(-46px) scale(0.7);
    }
  }

  .celebration-title,
  .celebration-detail {
    position: relative;
    animation: celebration-rise 0.5s ease-out backwards;
  }

  .celebration-title {
    font-size: 1.85rem;
    font-style: italic;
    letter-spacing: 0.02em;
    animation-delay: 0.55s;
  }

  .celebration-detail {
    font-size: 0.88rem;
    opacity: 0.85;
    animation-delay: 0.75s;
  }

  @keyframes celebration-rise {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }

  /* Session end: the final barline. The window is split just left of its
     center, in the gap between the thin and thick lines, so each panel carries
     one line as they slide apart. */
  .session-end {
    position: absolute;
    inset: 0;
    z-index: 10;
    overflow: hidden;
    cursor: pointer;
    animation: celebration-flood 0.7s cubic-bezier(0.22, 1, 0.36, 1);
  }

  .end-panel {
    position: absolute;
    top: 0;
    bottom: 0;
    background: var(--fg);
  }

  /* Full shorthand on each panel: a shorthand without a name gets minified
     to "animation: none" in the release build, which dropped the split */

  .end-panel.left {
    left: 0;
    width: calc(50% - 3.5px);
    animation: end-split-left 0.75s cubic-bezier(0.65, 0, 0.35, 1) 1.75s forwards;
  }

  .end-panel.right {
    right: 0;
    width: calc(50% + 3.5px);
    animation: end-split-right 0.75s cubic-bezier(0.65, 0, 0.35, 1) 1.75s forwards;
  }

  @keyframes end-split-left { to { transform: translateX(-100%); } }
  @keyframes end-split-right { to { transform: translateX(100%); } }

  .end-line {
    position: absolute;
    top: 45%;
    height: 76px;
    margin-top: -38px;
    background: var(--bg);
    animation: rest-settle 0.8s cubic-bezier(0.34, 1.56, 0.64, 1) 0.25s backwards;
  }

  .end-line.thin { right: 3px; width: 3px; }
  .end-line.thick { left: 3px; width: 10px; }

  .end-title {
    position: absolute;
    left: 0;
    right: 0;
    top: calc(45% + 50px);
    font-size: 1.85rem;
    font-style: italic;
    letter-spacing: 0.02em;
    text-align: center;
    color: var(--bg);
    animation:
      celebration-rise 0.5s ease-out 0.55s backwards,
      end-title-out 0.3s ease-in 1.5s forwards;
  }

  @keyframes end-title-out { to { opacity: 0; transform: translateY(-4px); } }

  @media (prefers-reduced-motion: reduce) {
    .session-end { display: none; }
    .celebration,
    .celebration-mark,
    .celebration-title,
    .celebration-detail,
    .balance-value.pop,
    .show-me { animation: none; }
    .floating-symbol { display: none; }
  }

  .forgot-link {
    justify-self: center;
    font-size: 0.74rem;
    font-style: italic;
    color: var(--muted);
    white-space: nowrap;
    transition: color 0.15s ease;
  }

  .forgot-link:hover { color: var(--fg); }

  /* Late start */
  .backdate-view {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 14px;
    padding-bottom: 10px;
  }

  .backdate-title {
    margin: 0;
    font-size: 1.15rem;
    font-weight: 400;
    font-style: italic;
    text-align: center;
  }

  .backdate-options {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 10px;
  }

  .chips { display: flex; gap: 6px; }

  .chip {
    padding: 4px 10px;
    font-size: 0.78rem;
    border: 1px solid var(--line);
    border-radius: 999px;
    white-space: nowrap;
    transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
  }

  .chip:hover { background: var(--hover); border-color: var(--muted); }
  .chip.selected { background: var(--fg); color: var(--bg); border-color: var(--fg); }

  .backdate-at { display: flex; align-items: center; gap: 8px; }

  .backdate-or { font-size: 0.78rem; font-style: italic; color: var(--muted); }

  .backdate-time {
    width: auto;
    font-variant-numeric: lining-nums tabular-nums;
    color-scheme: inherit;
  }

  .app[data-theme="dark"] .backdate-time { color-scheme: dark; }

  .backdate-hint { text-align: center; }
  .backdate-hint.problem { color: var(--negative); font-style: normal; }

  .preset:disabled { opacity: 0.4; cursor: default; }
  .preset:disabled:hover { background: none; border-color: var(--line); }

  /* Settings view: grouped lists, like the system's own settings */
  .settings-view {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding-bottom: 2px;
  }

  .settings-heading {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    padding: 0 2px 4px;
  }

  .settings-heading h2 {
    margin: 0;
    font-weight: 400;
  }

  .settings-reset {
    font-size: 0.7rem;
    font-style: italic;
    color: var(--muted);
    transition: color 0.15s ease;
  }

  .settings-reset:hover { color: var(--fg); }

  .settings-list {
    border: 1px solid var(--line);
    border-radius: 10px;
  }

  .setting {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 36px;
    padding: 4px 12px;
  }

  .setting + .setting { border-top: 1px solid var(--line); }

  .setting-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .setting-name { font-size: 0.84rem; }

  .setting-hint {
    font-size: 0.68rem;
    font-style: italic;
    color: var(--muted);
  }

  .setting-hint.problem { color: var(--negative); }

  .hint {
    font-size: 0.7rem;
    font-style: italic;
    color: var(--muted);
  }

  .settings-footer {
    margin: 0;
    text-align: center;
    font-size: 0.66rem;
    font-style: italic;
    color: var(--muted);
  }

  /* Number with its unit, right-aligned in the row */
  .number-field {
    display: flex;
    align-items: baseline;
    gap: 5px;
    flex-shrink: 0;
  }

  .number-field input {
    width: 40px;
    text-align: right;
    font-variant-numeric: lining-nums tabular-nums;
  }

  .unit {
    width: 22px;
    font-size: 0.74rem;
    font-style: italic;
    color: var(--muted);
  }

  /* No spinner arrows; the field is small and typing is quicker */
  .number-field input::-webkit-outer-spin-button,
  .number-field input::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
  .number-field input { -moz-appearance: textfield; appearance: textfield; }

  .select-field {
    position: relative;
    display: flex;
    align-items: center;
    flex-shrink: 0;
  }

  .select-field select {
    width: auto;
    padding: 3px 18px 3px 0;
    border-bottom: none;
    text-align: right;
    text-align-last: right;
    font-size: 0.82rem;
    color: var(--muted);
    transition: color 0.15s ease;
  }

  .select-field:hover select,
  .select-field select:focus { color: var(--fg); }

  .select-field svg {
    position: absolute;
    right: 0;
    width: 14px;
    height: 14px;
    color: var(--muted);
    pointer-events: none;
  }

  /* On/off switch: filled in the text color when on */
  .switch {
    position: relative;
    flex-shrink: 0;
    width: 36px;
    height: 21px;
    border-radius: 999px;
    background: var(--line);
    transition: background 0.2s ease;
  }

  .switch .knob {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 17px;
    height: 17px;
    padding: 3px;
    border-radius: 50%;
    background: var(--muted);
    color: var(--muted);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
    transition: transform 0.2s cubic-bezier(0.3, 0.7, 0.4, 1), color 0.2s ease;
  }

  .switch.on { background: var(--fg); }
  .switch.on .knob { transform: translateX(15px); background: var(--bg); color: var(--fg); }
  .app[data-theme="light"] .switch:not(.on) .knob { background: #fff; }
  .switch:hover:not(.on) { background: color-mix(in srgb, var(--line) 70%, var(--muted)); }

  /* Light: a sun on a white knob; dark: a moon on a dark one */
  .theme-switch:not(.on) .knob { background: #fff; color: #d9a43a; }
  .theme-switch.on .knob { color: var(--fg); }
  .app[data-theme="light"] .theme-switch { background: var(--line); }

  .preset {
    padding: 5px 10px;
    font-size: 0.78rem;
    font-style: italic;
    border: 1px solid var(--line);
    border-radius: 8px;
    transition: background 0.15s ease, border-color 0.15s ease;
  }

  .preset:hover { background: var(--hover); border-color: var(--muted); }

  .preset.primary {
    background: var(--fg);
    color: var(--bg);
    border-color: var(--fg);
  }

  .preset.primary:hover { opacity: 0.88; background: var(--fg); }

  select,
  input {
    width: 100%;
    min-width: 0;
    font-family: inherit;
    font-size: 0.9rem;
    color: var(--fg);
    background: transparent;
    border: none;
    border-bottom: 1px solid var(--line);
    border-radius: 0;
    padding: 3px 0;
    outline: none;
    appearance: none;
  }

  select { cursor: pointer; }
  select option { color: #111; }
  select:focus,
  input:focus { border-bottom-color: var(--fg); }

  /* End session confirmation */
  .confirm {
    position: absolute;
    inset: 0;
    z-index: 9;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    background: color-mix(in srgb, var(--bg) 72%, transparent);
    backdrop-filter: blur(3px);
    -webkit-backdrop-filter: blur(3px);
  }

  .confirm-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    width: 280px;
    padding: 16px 18px 14px;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 14px;
    box-shadow: 0 14px 34px rgba(0, 0, 0, 0.3);
    text-align: center;
  }

  .confirm-mark {
    width: 26px;
    height: 26px;
    color: var(--muted);
  }

  .confirm-title {
    margin: 0;
    font-size: 1.1rem;
    font-weight: 400;
    font-style: italic;
  }

  .confirm-detail {
    margin: 0 0 8px;
    font-size: 0.76rem;
    line-height: 1.35;
    color: var(--muted);
  }

  .confirm-actions {
    display: flex;
    gap: 8px;
  }
</style>
