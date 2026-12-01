const { meetingId, timerView, sortTopics } = CafeLean;
document.getElementById('code').textContent = `(${meetingId})`;
const socket = CafeLean.connect({ role: 'viewer' });

// How to join, with a QR code people can scan from their seats
CafeLean.showQr(document.getElementById('joinQr'), CafeLean.joinUrl, 'QR code to join this meeting');
document.getElementById('joinUrl').textContent = CafeLean.shortUrl(CafeLean.joinUrl);
document.getElementById('joinCode').textContent = meetingId;
// A board opened as "localhost" would show people an address their phones cannot reach
document.getElementById('joinLocal').hidden = !/^(localhost|127\.|\[::1\])/.test(location.hostname);
document.getElementById('summaryLink').href = `/summary/${meetingId}`;

function el({ tag='div', text, className }){ const e = document.createElement(tag); if(text) e.textContent=text; if(className) e.className=className; return e; }

let state = null;
const progressBar = document.getElementById('phaseProgressBar');
function updatePhase(){
  const view = timerView(state);
  document.getElementById('phaseLabel').textContent = state && state.ended ? 'Meeting ended' : view.label;
  document.getElementById('phaseTime').textContent = view.clock;
  progressBar.style.width = `${view.percent}%`;
}
setInterval(updatePhase, 500);

const spentText = (ms) => `discussed ${CafeLean.formatDuration(ms)}`;
CafeLean.tickTimeSpent(() => state, spentText);

function emptyHint(col){
  if (col === 'doing') return 'The topic being discussed appears here.';
  if (col === 'done') return 'Completed discussions appear here.';
  if (state.phase === 'create') return 'Add your topics now from your phone or laptop.';
  return state.topics.length === 0 ? 'No topics yet.' : 'Nothing left to discuss.';
}

socket.on('state', (next) => {
  state = next;
  updatePhase();
  // Joining fills the screen while the room is empty-handed. As soon as there are topics to
  // read it shrinks to a strip for latecomers, and it goes away when the meeting has ended.
  document.body.classList.toggle('invite', !state.ended && state.topics.length === 0 && (!state.phase || state.phase === 'create'));
  document.getElementById('joinPanel').hidden = !!state.ended;
  const cols = { todo: document.getElementById('todo'), doing: document.getElementById('doing'), done: document.getElementById('done') };
  for (const k of Object.keys(cols)) cols[k].innerHTML = '';
  const byCol = { todo: [], doing: [], done: [] };
  for (const t of state.topics) (byCol[t.column] || byCol.todo).push(t);
  for (const col of ['todo','doing','done']){
    if (byCol[col].length === 0) cols[col].appendChild(el({ className: 'muted hint', text: emptyHint(col) }));
    for (const t of sortTopics(byCol[col])){
      const c = el({ className: 'card' });
      c.appendChild(el({ text: t.title }));
      c.appendChild(el({ className: 'votes', text: CafeLean.votesText(t) }));
      const spent = CafeLean.timeSpent(state, t);
      if (col !== 'todo' && (spent >= 1000 || (col === 'doing' && state.currentTopicId === t.id))) {
        const time = el({ className: 'spent muted', text: spentText(spent) });
        time.dataset.liveSpent = t.id;
        c.appendChild(time);
      }
      if (t.notes) c.appendChild(el({ className: 'notes', text: t.notes }));
      cols[col].appendChild(c);
    }
  }
  const tally = document.getElementById('continueTally');
  tally.style.display = state.continueVote ? '' : 'none';
  if (state.continueVote) tally.textContent = `Time is up. The room says: ${CafeLean.tallyText(state.continueVote)}`;
  document.getElementById('participants').textContent = state.totals?.participants ?? 0;
  document.getElementById('votes').textContent = state.totals?.votesCast ?? 0;
});
