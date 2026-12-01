const { meetingId, timerView, sortTopics, plural } = CafeLean;
const $ = (id) => document.getElementById(id);
$('code').textContent = meetingId;
const tokenInput = $('token');
const viewOnly = $('viewOnly');
const tokenKey = `adminToken:${meetingId}`;

function storedToken(){ try { return localStorage.getItem(tokenKey) || ''; } catch { return ''; } }
function storeToken(token){ try { localStorage.setItem(tokenKey, token); } catch {} }

// A facilitator link carries the key after the # so it is never sent to the server in a URL
// or written to its logs. The address bar is cleaned straight away. (The browser may still
// keep the opened link in its own history on this device.)
let candidateKey = null; // a key from a link or the sign-in box, not yet confirmed by the server
function readKeyFromLink(){
  if (!location.hash.startsWith('#k=')) return false;
  const match = /^#k=([\w-]{8,200})/.exec(location.hash);
  if (match) candidateKey = match[1];
  history.replaceState(null, '', location.pathname);
  return !!match;
}
readKeyFromLink();
let activeKey = storedToken(); // the key this device already holds, if any

// The key is checked once, when joining. After that the server remembers this connection is
// the facilitator, so the key is not sent with every action. A candidate key is only stored
// once the server has accepted it: a wrong or stale link must never replace a working key.
let announceJoin = false;
let isFacilitator = false;
let joined = false;
const socket = CafeLean.connect({
  role: 'admin',
  getToken: () => candidateKey || activeKey,
  onJoined: (res) => {
    const accepted = !!res.ok && res.role === 'admin';
    if (candidateKey) {
      const tried = candidateKey;
      candidateKey = null;
      if (accepted) { activeKey = tried; storeToken(tried); tokenInput.value = ''; }
      else {
        toast(announceJoin ? 'That key does not match this meeting.' : 'That facilitator link does not match this meeting.', 'error', 6000);
        announceJoin = false;
        // Fall back to the key this device already had
        if (activeKey) { socket.rejoin(); return; }
      }
    }
    joined = true;
    isFacilitator = accepted;
    viewOnly.style.display = isFacilitator ? 'none' : '';
    document.body.classList.toggle('view-only', !isFacilitator);
    document.body.dataset.role = isFacilitator ? 'facilitator' : 'viewer';
    if (announceJoin && isFacilitator) toast('Signed in as facilitator on this device.', 'success');
    announceJoin = false;
    render();
  },
});
// A facilitator link pasted into a tab that already shows this meeting only changes the part
// after the #, which does not reload the page: pick the key up from there too.
window.addEventListener('hashchange', () => { if (readKeyFromLink()) socket.rejoin(); });

$('saveToken').onclick = () => {
  const typed = tokenInput.value.trim();
  if (!typed) return tokenInput.focus();
  candidateKey = typed;
  announceJoin = true;
  socket.rejoin();
};
tokenInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('saveToken').click(); });

const send = (event, payload) => CafeLean.send(socket, event, payload);

