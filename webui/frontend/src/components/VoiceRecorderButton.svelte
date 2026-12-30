<script>
  import { createEventDispatcher, onDestroy } from 'svelte';
  import { Mic, Square } from 'lucide-svelte';
  import { IconButton } from '@monos/ui';

  const dispatch = createEventDispatcher();
  const supported = typeof window !== 'undefined'
    && typeof navigator !== 'undefined'
    && Boolean(navigator.mediaDevices?.getUserMedia)
    && typeof window.MediaRecorder === 'function';

  let recording = false;
  let elapsed = 0;
  let mediaRecorder = null;
  let stream = null;
  let chunks = [];
  let timer = null;

  function formatTime(sec) {
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function cleanup() {
    clearInterval(timer);
    timer = null;
    elapsed = 0;
    recording = false;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    mediaRecorder = null;
  }

  async function toggle() {
    if (!supported) return;
    if (recording) {
      mediaRecorder?.stop();
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';
      chunks = [];
      mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecorder.ondataavailable = (ev) => { if (ev.data?.size > 0) chunks.push(ev.data); };
      mediaRecorder.onstop = () => {
        const type = mediaRecorder?.mimeType || 'audio/webm';
        const ext = type.includes('mp4') ? 'm4a' : 'webm';
        const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
        const blob = new Blob(chunks, { type });
        cleanup();
        if (blob.size > 0) {
          dispatch('recorded', new File([blob], `voice-${stamp}.${ext}`, { type }));
        }
      };
      mediaRecorder.start();
      recording = true;
      elapsed = 0;
      timer = setInterval(() => { elapsed += 1; }, 1000);
    } catch {
      cleanup();
    }
  }

  onDestroy(() => {
    if (recording) mediaRecorder?.stop();
    cleanup();
  });
</script>

{#if supported}
  <div class="inline-flex items-center gap-1">
    <IconButton
      bare
      type="button"
      data-testid="voice-record-button"
      label={recording ? 'Stop voice recording' : 'Record voice memo'}
      class="inline-flex h-7 items-center gap-1 rounded-ui px-1.5 text-xs transition {recording ? 'bg-[color-mix(in_srgb,var(--red)_18%,transparent)] text-[var(--red-text)]' : 'text-[var(--text-secondary)] hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)]'}"
      on:click={toggle}
    >
      {#if recording}
        <Square size="12" strokeWidth="1.7" fill="currentColor" aria-hidden="true" />
        <span class="tabular-nums">{formatTime(elapsed)}</span>
      {:else}
        <Mic size="14" strokeWidth="1.7" aria-hidden="true" />
      {/if}
    </IconButton>
  </div>
{/if}
