const { meetingId, timerView, sortTopics, plural } = CafeLean;
document.getElementById('code').textContent = meetingId;
const tokenInput = document.getElementById('token');
const viewOnly = document.getElementById('viewOnly');
const tokenKey = `adminToken:${meetingId}`;
try { const saved = localStorage.getItem(tokenKey); if (saved) tokenInput.value = saved; } catch {}

// The admin token is checked once, when joining. After that the server remembers this
// connection is the facilitator, so the token is not sent with every action.
let announceJoin = false;
let isFacilitator = false;
const socket = CafeLean.connect({
  role: 'admin',
  getToken: () => tokenInput.value.trim(),
  onJoined: (res) => {
    isFacilitator = !!res.ok && res.role === 'admin';
    viewOnly.style.display = isFacilitator ? 'none' : '';
    document.body.classList.toggle('view-only', !isFacilitator);
    if (announceJoin) {
      if (isFacilitator) toast('Signed in as facilitator on this device.', 'success');
      else toast('That admin token does not match this meeting.', 'error', 5000);
      announceJoin = false;
    }
  },
});
document.getElementById('saveToken').onclick = () => {
  try { localStorage.setItem(tokenKey, tokenInput.value.trim()); } catch {}
  announceJoin = true;
  socket.rejoin();
};
tokenInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') document.getElementById('saveToken').click(); });

const send = (event, payload) => CafeLean.send(socket, event, payload);

// Share link setup
const shareLinkEl = document.getElementById('shareLink');
const shareUrl = `${location.origin}/join/${meetingId}`;
shareLinkEl.value = shareUrl;
document.getElementById('copyLink').onclick = async () => {
  try { await navigator.clipboard.writeText(shareUrl); }
  catch { shareLinkEl.select(); document.execCommand('copy'); }
  toast('Link copied', 'success');
};

let state = null;
const cols = { todo: document.getElementById('todo'), doing: document.getElementById('doing'), done: document.getElementById('done') };
const topicById = (id) => (state ? state.topics.find((t) => t.id === id) : null);

// Enable drag-and-drop between columns
for (const [colName, listEl] of Object.entries(cols)){
  listEl.addEventListener('dragover', (e) => { e.preventDefault(); listEl.classList.add('drop-target'); });
  listEl.addEventListener('dragleave', () => listEl.classList.remove('drop-target'));
  listEl.addEventListener('drop', async (e) => {
    e.preventDefault(); listEl.classList.remove('drop-target');
    const topicId = e.dataTransfer && e.dataTransfer.getData('text/plain');
    const topic = topicById(topicId);
    if (!topic || topic.column === colName) return;
    const res = await send('move_topic', { topicId, column: colName });
    if (res.ok && colName === 'doing' && !(state && state.phase === 'discuss')) showStartDiscussPrompt(topicId);
  });
}
function el({ tag='div', text, className }){ const e = document.createElement(tag); if(text) e.textContent=text; if(className) e.className=className; return e; }
function startDiscuss(topicId){ return send('start_phase', { phase:'discuss', topicId }); }
function del(topicId){ if(!confirm('Delete topic?')) return; send('delete_topic', { topicId }); }

// Phase controls
const phaseLabel = document.getElementById('phaseLabel');
const phaseTime = document.getElementById('phaseTime');
const progressBar = document.getElementById('phaseProgressBar');
const voteLimitEl = document.getElementById('voteLimit');
let durations = { create: 5, voting: 3, discuss: 5 };
let voteLimit = 3;
function updateVoteLimitUI(){
  if (voteLimitEl) voteLimitEl.textContent = voteLimit;
  const allowance = document.getElementById('adminVoteAllowance');
  if (allowance) allowance.textContent = plural(voteLimit, 'vote');
}
document.getElementById('adjustTimers').onclick = () => { openTimersModal(); };
document.getElementById('startCreate').onclick = () => send('start_phase', { phase:'create' });
document.getElementById('startVote').onclick = () => send('start_phase', { phase:'voting' });
document.getElementById('addMin').onclick = () => send('add_minute');
document.getElementById('endPhase').onclick = () => send('end_phase');
document.getElementById('pausePhase').onclick = () => send('pause_phase');
document.getElementById('resumePhase').onclick = () => send('resume_phase');

function updatePhaseUI(){
  const view = timerView(state);
  let label = view.label;
  const current = state && topicById(state.currentTopicId);
  if (view.phase === 'discuss' && current) label = `Discussing: ${current.title}${view.status ? ` (${view.status})` : ''}`;
  phaseLabel.textContent = label;
  phaseTime.textContent = view.clock;
  progressBar.style.width = `${view.percent}%`;
}
setInterval(updatePhaseUI, 500);