// ----- Links -----
const joinUrl = `${location.origin}/join/${meetingId}`;
const shareLinkEl = $('shareLink');
shareLinkEl.textContent = joinUrl.replace(/^https?:\/\//, '');
shareLinkEl.href = joinUrl;
$('openBoard').href = `/board/${meetingId}`;
$('summaryLink').href = `/summary/${meetingId}`;
const copy = CafeLean.copyText;
$('copyLink').onclick = () => copy(joinUrl, 'Join link copied. Send it to the people taking part.');
$('copyAdminLink').onclick = () => {
  if (!activeKey) return toast('This device does not hold the facilitator key.', 'error');
  copy(`${location.origin}/admin/${meetingId}#k=${activeKey}`, 'Facilitator link copied. Anyone who opens it can run this meeting, so only send it to yourself or a co-facilitator.', { secret: true });
};

// ----- State -----
let state = null;
const cols = { todo: $('todo'), doing: $('doing'), done: $('done') };
const topicById = (id) => (state ? state.topics.find((t) => t.id === id) : null);
const inColumn = (col) => (state ? state.topics.filter((t) => (t.column || 'todo') === col) : []);

function el({ tag='div', text, className }){ const e = document.createElement(tag); if(text) e.textContent=text; if(className) e.className=className; return e; }
// A button on a topic card. Its accessible name is the visible text plus the topic, so voice
// control and screen readers agree with what is on screen. The key lets focus survive redraws.
function button(text, className, onclick, topic){
  const b = el({ tag: 'button', text, className: `btn small ${className || ''}`.trim() });
  b.type = 'button'; b.onclick = onclick;
  b.setAttribute('aria-label', `${text}: ${topic.title}`);
  b.dataset.key = `${text}:${topic.id}`;
  return b;
}
const move = (topicId, column) => send('move_topic', { topicId, column });
const startDiscuss = (topicId) => send('start_phase', { phase:'discuss', topicId });
function del(topic){ if (confirm(`Delete "${topic.title}"?`)) send('delete_topic', { topicId: topic.id }); }

// Enable drag-and-drop between columns
for (const [colName, listEl] of Object.entries(cols)){
  listEl.addEventListener('dragover', (e) => { e.preventDefault(); listEl.classList.add('drop-target'); });
  listEl.addEventListener('dragleave', () => listEl.classList.remove('drop-target'));
  listEl.addEventListener('drop', (e) => {
    e.preventDefault(); listEl.classList.remove('drop-target');
    const topic = topicById(e.dataTransfer && e.dataTransfer.getData('text/plain'));
    if (!topic || topic.column === colName) return;
    // Dropping into Discussing means "talk about this now", so the timer starts with it.
    if (colName === 'doing') startDiscuss(topic.id); else move(topic.id, colName);
  });
}

// The facilitator can add a topic at any time
let addingTopic = false;
$('addTopicForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (addingTopic) return; // Enter pressed twice must not add the topic twice
  const input = $('addTopicInput');
  const title = input.value.trim(); if (!title) return;
  addingTopic = true;
  const res = await send('submit_topic', { title });
  addingTopic = false;
  if (res.ok) input.value = '';
});

// ----- The guided next step -----
// Tells the server which topic this screen believed was current, so that two facilitator
// devices pressing the button together advance by one topic, not two.
const nextTopic = () => send('next_topic', { from: state.currentTopicId || null });

// Works out the one thing the facilitator most likely wants to do next.
function nextStep(view){
  const todo = sortTopics(inColumn('todo'));
  const doing = inColumn('doing');
  const top = todo[0];
  const votesCast = (state.totals && state.totals.votesCast) || 0;
  const voters = (state.totals && state.totals.voters) || 0;
  const addMinute = () => send('add_minute');
  if (state.ended) return { hint: 'The meeting has ended. Participants see a thank-you message and a link to the summary (also under More).', label: 'Reopen the meeting', run: () => send('reopen_meeting') };
  if (view.phase === 'create') {
    const count = state.topics.length;
    if (count === 0 && view.expired) return { hint: 'Time is up and nobody has added a topic yet. Give people another minute, or add a topic yourself.', urgent: true, label: 'Add 1 minute', run: addMinute };
    return {
      hint: view.expired ? 'Time is up for adding topics. Add a minute or move on to voting.' : (count ? `${plural(count, 'topic')} so far. Move on when people have finished adding.` : 'Participants can add topics now. Waiting for the first one.'),
      urgent: view.expired, label: 'Start voting', disabled: count === 0, run: () => send('start_phase', { phase: 'voting' }),
    };
  }
  if (view.phase === 'voting') {
    if (!top) return { hint: 'There is nothing in To Discuss to vote on. Add a topic, or stop voting.', label: 'Stop voting', run: () => send('end_phase') };
    return {
      hint: view.expired ? 'Voting time is up. Add a minute or start the discussion.' : `${plural(votesCast, 'vote')} from ${voters === 1 ? '1 person' : `${voters} people`} so far. When voting is done, start with the top topic.`,
      urgent: view.expired, label: state.votesHidden ? 'Reveal votes and discuss the top topic' : 'Discuss the top topic', run: nextTopic,
    };
  }
  if (view.phase === 'discuss') {
    // When time is up the room is asked whether to keep going; show what people say.
    const asked = view.expired && state.continueVote ? `The room says: ${CafeLean.tallyText(state.continueVote)}. ` : '';
    const prefix = view.expired ? `Time is up. ${asked}Add a minute to keep going, or move on. ` : '';
    return top
      ? { hint: `${prefix}Up next: ${top.title}`, urgent: view.expired, label: 'Next topic', run: nextTopic }
      : { hint: `${prefix}This is the last topic.`, urgent: view.expired, label: 'Finish topic', run: nextTopic };
  }
  // No timer is running
  if (state.topics.length === 0) return { hint: 'Share the join link, then start when people are ready.', label: 'Start collecting topics', run: () => send('start_phase', { phase: 'create' }) };
  if (doing.length) {
    // A discussion whose timer was stopped carries on untimed; a topic merely placed in Discussing has not started
    if (state.lastPhase === 'discuss') return { hint: `"${doing[0].title}" is being discussed without a timer.${top ? ` Up next: ${top.title}` : ''}`, label: top ? 'Next topic' : 'Finish topic', run: nextTopic };
    return { hint: `"${doing[0].title}" is in Discussing with no timer running.`, label: 'Start its timer', run: () => startDiscuss(doing[0].id) };
  }
  if (!top) return { hint: 'Every topic has been discussed.', label: 'End meeting', run: endMeeting };
  // What comes next depends on the step that just finished
  if (state.lastPhase === 'create' || !state.lastPhase) return { hint: 'Topics are in. Let people vote on what matters most.', label: 'Start voting', run: () => send('start_phase', { phase: 'voting' }) };
  if (state.votesHidden) return { hint: 'Voting has stopped. The totals are still hidden; they are shown when the discussion starts.', label: 'Reveal votes and discuss the top topic', run: nextTopic };
  return { hint: `Up next: ${top.title}`, label: state.lastPhase === 'voting' ? 'Discuss the top topic' : 'Discuss next topic', run: nextTopic };
}
async function endMeeting(){
  const left = inColumn('todo').length;
  const question = left ? `End the meeting? ${plural(left, 'topic')} will be left undiscussed.` : 'End the meeting for everyone?';
  if (confirm(question)) send('end_meeting');
}

