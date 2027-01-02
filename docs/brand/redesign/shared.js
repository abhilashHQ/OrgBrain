const Q = new URLSearchParams(location.search);
document.documentElement.dataset.theme = Q.get('theme') || 'light';
const STILL = Q.has('still') || matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const wait = (ms) => new Promise((r) => setTimeout(r, STILL ? 0 : ms));
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const icon = (n, c = '') => `<svg class="i ${c}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n]}</svg>`;
const APPS = { slack: 'Slack', gmail: 'Gmail', google_drive: 'Google Drive', github: 'GitHub', jira: 'Jira', confluence: 'Confluence', linear: 'Linear', hubspot: 'HubSpot', notion: 'Notion', fireflies: 'Fireflies', files: 'Files', memory: 'Memory' };
const appIcon = (s) => s === 'fireflies' ? icon('mic') : s === 'files' ? icon('folder') : s === 'memory' ? icon('bookmark') : `<img class="app" src="apps/${s}.svg" alt="">`;
const initials = (n) => n.split(/[\s_]+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const docTitle = (k) => DOCS[k].source === 'slack' ? `#${DOCS[k].title}` : DOCS[k].title;
const fmtDate = (d) => d ? new Date(`${d}T12:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
const byline = (p) => [p.who, fmtDate(p.date)].filter(Boolean).join(', ');
const threadDocs = (t) => [...new Set(t.a.flatMap(([, c]) => c.map((p) => PASSAGES[p].doc)))];
const cites = (t) => t.a.flatMap(([, c]) => c);

function stepLine([kind, arg]) {
  if (kind === 'search') return ['search', `Searched for “${esc(arg.length > 72 ? `${arg.slice(0, 72)}…` : arg)}”`];
  if (kind === 'lookup') return ['hash', `Looked up the exact phrase “${esc(arg)}”`];
  if (kind === 'remember') return ['bookmark', 'Proposed a note'];
  return ['file-text', `Read ${esc(docTitle(arg))}`];
}
function stepSummary(t) {
  const s = t.steps.filter((x) => x[0] === 'search' || x[0] === 'lookup').length, r = t.steps.filter((x) => x[0] === 'read').length;
  const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
  return `Searched ${n(s, 'time')}, read ${n(r, 'document')}${t.seconds ? ` in ${Math.round(t.seconds)} seconds` : ''}`;
}

// marks: [{ id, style }] wraps each passage, found by exact text, in <mark>
function renderDoc(key, marks = []) {
  const d = DOCS[key];
  let text = d.content;
  marks.forEach((m, i) => { text = text.replace(PASSAGES[m.id].text, (s) => `\u0001${i}\u0002${s}\u0003`); });
  const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*([^*\s][^*]*)\*/g, '<em>$1</em>')
    .replace(/\u0001(\d+)\u0002/g, (_, i) => `<mark data-p="${marks[i].id}" style="${marks[i].style}">`).replace(/\u0003/g, '</mark>');
  const msg = (who, when, body) => `<div class="msg"><span class="av">${initials(who)}</span><div><div class="by"><b>${esc(who)}</b>${when ? `<span>${when}</span>` : ''}</div><p>${inline(body)}</p></div></div>`;
  if (d.source === 'slack') {
    return text.split('\n\n').map((b) => { const m = b.match(/^([^:\n]{2,30}): ([\s\S]*)$/); return m ? msg(m[1], '', m[2]).replace(/\n/g, '<br>') : `<p>${inline(b)}</p>`; }).join('');
  }
  const L = text.split('\n'), out = [];
  L.forEach((raw, i) => {
    const l = raw.trim(); let m;
    if (!l) return;
    if ((m = l.match(/^(\d{4}-\d\d-\d\d)[ T][\d:Z]+ \(([^)]+)\): (.*)$/))) return out.push(msg(m[2], fmtDate(m[1]), m[3]));
    if (/^[a-z_ ]{4,32}:$/i.test(l) && d.source !== 'fireflies') { const h = l.slice(0, -1).replace(/_/g, ' '); return out.push(`<h4>${h[0].toUpperCase()}${h.slice(1)}</h4>`); }
    if (l.length < 70 && !/[.:,;]$/.test(l) && !/^(-|\d)/.test(l) && !(L[i - 1] || '').trim() && !(L[i + 1] || '').trim()) return out.push(`<h4>${inline(l)}</h4>`);
    if (/^(curl|psql|kubectl|which|POST|router-admin|\|)/.test(l)) return out.push(`<pre>${inline(l)}</pre>`);
    if (l.startsWith('- ')) return out.push(`<li>${inline(l.slice(2))}</li>`);
    if (/^\d+\)/.test(l)) return out.push(`<li class="n">${inline(l)}</li>`);
    out.push(`<p>${inline(l)}</p>`);
  });
  return out.join('');
}
let toastT;
function toast(m) {
  let e = $('#toast'); if (!e) { e = document.createElement('div'); e.id = 'toast'; e.role = 'status'; document.body.append(e); }
  e.textContent = m; e.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove('on'), 2600);
}
const LATER = 'I draw this screen after you pick a direction';
// Mockup matching only: which prepared question is closest to what was typed
function closest(q) {
  const w = q.toLowerCase().match(/[a-z0-9]{3,}/g) || [];
  const s = THREADS.map((t) => [w.filter((x) => `${t.q} ${t.title}`.toLowerCase().includes(x)).length, t]).sort((a, b) => b[0] - a[0])[0];
  return s[0] > 1 ? s[1] : null;
}
function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
