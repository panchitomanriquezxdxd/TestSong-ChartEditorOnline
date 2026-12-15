// Connects the editor with the Test Song FNF (https://github.com/GamerCB2026/TestSong-ChartEditorGCD).
// Protocol used by that game:
//   editor -> game : window.open(FNF_URL + '?gcd=1'), the game posts { type: 'gcd-handoff-ready' },
//                    the editor answers { type: 'gcd-song', song, files: [{ name, blob }] } (a .fnfc works).
//   game -> editor : the game opens the editor with ?testsong=..., the editor posts { type: 'gcd-picker-ready' }
//                    to window.opener, and sends { type: 'gcd-song', ... } back when the chart is chosen.
export const FNF_URL = 'https://gamercb2026.github.io/TestSong-ChartEditorGCD/';
export const FNF_ORIGIN = new URL(FNF_URL).origin;

/** Opens the game and hands it the chart. `getFiles` must resolve to { song, files }. Call it from a click. */
export function playInFnf(getFiles) {
  const win = window.open(`${FNF_URL}?gcd=1&t=${Date.now()}`, '_blank');
  if (!win) throw new Error('The browser blocked the new tab. Allow pop-ups for this page.');
  const payload = getFiles();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new Error('The game did not answer. Try again.')), 60000);
    const onMessage = async (event) => {
      if (event.source !== win || event.data?.type !== 'gcd-handoff-ready') return;
      try {
        const data = await payload;
        win.postMessage({ type: 'gcd-song', song: data.song, files: data.files }, FNF_ORIGIN);
        done();
      } catch (error) {
        done(error);
      }
    };
    const done = (error) => {
      clearTimeout(timer);
      removeEventListener('message', onMessage);
      error ? reject(error) : resolve();
    };
    addEventListener('message', onMessage);
  });
}

/** True when the game opened this editor to pick a chart (?testsong=...). */
export function pickerOpener() {
  return new URLSearchParams(location.search).has('testsong') && window.opener && !window.opener.closed ? window.opener : null;
}

/** Tells the game we're ready to send a chart and waits for its ack. */
export function announcePicker(opener) {
  try {
    opener.postMessage({ type: 'gcd-picker-ready' }, '*');
  } catch {}
}

/** Sends the chart back to the game that opened the editor. */
export function sendToOpener(opener, data) {
  opener.postMessage({ type: 'gcd-song', song: data.song, files: data.files }, '*');
}
