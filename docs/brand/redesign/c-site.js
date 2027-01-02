import { Brain } from './brain.js';
import { COLOR, calm, mark, col, srcOf, cited, marksFor, rope, canvas2d, along, tween, smooth } from './c.js';
const GH = 'https://github.com/abhilashHQ/OrgBrain';
// documents per app in the Redwood Inference corpus, counted from data/erb/data/documents/test.parquet
const COUNT = { slack: 285605, gmail: 121390, linear: 35308, google_drive: 25108, hubspot: 15017, fireflies: 10173, github: 8052, jira: 6120, confluence: 5189 };
const LEFT = ['linear', 'slack', 'gmail', 'hubspot', 'fireflies'], RIGHT = ['github', 'jira', 'confluence', 'google_drive', 'memory'];
const phone = () => innerWidth <= 960;
const tile = (a) => `<button class="tile" data-app="${a}" style="${col(a)}" aria-label="${APPS[a]}">${appIcon(a)}<span><b>${a === 'memory' ? 'Team memory' : APPS[a]}</b><small class="num">${COUNT[a] ? `${COUNT[a].toLocaleString('en-US')} docs` : 'What you approve'}</small></span></button>`;
const cord = (a) => `<i class="cord" style="${col(a)}"></i>`;
const msg = (who, body, bot) => `<div class="msg"><span class="av ${bot ? 'bot' : ''}">${bot ? mark : initials(who)}</span><div><div class="by"><b>${who}</b>${bot ? '<span>App</span>' : ''}</div><p>${body}</p></div></div>`;
const dc = (k, p) => `<article class="dc" data-k="${k}"><header>${appIcon('confluence')}<span class="t">${esc(DOCS[k].title)}</span></header><blockquote>${esc(PASSAGES[p].text)}</blockquote><footer><span>${fmtDate(PASSAGES[p].date)}</span><b></b></footer></article>`;

