const { meetingId, plural } = CafeLean;
let adminToken = '';
try { adminToken = localStorage.getItem(`adminToken:${meetingId}`) || ''; } catch {}
document.getElementById('code').textContent = meetingId;
const joinUrl = `${location.origin}/join/${meetingId}`;
const shareLink = document.getElementById('shareLink');
shareLink.textContent = joinUrl.replace(/^https?:\/\//, '');
shareLink.href = joinUrl;
document.getElementById('localNote').hidden = !CafeLean.localOnly;
CafeLean.showQr(document.getElementById('joinQr'), joinUrl, 'QR code to join this meeting');
document.getElementById('boardLink').href = `/board/${meetingId}`;
const copy = CafeLean.copyText;
document.getElementById('copyJoin').onclick = () => copy(joinUrl, 'Join link copied!');
const adminLink = () => `${location.origin}/admin/${meetingId}#k=${adminToken}`;
document.getElementById('copyAdminLink').onclick = () => {
  if (!adminToken) return toast('This device does not hold the facilitator key.', 'error');
  copy(adminLink(), 'Facilitator link copied.', { secret: true });
};
// The code is drawn in this browser, so the key in the link never leaves the device.
// It is a secret, so it never stays up: it hides after 30 seconds, when this tab loses focus,
// and when the meeting is started.
let hideQrTimer = null;
function hideAdminQr(){
  const box = document.getElementById('adminQr');
  clearTimeout(hideQrTimer);
  box.hidden = true; box.textContent = '';
  document.getElementById('showAdminQrText').textContent = 'Show my private facilitator code';
}
document.getElementById('showAdminQr').onclick = () => {
  if (!adminToken) return toast('This device does not hold the facilitator key.', 'error');
  const box = document.getElementById('adminQr');
  if (!box.hidden) return hideAdminQr();
  box.hidden = false;
  CafeLean.showQr(box, adminLink(), 'Private QR code to run this meeting from another device');
  document.getElementById('showAdminQrText').textContent = 'Hide the code';
  hideQrTimer = setTimeout(hideAdminQr, 30000);
};
document.addEventListener('visibilitychange', () => { if (document.hidden) hideAdminQr(); });
window.addEventListener('blur', hideAdminQr);

const durCreate = document.getElementById('durCreate');
const durVote = document.getElementById('durVote');
const durDiscuss = document.getElementById('durDiscuss');
const voteLimitInput = document.getElementById('voteLimit');
const voteLimitLabel = document.getElementById('voteLimitLabel');
const votesInfo = document.getElementById('votesInfo');
const hideVotesInput = document.getElementById('hideVotes');
const saveBtn = document.getElementById('saveDur');
const startBtn = document.getElementById('startCreate');
const openAdminBtn = document.getElementById('openAdmin');
const viewOnly = document.getElementById('viewOnly');

let isFacilitator = false;
let edited = false; // once the facilitator types, incoming state must not overwrite the form
const socket = CafeLean.connect({
  role: 'admin',
  getToken: () => adminToken,
  onJoined: (res) => {
    isFacilitator = !!res.ok && res.role === 'admin';
    viewOnly.hidden = isFacilitator;
    saveBtn.disabled = !isFacilitator;
    startBtn.disabled = !isFacilitator;
    document.getElementById('copyAdminLink').disabled = !isFacilitator;
    openAdminBtn.disabled = false;
    document.getElementById('showAdminQr').disabled = !isFacilitator;
  },
});

function renderVoteLimit(limit){
  const label = plural(Number(limit) || 3, 'vote');
  voteLimitLabel.textContent = label;
  votesInfo.textContent = label;
}
for (const input of [durCreate, durVote, durDiscuss, voteLimitInput, hideVotesInput]) {
  input.addEventListener('input', () => { edited = true; });
}
voteLimitInput.addEventListener('input', () => renderVoteLimit(voteLimitInput.value));

const FIELDS = [
  [durCreate, 'the time for collecting topics', 60],
  [durVote, 'the voting time', 60],
  [durDiscuss, 'the discussion time', 60],
  [voteLimitInput, 'votes per participant', 10],
];
// Catches empty or out-of-range numbers before anything is sent.
function invalidField(){
  for (const [input, name, max] of FIELDS) {
    const n = Number(input.value);
    if (input.value.trim() === '' || !Number.isInteger(n) || n < 1 || n > max) {
      toast(`Enter a whole number from 1 to ${max} for ${name}.`, 'error', 5000);
      input.focus();
      return true;
    }
  }
  return false;
}

let lastState = null;
function showState(state){
  if (state.durations){
    durCreate.value = state.durations.create;
    durVote.value = state.durations.voting;
    durDiscuss.value = state.durations.discuss;
  }
  if (state.config && typeof state.config.maxVotesPerParticipant === 'number') {
    voteLimitInput.value = state.config.maxVotesPerParticipant;
    renderVoteLimit(state.config.maxVotesPerParticipant);
  }
  if (state.config) hideVotesInput.checked = !!state.config.hideVotes;
  // The folded settings say what they are set to, so most people never need to open them
  if (state.durations && state.config) {
    document.getElementById('settingsSummary').textContent = `${state.durations.create} · ${state.durations.voting} · ${state.durations.discuss} min, ${plural(state.config.maxVotesPerParticipant, 'vote')} each`;
  }
}

// Saves every setting on the page. Resolves true when the server accepted them all.
async function saveSettings(){
  if (invalidField()) return false;
  const durations = await CafeLean.send(socket, 'set_durations', { create: durCreate.value, voting: durVote.value, discuss: durDiscuss.value });
  if (!durations.ok) return false;
  const votes = await CafeLean.send(socket, 'set_vote_limit', { maxVotes: voteLimitInput.value });
  if (!votes.ok) return false;
  const options = await CafeLean.send(socket, 'set_options', { hideVotes: hideVotesInput.checked });
  if (!options.ok) return false;
  edited = false;
  if (lastState) showState(lastState); // show what the server actually stored
  return true;
}

saveBtn.onclick = async () => {
  if (await saveSettings()) toast('Saved settings', 'success');
};
startBtn.onclick = async () => {
  hideAdminQr();
  startBtn.disabled = true;
  // Save what is on screen first, then start, and only leave once the server confirms.
  const ok = (await saveSettings()) && (await CafeLean.send(socket, 'start_phase', { phase: 'create' })).ok;
  if (ok) location.href = `/admin/${meetingId}`;
  else startBtn.disabled = !isFacilitator;
};

// Going to the facilitator screen keeps what was typed here, without starting anything.
openAdminBtn.disabled = true; // until we know whether this device may save
openAdminBtn.onclick = async () => {
  if (isFacilitator && edited && !(await saveSettings())) return;
  location.href = `/admin/${meetingId}`;
};

socket.on('state', (state) => {
  lastState = state;
  if (!edited) showState(state);
});