// Phase expired prompt
const phasePrompt = document.getElementById('phasePrompt');
const promptText = document.getElementById('promptText');
const promptAddMinResume = document.getElementById('promptAddMinResume');
const promptAdvance = document.getElementById('promptAdvance');
const promptDismiss = document.getElementById('promptDismiss');
function hidePrompt(){ phasePrompt.style.display = 'none'; }
// Shows the bar under the header with one main action.
function showPrompt(text, { advanceLabel = 'Advance', onAdvance, allowExtend = true }){
  promptText.textContent = text;
  promptAdvance.textContent = advanceLabel;
  promptAdvance.onclick = () => { hidePrompt(); onAdvance(); };
  promptAddMinResume.style.display = allowExtend ? '' : 'none';
  phasePrompt.style.display = 'block';
}
promptDismiss.onclick = hidePrompt;
// Adding a minute to a timer that ran out restarts the clock on the server.
promptAddMinResume.onclick = () => { hidePrompt(); send('add_minute'); };
function showStartDiscussPrompt(topicId){
  showPrompt('Start the discussion timer now?', { advanceLabel: 'Start Timer', allowExtend: false, onAdvance: () => startDiscuss(topicId) });
}
function showExpiredPrompt(phase){
  if (!isFacilitator) return;
  if (phase === 'create') showPrompt('Time is up for adding topics. Add 1 minute or go to voting?', { advanceLabel: 'Start voting', onAdvance: () => send('start_phase', { phase:'voting' }) });
  else if (phase === 'voting') showPrompt('Voting time is up. Add 1 minute, or close voting and pick a topic to discuss.', { advanceLabel: 'Close voting', onAdvance: async () => { const res = await send('end_phase'); if (res.ok) toast('Drag a topic to Discussing to start.', 'info', 4000); } });
  else if (phase === 'discuss') showPrompt('Time is up. Keep discussing for 1 more minute, or finish this topic?', { advanceLabel: 'Finish topic', onAdvance: () => { if (state && state.currentTopicId) send('move_topic', { topicId: state.currentTopicId, column:'done' }); else send('end_phase'); } });
}

function emptyHint(col){
  if (col === 'doing') return 'Drag a topic here to start discussing it.';
  if (col === 'done') return 'Completed discussions appear here.';
  if (state.phase === 'create') return 'Waiting for participants to add topics…';
  if (state.topics.length === 0) return 'No topics yet. Start collecting topics so participants can add them.';
  return 'Nothing left to discuss.';
}

socket.on('state', (next) => {
  state = next;
  if (state.durations) durations = state.durations;
  if (state.config && typeof state.config.maxVotesPerParticipant === 'number') voteLimit = state.config.maxVotesPerParticipant;
  preloadTimersModal(durations);
  updateVoteLimitUI();
  updatePhaseUI();
  const view = timerView(state);
  if (!view.phase || !view.expired) { if (promptAdvance.textContent !== 'Start Timer' || view.phase === 'discuss') hidePrompt(); }
  for (const k of Object.keys(cols)) cols[k].innerHTML = '';
  const byCol = { todo: [], doing: [], done: [] };
  for (const t of state.topics) (byCol[t.column] || byCol.todo).push(t);
  for (const col of ['todo','doing','done']){
    if (byCol[col].length === 0) {
      const hint = el({ className: 'muted hint', text: emptyHint(col) });
      cols[col].appendChild(hint);
    }
    for (const t of sortTopics(byCol[col])){
      const c = el({ className: 'card' });
      // Make cards draggable and focusable for drag-and-drop moves
      c.setAttribute('draggable', 'true');
      c.setAttribute('tabindex', '0');
      c.addEventListener('dragstart', (e) => { if(e.dataTransfer){ e.dataTransfer.setData('text/plain', t.id); } });
      const left = el({ className:'left' });
      left.appendChild(el({ text: t.title }));
      left.appendChild(el({ className:'votes', text: `▲ ${t.votes || 0}` }));
      const bar = el({ className:'btnbar' });
      // The timer button is only useful when this topic's timer is not already running.
      const timerRunning = view.phase === 'discuss' && state.currentTopicId === t.id && !view.expired;
      if (t.column === 'doing' && !timerRunning) bar.appendChild(Object.assign(el({ tag:'button', className:'btn primary', text:'Start Timer'}), { onclick: () => startDiscuss(t.id) }));
      bar.appendChild(Object.assign(el({ tag:'button', className:'btn danger', text:'Delete'}), { onclick: () => del(t.id) }));
      c.appendChild(left); c.appendChild(bar);
      cols[col].appendChild(c);
    }
  }
  // Arriving (or reconnecting) after the timer ran out: offer the same choices.
  if (view.phase && view.expired && phasePrompt.style.display === 'none') showExpiredPrompt(view.phase);
});

