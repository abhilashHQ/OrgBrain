const NOTE = 'Compare Arkadia Finance savings on compute cost. Invoice totals include credits and discounts, so they won’t line up.';
const S = { view: Q.get('view') || 'chat', ws: Q.get('ws') || (['connectors', 'settings'].includes(Q.get('view')) ? 'own' : 'demo'), acct: false, id: Q.get('state') === 'empty' ? null : Q.get('thread') || 'arkadia', active: 0, note: 'pending', open: Q.has('doc'), steps: false, run: 0, q: null };
const T = () => THREADS.find((t) => t.id === S.id);

function side() {
  const row = (ic, t, x = '', a = '') => `<button class="row" ${a}>${icon(ic)}<span class="t grow">${t}</span>${x}</button>`; let day = '';
  $('#side').innerHTML = `<div class="bar"><span class="brand">${MARK}orgbrain</span></div>
  <nav>${row('plus', 'New chat', '', `data-new ${S.id || S.view !== 'chat' ? '' : 'aria-current="page"'}`)}${[['bookmark', 'Memory'], ['plug', 'Connectors'], ['settings', 'Settings']].map(([i, t]) => { const v = t.toLowerCase(), n = v === 'memory' && notes().filter((m) => m.status === 'pending').length; return row(i, t, n ? `<span class="ct num">${n} to approve</span>` : '', `data-view="${v}" ${S.view === v ? 'aria-current="page"' : ''}`); }).join('')}</nav>
  <div id="chats">${S.ws === 'own' ? '<h2>Your chats show up here</h2>' : THREADS.map((t) => `${t.day !== day ? `<h2>${day = t.day}</h2>` : ''}<button class="row" data-t="${t.id}" ${S.view === 'chat' && t.id === S.id ? 'aria-current="page"' : ''}><span class="t">${t.title}</span></button>`).join('')}</div>
  <div class="pop">${S.acct ? `<div class="menu up" role="menu"><p>Workspaces</p>${[['own', 'Harbor Labs'], ['demo', 'Redwood Inference (demo)']].map(([k, n]) => `<button role="menuitem" data-ws="${k}">${n}${S.ws === k ? icon('check') : ''}</button>`).join('')}<hr><button role="menuitem" data-out>Log out</button></div>` : ''}<button class="acct" data-acct aria-expanded="${S.acct}"><span class="av">MP</span><span class="grow"><b>Monica Patel</b><small>Admin, ${S.ws === 'own' ? 'Harbor Labs' : 'Redwood Inference'}</small></span>${icon('chevron-down', 'muted')}</button></div>`;
}
const menu = `<button class="ib" id="menu" aria-label="Open menu">${icon('menu')}</button>`;
const composer = `<div class="box"><textarea rows="1" aria-label="Ask orgbrain" placeholder="Ask, or tell me something to remember"></textarea><button class="btn pri send" data-send aria-label="Send">${icon('arrow-up')}</button></div>`;
const claimHTML = (t, i, live) => `<button class="claim ${live ? 'in' : ''}" data-c="${i}" aria-pressed="${S.open && i === S.active}">${esc(t.a[i][0])}</button>`;
const stepsHTML = (t) => `<div class="steps" ${S.steps ? 'data-open' : ''}><button data-steps aria-expanded="${S.steps}">${stepSummary(t)}${icon('chevron-right', 'chev')}</button>${S.steps ? `<ul>${t.steps.map((s) => { const [ic, x] = stepLine(s); return `<li class="st">${icon(ic)}<span class="t">${x}</span></li>`; }).join('')}</ul>` : ''}</div>`;
function noteHTML() {
  const d = S.note !== 'pending';
  return `<div class="note"><div class="who">${icon('bookmark')}<span>${d ? 'Team note' : 'Remember this for the team?'}</span></div><div class="txt">${NOTE}</div><div class="who">From Monica Patel in this chat</div><footer>${d ? `<span class="${S.note === 'approved' ? 'ok' : 'muted'}">${S.note === 'approved' ? 'Approved. Everyone in Redwood Inference can find it now.' : 'Rejected. orgbrain won’t use it.'}</span>` : '<button class="btn pri" data-note="approved">Approve</button><button class="btn sec" data-note="rejected">Reject</button>'}</footer></div>`;
}
const srcsHTML = (t) => `<div class="srcs">${threadDocs(t).map((k) => `<button class="src" data-d="${k}" aria-pressed="${S.open && PASSAGES[cites(t)[S.active]].doc === k}">${appIcon(DOCS[k].source)}<span class="t grow">${esc(docTitle(k))}</span><span class="faint">${APPS[DOCS[k].source]}</span></button>`).join('')}</div><p class="meta">${t.recorded ? 'Recorded orgbrain answer' : 'Sample answer, written from the real demo documents'}</p>`;
const followHTML = (t) => t.id === 'arkadia' ? `<p class="bub">Remember that for next time: compare them on compute cost, not the invoice.</p><p class="say">I wrote it up as a note. I’ll start using it once an admin approves it.</p>${noteHTML()}` : '';

