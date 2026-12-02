const { meetingId, sortTopics, plural, formatDuration, timeSpent } = CafeLean;
document.getElementById('code').textContent = meetingId;
document.getElementById('codeChip').textContent = meetingId;
// Back goes to the screen this device was using: the facilitator's if it holds the key
let holdsKey = false;
try { holdsKey = !!localStorage.getItem(`adminToken:${meetingId}`); } catch {}
let cameFrom = null;
try { cameFrom = sessionStorage.getItem(`screen:${meetingId}`); } catch {}
if (!['join', 'admin', 'board'].includes(cameFrom)) cameFrom = holdsKey ? 'admin' : 'join'; // opened in a new tab or from a pasted link
document.getElementById('back').href = `/${cameFrom}/${meetingId}`;
const socket = CafeLean.connect({ role: 'viewer' });
let state = null;

function el(tag, className, text){ const e = document.createElement(tag); if (className) e.className = className; if (text != null) e.textContent = text; return e; }

// Topics grouped the way a reader wants them: what was covered, what is being covered, what was left.
function groups(){
  const by = (col) => sortTopics(state.topics.filter((t) => (t.column || 'todo') === col));
  // Finished topics are listed in the order the meeting got through them
  const finished = by('done').sort((a, b) => (a.doneAt || 0) - (b.doneAt || 0));
  return [
    { title: 'Discussed', topics: finished.filter((t) => !t.partly), ordered: true },
    { title: 'Partly discussed', topics: finished.filter((t) => t.partly), ordered: false },
    { title: 'Being discussed', topics: by('doing'), ordered: false },
    // "Still to discuss" rather than "not discussed": a reopened topic may have had some time already
    { title: 'Still to discuss', topics: by('todo'), ordered: false },
  ].filter((g) => g.topics.length > 0);
}

function metaText(topic){
  const parts = [];
  if (topic.votes !== null && topic.votes !== undefined) parts.push(plural(topic.votes, 'vote'));
  else parts.push('votes hidden until voting ends');
  const spent = timeSpent(state, topic);
  if (spent >= 1000) parts.push(`${formatDuration(spent)} of discussion`);
  return parts.join(' · ');
}

const dateText = () => new Date(state.createdAt || Date.now()).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
function totalsText(){
  const done = CafeLean.discussedCount(state);
  const partly = CafeLean.partlyCount(state);
  return `${plural(state.topics.length, 'topic')}, ${done} discussed${partly ? `, ${partly} partly` : ''}, ${plural(state.totals.votesCast || 0, 'vote')} from ${state.totals.voters === 1 ? '1 person' : `${state.totals.voters || 0} people`}.`;
}

// A few things worth a second look: what the room wanted most, and what it talked about longest
function renderHighlights(){
  const box = document.getElementById('highlights');
  const tiles = [];
  const counted = state.topics.filter((t) => typeof t.votes === 'number' && t.votes > 0);
  const top = counted.sort((a, b) => b.votes - a.votes || a.createdAt - b.createdAt)[0];
  if (top) tiles.push(['Most wanted', top.title, plural(top.votes, 'vote')]);
  const talked = state.topics.map((t) => [t, timeSpent(state, t)]).filter(([, ms]) => ms >= 1000).sort((a, b) => b[1] - a[1])[0];
  if (talked && (!top || talked[0].id !== top.id)) tiles.push(['Longest chat', talked[0].title, formatDuration(talked[1])]);
  const done = CafeLean.discussedCount(state);
  const partly = CafeLean.partlyCount(state);
  const left = state.topics.length - done - partly;
  if (state.topics.length) tiles.push(['Covered', `${done} of ${plural(state.topics.length, 'topic')}`, done === state.topics.length ? 'Every single one' : [partly ? `${partly} partly` : '', left ? `${left} left for next time` : ''].filter(Boolean).join(', ')]);
  const key = JSON.stringify(tiles);
  if (box.dataset.key !== key) {
    box.dataset.key = key;
    box.textContent = '';
    for (const [label, value, detail] of tiles) {
      const tile = el('div', 'highlight');
      tile.appendChild(el('div', 'highlight-label', label));
      tile.appendChild(el('div', 'highlight-value', value));
      tile.appendChild(el('div', 'muted small', detail));
      box.appendChild(tile);
    }
  }
  box.hidden = tiles.length === 0;
}

