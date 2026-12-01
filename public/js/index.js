const $ = (id) => document.getElementById(id);
const notice = $('notice');

function norm(code){ return (code || '').toUpperCase().replace(/[^A-Z0-9]/g,''); }
function hasToken(meetingId){ try { return !!localStorage.getItem(`adminToken:${meetingId}`); } catch { return false; } }
function showError(el, message){ el.textContent = message || ''; }

// Arriving here from a link to a meeting that does not exist (or has expired).
const missing = new URLSearchParams(location.search).get('missing');
if (missing !== null) {
  const code = norm(missing).slice(0, 12);
  notice.textContent = code
    ? `We could not find a meeting with the code ${code}. It may have been mistyped, or the meeting may be over. Check the code below and try again.`
    : 'We could not find that meeting. Check the code you were given and enter it below.';
  notice.style.display = '';
  $('joinCode').value = code;
  history.replaceState(null, '', '/');
}
$('joinCode').focus();

// ----- Join -----
$('joinForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = $('joinError');
  const meetingId = norm($('joinCode').value);
  showError(error, '');
  if (!meetingId) return showError(error, 'Enter the meeting code you were given.');
  if (meetingId.length < 4 || meetingId.length > 12) return showError(error, 'Meeting codes are 4 to 12 letters or numbers. Check the code and try again.');
  $('joinBtn').disabled = true;
  try {
    const res = await fetch(`/api/meetings/${meetingId}`);
    if (res.status === 404) return showError(error, `There is no meeting with the code ${meetingId}. Check for typos, or ask the organiser for the link.`);
    // Any other answer (including being rate limited): let the meeting page decide.
    location.href = `/join/${meetingId}`;
  } catch {
    showError(error, 'Could not reach the server. Check your connection and try again.');
  } finally {
    $('joinBtn').disabled = false;
  }
});

// ----- Start -----
// Creates a meeting (with a generated code unless one is given) and opens its setup page.
let creating = false;
async function createMeeting(meetingId){
  if (creating) return; // a second press while the first is in flight must not create a second meeting
  creating = true;
  let leaving = false;
  const error = $('startError');
  showError(error, '');
  $('startBtn').disabled = true; $('customBtn').disabled = true;
  try {
    const res = await fetch(meetingId ? '/api/create-with-id' : '/api/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(meetingId ? { meetingId } : {})
    });
    if (!res.ok) {
      if (res.status === 409) {
        // Our own meeting from earlier on this device: go back to it. Otherwise say the code is taken.
        if (hasToken(meetingId)) { location.href = `/admin/${meetingId}`; return; }
        return showError(error, `The code ${meetingId} is already in use. Choose a different one. If you meant to take part in that meeting, use Join a meeting instead.`);
      }
      const data = await res.json().catch(()=>({}));
      return showError(error, data.error || 'Could not create the meeting. Please try again.');
    }
    const data = await res.json();
    try { localStorage.setItem(`adminToken:${data.meetingId}`, data.adminToken); } catch {}
    leaving = true; // stay locked until the next page has loaded
    location.href = `/setup/${data.meetingId}`;
  } catch (e) {
    showError(error, 'Could not reach the server. Check your connection and try again.');
  } finally {
    // On the way to the next page everything stays locked, so a slow load cannot be double-pressed
    if (!leaving) { creating = false; $('startBtn').disabled = false; $('customBtn').disabled = false; }
  }
}

$('startBtn').addEventListener('click', () => createMeeting());

$('customForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const meetingId = norm($('customCode').value);
  if (meetingId.length < 4 || meetingId.length > 12) return showError($('startError'), 'Use 4 to 12 letters or numbers for your code.');
  createMeeting(meetingId);
});
