<script>
  import { createEventDispatcher } from 'svelte';

  export let content = '';
  export let onUpdate = () => {};
  export let placeholder = '';
  export let notePath = '';
  export let onImageFile = null;
  export let onDocumentFile = null;
  export let editable = true;
  export let resolveImageSrc = (src) => src;
  export let resolveImagePath = () => '';

  const dispatch = createEventDispatcher();

  let currentContent = content;

  $: if (content !== currentContent) currentContent = content;
  $: Boolean(notePath);
  $: Boolean(onImageFile);
  $: Boolean(onDocumentFile);
  $: imageMatch = currentContent.match(/!\[[^\]]*]\(([^)]+)\)/);
  $: imageSource = imageMatch?.[1] || '';
  $: attachmentPath = imageSource ? (resolveImagePath(imageSource) || imageSource) : '';

  function handleInput(event) {
    if (!editable) {
      // A read-only surface never takes input, like the real editor's editable=false:
      // the DOM value snaps back and no update leaves the stub.
      event.currentTarget.value = currentContent;
      return;
    }
    currentContent = event.currentTarget.value;
    onUpdate(currentContent);
  }

  export function getMarkdown() {
    return currentContent;
  }

  export function setMarkdown(markdown) {
    currentContent = markdown || '';
  }
</script>

<div data-testid="rich-editor-stub">
  <textarea
    data-testid="rich-editor-input"
    {placeholder}
    value={currentContent}
    readonly={!editable}
    on:input={handleInput}
  ></textarea>
  {#if attachmentPath}
    <button
      type="button"
      on:click={() => dispatch('imageClick', { path: attachmentPath, src: imageSource, alt: '' })}
    >
      <img
        src={resolveImageSrc(imageSource)}
        alt=""
        data-attachment-path={attachmentPath}
      />
    </button>
  {/if}
</div>
