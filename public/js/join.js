const meetingId = location.pathname.split('/').pop().toUpperCase();
document.getElementById('code').textContent = meetingId;
const socket = io();
// Who you are comes from a cookie the server set when this page loaded. If the server
// cannot see it (first visit raced, or cookies were cleared), reload once to get a new one.
socket.on('connect', () => {
  socket.emit('join', { meetingId, role: 'participant' }, (res) => {
    if (!res || !res.ok || res.role === 'participant') { try { sessionStorage.removeItem('rejoinTried'); } catch {} return; }
    let tried = false;
    try { tried = sessionStorage.getItem('rejoinTried') === '1'; sessionStorage.setItem('rejoinTried', '1'); } catch { tried = true; }
    if (!tried) location.reload();
    else toast('You can watch, but adding topics and voting need cookies to be allowed for this site.', 'error', 8000);
  });
});
// Shows why the server refused an action and re-syncs the screen.
function onRefused(res){
  if (res && !res.ok) { toast(errorText(res.error), 'error'); if (latestState) render(latestState); }
}

const topicInput = document.getElementById('topicInput');
const submitBtn = document.getElementById('submitBtn');
const createCard = document.getElementById('createCard');
const phaseBanner = document.getElementById('phaseBanner');
function submitTopic(){
  const title = topicInput.value.trim(); if(!title) return;
  if (currentPhase !== 'create') { toast('Topic submission opens during Create phase', 'info'); return; }
  socket.emit('submit_topic', { meetingId, title }, onRefused);
  topicInput.value = '';
}
submitBtn.onclick = submitTopic;
topicInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); submitTopic(); }
});

let maxVotes = 3; let voted = new Map(); let latestState = null;
function adjustLocalVotes(topicId, delta){
  if (!topicId || !delta) return;
  const current = Number(voted.get(topicId)) || 0;
  const next = Math.max(0, current + delta);
  if (next === 0) voted.delete(topicId); else voted.set(topicId, next);
}
function rerender(){ if (latestState) render(latestState); else refreshRemaining(); }
const votesUsed = () => {
  let total = 0;
  voted.forEach((count) => { const n = Number(count) || 0; if (n > 0) total += n; });
  return total;
};
function updateVoteAllowance(){
  const el = document.getElementById('voteAllowance');
  if (el) {
    const safe = Number.isFinite(maxVotes) ? maxVotes : 0;
    el.textContent = safe === 1 ? '1 vote' : `${safe} votes`;
  }
}
let currentPhase = null; let endsAt = 0; let phaseTicker = null; let paused=false; let remainingMs=0; let durations = { create:5, voting:3, discuss:5 };
const progressBar = document.getElementById('phaseProgressBar');
function refreshRemaining(){
  const remaining = Math.max(0, maxVotes - votesUsed());
  document.getElementById('remaining').textContent = remaining;
  updateVoteAllowance();
}
function updatePhaseUI(){
  const phaseLabel = document.getElementById('phaseLabel'); const phaseTime = document.getElementById('phaseTime');
  let label = '—'; if (currentPhase === 'create') label = 'Creating'; else if (currentPhase === 'voting') label='Voting'; else if (currentPhase === 'discuss') label='Discussing';
  if (paused) label += ' (Paused)';
  phaseLabel.textContent = label;
  const now = Date.now();
  const rem = Math.max(0, Math.floor(((paused ? remainingMs : (endsAt - now)))/1000));
  const m = Math.floor(rem/60), s = rem%60;
  phaseTime.textContent = `${m}:${String(s).padStart(2,'0')}`;
  const totalMin = (durations && durations[currentPhase]) ? Number(durations[currentPhase]) : null;
  if (totalMin && totalMin > 0){
    const pct = Math.max(0, Math.min(100, Math.round((1 - (rem / (totalMin*60))) * 100)));
    progressBar.style.width = `${pct}%`;
  } else { progressBar.style.width = '0%'; }
  const submitHelp = document.getElementById('submitHelp');
  const allowed = currentPhase === 'create';
  if (createCard) createCard.style.display = allowed ? '' : 'none';
  if (submitHelp) submitHelp.textContent = 'Max 200 characters. Everyone can see your topic title.';
  // Phase banner
  if (!currentPhase) {
    phaseBanner.style.display = 'none';
  } else {
    phaseBanner.style.display = '';
    const plainLabel = (currentPhase === 'create') ? 'Create' : (currentPhase === 'voting' ? 'Voting' : 'Discuss');
    phaseBanner.textContent = `Current phase: ${plainLabel}${paused ? ' (Paused)' : ''}`;
    phaseBanner.className = `phase-banner ${currentPhase === 'create' ? 'phase-create' : currentPhase === 'voting' ? 'phase-voting' : 'phase-discuss'}`;
  }
}
function startTicker(){ if (phaseTicker) clearInterval(phaseTicker); phaseTicker = setInterval(updatePhaseUI, 500); }