function render(){
  const content = document.getElementById('content');
  content.textContent = '';
  document.getElementById('date').textContent = dateText();
  document.getElementById('summaryTitle').textContent = state.name || 'Meeting summary';
  document.getElementById('live').hidden = !!state.ended;
  document.getElementById('totals').textContent = totalsText();
  renderHighlights();
  const all = groups();
  if (all.length === 0) { content.appendChild(el('p', 'muted', 'No topics were added in this meeting.')); return; }
  for (const group of all) {
    content.appendChild(el('h2', 'section-title', group.title));
    const list = el(group.ordered ? 'ol' : 'ul', 'summary-list');
    for (const topic of group.topics) {
      const item = el('li');
      item.appendChild(el('div', 'topic topic-title', topic.title));
      const meta = metaText(topic);
      if (meta) item.appendChild(el('div', 'meta topic-meta', meta));
      if (topic.notes) item.appendChild(el('div', 'notes topic-notes', topic.notes));
      list.appendChild(item);
    }
    content.appendChild(list);
  }
}

// ----- Markdown -----
// Titles and notes are other people's text. Escape anything Markdown would treat as formatting,
// including @ (which would notify someone on GitHub and similar sites)...
const escapeMd = (text) => String(text).replace(/([\\`*_{}\[\]<>#|~@])/g, '\\$1');
// ...and, for whole lines, the things that only mean something at the start of a line:
// list markers, numbered lists, quotes, and rows of = or - that would turn the line above into a heading.
const escapeMdLine = (line) => escapeMd(line).replace(/^(\s*)([-+=])/, '$1\\$2').replace(/^(\s*\d+)([.)])/, '$1\\$2');

function toMarkdown(){
  const date = new Date(state.createdAt || Date.now()).toISOString().slice(0, 10);
  const lines = [`# Meeting summary: ${state.name ? escapeMd(state.name) : meetingId}`, '', `${state.name ? `Code: ${meetingId}  \n` : ''}Date: ${date}`, ''];
  for (const group of groups()) {
    lines.push(`## ${group.title}`, '');
    group.topics.forEach((topic, i) => {
      const meta = metaText(topic);
      lines.push(`${group.ordered ? `${i + 1}.` : '-'} **${escapeMd(topic.title)}**${meta ? ` (${meta})` : ''}`);
      if (topic.notes) {
        // Notes go in a quote block under the item, one line per line (two trailing spaces keep the breaks)
        lines.push('');
        for (const line of topic.notes.split('\n')) lines.push(`    > ${escapeMdLine(line)}  `.trimEnd() + (line.trim() ? '  ' : ''));
        lines.push('');
      }
    });
    lines.push('');
  }
  if (state.topics.length === 0) lines.push('No topics were added in this meeting.', '');
  return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}

// ----- Plain text -----
// What Copy gives: reads well pasted into an email or a chat, with no formatting marks.
function toPlainText(){
  const lines = [`Meeting summary: ${meetingId}`, dateText(), totalsText(), ''];
  for (const group of groups()) {
    lines.push(group.title.toUpperCase());
    group.topics.forEach((topic, i) => {
      const meta = metaText(topic);
      lines.push(`${group.ordered ? `${i + 1}.` : '-'} ${topic.title}${meta ? ` (${meta})` : ''}`);
      if (topic.notes) for (const line of topic.notes.split('\n')) lines.push(`   ${line}`.trimEnd());
    });
    lines.push('');
  }
  if (state.topics.length === 0) lines.push('No topics were added in this meeting.', '');
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

document.getElementById('copySummary').onclick = () => { if (state) CafeLean.copyText(toPlainText(), 'Summary copied. Paste it into an email, chat or your notes.'); };
document.getElementById('downloadMd').onclick = () => {
  if (!state) return;
  const url = URL.createObjectURL(new Blob([toMarkdown()], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = `meeting-summary-${meetingId}.md`;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
document.getElementById('print').onclick = () => window.print();

socket.on('state', (next) => { state = next; render(); });
// Time on the topic under discussion keeps counting between server messages
// (not while someone is selecting text to copy: redrawing would drop their selection)
const selecting = () => { const s = window.getSelection && getSelection(); return !!s && !s.isCollapsed; };
setInterval(() => { if (state && state.discussingSince && !selecting()) render(); }, 1000);
