const { meetingId, plural } = CafeLean;
let adminToken = '';
try { adminToken = localStorage.getItem(`adminToken:${meetingId}`) || ''; } catch {}
document.getElementById('code').textContent = meetingId;
document.getElementById('shareLink').textContent = `${location.origin}/join/${meetingId}`;

const durCreate = document.getElementById('durCreate');
const durVote = document.getElementById('durVote');
const durDiscuss = document.getElementById('durDiscuss');
const voteLimitInput = document.getElementById('voteLimit');
const voteLimitLabel = document.getElementById('voteLimitLabel');
const votesInfo = document.getElementById('votesInfo');
const saveBtn = document.getElementById('saveDur');
const startBtn = document.getElementById('startCreate');
const viewOnly = document.getElementById('viewOnly');

let isFacilitator = false;
let edited = false; // once the facilitator types, incoming state must not overwrite the form
const socket = CafeLean.connect({
  role: 'admin',
  getToken: () => adminToken,
  onJoined: (res) => {
    isFacilitator = !!res.ok && res.role === 'admin';
    viewOnly.style.display = isFacilitator ? 'none' : '';
    saveBtn.disabled = !isFacilitator;
    startBtn.disabled = !isFacilitator;
  },
});

function renderVoteLimit(limit){
  const label = plural(Number(limit) || 3, 'vote');
  voteLimitLabel.textContent = label;
  votesInfo.textContent = label;
}
for (const input of [durCreate, durVote, durDiscuss, voteLimitInput]) {
  input.addEventListener('input', () => { edited = true; });
}
voteLimitInput.addEventListener('input', () => renderVoteLimit(voteLimitInput.value));

// Saves every setting on the page. Resolves true when the server accepted them all.
async function saveSettings(){
  const durations = await CafeLean.send(socket, 'set_durations', { create: durCreate.value, voting: durVote.value, discuss: durDiscuss.value });
  if (!durations.ok) return false;
  const votes = await CafeLean.send(socket, 'set_vote_limit', { maxVotes: voteLimitInput.value });
  if (!votes.ok) return false;
  edited = false;
  return true;
}

saveBtn.onclick = async () => {
  if (await saveSettings()) toast('Saved settings', 'success');
};
startBtn.onclick = async () => {
  startBtn.disabled = true;
  // Save what is on screen first, then start, and only leave once the server confirms.
  const ok = (await saveSettings()) && (await CafeLean.send(socket, 'start_phase', { phase: 'create' })).ok;
  if (ok) location.href = `/admin/${meetingId}`;
  else startBtn.disabled = !isFacilitator;
};

socket.on('state', (state) => {
  if (edited) return;
  if (state.durations){
    durCreate.value = state.durations.create;
    durVote.value = state.durations.voting;
    durDiscuss.value = state.durations.discuss;
  }
  if (state.config && typeof state.config.maxVotesPerParticipant === 'number') {
    voteLimitInput.value = state.config.maxVotesPerParticipant;
    renderVoteLimit(state.config.maxVotesPerParticipant);
  }
});
