const { meetingId, timerView, sortTopics } = CafeLean;
document.getElementById('code').textContent = meetingId;
const socket = CafeLean.connect({ role: 'viewer' });

// How to join, with a QR code people can scan from their seats
CafeLean.showQr(document.getElementById('joinQr'), CafeLean.joinUrl, 'QR code to join this meeting');
document.getElementById('joinUrl').textContent = CafeLean.shortUrl(CafeLean.joinUrl);
document.getElementById('joinCode').textContent = meetingId;
// A board opened as "localhost" would show people an address their phones cannot reach
document.getElementById('joinLocal').hidden = !CafeLean.localOnly;
document.getElementById('summaryLink').href = `/summary/${meetingId}`;
document.getElementById('heroSummary').href = `/summary/${meetingId}`;

const { el } = CafeLean;
Fun.soundToggle(document.getElementById('soundToggle'));

let state = null;
let lastPhaseShown = null;
let drawnOnce = false; // a board opened mid-discussion has nothing to reveal
let lastTopicShown = null;
const progressBar = document.getElementById('phaseProgressBar');
function updatePhase(){
  const view = timerView(state);
  // (a pause is shown by its badge, so the label does not repeat it)
  document.getElementById('phaseLabel').textContent = state && state.ended ? 'Meeting ended' : (view.paused ? view.name : view.label);
  document.getElementById('phaseTime').textContent = view.clock;
  progressBar.style.width = `${view.percent}%`;
  if (state) CafeLean.showPhase(state, view);
}
setInterval(updatePhase, 500);

const spentText = (ms) => CafeLean.formatDuration(ms);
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
  // More waiting topics than fit one column at reading size: switch to the denser layout
  document.body.classList.toggle('crowded', state.topics.filter((t) => (t.column || 'todo') === 'todo').length > 7);
  const cols = { todo: document.getElementById('todo'), doing: document.getElementById('doing'), done: document.getElementById('done') };
  // Where every card is before the redraw, so cards that change place can glide there
  const before = new Map(Array.from(document.querySelectorAll('.columns .card[data-topic]')).map((card) => [card.dataset.topic, card.getBoundingClientRect()]));
  for (const k of Object.keys(cols)) cols[k].innerHTML = '';
  const byCol = { todo: [], doing: [], done: [] };
  for (const t of state.topics) (byCol[t.column] || byCol.todo).push(t);
  for (const col of ['todo','doing','done']){
    document.getElementById(`count${col[0].toUpperCase()}${col.slice(1)}`).textContent = byCol[col].length;
    if (byCol[col].length === 0) cols[col].appendChild(el('div', 'empty', emptyHint(col)));
    for (const t of sortTopics(byCol[col])){
      const c = el('div', `card topic ${CafeLean.noteClass(t.id)} status-${col}${state.currentTopicId === t.id && col === 'doing' ? ' current' : ''}`);
      c.dataset.topic = t.id;
      // Title and its numbers share one line, so more topics fit on a screen nobody can scroll
      const head = el('div', 'topic-head');
      head.appendChild(el('div', 'title topic-title', t.title));
      if (t.partly) { c.classList.add('partly'); }
      const meta = el('div', 'topic-meta');
      meta.appendChild(el('span', 'votes', CafeLean.votesText(t)));
      const spent = CafeLean.timeSpent(state, t);
      if (col !== 'todo' && (spent >= 1000 || (col === 'doing' && state.currentTopicId === t.id))) {
        const time = el('span', 'spent');
        time.appendChild(CafeLean.icon('clock'));
        const text = el('span', null, spentText(spent));
        text.dataset.liveSpent = t.id;
        time.appendChild(text);
        meta.appendChild(time);
      }
      head.appendChild(meta);
      c.appendChild(head);
      if (t.notes) c.appendChild(el('div', 'notes topic-notes', t.notes));
      cols[col].appendChild(c);
    }
  }
  // What is being talked about right now, large enough to read from the back of the room
  const current = state.phase === 'discuss' ? state.topics.find((t) => t.id === state.currentTopicId) : null;
  // Nothing left waiting: the finished list gets the room instead
  document.body.classList.toggle('todo-empty', byCol.todo.length === 0 && byCol.done.length > 0);
  // Columns with nothing to show step aside, and so does Discussing while the banner shows its topic
  document.body.classList.toggle('hide-doing', byCol.doing.length === 0 || (!!current && byCol.doing.length === 1 && byCol.doing[0].id === current.id));
  document.body.classList.toggle('hide-done', byCol.done.length === 0);
  // Votes change the order (most votes first): moved cards glide from where they were
  if (!Fun.reduced()) {
    for (const card of document.querySelectorAll('.columns .card[data-topic]')) {
      const was = before.get(card.dataset.topic);
      if (!was) continue;
      const now = card.getBoundingClientRect();
      const dx = was.left - now.left; const dy = was.top - now.top;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) card.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 350, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
    }
  }
  // The banner: what is being discussed, or, once it is over, a proper goodbye
  // While topics are collected or votes are cast, it tells the room what to do on their phones
  const askRoom = !state.ended && !current && (state.phase === 'create' || state.phase === 'voting') ? state.phase : null;
  document.body.dataset.ask = askRoom || '';
  document.getElementById('nowDiscussing').hidden = !current && !state.ended && !askRoom;
  document.body.classList.toggle('wrapped', !!state.ended);
  document.getElementById('heroSummary').hidden = !state.ended;
  if (state.ended) {
    const done = CafeLean.discussedCount(state);
    const partly = CafeLean.partlyCount(state);
    document.getElementById('heroLabel').textContent = "That's a wrap!";
    document.getElementById('currentTopic').textContent = done || partly
      ? `Thanks, everyone. ${done} ${done === 1 ? 'topic' : 'topics'} discussed${partly ? `, ${partly} partly` : ''}.` : 'Thanks, everyone.';
  } else if (askRoom) {
    document.getElementById('heroLabel').textContent = askRoom === 'create' ? 'Step 1' : 'Step 2';
    document.getElementById('currentTopic').textContent = askRoom === 'create' ? 'Add your topics on your phone' : 'Vote on your phone';
  } else {
    document.getElementById('heroLabel').textContent = 'Now discussing';
    if (current) document.getElementById('currentTopic').textContent = current.title;
  }
  // The room's first pick gets a moment: the vote is over and this is what won
  const firstUp = current && lastTopicShown === null && drawnOnce && !state.topics.some((t) => t.column === 'done');
  if (firstUp) Fun.confetti(60);
  drawnOnce = true;
  if (current && current.id !== lastTopicShown) {
    const hero = document.getElementById('nowDiscussing');
    hero.classList.remove('reveal');
    void hero.offsetWidth; // restart the animation for each new topic
    hero.classList.add('reveal');
  }
  lastTopicShown = current ? current.id : null;
  lastPhaseShown = state.phase;
  const tally = document.getElementById('continueTally');
  tally.hidden = !state.continueVote;
  if (state.continueVote) tally.textContent = `Time is up. The room says: ${CafeLean.tallyText(state.continueVote)}`;
  document.getElementById('participants').textContent = state.totals?.participants ?? 0;
  CafeLean.showPeople(document.getElementById('people'), state, 14);
  document.getElementById('votes').textContent = state.totals?.votesCast ?? 0;
});
