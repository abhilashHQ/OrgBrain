import { createRequire } from 'node:module';
const { chromium } = createRequire(new URL('../../../../web/package.json', import.meta.url))('playwright');
const b = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', args: ['--use-angle=d3d11', '--ignore-gpu-blocklist'] });
const list = (process.argv[2] || 'slices:light,blocks:light,glass:light').split(',');
await Promise.all(list.map(async (s) => {
  const [o, theme, size] = s.split(':'), p = await b.newPage({ viewport: size === 'phone' ? { width: 390, height: 844 } : { width: 1440, height: 900 } });
  p.on('console', (m) => m.type() === 'error' && console.log(o, m.text())); p.on('pageerror', (e) => console.log(o, e.message)); p.on('response', (r) => r.status() > 399 && console.log(r.url()));
  await p.goto(`http://localhost:8767/brains/index.html?o=${o}&theme=${theme}`); await p.waitForTimeout(7500);
  console.log(o, await p.evaluate(() => document.documentElement.scrollWidth - innerWidth));
  await p.screenshot({ path: `${process.env.TEMP}/brain-${o}-${theme}${size ? '-' + size : ''}.png` });
}));
await b.close();
