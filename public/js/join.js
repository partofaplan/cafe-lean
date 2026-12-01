const { meetingId, timerView, sortTopics, plural } = CafeLean;
document.getElementById('code').textContent = meetingId;
document.getElementById('summaryLink').href = `/summary/${meetingId}`;

// Who you are comes from a cookie the server set when this page loaded. If the server
// cannot see it (cookies were cleared mid-meeting), reload once to get a new one.
let canTakePart = false;
const socket = CafeLean.connect({
  role: 'participant',
  onJoined: (res) => {
    if (!res.ok) return;
    canTakePart = res.role === 'participant';
    render();
    if (canTakePart) { try { sessionStorage.removeItem('rejoinTried'); } catch {} return; }
    let tried = false;
    try { tried = sessionStorage.getItem('rejoinTried') === '1'; sessionStorage.setItem('rejoinTried', '1'); } catch { tried = true; }
    if (!tried) location.reload();
    else toast('You can watch, but adding topics and voting need cookies to be allowed for this site.', 'error', 8000);
  },
});

const topicInput = document.getElementById('topicInput');
const submitBtn = document.getElementById('submitBtn');
const createCard = document.getElementById('createCard');
const phaseBanner = document.getElementById('phaseBanner');
const progressBar = document.getElementById('phaseProgressBar');

let state = null;
let maxVotes = 3;
let voted = new Map(); // topicId -> how many of my votes are on it
let myTopics = new Set(); // ids of topics I added
let editingId = null; // my topic being reworded, if any
let editDraft = null; // what has been typed so far, kept across redraws
let continueChoice = null; // my answer to "keep going?" when a discussion's time is up

let submitting = false;
async function submitTopic(){
  if (submitting) return; // Enter pressed twice must not add the topic twice
  const title = topicInput.value.trim(); if(!title) return;
  if (!state || state.phase !== 'create') { toast('Topics can only be added while topics are being collected.', 'info'); return; }
  submitting = true; submitBtn.disabled = true;
  const res = await CafeLean.send(socket, 'submit_topic', { title });
  submitting = false; submitBtn.disabled = false;
  if (res.ok) { topicInput.value = ''; toast('Topic added', 'success', 1800); }
  topicInput.focus();
}
submitBtn.onclick = submitTopic;
topicInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); submitTopic(); }
});

function adjustLocalVotes(topicId, delta){
  const next = Math.max(0, (voted.get(topicId) || 0) + delta);
  if (next === 0) voted.delete(topicId); else voted.set(topicId, next);
}
const votesUsed = () => { let total = 0; voted.forEach((n) => { total += n; }); return total; };
function updateVoteAllowance(){
  const el = document.getElementById('voteAllowance');
  if (el) el.textContent = plural(maxVotes, 'vote');
}
function refreshRemaining(){
  document.getElementById('remaining').textContent = Math.max(0, maxVotes - votesUsed());
  updateVoteAllowance();
}

// Plain-language line telling the participant what is happening and what they can do.
function bannerText(view){
  if (state.ended) return 'The meeting has ended. Thank you for taking part!';
  if (!view.phase) {
    return state.topics.length === 0
      ? 'You are in. Waiting for the facilitator to start.'
      : 'Waiting for the facilitator to start the next step.';
  }
  if (view.phase === 'create') return view.expired ? 'Time is up for adding topics. Waiting for the facilitator.' : 'Add the topics you want to talk about.';
  if (view.phase === 'voting') return view.expired ? 'Voting time is up. Waiting for the facilitator.' : `Vote for the topics you care about. You have ${plural(maxVotes, 'vote')}.${state.votesHidden ? ' Totals are hidden until voting ends.' : ''}`;
  const current = state.topics.find((t) => t.id === state.currentTopicId);
  const subject = current ? `Discussing: ${current.title}` : 'Discussing';
  // The question itself is in a card above the topics; say so here, where screen readers listen
  return view.expired ? `${subject}. Time is up: keep going or move on? Answer at the top of this page.` : subject;
}

function updatePhaseUI(){
  if (!state) return null;
  const view = timerView(state);
  document.getElementById('phaseLabel').textContent = view.label;
  document.getElementById('phaseTime').textContent = view.clock;
  progressBar.style.width = `${view.percent}%`;
  // The form is offered only while topics can really be added
  createCard.style.display = (view.phase === 'create' && !view.expired && canTakePart) ? '' : 'none';
  phaseBanner.style.display = '';
  const text = bannerText(view);
  if (phaseBanner.textContent !== text) phaseBanner.textContent = text; // only changes are announced
  phaseBanner.className = `phase-banner ${view.phase ? `phase-${view.phase}` : 'phase-waiting'}`;
  document.getElementById('summaryLink').style.display = state.ended ? '' : 'none';
  if (state.ended) document.getElementById('phaseLabel').textContent = 'Meeting ended';
  return view;
}
let lastExpired = false;
setInterval(() => {
  const view = updatePhaseUI();
  if (view && view.expired !== lastExpired) { lastExpired = view.expired; render(); }
}, 500);