function render(state){
  const configuredMax = state?.config?.maxVotesPerParticipant;
  if (typeof configuredMax === 'number' && Number.isFinite(configuredMax)) {
    maxVotes = configuredMax;
  }
  if (!Number.isFinite(maxVotes) || maxVotes < 1) maxVotes = 1;
  // Phase
  if (state.durations) durations = state.durations;
  currentPhase = state.phase || null; endsAt = state.phaseEndsAt || 0; paused = !!state.phasePaused; remainingMs = state.phaseRemainingMs || 0; updatePhaseUI(); startTicker();
  const list = document.getElementById('list'); list.innerHTML = '';
  const items = state.topics.slice().sort((a,b)=> b.votes - a.votes || a.createdAt - b.createdAt);
  if (items.length === 0){
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.style.marginTop = '8px';
    empty.textContent = currentPhase === 'create' ? 'Be the first to propose a topic!' : 'No topics yet. Topics will appear once the Create phase starts.';
    list.appendChild(empty);
  }
  for (const t of items){
    const div = document.createElement('div'); div.className = 'item';
    const col = t.column || 'todo';
    div.classList.add(`status-${col}`);
    const yourCount = Number(voted.get(t.id)) || 0;
    const hasYourVote = yourCount > 0;
    if (hasYourVote) div.classList.add('has-your-vote');
    const left = document.createElement('div'); left.textContent = t.title; left.style.flex = '1'; div.appendChild(left);
    // Add a small status pill under the title
    const statusWrap = document.createElement('div'); statusWrap.style.marginTop = '4px';
    const pill = document.createElement('span');
    pill.className = `status-pill ${col}`;
    pill.textContent = col === 'doing' ? 'Discussing' : (col === 'done' ? 'Done' : 'To Discuss');
    statusWrap.appendChild(pill);
    left.appendChild(statusWrap);
    const right = document.createElement('div'); right.className = 'vote-info';
    const controls = document.createElement('div'); controls.className = 'vote-controls';
    const upBtn = document.createElement('button'); upBtn.type = 'button'; upBtn.className = 'vote-arrow up'; upBtn.textContent = '▲';
    if (hasYourVote) upBtn.classList.add('selected');
    const canAddVote = currentPhase === 'voting' && votesUsed() < maxVotes;
    upBtn.disabled = !canAddVote;
    if (!canAddVote) {
      upBtn.title = currentPhase !== 'voting' ? 'Voting is closed' : 'No votes remaining';
    } else {
      upBtn.title = 'Add a vote to this topic';
    }
    upBtn.onclick = () => {
      if (currentPhase !== 'voting') return;
      if (votesUsed() >= maxVotes) { toast('No votes remaining', 'error'); return; }
      adjustLocalVotes(t.id, 1);
      rerender();
      socket.emit('vote', { meetingId, topicId: t.id }, (res) => { if (res && !res.ok) adjustLocalVotes(t.id, -1); onRefused(res); });
    };
    const votes = document.createElement('span'); votes.className = 'vote-total'; votes.textContent = t.votes || 0;
    const downBtn = document.createElement('button'); downBtn.type = 'button'; downBtn.className = 'vote-arrow down'; downBtn.textContent = '▼';
    const canRemoveVote = yourCount > 0;
    downBtn.disabled = !canRemoveVote;
    downBtn.title = canRemoveVote ? 'Remove one of your votes from this topic' : 'No votes from you to remove';
    downBtn.onclick = () => {
      if (!voted.get(t.id)) return;
      adjustLocalVotes(t.id, -1);
      rerender();
      socket.emit('unvote', { meetingId, topicId: t.id }, (res) => { if (res && !res.ok) adjustLocalVotes(t.id, 1); onRefused(res); });
    };
    controls.appendChild(upBtn);
    controls.appendChild(votes);
    controls.appendChild(downBtn);
    right.appendChild(controls);
    if (hasYourVote){
      const chip = document.createElement('span');
      chip.className = 'your-votes';
      chip.textContent = yourCount === 1 ? 'You used 1 vote' : `You used ${yourCount} votes`;
      right.appendChild(chip);
    }
    div.appendChild(right);
    list.appendChild(div);
  }
  refreshRemaining();
}