$('#page').innerHTML = `
<header class="nav"><div class="wrap"><a class="brand" href="#top">${mark}orgbrain</a><nav aria-label="Site"><a href="#knows">What it reads</a><a href="#versions">Answers</a><a href="#memory">Memory</a><a href="#access">Access</a><a href="#quality">Quality</a></nav><a class="btn sec gh" href="${GH}">${appIcon('github')}GitHub</a><a class="btn pri" href="#run">Run it</a></div></header>
<main id="top">
<div class="wrap hero"><h1>One brain for everything your company knows</h1><p class="sub">Plug in your chat, email, tickets and docs. Ask anything, see the source behind every line, and it remembers what you approve.</p><div class="cta"><a class="btn pri lg" href="#run">Run it yourself</a><a class="btn sec lg" href="${GH}">View the code</a></div>
<section class="stage" aria-label="The brain, with an app on every cord"><canvas id="big"></canvas><div class="apps l">${LEFT.map(tile).join('')}</div><div class="apps r">${RIGHT.map(tile).join('')}</div></section>
<section class="play" aria-label="Live demo"><div id="ask"></div><div id="src"></div></section></div>

<section class="part wrap" id="knows"><div class="part-h"><h2>A whole company, folded into one place</h2><p>This is the demo company, Redwood Inference, drawn to scale. All 511,962 of its documents are on one line. Point at an app to find its stretch.</p></div><canvas id="field" role="img" aria-label="One line of cord split by app, to scale"></canvas>
<div class="leg">${Object.entries(COUNT).map(([a, n]) => `<button data-f="${a}" aria-pressed="false" style="${col(a)}"><i class="cord"></i><b class="num">${n.toLocaleString('en-US')}</b><small>${APPS[a]}</small></button>`).join('')}</div>
<ul class="reads">${READS.map(([s, n, d]) => `<li>${appIcon(s)}<b>${n}</b><span>${d}</span></li>`).join('')}</ul><p class="reads-n">Those five connect to your own accounts today. Linear, Jira, Confluence, HubSpot and Fireflies are only in the demo data for now.</p></section>

<section class="part wrap" id="versions"><div class="part-h"><h2>When two documents disagree, one of them holds</h2><p>Runbooks get replaced. orgbrain answers from the current one and shows the old one as history. Both runbooks are from the demo company; the 2025 switch is a simulation.</p></div><div class="seg" role="group" aria-label="When you ask"><button data-w="old">Asked in March 2025</button><button data-w="new">Asked today</button></div>
<div class="ver"><canvas></canvas><div class="ver-a"><p class="q">What’s the default TTL for the handoff token?</p><div class="big num"></div><p class="why"></p></div><div class="docs">${dc('ttl24', 'ttl_old')}${dc('ttl25', 'ttl_new')}</div></div></section>

<section class="part wrap duo" id="memory"><canvas id="mem"></canvas><div><h2>It learns when you say yes</h2><p class="sub">Tell it something and it writes a note. The note stays out of the brain until an admin approves it. Go ahead, you’re the admin.</p><div class="steps"></div></div></section>

<section class="part wrap duo flip" id="access"><div><h2>Everyone asks the same brain and gets their own view</h2><p class="sub">Each app’s sharing rules run inside the search, before the model sees anything. The files are examples and the rules are the real ones.</p><div id="who"></div></div><canvas id="acc"></canvas></section>

<section class="part wrap" id="doors"><div class="part-h"><h2>It shows up where you already work</h2><p>Slack, the browser and any agent that speaks MCP, all on the same brain. These are example conversations.</p></div><div class="doors">
<div class="door"><div class="card"><div class="card-h">${appIcon('slack')}<span class="grow">#eng-platform</span></div><div class="door-b">${msg('Marisol Ortega', 'handing off the us-east pool now. token’s good for 3 minutes right?')}${msg('orgbrain', 'Jumping in: it’s 120 seconds now. The 2025 runbook lowered it from 180.', true)}<p class="st door-s">${appIcon('confluence')}<span class="t">GPU Warm-Pool Handoff Runbook (2025)</span></p></div></div><h3>Speaks up in Slack</h3><p>In channels you invite it to, it steps in when the record contradicts what someone said. 20 times an hour at most, by default.</p></div>
<div class="door"><div class="card"><div class="card-h">${appIcon('slack')}<span class="grow">#incidents</span></div><div class="door-b">${msg('Dev Patel', '<b class="at">@orgbrain</b> remember that perf-canary alerts now go to #sre-pager')}${msg('orgbrain', 'Proposed as a note: perf-canary alerts go to #sre-pager.', true)}<p class="door-s"><button class="btn pri" data-slack="Approved">Approve</button><button class="btn sec" data-slack="Rejected">Reject</button></p></div></div><h3>Takes notes in the thread</h3><p>Admins approve or reject right there. Everyone else can ask, but can’t approve.</p></div>
<div class="door"><div class="card"><div class="card-h">${icon('terminal')}<span class="grow">MCP</span></div><pre class="code-b" tabindex="0">search({
  query: "default TTL for the handoff token",
  sources: ["confluence"], k: 2
})

{ ref: "a1b2c3", source: "confluence",
  title: "GPU Warm-Pool Cross-Account…",
  snippet: "…now default to TTL 120…" }</pre></div><h3>Feeds your other agents</h3><p>Five tools: search, lookup, read_doc, find_people and propose_memory. The ref here is made up.</p></div></div></section>

<section class="part wrap duo" id="quality"><div><h2>Scored in public, losses included</h2><p class="sub" style="margin:0">150 EnterpriseRAG-Bench questions, every answer graded by the same judge. The best public entry is about 10 points ahead. Search alone puts a labelled document in its top 10 for 73.4% of the 141 questions that have one.</p></div>
<div class="scores"><div style="--w:81.8%;${col('gmail')}"><span>orgbrain, Codex gpt-6.2-sol at medium effort</span><b class="num">81.8</b><i class="cord"></i></div><div style="--w:91.5%;--c:var(--line-3)"><span>PipesHub, top of the public leaderboard</span><b class="num">91.5</b><i class="cord"></i></div></div></section>

<section class="part wrap" id="run"><div class="part-h"><h2>Five commands and it’s yours</h2><p>Then open localhost:3000. The demo loads all of Redwood Inference, so you can ask before you connect anything.</p></div>${installHTML()}<ul class="needs"><li><b>NVIDIA GPU</b><span>3 GB of free VRAM. There’s no CPU mode.</span></li><li><b>6 GB of RAM</b><span>for Docker. The stack measured 5.2 GB while answering.</span></li><li><b>40 GB of disk</b><span>The demo index is a 9.1 GB download.</span></li><li><b>A model</b><span>Codex on a ChatGPT plan, or an OpenAI-compatible API.</span></li></ul></section>
<section class="end"><div class="wrap"><h2>Give your company a brain</h2><div class="cta"><a class="btn pri lg" href="#run">Run it yourself</a></div></div><canvas id="peek"></canvas></section>
</main><footer class="foot"><div class="wrap"><span class="brand">${mark}orgbrain</span><span class="grow">MIT licensed. Demo data from EnterpriseRAG-Bench by Onyx.</span><a href="${GH}">GitHub</a></div></footer>`;

