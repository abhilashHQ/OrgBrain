// Memory, connectors and settings. Fields, statuses and rules follow the real app in web/; people, accounts and counts in "Harbor Labs" are made up.
const ST = Q.get('state');
const ago = (s) => s;
const X = {
  tab: 'waiting', forget: null, draft: '',
  notes: [
    { id: 1, text: NOTE, by: 'Monica Patel', chat: 'arkadia', when: '12 minutes ago', status: 'pending', fresh: true },
    { id: 2, text: 'perf-canary alerts go to #sre-pager.', by: 'Dev Patel', chat: 'canary', when: '3 hours ago', status: 'pending', fresh: true },
    { id: 3, text: 'Warm-pool handoff tokens default to 120 seconds. The 2025 runbook replaced the 180-second one.', by: 'Marisol Ortega', chat: 'ttl', when: '2 weeks ago', status: 'approved', who: 'Monica Patel' },
    { id: 4, text: 'Finance owns the billing_tag to GL code mapping. Ask them for the full list.', by: 'Monica Patel', when: '1 month ago', status: 'approved', who: 'Monica Patel' },
    { id: 5, text: 'Global rollouts can skip the canary for patch releases.', by: 'Ethan Brooks', chat: 'canary', when: '3 weeks ago', status: 'rejected', who: 'Monica Patel' },
    { id: 6, text: 'Handoff tokens last 180 seconds.', by: 'Dev Patel', when: '1 month ago', status: 'forgotten', who: 'Monica Patel' },
  ],
  acc: [
    { id: 'a1', kind: 'slack', label: 'Harbor Labs · orgbrain', scope: 'workspace', status: 'active', docs: 1840, sync: 'Synced 2 minutes ago' },
    { id: 'a2', kind: 'gmail', label: 'monica@harborlabs.example', scope: 'personal', status: 'needs_auth', docs: 612, sync: 'Synced 3 days ago', err: 'Google signed this account out. Reconnect to keep syncing.' },
    { id: 'a3', kind: 'google_drive', label: 'monica@harborlabs.example', scope: 'workspace', status: 'active', docs: 327, skipped: 14, sync: 'Synced 6 minutes ago' },
  ],
  menu: null, confirm: null, repos: null, sel: ['harbor-labs/api', 'harbor-labs/web'], rq: '', up: [], folder: '',
  rt: 'codex', model: 'gpt-6.2-sol', effort: 'medium', base: 'https://openrouter.ai/api/v1', env: 'OPENAI_API_KEY', saved: false,
  people: [['Monica Patel', 'monica@harborlabs.example', 'admin'], ['Dev Patel', 'dev@harborlabs.example', 'member'], ['Marisol Ortega', 'marisol@harborlabs.example', 'admin']],
  inv: [['ethan@harborlabs.example', 'member', 'Dec 28, 2026']], link: '', tok: [['Editor on my laptop', 'Last used Dec 21, 2026'], ['Nightly report', 'Never used']], secret: '', setErr: '',
};
const REPOS = ['harbor-labs/api', 'harbor-labs/web', 'harbor-labs/infra', 'harbor-labs/handbook', 'harbor-labs/mobile', 'monica/dotfiles'];
const KINDS = {
  slack: { name: 'Slack', app: 'slack', syncs: 'Threads in the public and private channels the bot is in', scopes: ['workspace'], field: ['Bot User OAuth Token', 'Paste the xoxb- token from Install App.'] },
  gmail: { name: 'Gmail', app: 'gmail', syncs: 'Your mail, searchable only by you', scopes: ['personal'] },
  google_drive: { name: 'Google Drive', app: 'google_drive', syncs: 'Docs, sheets and slides you can open', scopes: ['workspace', 'personal'] },
  github: { name: 'GitHub', app: 'github', syncs: 'Issues, pull requests, discussions and Markdown docs', scopes: ['workspace'], device: true },
};
const DEMO = [['slack', 285605], ['gmail', 121390], ['linear', 35308], ['google_drive', 25108], ['hubspot', 15017], ['fireflies', 10173], ['github', 8052], ['jira', 6120], ['confluence', 5189]];
const n0 = (n) => n.toLocaleString('en-US');
const head = (t, p, x = '') => `<header class="ph"><div><h1>${t}</h1><p>${p}</p></div>${x}</header>`;
const dot = (k) => `<i class="dot ${k}"></i>`;
const sel = (k, v, l) => `<span class="sel"><select data-${k} aria-label="${l}">${['member', 'admin'].map((r) => `<option value="${r}" ${r === v ? 'selected' : ''}>${r === 'admin' ? 'Admin' : 'Member'}</option>`).join('')}</select>${icon('chevron-down')}</span>`;
const skel = (rows) => `<div class="sk" aria-label="Loading" role="status">${rows.map((w) => `<i style="width:${w}%"></i>`).join('')}</div>`;
const failed = (what) => `<div class="fail" role="alert">${icon('circle-alert')}<div><b>Couldn’t load ${what}</b><p>orgbrain’s server didn’t answer. Check that the API is running, then try again.</p></div><button class="btn sec" data-retry>Try again</button></div>`;

