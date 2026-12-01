const meetingId = location.pathname.split('/').pop().toUpperCase();
document.getElementById('code').textContent = meetingId;
const socket = io();
const tokenInput = document.getElementById('token');
const saved = localStorage.getItem(`adminToken:${meetingId}`);
if (saved) tokenInput.value = saved;

// The admin token is checked once, when joining. After that the server remembers this
// connection is the facilitator, so the token is not sent with every action.
function join(announce){
  socket.emit('join', { meetingId, role: 'admin', adminToken: tokenInput.value.trim() || null }, (res) => {
    if (!res || !res.ok) return;
    if (res.role === 'admin') { if (announce) toast('Signed in as facilitator on this device.', 'success'); }
    else toast(announce ? 'That admin token does not match this meeting.' : 'View only. Enter the admin token for this meeting to control it.', announce ? 'error' : 'info', 5000);
  });
}
socket.on('connect', () => join(false));
document.getElementById('saveToken').onclick = () => {
  localStorage.setItem(`adminToken:${meetingId}`, tokenInput.value.trim());
  join(true);
};

// Sends a facilitator action and shows the reason if the server refuses it.
function send(event, payload){
  socket.emit(event, { meetingId, ...(payload || {}) }, (res) => {
    if (res && !res.ok) toast(errorText(res.error), 'error');
  });
}

// Share link setup
const shareLinkEl = document.getElementById('shareLink');
const shareUrl = `${location.origin}/join/${meetingId}`;
shareLinkEl.value = shareUrl;
document.getElementById('copyLink').onclick = async () => {
  try { await navigator.clipboard.writeText(shareUrl); toast('Link copied', 'success'); }
  catch { shareLinkEl.select(); document.execCommand('copy'); toast('Link copied', 'success'); }
};

const cols = { todo: document.getElementById('todo'), doing: document.getElementById('doing'), done: document.getElementById('done') };
// Enable drag-and-drop between columns
for (const [colName, listEl] of Object.entries(cols)){
  listEl.addEventListener('dragover', (e) => { e.preventDefault(); listEl.classList.add('drop-target'); });
  listEl.addEventListener('dragleave', () => listEl.classList.remove('drop-target'));
  listEl.addEventListener('drop', (e) => {
    e.preventDefault(); listEl.classList.remove('drop-target');
    const topicId = e.dataTransfer && e.dataTransfer.getData('text/plain');
    if (topicId) move(topicId, colName);
    if (colName === 'doing' && topicId) {
      if (currentPhase !== 'discuss') { showStartDiscussPrompt(topicId); toast('Moved to Discussing — press D to start timer', 'info', 3500); }
    }
  });
}
function el({ tag='div', text, className }){ const e = document.createElement(tag); if(text) e.textContent=text; if(className) e.className=className; return e; }
function move(topicId, column){ send('move_topic', { topicId, column }); }
function startDiscuss(topicId){ const mins = (durations && durations.discuss) ? Number(durations.discuss) : undefined; send('start_phase', { phase:'discuss', topicId, minutes: mins }); }
function del(topicId){ if(!confirm('Delete topic?')) return; send('delete_topic', { topicId }); }

// Phase controls
const phaseLabel = document.getElementById('phaseLabel');
const phaseTime = document.getElementById('phaseTime');
let durations = { create: 5, voting: 3, discuss: 5 };
let voteLimit = 3;
const voteLimitEl = document.getElementById('voteLimit');
function updateVoteLimitUI(){
  if (voteLimitEl) voteLimitEl.textContent = voteLimit;
  const allowance = document.getElementById('adminVoteAllowance');
  if (allowance) allowance.textContent = voteLimit === 1 ? '1 vote' : `${voteLimit} votes`;
}
// Adjust timers modal
const adjustBtn = document.getElementById('adjustTimers');
adjustBtn.onclick = () => { openTimersModal(); };
document.getElementById('startCreate').onclick = () => {
  const mins = durations && durations.create ? Number(durations.create) : undefined;
  send('start_phase', { phase:'create', minutes: mins });
};
document.getElementById('startVote').onclick = () => {
  const mins = durations && durations.voting ? Number(durations.voting) : undefined;
  send('start_phase', { phase:'voting', minutes: mins });
};
document.getElementById('addMin').onclick = () => {
  send('add_minute');
};
document.getElementById('endPhase').onclick = () => {
  send('end_phase');
};
document.getElementById('pausePhase').onclick = () => {
  send('pause_phase');
};
document.getElementById('resumePhase').onclick = () => {
  send('resume_phase');
};

