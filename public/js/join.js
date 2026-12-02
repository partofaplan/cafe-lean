const { meetingId, timerView, sortTopics, plural, el, icon } = CafeLean;
const $ = (id) => document.getElementById(id);
$('code').textContent = meetingId;
$('summaryLink').href = `/summary/${meetingId}`;

// Who you are comes from a cookie the server set when this page loaded. If the server
// cannot see it (cookies were cleared mid-meeting), reload once to get a new one.
let canTakePart = false;
const socket = CafeLean.connect({
  role: 'participant',
  // Buttons are switched off while there is no connection, and back on when it returns
  // Buttons are switched off while there is no connection; topics waiting to be sent go when it returns
  // (a moment later, so the page has re-joined the meeting first)
  onStatus: (online) => { render(); if (online && pending.length) setTimeout(sendPending, 0); },
  onJoined: (res) => {
    if (!res.ok) return;
    canTakePart = res.role === 'participant';
    render();
    if (canTakePart) { try { sessionStorage.removeItem('rejoinTried'); } catch {} return; }
    let tried = false;
    try { tried = sessionStorage.getItem('rejoinTried') === '1'; sessionStorage.setItem('rejoinTried', '1'); } catch { tried = true; }
    if (!tried) location.reload();
    else toast('Allow cookies for this site to add topics and vote.', 'error', 8000);
  },
});

const topicInput = $('topicInput');
const submitBtn = $('submitBtn');
const createCard = $('createCard');
const phaseBanner = $('phaseBanner');
const progressBar = $('phaseProgressBar');

let state = null;
let maxVotes = 3;
let voted = new Map(); // topicId -> how many of my votes are on it
let myTopics = new Set(); // ids of topics I added
let editingId = null; // my topic being reworded, if any
let editDraft = null; // what has been typed so far, kept across redraws
let continueChoice = null; // my answer to "keep going?" when a discussion's time is up
let me = null; // my nickname and colour in this meeting
let seenTopics = null; // ids already drawn, so only new arrivals pop in
const arrivedAt = new Map(); // topic id -> when it first appeared here
let bumped = null; // the topic whose bean count just changed, and when
// The list is rebuilt on every update, often twice within a few milliseconds (my own change,
// then the server's echo). A short animation is therefore picked up where it had got to.
function animate(node, className, startedAt, lengthMs){
  const elapsed = Date.now() - startedAt;
  if (elapsed >= lengthMs) return;
  node.classList.add(className);
  node.style.animationDelay = `-${elapsed}ms`;
}

