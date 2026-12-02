const $ = (id) => document.getElementById(id);
const notice = $('notice');

function norm(code){ return (code || '').toUpperCase().replace(/[^A-Z0-9]/g,''); }
// People often paste the whole invitation link rather than the code: take the code out of it.
function codeFrom(input){
  const text = (input || '').trim();
  const fromLink = /\/(?:join|board|admin|setup|summary)\/([A-Za-z0-9-]+)/.exec(text);
  if (fromLink) return norm(fromLink[1]);
  if (/[/.:]/.test(text)) return norm(text.split(/[/?#]/).filter(Boolean).pop());
  return norm(text);
}
function mark(input, invalid){ if (invalid) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid'); }
function hasToken(meetingId){ try { return !!localStorage.getItem(`adminToken:${meetingId}`); } catch { return false; } }
function showError(el, message){ el.textContent = message || ''; }

// Arriving here from a link to a meeting that does not exist (or has expired).
const missing = new URLSearchParams(location.search).get('missing');
if (missing !== null && notice) {
  const code = norm(missing).slice(0, 12);
  notice.textContent = code
    ? `We could not find a meeting with the code ${code}. It may have been mistyped, or the meeting may be over. Check the code below and try again.`
    : 'We could not find that meeting. Check the code you were given and enter it below.';
  notice.hidden = false;
  $('joinCode').value = code;
  history.replaceState(null, '', '/');
}
$('joinCode').focus();

// ----- Join -----
$('joinForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = $('joinError');
  const input = $('joinCode');
  const meetingId = codeFrom(input.value);
  const fail = (message) => { mark(input, true); showError(error, message); };
  showError(error, ''); mark(input, false);
  if (!meetingId) return fail('Enter the meeting code you were given.');
  if (meetingId.length < 4 || meetingId.length > 12) return fail('Meeting codes are 4 to 12 letters or numbers. Check the code and try again.');
  $('joinBtn').disabled = true;
  let leaving = false;
  try {
    const res = await fetch(`/api/meetings/${meetingId}`);
    if (res.status === 404) return fail(`There is no meeting with the code ${meetingId}. Check for typos, or ask the organiser for the link.`);
    // Any other answer (including being rate limited): let the meeting page decide.
    leaving = true;
    location.href = `/join/${meetingId}`;
  } catch {
    fail('Could not reach the server. Check your connection and try again.');
  } finally {
    if (!leaving) $('joinBtn').disabled = false;
  }
});

// ----- Start ----- (only on the home page: the not-found page offers joining alone)
if ($('startBtn')) {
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

  // Only letters and numbers can go in, as they are typed or pasted, so the hint is all anyone needs
  $('customCode').addEventListener('input', (e) => {
    const input = e.target;
    const typed = input.value;
    const clean = norm(typed).slice(0, 12);
    if (clean !== typed) {
      const caret = norm(typed.slice(0, input.selectionStart ?? typed.length)).length;
      input.value = clean;
      input.setSelectionRange(Math.min(caret, clean.length), Math.min(caret, clean.length));
    }
    mark(input, false); showError($('startError'), '');
  });

  $('customForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('customCode');
    const meetingId = norm(input.value);
    if (meetingId.length < 4) {
      mark(input, true);
      return showError($('startError'), meetingId ? `Add ${4 - meetingId.length} more.` : 'Type a code first.');
    }
    createMeeting(meetingId.slice(0, 12));
  });
}