let phaseTicker = null; let lastNow = 0; let endsAt = 0; let currentPhase = null; let currentTopicId = null; let topicsIdx = new Map(); let paused = false; let remainingMs = 0;
const progressBar = document.getElementById('phaseProgressBar');
function updatePhaseUI(){
  if (!currentPhase){ phaseLabel.textContent = '—'; phaseTime.textContent = '—'; return; }
  let label = currentPhase;
  if (currentPhase === 'discuss' && currentTopicId && topicsIdx.get(currentTopicId)){
    label = `Discussing: ${topicsIdx.get(currentTopicId).title}`;
  } else if (currentPhase === 'create') label = 'Creating topics';
  else if (currentPhase === 'voting') label = 'Voting';
  if (paused) label += ' (Paused)';
  phaseLabel.textContent = label;
  const now = Date.now();
  const base = paused ? Math.max(0, Math.floor((remainingMs)/1000)) : Math.max(0, Math.floor((endsAt - now)/1000));
  const rem = base;
  const m = Math.floor(rem/60), s = rem%60;
  phaseTime.textContent = `${m}:${String(s).padStart(2,'0')}`;
  const totalMin = (durations && durations[currentPhase]) ? Number(durations[currentPhase]) : null;
  if (totalMin && totalMin > 0){
    const pct = Math.max(0, Math.min(100, Math.round((1 - (rem / (totalMin*60))) * 100)));
    progressBar.style.width = `${pct}%`;
  } else { progressBar.style.width = '0%'; }
}
function startTicker(){ if (phaseTicker) clearInterval(phaseTicker); phaseTicker = setInterval(updatePhaseUI, 500); }

// Phase expired prompt
const phasePrompt = document.getElementById('phasePrompt');
const promptText = document.getElementById('promptText');
const promptAddMinResume = document.getElementById('promptAddMinResume');
const promptAdvance = document.getElementById('promptAdvance');
const promptDismiss = document.getElementById('promptDismiss');
function hidePrompt(){ phasePrompt.style.display = 'none'; }
function showPrompt(text){ promptText.textContent = text; phasePrompt.style.display = 'block'; }
promptDismiss.onclick = hidePrompt;
promptAddMinResume.onclick = () => { send('add_minute'); send('resume_phase'); hidePrompt(); };
promptAdvance.onclick = () => {
  if (currentPhase === 'create') { send('start_phase', { phase:'voting' }); }
  else if (currentPhase === 'voting') { toast('Drag a topic to Discussing, then click Start Timer.', 'info'); }
  else if (currentPhase === 'discuss') {
    if (currentTopicId) { send('move_topic', { topicId: currentTopicId, column:'done' }); }
    send('end_phase');
  }
  hidePrompt();
};
const defaultAdvanceHandler = promptAdvance.onclick;
function showStartDiscussPrompt(topicId){
  promptText.textContent = 'Start the discussion timer now?';
  phasePrompt.style.display = 'block';
  promptAddMinResume.style.display = 'none';
  const oldText = promptAdvance.textContent;
  promptAdvance.textContent = 'Start Timer';
  promptAdvance.onclick = () => { startDiscuss(topicId); promptAdvance.onclick = defaultAdvanceHandler; promptAdvance.textContent = oldText; promptAddMinResume.style.display = ''; hidePrompt(); };
  promptDismiss.onclick = () => { promptAdvance.onclick = defaultAdvanceHandler; promptAdvance.textContent = oldText; promptAddMinResume.style.display = ''; hidePrompt(); };
}

