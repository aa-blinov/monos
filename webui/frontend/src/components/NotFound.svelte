<script>
  import { createEventDispatcher } from 'svelte';
  import { Button } from '@monos/ui';
  import { localizedText } from '../lib/strings.js';

  // An address the app has no page for: a mistyped or an old link. It says so and offers the way back, instead
  // of showing some other page as if nothing were wrong.
  const dispatch = createEventDispatcher();
</script>

<section class="h-full overflow-y-auto px-4 py-4 sm:py-6 lg:px-12 lg:py-8" data-testid="not-found">
  <div class="mx-auto flex max-w-5xl flex-wrap items-start justify-between gap-4">
    <div class="min-w-0 max-w-xl">
      <h1 class="font-serif text-3xl tracking-tight text-[var(--text-primary)]">{$localizedText.app.notFound.title}</h1>
      <p class="mt-3 text-sm leading-relaxed text-[var(--text-secondary)]">{$localizedText.app.notFound.text}</p>
    </div>
    <Button variant="primary" size="lg" class="ml-auto shrink-0" on:click={() => dispatch('home')} data-testid="not-found-home">{$localizedText.app.notFound.home}</Button>
  </div>
</section>