socket.on('state', (state) => { latestState = state; render(state); });
socket.on('your_votes', ({ topicCounts, max }) => {
  voted = new Map();
  if (topicCounts && typeof topicCounts === 'object') {
    for (const [topicId, count] of Object.entries(topicCounts)) {
      const n = Number(count) || 0;
      if (n > 0) voted.set(topicId, n);
    }
  }
  if (typeof max === 'number' && Number.isFinite(max)) maxVotes = max;
  if (latestState) render(latestState); else refreshRemaining();
});
// Soft update when a new topic is added so everyone stays in sync
socket.on('topic_added', () => { if (latestState) render(latestState); });

// ----- Help modal -----
const helpHtml = `
  <div id="helpOverlay" style="position:fixed;inset:0;background:rgba(0,0,0,0.5);display:none;align-items:center;justify-content:center;z-index:9999;">
    <div style="background:#0f1630;border:1px solid #23305f;border-radius:12px;max-width:640px;width:92%;padding:16px;">
      <h3 style="margin-top:0;margin-bottom:8px;">Lean Coffee — How it works</h3>
      <ul style="line-height:1.5; margin-left: 18px;">
        <li>Propose topics during the <strong>Create</strong> phase.</li>
        <li>You get <strong id="voteAllowance">3 votes</strong> to prioritize topics during <strong>Voting</strong>. Facilitator may adjust this.</li>
        <li>We discuss topics by vote order with <strong>time‑boxed</strong> discussions.</li>
        <li>At a timer end, the facilitator may <strong>continue</strong> or move on.</li>
        <li>Columns: <strong>To Discuss</strong>, <strong>Discussing</strong>, <strong>Done</strong>. Only the facilitator moves topics.</li>
      </ul>
      <div class="row" style="justify-content:flex-end; margin-top: 12px;">
        <button id="hClose" style="font-size:14px; padding:6px 10px;">Got it</button>
      </div>
    </div>
  </div>`;
document.body.insertAdjacentHTML('beforeend', helpHtml);
const helpOverlay = document.getElementById('helpOverlay');
updateVoteAllowance();
document.getElementById('helpBtn').onclick = () => { helpOverlay.style.display = 'flex'; };
document.getElementById('hClose').onclick = () => { helpOverlay.style.display = 'none'; };
helpOverlay.addEventListener('click', (e)=>{ if(e.target===helpOverlay) helpOverlay.style.display='none'; });

// First-time onboarding for participants
try {
  const key = 'onboarded_join_v1';
  if (!localStorage.getItem(key)){
    helpOverlay.style.display = 'flex';
    localStorage.setItem(key, '1');
  }
} catch {}
