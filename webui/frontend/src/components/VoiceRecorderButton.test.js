import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { locale, uiText } from '../lib/strings.js';
import VoiceRecorderButton from './VoiceRecorderButton.svelte';

const text = uiText.dictation;
const stopTrack = vi.fn();
let recorder;

class FakeRecorder {
  static isTypeSupported = (type) => type === 'audio/mp4';
  constructor(stream, { mimeType } = {}) { this.mimeType = mimeType; this.state = 'inactive'; recorder = this; }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['sound']) }); this.onstop?.(); }
}
const microphone = (getUserMedia) => Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: getUserMedia && { getUserMedia } });

beforeEach(() => {
  locale.set('en');
  stopTrack.mockReset();
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  microphone(async () => ({ getTracks: () => [{ stop: stopTrack }] }));
});
afterEach(() => { vi.unstubAllGlobals(); microphone(undefined); });

test('a recording becomes a file of the kind the browser made, and the microphone is let go', async () => {
  const recorded = vi.fn();
  render(VoiceRecorderButton, { events: { recorded: (event) => recorded(event.detail) } });
  await fireEvent.click(screen.getByRole('button', { name: text.recordAudioFile }));
  await fireEvent.click(await screen.findByRole('button', { name: text.stopAudioFile }));
  await waitFor(() => expect(recorded).toHaveBeenCalledTimes(1));
  expect(recorded.mock.calls[0][0].name).toMatch(/^voice-\d{8}-\d{6}\.m4a$/);
  expect(stopTrack).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: text.recordAudioFile })).toBeTruthy();
});

test('leaving the note while recording stops the microphone and sends nothing', async () => {
  const recorded = vi.fn();
  const view = render(VoiceRecorderButton, { events: { recorded } });
  await fireEvent.click(screen.getByRole('button'));
  await screen.findByRole('button', { name: text.stopAudioFile });
  view.unmount();
  expect(recorder.state).toBe('inactive');
  expect(stopTrack).toHaveBeenCalled();
  expect(recorded).not.toHaveBeenCalled();
});

test('a refused microphone leaves the button as it was, and no microphone at all leaves no button', async () => {
  microphone(async () => { throw new Error('denied'); });
  const view = render(VoiceRecorderButton);
  await fireEvent.click(screen.getByRole('button'));
  expect(screen.getByRole('button', { name: text.recordAudioFile })).toBeTruthy();
  view.unmount();
  microphone(undefined);
  render(VoiceRecorderButton);
  expect(screen.queryByTestId('voice-record-button')).toBeNull();
});