// ----- Adding a topic -----
// Each topic is taken from the box the moment Enter is pressed and queued, so typing the next
// one straight away is safe. Topics are sent one at a time, in order. If the server refuses one,
// its text goes back in the box (when the box is free) with the reason underneath.
const pending = [];
let sending = false;
function showTopicError(message){
  $('topicError').textContent = message || '';
  if (message) topicInput.setAttribute('aria-invalid', 'true'); else topicInput.removeAttribute('aria-invalid');
}
// A topic much like one already on the list is checked with the person first
function hideDuplicate(){ $('dupPrompt').hidden = true; }
function submitTopic({ anyway = false } = {}){
  const title = topicInput.value.trim();
  if (!title) { topicInput.focus(); return; }
  if (!state || state.phase !== 'create') { showTopicError('Topics can only be added while topics are being collected.'); return; }
  const similar = !anyway && [...state.topics.map((t) => t.title), ...pending].find((existing) => CafeLean.similarTitles(existing, title));
  if (similar) {
    $('dupText').textContent = `A similar topic already exists: "${similar}". Add anyway?`;
    $('dupPrompt').hidden = false;
    $('dupAdd').focus();
    return;
  }
  hideDuplicate();
  topicInput.value = '';
  showTopicError('');
  pending.push(title);
  sendPending();
  topicInput.focus();
}
async function sendPending(){
  if (sending) return;
  sending = true;
  while (pending.length) {
    const title = pending[0];
    const res = await CafeLean.request(socket, 'submit_topic', { title });
    if (res.ok) { pending.shift(); showTopicError(''); revealTopic(res.topicId); toast('Topic added', 'success', 1800); continue; }
    if (res.error === 'unknown' || res.error === 'offline') {
      // No connection, or no answer (it may or may not have arrived): keep it queued and send it
      // again once the connection is back. Sending the same waiting topic twice adds it once.
      showTopicError('Not sent yet. It will be added when the connection is back.');
      break;
    }
    // A title with nothing visible in it is refused on its own; the rest still go
    if (res.error === 'invalid_title') { pending.shift(); showTopicError(errorText(res.error)); continue; }
    // Anything else (time is up, a limit) refuses the rest too. Nothing typed is lost: the first
    // goes back in an empty box, and every other one is spelled out under it to copy.
    const refused = pending.splice(0);
    if (!topicInput.value.trim()) topicInput.value = refused.shift();
    const lost = refused.length ? ` Not added: ${refused.map((t) => `"${t}"`).join(', ')}` : '';
    showTopicError(`${errorText(res.error)}${lost}`);
    break;
  }
  sending = false;
}
$('createForm').addEventListener('submit', (e) => { e.preventDefault(); submitTopic(); });
topicInput.addEventListener('input', () => { if ($('topicError').textContent) showTopicError(''); hideDuplicate(); });
$('dupAdd').onclick = () => submitTopic({ anyway: true });
$('dupCancel').onclick = () => { hideDuplicate(); topicInput.focus(); topicInput.select(); };
// A topic I just added is brought into view (centred, so the confirmation message at the bottom
// of the screen does not sit on it). Usually it is already drawn when the server's answer
// arrives; if not, the next redraw does it, but only straight away: a later, unrelated redraw
// must never yank the page while someone is typing.
let showTopic = null;
function revealTopic(topicId){
  if (!topicId) return;
  const added = Array.from($('list').children).find((node) => node.dataset.topic === topicId);
  if (added) { added.scrollIntoView({ block: 'center', behavior: Fun.reduced() ? 'auto' : 'smooth' }); showTopic = null; }
  else showTopic = { id: topicId, until: Date.now() + 1500 };
}

// ----- Votes -----
function adjustLocalVotes(topicId, delta){
  const next = Math.max(0, (voted.get(topicId) || 0) + delta);
  if (next === 0) voted.delete(topicId); else voted.set(topicId, next);
}
const votesUsed = () => { let total = 0; voted.forEach((n) => { total += n; }); return total; };

// "2 votes left" with one token per vote: filled while it can still be spent
function refreshRemaining(view){
  const left = Math.max(0, maxVotes - votesUsed());
  $('remaining').textContent = left;
  $('remainingWord').textContent = left === 1 ? 'vote' : 'votes';
  // Out of votes: say how to move one instead of leaving a row of greyed-out buttons unexplained
  $('votesLeftText').hidden = left === 0;
  $('votesHint').hidden = left !== 0;
  $('voteAllowance').textContent = plural(maxVotes, 'vote');
  const tokens = $('voteTokens');
  tokens.textContent = '';
  for (let i = 0; i < maxVotes; i += 1) tokens.appendChild(el('span', `token${i < left ? '' : ' used'}`));
  $('votesLeft').hidden = !(state && state.phase === 'voting' && canTakePart && !(view && view.expired));
}

// ----- What is happening, in plain words -----
function bannerText(view){
  if (state.ended) return 'The meeting has ended. Thank you for taking part!';
  // (said first, so it is also what a screen reader hears)
  if (view.paused) return `Paused by the host. ${activeText(view)}`;
  return activeText(view);
}
function activeText(view){
  if (!view.phase) {
    return state.topics.length === 0
      ? 'You are in. Waiting for the host to start.'
      : 'Waiting for the host to start the next step.';
  }
  if (view.phase === 'create') return view.expired ? 'Time is up for adding topics. Waiting for the host.' : 'Add the topics you want to talk about.';
  if (view.phase === 'voting') return view.expired ? 'Voting time is up. Waiting for the host.' : `Vote for the topics you care about.${state.votesHidden ? ' Totals are hidden until voting ends.' : ''}`;
  const current = state.topics.find((t) => t.id === state.currentTopicId);
  const subject = current ? `Discussing: ${current.title}` : 'Discussing';
  // The question itself is in a card just below; say so here, where screen readers listen
  if (!view.expired) return subject;
  // (the topic is named in the question itself, so the bubble stays short enough to read whole)
  return continueChoice ? 'Thanks!' : 'Time is up!';
}