/* memory */
const TABS = [['waiting', 'Waiting', ['pending']], ['remembered', 'Remembered', ['approved']], ['history', 'History', ['rejected', 'forgotten']]];
const NONE = { waiting: ['Nothing waiting', 'Teach me something above, or I’ll propose notes from chats.'], remembered: ['No notes yet', 'Approve one from Waiting and I’ll start using it.'], history: ['No history yet', 'Rejected and forgotten notes end up here.'] };
const notes = () => S.ws === 'demo' ? X.notes : [];
function memoryView() {
  const st = TABS.find((t) => t[0] === X.tab), L = notes().filter((m) => st[2].includes(m.status)), c = (s) => notes().filter((m) => s.includes(m.status)).length;
  const row = (m) => { const from = `From ${m.by} ${m.chat ? `<button class="lk" data-t="${m.chat}">in a chat</button>` : 'on this page'}`; return `<li class="mem"><div class="grow"><p class="mt ${['rejected', 'forgotten'].includes(m.status) ? 'gone' : ''}">${esc(m.text)}</p><p class="mm">${from}${m.status === 'pending' ? `, ${ago(m.when)}` : `, ${m.status} by ${m.who} ${ago(m.when)}`}</p>${X.forget === m.id ? `<div class="ask"><p>Forget this? I’ll stop using it and drop it from the index.</p><button class="btn sec" data-keep>Keep</button><button class="btn bad" data-mem="forgotten" data-id="${m.id}">Forget</button></div>` : ''}</div>${m.status === 'pending' ? `<div class="mb"><button class="btn pri" data-mem="approved" data-id="${m.id}">Approve</button><button class="btn sec" data-mem="rejected" data-id="${m.id}">Reject</button></div>` : m.status === 'approved' && X.forget !== m.id ? `<div class="mb"><button class="btn sec" data-forget="${m.id}">Forget</button></div>` : ''}</li>`; };
  return head('Memory', 'Things the team told me to remember. I only treat a note as true once an admin approves it.') + (ST === 'error' && !S.retried ? failed('memory') : `
  <form class="teach" data-teach><label for="teach">Teach orgbrain</label><textarea id="teach" rows="2" placeholder="A decision, a new owner, a renamed system">${esc(X.draft)}</textarea><div><span class="muted grow">It waits for an admin before I use it.</span><button class="btn pri">Propose</button></div></form>
  <div class="tabs" role="tablist" aria-label="Notes">${TABS.map(([k, t, s]) => `<button role="tab" data-tab="${k}" aria-selected="${X.tab === k}">${t}<span class="num">${c(s) || ''}</span></button>`).join('')}</div>
  <div role="tabpanel">${ST === 'loading' ? skel([72, 34, 88, 30, 64, 38]) : L.length ? `<ul class="list">${L.map(row).join('')}</ul>` : `<div class="none"><b>${NONE[X.tab][0]}</b><p>${NONE[X.tab][1]}</p></div>`}</div>`);
}

