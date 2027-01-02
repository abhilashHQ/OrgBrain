import { TURNS, DOCS } from '../objects/data.js';
import { COLOR, mount } from '../objects/scene.js';
import { slices, blocks, glass } from './brains.js';
const $ = (s) => document.querySelector(s), esc = (s) => s.replace(/[&<]/g, (c) => ({ '&': '&amp;', '<': '&lt;' })[c]);
const NAME = { slack: 'Slack', jira: 'Jira', github: 'GitHub', confluence: 'Confluence', fireflies: 'Fireflies' };
const scene = await mount($('#obj'), { slices, blocks, glass });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let run = 0;
function showDoc(id) { const d = DOCS[id]; $('#dh').innerHTML = `<p><img class="app" src="../objects/apps/${d.source}.svg" alt="">${NAME[d.source]}</p><h3 class="doc-t">${esc(d.title)}</h3>`; $('#db').textContent = d.content; }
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
  scene.show(o);
  document.querySelectorAll('[data-o]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.o === o));
  q.set('o', o); history.replaceState(0, '', '?' + q);
}
document.querySelectorAll('[data-o]').forEach((b) => (b.onclick = () => choose(b.dataset.o)));
$('#theme').onclick = () => { const d = document.documentElement.dataset, n = d.theme === 'dark' ? 'light' : 'dark'; d.theme = n; q.set('theme', n); history.replaceState(0, '', '?' + q); $('#theme').textContent = n === 'dark' ? 'Light' : 'Dark'; };
$('#theme').textContent = q.get('theme') === 'dark' ? 'Light' : 'Dark';
$('#mark').innerHTML = MARK; choose(q.get('o') || 'slices'); play(TURNS[0]);
