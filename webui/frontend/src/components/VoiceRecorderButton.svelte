<script>
  import { createEventDispatcher, onDestroy } from 'svelte';
  import { AudioLines, Square } from 'lucide-svelte';
  import { IconButton } from '@monos/ui';
  import { localizedText } from '../lib/strings.js';

  const dispatch = createEventDispatcher();
  const supported = typeof window !== 'undefined'
    && typeof navigator !== 'undefined'
    && Boolean(navigator.mediaDevices?.getUserMedia)
    && typeof window.MediaRecorder === 'function';

  export let showMobileLabel = false;
  let recording = false;
  let elapsed = 0;
  let mediaRecorder = null;
  let stream = null;
  let chunks = [];
  let timer = null;
  let destroyed = false;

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
    if (mediaRecorder) {
      mediaRecorder.ondataavailable = null;
      mediaRecorder.onstop = null;
    }
    mediaRecorder = null;
  }

  async function toggle() {
    if (!supported || destroyed) return;
    if (recording) {
      mediaRecorder?.stop();
      return;
    }
    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (destroyed) {
        nextStream.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = nextStream;
      const mimeType = MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')
        ? 'audio/ogg;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
            ? 'audio/webm;codecs=opus'
            : '';
      chunks = [];
      mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecorder.ondataavailable = (ev) => { if (ev.data?.size > 0) chunks.push(ev.data); };
      mediaRecorder.onstop = () => {
        if (destroyed) {
          cleanup();
          return;
        }
        const type = mediaRecorder?.mimeType || 'audio/webm';
        const ext = type.includes('ogg') ? 'ogg' : type.includes('mp4') ? 'm4a' : 'webm';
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
      dispatch('error', $localizedText.editor.micError);
    }
  }

  onDestroy(() => {
    destroyed = true;
    if (mediaRecorder) {
      mediaRecorder.onstop = null;
      if (recording && mediaRecorder.state !== 'inactive') {
        try { mediaRecorder.stop(); } catch { /* ignore */ }
      }
    }
    cleanup();
  });
</script>

{#if supported}
  <div class="inline-flex items-center gap-1" data-keep-page={recording}>
    <IconButton
      bare
      type="button"
      data-testid="voice-record-button"
      label={recording
        ? $localizedText.dictation.stopAudioFile
        : $localizedText.dictation.recordAudioFile}
      class="inline-flex h-7 max-sm:h-11 max-sm:min-w-11 {showMobileLabel ? 'max-sm:flex-col max-sm:justify-center max-sm:gap-0.5' : ''} items-center gap-1 rounded-ui px-1.5 text-xs transition {recording ? 'bg-[color-mix(in_srgb,var(--red)_18%,transparent)] text-[var(--red-text)]' : 'text-[var(--text-secondary)] hover:bg-[color-mix(in_srgb,var(--bg-secondary)_60%,transparent)] hover:text-[var(--text-primary)]'}"
      on:click={toggle}
    >
      {#if recording}
        <Square size="12" strokeWidth="1.7" fill="currentColor" aria-hidden="true" />
        <span class="tabular-nums">{formatTime(elapsed)}</span>
      {:else}
        <AudioLines size="14" strokeWidth="1.7" aria-hidden="true" />
        {#if showMobileLabel}
          <span class="hidden max-sm:inline max-w-full truncate text-[length:var(--text-whisper)] leading-none">{$localizedText.editor.mobileAudio}</span>
        {/if}
      {/if}
    </IconButton>
  </div>
{/if}
