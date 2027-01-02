import { createRequire } from 'node:module';
const { chromium } = createRequire(new URL('../../../../web/package.json', import.meta.url))('playwright');
const b = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', args: ['--use-angle=d3d11', '--ignore-gpu-blocklist'] });
for (const o of ['engraved', 'halftone', 'paper']) { const p = await b.newPage({ viewport: { width: 1440, height: 900 } }), t = Date.now(); await p.goto(`http://localhost:8767/round3/index.html?o=${o}`); await p.waitForFunction(() => document.querySelector('#qs button'), null, { timeout: 30000 }); const load = Date.now() - t;
  const ms = await p.evaluate(() => new Promise((r) => { const l = []; let a = performance.now(); requestAnimationFrame(function f(n) { l.push(n - a); a = n; l.length < 150 ? requestAnimationFrame(f) : r(l.sort((x, y) => x - y)); }); }));
  await p.click('#qs button:nth-child(2)'); await p.waitForTimeout(300); console.log(o, 'ready', load, 'ms, frame median', ms[75].toFixed(1), 'p95', ms[142].toFixed(1), '| pressed:', await p.textContent('#qs [aria-pressed=true]')); await p.close(); }
await b.close();