/* hero */
const stage = $('.stage'), tiles = $$('.tile');
const big = new Brain($('#big'), { size: (w) => phone() ? Math.min(w * .8, 420) : Math.min(512, w * .44), at: () => phone() ? [.5, .46] : [.47, .49], onframe: (x) => $('.play').style.setProperty('--stem', `${x}px`), floor: .62, cables: tiles.map((el) => ({ app: el.dataset.app, el, get side() { return phone() ? (el.closest('.l') ? 'top' : 'bottom') : el.closest('.l') ? 'left' : 'right'; } })) });
const light = (apps) => { big.light(apps); stage.toggleAttribute('data-lit', !!apps); tiles.forEach((t) => t.classList.toggle('on', !apps || apps.includes(t.dataset.app))); };
let held = null;
tiles.forEach((t) => { t.onpointerenter = (e) => { if (e.pointerType === 'mouse') { held = big.lit; light([t.dataset.app]); big.pulse(t.dataset.app); } }; t.onpointerleave = (e) => { if (e.pointerType === 'mouse') light(held); }; t.onclick = () => { light([t.dataset.app]); held = big.lit; big.pulse(t.dataset.app); }; });
let shown = '';
function openDoc(t, i) {
  const pid = cites(t)[i], k = PASSAGES[pid].doc, box = $('#src');
  if (shown !== t.id + k) { shown = t.id + k; box.innerHTML = `<header><p>${appIcon(DOCS[k].source)}${APPS[DOCS[k].source]}</p><h3 class="doc-t">${esc(docTitle(k))}</h3></header><div class="b" tabindex="0"><div class="doc in">${renderDoc(k, marksFor(t, k))}</div></div>`; }
  const b = $('.b', box), m = $(`mark[data-p=${pid}]`, b); b.scrollTop += m.getBoundingClientRect().top - b.getBoundingClientRect().top - 96;
}
const IDS = ['arkadia', 'canary', 'ttl', 'gl']; let used = false, next;
const play = askDemo($('#ask'), { ids: IDS, hooks: {
  claim: (x, i) => `<button class="claim in" data-c="${i}" aria-pressed="false" style="${col(srcOf(cites(window.T)[i]))}"><i class="cord"></i>${esc(x)}</button>`,
  onStart(t) { window.T = t; clearTimeout(next); light(null); openDoc(t, 0); },
  onStep(t, [k, a]) { if (k === 'read') { const s = DOCS[a].source, l = big.lit && big.lit.length < 9 ? big.lit : []; light([...new Set([...l, s])]); big.pulse(s); } else Object.keys(COLOR).forEach((a, i) => setTimeout(() => big.pulse(a), i * 50)); },
  onClaim(t, i, live) { light(cited(t)); big.pulse(srcOf(cites(t)[i])); openDoc(t, i); if (!live) setTimeout(() => { if (window.T === t && !used) light(null); }, 3200); if (!live && !used && !calm) next = setTimeout(() => { if (big.seen && !used) play(IDS[(IDS.indexOf(t.id) + 1) % IDS.length]); }, 7000); },
} });
$('.play').addEventListener('pointerdown', () => { used = true; clearTimeout(next); });