function main() {
  const t = T();
  if (VIEWS[S.view]) { $('#main').innerHTML = `<div class="bar">${menu}</div><div id="scroll"><div class="pg">${VIEWS[S.view]()}</div></div>`; return; }
  if (FAKE[ST] && !S.retried) { $('#main').innerHTML = `<div class="bar">${menu}</div><div id="scroll"><div class="col">${FAKE[ST](t)}</div></div><div id="comp">${['queued', 'running'].includes(ST) ? composer.replace('data-send aria-label="Send"', 'data-stop aria-label="Stop"').replace(icon('arrow-up'), icon('square')) : composer}</div>`; return; }
  $('#main').innerHTML = t ? `<div class="bar">${menu}</div><div id="scroll"><div class="col"><h1>${esc(S.q || t.q)}</h1>${stepsHTML(t)}${t.a.map((_, i) => claimHTML(t, i)).join('')}${srcsHTML(t)}${followHTML(t)}</div></div><div id="comp">${composer}</div>`
    : `<div class="bar">${menu}</div><div id="empty"><h1>What do you want to know, Monica?</h1>${composer}<ul>${S.ws === 'own' ? `<li><button data-view="connectors">${icon('plug')}<span>Connect Slack, Gmail, Drive or GitHub</span></button></li>` : THREADS.slice(0, 4).map((x) => `<li><button data-ask="${x.id}">${icon('corner-down-right')}<span>${x.q}</span></button></li>`).join('')}</ul></div>`;
}
// the states a question or a chat can be in besides answered
const turnFail = (t, m, retry = true) => `<h1>${esc(t.q)}</h1><div class="fail" ${retry ? 'role="alert"' : ''}>${icon(retry ? 'circle-alert' : 'square')}<div><b>${m[0]}</b><p>${m[1]}</p></div><button class="btn sec" data-rerun>${retry ? 'Try again' : 'Ask again'}</button></div>`;
const FAKE = {
  loading: () => skel([62, 40, 0, 96, 90, 52, 0, 94, 70]),
  queued: (t) => `<h1>${esc(t.q)}</h1><p class="st">${icon('clock')}Waiting, 2 questions ahead of yours</p>`,
  running: (t) => `<h1>${esc(t.q)}</h1><div class="live">${t.steps.slice(0, 3).map((s, i) => { const [ic, x] = stepLine(s); return `<p class="st">${icon(ic)}<span class="t">${x}</span>${i === 2 ? icon('loader-circle', 'spin') : ''}</p>`; }).join('')}</div>`,
  failed: (t) => turnFail(t, ['The model didn’t answer', 'It returned an error before finishing. Your question is still here.']),
  dropped: (t) => turnFail(t, ['Lost the connection before the answer', 'The server stopped responding partway through.']),
  stopped: (t) => turnFail(t, ['You stopped this answer', 'Nothing was saved from it.'], false),
  missing: () => `<h1>This chat doesn’t exist</h1><p class="say" style="margin-top:0">It may belong to another workspace, or the link is wrong.</p><p><button class="btn pri" data-new>Start a new chat</button></p>`,
};
function docPane() {
  const t = T(), e = $('#doc'); e.hidden = !S.open || !t || S.view !== 'chat'; if (e.hidden) return;
  const all = cites(t), pid = all[S.active], k = PASSAGES[pid].doc, d = DOCS[k];
  e.innerHTML = `<div class="bar">${appIcon(d.source)}<span class="t grow">${APPS[d.source]}</span><button class="ib" data-close aria-label="Close document">${icon('x')}</button></div><div class="head"><h2 class="doc-t">${esc(docTitle(k))}</h2><div class="id mono t">${d.doc_id}</div></div><div id="body" tabindex="0"><div class="doc">${renderDoc(k, all.filter((p) => PASSAGES[p].doc === k).map((id) => ({ id, style: '' })))}</div></div>`;
  const b = $('#body'), m = $(`mark[data-p=${pid}]`, b); m.dataset.on = ''; b.scrollTop = m.getBoundingClientRect().top - b.getBoundingClientRect().top - 120;
}
function draw(keep) { const y = keep && $('#scroll') ? $('#scroll').scrollTop : 0; side(); main(); docPane(); if ($('#scroll')) $('#scroll').scrollTop = y; }
function show(id) { S.run++; Object.assign(S, { view: 'chat', retried: true, id, active: 0, open: false, steps: false, q: null }); draw(); }
async function ask(t, q) {
  const run = ++S.run; Object.assign(S, { view: 'chat', retried: true, id: t.id, active: 0, open: false, steps: false, q }); draw();
  const col = $('.col'); col.innerHTML = `<h1>${esc(q)}</h1><div class="steps"></div>`;
  for (const s of t.steps) { const [ic, x] = stepLine(s); $('.steps', col).innerHTML = `<div class="st in">${icon(ic)}<span class="t">${x}</span>${icon('loader-circle', 'spin')}</div>`; await wait(800); if (run !== S.run) return; }
  $('.steps', col).outerHTML = stepsHTML(t);
  for (let i = 0; i < t.a.length; i++) { col.insertAdjacentHTML('beforeend', claimHTML(t, i, true)); await wait(420); if (run !== S.run) return; }
  col.insertAdjacentHTML('beforeend', srcsHTML(t));
}
function submit() { const ta = $('textarea'), q = ta.value.trim(); if (!q) return ta.focus(); const t = S.ws === 'demo' && closest(q); if (t) ask(t, q); else toast(S.ws === 'own' ? 'This sample workspace has no answers. Switch to Redwood to try questions.' : 'This mockup has five prepared questions. Pick one from the list.'); }
document.addEventListener('click', (e) => {
  const b = e.target.closest('button'), sd = $('#side'); if (!b) { if (!e.target.closest('#side')) delete sd.dataset.open; if (S.acct || X.menu) { S.acct = false; X.menu = null; draw(true); } return; }
  const d = b.dataset;
  if (b.id === 'menu') sd.dataset.open = ''; else if ('acct' in d) { S.acct = !S.acct; side(); } else if (d.ws) { S.ws = d.ws; S.acct = false; S.retried = true; if (S.view === 'chat') show(d.ws === 'own' ? null : 'arkadia'); else draw(); } else if ('out' in d) location.href = `c-auth.html?page=login&theme=${document.documentElement.dataset.theme}`;
  else if (d.view) { S.run++; Object.assign(S, { view: d.view, open: false, retried: S.view !== d.view || S.retried }); draw(); delete sd.dataset.open; }
  else if ('rerun' in d) ask(T(), T().q); else if ('stop' in d) { toast('Stopped'); show(S.id); }
  else if (screenClick(b, d)) return;
  else if ('new' in d) { show(null); delete sd.dataset.open; $('textarea').focus(); } else if (d.t) { S.ws = 'demo'; show(d.t); delete sd.dataset.open; }
  else if (d.ask) { const t = THREADS.find((x) => x.id === d.ask); ask(t, t.q); } else if ('send' in d) submit();
  else if ('c' in d) { S.open = !(S.open && S.active === +d.c); S.active = +d.c; draw(true); }
  else if (d.d) { S.active = cites(T()).findIndex((p) => PASSAGES[p].doc === d.d); S.open = true; draw(true); }
  else if ('close' in d) { S.open = false; draw(true); } else if ('steps' in d) { S.steps = !S.steps; draw(true); }
  else if (d.note) { S.note = X.notes[X.notes.findIndex((m) => m.id === 1)].status = d.note; X.notes.find((m) => m.id === 1).who = 'Monica Patel'; draw(true); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && e.target.matches('.box textarea')) { e.preventDefault(); submit(); } if (e.key === 'Escape' && !$('#dlg').open) { if (S.acct || X.menu) { S.acct = false; X.menu = null; draw(true); return; } if ('open' in $('#side').dataset) delete $('#side').dataset.open; else if (S.open) { S.open = false; draw(true); } } });