function render(){
  if (!state) return;
  // Do not redraw the list under someone typing a new wording; it is redrawn when they finish.
  const editInput = document.getElementById('editInput');
  const typing = editInput && document.activeElement === editInput && state.topics.some((t) => t.id === editingId) && state.phase === 'create';
  if (typing) { updatePhaseUI(); refreshRemaining(); return; }
  const configuredMax = state.config && state.config.maxVotesPerParticipant;
  if (typeof configuredMax === 'number' && configuredMax >= 1) maxVotes = configuredMax;
  const view = updatePhaseUI();
  lastExpired = view.expired;
  // Voting is open while the voting timer has time left (a paused clock still counts)
  const voting = state.phase === 'voting' && !view.expired && canTakePart;
  const focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.voteKey : null;
  const list = document.getElementById('list'); list.innerHTML = '';
  // While people are voting the list keeps its order, so a topic never jumps away under a finger.
  const items = sortTopics(state.topics, { byVotes: state.phase !== 'voting' && state.phase !== 'create' });
  if (items.length === 0){
    const empty = document.createElement('div');
    empty.className = 'muted hint';
    empty.textContent = state.phase === 'create' ? 'Be the first to propose a topic!' : 'No topics yet.';
    list.appendChild(empty);
  }
  for (const t of items){
    const div = document.createElement('div'); div.className = 'item';
    const col = t.column || 'todo';
    div.classList.add(`status-${col}`);
    const yourCount = voted.get(t.id) || 0;
    if (yourCount > 0) div.classList.add('has-your-vote');
    const left = document.createElement('div'); left.className = 'item-main'; div.appendChild(left);
    const mine = myTopics.has(t.id);
    const canChange = mine && state.phase === 'create' && !view.expired && canTakePart;
    if (editingId === t.id && canChange) {
      left.appendChild(editForm(t));
    } else {
      const title = document.createElement('div'); title.className = 'item-title'; title.textContent = t.title; left.appendChild(title);
    }
    const statusWrap = document.createElement('div'); statusWrap.className = 'item-status';
    const pill = document.createElement('span');
    pill.className = `status-pill ${col}`;
    pill.textContent = col === 'doing' ? 'Discussing' : (col === 'done' ? 'Done' : 'To Discuss');
    statusWrap.appendChild(pill);
    if (mine) { const tag = document.createElement('span'); tag.className = 'status-pill yours'; tag.textContent = 'Yours'; statusWrap.appendChild(tag); }
    if (canChange && editingId !== t.id) {
      const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'link-btn'; edit.textContent = 'Edit';
      edit.setAttribute('aria-label', `Edit your topic: ${t.title}`);
      edit.onclick = () => { editingId = t.id; editDraft = t.title; render(); const input = document.getElementById('editInput'); if (input) { input.focus(); input.select(); } };
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'link-btn'; remove.textContent = 'Delete';
      remove.setAttribute('aria-label', `Delete your topic: ${t.title}`);
      remove.onclick = async () => { if (confirm(`Delete your topic "${t.title}"?`)) await CafeLean.send(socket, 'delete_topic', { topicId: t.id }); };
      statusWrap.appendChild(edit); statusWrap.appendChild(remove);
    }
    left.appendChild(statusWrap);
    if (t.notes) { const notes = document.createElement('div'); notes.className = 'item-notes'; notes.textContent = t.notes; left.appendChild(notes); }

    const right = document.createElement('div'); right.className = 'vote-info';
    const controls = document.createElement('div'); controls.className = 'vote-controls';
    const open = voting && col === 'todo';
    const upBtn = document.createElement('button'); upBtn.type = 'button'; upBtn.className = 'vote-arrow up'; upBtn.textContent = '▲';
    upBtn.setAttribute('aria-label', `Add a vote to: ${t.title}`);
    upBtn.dataset.voteKey = `up:${t.id}`;
    if (yourCount > 0) upBtn.classList.add('selected');
    const canAdd = open && votesUsed() < maxVotes;
    upBtn.disabled = !canAdd;
    upBtn.title = canAdd ? 'Add a vote to this topic' : (!voting ? 'Voting is not open' : (col !== 'todo' ? 'This topic is no longer open for votes' : 'No votes remaining'));
    upBtn.onclick = async () => {
      adjustLocalVotes(t.id, 1); render();
      const res = await CafeLean.send(socket, 'vote', { topicId: t.id });
      if (!res.ok) { adjustLocalVotes(t.id, -1); render(); }
    };
    const votes = document.createElement('span'); votes.className = 'vote-total';
    const hidden = t.votes === null || t.votes === undefined;
    votes.textContent = hidden ? '?' : t.votes;
    if (hidden) { votes.title = 'Totals are hidden until voting ends'; votes.setAttribute('aria-label', 'Total hidden until voting ends'); }
    const downBtn = document.createElement('button'); downBtn.type = 'button'; downBtn.className = 'vote-arrow down'; downBtn.textContent = '▼';
    downBtn.setAttribute('aria-label', `Take back a vote from: ${t.title}`);
    downBtn.dataset.voteKey = `down:${t.id}`;
    // Votes can only be taken back while voting is open; afterwards they are final.
    const canRemove = voting && yourCount > 0;
    downBtn.disabled = !canRemove;
    downBtn.title = canRemove ? 'Take back one of your votes from this topic' : (voting ? 'You have no votes on this topic' : 'Voting is not open');
    downBtn.onclick = async () => {
      adjustLocalVotes(t.id, -1); render();
      const res = await CafeLean.send(socket, 'unvote', { topicId: t.id });
      if (!res.ok) { adjustLocalVotes(t.id, 1); render(); }
    };
    controls.appendChild(upBtn);
    controls.appendChild(votes);
    controls.appendChild(downBtn);
    right.appendChild(controls);
    if (yourCount > 0){
      const chip = document.createElement('span');
      chip.className = 'your-votes';
      chip.textContent = `Your votes: ${yourCount}`;
      right.appendChild(chip);
    }
    div.appendChild(right);
    list.appendChild(div);
  }
  refreshRemaining();
  renderContinue();
  // Re-drawing the list must not throw keyboard users back to the top of the page
  if (focused) {
    const again = Array.from(list.querySelectorAll('[data-vote-key]')).find((b) => b.dataset.voteKey === focused);
    if (again && !again.disabled) again.focus();
  }
}

