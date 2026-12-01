const startBtn = document.getElementById('startBtn');
const joinBtn = document.getElementById('joinBtn');
const notice = document.getElementById('notice');

function norm(code){ return (code || '').toUpperCase().replace(/[^A-Z0-9]/g,''); }
function hasToken(meetingId){ try { return !!localStorage.getItem(`adminToken:${meetingId}`); } catch { return false; } }

// Arriving here from a link to a meeting that does not exist (or has expired).
const missing = new URLSearchParams(location.search).get('missing');
if (missing !== null) {
  const code = norm(missing).slice(0, 12);
  notice.textContent = code
    ? `We could not find a meeting with the code ${code}. It may have been mistyped or the meeting may have ended. Check the link or code and choose Join Meeting to try again.`
    : 'We could not find that meeting. Check the link or code and choose Join Meeting to try again.';
  notice.style.display = '';
  history.replaceState(null, '', '/');
}

// Creates a meeting (with a generated code unless one is given) and opens its setup page.
let creating = false;
async function createMeeting(meetingId){
  if (creating) return; // a second press while the first is in flight must not create a second meeting
  creating = true;
  let leaving = false;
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
        return toast(`The code ${meetingId} is already in use. Choose a different code, or use Join Meeting to take part in that meeting.`, 'error', 6000);
      }
      const data = await res.json().catch(()=>({}));
      return toast(data.error || 'Failed to create meeting', 'error');
    }
    const data = await res.json();
    try { localStorage.setItem(`adminToken:${data.meetingId}`, data.adminToken); } catch {}
    leaving = true; // stay locked until the next page has loaded
    location.href = `/setup/${data.meetingId}`;
  } catch (e) {
    toast('Network error creating meeting', 'error');
  } finally {
    if (!leaving) creating = false;
  }
}

startBtn.addEventListener('click', () => createMeeting());

document.getElementById('customCode').addEventListener('click', (e) => {
  e.preventDefault();
  const input = prompt('Choose a code for your new meeting (4-12 letters/numbers). People will use it to join:');
  if (input === null) return;
  const meetingId = norm(input);
  if (!meetingId || meetingId.length < 4 || meetingId.length > 12) return toast('Invalid code. Use 4-12 letters/numbers.', 'error');
  createMeeting(meetingId);
});

joinBtn.addEventListener('click', () => {
  const input = prompt('Enter the meeting code (the last part of the link you were sent):');
  const meetingId = norm(input);
  if (!meetingId) return;
  location.href = `/join/${meetingId}`;
});