let currentStep = null;
const primary = $('primaryAction');
let stepRunning = false;
primary.onclick = async () => {
  if (!currentStep || primary.disabled || stepRunning) return;
  stepRunning = true; primary.disabled = true;
  const result = await currentStep.run();
  stepRunning = false;
  // Another device got there first: nothing to report, the screen already shows the new state
  if (result && result.ok === false && result.error === 'stale') { /* ignored */ }
  render();
};

// ----- Secondary controls -----
$('adjustTimers').onclick = () => { closeMore(); openTimersModal(); };
const closeMore = () => { $('moreMenu').open = false; };
$('startCreate').onclick = () => { closeMore(); send('start_phase', { phase:'create' }); };
$('startVote').onclick = () => { closeMore(); send('start_phase', { phase:'voting' }); };
$('endPhase').onclick = () => { closeMore(); send('end_phase'); };
$('endMeeting').onclick = () => { closeMore(); endMeeting(); };
// Adding a minute after time ran out restarts the clock (the server does that); a manual pause stays paused.
$('addMin').onclick = () => send('add_minute');
$('pauseResume').onclick = () => send(state && state.phasePaused ? 'resume_phase' : 'pause_phase');
document.addEventListener('click', (e) => { if (!$('moreMenu').contains(e.target)) closeMore(); });

let durations = { create: 5, voting: 3, discuss: 5 };
let voteLimit = 3;

function updatePhaseUI(){
  const view = timerView(state);
  let label = view.label;
  const current = state && topicById(state.currentTopicId);
  if (view.phase === 'discuss' && current) label = `Discussing: ${current.title}${view.status ? ` (${view.status})` : ''}`;
  if (state && state.ended) label = 'Meeting ended';
  $('phaseLabel').textContent = label;
  $('phaseTime').textContent = view.clock;
  $('phaseProgressBar').style.width = `${view.percent}%`;
  return view;
}
// The timer can run out between server messages, so the next step is re-evaluated as time passes.
let lastExpired = false;
setInterval(() => {
  const view = updatePhaseUI();
  if (view.expired !== lastExpired) render();
}, 500);

const spentText = (ms) => `discussed ${CafeLean.formatDuration(ms)}`;
CafeLean.tickTimeSpent(() => state, spentText);

