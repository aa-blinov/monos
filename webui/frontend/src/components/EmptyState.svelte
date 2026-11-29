<script>
  /**
   * Пустой экран: заголовок и объяснение. Одна форма на всё приложение — в корзине и на карте так уже было, а в
   * избранном и вложениях стояла голая строка текста, и три экрана читались как три разных приложения.
   *
   * Ни пунктирной рамки, ни картинки: пустой экран не должен весить как карточка, которую надо заполнить.
   */
  import { createEventDispatcher } from 'svelte';

  export let title = '';
  export let hint = '';
  /** Действие внизу — когда из пустого состояния есть очевидный шаг. */
  export let actionLabel = '';

  const dispatch = createEventDispatcher();
</script>

<div class="mx-auto max-w-md py-16 text-center" data-testid="empty-state">
  <p class="font-serif text-xl tracking-tight text-[var(--text-primary)]">{title}</p>
  {#if hint}
    <p class="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">{hint}</p>
  {/if}
  {#if actionLabel}
    <button
      type="button"
      class="mt-4 min-h-9 rounded-ui text-xs font-bold uppercase tracking-[0.12em] text-[var(--text-primary)] transition hover:opacity-60"
      on:click={() => dispatch('action')}
    >{actionLabel}</button>
  {/if}
</div>
