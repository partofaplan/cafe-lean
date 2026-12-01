const startBtn = document.getElementById('startBtn');
const joinBtn = document.getElementById('joinBtn');

function norm(code){ return (code || '').toUpperCase().replace(/[^A-Z0-9]/g,''); }

startBtn.addEventListener('click', async () => {
  const input = prompt('Enter a meeting code (4-12 letters/numbers):');
  const meetingId = norm(input);
  if (!meetingId || meetingId.length < 4 || meetingId.length > 12) return toast('Invalid code. Use 4-12 letters/numbers.', 'error');
  try {
    const res = await fetch('/api/create-with-id', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ meetingId })
    });
    if (!res.ok) {
      // If meeting already exists, go to setup page (token must already be saved on this device)
      if (res.status === 409) {
        location.href = `/setup/${meetingId}`;
        return;
      }
      const data = await res.json().catch(()=>({}));
      return toast(data.error || 'Failed to create meeting', 'error');
    }
    const data = await res.json();
    try { localStorage.setItem(`adminToken:${data.meetingId}`, data.adminToken); } catch {}
    location.href = `/setup/${data.meetingId}`;
  } catch (e) {
    toast('Network error creating meeting', 'error');
  }
});

joinBtn.addEventListener('click', () => {
  const input = prompt('Enter meeting code to join:');
  const meetingId = norm(input);
  if (!meetingId) return;
  location.href = `/join/${meetingId}`;
});