function emptyHint(col){
  if (col === 'doing') return 'The topic being discussed appears here.';
  if (col === 'done') return 'Finished topics appear here.';
  if (state.phase === 'create') return 'Waiting for participants to add topics…';
  if (state.topics.length === 0) return 'No topics yet.';
  return 'Nothing left to discuss.';
}

function render(){
  if (!state) return;
  const view = updatePhaseUI();
  lastExpired = view.expired;

  currentStep = nextStep(view);
  // Screen readers hear when the step or its status changes, not every vote or second
  const status = `${$('phaseLabel').textContent}. Next: ${currentStep.label}`;
  if ($('liveStatus').textContent !== status) $('liveStatus').textContent = status;
  $('nextHint').textContent = currentStep.hint;
  $('nextHint').classList.toggle('urgent', !!currentStep.urgent);
  primary.textContent = currentStep.label;
  primary.disabled = !!currentStep.disabled || stepRunning; // never look pressable while a step is in flight

  const timerActive = !!view.phase;
  $('pauseResume').textContent = state.phasePaused && !view.expired ? 'Resume' : 'Pause';
  $('pauseResume').disabled = !timerActive || view.expired;
  $('addMin').disabled = !timerActive;
  $('endPhase').disabled = !timerActive;
  $('voteLimit').textContent = voteLimit;
  $('participants').textContent = (state.totals && state.totals.participants) || 0;
  $('voters').textContent = (state.totals && state.totals.voters) || 0;
  const allowance = $('adminVoteAllowance');
  if (allowance) allowance.textContent = plural(voteLimit, 'vote');

  // Cards are rebuilt on every update; remember which button had keyboard focus
  const focusedKey = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.key : null;
  for (const col of ['todo','doing','done']){
    const list = cols[col];
    list.innerHTML = '';
    const topics = sortTopics(inColumn(col));
    if (topics.length === 0) list.appendChild(el({ className: 'muted hint', text: emptyHint(col) }));
    for (const t of topics){
      const isCurrent = state.currentTopicId === t.id && col === 'doing';
      const c = el({ className: `card${isCurrent ? ' current' : ''}` });
      c.setAttribute('draggable', isFacilitator ? 'true' : 'false');
      c.addEventListener('dragstart', (e) => { if(e.dataTransfer){ e.dataTransfer.setData('text/plain', t.id); } });
      c.appendChild(el({ className: 'title', text: t.title }));
      const meta = el({ className: 'meta' });
      meta.appendChild(el({ className:'votes', text: CafeLean.votesText(t) }));
      const spent = CafeLean.timeSpent(state, t);
      if (col !== 'todo' && (spent >= 1000 || isCurrent)) {
        const time = el({ tag: 'span', className: 'spent', text: spentText(spent) });
        time.dataset.liveSpent = t.id;
        meta.appendChild(time);
      }
      // Buttons do everything drag-and-drop does, for phones and keyboards.
      const bar = el({ className:'btnbar' });
      if (col === 'todo') {
        bar.appendChild(button('Discuss', 'primary', () => startDiscuss(t.id), t));
        bar.appendChild(button('Delete', 'danger', () => del(t), t));
      } else if (col === 'doing') {
        const timerRunning = view.phase === 'discuss' && isCurrent && !view.expired;
        if (!timerRunning && view.phase !== 'discuss') bar.appendChild(button('Start timer', 'primary', () => startDiscuss(t.id), t));
        bar.appendChild(button('Done', '', () => move(t.id, 'done'), t));
        bar.appendChild(button('Back to list', '', () => move(t.id, 'todo'), t));
      } else {
        bar.appendChild(button('Reopen', '', () => move(t.id, 'todo'), t));
        bar.appendChild(button('Delete', 'danger', () => del(t), t));
      }
      bar.appendChild(button(t.notes ? 'Edit notes' : 'Notes', '', () => openTopicDialog(t), t));
      meta.appendChild(bar);
      c.appendChild(meta);
      if (t.notes) c.appendChild(el({ className: 'notes', text: t.notes }));
      list.appendChild(c);
    }
  }
  if (focusedKey) {
    const again = Array.from(document.querySelectorAll('.cols [data-key]')).find((b) => b.dataset.key === focusedKey);
    if (again) again.focus();
  }
}

