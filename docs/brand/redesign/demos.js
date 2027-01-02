// Interactive sections used by both landing pages. Markup only relies on base.css classes and each direction's tokens.
const press = (root, sel, v, key) => $$(sel, root).forEach((b) => b.setAttribute('aria-pressed', b.dataset[key] === v));

// Plays a thread inside a card. hooks: onStart(thread), onStep(thread, step), onClaim(thread, i, live), claim(text, i) -> html
function askDemo(root, { ids, hooks, auto = true }) {
  let run = 0, t;
  root.innerHTML = `<div class="ask-q" role="group" aria-label="Pick a question">${ids.map((id) => `<button data-q="${id}" aria-pressed="false">${THREADS.find((x) => x.id === id).q}</button>`).join('')}</div><div class="ask-a" aria-live="polite"></div><div class="ask-n"></div>`;
  const out = $('.ask-a', root), show = (i, live) => { $$('[data-c]', out).forEach((b) => b.setAttribute('aria-pressed', +b.dataset.c === i)); hooks.onClaim(t, i, live); };
  async function play(id, fast) {
    const r = ++run; t = THREADS.find((x) => x.id === id); press(root, '[data-q]', id, 'q'); hooks.onStart(t);
    out.innerHTML = '<div class="ask-s"></div>'; const st = $('.ask-s', out);
    $('.ask-n', root).textContent = t.recorded ? `Recorded run, sped up. The real one took ${Math.round(t.seconds)} seconds.` : 'Sample answer, written from the demo company’s real documents.';
    if (!fast) for (const s of t.steps) { const [ic, x] = stepLine(s); st.innerHTML = `<div class="st in">${icon(ic)}<span class="t">${x}</span></div>`; hooks.onStep?.(t, s); await wait(850); if (r !== run) return; }
    st.innerHTML = `<div class="st">${icon('check')}<span class="t">${stepSummary(t)}</span></div>`;
    for (let i = 0; i < t.a.length; i++) { out.insertAdjacentHTML('beforeend', hooks.claim(t.a[i][0], i)); show(i, true); await wait(fast ? 0 : 1100); if (r !== run) return; }
    show(0, false);
  }
  root.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.q) play(b.dataset.q); else if (b.dataset.c) { run++; if ($$('[data-c]', out).length < t.a.length) { st(); } show(+b.dataset.c, false); } });
  const st = () => { $$('[data-c]', out).forEach((x) => x.remove()); t.a.forEach(([x], i) => out.insertAdjacentHTML('beforeend', hooks.claim(x, i))); };
  play(ids[0], !auto || STILL);
  return play;
}

// Two runbooks, before and after the 2025 refresh
function versionsDemo(root) {
  const card = (k, pid) => `<article class="card ver" data-doc="${k}"><div class="card-h">${appIcon('confluence')}<span class="t grow">${esc(DOCS[k].title)}</span></div><div class="ver-b"><p class="muted">${fmtDate(PASSAGES[pid].date)}, ${PASSAGES[pid].who}</p><blockquote>${esc(PASSAGES[pid].text)}</blockquote><p class="ver-s"></p></div></article>`;
  root.innerHTML = `<div class="ver-top"><div class="seg" role="group" aria-label="When you ask"><button data-w="old">Asked in March 2025</button><button data-w="new">Asked today</button></div></div>
  <div class="ver-g"><div class="card ver-a"><div class="card-h">${icon('message-square')}<span class="t grow">What’s the default TTL for the handoff token?</span></div><div class="ver-b"><p class="big num"></p><p class="why"></p></div></div>${card('ttl24', 'ttl_old')}${card('ttl25', 'ttl_new')}</div>`;
  const set = (w) => {
    press(root, '[data-w]', w, 'w'); const now = w === 'new';
    $('.big', root).textContent = now ? '120 seconds' : '180 seconds';
    $('.why', root).textContent = now ? 'The 2025 runbook lowered it. The older runbook still says 180, so it shows up as history.' : 'The on-call runbook is the only version in the record, and it says 180.';
    const [o, n] = $$('[data-doc]', root); n.classList.toggle('off', !now); o.dataset.state = now ? 'old' : 'on'; n.dataset.state = now ? 'on' : 'none';
    $('.ver-s', o).textContent = now ? 'Replaced' : 'Governs the answer'; $('.ver-s', n).textContent = now ? 'Governs the answer' : 'Not written yet';
  };
  root.addEventListener('click', (e) => { const b = e.target.closest('[data-w]'); if (b) set(b.dataset.w); }); set('new');
}