/* connectors */
function accountRow(a) {
  const k = KINDS[a.kind], paused = a.status === 'paused', bad = a.status === 'needs_auth', b = (x, t, off, c = '') => `<button role="menuitem" class="${c}" data-act="${x}" data-id="${a.id}" ${off ? 'disabled' : ''}>${t}</button>`;
  const state = a.busy ? [`run`, 'Syncing'] : bad ? ['err', 'Needs reconnect'] : paused ? ['off', 'Paused'] : a.docs ? ['ok', 'Connected'] : a.wait ? ['off', 'No repos picked yet'] : ['run', 'First sync running'];
  return `<div class="ac"><div class="grow"><p class="an"><b class="t">${esc(a.label)}</b><span>${a.scope === 'personal' ? 'Just me' : 'Workspace'}</span></p><p class="as num">${dot(state[0])}${state[1]}${a.docs ? `, ${n0(a.docs)} documents` : ''}${a.skipped ? `, ${a.skipped} unsupported skipped` : ''}. ${a.sync}</p>${a.err ? `<p class="er">${a.err}</p>` : ''}</div>${bad ? `<button class="btn sec" data-act="reconnect" data-id="${a.id}">Reconnect</button>` : ''}<div class="pop"><button class="ib" data-menu="${a.id}" aria-label="Manage ${esc(a.label)}" aria-expanded="${X.menu === a.id}">${icon('ellipsis')}</button>${X.menu === a.id ? `<div class="menu" role="menu">${b('sync', 'Sync now', a.status !== 'active')}${b('pause', paused ? 'Resume' : 'Pause', bad)}${b('reconnect', 'Reconnect')}${a.kind === 'github' ? b('repos', 'Choose repos') : ''}${b('confirm', 'Disconnect', false, 'er')}</div>` : ''}</div></div>
  ${X.confirm === a.id ? `<div class="ask"><p>Disconnect and remove its ${n0(a.docs)} synced documents?</p><button class="btn sec" data-keep>Cancel</button><button class="btn bad" data-act="disconnect" data-id="${a.id}">Disconnect</button></div>` : ''}
  ${X.repos === a.id ? repoPicker() : ''}`;
}
const repoList = () => { const m = REPOS.filter((r) => r.includes(X.rq.trim().toLowerCase())); return m.map((r) => `<label><input type="checkbox" value="${r}" ${X.sel.includes(r) ? 'checked' : ''}><span class="t">${r}</span></label>`).join('') || '<p class="muted">No matches.</p>'; };
const repoPicker = () => `<fieldset class="repos"><legend>Everyone in this workspace can search the repos you pick, including private ones.</legend><div class="find">${icon('search')}<input type="search" id="rq" placeholder="Search repos" aria-label="Search repos" value="${esc(X.rq)}"></div><div id="rl">${repoList()}</div><div class="rb"><span class="grow muted num" id="rn">${X.sel.length} selected</span><button class="btn sec" data-keep>Cancel</button><button class="btn pri" data-act="saverepos">Save</button></div></fieldset>`;
function connectorsView() {
  const demo = S.ws === 'demo';
  const top = head('Connectors', demo ? 'The Redwood demo comes with its data already indexed. Switch to your own workspace to connect real accounts.' : 'Everything is copied to this machine only, then indexed so I can search and cite it.');
  if (ST === 'error' && !S.retried) return top + failed('connectors');
  if (ST === 'loading') return top + skel([44, 80, 30, 52, 76, 36, 48, 70]);
  const docs = demo ? 511962 : X.acc.reduce((s, a) => s + a.docs, 0) + 42 + X.up.filter((u) => u[1] === 'ok').length, wait = X.acc.some((a) => a.busy || (!a.docs && !a.wait)) && !demo;
  const sum = `<p class="sum num">${dot(wait ? 'run' : 'ok')}${n0(docs)} documents. ${wait ? 'Indexing new ones now.' : 'The index is up to date.'}</p>`;
  if (demo) return top + sum + `<ul class="list">${DEMO.map(([a, n]) => `<li class="cn"><div class="ch">${appIcon(a)}<div class="grow"><b>${APPS[a]}</b><p>Redwood demo data</p></div><span class="num">${n0(n)} documents</span></div></li>`).join('')}</ul><button class="btn sec" data-ws="own">Open Harbor Labs</button>`;
  return top + sum + `<ul class="list">${Object.entries(KINDS).map(([id, k]) => { const A = X.acc.filter((a) => a.kind === id); return `<li class="cn"><div class="ch">${appIcon(k.app)}<div class="grow"><b>${k.name}</b><p>${k.syncs}</p></div><button class="btn ${A.length ? 'sec' : 'pri'}" data-connect="${id}">${A.length ? 'Add account' : 'Connect'}</button></div>${A.map(accountRow).join('')}</li>`; }).join('')}</ul>
  <h2 class="sh">Files</h2><ul class="list"><li class="cn"><div class="ch">${icon('folder')}<div class="grow"><b>handbook</b><p class="mono">/data/folders/handbook</p></div><span class="num muted">${X.folder || '42 of 42 indexed'}</span><button class="btn sec" data-folder ${X.folder === 'Syncing' ? 'disabled' : ''}>Sync now</button></div></li>${X.up.map(([f, s]) => `<li class="cn"><div class="ch">${icon('file-text')}<div class="grow"><b class="t">${esc(f)}</b><p class="${s === 'no' ? 'er' : ''}">${s === 'ok' ? 'Indexed, ask me about it' : s === 'no' ? 'Skipped. It isn’t a .md, .txt, .pdf or .docx file' : 'Saved, indexing'}</p></div></div></li>`).join('')}</ul>
  <label class="drop" id="drop">${icon('upload')}<span>Drop .md, .txt, .pdf or .docx files here, or <u>browse</u></span><input type="file" multiple accept=".md,.txt,.pdf,.docx" aria-label="Upload files"></label>`;
}
function connectDialog(id, re) {
  const k = KINDS[id], d = $('#dlg'); let scope = re ? re.scope : k.scopes[0];
  let pat = false; const body = (step) => `<form method="dialog"><header>${appIcon(k.app)}<h2 class="grow">${re ? 'Reconnect' : 'Connect'} ${k.name}</h2><button class="ib" value="no" aria-label="Close" formnovalidate>${icon('x')}</button></header>
    ${step === 'code' ? `<p>Enter this code on GitHub to approve orgbrain.</p><div class="code mono"><b>WXYZ-1234</b><button type="button" class="btn sec" data-code>${icon('copy')}<span>Copy</span></button></div><p class="st">${icon('loader-circle', 'spin')}Waiting for approval on GitHub</p>` : `${k.scopes.length > 1 && !re ? `<fieldset><legend>Who can search it?</legend>${k.scopes.map((s) => `<label class="rad"><input type="radio" name="scope" value="${s}" ${s === scope ? 'checked' : ''}><span><b>${s === 'workspace' ? 'The workspace' : 'Just me'}</b><small>${s === 'workspace' ? 'People each file is shared with' : 'Only you, whatever the file’s sharing says'}</small></span></label>`).join('')}</fieldset>` : `<p>${re ? esc(re.label) : scope === 'personal' ? 'Only you can search this account.' : 'Shared with the workspace.'}</p>`}
    ${pat ? '<label class="fl">Personal access token<input type="password" autocomplete="off" placeholder="Mockup only, leave this empty"><small>Fine-grained or classic. orgbrain only reads.</small></label>' : ''}${k.field ? `<label class="fl">${k.field[0]}<input type="password" autocomplete="off" placeholder="Mockup only, leave this empty"><small>${k.field[1]}</small></label>` : ''}`}
    <footer>${step === 'code' ? '<button class="btn pri" value="yes">Simulate approval</button>' : `<button class="btn pri" type="${k.device && !pat ? 'button' : 'submit'}" value="yes" ${k.device && !pat ? 'data-getcode' : ''}>${pat ? 'Connect' : k.device ? 'Get a code' : k.field ? (re ? 'Reconnect' : 'Connect') : 'Continue to Google'}</button>${k.device ? `<button type="button" class="alt" data-pat>${pat ? 'Use a sign-in code instead' : 'Use a personal access token instead'}</button>` : ''}`}</footer></form>`;
  d.innerHTML = body(); d.returnValue = ''; d.showModal();
  d.onclick = async (e) => { if (e.target === d) d.close('no'); if (e.target.closest('[data-getcode]')) d.innerHTML = body('code'); if (e.target.closest('[data-pat]')) { pat = !pat; d.innerHTML = body(); } const c = e.target.closest('[data-code]'); if (c) { try { await navigator.clipboard.writeText('WXYZ-1234'); } catch {} $('span', c).textContent = 'Copied'; } };
  d.onclose = () => {
    if (d.returnValue !== 'yes') return;
    if (re) { Object.assign(re, { status: 'active', err: '', sync: 'Synced just now' }); toast(`${k.name} is connected again`); } else { scope = $('input[name=scope]:checked', d)?.value || scope;
      const a = { id: `a${Date.now()}`, kind: id, label: id === 'github' ? 'monica-harbor' : id === 'slack' ? 'Harbor Community · orgbrain' : 'monica.personal@harborlabs.example', scope, status: 'active', docs: 0, sync: id === 'github' ? '' : 'Connected just now', wait: id === 'github' }; X.acc.push(a); if (id === 'github') X.repos = a.id; else first(a); }
    draw(true);
  };
}
const first = (a) => setTimeout(() => { a.docs = a.kind === 'github' ? 214 : 96; a.sync = 'Synced just now'; if (S.view === 'connectors') draw(true); }, 2600);

