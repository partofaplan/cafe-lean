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
  copy(adminLink(), 'Private link copied!', { secret: true });
};
// The code is drawn in this browser, so the key in the link never leaves the device.
// It is a secret, so it never stays up: it hides after 30 seconds, when this tab loses focus,
// and when the meeting is started.
let hideQrTimer = null;
function hideAdminQr(){
  const box = document.getElementById('adminQr');
  clearTimeout(hideQrTimer);
  box.hidden = true; box.textContent = '';
  document.getElementById('showAdminQrText').textContent = 'Show my private code';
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
const hideVotesInput = document.getElementById('hideVotes');
const nameInput = document.getElementById('meetingNameInput');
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
    for (const input of [durCreate, durVote, durDiscuss, voteLimitInput, hideVotesInput, nameInput]) input.disabled = !isFacilitator;
    startBtn.disabled = !isFacilitator;
    document.getElementById('copyAdminLink').disabled = !isFacilitator;
    openAdminBtn.disabled = false;
    document.getElementById('showAdminQr').disabled = !isFacilitator;
  },
});

// The folded settings say what they are set to (including edits not saved yet), so most
// people never need to open them
function showSummary(){
  const votes = Number(voteLimitInput.value) || 0;
  document.getElementById('settingsSummary').textContent = `Topics ${durCreate.value} · Voting ${durVote.value} · Each topic ${durDiscuss.value} min · ${plural(votes, 'vote')} each`;
}
// Settings save themselves: a moment after a change, when every value is valid. A value that is
// not is explained under its own field (all of them at once), and nothing is sent until fixed.
const FIELDS = [[durCreate, 60], [durVote, 60], [durDiscuss, 60], [voteLimitInput, 10]];
function checkField(input, max){
  const n = Number(input.value);
  const bad = input.value.trim() === '' || !Number.isInteger(n) || n < 1 || n > max;
  const error = document.getElementById(`${input.id}Error`);
  error.textContent = bad ? `Enter a whole number from 1 to ${max}.` : '';
  error.hidden = !bad;
  if (bad) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  return !bad;
}
// Checks every field; returns the first one that is wrong (or null)
function invalidField(){
  let first = null;
  for (const [input, max] of FIELDS) if (!checkField(input, max) && !first) first = input;
  if (first) {
    document.getElementById('settingsDetails').open = true; // the field may be folded away
    first.focus();
  }
  return first;
}
let autosaveTimer = null;
const savedNote = document.getElementById('settingsSaved');
for (const input of [durCreate, durVote, durDiscuss, voteLimitInput, hideVotesInput]) {
  input.addEventListener('input', () => {
    edited = true;
    showSummary();
    const field = FIELDS.find(([f]) => f === input);
    if (field) checkField(field[0], field[1]);
    savedNote.textContent = '';
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(autosave, 600);
  });
}
// The name saves itself a moment after typing stops, on its own (it is never invalid: empty means none)
let nameTimer = null;
nameInput.addEventListener('input', () => {
  document.getElementById('nameSaved').textContent = '';
  clearTimeout(nameTimer);
  nameTimer = setTimeout(saveName, 600);
});
async function saveName(){
  clearTimeout(nameTimer);
  nameTimer = null;
  if (!isFacilitator) return true;
  const name = nameInput.value.trim();
  if (lastState && name === (lastState.name || '')) return true;
  const res = await CafeLean.send(socket, 'set_options', { name });
  if (res.ok) document.getElementById('nameSaved').textContent = 'Saved';
  return res.ok;
}

async function autosave(){
  if (!isFacilitator || FIELDS.some(([input, max]) => !checkField(input, max))) return;
  if (await saveSettings({ quiet: true })) savedNote.textContent = 'Saved';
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
  }
  if (state.config) hideVotesInput.checked = !!state.config.hideVotes;
  showSummary();
}

// Saves every setting on the page. Resolves true when the server accepted them all.
async function saveSettings({ quiet = false } = {}){
  clearTimeout(autosaveTimer);
  if (quiet ? FIELDS.some(([input, max]) => !checkField(input, max)) : invalidField()) return false;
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

startBtn.onclick = async () => {
  hideAdminQr();
  startBtn.disabled = true;
  // Save what is on screen first, then start, and only leave once the server confirms.
  const ok = (await saveName()) && (await saveSettings()) && (await CafeLean.send(socket, 'start_phase', { phase: 'create' })).ok;
  if (ok) location.href = `/admin/${meetingId}`;
  else startBtn.disabled = !isFacilitator;
};

// Going to the facilitator screen keeps what was typed here, without starting anything.
openAdminBtn.disabled = true; // until we know whether this device may save
openAdminBtn.onclick = async () => {
  if (isFacilitator && !(await saveName())) return;
  if (isFacilitator && edited && !(await saveSettings())) return;
  location.href = `/admin/${meetingId}`;
};

socket.on('state', (state) => {
  lastState = state;
  if (!edited) showState(state);
  if (document.activeElement !== nameInput && !nameTimer) nameInput.value = state.name || '';
});