socket.on('state', (state) => {
  // Durations & vote limit
  if (state.durations){ durations = state.durations; }
  if (state.config && typeof state.config.maxVotesPerParticipant === 'number') {
    voteLimit = state.config.maxVotesPerParticipant;
  }
  preloadTimersModal(durations);
  updateVoteLimitUI();
  // Phase
  currentPhase = state.phase || null; endsAt = state.phaseEndsAt || 0; lastNow = state.now || Date.now(); currentTopicId = state.currentTopicId || null; paused = !!state.phasePaused; remainingMs = state.phaseRemainingMs || 0;
  updatePhaseUI(); startTicker();
  if (!currentPhase || (!paused && endsAt && endsAt > Date.now())) hidePrompt();
  for (const k of Object.keys(cols)) cols[k].innerHTML = '';
  const byCol = { todo: [], doing: [], done: [] };
  topicsIdx = new Map();
  for (const t of state.topics){ byCol[t.column||'todo'].push(t); topicsIdx.set(t.id, t); }
  const sort = arr => arr.sort((a,b)=> b.votes - a.votes || a.createdAt - b.createdAt);
  for (const col of ['todo','doing','done']){
    if (byCol[col].length === 0) {
      const hint = document.createElement('div');
      hint.className = 'muted';
      hint.style.margin = '12px 0';
      hint.textContent = col === 'todo' ? 'No topics yet. Start the Create phase so participants can add topics.'
                        : col === 'doing' ? 'Drag a topic here to start discussing it.'
                        : 'Completed discussions appear here.';
      cols[col].appendChild(hint);
    }
    for (const t of sort(byCol[col])){
      const c = el({ className: 'card' });
      // Make cards draggable and focusable for drag-and-drop moves
      c.setAttribute('draggable', 'true');
      c.setAttribute('tabindex', '0');
      c.addEventListener('dragstart', (e) => { if(e.dataTransfer){ e.dataTransfer.setData('text/plain', t.id); } });
      const left = el({ className:'left' });
      left.appendChild(el({ text: t.title }));
      left.appendChild(el({ className:'votes', text: `▲ ${t.votes || 0}` }));
      const bar = el({ className:'btnbar' });
      if (t.column === 'doing') bar.appendChild(Object.assign(el({ tag:'button', className:'btn primary', text:'Start Timer'}), { onclick: () => startDiscuss(t.id) }));
      bar.appendChild(Object.assign(el({ tag:'button', className:'btn danger', text:'Delete'}), { onclick: () => del(t.id) }));
      c.appendChild(left); c.appendChild(bar);
      cols[col].appendChild(c);
    }
  }
});

// Server signals when a phase timer expires
socket.on('phase_expired', ({ phase }) => {
  if (phase === 'create') showPrompt('Create phase ended. Add 1 minute or go to Voting?');
  else if (phase === 'voting') showPrompt('Voting ended. Add 1 minute or pick a topic to discuss.');
  else if (phase === 'discuss') showPrompt('Continue discussion? Add 1 minute or complete the topic and pick another.');
});

// ----- Timers modal -----
const modalHtml = `
  <div id="timersOverlay" style="position:fixed;inset:0;background:rgba(0,0,0,0.5);display:none;align-items:center;justify-content:center;z-index:9999;">
    <div style="background:#0f1630;border:1px solid #23305f;border-radius:12px;max-width:520px;width:92%;padding:16px;">
      <h3 style="margin-top:0;margin-bottom:8px;">Adjust Phase Timers</h3>
      <div class="muted">Set timer lengths in minutes. Applies immediately.</div>
      <div class="row" style="margin-top:12px;">
        <label style="min-width:110px;">Create Topics</label>
        <input id="mDurCreate" type="number" min="1" max="60" style="width:100px;" />
      </div>
      <div class="row" style="margin-top:8px;">
        <label style="min-width:110px;">Voting</label>
        <input id="mDurVote" type="number" min="1" max="60" style="width:100px;" />
      </div>
      <div class="row" style="margin-top:8px;">
        <label style="min-width:110px;">Discuss</label>
        <input id="mDurDiscuss" type="number" min="1" max="60" style="width:100px;" />
      </div>
      <div class="row" style="margin-top:8px;">
        <label style="min-width:110px;">Votes per person</label>
        <input id="mVoteLimit" type="number" min="1" max="10" style="width:100px;" />
      </div>
      <div class="muted" style="margin-top:6px;">Changes apply immediately for everyone.</div>
      <div class="row" style="margin-top:12px;justify-content:flex-end;">
        <button id="mCancel" class="btn">Cancel</button>
        <button id="mSave" class="btn primary">Save</button>
      </div>
    </div>
  </div>`;
