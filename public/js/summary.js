const { meetingId, sortTopics, plural, formatDuration, timeSpent } = CafeLean;
document.getElementById('code').textContent = meetingId;
const socket = CafeLean.connect({ role: 'viewer' });
let state = null;

function el(tag, className, text){ const e = document.createElement(tag); if (className) e.className = className; if (text != null) e.textContent = text; return e; }

// Topics grouped the way a reader wants them: what was covered, what is being covered, what was left.
function groups(){
  const by = (col) => sortTopics(state.topics.filter((t) => (t.column || 'todo') === col));
  return [
    { title: 'Discussed', topics: by('done'), ordered: true },
    { title: 'Being discussed', topics: by('doing'), ordered: false },
    { title: 'Not discussed', topics: by('todo'), ordered: false },
  ].filter((g) => g.topics.length > 0);
}

function metaText(topic){
  const parts = [];
  if (topic.votes !== null && topic.votes !== undefined) parts.push(plural(topic.votes, 'vote'));
  const spent = timeSpent(state, topic);
  if (spent >= 1000) parts.push(`${formatDuration(spent)} of discussion`);
  return parts.join(' · ');
}

function render(){
  const content = document.getElementById('content');
  content.textContent = '';
  document.getElementById('date').textContent = new Date(state.createdAt || Date.now()).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  document.getElementById('live').style.display = state.ended ? 'none' : '';
  const done = state.topics.filter((t) => t.column === 'done').length;
  document.getElementById('totals').textContent = `${plural(state.topics.length, 'topic')}, ${done} discussed, ${plural(state.totals.votesCast || 0, 'vote')} from ${state.totals.voters === 1 ? '1 person' : `${state.totals.voters || 0} people`}.`;
  const all = groups();
  if (all.length === 0) { content.appendChild(el('p', 'muted', 'No topics were added in this meeting.')); return; }
  for (const group of all) {
    content.appendChild(el('h2', null, group.title));
    const list = el(group.ordered ? 'ol' : 'ul');
    for (const topic of group.topics) {
      const item = el('li');
      item.appendChild(el('div', 'topic', topic.title));
      const meta = metaText(topic);
      if (meta) item.appendChild(el('div', 'meta', meta));
      if (topic.notes) item.appendChild(el('div', 'notes', topic.notes));
      list.appendChild(item);
    }
    content.appendChild(list);
  }
}

// ----- Markdown -----
// Titles and notes are other people's text: escape anything Markdown would treat as formatting.
const escapeMd = (text) => String(text).replace(/([\\`*_{}\[\]<>#|~])/g, '\\$1');
function toMarkdown(){
  const date = new Date(state.createdAt || Date.now()).toISOString().slice(0, 10);
  const lines = [`# Lean Coffee summary: ${meetingId}`, '', `Date: ${date}`, ''];
  for (const group of groups()) {
    lines.push(`## ${group.title}`, '');
    group.topics.forEach((topic, i) => {
      const meta = metaText(topic);
      lines.push(`${group.ordered ? `${i + 1}.` : '-'} **${escapeMd(topic.title)}**${meta ? ` (${meta})` : ''}`);
      if (topic.notes) for (const line of topic.notes.split('\n')) lines.push(line.trim() ? `    ${escapeMd(line)}` : '');
    });
    lines.push('');
  }
  if (state.topics.length === 0) lines.push('No topics were added in this meeting.', '');
  return lines.join('\n');
}

document.getElementById('copyMd').onclick = () => { if (state) CafeLean.copyText(toMarkdown(), 'Summary copied. Paste it into your notes, chat or wiki.'); };
document.getElementById('downloadMd').onclick = () => {
  if (!state) return;
  const url = URL.createObjectURL(new Blob([toMarkdown()], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = `lean-coffee-${meetingId}.md`;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
document.getElementById('print').onclick = () => window.print();

socket.on('state', (next) => { state = next; render(); });