function updatePhaseUI(){
  if (!state) return null;
  const view = timerView(state);
  $('phaseLabel').textContent = state.ended ? 'Meeting ended' : view.label;
  $('phaseTime').textContent = view.clock;
  progressBar.style.width = `${view.percent}%`;
  CafeLean.showPhase(state, view);
  // The form is offered only while topics can really be added
  createCard.hidden = !(view.phase === 'create' && !view.expired && canTakePart);
  submitBtn.disabled = CafeLean.isOffline();
  const text = bannerText(view);
  if (phaseBanner.textContent !== text) phaseBanner.textContent = text; // only changes are announced
  $('summaryLink').hidden = !state.ended;
  // Reactions are for the conversation: offered while a topic is being discussed
  const reacting = view.phase === 'discuss' && !view.expired && canTakePart && !state.ended && !(state.config && state.config.reactions === false);
  if (reacting && $('reactBar').hidden) explainReactions();
  $('reactBar').hidden = !reacting;
  return view;
}
let lastExpired = false;
setInterval(() => {
  const view = updatePhaseUI();
  if (view && view.expired !== lastExpired) { lastExpired = view.expired; render(); }
}, 500);

const STATUS_NAMES = { todo: 'To discuss', doing: 'Discussing now', done: 'Done' };

function voteButton(direction, topic, { enabled, selected, label, title, onPress }){
  const button = el('button', `vote-arrow ${direction}${selected ? ' selected' : ''}`);
  button.type = 'button';
  button.appendChild(icon(direction === 'up' ? 'plus' : 'minus'));
  button.setAttribute('aria-label', `${label}: ${topic.title}`);
  button.dataset.voteKey = `${direction}:${topic.id}`;
  button.disabled = !enabled;
  button.title = title;
  button.onclick = onPress;
  return button;
}

