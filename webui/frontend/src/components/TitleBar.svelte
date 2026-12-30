<script>
  /**
   * Window chrome controller on macOS and Windows, where the system's own bar is hidden.
   *
   * Integrated into the app's single 56px top bar by default (zero extra height above the header).
   * Screens without an app top bar (auth/loading) pass `standalone` to render a borderless drag strip.
   * In a browser and on Linux nothing is activated or rendered.
   */
  import { onDestroy, onMount } from 'svelte';

  /** Kept for backwards compatibility; unused in integrated mode. */
  export let title = '';
  /** When true, render a borderless 56px drag strip for screens without an app top bar. */
  export let standalone = false;

  const bridge = typeof window !== 'undefined' ? window.monosWindow : null;
  const active = Boolean(bridge?.customTitleBar);
  const platform = bridge?.platform || '';

  let probe;
  let fullScreen = false;
  let observer;
  let stopFullScreen = () => {};

  // The Windows buttons are drawn by the system; they take the page's top-bar colours, so a theme change repaints them.
  function sendColors() {
    if (!probe || platform !== 'win32') return;
    const style = getComputedStyle(probe);
    bridge.setTitleBarColors({ color: style.backgroundColor, symbolColor: style.color });
  }

  onMount(() => {
    if (!active) return;
    void title;
    document.documentElement.dataset.customTitlebar = platform;
    sendColors();
    observer = new MutationObserver(sendColors);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-mode'] });
    stopFullScreen = bridge.onFullScreen?.((on) => {
      fullScreen = Boolean(on);
      if (fullScreen) document.documentElement.dataset.windowFullscreen = 'true';
      else delete document.documentElement.dataset.windowFullscreen;
    }) || (() => {});
  });

  onDestroy(() => {
    observer?.disconnect();
    stopFullScreen();
    delete document.documentElement.dataset.customTitlebar;
    delete document.documentElement.dataset.windowFullscreen;
    document.documentElement.style.removeProperty('--titlebar-offset');
  });
</script>

{#if active}
  <span bind:this={probe} class="title-bar-probe" aria-hidden="true"></span>
  {#if standalone}
    <div
      class="title-bar-standalone"
      data-testid="title-bar"
      data-platform={platform}
      data-fullscreen={fullScreen ? 'true' : undefined}
    ></div>
  {/if}
{/if}

<style>
  .title-bar-probe {
    position: fixed;
    width: 0;
    height: 0;
    overflow: hidden;
    pointer-events: none;
    visibility: hidden;
    background: var(--bg-primary);
    color: var(--text-secondary);
  }
  .title-bar-standalone {
    flex: none;
    height: 3.5rem;
    -webkit-app-region: drag;
    user-select: none;
    -webkit-user-select: none;
  }
</style>