/* the company to scale: one serpentine cord, length per app in proportion to its documents */
const field = $('#field'), TOTAL = Object.values(COUNT).reduce((a, b) => a + b); let hot = null, grown = calm ? 1 : 0, pts, fw;
function layField() { const w = field.clientWidth, h = field.clientHeight, rows = 12, p = h / rows, r = p / 2; let d = `M${r} ${r}`; for (let i = 0; i < rows; i++) { const y = r + i * p, R = i % 2 === 0; d += `L${R ? w - p : p} ${y}`; if (i < rows - 1) d += `A${r} ${r} 0 0 ${R ? 1 : 0} ${R ? w - p : p} ${y + p}`; } pts = along(d, 2); fw = p * .84; drawField(); }
function drawField() { const [g] = canvas2d(field), N = pts.length - 1; let a = 0; const segs = Object.entries(COUNT).map(([k, n]) => { const s = [k, a, a += n / TOTAL * N]; return s; }); for (const [k, s, e] of segs.reverse()) { g.globalAlpha = hot && hot !== k ? .16 : 1; rope(g, pts, fw, COLOR[k], Math.round(s), Math.min(Math.round(e), Math.round(grown * N))); } }
layField(); new ResizeObserver(layField).observe(field);
new IntersectionObserver(([e], o) => { if (e.isIntersecting && !grown) { o.disconnect(); tween(2600, (k) => { grown = smooth(k); drawField(); }); } }, { threshold: .3 }).observe(field);
const setHot = (a) => { hot = a; press(document, '[data-f]', a, 'f'); if (grown === 1) drawField(); };
$$('[data-f]').forEach((b) => { b.onpointerenter = (e) => e.pointerType === 'mouse' && setHot(b.dataset.f); b.onpointerleave = () => setHot(null); b.onclick = () => setHot(b.dataset.f); b.onfocus = () => setHot(b.dataset.f); b.onblur = () => setHot(null); });
field.onpointermove = (e) => { const r = field.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; let bi = 0, bd = 1e9; for (let i = 0; i < pts.length; i += 6) { const d = (pts[i][0] - x) ** 2 + (pts[i][1] - y) ** 2; if (d < bd) { bd = d; bi = i; } } let a = 0; for (const [k, n] of Object.entries(COUNT)) { a += n; if (bi / pts.length <= a / TOTAL) { if (hot !== k) setHot(k); break; } } };
field.onpointerleave = () => setHot(null);

/* which runbook holds: the cord moves from one to the other */
const ver = $('.ver'); let mode = 'new', vk = 1;
function drawVer(k) {
  const c = $('canvas', ver), [g] = canvas2d(c), o = c.getBoundingClientRect(), a = $('.ver-a').getBoundingClientRect(), D = $$('.dc', ver).map((e) => e.getBoundingClientRect()), up = mode === 'new' ? 1 - k : k, vert = innerWidth <= 960;
  if (vert) { const x = a.left - o.left + 40, y = a.bottom - o.top, top = Math.min(D[0].top, D[1].top) - o.top; rope(g, along(`M${x} ${y - 6}V${top + 6}`), 14, COLOR.confluence); return; }
  const x1 = a.right - o.left - 24, y1 = a.top + a.height / 2 - o.top, x2 = D[0].left - o.left + 24, mid = D.map((r) => r.top + r.height / 2 - o.top), y2 = mid[1] + (mid[0] - mid[1]) * up, dx = (x2 - x1) * .55;
  rope(g, along(`M${x1} ${y1}C${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2} ${y2}`), 18, COLOR.confluence);
}
function setVer(w, live) {
  mode = ver.dataset.m = w; const now = w === 'new'; press(document, '[data-w]', w, 'w');
  $('.big', ver).textContent = now ? '120 seconds' : '180 seconds'; $('.why', ver).textContent = now ? 'The 2025 runbook lowered it. The older one still says 180, so it shows up as history.' : 'The on-call runbook is the only version in the record, and it says 180.';
  const [o, n] = $$('.dc', ver); n.classList.toggle('none', !now); $('b', o).textContent = now ? 'Replaced' : 'Holds'; $('b', n).textContent = now ? 'Holds' : 'Not written yet';
  if (live) tween(520, (k) => { vk = smooth(k); drawVer(vk); }); else drawVer(1);
}
document.addEventListener('click', (e) => { const w = e.target.closest('[data-w]'), s = e.target.closest('[data-slack]'); if (w && w.dataset.w !== mode) setVer(w.dataset.w, true); if (s) s.parentElement.innerHTML = `<span class="muted">${s.dataset.slack} by you</span>`; });
setVer('new'); new ResizeObserver(() => drawVer(1)).observe(ver);

