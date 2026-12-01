const { meetingId, timerView, sortTopics } = CafeLean;
document.getElementById('code').textContent = `(${meetingId})`;
const socket = CafeLean.connect({ role: 'viewer' });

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

function emptyHint(col){
  if (col === 'doing') return 'The topic being discussed appears here.';
  if (col === 'done') return 'Completed discussions appear here.';
  if (state.phase === 'create') return 'Add your topics now from your phone or laptop.';
  return state.topics.length === 0 ? 'No topics yet.' : 'Nothing left to discuss.';
}

socket.on('state', (next) => {
  state = next;
  updatePhase();
  const cols = { todo: document.getElementById('todo'), doing: document.getElementById('doing'), done: document.getElementById('done') };
  for (const k of Object.keys(cols)) cols[k].innerHTML = '';
  const byCol = { todo: [], doing: [], done: [] };
  for (const t of state.topics) (byCol[t.column] || byCol.todo).push(t);
  for (const col of ['todo','doing','done']){
    if (byCol[col].length === 0) cols[col].appendChild(el({ className: 'muted hint', text: emptyHint(col) }));
    for (const t of sortTopics(byCol[col])){
      const c = el({ className: 'card' });
      c.appendChild(el({ text: t.title }));
      c.appendChild(el({ className: 'votes', text: `▲ ${t.votes || 0}` }));
      cols[col].appendChild(c);
    }
  }
  document.getElementById('participants').textContent = state.totals?.participants ?? 0;
  document.getElementById('votes').textContent = state.totals?.votesCast ?? 0;
});
