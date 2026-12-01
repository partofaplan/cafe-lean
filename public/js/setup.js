const meetingId = location.pathname.split('/').pop().toUpperCase();
const adminToken = localStorage.getItem(`adminToken:${meetingId}`) || '';
document.getElementById('code').textContent = meetingId;
document.getElementById('shareLink').textContent = `${location.origin}/join/${meetingId}`;

const socket = io();
socket.on('connect', () => {
  socket.emit('join', { meetingId, role: 'admin', adminToken }, (res) => {
    if (res && res.ok && res.role !== 'admin') toast('This device is not signed in as the facilitator for this meeting, so settings cannot be changed here.', 'error', 6000);
  });
});
function send(event, payload, onOk){
  socket.emit(event, { meetingId, ...(payload || {}) }, (res) => {
    if (res && !res.ok) toast(errorText(res.error), 'error');
    else if (onOk) onOk();
  });
}

const durCreate = document.getElementById('durCreate');
const durVote = document.getElementById('durVote');
const durDiscuss = document.getElementById('durDiscuss');
const voteLimitInput = document.getElementById('voteLimit');
const voteLimitLabel = document.getElementById('voteLimitLabel');
const votesInfo = document.getElementById('votesInfo');

function renderVoteLimit(limit){
  const n = Number(limit) || 3;
  if (voteLimitInput) voteLimitInput.value = n;
  const label = n === 1 ? '1 vote' : `${n} votes`;
  if (voteLimitLabel) voteLimitLabel.textContent = label;
  if (votesInfo) votesInfo.textContent = label;
}

if (voteLimitInput) {
  renderVoteLimit(voteLimitInput.value);
  voteLimitInput.addEventListener('change', () => {
    renderVoteLimit(voteLimitInput.value);
  });
}

document.getElementById('saveDur').onclick = () => {
  send('set_durations', { create: durCreate.value, voting: durVote.value, discuss: durDiscuss.value }, () => toast('Saved settings', 'success'));
  if (voteLimitInput && voteLimitInput.value) {
    send('set_vote_limit', { maxVotes: voteLimitInput.value });
  }
};
document.getElementById('startCreate').onclick = () => {
  send('start_phase', { phase:'create', minutes: Number(durCreate.value)||undefined });
  // After starting, go to the Admin board view
  location.href = `/admin/${meetingId}`;
};

socket.on('state', (state) => {
  if (state.durations){
    durCreate.value = state.durations.create;
    durVote.value = state.durations.voting;
    durDiscuss.value = state.durations.discuss;
  }
  if (state.config && typeof state.config.maxVotesPerParticipant === 'number') {
    renderVoteLimit(state.config.maxVotesPerParticipant);
  }
});
