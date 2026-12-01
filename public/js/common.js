// Shared client logic for every meeting page: connecting (and re-connecting) to the
// meeting, a clock synced to the server, and one way of reading the phase timer.
window.CafeLean = (function(){
  // The code is the last part of the address; a trailing slash must not hide it.
  const meetingId = (location.pathname.split('/').filter(Boolean).pop() || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

  // ----- Server clock -----
  // Countdown maths uses the server's clock, so a device with a wrong clock still shows the right time.
  // Each message arrives a little late, which makes the server look further behind than it is.
  // The least-delayed message seen so far gives the best estimate, so the offset only moves
  // up; otherwise a slow message would make the countdown step backwards.
  let clockOffset = null;
  function syncClock(state){
    if (!state || typeof state.now !== 'number') return;
    const sample = state.now - Date.now();
    if (clockOffset === null || sample > clockOffset || clockOffset - sample > 5000) clockOffset = sample;
  }
  const now = () => Date.now() + (clockOffset || 0);

  // ----- Phase timer -----
  const PHASE_NAMES = { create: 'Collecting topics', voting: 'Voting', discuss: 'Discussing' };

  function formatClock(ms){
    const secs = Math.ceil(Math.max(0, ms) / 1000);
    return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  }

  // Everything a page needs to draw the timer for a meeting state.
  function timerView(state){
    if (!state || !state.phase) {
      return { phase: null, name: '', status: '', label: '—', clock: '—', remainingMs: 0, percent: 0, paused: false, expired: false };
    }
    const remainingMs = Math.max(0, state.phasePaused ? (state.phaseRemainingMs || 0) : ((state.phaseEndsAt || 0) - now()));
    const fallbackTotal = state.durations && state.durations[state.phase] ? state.durations[state.phase] * 60000 : 0;
    const totalMs = state.phaseTotalMs || fallbackTotal;
    const percent = totalMs > 0 ? Math.max(0, Math.min(100, Math.round((1 - remainingMs / totalMs) * 100))) : 0;
    const expired = remainingMs <= 0;
    const paused = !!state.phasePaused && !expired;
    const name = PHASE_NAMES[state.phase] || '';
    const status = expired ? 'time is up' : (paused ? 'paused' : '');
    return { phase: state.phase, name, status, label: status ? `${name} (${status})` : name, clock: formatClock(remainingMs), remainingMs, percent, paused, expired };
  }

  // ----- Connection -----
  let offlineBar = null;
  function setOffline(offline){
    if (!offlineBar) {
      if (!offline) return;
      offlineBar = document.createElement('div');
      offlineBar.id = 'offlineBar';
      offlineBar.setAttribute('role', 'alert');
      offlineBar.textContent = 'Connection lost. Reconnecting…';
      offlineBar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99998;padding:8px 12px;text-align:center;font:600 14px/1.4 system-ui,sans-serif;background:#7f1d1d;color:#fff;';
      document.body.appendChild(offlineBar);
    }
    offlineBar.style.display = offline ? '' : 'none';
  }

  // Opens the socket and joins the meeting on every (re)connection, so a phone that
  // slept or a server that restarted picks up exactly where it was.
  //   role: 'admin' | 'participant' | 'viewer'
  //   getToken: () => admin token, for role 'admin'
  //   onJoined: (result) => called with the server's answer, { ok, role }
  function connect({ role, getToken, onJoined }){
    const socket = io();
    function join(){
      const payload = { meetingId, role };
      if (getToken) payload.adminToken = getToken() || null;
      socket.emit('join', payload, (result) => { if (onJoined) onJoined(result || { ok: false }); });
    }
    socket.on('connect', () => { setOffline(false); join(); });
    socket.on('disconnect', () => setOffline(true));
    socket.on('connect_error', () => setOffline(true));
    socket.on('state', syncClock);
    socket.on('error_msg', (message) => {
      // The meeting was removed (expired) or never existed: send people somewhere useful.
      if (/not found|expired/i.test(String(message))) location.href = `/?missing=${encodeURIComponent(meetingId)}`;
    });
    socket.rejoin = join;
    return socket;
  }

  // Sends an event and resolves with the server's answer; never rejects.
  function request(socket, event, payload){
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, error: 'timeout' }), 5000);
      socket.emit(event, { meetingId, ...(payload || {}) }, (result) => { clearTimeout(timer); resolve(result || { ok: false }); });
    });
  }

  // Sends an event and shows the reason if the server refuses it. Resolves with the answer.
  async function send(socket, event, payload){
    const result = await request(socket, event, payload);
    if (!result.ok) toast(errorText(result.error), 'error');
    return result;
  }

  // Most votes first; ties (and everything, when votes should not reorder) by time added.
  function sortTopics(topics, { byVotes = true } = {}){
    return topics.slice().sort((a, b) => (byVotes ? (b.votes - a.votes) : 0) || a.createdAt - b.createdAt);
  }

  // Copies text and confirms it. The modern clipboard API only exists on https and localhost,
  // so plain-http deployments fall back to the older selection-based copy.
  async function copyText(text, message){
    let copied = false;
    try { await navigator.clipboard.writeText(text); copied = true; } catch { /* try the fallback */ }
    if (!copied) {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
      document.body.appendChild(area);
      area.select();
      try { copied = document.execCommand('copy'); } catch { copied = false; }
      area.remove();
    }
    if (copied) toast(message, 'success', 4000);
    else toast(`Could not copy automatically. The link is: ${text}`, 'info', 15000);
    return copied;
  }

  function plural(n, word){ return `${n} ${word}${n === 1 ? '' : 's'}`; }

  return { meetingId, now, syncClock, timerView, formatClock, connect, request, send, sortTopics, copyText, plural, PHASE_NAMES };
})();