function render(){
  if (!state) return;
  // Do not redraw the list under someone typing a new wording; it is redrawn when they finish.
  const editInput = $('editInput');
  const typing = editInput && document.activeElement === editInput && state.topics.some((t) => t.id === editingId) && state.phase === 'create';
  if (typing) { refreshRemaining(updatePhaseUI()); return; }
  const configuredMax = state.config && state.config.maxVotesPerParticipant;
  if (typeof configuredMax === 'number' && configuredMax >= 1) maxVotes = configuredMax;
  const view = updatePhaseUI();
  lastExpired = view.expired;
  // Voting is open while the voting timer has time left (a paused clock still counts)
  const online = !CafeLean.isOffline();
  const voting = state.phase === 'voting' && !view.expired && canTakePart && online;
  // The arrows only make sense once there is, or has been, something to vote on
  const showVotes = state.phase === 'voting' || state.totals.votesCast > 0 || state.topics.some((t) => t.column !== 'todo');
  const focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.voteKey : null;
  const list = $('list'); list.textContent = '';
  $('topicCount').textContent = state.topics.length;
  // While people are voting the list keeps its order, so a topic never jumps away under a finger.
  const items = sortTopics(state.topics, { byVotes: state.phase !== 'voting' && state.phase !== 'create' });
  // Before anything has started there is no list yet: the heading and its zero would only be noise
  const waitingToStart = items.length === 0 && !state.phase && !state.lastPhase && !state.ended;
  $('topicCount').parentElement.hidden = waitingToStart;
  if (items.length === 0){
    // Before anything has started, show what is coming instead of an empty list
    if (waitingToStart) list.appendChild(howItWorks());
    else list.appendChild(el('div', 'empty', state.phase === 'create' ? 'Be the first to add one!' : 'No topics yet.'));
  }
  for (const t of items){
    const col = t.column || 'todo';
    const yourCount = voted.get(t.id) || 0;
    if (seenTopics && !seenTopics.has(t.id) && !arrivedAt.has(t.id)) arrivedAt.set(t.id, Date.now());
    const div = el('div', `item topic ${CafeLean.noteClass(t.id)} status-${col}${yourCount > 0 ? ' has-your-vote' : ''}`);
    if (arrivedAt.has(t.id)) animate(div, 'is-new', arrivedAt.get(t.id), 450);
    div.dataset.topic = t.id;
    const left = el('div', 'item-main topic-main'); div.appendChild(left);
    const mine = myTopics.has(t.id);
    const canChange = mine && state.phase === 'create' && !view.expired && canTakePart && online;
    if (editingId === t.id && canChange) left.appendChild(editForm(t));
    else left.appendChild(el('div', 'item-title topic-title', t.title));

    const meta = el('div', 'item-status topic-meta');
    // "To discuss" on every card says nothing; the status is shown once it differs
    if (t.partly) meta.appendChild(el('span', 'status-pill pill partly', 'Partly discussed'));
    else if (col !== 'todo') meta.appendChild(el('span', `status-pill pill ${col}`, STATUS_NAMES[col]));
    if (mine) meta.appendChild(el('span', 'status-pill pill yours', 'You added this'));
    if (canChange && editingId !== t.id) {
      const edit = el('button', 'link-btn', 'Edit'); edit.type = 'button';
      edit.setAttribute('aria-label', `Edit your topic: ${t.title}`);
      edit.onclick = () => { editingId = t.id; editDraft = t.title; render(); const input = $('editInput'); if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); } }; // cursor at the end: fixing a typo should not mean retyping
      const remove = el('button', 'link-btn', 'Delete'); remove.type = 'button';
      remove.setAttribute('aria-label', `Delete your topic: ${t.title}`);
      remove.onclick = async () => { if (await CafeLean.confirm(`Delete your topic "${t.title}"?`, { okLabel: 'Delete', danger: true })) await CafeLean.send(socket, 'delete_topic', { topicId: t.id }); };
      meta.appendChild(edit); meta.appendChild(remove);
    }
    if (t.notes) left.appendChild(el('div', 'item-notes topic-notes', t.notes));
    // One row under the title. Left: what the room thinks (the total). Right: what I can
    // change (my own votes on this topic), so the number between − and + is unmistakably mine.
    const foot = el('div', 'topic-foot');
    const votingStep = state.phase === 'voting';
    if (showVotes) {
      const hidden = t.votes === null || t.votes === undefined;
      const totalPill = el('span', 'pill total');
      const total = el('span', 'vote-total', hidden ? '?' : String(t.votes));
      totalPill.appendChild(total);
      totalPill.append(hidden ? ' votes (hidden for now)' : (t.votes === 1 ? ' vote in total' : ' votes in total'));
      if (hidden) totalPill.title = 'Totals are hidden until voting ends';
      meta.prepend(totalPill);
    }
    // After voting, my own votes are a label; during voting they are the number in the control
    if (yourCount > 0 && !votingStep) meta.appendChild(el('span', 'your-votes pill yours', `Your votes: ${yourCount}`));
    foot.appendChild(meta);

    if (showVotes && votingStep) {
      const box = el('div', 'vote-info vote-box');
      box.appendChild(el('span', 'vote-caption', 'Your votes'));
      const open = voting && col === 'todo';
      const canAdd = open && votesUsed() < maxVotes;
      // Votes can only be taken back while voting is open; afterwards they are final.
      const canRemove = voting && yourCount > 0;
      box.appendChild(voteButton('down', t, {
        enabled: canRemove, selected: false, label: 'Take back a vote from',
        title: canRemove ? 'Take back one of your votes from this topic' : 'You have no votes on this topic',
        onPress: async () => {
          adjustLocalVotes(t.id, -1); render();
          const res = await CafeLean.send(socket, 'unvote', { topicId: t.id });
          if (!res.ok) { adjustLocalVotes(t.id, 1); render(); }
        },
      }));
      // The number is what this person gave the topic; screen readers get the words with it
      const bean = el('span', `your-votes${yourCount === 0 ? ' none' : ''}`, String(yourCount));
      if (bumped && bumped.id === t.id) animate(bean, 'bump', bumped.at, 350);
      box.appendChild(bean);
      box.appendChild(el('span', 'sr-only', yourCount === 1 ? ' vote from you' : ' votes from you'));
      box.appendChild(voteButton('up', t, {
        enabled: canAdd, selected: yourCount > 0, label: 'Add a vote to',
        title: canAdd ? 'Add a vote to this topic' : (!voting ? 'Voting is not open' : (col !== 'todo' ? 'This topic is no longer open for votes' : 'You have used all your votes. Take one back from another topic first.')),
        onPress: async () => {
          adjustLocalVotes(t.id, 1); bumped = { id: t.id, at: Date.now() }; render();
          const res = await CafeLean.send(socket, 'vote', { topicId: t.id });
          if (!res.ok) { adjustLocalVotes(t.id, -1); render(); }
        },
      }));
      foot.appendChild(box);
    }
    if (foot.textContent || foot.querySelector('button')) div.appendChild(foot);
    list.appendChild(div);
  }
  seenTopics = new Set(state.topics.map((t) => t.id));
  if (showTopic) { const wanted = showTopic; showTopic = null; if (Date.now() < wanted.until) revealTopic(wanted.id); }
  renderPeople();
  refreshRemaining(view);
  renderContinue();
  // Re-drawing the list must not throw keyboard users back to the top of the page
  if (focused) {
    const again = Array.from(list.querySelectorAll('[data-vote-key]')).find((b) => b.dataset.voteKey === focused);
    // Spending the last vote disables the + that was pressed: focus moves to its − rather than nowhere
    const fallback = again && again.disabled ? again.parentElement.querySelector('.vote-arrow:not(:disabled)') : null;
    if (again && !again.disabled) again.focus(); else if (fallback) fallback.focus();
  }
}

