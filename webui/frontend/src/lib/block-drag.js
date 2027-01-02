import { Extension } from '@tiptap/core';
import { get } from 'svelte/store';
import { localizedText } from './strings.js';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';

export const blockDragKey = new PluginKey('monosBlockDrag');

/**
 * Pure ProseMirror transaction helper: moves top-level block `fromIndex` to `toIndex`.
 * Returns a new Transaction (or null if indexes are invalid / unchanged).
 */
export function moveTopLevelBlock(state, fromIndex, toIndex) {
  const count = state.doc.childCount;
  if (fromIndex < 0 || fromIndex >= count || toIndex < 0 || toIndex >= count || fromIndex === toIndex) {
    return null;
  }
  const nodes = [];
  for (let i = 0; i < count; i += 1) {
    nodes.push(state.doc.child(i));
  }
  const [moved] = nodes.splice(fromIndex, 1);
  nodes.splice(toIndex, 0, moved);

  let targetPos = 0;
  for (let i = 0; i < toIndex; i += 1) targetPos += nodes[i].nodeSize;

  const tr = state.tr.replaceWith(0, state.doc.content.size, nodes);
  const resolved = Math.min(targetPos + 1, tr.doc.content.size);
  try {
    tr.setSelection(TextSelection.near(tr.doc.resolve(resolved)));
  } catch {
    // Non-text block selection fallback
  }
  return tr;
}

/** Moves the top-level block containing the current selection up (-1) or down (+1). */
export function moveCurrentBlockBy(view, delta) {
  if (!view || !view.state || !delta) return false;
  const { $from } = view.state.selection;
  if ($from.depth < 1) return false;
  const fromIndex = $from.index(0);
  const toIndex = fromIndex + delta;
  const tr = moveTopLevelBlock(view.state, fromIndex, toIndex);
  if (!tr) return false;
  view.dispatch(tr.scrollIntoView());
  return true;
}

function blockIndexAtY(view, clientY) {
  const doc = view.state.doc;
  let pos = 0;
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i < doc.childCount; i += 1) {
    const child = doc.child(i);
    const dom = view.nodeDOM(pos);
    if (dom && typeof dom.getBoundingClientRect === 'function') {
      const rect = dom.getBoundingClientRect();
      if (clientY >= rect.top && clientY <= rect.bottom) return i;
      const dist = Math.min(Math.abs(clientY - rect.top), Math.abs(clientY - rect.bottom));
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    pos += child.nodeSize;
  }
  return bestIdx;
}