/* settings */
function settingsView() {
  const own = S.ws === 'own', sec = (t, p, b) => `<section class="set"><div><h2>${t}</h2><p>${p}</p></div><div>${b}</div></section>`, top = head('Settings', own ? 'Harbor Labs' : 'Redwood Inference, demo workspace');
  if (ST === 'loading') return top + skel([40, 86, 62, 30, 74, 58]);
  const down = ST === 'error' && !S.retried;
  if (down) return top + failed('settings');
  const copy = (v, l) => `<div class="cp"><label>${l}<input class="mono" readonly value="${v}"></label><button class="btn sec" data-cp="${v}">${icon('copy')}<span>Copy</span></button></div>`;
  return top + sec('Members', 'Admins approve notes, connect apps and invite people.', `${X.setErr ? `<p class="er" role="alert">${X.setErr}</p>` : ''}<ul class="list">${X.people.map(([n, e, r], i) => `<li class="pr"><span class="av">${initials(n)}</span><div class="grow"><b class="t">${n}${i ? '' : ' (you)'}</b><p class="t">${e}</p></div>${sel(`role="${i}"`, r, `Role for ${n}`)}<button class="ib" data-rm="${i}" aria-label="Remove ${n}">${icon('x')}</button></li>`).join('')}</ul>`)
  + sec('Invites', 'Links work once and expire after 7 days.', `<form class="ln" data-invite><input name="e" type="email" required placeholder="teammate@company.com" aria-label="Invite email">${sel('irole', 'member', 'Invite role')}<button class="btn pri">Create link</button></form>${X.link ? copy(X.link, 'Send this link to your teammate') : ''}<ul class="list">${X.inv.map(([e, r, d], i) => `<li class="pr"><div class="grow"><b class="t">${esc(e)}</b><p>${r === 'admin' ? 'Admin' : 'Member'}, expires ${d}</p></div><button class="btn sec" data-unv="${i}">Revoke</button></li>`).join('') || '<li class="pr muted">No pending invites</li>'}</ul>`)
  + sec('Answer model', 'Used for the next question onward. Using a personal ChatGPT plan for a team bot is between you and OpenAI’s terms.', `<div class="seg" role="group" aria-label="Runtime"><button data-rt="codex" aria-pressed="${X.rt === 'codex'}">ChatGPT plan</button><button data-rt="api" aria-pressed="${X.rt === 'api'}">API key</button></div>
    ${X.rt === 'api' ? `<label class="fl">Base URL<input data-f="base" value="${X.base}"></label>` : ''}<label class="fl">Model<input data-f="model" value="${X.model}" list="ml"><datalist id="ml"><option value="gpt-6-luna"><option value="gpt-6.2-sol"></datalist></label>
    ${X.rt === 'codex' ? `<div class="fl" role="group" aria-label="Effort">Effort<div class="seg">${['minimal', 'low', 'medium', 'high'].map((e) => `<button data-eff="${e}" aria-pressed="${X.effort === e}">${e[0].toUpperCase()}${e.slice(1)}</button>`).join('')}</div></div>` : `<label class="fl">Environment variable holding the key<input class="mono" data-f="env" value="${X.env}">${X.saved ? '<small class="ok">Set on the server</small>' : '<small>The key itself stays on the server. Only its name goes here.</small>'}</label>`}
    <div class="sv"><button class="btn pri" data-save>Save</button>${X.saved ? '<span class="ok in" role="status">Saved. The next question uses it.</span>' : ''}</div><p class="as">${dot('ok')}Server is up, answering with ${X.rt === 'codex' ? 'Codex' : 'an API key'} on ${esc(X.model)}</p>`)
  + sec('API tokens', 'For MCP clients and scripts. A token can search what you can.', `<form class="ln" data-token><input name="n" required maxlength="128" placeholder="Token name" aria-label="Token name"><button class="btn pri">Create token</button></form>${X.secret ? copy(X.secret, 'Copy it now, you won’t see it again') : ''}<ul class="list">${X.tok.map(([n, u], i) => `<li class="pr"><div class="grow"><b class="t">${esc(n)}</b><p>${u}</p></div><button class="btn sec" data-untok="${i}">Revoke</button></li>`).join('') || '<li class="pr muted">No active tokens</li>'}</ul>`);
}
const VIEWS = { memory: memoryView, connectors: connectorsView, settings: settingsView };