// Server signals when a phase timer expires
socket.on('phase_expired', ({ phase }) => showExpiredPrompt(phase));

// ----- Timers modal -----
const modalHtml = `
  <div id="timersOverlay" style="position:fixed;inset:0;background:rgba(0,0,0,0.5);display:none;align-items:center;justify-content:center;z-index:9999;">
    <div style="background:#0f1630;border:1px solid #23305f;border-radius:12px;max-width:520px;width:92%;padding:16px;">
      <h3 style="margin-top:0;margin-bottom:8px;">Adjust Phase Timers</h3>
      <div class="muted">Set timer lengths in minutes. New lengths apply the next time each timer starts.</div>
      <div class="row" style="margin-top:12px;">
        <label for="mDurCreate" style="min-width:110px;">Create Topics</label>
        <input id="mDurCreate" type="number" min="1" max="60" style="width:100px;" />
      </div>
      <div class="row" style="margin-top:8px;">
        <label for="mDurVote" style="min-width:110px;">Voting</label>
        <input id="mDurVote" type="number" min="1" max="60" style="width:100px;" />
      </div>
      <div class="row" style="margin-top:8px;">
        <label for="mDurDiscuss" style="min-width:110px;">Discuss</label>
        <input id="mDurDiscuss" type="number" min="1" max="60" style="width:100px;" />
      </div>
      <div class="row" style="margin-top:8px;">
        <label for="mVoteLimit" style="min-width:110px;">Votes per person</label>
        <input id="mVoteLimit" type="number" min="1" max="10" style="width:100px;" />
      </div>
      <div class="row" style="margin-top:12px;justify-content:flex-end;">
        <button id="mCancel" class="btn">Cancel</button>
        <button id="mSave" class="btn primary">Save</button>
      </div>
    </div>
  </div>`;
document.body.insertAdjacentHTML('beforeend', modalHtml);
const overlay = document.getElementById('timersOverlay');
const modalOpen = () => overlay.style.display === 'flex';
function preloadTimersModal(d){
  if (modalOpen()) return; // do not overwrite what the facilitator is typing
  document.getElementById('mDurCreate').value = d.create;
  document.getElementById('mDurVote').value = d.voting;
  document.getElementById('mDurDiscuss').value = d.discuss;
  document.getElementById('mVoteLimit').value = voteLimit;
}
function openTimersModal(){ preloadTimersModal(durations); overlay.style.display='flex'; }
function closeTimersModal(){ overlay.style.display='none'; }
overlay.addEventListener('click', (e)=>{ if(e.target===overlay) closeTimersModal(); });
document.getElementById('mCancel').onclick = closeTimersModal;
document.getElementById('mSave').onclick = async () => {
  const c = Number(document.getElementById('mDurCreate').value)||durations.create;
  const v = Number(document.getElementById('mDurVote').value)||durations.voting;
  const s = Number(document.getElementById('mDurDiscuss').value)||durations.discuss;
  const votesVal = Number(document.getElementById('mVoteLimit').value);
  closeTimersModal();
  const res = await send('set_durations', { create: c, voting: v, discuss: s });
  if (!res.ok) return;
  if (Number.isFinite(votesVal) && votesVal >= 1 && votesVal !== voteLimit) await send('set_vote_limit', { maxVotes: votesVal });
  toast('Settings saved', 'success');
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
document.addEventListener('keydown', async (e) => {
  const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea' || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
  if (!state || modalOpen() || helpOverlay.style.display === 'flex') return;
  if (e.key === 'p' || e.key === 'P'){
    send(state.phasePaused ? 'resume_phase' : 'pause_phase');
  } else if (e.key === '+' || e.key === '='){
    const res = await send('add_minute'); if (res.ok) toast('+1 minute', 'success');
  } else if (e.key === 'v' || e.key === 'V'){
    send('start_phase', { phase: 'voting' });
  } else if (e.key === 'd' || e.key === 'D'){
    const doing = state.topics.filter(t => t.column === 'doing');
    if (state.currentTopicId) startDiscuss(state.currentTopicId);
    else if (doing.length === 1) startDiscuss(doing[0].id);
    else toast('Drag a topic to Discussing, then press D to start.', 'info');
  }
});