// Inline form for rewording one of my own topics
function editForm(topic){
  const form = document.createElement('form'); form.className = 'edit-form';
  const input = document.createElement('input'); input.type = 'text'; input.id = 'editInput'; input.maxLength = 200;
  // The list is redrawn whenever the meeting changes; what was typed must survive that
  input.value = editDraft === null ? topic.title : editDraft;
  input.addEventListener('input', () => { editDraft = input.value; });
  input.setAttribute('aria-label', 'Reword your topic');
  const save = document.createElement('button'); save.type = 'submit'; save.textContent = 'Save';
  const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Cancel';
  cancel.onclick = () => { editingId = null; editDraft = null; render(); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const title = input.value.trim();
    if (!title || title === topic.title) { editingId = null; editDraft = null; render(); return; }
    const res = await CafeLean.send(socket, 'edit_topic', { topicId: topic.id, title });
    if (res.ok) { editingId = null; editDraft = null; render(); }
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') cancel.onclick(); });
  form.appendChild(input); form.appendChild(save); form.appendChild(cancel);
  return form;
}

// The "keep going or move on?" question, shown while a discussion's time is up
const continueCard = document.getElementById('continueCard');
let questionOpen = false;
function renderContinue(){
  const open = !!(state && state.continueVote) && canTakePart;
  continueCard.style.display = open ? '' : 'none';
  if (open && !questionOpen) {
    // A new question: bring it into view for someone scrolled down the list
    continueCard.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  questionOpen = open;
  if (!open) return;
  const current = state.topics.find((t) => t.id === state.currentTopicId);
  document.getElementById('continueTitle').textContent = current ? `Time is up. Keep discussing "${current.title}"?` : 'Time is up. Keep discussing this topic?';
  for (const button of continueCard.querySelectorAll('.choice')) {
    button.setAttribute('aria-pressed', String(button.dataset.choice === continueChoice));
  }
  document.getElementById('continueNote').textContent = continueChoice
    ? `Thanks. So far: ${CafeLean.tallyText(state.continueVote)}. You can change your answer.`
    : 'Your answer helps the facilitator decide.';
}
for (const button of continueCard.querySelectorAll('.choice')) {
  button.onclick = async () => {
    const previous = continueChoice;
    continueChoice = button.dataset.choice; renderContinue();
    const res = await CafeLean.send(socket, 'continue_vote', { choice: button.dataset.choice });
    // If the question closed while the tap was on its way, there is no earlier answer to go back to
    if (!res.ok) { continueChoice = state && state.continueVote ? previous : null; renderContinue(); }
  };
}

socket.on('state', (next) => { state = next; if (!state.continueVote) continueChoice = null; render(); });
socket.on('your_votes', ({ topicCounts, max, continueChoice: choice, myTopicIds }) => {
  continueChoice = choice || null;
  myTopics = new Set(Array.isArray(myTopicIds) ? myTopicIds : []);
  voted = new Map();
  if (topicCounts && typeof topicCounts === 'object') {
    for (const [topicId, count] of Object.entries(topicCounts)) {
      const n = Number(count) || 0;
      if (n > 0) voted.set(topicId, n);
    }
  }
  if (typeof max === 'number' && Number.isFinite(max)) maxVotes = max;
  if (state) render(); else refreshRemaining();
});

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