// The three steps as pictures (the same rows as the ? help)
function howItWorks(){
  const steps = el('ol', 'mini-steps');
  const row = (picture, strong, rest) => {
    const item = el('li');
    item.appendChild(picture);
    const text = el('span');
    text.appendChild(el('strong', null, strong));
    if (rest) text.append(rest);
    item.appendChild(text);
    steps.appendChild(item);
  };
  const emoji = (char) => { const node = el('span', 'emoji', char); node.setAttribute('aria-hidden', 'true'); return node; };
  const beans = el('span', 'emoji beans'); beans.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 3; i += 1) beans.appendChild(el('span', 'token'));
  row(emoji('💡'), 'Add topics');
  row(beans, 'Vote:', ` you get ${plural(maxVotes, 'vote')}`);
  row(emoji('💬'), 'Discuss', ' the winners, on a timer');
  return steps;
}

// Who is here, and what I am called
function renderPeople(){
  const total = (state.totals && state.totals.participants) || 0;
  $('peopleStrip').hidden = !me;
  const chip = $('youChip');
  const key = me ? `${me.name}:${me.hue}` : '';
  if (chip.dataset.key !== key) {
    chip.dataset.key = key;
    chip.textContent = '';
    if (me) {
      const face = Fun.face(me);
      face.setAttribute('aria-hidden', 'true');
      chip.appendChild(face);
      const text = el('span', 'you-text', 'You are ');
      text.appendChild(el('strong', null, me.name));
      chip.appendChild(text);
      chip.appendChild(el('span', 'sr-only', '. Change your name'));
      chip.appendChild(icon('edit'));
    }
  }
  // Everyone else (my own face is already on the left)
  const others = $('people');
  const mine = me ? (state.people || []).findIndex((p) => p.name === me.name && p.hue === me.hue) : -1;
  const rest = (state.people || []).filter((p, index) => index !== mine);
  const peopleKey = `${total}:${JSON.stringify(rest)}`;
  if (others.dataset.key !== peopleKey) {
    others.dataset.key = peopleKey;
    others.textContent = '';
    if (total > 1) {
      // (no names yet in a very small room: then it is only the count)
      if (rest.length) others.appendChild(Fun.faces(rest, rest.length, 4));
      others.appendChild(el('span', 'muted', `${total} here`));
    }
  }
}

// Changing my name: my own, or back to a nickname
const nameDialog = CafeLean.dialog($('nameOverlay'));
$('youChip').onclick = () => {
  $('nameInput').value = me && me.custom ? me.name : '';
  nameDialog.open($('nameInput'));
};
async function saveName(name){
  const res = await CafeLean.send(socket, 'set_name', { name });
  if (!res.ok) return;
  nameDialog.close(true);
  toast(name ? `Nice to meet you, ${res.name}!` : `You are ${res.name} again.`, 'success', 2600);
}
$('nameForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('nameInput').value.trim();
  if (name) return saveName(name);
  toast('Type a name, or use a fun nickname.', 'info', 3000);
  $('nameInput').focus();
});
$('nameReset').onclick = () => saveName('');

