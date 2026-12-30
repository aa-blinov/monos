// Service worker for Monos Clipper: handles screenshot capture for the active tab.
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'captureScreenshot') {
    chrome.tabs.captureVisibleTab(null, { format: 'png' }, (dataUrl) => {
      if (chrome.runtime.lastError || !dataUrl) {
        sendResponse({ ok: false, error: chrome.runtime.lastError?.message || 'Capture failed' });
        return;
      }
      sendResponse({ ok: true, dataUrl });
    });
    return true;
  }
  return false;
});
