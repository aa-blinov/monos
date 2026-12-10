import { render, screen } from '@testing-library/svelte';
import { beforeEach, expect, test, vi } from 'vitest';
import PropertiesPanel from './PropertiesPanel.svelte';
import { locale, uiText } from '../lib/strings.js';

beforeEach(() => {
  locale.set('en');
});

function mount(props = {}) {
  return render(PropertiesPanel, {
    filePath: 'notes/Doc.md',
    properties: [{ key: 'status', value: 'open', type: 'text' }],
    panelClass: 'panel',
    labelClass: 'panel-label',
    focusAction: () => {},
    ...props,
  });
}

test('панель показывает свои поля заметки и подсказку', () => {
  mount();
  expect(screen.getByTestId('property-panel').dataset.panel).toBe('properties');
  expect(screen.getByTestId('note-properties')).toBeTruthy();
  expect(document.body.textContent).toContain(uiText.properties.hint);
  expect(screen.getAllByTestId('note-property')).toHaveLength(1);
});

test('фокусное действие применяется к корню панели', () => {
  const focusAction = vi.fn();
  mount({ focusAction });
  expect(focusAction.mock.calls[0][0]).toBe(screen.getByTestId('property-panel'));
  expect(screen.getByTestId('property-panel').getAttribute('aria-label')).toBe(uiText.properties.title);
});
