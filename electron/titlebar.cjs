// The top bar of the window, integrated into the app's single 56px header row.
//
// On macOS and Windows the system's own title bar is hidden and its native controls sit inside the
// app's existing 56px top bar (no separate strip stacked above it): the person moves the window by
// the empty areas of that row, and the app looks alike on either system. What stays native is the
// part the system does best: the traffic lights on macOS, the minimise, maximise and close buttons
// on Windows (the overlay, tinted to the theme).
// Linux keeps the frame its window manager draws: there is no common set of controls to match.

const TITLEBAR_HEIGHT = 56;
const TRAFFIC_LIGHT_SIZE = 14;
const FALLBACK_COLORS = { color: '#282828', symbolColor: '#ebdbb2' };

function hasCustomTitleBar(platform) {
  return platform === 'darwin' || platform === 'win32';
}

const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
// What getComputedStyle serializes a colour to: rgb()/rgba()/hsl() with plain numeric components.
const FUNCTION_COLOR = /^(?:rgb|rgba|hsl|hsla)\(\s*[\d.]+%?(?:\s*[,/]\s*[\d.]+%?\s*){1,3}\)$/i;

function isColor(value) {
  return typeof value === 'string' && (HEX_COLOR.test(value) || FUNCTION_COLOR.test(value));
}

/** Colours from the page, or the dark theme's when the page sent something that is not a colour. */
function overlayColors(colors) {
  return {
    color: isColor(colors?.color) ? colors.color : FALLBACK_COLORS.color,
    symbolColor: isColor(colors?.symbolColor) ? colors.symbolColor : FALLBACK_COLORS.symbolColor,
  };
}

/** The BrowserWindow options that hide the system bar, or nothing where the system bar stays. */
function titleBarOptions(platform, colors) {
  if (platform === 'darwin') {
    return {
      titleBarStyle: 'hidden',
      // Vertically centred in the strip, 16px from the edge: the strip's own padding leaves room for them.
      trafficLightPosition: { x: 16, y: Math.round((TITLEBAR_HEIGHT - TRAFFIC_LIGHT_SIZE) / 2) },
    };
  }
  if (platform === 'win32') {
    return {
      titleBarStyle: 'hidden',
      titleBarOverlay: { ...overlayColors(colors), height: TITLEBAR_HEIGHT },
    };
  }
  return {};
}

module.exports = { TITLEBAR_HEIGHT, hasCustomTitleBar, overlayColors, titleBarOptions };
