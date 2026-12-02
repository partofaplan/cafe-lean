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
  onStatus: (online) => { render(); if (online && pendingTopics.length) setTimeout(sendTopics, 0); if (online && unsavedNotes.size) setTimeout(resendNotes, 0); },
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
    if (!accepted) canVote = false; // only the host's screen has a ballot
    viewOnly.hidden = isFacilitator;
    document.body.classList.toggle('view-only', !isFacilitator);
    document.body.dataset.role = isFacilitator ? 'facilitator' : 'viewer';
    if (announceJoin && isFacilitator) toast('Signed in as facilitator.', 'success');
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
Fun.soundToggle($('soundToggle'));
Fun.soundToggle($('soundMenu')); // the same switch, reachable on a phone where the header has no room for it

// ----- Links -----
const joinUrl = `${location.origin}/join/${meetingId}`;
const shareLinkEl = $('shareLink');
shareLinkEl.textContent = joinUrl.replace(/^https?:\/\//, '');
shareLinkEl.href = joinUrl;
$('openBoard').href = `/board/${meetingId}`;
$('summaryLink').href = `/summary/${meetingId}`;
const copy = CafeLean.copyText;
$('copyLink').onclick = () => copy(joinUrl, 'Join link copied!');

// ----- Continue on another device -----
// The private link is a secret: its code is drawn in this browser, never stays up for long,
// and goes away when the dialog closes or this tab loses the screen.
const adminLink = () => `${location.origin}/admin/${meetingId}#k=${activeKey}`;
let hideHandoffTimer = null;
function hideHandoffQr(){
  clearTimeout(hideHandoffTimer);
  $('handoffQr').hidden = true; $('handoffQr').textContent = '';
  $('handoffNote').hidden = true;
  $('handoffShowText').textContent = 'Show my private code';
}
const handoffDialog = CafeLean.dialog($('handoffOverlay'), { onClose: hideHandoffQr });
$('handoff').onclick = () => {
  $('moreMenu').open = false;
  if (!activeKey) return toast('This device does not hold the facilitator key.', 'error');
  handoffDialog.open($('handoffShow'));
};
$('handoffShow').onclick = () => {
  if (!$('handoffQr').hidden) return hideHandoffQr();
  $('handoffQr').hidden = false;
  $('handoffNote').hidden = false;
  CafeLean.showQr($('handoffQr'), adminLink(), 'Private QR code to run this meeting from another device');
  $('handoffShowText').textContent = 'Hide the code';
  hideHandoffTimer = setTimeout(hideHandoffQr, 30000);
};
$('handoffCopy').onclick = () => copy(adminLink(), 'Private link copied!', { secret: true });
$('handoffClose').onclick = () => handoffDialog.close();
document.addEventListener('visibilitychange', () => { if (document.hidden) hideHandoffQr(); });
window.addEventListener('blur', hideHandoffQr);

// ----- State -----
let state = null;
const cols = { todo: $('todo'), doing: $('doing'), done: $('done') };
const topicById = (id) => (state ? state.topics.find((t) => t.id === id) : null);
const inColumn = (col) => (state ? state.topics.filter((t) => (t.column || 'todo') === col) : []);

const { el, icon } = CafeLean;
function button(text, className, onclick, topic, iconName){
  const b = el('button', `btn btn-sm ${className || ''}`.trim());
  if (iconName) b.appendChild(icon(iconName));
  b.append(text);
  b.type = 'button'; b.onclick = onclick;
  b.setAttribute('aria-label', `${text}: ${topic.title}`);
  b.dataset.key = `${text}:${topic.id}`;
  return b;
}
const move = (topicId, column) => send('move_topic', { topicId, column });
const startDiscuss = (topicId) => send('start_phase', { phase:'discuss', topicId });
async function del(topic){
  if (await CafeLean.confirm(`Delete "${topic.title}"?`, { okLabel: 'Delete', danger: true })) send('delete_topic', { topicId: topic.id });
}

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

// ----- The host's own votes -----
// The host votes like everyone else, from this screen: the same beans, the same limit. The
// server sends this browser's ballot when it joins (and after every change).
let canVote = false;
let voted = new Map(); // topicId -> how many of my votes are on it
let bumped = null; // the topic whose bean count just changed, and when
const votesUsed = () => { let total = 0; voted.forEach((n) => { total += n; }); return total; };
function adjustLocalVotes(topicId, delta){
  const next = Math.max(0, (voted.get(topicId) || 0) + delta);
  if (next === 0) voted.delete(topicId); else voted.set(topicId, next);
}
socket.on('your_votes', ({ topicCounts }) => {
  canVote = true;
  voted = new Map();
  for (const [topicId, count] of Object.entries(topicCounts || {})) { if (Number(count) > 0) voted.set(topicId, Number(count)); }
  render();
});
function voteButton(direction, topic, enabled, label, onPress){
  const b = el('button', `vote-arrow ${direction}`);
  b.type = 'button';
  b.appendChild(icon(direction === 'up' ? 'plus' : 'minus'));
  b.setAttribute('aria-label', `${label}: ${topic.title}`);
  b.dataset.key = `vote-${direction}:${topic.id}`;
  b.disabled = !enabled;
  b.onclick = onPress;
  return b;
}
// The − [beans] + control for one topic, shown on the host's cards while voting is open
function voteBox(topic, open){
  const mine = voted.get(topic.id) || 0;
  const box = el('div', 'vote-box host-vote');
  box.appendChild(el('span', 'vote-caption', 'Your votes'));
  box.appendChild(voteButton('down', topic, open && mine > 0, 'Take back a vote from', async () => {
    adjustLocalVotes(topic.id, -1); render();
    const res = await send('unvote', { topicId: topic.id });
    if (!res.ok) { adjustLocalVotes(topic.id, 1); render(); }
  }));
  const bean = el('span', `your-votes${mine === 0 ? ' none' : ''}`, String(mine));
  if (bumped && bumped.id === topic.id && Date.now() - bumped.at < 350) { bean.classList.add('bump'); bean.style.animationDelay = `-${Date.now() - bumped.at}ms`; }
  box.appendChild(bean);
  box.appendChild(el('span', 'sr-only', mine === 1 ? ' vote from you' : ' votes from you'));
  // (the limit is the meeting's, read from its state, so a change in Settings applies at once)
  box.appendChild(voteButton('up', topic, open && votesUsed() < voteLimit, 'Add a vote to', async () => {
    adjustLocalVotes(topic.id, 1); bumped = { id: topic.id, at: Date.now() }; render();
    const res = await send('vote', { topicId: topic.id });
    if (!res.ok) { adjustLocalVotes(topic.id, -1); render(); }
  }));
  return box;
}
// "2 votes left" with a bean per vote, next to the other numbers while voting is on
function renderMyVotes(view){
  const show = canVote && isFacilitator && view.phase === 'voting' && !view.expired;
  $('myVotes').hidden = !show;
  if (!show) return;
  const left = Math.max(0, voteLimit - votesUsed());
  const tokens = $('myTokens');
  tokens.textContent = '';
  for (let i = 0; i < voteLimit; i += 1) tokens.appendChild(el('span', `token${i < left ? '' : ' used'}`));
  $('myVotesText').textContent = left === 0 ? 'You have used your votes' : `You have ${plural(left, 'vote')} left`;
}

// The facilitator can add a topic at any time. As on the participant screen, each topic leaves
// the box the moment Enter is pressed and is sent in order, so typing fast cannot lose one.
const pendingTopics = [];
let addingTopic = false;
$('addTopicForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('addTopicInput');
  const title = input.value.trim(); if (!title) return;
  input.value = '';
  pendingTopics.push(title);
  sendTopics();
});
async function sendTopics(){
  if (addingTopic) return;
  addingTopic = true;
  const input = $('addTopicInput');
  while (pendingTopics.length) {
    const title = pendingTopics[0];
    const res = await send('submit_topic', { title });
    if (res.ok) { pendingTopics.shift(); continue; }
    // No connection or no answer: keep it and send it again when the connection is back
    // (the same waiting topic sent twice is added once)
    if (res.error === 'unknown' || res.error === 'offline') break;
    // A title with nothing visible in it is refused on its own; the rest still go
    if (res.error === 'invalid_title') { pendingTopics.shift(); continue; }
    // Anything else refuses the rest too. Nothing typed is lost: the first goes back in an empty
    // box, and every other one is spelled out to copy.
    const refused = pendingTopics.splice(0);
    if (!input.value.trim()) input.value = refused.shift();
    if (refused.length) toast(`Not added: ${refused.map((t) => `"${t}"`).join(', ')}`, 'error', 10000);
    break;
  }
  addingTopic = false;
}

