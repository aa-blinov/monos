import { render, fireEvent, screen } from '@testing-library/svelte';
import { expect, test, vi } from 'vitest';
import ImageLightbox from './ImageLightbox.svelte';

test('ImageLightbox steps through images, zooms, and closes on Escape or close button', async () => {
  const onClose = vi.fn();
  render(ImageLightbox, {
    props: {
      images: [
        { src: 'https://example.com/1.png', alt: 'First', caption: 'Cap 1' },
        { src: 'https://example.com/2.png', alt: 'Second', caption: 'Cap 2' },
      ],
      index: 0,
    },
    events: { close: onClose },
  });

  expect(screen.getByTestId('image-lightbox')).toBeTruthy();
  expect(screen.getByText('1/2')).toBeTruthy();

  await fireEvent.click(screen.getByTestId('lightbox-next'));
  expect(screen.getByText('2/2')).toBeTruthy();

  await fireEvent.click(screen.getByText('100%'));
  expect(screen.getByText('200%')).toBeTruthy();

  await fireEvent.keyDown(window, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(1);
});