document.body.insertAdjacentHTML('beforeend', modalHtml);
const overlay = document.getElementById('timersOverlay');
function preloadTimersModal(d){
  if (!d) d = durations;
  const c=document.getElementById('mDurCreate'); const v=document.getElementById('mDurVote'); const s=document.getElementById('mDurDiscuss'); const mv=document.getElementById('mVoteLimit');
  if (c && d.create != null) c.value = d.create;
  if (v && d.voting != null) v.value = d.voting;
  if (s && d.discuss != null) s.value = d.discuss;
  if (mv) mv.value = voteLimit;
}
function openTimersModal(){ overlay.style.display='flex'; preloadTimersModal(durations); }
function closeTimersModal(){ overlay.style.display='none'; }
overlay.addEventListener('click', (e)=>{ if(e.target===overlay) closeTimersModal(); });
document.getElementById('mCancel').onclick = closeTimersModal;
document.getElementById('mSave').onclick = () => {
  const c = Number(document.getElementById('mDurCreate').value)||durations.create;
  const v = Number(document.getElementById('mDurVote').value)||durations.voting;
  const s = Number(document.getElementById('mDurDiscuss').value)||durations.discuss;
  send('set_durations', { create: c, voting: v, discuss: s });
  const votesVal = Number(document.getElementById('mVoteLimit').value);
  if (Number.isFinite(votesVal) && votesVal >= 1 && votesVal !== voteLimit){
    send('set_vote_limit', { maxVotes: votesVal });
  }
  closeTimersModal();
};

// ----- Help modal -----
const helpHtml = `
  <div id="helpOverlay" style="position:fixed;inset:0;background:rgba(0,0,0,0.5);display:none;align-items:center;justify-content:center;z-index:9999;">
    <div style="background:#0f1630;border:1px solid #23305f;border-radius:12px;max-width:640px;width:92%;padding:16px;">
      <h3 style="margin-top:0;margin-bottom:8px;">Lean Coffee — How it works</h3>
      <ul style="line-height:1.5; margin-left: 18px;">
        <li>Everyone proposes topics during the <strong>Create</strong> phase.</li>
        <li>Each participant gets <strong id="adminVoteAllowance">3 votes</strong> in the <strong>Voting</strong> phase. Adjust this under Adjust timers.</li>
        <li>Discuss topics in order of votes. Each discussion is <strong>time‑boxed</strong>.</li>
        <li>At the end of a timer, choose to <strong>continue</strong> or <strong>move on</strong> to the next topic.</li>
        <li>Columns: <strong>To Discuss</strong>, <strong>Discussing</strong>, <strong>Done</strong>. Only admins move topics.</li>
      </ul>
      <div class="row" style="justify-content:flex-end; margin-top: 12px;">
        <button id="hClose" class="btn primary">Got it</button>
      </div>
    </div>
  </div>`;
document.body.insertAdjacentHTML('beforeend', helpHtml);
const helpOverlay = document.getElementById('helpOverlay');
updateVoteLimitUI();
document.getElementById('helpBtn').onclick = () => { helpOverlay.style.display = 'flex'; };
document.getElementById('hClose').onclick = () => { helpOverlay.style.display = 'none'; };
helpOverlay.addEventListener('click', (e)=>{ if(e.target===helpOverlay) helpOverlay.style.display='none'; });

// First-time onboarding: show help once and hint shortcuts
try {
  const key = 'onboarded_admin_v1';
  if (!localStorage.getItem(key)){
    helpOverlay.style.display = 'flex';
    localStorage.setItem(key, '1');
    toast('Shortcuts: P pause/resume, + add minute, V voting, D discuss', 'info', 5000);
  }
} catch {}

// Keyboard shortcuts
document.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea' || e.isComposing) return;
  if (e.key === 'p' || e.key === 'P'){
      if (paused) send('resume_phase'); else send('pause_phase');
  } else if (e.key === '+' || e.key === '='){
    send('add_minute'); toast('+1 minute', 'success');
  } else if (e.key === 'v' || e.key === 'V'){
    send('start_phase', { phase: 'voting', minutes: durations && durations.voting ? Number(durations.voting) : undefined });
  } else if (e.key === 'd' || e.key === 'D'){
    if (currentTopicId) { startDiscuss(currentTopicId); }
    else {
      const doing = Array.from(topicsIdx.values()).filter(t => t.column === 'doing');
      if (doing.length === 1) startDiscuss(doing[0].id);
      else toast('Drag a topic to Discussing, then press D to start.', 'info');
    }
  }
});