// Tell, approve, ask again
function memoryDemo(root, onChange = () => {}) {
  let s = 'pending';
  const draw = () => {
    root.innerHTML = `<div class="mem-g">
    <div class="card"><div class="card-h"><span class="grow">Someone tells it</span></div><div class="mem-b"><p class="bub">Remember that perf-canary alerts now go to #sre-pager.</p><p>I wrote it up as a note for an admin to approve.</p></div></div>
    <div class="card"><div class="card-h"><span class="grow">You’re the admin</span></div><div class="mem-b"><p class="mem-t">perf-canary alerts go to #sre-pager.</p><p class="muted">From Dev Patel in a chat</p><div class="mem-f">${s === 'pending' ? '<button class="btn pri" data-m="approved">Approve</button><button class="btn sec" data-m="rejected">Reject</button>' : `<span class="${s === 'approved' ? 'ok' : 'muted'}">${s === 'approved' ? 'Approved by you' : 'Rejected by you'}</span><button class="btn sec" data-m="pending">${icon('rotate-cw')}Start over</button>`}</div></div></div>
    <div class="card"><div class="card-h"><span class="grow">Someone asks later</span></div><div class="mem-b"><p class="bub">Where do perf-canary alerts go?</p><p class="mem-r in">${s === 'approved' ? 'To #sre-pager. That’s a team note from Dev Patel, approved by you.' : s === 'rejected' ? 'I couldn’t find where they go. Nothing in the record says.' : 'I couldn’t find where they go. There’s no approved note about it.'}</p>${s === 'approved' ? `<p class="st in">${icon('bookmark')}Team note</p>` : ''}</div></div></div>`;
  };
  root.addEventListener('click', (e) => { const b = e.target.closest('[data-m]'); if (b) { s = b.dataset.m; draw(); onChange(s); $('[data-m]', root).focus({ preventScroll: true }); } }); draw();
}

// Visibility rules from docs/google.md, docs/slack.md and docs/github.md
function accessDemo(root) {
  const R = [['slack', '#incidents', 'Public channel', 'Everyone', 'MDE'], ['slack', '#leads', 'Private channel', 'Members matched by email', 'M'], ['gmail', 'Re: renewal terms', 'Monica’s mailbox', 'Only the person who connected it', 'M'], ['google_drive', 'Q1 capacity plan', 'Shared with Dev', 'People the file is shared with', 'MD'], ['github', 'redwood/runtime', 'Selected private repo', 'Everyone, even without GitHub access', 'MDE'], ['memory', 'perf-canary alerts go to #sre-pager', 'Approved note', 'Everyone', 'MDE']];
  root.innerHTML = `<div class="acc-h"><div class="seg" role="group" aria-label="Who is asking">${[['M', 'Monica'], ['D', 'Dev'], ['E', 'Ethan']].map(([k, n]) => `<button data-u="${k}">${n} asks</button>`).join('')}</div><span class="muted acc-n" role="status"></span></div><ul class="acc">${R.map(([s, n, w, r, u]) => `<li data-w="${u}">${appIcon(s)}<span class="acc-t"><b>${n}</b><small>${w}</small></span><span class="acc-r">${r}</span><span class="acc-s"></span></li>`).join('')}</ul>`;
  const set = (u) => { press(root, '[data-u]', u, 'u'); let n = 0; $$('.acc li', root).forEach((l) => { const y = l.dataset.w.includes(u); n += y; l.classList.toggle('no', !y); $('.acc-s', l).innerHTML = y ? `${icon('check')}<span>Searchable</span>` : `${icon('lock')}<span>Hidden</span>`; }); $('.acc-n', root).textContent = `${n} of ${R.length} searchable`; };
  root.addEventListener('click', (e) => { const b = e.target.closest('[data-u]'); if (b) set(b.dataset.u); }); set('M');
}