/* memory: the yellow part of the brain stays grey until a note is approved */
const mem = new Brain($('#mem'), { size: (w) => Math.min(520, w * .84), at: [.5, .46], yaw: -1.9, pitch: .1, sway: .16, floor: .07 }), REST = Object.keys(COLOR).filter((k) => k !== 'memory');
function drawMem(s) {
  mem.light(s === 'approved' ? ['memory'] : REST); if (s === 'approved') { mem.pulse('memory'); setTimeout(() => mem.pulse('memory'), 900); }
  $('#memory .steps').innerHTML = `<p class="bub">Remember that perf-canary alerts now go to #sre-pager.</p><div class="note"><div class="who">${icon('bookmark')}From Dev Patel in a chat</div><div class="txt">perf-canary alerts go to #sre-pager.</div><footer>${s === 'pending' ? '<button class="btn pri" data-m="approved">Approve</button><button class="btn sec" data-m="rejected">Reject</button>' : `<span class="grow ${s === 'approved' ? 'ok' : 'muted'}">${s === 'approved' ? 'Approved by you' : 'Rejected by you'}</span><button class="btn sec" data-m="pending">${icon('rotate-cw')}Start over</button>`}</footer></div><p class="bub">Where do perf-canary alerts go?</p><p class="rep">${mark}<span class="in" role="status">${s === 'approved' ? 'To #sre-pager. That’s a team note from Dev Patel, approved by you.' : s === 'rejected' ? 'I couldn’t find where they go. Nothing in the record says.' : 'I couldn’t find where they go. There’s no approved note about it.'}</span></p>`;
}
$('#memory').addEventListener('click', (e) => { const b = e.target.closest('[data-m]'); if (b) { drawMem(b.dataset.m); $('#memory [data-m]').focus({ preventScroll: true }); } }); drawMem('pending');

/* access: the brain each person gets to search */
const acc = new Brain($('#acc'), { size: (w) => Math.min(520, w * .84), at: [.5, .46], yaw: -1.2, pitch: .22, floor: .05 });
accessDemo($('#who')); const paint = () => { const apps = $$('.acc li:not(.no)', $('#who')).map((l) => { const s = $('img', l)?.getAttribute('src').match(/apps\/(\w+)/)[1]; return s || 'memory'; }); acc.light([...new Set(apps)]); apps.forEach((a, i) => setTimeout(() => acc.pulse(a), i * 80)); };
$$('.acc-r').forEach((e) => e.remove()); $('#who').addEventListener('click', (e) => { if (e.target.closest('[data-u]')) paint(); }); paint();

new Brain($('#peek'), { size: (w) => Math.min(1000, w * 1.05), at: (w, h) => [.5, Math.min(1000, w * 1.05) * .5 / h], yaw: -.9, pitch: .5, sway: .4 });
document.fonts.ready.then(() => { layField(); drawVer(1); });
