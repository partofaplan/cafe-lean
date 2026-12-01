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
      document.body.appendChild(offlineBar);
    }
    offlineBar.hidden = !offline;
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
    // 'stale' means another device already did it; there is nothing to tell the person
    if (!result.ok && result.error !== 'stale') toast(errorText(result.error), 'error');
    return result;
  }

  // Most votes first; ties (and everything, when votes should not reorder) by time added.
  function sortTopics(topics, { byVotes = true } = {}){
    return topics.slice().sort((a, b) => (byVotes ? (b.votes - a.votes) : 0) || a.createdAt - b.createdAt);
  }

  // Copies text and confirms it. The modern clipboard API only exists on https and localhost,
  // so plain-http deployments fall back to the older selection-based copy.
  //   secret: true for text that must never be shown on screen (the facilitator link)
  async function copyText(text, message, { secret = false } = {}){
    let copied = false;
    try { await navigator.clipboard.writeText(text); copied = true; } catch { /* try the fallback */ }
    if (!copied) {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.className = 'sr-only';
      document.body.appendChild(area);
      area.select();
      try { copied = document.execCommand('copy'); } catch { copied = false; }
      area.remove();
    }
    if (copied) toast(message, 'success', 4000);
    // Showing the text is a last resort, and only for short text that is safe on a shared screen
    else if (!secret && text.length <= 120) toast(`Could not copy automatically. It is: ${text}`, 'info', 15000);
    else toast('Could not copy automatically in this browser.', 'error', 6000);
    return copied;
  }

  // ----- Dialogs -----
  // Wraps an overlay element (shown by the `open` class) with the behaviour people and screen
  // readers expect: focus moves in, Tab stays inside, Escape and the backdrop close it, and
  // focus goes back to whatever opened it. `canClose` can veto (for unsaved text).
  const openDialogs = [];
  function dialog(overlay, { canClose = () => true, onClose } = {}){
    let opener = null;
    const focusables = () => Array.from(overlay.querySelectorAll('button, [href], input, textarea, select, summary, [tabindex]:not([tabindex="-1"])')).filter((node) => !node.disabled && node.offsetParent !== null);
    const api = {
      isOpen: () => overlay.classList.contains('open'),
      open(focusTarget){
        opener = document.activeElement;
        overlay.classList.add('open');
        if (!openDialogs.includes(api)) openDialogs.push(api);
        document.body.classList.add('dialog-open');
        const target = focusTarget || focusables()[0];
        if (target) target.focus();
      },
      // force: close without asking (after a successful save)
      close(force){
        if (!api.isOpen()) return true;
        if (!force && !canClose()) return false;
        overlay.classList.remove('open');
        const index = openDialogs.indexOf(api); if (index !== -1) openDialogs.splice(index, 1);
        document.body.classList.toggle('dialog-open', openDialogs.length > 0);
        if (onClose) onClose();
        if (opener && document.contains(opener) && typeof opener.focus === 'function') opener.focus();
        opener = null;
        return true;
      },
    };
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) api.close(); });
    overlay.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const items = focusables(); if (items.length === 0) return;
      const first = items[0]; const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    return api;
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && openDialogs.length) { e.stopImmediatePropagation(); openDialogs[openDialogs.length - 1].close(); }
  }, true);
  const anyDialogOpen = () => openDialogs.length > 0;

  // Draws a QR code for `text` as an SVG element (dark modules on a white card, so it scans
  // in any theme). Needs /vendor/qrcode.js on the page.
  function qrSvg(text, label){
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    const quiet = 4; // the margin scanners need around the code
    const size = count + quiet * 2;
    let d = '';
    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) {
        if (qr.isDark(row, col)) d += `M${col + quiet},${row + quiet}h1v1h-1z`;
      }
    }
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label || 'QR code');
    svg.setAttribute('shape-rendering', 'crispEdges');
    const background = document.createElementNS(ns, 'rect');
    background.setAttribute('width', size); background.setAttribute('height', size); background.setAttribute('fill', '#ffffff');
    const modules = document.createElementNS(ns, 'path');
    modules.setAttribute('d', d); modules.setAttribute('fill', '#000000');
    svg.appendChild(background); svg.appendChild(modules);
    return svg;
  }

  // Puts a QR code for `text` inside `container`, replacing whatever was there.
  function showQr(container, text, label){
    container.textContent = '';
    container.classList.remove('qr-missing');
    try { container.appendChild(qrSvg(text, label)); }
    catch {
      // The QR script did not load: say so readably instead of leaving an empty white box
      container.classList.add('qr-missing');
      container.textContent = 'The scannable code could not be loaded. Use the address instead.';
    }
  }

  const joinUrl = `${location.origin}/join/${meetingId}`;
  const shortUrl = (url) => url.replace(/^https?:\/\//, '');

  // "Keep going 3 · Not sure 1 · Move on 2" for the question asked when a discussion's time is up.
  const CONTINUE_LABELS = { up: 'Keep going', neutral: 'Not sure', down: 'Move on' };
  function tallyText(tally){
    return ['up', 'neutral', 'down'].map((key) => `${CONTINUE_LABELS[key]} ${tally[key] || 0}`).join(' · ');
  }
  // How a topic's vote count is shown; hidden counts are never sent by the server.
  const votesText = (topic) => (topic.votes === null || topic.votes === undefined ? 'votes hidden' : `▲ ${topic.votes}`);

  // "45 s", "4 min", "4 min 30 s"
  function formatDuration(ms){
    const secs = Math.round(Math.max(0, ms) / 1000);
    if (secs < 60) return `${secs} s`;
    const rest = secs % 60;
    return `${Math.floor(secs / 60)} min${rest ? ` ${rest} s` : ''}`;
  }
  // Time spent discussing a topic so far, including the stretch that is running right now.
  function timeSpent(state, topic){
    let ms = topic.discussedMs || 0;
    if (state.discussingSince && state.currentTopicId === topic.id) {
      const until = state.phaseEndsAt ? Math.min(now(), state.phaseEndsAt) : now();
      ms += Math.max(0, until - state.discussingSince);
    }
    return ms;
  }

  // Keeps the time shown for the topic under discussion moving between server messages.
  // Elements carry data-live-spent="<topic id>"; `format` turns milliseconds into their text.
  function tickTimeSpent(getState, format){
    setInterval(() => {
      const state = getState();
      if (!state || !state.discussingSince) return;
      const topic = state.topics.find((t) => t.id === state.currentTopicId);
      if (!topic) return;
      for (const node of document.querySelectorAll('[data-live-spent]')) {
        if (node.dataset.liveSpent === topic.id) node.textContent = format(timeSpent(state, topic));
      }
    }, 1000);
  }

  // An icon from /assets/icons.svg as an inline <svg>, sized and coloured by the .icon class.
  function icon(name){
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(ns, 'use');
    use.setAttribute('href', `/assets/icons.svg#${name}`);
    svg.appendChild(use);
    return svg;
  }

  // Small DOM builder: el('div', 'class names', 'text')
  function el(tag, className, text){
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  // Tells the page which step the meeting is at: <body data-phase data-timer> for colours,
  // and the 1-2-3 stepper (steps already passed are ticked, the current one is highlighted).
  const STEPS = ['create', 'voting', 'discuss'];
  function showPhase(state, view){
    document.body.dataset.phase = state.ended ? 'ended' : (view.phase || 'idle');
    document.body.dataset.timer = !view.phase ? 'idle' : (view.expired ? 'expired' : (view.paused ? 'paused' : 'running'));
    const stepper = document.getElementById('stepper');
    if (!stepper) return;
    const current = STEPS.indexOf(view.phase);
    let reached = current;
    if (current === -1) {
      // Between steps: the step that last ran is finished, unless it was a discussion
      // (the group is between topics, still in the discussing step)
      if (state.ended) reached = STEPS.length;
      else if (state.lastPhase) reached = STEPS.indexOf(state.lastPhase) + (state.lastPhase === 'discuss' ? 0 : 1);
      else reached = 0;
    }
    for (const item of stepper.children) {
      const index = STEPS.indexOf(item.dataset.step);
      item.classList.toggle('done', index < reached);
      if (index === current) item.setAttribute('aria-current', 'step'); else item.removeAttribute('aria-current');
      // The tick is drawn by the stylesheet; screen readers get the same thing in words
      let spoken = item.querySelector('.sr-only');
      if (!spoken) { spoken = el('span', 'sr-only'); item.appendChild(spoken); }
      const words = index < reached ? ' (done)' : '';
      if (spoken.textContent !== words) spoken.textContent = words;
    }
  }

  function plural(n, word){ return `${n} ${word}${n === 1 ? '' : 's'}`; }

  return { meetingId, joinUrl, shortUrl, now, syncClock, timerView, formatClock, connect, request, send, sortTopics, copyText, dialog, anyDialogOpen, qrSvg, showQr, plural, tallyText, votesText, formatDuration, timeSpent, tickTimeSpent, icon, el, showPhase, CONTINUE_LABELS, PHASE_NAMES };
})();
