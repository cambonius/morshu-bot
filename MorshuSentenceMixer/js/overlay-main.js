// Entry point for overlay.html (the OBS browser source).
// Settings come from the link: overlay.html#c=<encoded settings>[&debug=1]

import { decodeConfig, readHashParam } from './config.js';
import { MorshuOverlay } from './overlay-core.js';

const notice = document.getElementById('notice');
const debugEl = document.getElementById('debug');
const debug = readHashParam('debug') === '1';
debugEl.hidden = !debug;

function debugLog(line) {
  console.log('[morshu]', line);
  if (!debug) return;
  debugEl.textContent += `${new Date().toLocaleTimeString()}  ${line}\n`;
  debugEl.scrollTop = debugEl.scrollHeight;
}

function showNotice(text, onClick) {
  notice.textContent = text;
  notice.hidden = !text;
  notice.onclick = onClick || null;
}

async function main() {
  let cfg;
  try {
    cfg = await decodeConfig(readHashParam('c'));
  } catch (e) {
    showNotice('This Morshu link is damaged. Generate a new one on the setup page.');
    console.error(e);
    return;
  }
  if (!cfg) {
    showNotice('No settings in this link. Open the setup page (index.html) and click "Generate Browser Source Link".');
    return;
  }

  const overlay = new MorshuOverlay(document.getElementById('root'), {
    persist: true,
    onLog: debugLog,
    onStatus: (name, state, detail) => debugLog(`${name}: ${state}${detail ? ` (${detail})` : ''}`),
    onAudioBlocked: (blocked) => {
      // Only happens in a normal browser tab; OBS lets browser sources play audio.
      showNotice(blocked ? 'Click anywhere to let Morshu talk (your browser blocks audio until you click).' : '', () => overlay.voice.unlock());
    },
  });
  window.morshu = overlay; // handy for debugging from the console

  try {
    await overlay.load();
  } catch (e) {
    showNotice(`Could not load Morshu's files: ${e.message}`);
    return;
  }
  overlay.setConfig(cfg);
  overlay.voice.unlock();
  document.addEventListener('pointerdown', () => overlay.voice.unlock());
  // Double-click (OBS "Interact" window) skips the current line
  document.addEventListener('dblclick', () => overlay.speaker.skip());
  overlay.startConnections();
  debugLog('Morshu is open for business.');

  // Reload if the link changes (e.g. pasted a new one into the same source)
  window.addEventListener('hashchange', () => location.reload());
}

main();