export const BlockDragHandle = Extension.create({
  name: 'blockDragHandle',

  addKeyboardShortcuts() {
    return {
      'Alt-ArrowUp': () => moveCurrentBlockBy(this.editor?.view, -1),
      'Alt-ArrowDown': () => moveCurrentBlockBy(this.editor?.view, 1),
    };
  },

  addProseMirrorPlugins() {
    let draggingFrom = -1;
    let gripEl = null;
    let activeIdx = -1;
    let dropLineEl = null;

    function hideGrip() {
      if (gripEl) gripEl.style.opacity = '0';
    }
    function hideDropLine() {
      if (dropLineEl) dropLineEl.style.display = 'none';
    }

    return [
      new Plugin({
        key: blockDragKey,
        view(view) {
          if (typeof document === 'undefined' || typeof window === 'undefined') return {};
          if (window.matchMedia && !window.matchMedia('(pointer: fine)').matches) return {};

          const host = view.dom.parentElement;
          if (!host) return {};

          gripEl = document.createElement('button');
          gripEl.type = 'button';
          gripEl.draggable = true;
          gripEl.textContent = '⋮⋮';
          gripEl.setAttribute('aria-label', get(localizedText).richEditor.reorderBlock);
          gripEl.setAttribute('data-testid', 'block-drag-grip');
          gripEl.className = 'monos-block-grip';
          gripEl.style.cssText = 'position:absolute;z-index:20;opacity:0;cursor:grab;padding:2px 4px;border-radius:4px;font-size:12px;line-height:1;color:var(--text-tertiary);background:transparent;border:none;transition:opacity var(--ui-duration-fast) var(--ui-ease-out);';

          dropLineEl = document.createElement('div');
          dropLineEl.style.cssText = 'position:absolute;z-index:21;height:2px;left:16px;right:16px;background:var(--monos-cta);pointer-events:none;display:none;border-radius:2px;';

          host.appendChild(gripEl);
          host.appendChild(dropLineEl);

          const onDragStart = (event) => {
            if (activeIdx < 0 || !view.editable) {
              event.preventDefault();
              return;
            }
            draggingFrom = activeIdx;
            if (event.dataTransfer) {
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('application/x-monos-block', String(activeIdx));
            }
          };

          const onDragOver = (event) => {
            if (draggingFrom < 0 || !view.editable) return;
            event.preventDefault();
            const targetIdx = blockIndexAtY(view, event.clientY);
            if (targetIdx < 0) return;
            let pos = 0;
            for (let i = 0; i < targetIdx; i += 1) pos += view.state.doc.child(i).nodeSize;
            const dom = view.nodeDOM(pos);
            const hostRect = host.getBoundingClientRect();
            if (dom && typeof dom.getBoundingClientRect === 'function') {
              const rect = dom.getBoundingClientRect();
              const top = (targetIdx > draggingFrom ? rect.bottom : rect.top) - hostRect.top + host.scrollTop;
              dropLineEl.style.top = `${Math.round(top)}px`;
              dropLineEl.style.display = 'block';
            }
          };

          const onDrop = (event) => {
            if (draggingFrom < 0 || !view.editable) return;
            event.preventDefault();
            event.stopPropagation();
            const targetIdx = blockIndexAtY(view, event.clientY);
            const from = draggingFrom;
            draggingFrom = -1;
            hideDropLine();
            if (targetIdx >= 0 && targetIdx !== from) {
              const tr = moveTopLevelBlock(view.state, from, targetIdx);
              if (tr) view.dispatch(tr);
            }
          };

          const onDragEnd = () => {
            draggingFrom = -1;
            hideDropLine();
          };

          const onMouseMove = (event) => {
            if (!view.editable || draggingFrom >= 0) {
              if (!view.editable) hideGrip();
              return;
            }
            const idx = blockIndexAtY(view, event.clientY);
            if (idx < 0) { hideGrip(); return; }
            activeIdx = idx;
            let pos = 0;
            for (let i = 0; i < idx; i += 1) pos += view.state.doc.child(i).nodeSize;
            const dom = view.nodeDOM(pos);
            if (dom && typeof dom.getBoundingClientRect === 'function') {
              const rect = dom.getBoundingClientRect();
              const hostRect = host.getBoundingClientRect();
              gripEl.style.top = `${Math.round(rect.top - hostRect.top + host.scrollTop + 4)}px`;
              gripEl.style.left = `${Math.max(2, Math.round(rect.left - hostRect.left - 22))}px`;
              gripEl.style.opacity = '0.7';
            }
          };

          gripEl.addEventListener('dragstart', onDragStart);
          gripEl.addEventListener('dragend', onDragEnd);
          host.addEventListener('mousemove', onMouseMove);
          host.addEventListener('mouseleave', hideGrip);
          host.addEventListener('dragover', onDragOver);
          host.addEventListener('drop', onDrop);

          return {
            destroy() {
              gripEl?.removeEventListener('dragstart', onDragStart);
              gripEl?.removeEventListener('dragend', onDragEnd);
              host.removeEventListener('mousemove', onMouseMove);
              host.removeEventListener('mouseleave', hideGrip);
              host.removeEventListener('dragover', onDragOver);
              host.removeEventListener('drop', onDrop);
              gripEl?.remove();
              dropLineEl?.remove();
              gripEl = null;
              dropLineEl = null;
            },
          };
        },
      }),
    ];
  },
});