// The first time the reactions appear, say what they are and who sees them
function explainReactions(){
  try { if (sessionStorage.getItem('reactionsExplained')) return; sessionStorage.setItem('reactionsExplained', '1'); } catch { /* say it anyway */ }
  toast('Tap to react. Everyone sees it, nobody sees who sent it.', 'info', 5000);
}
for (const button of document.querySelectorAll('#reactBar .react')) {
  // One reaction every third of a second is all the server takes; show that instead of dropping taps silently
  button.onclick = () => {
    CafeLean.react(socket, button.dataset.react);
    const all = document.querySelectorAll('#reactBar .react');
    for (const other of all) other.disabled = true;
    setTimeout(() => { for (const other of all) other.disabled = false; }, 320);
  };
}

// Inline form for rewording one of my own topics
function editForm(topic){
  const form = el('form', 'edit-form inline-form');
  const input = el('input'); input.type = 'text'; input.id = 'editInput'; input.maxLength = 200;
  // The list is redrawn whenever the meeting changes; what was typed must survive that
  input.value = editDraft === null ? topic.title : editDraft;
  input.addEventListener('input', () => { editDraft = input.value; });
  input.setAttribute('aria-label', 'Reword your topic');
  const save = el('button', 'btn btn-sm btn-primary', 'Save'); save.type = 'submit';
  const cancel = el('button', 'btn btn-sm', 'Cancel'); cancel.type = 'button';
  cancel.onclick = () => { editingId = null; editDraft = null; render(); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const title = input.value.trim();
    if (!title || title === topic.title) { editingId = null; editDraft = null; render(); return; }
    const res = await CafeLean.send(socket, 'edit_topic', { topicId: topic.id, title });
    if (res.ok) { editingId = null; editDraft = null; render(); toast('Topic updated', 'success', 1800); }
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') cancel.onclick(); });
  form.appendChild(input); form.appendChild(save); form.appendChild(cancel);
  return form;
}

// The "keep going or move on?" question, shown while a discussion's time is up
const continueCard = $('continueCard');
const reducedMotion = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
let questionOpen = false;
let askedAbout = null; // the topic the open question is about
function renderContinue(){
  const open = !!(state && state.continueVote) && canTakePart;
  continueCard.hidden = !open;
  // A new question: bring it into view for someone scrolled down the list
  if (open && !questionOpen) { continueCard.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' }); askedAbout = state.currentTopicId; }
  // The question has closed: if the same topic is still going, the host chose to continue
  if (!open && questionOpen && state && state.phase === 'discuss' && state.currentTopicId === askedAbout && !state.phasePaused) {
    toast('The host is giving this topic more time.', 'info', 4000);
  }
  questionOpen = open;
  if (!open) return;
  const current = state.topics.find((t) => t.id === state.currentTopicId);
  $('continueTitle').textContent = current ? `Keep discussing "${current.title}"?` : 'Keep discussing this topic?';
  for (const button of continueCard.querySelectorAll('.choice')) {
    button.setAttribute('aria-pressed', String(button.dataset.choice === continueChoice));
  }
  $('continueNote').textContent = continueChoice
    ? `So far: ${CafeLean.tallyText(state.continueVote)}`
    : 'The host decides.';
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
socket.on('your_votes', ({ topicCounts, max, continueChoice: choice, myTopicIds, you }) => {
  continueChoice = choice || null;
  if (you && typeof you.name === 'string') me = you;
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

// ----- Help -----
// Opened from the ? button. It is not shown automatically: people arriving mid-meeting
// dismissed it unread, and the status line already says what to do at each step.
const helpDialog = CafeLean.dialog($('helpOverlay')); // keeps Tab inside, closes on Escape, returns focus
$('helpBtn').onclick = () => helpDialog.open($('hClose'));
$('hClose').onclick = () => helpDialog.close();
