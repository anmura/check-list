// Runs JavaScript inside the app's WebView on a connected emulator (debug build)
// through the Chrome DevTools protocol. Used by the emulator test.
// Usage: node scripts/cdp.mjs setup|check
import { execSync } from 'node:child_process';

const PKG = 'io.github.anmura.checklist';
const mode = process.argv[2];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const pid = execSync(`adb shell pidof ${PKG}`).toString().trim();
      execSync('adb forward --remove-all');
      execSync(`adb forward tcp:9222 localabstract:webview_devtools_remote_${pid}`);
      const pages = await (await fetch('http://127.0.0.1:9222/json')).json();
      const page = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
      if (page) return { pid, ws: page.webSocketDebuggerUrl };
    } catch (e) { /* app still starting */ }
    await sleep(1000);
  }
  throw new Error('Could not connect to the app WebView');
}

async function evaluate(wsUrl, expression) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const reply = new Promise((res) => {
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id === 1) res(d); };
  });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  const d = await reply;
  ws.close();
  if (d.result.exceptionDetails) throw new Error(JSON.stringify(d.result.exceptionDetails));
  return d.result.result.value;
}

const SETUP = `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 50 && !document.querySelector('[data-act="new"]'); i++) await wait(200);
  document.querySelector('[data-act="new"]').click();
  await wait(300);
  document.getElementById('name').value = 'Тест';
  document.getElementById('text').value = 'Молоко\\nХлеб';
  document.querySelector('[data-act="create"]').click();
  await wait(300);
  document.querySelector('[data-name="Хлеб"]').click();
  await wait(1500);
  return { h1: document.querySelector('h1').textContent, prefs: typeof Prefs !== 'undefined' && !!Prefs, notifications: typeof LN !== 'undefined' && !!LN };
})()`;

const CHECK = `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 50 && !document.querySelector('h1, .list-card'); i++) await wait(200);
  await wait(800);
  const h = document.querySelector('h1');
  return { h1: h ? h.textContent : null, done: document.querySelectorAll('.item.done').length, prefs: typeof Prefs !== 'undefined' && !!Prefs, notifications: typeof LN !== 'undefined' && !!LN };
})()`;

const { pid, ws } = await connect();

if (mode === 'drag') {
  // Real touches through Android's input system: hold the first item, drag it below the second.
  const adb = (c) => execSync(`adb shell ${c}`);
  await evaluate(ws, `window.__t = null; addEventListener('touchstart', (e) => { window.__t = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }, { once: true, capture: true }); true`);
  const [W, H] = execSync('adb shell wm size').toString().match(/(\d+)x(\d+)/).slice(1).map(Number);
  const tapX = Math.round(W * 0.9), tapY = Math.round(H * 0.8);
  console.log('screen', W, H);
  adb(`input tap ${tapX} ${tapY}`);
  await sleep(800);
  const cal = await evaluate(ws, `({ t: window.__t, dpr: devicePixelRatio, items: [...document.querySelectorAll('.card .item')].map((e) => { const r = e.getBoundingClientRect(); return { name: e.querySelector('.name').textContent, x: r.x + 120, y: r.y + r.height / 2, bottom: r.bottom }; }) })`);
  console.log('calibration', JSON.stringify(cal));
  if (!cal.t) { console.error('FAIL: calibration tap not received'); process.exit(1); }
  const dpr = cal.dpr, offX = tapX / dpr - cal.t.x, offY = tapY / dpr - cal.t.y;
  const sx = Math.round((cal.items[0].x + offX) * dpr);
  const sy = Math.round((cal.items[0].y + offY) * dpr);
  const ty = Math.round((cal.items[1].bottom + 6 + offY) * dpr);
  adb(`input motionevent DOWN ${sx} ${sy}`);
  await sleep(900);
  const lifted = await evaluate(ws, `!!document.querySelector('.li-ghost')`);
  for (let y = sy; y <= ty; y += 40) adb(`input motionevent MOVE ${sx} ${y}`);
  adb(`input motionevent MOVE ${sx} ${ty}`);
  await sleep(300);
  adb(`input motionevent UP ${sx} ${ty}`);
  await sleep(800);
  const order = await evaluate(ws, `[...document.querySelectorAll('.card .item .name')].map((e) => e.textContent)`);
  console.log('drag lifted', lifted, 'order', JSON.stringify(order));
  if (!lifted || order[0] === cal.items[0].name) { console.error('FAIL: holding and dragging did not move the item'); process.exit(1); }
  console.log('PASS: hold and drag moved the item');
  process.exit(0);
}

const result = await evaluate(ws, mode === 'setup' ? SETUP : CHECK).catch(() => ({ h1: null }));
console.log(mode, 'pid', pid, JSON.stringify(result));
if (mode === 'check-lists') {
  if (result.h1 === 'Тест') { console.error('FAIL: after a fresh start the app opened the list instead of all lists'); process.exit(1); }
  console.log('PASS: a fresh start opens all lists');
  process.exit(0);
}
if (mode === 'check' && result.h1 !== 'Тест') {
  console.error('FAIL: after the app was closed in the background it opened', JSON.stringify(result.h1), 'instead of the list');
  process.exit(1);
}
if (mode === 'check') console.log('PASS: the open list was restored');
