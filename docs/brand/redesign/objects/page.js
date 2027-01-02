import { TURNS, DOCS } from './data.js';
import { COLOR, mount } from './scene.js';
const $ = (s) => document.querySelector(s), esc = (s) => s.replace(/[&<]/g, (c) => ({ '&': '&amp;', '<': '&lt;' })[c]);
const NAME = { slack: 'Slack', jira: 'Jira', github: 'GitHub', confluence: 'Confluence', fireflies: 'Fireflies' };
const MARK = {
  binder: '<svg viewBox="0 0 28 28"><path fill="#ffc02e" d="M7 2h4v8H7z"/><path fill="#2b5cf0" d="M12 0h4v10h-4z"/><path fill="#12a7a2" d="M17 3h4v8h-4z"/><rect x="4" y="6" width="20" height="22" rx="4" fill="#f0452f"/><circle cx="14" cy="16" r="6" fill="#fff"/><circle cx="12.8" cy="16" r="3" fill="#13151b"/></svg>',
  ball: '<svg viewBox="0 0 28 28"><clipPath id="k"><circle cx="14" cy="14" r="13"/></clipPath><g clip-path="url(#k)" stroke-width="6" fill="none"><path fill="#2b5cf0" stroke="none" d="M0 0h28v28H0z"/><path stroke="#f0452f" d="M-2 9C8 1 20 1 30 9"/><path stroke="#ffc02e" d="M-2 27C8 21 20 21 30 27"/><path stroke="#12a7a2" d="M-2 3C8-5 20-5 30 3"/></g><ellipse cx="9.5" cy="15" rx="2.2" ry="3.2" fill="#fff"/><ellipse cx="17" cy="15" rx="2.2" ry="3.2" fill="#fff"/></svg>',
  drawer: '<svg viewBox="0 0 28 28"><path fill="#f0452f" d="M5 2h7v8H5z"/><path fill="#2b5cf0" d="M13 0h7v10h-7z"/><rect x="1" y="6" width="26" height="21" rx="5" fill="#ffc02e"/><circle cx="9" cy="14" r="2.4" fill="#13151b"/><circle cx="19" cy="14" r="2.4" fill="#13151b"/><rect x="9" y="19" width="10" height="4" rx="1.4" fill="#fff"/></svg>',
};
const scene = await mount($('#obj'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let run = 0;
function showDoc(id) { const d = DOCS[id]; $('#dh').innerHTML = `<p><img class="app" src="apps/${d.source}.svg" alt="">${NAME[d.source]}</p><h3 class="doc-t">${esc(d.title)}</h3>`; $('#db').textContent = d.content; }
function claims(t, n, on) {
  return t.answer.slice(0, n).map((c, i) => `<button class="claim" data-i="${i}" aria-pressed="${i === on}" style="--c:${COLOR[DOCS[c.doc].source]}">${esc(c.text)}</button>`).join('');
}
async function play(t) {
  const id = ++run, live = () => id === run;
  $('#qs').innerHTML = TURNS.map((x) => `<button data-q="${x.id}" aria-pressed="${x === t}">${esc(x.question)}</button>`).join('');
  $('#qs').onclick = (e) => { const b = e.target.closest('[data-q]'); if (b) play(TURNS.find((x) => x.id === b.dataset.q)); };
  scene.active([]); scene.busy(true);
  for (const [k, a] of t.steps) {
    $('#ans').innerHTML = `<p class="st">${k === 'read' ? `Read ${esc(DOCS[a].title)}` : `Searched for “${esc(a)}”`}</p>`;
    if (k === 'read') { scene.active([DOCS[a].source]); showDoc(a); }
    await wait(1100); if (!live()) return;
  }
  scene.busy(false);
  const pick = (n, i) => { $('#ans').innerHTML = `<p class="st">Searched, then read ${t.steps.filter((s) => s[0] === 'read').length} documents</p>` + claims(t, n, i); showDoc(t.answer[i].doc); scene.active([DOCS[t.answer[i].doc].source]); };
  for (let i = 0; i < t.answer.length; i++) { pick(i + 1, i); await wait(1700); if (!live()) return; }
  $('#ans').onclick = (e) => { const b = e.target.closest('[data-i]'); if (b) { ++run; pick(t.answer.length, +b.dataset.i); } };
  await wait(3500); if (live()) play(TURNS[(TURNS.indexOf(t) + 1) % TURNS.length]);
}
function choose(o) {
  scene.show(o); $('#mark').innerHTML = MARK[o];
  document.querySelectorAll('[data-o]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.o === o));
  q.set('o', o); history.replaceState(0, '', '?' + q);
}
document.querySelectorAll('[data-o]').forEach((b) => (b.onclick = () => choose(b.dataset.o)));
$('#theme').onclick = () => { const d = document.documentElement.dataset, n = d.theme === 'dark' ? 'light' : 'dark'; d.theme = n; q.set('theme', n); history.replaceState(0, '', '?' + q); $('#theme').textContent = n === 'dark' ? 'Light' : 'Dark'; };
$('#theme').textContent = q.get('theme') === 'dark' ? 'Light' : 'Dark';
choose(q.get('o') || 'binder'); play(TURNS[0]);