// ----- The guided next step -----
// Tells the server which topic this screen believed was current, so that two facilitator
// devices pressing the button together advance by one topic, not two.
const nextTopic = () => send('next_topic', { from: state.currentTopicId || null });
// Moving from voting to discussion with no votes at all is almost always a slip
async function discussTop(){
  const votes = (state.totals && state.totals.votesCast) || 0;
  if (votes === 0 && !(await CafeLean.confirm('No one has voted yet. Start discussing anyway?', { okLabel: 'Start discussing', cancelLabel: 'Keep voting' }))) return { ok: false, error: 'cancelled' };
  return nextTopic();
}

// Works out the one thing the facilitator most likely wants to do next.
function nextStep(view){
  const todo = sortTopics(inColumn('todo'));
  const doing = inColumn('doing');
  const top = todo[0];
  const votesCast = (state.totals && state.totals.votesCast) || 0;
  const voters = (state.totals && state.totals.voters) || 0;
  const addMinute = () => send('add_minute');
  // Once it is over, the useful next thing is what was said; reopening lives under More
  if (state.ended) return { hint: 'To carry on, use Reopen under More.', label: 'See the meeting summary', run: () => { location.href = `/summary/${meetingId}`; } };
  if (view.phase === 'create') {
    const count = state.topics.length;
    if (count === 0 && view.expired) return { hint: 'Time is up and there are no topics yet. Add a minute, or add one yourself.', urgent: true, label: 'Add 1 minute', run: addMinute };
    return {
      hint: view.expired ? 'Time is up for adding topics. Add a minute or move on to voting.' : (count ? `${plural(count, 'topic')} so far.` : 'Waiting for the first topic…'),
      urgent: view.expired, label: 'Start voting', disabled: count === 0, run: () => send('start_phase', { phase: 'voting' }),
    };
  }
  if (view.phase === 'voting') {
    if (!top) return { hint: 'Nothing to vote on. Add a topic, or stop voting.', label: 'Stop voting', run: () => send('end_phase') };
    return {
      hint: view.expired ? 'Voting time is up. Add a minute or start the discussion.' : `${plural(votesCast, 'vote')} from ${voters === 1 ? '1 person' : `${voters} people`} so far.`,
      urgent: view.expired, label: state.votesHidden ? 'Reveal votes and discuss the top topic' : 'Discuss the top topic', run: discussTop,
    };
  }
  if (view.phase === 'discuss') {
    // When time is up the room is asked whether to keep going; show what people say.
    const asked = view.expired && state.continueVote ? `The room says: ${CafeLean.tallyText(state.continueVote)}. ` : '';
    const prefix = view.expired ? `Time is up. ${asked}` : '';
    return top
      ? { hint: `${prefix}${prefix ? '\n' : ''}Up next: ${top.title}`, urgent: view.expired, label: 'Next topic', run: nextTopic }
      : { hint: `${prefix}${prefix ? '\n' : ''}This is the last topic.`, urgent: view.expired, label: 'Finish topic', run: nextTopic };
  }
  // No timer is running
  if (state.topics.length === 0) return { hint: 'Share the join link, then start.', label: 'Start collecting topics', run: () => send('start_phase', { phase: 'create' }) };
  if (doing.length) {
    // A discussion whose timer was stopped carries on untimed; a topic merely placed in Discussing has not started
    if (state.lastPhase === 'discuss') return { hint: `"${doing[0].title}" is being discussed without a timer.${top ? ` Up next: ${top.title}` : ''}`, label: top ? 'Next topic' : 'Finish topic', run: nextTopic };
    return { hint: `"${doing[0].title}" is in Discussing with no timer running.`, label: 'Start its timer', run: () => startDiscuss(doing[0].id) };
  }
  if (!top) return { hint: 'Every topic has been discussed.', label: 'End meeting', run: endMeeting };
  // What comes next depends on the step that just finished
  if (state.lastPhase === 'create' || !state.lastPhase) return { hint: 'Topics are in. Time to vote.', label: 'Start voting', run: () => send('start_phase', { phase: 'voting' }) };
  if (state.votesHidden) return { hint: 'Voting has stopped. Totals stay hidden until the discussion starts.', label: 'Reveal votes and discuss the top topic', run: discussTop };
  return { hint: `Up next: ${top.title}`, label: state.lastPhase === 'voting' ? 'Discuss the top topic' : 'Discuss next topic', run: state.lastPhase === 'voting' ? discussTop : nextTopic };
}
async function endMeeting(){
  const left = inColumn('todo').length;
  const current = inColumn('doing')[0];
  const parts = [left ? `${plural(left, 'topic')} will be left undiscussed.` : '', current ? `"${current.title}" will be marked partly discussed.` : ''].filter(Boolean);
  const question = parts.length ? `End the meeting? ${parts.join(' ')}` : 'End the meeting for everyone?';
  if (await CafeLean.confirm(question, { okLabel: 'End meeting', cancelLabel: 'Keep going', danger: true })) return send('end_meeting');
}