socket.on('state', (next) => {
  state = next;
  if (state.durations) durations = state.durations;
  if (state.config && typeof state.config.maxVotesPerParticipant === 'number') voteLimit = state.config.maxVotesPerParticipant;
  preloadTimersModal();
  checkTopicDialog();
  render();
});

// ----- Settings dialog -----
document.body.insertAdjacentHTML('beforeend', `
  <div id="timersOverlay" class="overlay" role="dialog" aria-modal="true" aria-labelledby="timersTitle">
    <div class="dialog">
      <h3 id="timersTitle">Settings</h3>
      <div class="muted">Timer lengths are in minutes and apply the next time each timer starts.</div>
      <div class="field"><label for="mDurCreate">Collecting topics</label><input id="mDurCreate" type="number" min="1" max="60" /></div>
      <div class="field"><label for="mDurVote">Voting</label><input id="mDurVote" type="number" min="1" max="60" /></div>
      <div class="field"><label for="mDurDiscuss">Discussing each topic</label><input id="mDurDiscuss" type="number" min="1" max="60" /></div>
      <div class="field"><label for="mVoteLimit">Votes per person</label><input id="mVoteLimit" type="number" min="1" max="10" /></div>
      <label class="check"><input id="mHideVotes" type="checkbox" /> <span>Hide vote totals until voting ends <span class="muted">(so early votes do not sway later ones)</span></span></label>
      <div class="row" style="margin-top:14px;justify-content:flex-end;">
        <button id="mCancel" class="btn" type="button">Cancel</button>
        <button id="mSave" class="btn primary" type="button">Save</button>
      </div>
    </div>
  </div>
  <div id="topicOverlay" class="overlay" role="dialog" aria-modal="true" aria-labelledby="topicTitle">
    <form id="topicForm" class="dialog">
      <h3 id="topicTitle">Topic</h3>
      <label class="block" for="tTitle">Wording</label>
      <input id="tTitle" class="wide" type="text" maxlength="200" />
      <label class="block" for="tNotes">Notes and action items</label>
      <textarea id="tNotes" maxlength="2000" placeholder="What was decided? Who does what next?"></textarea>
      <div class="muted">Everyone in the meeting can see these, and they appear in the summary.</div>
      <div class="row" style="margin-top:14px;justify-content:flex-end;">
        <button id="tCancel" class="btn" type="button">Cancel</button>
        <button class="btn primary" type="submit">Save</button>
      </div>
    </form>
  </div>
  <div id="qrOverlay" class="overlay" role="dialog" aria-modal="true" aria-labelledby="qrTitle">
    <div class="dialog">
      <h3 id="qrTitle">Join this meeting</h3>
      <div class="muted">People can scan this with their phone camera, or type the address.</div>
      <div id="joinQr" class="qr"></div>
      <div id="joinUrlBig" class="join-url"></div>
      <div class="row" style="justify-content:flex-end; margin-top:12px;">
        <button id="qrClose" class="btn primary" type="button">Close</button>
      </div>
    </div>
  </div>
  <div id="helpOverlay" class="overlay" role="dialog" aria-modal="true" aria-labelledby="helpTitle">
    <div class="dialog">
      <h3 id="helpTitle">Running a Lean Coffee</h3>
      <ol>
        <li><strong>Collect topics.</strong> Share the join link. Everyone adds what they want to talk about.</li>
        <li><strong>Vote.</strong> Each person gets <strong id="adminVoteAllowance">3 votes</strong> to spend on the topics they care about most.</li>
        <li><strong>Discuss.</strong> Topics are discussed one at a time, most votes first, each with a timer. When time is up, add a minute or move on.</li>
      </ol>
      <p class="muted">The large button always shows the usual next step. Put the board on a shared screen with <em>Open board</em>.</p>
      <p class="muted">Keyboard: <kbd>N</kbd> next step, <kbd>P</kbd> pause or resume, <kbd>+</kbd> add a minute.</p>
      <div class="row" style="justify-content:flex-end;">
        <button id="hClose" class="btn primary" type="button">Got it</button>
      </div>
    </div>
  </div>`);
