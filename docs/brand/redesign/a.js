// The mark: a block of pages with one flag sticking out
const markA = `<svg class="mk" viewBox="0 0 20 20" aria-hidden="true"><path fill="currentColor" d="M4 2h9a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z"/><path fill="var(--f2)" d="M11 6h8v4h-8z"/></svg>`;
const flagMarks = (t, doc) => cites(t).map((id, i) => ({ id, i, style: `--tint:var(--t${i + 1})` })).filter((m) => PASSAGES[m.id].doc === doc);
