import { TURNS, DOCS } from '../objects/data.js';
import { APPS } from './field.js';
const COLOR = { slack: '#7a45e0', linear: '#a3bd12', gmail: '#f0452f', hubspot: '#ff8a35', github: '#0fa39e', jira: '#2b5cf0', fireflies: '#ef5da8', confluence: '#3fa9e8', google_drive: '#1f9d5c', memory: '#ffb81c' };
const COUNT = { slack: 285605, gmail: 121390, linear: 35308, google_drive: 25108, hubspot: 15017, fireflies: 10173, github: 8052, jira: 6120, confluence: 5189 };
const $ = (s) => document.querySelector(s), esc = (s) => s.replace(/[&<]/g, (c) => ({ '&': '&amp;', '<': '&lt;' })[c]);
const NAME = { slack: 'Slack', jira: 'Jira', github: 'GitHub', confluence: 'Confluence', fireflies: 'Fireflies', linear: 'Linear', gmail: 'Gmail', hubspot: 'HubSpot', google_drive: 'Google Drive', memory: 'Team memory' };
const icon = (a) => (a === 'memory' ? '<svg class="app" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M6 3h12v18l-6-4-6 4z"/></svg>' : `<img class="app" src="../objects/apps/${a}.svg" alt="">`);
$('#mark').innerHTML = MARK;
$('#apps').innerHTML = APPS.map((a) => `<li data-a="${a}">${icon(a)}<b>${NAME[a]}</b><small class="num">${COUNT[a]?.toLocaleString('en-US') ?? 'approved'}</small></li>`).join('');
const image = (a) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = `../objects/apps/${a}.svg`; });
const logos = Object.fromEntries(await Promise.all(APPS.map(async (a) => [a, a === 'memory' ? null : await image(a)])));
const theme = () => document.documentElement.dataset.theme, st = { active: new Set(), busy: false, aim: { x: 0, y: 0 } }, made = {}; let now;
addEventListener('pointermove', (e) => { const r = now.canvas.getBoundingClientRect(), c = (v) => Math.max(-1, Math.min(1, v)); st.aim.x = c((e.clientX - r.left - r.width / 2) / 600); st.aim.y = c(-(e.clientY - r.top - r.height / 2) / 400); });
let last = 0; requestAnimationFrame(function loop(ms) { const dt = Math.min(.05, (ms - last) / 1000); last = ms; if (now && scrollY < 900) now.frame(ms, dt, st); requestAnimationFrame(loop); });
async function choose(o) {
  document.body.dataset.o = o; q.set('o', o); history.replaceState(0, '', '?' + q); document.querySelectorAll('[data-pick]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.pick === o));
  made[o] ??= (await import(`./${o}.js`)).mount($(`#${o}`), { colors: COLOR, theme, logos, tiles: [...document.querySelectorAll('#apps li')] }); now = await made[o];
}
document.querySelectorAll('[data-pick]').forEach((b) => (b.onclick = () => choose(b.dataset.pick)));
$('#theme').onclick = () => { const n = theme() === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = n; q.set('theme', n); history.replaceState(0, '', '?' + q); $('#theme').textContent = n === 'dark' ? 'Light' : 'Dark'; };
$('#theme').textContent = theme() === 'dark' ? 'Light' : 'Dark';
const wait = (ms) => new Promise((r) => setTimeout(r, ms)); let run = 0;
const active = (l) => { st.active = new Set(l); document.querySelectorAll('#apps li').forEach((e) => e.toggleAttribute('data-dim', l.length > 0 && !l.includes(e.dataset.a))); };
document.querySelectorAll('#apps li').forEach((e) => { e.onmouseenter = () => active([e.dataset.a]); });
function showDoc(id) { const d = DOCS[id]; $('#dh').innerHTML = `<p>${icon(d.source)}${NAME[d.source]}</p><h3 class="doc-t">${esc(d.title)}</h3>`; $('#db').textContent = d.content; }
const claims = (t, n, on) => t.answer.slice(0, n).map((c, i) => `<button class="claim" data-i="${i}" aria-pressed="${i === on}" style="--c:${COLOR[DOCS[c.doc].source]}">${esc(c.text)}</button>`).join('');
async function play(t) {
  const id = ++run, live = () => id === run;
  $('#qs').innerHTML = TURNS.map((x) => `<button data-q="${x.id}" aria-pressed="${x === t}">${esc(x.question)}</button>`).join('');
  $('#qs').onclick = (e) => { const b = e.target.closest('[data-q]'); if (b) play(TURNS.find((x) => x.id === b.dataset.q)); };
  active([]); st.busy = true;
  for (const [k, a] of t.steps) { $('#ans').innerHTML = `<p class="st">${k === 'read' ? `Read ${esc(DOCS[a].title)}` : `Searched for “${esc(a)}”`}</p>`; if (k === 'read') { active([DOCS[a].source]); showDoc(a); } await wait(1200); if (!live()) return; }
  st.busy = false; const pick = (n, i) => { $('#ans').innerHTML = `<p class="st">Searched, then read ${t.steps.filter((s) => s[0] === 'read').length} documents</p>` + claims(t, n, i); showDoc(t.answer[i].doc); active([DOCS[t.answer[i].doc].source]); };
  for (let i = 0; i < t.answer.length; i++) { pick(i + 1, i); await wait(1800); if (!live()) return; }
  $('#ans').onclick = (e) => { const b = e.target.closest('[data-i]'); if (b) { ++run; pick(t.answer.length, +b.dataset.i); } };
  active([]); await wait(4500); if (live()) play(TURNS[(TURNS.indexOf(t) + 1) % TURNS.length]);
}
await choose(q.get('o') || 'engraved'); const hold = q.get('hold'); if (hold !== null) { play(TURNS[0]); run++; st.busy = false; showDoc('bill'); $('#ans').innerHTML = claims(TURNS[0], 4, 0); setTimeout(() => active(hold ? [hold] : []), 50); } else { showDoc('bill'); setTimeout(() => play(TURNS[0]), 1800); }