const timersDialog = CafeLean.dialog($('timersOverlay'));
const helpDialog = CafeLean.dialog($('helpOverlay'));
function preloadTimersModal(){
  if (timersDialog.isOpen()) return; // do not overwrite what the facilitator is typing
  $('mDurCreate').value = durations.create;
  $('mDurVote').value = durations.voting;
  $('mDurDiscuss').value = durations.discuss;
  $('mVoteLimit').value = voteLimit;
  $('mHideVotes').checked = !!(state && state.config && state.config.hideVotes);
}
function openTimersModal(){ preloadTimersModal(); timersDialog.open($('mDurCreate')); }
$('mCancel').onclick = () => timersDialog.close();
$('mSave').onclick = async () => {
  const c = Number($('mDurCreate').value)||durations.create;
  const v = Number($('mDurVote').value)||durations.voting;
  const s = Number($('mDurDiscuss').value)||durations.discuss;
  const votesVal = Number($('mVoteLimit').value);
  const hide = $('mHideVotes').checked;
  timersDialog.close(true);
  const res = await send('set_durations', { create: c, voting: v, discuss: s });
  if (!res.ok) return;
  if (Number.isFinite(votesVal) && votesVal >= 1 && votesVal !== voteLimit) await send('set_vote_limit', { maxVotes: votesVal });
  if (hide !== !!(state && state.config && state.config.hideVotes)) await send('set_options', { hideVotes: hide });
  toast('Settings saved', 'success');
};

// Wording and notes for one topic
let dialogTopic = null;
const topicDirty = () => !!dialogTopic && ($('tTitle').value.trim() !== dialogTopic.title || $('tNotes').value.trim() !== (dialogTopic.notes || ''));
// Escape or a click outside must not silently throw away notes that were being typed
const topicDialog = CafeLean.dialog($('topicOverlay'), {
  canClose: () => !topicDirty() || confirm('Discard what you typed?'),
  onClose: () => { dialogTopic = null; },
});
function openTopicDialog(topic){
  dialogTopic = topic;
  $('tTitle').value = topic.title;
  $('tNotes').value = topic.notes || '';
  topicDialog.open($('tNotes'));
}
$('tCancel').onclick = () => topicDialog.close();
$('topicForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const topic = dialogTopic; if (!topic) return;
  const title = $('tTitle').value.trim();
  const notes = $('tNotes').value;
  if (!title) return toast('A topic needs some wording.', 'error');
  if (title !== topic.title) { const res = await send('edit_topic', { topicId: topic.id, title }); if (!res.ok) return; }
  if (notes.trim() !== (topic.notes || '')) { const res = await send('set_notes', { topicId: topic.id, notes }); if (!res.ok) return; }
  topicDialog.close(true);
});
// If the topic is deleted from another device while its dialog is open, say so and close
function checkTopicDialog(){
  if (dialogTopic && !topicById(dialogTopic.id)) {
    topicDialog.close(true);
    toast('That topic was deleted, so its notes could not be saved.', 'error', 5000);
  }
}

const qrDialog = CafeLean.dialog($('qrOverlay'));
$('showQr').onclick = () => {
  CafeLean.showQr($('joinQr'), joinUrl, 'QR code to join this meeting');
  $('joinUrlBig').textContent = CafeLean.shortUrl(joinUrl);
  qrDialog.open($('qrClose'));
};
$('qrClose').onclick = () => qrDialog.close();

$('helpBtn').onclick = () => helpDialog.open($('hClose'));
$('hClose').onclick = () => helpDialog.close();

// First visit: show how it works once
try {
  const key = 'onboarded_admin_v2';
  if (!localStorage.getItem(key)){
    helpDialog.open($('hClose'));
    localStorage.setItem(key, '1');
  }
} catch {}

// Keyboard shortcuts. They act only when nothing else has the keyboard's attention.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closeMore(); return; }
  const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
  if (!state || !isFacilitator || CafeLean.anyDialogOpen() || $('moreMenu').open) return;
  const key = e.key.toLowerCase();
  if (key === 'p'){
    // Nothing to pause or resume once time has run out: that is what + is for
    if (state.phase && !timerView(state).expired) send(state.phasePaused ? 'resume_phase' : 'pause_phase');
  } else if (key === '+' || key === '='){
    if (state.phase) send('add_minute');
  } else if (key === 'n'){
    primary.click();
  }
});