/* one click handler for the three screens; returns true when it took the click */
function screenClick(b, d) {
  const acc = X.acc.find((a) => a.id === d.id);
  if ('retry' in d) { S.retried = true; draw(); }
  else if (d.tab) { X.tab = d.tab; X.forget = null; draw(true); $(`[data-tab=${d.tab}]`).focus(); }
  else if (d.mem) { const m = X.notes.find((n) => n.id === +d.id); Object.assign(m, { status: d.mem, who: 'Monica Patel', when: 'just now' }); X.forget = null; if (m.id === 1) S.note = d.mem; draw(true); toast({ approved: 'Approved. I’ll use it from now on.', rejected: 'Rejected. I won’t use it.', forgotten: 'Forgotten' }[d.mem]); }
  else if (d.forget) { X.forget = +d.forget; draw(true); }
  else if ('keep' in d) { X.forget = X.confirm = X.repos = null; draw(true); }
  else if (d.menu) { X.menu = X.menu === d.menu ? null : d.menu; draw(true); $('.menu button:not(:disabled)')?.focus(); }
  else if (d.connect) connectDialog(d.connect);
  else if (d.act) {
    X.menu = null; X.confirm = null;
    if (d.act === 'sync') { acc.busy = true; setTimeout(() => { acc.busy = false; acc.sync = 'Synced just now'; if (S.view === 'connectors') draw(true); }, 1800); }
    else if (d.act === 'pause') acc.status = acc.status === 'paused' ? 'active' : 'paused';
    else if (d.act === 'reconnect') { draw(true); connectDialog(acc.kind, acc); return true; }
    else if (d.act === 'confirm') X.confirm = acc.id; else if (d.act === 'disconnect') { X.acc = X.acc.filter((a) => a !== acc); toast('Disconnected. Its documents are being removed.'); }
    else if (d.act === 'repos') X.repos = acc.id; else if (d.act === 'saverepos') { const a = X.acc.find((q) => q.id === X.repos); a.wait = !X.sel.length; if (a.wait) { a.docs = 0; a.sync = ''; } else { a.sync = 'Reading the repos you picked'; first(a); } X.repos = null; }
    draw(true);
  }
  else if ('folder' in d) { X.folder = 'Syncing'; draw(true); setTimeout(() => { X.folder = '1 updated, 42 indexed'; if (S.view === 'connectors') draw(true); }, 1500); }
  else if (d.rm) { const i = +d.rm; if (X.people[i][2] === 'admin' && X.people.filter((p) => p[2] === 'admin').length < 2) X.setErr = 'You can’t remove or demote the last admin.'; else { X.people.splice(i, 1); X.setErr = ''; } draw(true); }
  else if (d.unv) { X.inv.splice(+d.unv, 1); X.link = ''; draw(true); } else if (d.untok) { X.tok.splice(+d.untok, 1); X.secret = ''; draw(true); }
  else if (d.rt) { X.rt = d.rt; X.saved = false; draw(true); } else if (d.eff) { X.effort = d.eff; X.saved = false; draw(true); } else if ('save' in d) { X.saved = true; draw(true); }
  else if (d.cp) { navigator.clipboard.writeText(d.cp).then(() => { $('span', b).textContent = 'Copied'; }, () => { $('span', b).textContent = 'Select and copy'; }); }
  else return false;
  return true;
}
document.addEventListener('submit', (e) => {
  const f = e.target; if (f.method === 'dialog') return; e.preventDefault(); const v = new FormData(f);
  if ('teach' in f.dataset) { const t = $('#teach').value.trim(); if (!t) return $('#teach').focus(); if (S.ws === 'own') { toast('In this mockup, new notes only show up in the Redwood workspace.'); return; } X.notes.unshift({ id: Date.now(), text: t, by: 'Monica Patel', when: 'just now', status: 'pending' }); X.tab = 'waiting'; draw(true); }
  if ('invite' in f.dataset) { X.inv.unshift([v.get('e'), $('select', f).value, 'Dec 30, 2026']); X.link = 'https://orgbrain.example/invite/sample-link'; draw(true); }
  if ('token' in f.dataset) { X.tok.unshift([v.get('n'), 'Never used']); X.secret = 'sample-token-shown-once'; draw(true); }
});
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.matches('[data-role]')) { const p = X.people[+t.dataset.role]; if (p[2] === 'admin' && t.value === 'member' && X.people.filter((q) => q[2] === 'admin').length < 2) X.setErr = 'You can’t remove or demote the last admin.'; else { p[2] = t.value; X.setErr = ''; } draw(true); }
  if (t.closest('#rl')) { X.sel = t.checked ? [...X.sel, t.value] : X.sel.filter((r) => r !== t.value); $('#rn').textContent = `${X.sel.length} selected`; }
  if (t.type === 'file') upload([...t.files].map((f) => f.name));
});
document.addEventListener('input', (e) => { const t = e.target; if (t.id === 'rq') { X.rq = t.value; $('#rl').innerHTML = repoList(); } if (t.dataset.f) { X[t.dataset.f] = t.value; X.saved = false; } if (t.id === 'teach') X.draft = ''; });
function upload(names) { const add = names.map((n) => [n, /\.(md|txt|pdf|docx)$/i.test(n) ? 'wait' : 'no']); X.up.push(...add); draw(true); setTimeout(() => { add.forEach((a) => { if (a[1] === 'wait') a[1] = 'ok'; }); if (S.view === 'connectors') draw(true); }, 1800); }
for (const n of ['dragover', 'dragleave', 'drop']) document.addEventListener(n, (e) => { const d = e.target.closest?.('#drop'); if (!d) return; e.preventDefault(); d.classList.toggle('over', n === 'dragover'); if (n === 'drop') upload([...e.dataTransfer.files].map((f) => f.name)); });
