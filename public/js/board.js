const meetingId = location.pathname.split('/').pop().toUpperCase();
document.getElementById('code').textContent = `(${meetingId})`;
const socket = io();
socket.on('connect', () => socket.emit('join', { meetingId, role: 'viewer' }));

function el({ tag='div', text, className }){ const e = document.createElement(tag); if(text) e.textContent=text; if(className) e.className=className; return e; }

let currentPhase = null; let endsAt = 0; let ticker = null; let paused=false; let remainingMs=0; let durations = { create:5, voting:3, discuss:5 };
const progressBar = document.getElementById('phaseProgressBar');
function updatePhase(){
  const labelEl = document.getElementById('phaseLabel'); const timeEl = document.getElementById('phaseTime');
  let label = '—'; if (currentPhase === 'create') label='Creating'; else if (currentPhase === 'voting') label='Voting'; else if (currentPhase === 'discuss') label='Discussing';
  if (paused) label += ' (Paused)';
  labelEl.textContent = label;
  const rem = Math.max(0, Math.floor(((paused ? remainingMs : (endsAt - Date.now())))/1000));
  const m = Math.floor(rem/60), s = rem%60; timeEl.textContent = `${m}:${String(s).padStart(2,'0')}`;
  const totalMin = (durations && durations[currentPhase]) ? Number(durations[currentPhase]) : null;
  if (totalMin && totalMin > 0){
    const pct = Math.max(0, Math.min(100, Math.round((1 - (rem / (totalMin*60))) * 100)));
    progressBar.style.width = `${pct}%`;
  } else { progressBar.style.width = '0%'; }
}
function startTicker(){ if (ticker) clearInterval(ticker); ticker = setInterval(updatePhase, 500); }

socket.on('state', (state) => {
  if (state.durations) durations = state.durations;
  currentPhase = state.phase || null; endsAt = state.phaseEndsAt || 0; paused = !!state.phasePaused; remainingMs = state.phaseRemainingMs || 0; updatePhase(); startTicker();
  const cols = { todo: document.getElementById('todo'), doing: document.getElementById('doing'), done: document.getElementById('done') };
  for (const k of Object.keys(cols)) cols[k].innerHTML = '';
  const byCol = { todo: [], doing: [], done: [] };
  for (const t of state.topics) byCol[t.column||'todo'].push(t);
  const sort = arr => arr.sort((a,b)=> b.votes - a.votes || a.createdAt - b.createdAt);
  for (const col of ['todo','doing','done']){
    if (byCol[col].length === 0){
      const hint = document.createElement('div');
      hint.className = 'muted'; hint.style.margin = '12px 0';
      hint.textContent = col === 'todo' ? 'No topics yet.' : (col === 'doing' ? 'Facilitator will drag a topic here when discussing.' : 'Completed discussions appear here.');
      cols[col].appendChild(hint);
    }
    for (const t of sort(byCol[col])){
      const c = el({ className: 'card' });
      const title = el({ tag: 'div', text: t.title });
      const votes = el({ tag: 'div', className: 'votes' });
      votes.textContent = `▲ ${t.votes || 0}`;
      c.appendChild(title); c.appendChild(votes);
      cols[col].appendChild(c);
    }
  }
  document.getElementById('participants').textContent = state.totals?.participants ?? 0;
  document.getElementById('votes').textContent = state.totals?.votesCast ?? 0;
});