let currentStep = null;
const primary = $('primaryAction');
let stepRunning = false;
// Right after the meeting moves on, the big button (now showing the next step, in the same
// place) ignores clicks for a moment, so a double-click cannot skip a step
const SETTLE_MS = 1000;
let settledAt = 0;
let stageKey = null;
function settle(){
  settledAt = Date.now() + SETTLE_MS;
  setTimeout(render, SETTLE_MS + 20);
}
primary.onclick = async () => {
  if (!currentStep || primary.disabled || stepRunning || Date.now() < settledAt) return;
  stepRunning = true; primary.disabled = true;
  const result = await currentStep.run();
  stepRunning = false;
  if (!result || result.ok !== false) settle();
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
$('reopenMeeting').onclick = () => { closeMore(); send('reopen_meeting'); };
$('endNow').onclick = () => endMeeting();
// Reactions can be switched off for the whole meeting if they get in the way
$('reactionsToggle').onclick = async () => {
  closeMore();
  const on = !(state && state.config && state.config.reactions !== false);
  const res = await send('set_reactions', { on });
  if (res.ok) toast(on ? 'Reactions are on.' : 'Reactions are off for everyone.', 'info', 3000);
};
// Adding a minute after time ran out restarts the clock (the server does that); a manual pause stays paused.
$('addMin').onclick = () => send('add_minute');
$('pauseResume').onclick = () => send(state && state.phasePaused ? 'resume_phase' : 'pause_phase');
document.addEventListener('click', (e) => { if (!$('moreMenu').contains(e.target)) closeMore(); });

let durations = { create: 5, voting: 3, discuss: 5 };
let voteLimit = 3;

// The label stops at two lines. When that hides part of it, the full text is offered on hover
// (title) and the label can take keyboard focus, which shows it whole.
function showLabel(text){
  const el = $('phaseLabel');
  if (el.textContent !== text) el.textContent = text;
  if (document.activeElement === el) return; // unclamped while focused: measuring now would mislead
  const cut = el.scrollHeight > el.clientHeight + 1;
  if (cut) { el.setAttribute('tabindex', '0'); el.title = text; }
  else { el.removeAttribute('tabindex'); el.removeAttribute('title'); }
}
window.addEventListener('resize', () => showLabel($('phaseLabel').textContent));

function updatePhaseUI(){
  const view = timerView(state);
  let label = view.label;
  const current = state && topicById(state.currentTopicId);
  if (view.phase === 'discuss' && current) label = `Discussing: ${current.title}${view.expired ? ' (time is up)' : ''}`;
  else if (view.paused) label = view.name; // the badge says it is paused
  if (state && state.ended) label = 'Meeting ended';
  showLabel(label);
  $('phaseTime').textContent = view.clock;
  $('phaseProgressBar').style.width = `${view.percent}%`;
  if (state) CafeLean.showPhase(state, view);
  return view;
}
// The timer can run out between server messages, so the next step is re-evaluated as time passes.
let lastExpired = false;
setInterval(() => {
  const view = updatePhaseUI();
  if (view.expired !== lastExpired) render();
}, 500);

const spentText = (ms) => CafeLean.formatDuration(ms);
CafeLean.tickTimeSpent(() => state, spentText);

// The room has voted (or the vote was stopped): picking a topic by hand is fair from here on
const votingIsOver = (view) => view.phase === 'discuss' || (!view.phase && (state.lastPhase === 'voting' || state.lastPhase === 'discuss'));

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
  const status = `${$('phaseLabel').textContent}${view.paused ? ' (paused)' : ''}. Next: ${currentStep.label}`;
  if ($('liveStatus').textContent !== status) $('liveStatus').textContent = status;
  $('nextHint').textContent = currentStep.hint;
  $('nextHint').classList.toggle('urgent', !!currentStep.urgent);
  primary.textContent = currentStep.label;
  // Never look pressable while a step is in flight, or while nothing can be sent
  // A move made on another device also counts as the meeting moving on
  const stage = `${state.phase}|${state.lastPhase}|${state.currentTopicId}|${state.ended}`;
  if (stageKey !== null && stage !== stageKey && Date.now() >= settledAt) settle();
  stageKey = stage;
  primary.disabled = !!currentStep.disabled || stepRunning || CafeLean.isOffline() || Date.now() < settledAt;
  // Decisions for the topic on the table are one tap away, wherever the list is scrolled to
  const onTable = currentTopic();
  $('currentNotes').hidden = !onTable;
  if (onTable) $('currentNotes').setAttribute('aria-label', `Decisions and notes for: ${onTable.title}`);
  // Going back a step is said in so many words
  $('startCreate').textContent = state.lastPhase ? 'Collect topics again' : 'Collect topics';
  $('startVote').textContent = state.lastPhase === 'voting' || state.lastPhase === 'discuss' ? 'Vote again' : 'Start voting';
  $('reopenMeeting').hidden = !state.ended;
  $('endNow').hidden = !!state.ended;
  $('showQr').hidden = !!state.ended; // nobody left to invite
  if (state.ended && qrDialog.isOpen()) qrDialog.close();
  const reactionsOn = !(state.config && state.config.reactions === false);
  $('reactionsToggle').setAttribute('aria-checked', String(reactionsOn));
  $('reactionsState').textContent = reactionsOn ? 'On' : 'Off';

  const timerActive = !!view.phase;
  $('pauseResume').textContent = state.phasePaused && !view.expired ? 'Resume' : 'Pause';
  $('pauseResume').disabled = !timerActive || view.expired || !!state.ended;
  $('addMin').disabled = !timerActive || !!state.ended;
  $('adjustTimers').disabled = !!state.ended; // nothing left to time once it is over (Reopen brings it back)
  $('addMin').classList.toggle('nudge', !!view.expired); // time is up: this is how to keep going
  $('endPhase').disabled = !timerActive;
  $('voteLimit').textContent = voteLimit;
  // Participants on their phones; the host is counted separately ("+ you"). Nobody else: say so plainly.
  const here = (state.totals && state.totals.participants) || 0;
  $('participants').textContent = here;
  $('peopleWord').textContent = here === 1 ? 'person' : 'people';
  $('headcount').classList.toggle('alone', here === 0);
  CafeLean.showPeople($('people'), state, 6);
  renderUndo();
  renderMyVotes(view);
  $('voters').textContent = (state.totals && state.totals.voters) || 0;
  const allowance = $('adminVoteAllowance');
  if (allowance) allowance.textContent = plural(voteLimit, 'vote');

  // Cards are rebuilt on every update; remember which button had keyboard focus
  const focusedKey = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.key : null;
  for (const col of ['todo','doing','done']){
    const list = cols[col];
    list.textContent = '';
    // While people are voting the waiting list keeps its order, so a card never jumps away
    // from under the pointer between two votes (the participant screen does the same)
    const topics = sortTopics(inColumn(col), { byVotes: !(col === 'todo' && view.phase === 'voting') });
    $(`count${col[0].toUpperCase()}${col.slice(1)}`).textContent = topics.length;
    if (topics.length === 0) list.appendChild(el('div', 'empty', emptyHint(col)));
    for (const t of topics){
      const isCurrent = state.currentTopicId === t.id && col === 'doing';
      const c = el('div', `card topic ${CafeLean.noteClass(t.id)} status-${col}${isCurrent ? ' current' : ''}`);
      c.setAttribute('draggable', isFacilitator ? 'true' : 'false');
      c.addEventListener('dragstart', (e) => { if(e.dataTransfer){ e.dataTransfer.setData('text/plain', t.id); } });
      c.appendChild(el('div', 'title topic-title', t.title));
      if (t.partly) { c.classList.add('partly'); }
      const meta = el('div', 'meta topic-meta');
      meta.appendChild(el('span', 'votes', CafeLean.votesText(t)));
      const spent = CafeLean.timeSpent(state, t);
      if (col !== 'todo' && (spent >= 1000 || isCurrent)) {
        const time = el('span', 'spent');
        time.appendChild(icon('clock'));
        const text = el('span', null, spentText(spent));
        text.dataset.liveSpent = t.id;
        time.appendChild(text);
        meta.appendChild(time);
      }
      c.appendChild(meta);
      if (t.notes) c.appendChild(el('div', 'notes topic-notes', t.notes));
      // While voting is on, the host's own beans for this topic
      if (col === 'todo' && view.phase === 'voting' && canVote && isFacilitator) c.appendChild(voteBox(t, !view.expired && !CafeLean.isOffline()));
      // Buttons do everything drag-and-drop does, for phones and keyboards.
      const bar = el('div', 'btnbar topic-actions');
      // Once the meeting has ended only notes can still be written; the rest comes back with Reopen
      if (state.ended) { /* no move buttons */ }
      else if (col === 'todo') {
        // Not before the room has voted: a Discuss button on every card made it too easy to
        // skip the vote. (Dragging a card into Discussing still works for anyone who means it.)
        if (votingIsOver(view)) bar.appendChild(button('Discuss', '', () => startDiscuss(t.id), t, 'play'));
      } else if (col === 'doing') {
        const timerRunning = view.phase === 'discuss' && isCurrent && !view.expired;
        if (!timerRunning && view.phase !== 'discuss') bar.appendChild(button('Start timer', '', () => startDiscuss(t.id), t, 'play'));
        bar.appendChild(button('Done', '', () => move(t.id, 'done'), t, 'check'));
        bar.appendChild(button('Back to list', '', () => move(t.id, 'todo'), t, 'arrow-left'));
      } else {
        bar.appendChild(button('Reopen', '', () => move(t.id, 'todo'), t, 'arrow-left'));
      }
      bar.appendChild(button(t.notes ? 'Edit notes' : 'Notes', '', () => openTopicDialog(t), t, 'note'));
      // Two waiting topics that are the same thing can be folded into one
      if (col === 'todo' && !state.ended && topics.length > 1) bar.appendChild(button('Merge', '', () => openMerge(t), t, 'list'));
      if (col !== 'doing' && !state.ended) bar.appendChild(button('Delete', 'btn-danger', () => del(t), t, 'trash'));
      c.appendChild(bar);
      list.appendChild(c);
    }
  }
  if (focusedKey) {
    const again = Array.from(document.querySelectorAll('.columns [data-key]')).find((b) => b.dataset.key === focusedKey);
    // Spending the last vote disables the + that was pressed: focus moves to its − rather than nowhere
    const fallback = again && again.disabled ? again.parentElement.querySelector('.vote-arrow:not(:disabled)') : null;
    if (again && !again.disabled) again.focus(); else if (fallback) fallback.focus();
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

// ----- Dialogs (markup is in admin.html) -----
const timersDialog = CafeLean.dialog($('timersOverlay'));
const helpDialog = CafeLean.dialog($('helpOverlay'));
function preloadTimersModal(){
  if (timersDialog.isOpen()) return; // do not overwrite what the facilitator is typing
  $('mName').value = (state && state.name) || '';
  $('mDurCreate').value = durations.create;
  $('mDurVote').value = durations.voting;
  $('mDurDiscuss').value = durations.discuss;
  $('mVoteLimit').value = voteLimit;
  $('mHideVotes').checked = !!(state && state.config && state.config.hideVotes);
}
function openTimersModal(){ preloadTimersModal(); timersDialog.open($('mName')); }
$('mCancel').onclick = () => timersDialog.close();
$('mSave').onclick = async () => {
  const c = Number($('mDurCreate').value)||durations.create;
  const v = Number($('mDurVote').value)||durations.voting;
  const s = Number($('mDurDiscuss').value)||durations.discuss;
  const votesVal = Number($('mVoteLimit').value);
  const hide = $('mHideVotes').checked;
  const name = $('mName').value.trim();
  timersDialog.close(true);
  const res = await send('set_durations', { create: c, voting: v, discuss: s });
  if (!res.ok) return;
  if (Number.isFinite(votesVal) && votesVal >= 1 && votesVal !== voteLimit) await send('set_vote_limit', { maxVotes: votesVal });
  if (hide !== !!(state && state.config && state.config.hideVotes)) await send('set_options', { hideVotes: hide });
  if (name !== ((state && state.name) || '')) await send('set_options', { name });
  toast('Settings saved', 'success');
};

// The topic on the table: the one being discussed, with or without a timer
const currentTopic = () => (state && !state.ended ? (topicById(state.currentTopicId) || inColumn('doing')[0] || null) : null);
$('currentNotes').onclick = () => { const topic = currentTopic(); if (topic) openTopicDialog(topic); };

// Wording and notes for one topic. What is typed is saved as it is typed (after a short pause)
// and again whenever the dialog closes, however it closes: nothing typed here can be lost to
// Escape or a stray click outside.
let dialogTopic = null;
let saved = { title: '', notes: '' }; // what the server has, as far as this dialog knows
let saveTimer = null;
let saving = Promise.resolve();
// Edits the server has not accepted yet (no connection, say), by topic id. They are kept, shown
// again if the dialog is reopened, and sent again when the connection is back.
const unsavedNotes = new Map();
function setStatus(text){ $('tStatus').textContent = text; }
// Sends one topic's wording and notes; resolves to null when both are saved, else the error
async function pushNotes(topicId, { title, notes }, have){
  if (title && title !== have.title) {
    const res = await send('edit_topic', { topicId, title });
    if (!res.ok) return res.error || 'unknown';
    have.title = title;
  }
  if (notes.trim() !== have.notes) {
    const res = await send('set_notes', { topicId, notes });
    if (!res.ok) return res.error || 'unknown';
    have.notes = notes.trim();
  }
  return null;
}
function keepUnsaved(topic, draft, error){
  // A topic deleted meanwhile has nowhere to save to; anything else is tried again later
  if (error === 'unknown_topic') { unsavedNotes.delete(topic.id); return; }
  unsavedNotes.set(topic.id, draft);
  if (dialogTopic === topic) setStatus('Not saved yet. It will be saved when the connection is back.');
  else toast(`Notes for "${draft.title || topic.title}" are not saved yet. They will be saved when the connection is back.`, 'error', 8000);
}
async function resendNotes(){
  for (const [topicId, draft] of Array.from(unsavedNotes)) {
    const topic = topicById(topicId);
    if (!topic) { unsavedNotes.delete(topicId); continue; }
    const error = await pushNotes(topicId, draft, { title: topic.title, notes: topic.notes || '' });
    if (!error) { unsavedNotes.delete(topicId); toast(`Notes for "${draft.title || topic.title}" saved`, 'success', 2500); }
    else if (error === 'unknown_topic') unsavedNotes.delete(topicId);
    else break; // still no connection: wait for the next reconnect
  }
}
function saveDraft(){
  clearTimeout(saveTimer);
  const topic = dialogTopic; if (!topic) return saving;
  const draft = { title: $('tTitle').value.trim(), notes: $('tNotes').value };
  const work = async () => {
    // An emptied wording is not saved: the topic keeps the words it had
    const error = await pushNotes(topic.id, draft, saved);
    if (error) return keepUnsaved(topic, draft, error);
    unsavedNotes.delete(topic.id);
    if (dialogTopic === topic) setStatus(draft.title ? 'Saved' : 'The wording cannot be empty');
  };
  saving = saving.then(work, work);
  return saving;
}
const topicDialog = CafeLean.dialog($('topicOverlay'), {
  onClose: () => { saveDraft(); dialogTopic = null; },
});
function openTopicDialog(topic){
  dialogTopic = topic;
  saved = { title: topic.title, notes: topic.notes || '' };
  // What was typed but never reached the server comes back, not the older saved text
  const draft = unsavedNotes.get(topic.id);
  $('tTitle').value = draft && draft.title ? draft.title : topic.title;
  $('tNotes').value = draft ? draft.notes : (topic.notes || '');
  setStatus(draft ? 'Not saved yet. It will be saved when the connection is back.' : '');
  topicDialog.open($('tNotes'));
}
for (const field of [$('tTitle'), $('tNotes')]) {
  field.addEventListener('input', () => { setStatus('Saving…'); clearTimeout(saveTimer); saveTimer = setTimeout(saveDraft, 700); });
}
$('topicForm').addEventListener('submit', (e) => { e.preventDefault(); topicDialog.close(true); });
// If the topic is deleted from another device while its dialog is open, say so and close
function checkTopicDialog(){
  if (dialogTopic && !topicById(dialogTopic.id)) {
    clearTimeout(saveTimer);
    dialogTopic = null;
    topicDialog.close(true);
    toast('That topic was deleted on another device.', 'error', 5000);
  }
}

// ----- Merging two topics -----
const mergeDialog = CafeLean.dialog($('mergeOverlay'));
let mergeSource = null;
function openMerge(topic){
  mergeSource = topic;
  $('mergeSource').textContent = `Merge "${topic.title}" into:`;
  const list = $('mergeTargets');
  list.textContent = '';
  const others = sortTopics(inColumn('todo')).filter((t) => t.id !== topic.id);
  // The most likely match first
  others.sort((a, b) => Number(CafeLean.similarTitles(b.title, topic.title)) - Number(CafeLean.similarTitles(a.title, topic.title)));
  others.forEach((t, i) => {
    const row = el('label', 'check merge-option');
    const radio = el('input'); radio.type = 'radio'; radio.name = 'mergeTarget'; radio.value = t.id; radio.checked = i === 0;
    radio.addEventListener('change', () => { $('mergeName').value = t.title; });
    row.appendChild(radio);
    row.appendChild(el('span', null, t.title));
    list.appendChild(row);
  });
  $('mergeName').value = others[0] ? others[0].title : '';
  mergeDialog.open(list.querySelector('input'));
}
$('mergeCancel').onclick = () => mergeDialog.close();
$('mergeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const chosen = $('mergeTargets').querySelector('input:checked');
  if (!mergeSource || !chosen) return;
  const res = await send('merge_topics', { sourceId: mergeSource.id, targetId: chosen.value, title: $('mergeName').value.trim() });
  if (res.ok) { mergeDialog.close(true); toast('Topics merged', 'success', 2200); }
});

const qrDialog = CafeLean.dialog($('qrOverlay'));
$('showQr').onclick = () => {
  CafeLean.showQr($('joinQr'), joinUrl, 'QR code to join this meeting');
  $('joinUrlBig').textContent = CafeLean.shortUrl(joinUrl);
  $('joinCodeBig').textContent = meetingId;
  qrDialog.open($('qrClose'));
};
$('qrClose').onclick = () => qrDialog.close();

$('helpBtn').onclick = () => helpDialog.open($('hClose'));
$('hClose').onclick = () => helpDialog.close();

// (Help is behind the ? button. It no longer opens by itself: the big button says what to do.)

// ----- Undo -----
// For a few seconds after the meeting moves on (however it was moved), the host can take it back.
let undoTimer = null;
function renderUndo(){
  const undo = state && state.undo;
  const left = undo ? undo.until - CafeLean.now() : 0;
  const show = isFacilitator && left > 0;
  $('undoStep').hidden = !show;
  clearTimeout(undoTimer);
  if (!show) return;
  $('undoLabel').textContent = `Undo: ${undo.label}`;
  undoTimer = setTimeout(renderUndo, Math.min(left, 10_000) + 50);
}
$('undoStep').onclick = async () => {
  $('undoStep').hidden = true;
  const res = await send('undo_step');
  if (res.ok) toast(`Undone: ${res.label}`, 'success', 2500);
};

// Keyboard shortcuts. They act only when nothing else has the keyboard's attention, and only
// on a second press within a moment, so one stray key never moves the meeting on.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    // Closing the menu must not leave keyboard focus on an item that is no longer shown
    if ($('moreMenu').open) { closeMore(); $('moreMenu').querySelector('summary').focus(); }
    return;
  }
  const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
  if (!state || !isFacilitator || CafeLean.anyDialogOpen() || $('moreMenu').open) return;
  const key = e.key.toLowerCase() === '=' ? '+' : e.key.toLowerCase();
  const actions = {
    p: { what: state.phasePaused ? 'resume' : 'pause', can: () => state.phase && !timerView(state).expired, run: () => send(state.phasePaused ? 'resume_phase' : 'pause_phase') },
    '+': { what: 'add a minute', can: () => !!state.phase, run: () => send('add_minute') },
    n: { what: currentStep ? `"${currentStep.label}"` : 'go on', can: () => !!currentStep && !primary.disabled, run: () => primary.click() },
  };
  const action = actions[key];
  if (!action || !action.can()) return;
  const now = Date.now();
  if (armedKey === key && now - armedAt < 1500) {
    armedKey = null;
    action.run();
  } else {
    armedKey = key; armedAt = now;
    toast(`Press ${key.toUpperCase()} again to ${action.what}`, 'info', 1500);
  }
});
let armedKey = null;
let armedAt = 0;