// Slack, browser and MCP
function doorsDemo(root) {
  const m = (who, body, bot) => `<div class="msg"><span class="av ${bot ? 'bot' : ''}">${bot ? BOTMARK : initials(who)}</span><div><div class="by"><b>${who}</b>${bot ? '<span>App</span>' : ''}</div><p>${body}</p></div></div>`;
  const V = {
    chime: ['Joins in Slack', `<div class="card-h">${appIcon('slack')}<span class="grow">#eng-platform</span></div><div class="door-b">${m('Marisol Ortega', 'handing off the us-east pool now. token’s good for 3 minutes right?')}${m('orgbrain', 'Jumping in: it’s 120 seconds now. The 2025 runbook lowered it from 180.', true)}<p class="st door-s">${appIcon('confluence')}<span class="t">GPU Warm-Pool Cross-Account Handoff Runbook (2025)</span></p></div>`, 'It reads the channels you invite it to and speaks up when the record contradicts what someone said. An hourly budget, 20 by default, keeps it from chatting too much.'],
    approve: ['Approves in Slack', `<div class="card-h">${appIcon('slack')}<span class="grow">#incidents</span></div><div class="door-b">${m('Dev Patel', '<b class="at">@orgbrain</b> remember that perf-canary alerts now go to #sre-pager')}${m('orgbrain', 'Proposed as a note: perf-canary alerts go to #sre-pager.', true)}<p class="door-s"><button class="btn pri" data-slack="Approved">Approve</button><button class="btn sec" data-slack="Rejected">Reject</button></p></div>`, 'Admins approve or reject notes from the thread. Slack accounts that aren’t mapped to a person can ask, but can’t approve.'],
    mcp: ['Serves your agents', `<div class="card-h">${icon('terminal')}<span class="grow">MCP</span></div><pre class="code-b" tabindex="0">search({
  query: "default TTL for the handoff token",
  sources: ["confluence"], k: 2
})

{
  ref: "a1b2c3",
  source: "confluence",
  title: "GPU Warm-Pool Cross-Account Handoff…",
  snippet: "Handshake tokens now default to TTL 120…"
}</pre>`, 'Any MCP client can use five tools: search, lookup, read_doc, find_people and propose_memory. The ref in this example is made up.'],
  };
  root.innerHTML = `<div class="seg" role="tablist" aria-label="Where it works">${Object.entries(V).map(([k, v]) => `<button role="tab" data-v="${k}">${v[0]}</button>`).join('')}</div><div class="door-g"><div class="card" role="tabpanel"></div><p class="door-x"></p></div>`;
  const set = (k) => { $$('[data-v]', root).forEach((b) => b.setAttribute('aria-selected', b.dataset.v === k)); $('.card', root).innerHTML = V[k][1]; $('.door-x', root).textContent = V[k][2]; };
  root.addEventListener('click', (e) => { const b = e.target.closest('[data-v]'), s = e.target.closest('[data-slack]'); if (b) set(b.dataset.v); if (s) s.parentElement.innerHTML = `<span class="muted">${s.dataset.slack} by you</span>`; }); set('chime');
}

const READS = [['slack', 'Slack', 'Threads in the channels you invite it to'], ['gmail', 'Gmail', 'Your threads, searchable only by you'], ['google_drive', 'Google Drive', 'Docs, Slides, first sheet of a spreadsheet'], ['github', 'GitHub', 'Issues, PRs, discussions, Markdown docs'], ['files', 'Folders and uploads', '.md, .txt, .pdf and .docx files']];
const DEMO_ONLY = ['linear', 'jira', 'confluence', 'hubspot', 'fireflies'];
const INSTALL = ['git clone https://github.com/abhilashHQ/OrgBrain.git orgbrain && cd orgbrain', 'cp .env.example .env', 'docker compose up -d', 'docker compose run --rm runner codex login --device-auth', 'docker compose run --rm api orgbrain demo'];
const readsHTML = () => `<ul class="reads">${READS.map(([s, n, d]) => `<li>${appIcon(s)}<b>${n}</b><span class="muted">${d}</span></li>`).join('')}</ul><p class="reads-n">${DEMO_ONLY.map(appIcon).join('')}<span>Linear, Jira, Confluence, HubSpot and Fireflies are in the demo data. Their connectors aren’t built yet.</span></p>`;
const installHTML = () => `<div class="card inst"><div class="card-h">${icon('terminal')}<span class="grow">Terminal</span><button class="btn sec" data-copy>${icon('copy')}<span>Copy</span></button></div><pre class="code-b" tabindex="0">${INSTALL.map(esc).join('\n')}</pre></div>`;
const SCORES = [['orgbrain, Codex gpt-6.2-sol at medium effort', 81.8], ['PipesHub, top of the public leaderboard', 91.5]];
const scoresHTML = () => `<div class="scores">${SCORES.map(([n, v]) => `<div><span class="grow">${n}</span><b class="num">${v}</b><i style="--w:${v}%"></i></div>`).join('')}</div>`;
document.addEventListener('click', async (e) => {
  const c = e.target.closest('[data-copy]'); if (!c) return;
  const s = $('span', c); try { await navigator.clipboard.writeText(INSTALL.join('\n')); s.textContent = 'Copied'; } catch { s.textContent = 'Select and copy'; } setTimeout(() => { s.textContent = 'Copy'; }, 1800);
});
