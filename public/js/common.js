// Shared client logic for every meeting page: connecting (and re-connecting) to the
// meeting, a clock synced to the server, and one way of reading the phase timer.
// The playful layer (fun.js) is optional. If it failed to load, meetings still work: every
// call into it becomes a no-op that returns an empty element where one is expected.
if (!window.Fun) {
  const nothing = () => {};
  const blank = () => document.createElement('span');
  window.Fun = { mascot: blank, mount: nothing, setMood: nothing, confetti: nothing, fly: nothing, chime: nothing, soundOn: () => false, soundToggle: nothing, face: blank, faces: blank, chips: blank, reduced: () => true, EMOJI: {}, EMOJI_NAMES: {} };
}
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

  const anythingLeft = (state) => (state.topics || []).some((t) => t.column !== 'done');
  // What to say when no timer is running. Topics can be moved by hand at any time, so this
  // looks at where the topics are first and at the last step only after that.
  function idleLabel(state){
    const topics = state.topics || [];
    if (state.ended) return 'Meeting ended';
    if (topics.some((t) => t.column === 'doing')) return 'Discussing without a timer';
    if (topics.length > 0 && !anythingLeft(state)) return 'All topics discussed';
    if (!state.lastPhase || topics.length === 0) return 'Not started yet';
    if (state.lastPhase === 'discuss') return 'Between topics';
    return state.lastPhase === 'voting' ? 'Voting has stopped' : 'Collecting topics has stopped';
  }

  // Everything a page needs to draw the timer for a meeting state.
  function timerView(state){
    if (!state || !state.phase) {
      // No timer is running: say where the meeting stands instead of showing an empty dash
      return { phase: null, name: '', status: '', label: state ? idleLabel(state) : 'Connecting…', clock: '', remainingMs: 0, percent: 0, paused: false, expired: false };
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
  let offline = false;
  const statusListeners = [];
  function setOffline(next){
    if (!offlineBar) {
      if (!next) return;
      offlineBar = document.createElement('div');
      offlineBar.id = 'offlineBar';
      offlineBar.setAttribute('role', 'alert');
      offlineBar.textContent = 'No connection. Reconnecting… Nothing you tap is sent until it is back.';
      document.body.prepend(offlineBar);
    }
    offlineBar.hidden = !next;
    document.body.classList.toggle('offline', next);
    // Sticky headers sit below the bar while it shows (see #offlineBar in app.css)
    document.documentElement.style.setProperty('--offline-h', next ? `${offlineBar.offsetHeight}px` : '0px');
    if (offline !== next) { offline = next; for (const listener of statusListeners) listener(!next); }
  }
  const isOffline = () => offline;

  // Opens the socket and joins the meeting on every (re)connection, so a phone that
  // slept or a server that restarted picks up exactly where it was.
  //   role: 'admin' | 'participant' | 'viewer'
  //   getToken: () => admin token, for role 'admin'
  //   onJoined: (result) => called with the server's answer, { ok, role }
  //   onStatus: (online) => called when the connection is lost or comes back
  function connect({ role, getToken, onJoined, onStatus }){
    const socket = io();
    if (onStatus) statusListeners.push(onStatus);
    function join(){
      const payload = { meetingId, role };
      if (getToken) payload.adminToken = getToken() || null;
      socket.emit('join', payload, (result) => { if (onJoined) onJoined(result || { ok: false }); });
    }
    socket.on('connect', () => { setOffline(false); join(); });
    socket.on('disconnect', () => {
      setOffline(true);
      // Anything still waiting to go out was meant for the old connection. Sent after the
      // reconnect it would arrive before this page has re-joined the meeting, and be refused.
      socket.sendBuffer = [];
    });
    socket.on('connect_error', () => setOffline(true));
    // (The device's own offline/online signals need no handling here: the connection library
    // closes and reopens the socket on them, which arrives as disconnect and connect.)
    socket.on('state', syncClock);
    socket.on('state', showMeetingName);
    // Reactions from the room float up this screen (bigger on the shared board)
    socket.on('reactions', (counts) => {
      if (!counts || typeof counts !== 'object') return;
      // Big on the shared board; small and off to one side for the person running the meeting
      const page = document.body.classList;
      const how = page.contains('page-board') ? { scale: 2 } : (page.contains('page-admin') ? { scale: 0.8, from: 72, to: 96 } : {});
      for (const [key, n] of Object.entries(counts)) Fun.fly(key, Number(n) || 1, how);
    });
    socket.on('error_msg', (message) => {
      // The meeting was removed (expired) or never existed: send people somewhere useful.
      if (/not found|expired/i.test(String(message))) location.href = `/?missing=${encodeURIComponent(meetingId)}`;
    });
    socket.rejoin = join;
    return socket;
  }

  // Sends an event and resolves with the server's answer; never rejects.
  //   { ok: false, error: 'offline' }  nothing was sent: there is no connection
  //   { ok: false, error: 'unknown' }  it was sent but no answer came back (the connection
  //     dropped or stalled), so the server may or may not have done it. The state the page
  //     receives when it re-joins says which; callers must not assume it failed.
  function request(socket, event, payload){
    // Without a connection the message would only be queued and then dropped: say so now
    if (!socket.connected) { setOffline(true); return Promise.resolve({ ok: false, error: 'offline' }); }
    return new Promise((resolve) => {
      const engine = socket.io && socket.io.engine; // the connection this request travels on
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.off('disconnect', dropped);
        resolve(result);
      };
      const dropped = () => finish({ ok: false, error: 'unknown' });
      const timer = setTimeout(() => {
        // No answer in four seconds: this connection is dead or badly stalled even if the browser
        // has not noticed. Show it and reconnect, but only if it is still the same connection
        // (it may already have been replaced by a healthy one).
        if (socket.connected && socket.io && socket.io.engine === engine) { setOffline(true); engine.close(); }
        finish({ ok: false, error: 'unknown' });
      }, 4000);
      socket.on('disconnect', dropped);
      socket.emit(event, { meetingId, ...(payload || {}) }, (result) => finish(result || { ok: false }));
    });
  }

  // Sends an event and shows the reason if the server refuses it. Resolves with the answer.
  async function send(socket, event, payload){
    const result = await request(socket, event, payload);
    // 'stale' means another device already did it; there is nothing to tell the person
    // and 'offline' is already on screen as the connection bar
    // and 'unknown' is settled by the state that arrives after the reconnect
    if (!result.ok && !['stale', 'offline', 'unknown'].includes(result.error)) toast(errorText(result.error), 'error');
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
      const focused = document.activeElement; // selecting the text must not leave focus nowhere
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.className = 'sr-only';
      document.body.appendChild(area);
      area.select();
      try { copied = document.execCommand('copy'); } catch { copied = false; }
      area.remove();
      if (focused && document.contains(focused) && typeof focused.focus === 'function') focused.focus();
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

  // Asks a yes/no question in the page and resolves true or false. Used instead of the browser's
  // own confirm box, which freezes the page: while it is open the page cannot answer the
  // server's heartbeat, so a slow reader would come back to a dropped connection.
  function confirmDialog(message, { okLabel = 'OK', cancelLabel = 'Cancel', danger = false } = {}){
    return new Promise((resolve) => {
      const overlay = el('div', 'overlay');
      overlay.setAttribute('role', 'alertdialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-labelledby', 'confirmText');
      const box = el('div', 'dialog dialog-confirm');
      const text = el('p', 'confirm-text', message);
      text.id = 'confirmText';
      const actions = el('div', 'dialog-actions');
      const cancel = el('button', 'btn', cancelLabel); cancel.type = 'button'; cancel.id = 'confirmCancel';
      const accept = el('button', `btn ${danger ? 'btn-danger' : 'btn-primary'}`, okLabel); accept.type = 'button'; accept.id = 'confirmOk';
      actions.append(cancel, accept); box.append(text, actions); overlay.appendChild(box);
      document.body.appendChild(overlay);
      let answer = false;
      const api = dialog(overlay, { onClose: () => { overlay.remove(); resolve(answer); } });
      accept.onclick = () => { answer = true; api.close(true); };
      cancel.onclick = () => api.close();
      api.open(accept);
    });
  }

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

  // The summary's "Back to the meeting" returns to the screen this tab came from
  const screen = location.pathname.split('/').filter(Boolean)[0];
  if (['join', 'admin', 'board'].includes(screen)) { try { sessionStorage.setItem(`screen:${meetingId}`, screen); } catch { /* not remembered */ } }
  const joinUrl = `${location.origin}/join/${meetingId}`;
  // Opened as "localhost": the links shown here would not open on anyone else's device
  const localOnly = /^(localhost|127\.|\[::1\])/.test(location.hostname);
  const shortUrl = (url) => url.replace(/^https?:\/\//, '');

  // "Keep going 3 · Not sure 1 · Move on 2" for the question asked when a discussion's time is up.
  const CONTINUE_LABELS = { up: 'Keep going', neutral: 'Not sure', down: 'Move on' };
  function tallyText(tally){
    return ['up', 'neutral', 'down'].map((key) => `${CONTINUE_LABELS[key]} ${tally[key] || 0}`).join(' · ');
  }
  // How a topic's vote count is shown; hidden counts are never sent by the server.
  // (the stylesheet draws a coffee bean in front of the number)
  const votesText = (topic) => (topic.votes === null || topic.votes === undefined ? 'votes hidden' : String(topic.votes));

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
  // The sprite is copied into the page once it has loaded: icons created later (every list
  // redraw makes new ones) then need no network, so they do not go blank while offline.
  let spriteInline = false;
  fetch('/assets/icons.svg').then((res) => (res.ok ? res.text() : Promise.reject())).then((text) => {
    const sprite = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
    if (sprite.nodeName !== 'svg') return;
    sprite.setAttribute('class', 'icon-sprite');
    // Page elements already use ids such as "list" and "print": keep the icons' ids apart
    for (const symbol of sprite.querySelectorAll('symbol')) symbol.id = `icon-${symbol.id}`;
    sprite.setAttribute('aria-hidden', 'true');
    const place = () => { document.body.appendChild(document.importNode(sprite, true)); spriteInline = true; };
    if (document.body) place(); else document.addEventListener('DOMContentLoaded', place);
  }).catch(() => { /* icons keep loading from the file */ });

  function icon(name){
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(ns, 'use');
    use.setAttribute('href', spriteInline ? `#icon-${name}` : `/assets/icons.svg#${name}`);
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
  let wasExpired = null; // null until the first state: arriving at an expired timer or an ended meeting is not news
  let wasEnded = null;
  // The meeting's name, when the host gave it one: beside the code in the header and in the tab title
  const baseTitle = document.title;
  function showMeetingName(state){
    const name = (state && typeof state.name === 'string') ? state.name : '';
    let slot = document.getElementById('meetingName');
    const chip = document.querySelector('.topbar .code-chip');
    if (!slot && chip && name) {
      slot = document.createElement('span');
      slot.id = 'meetingName';
      slot.className = 'meeting-name';
      chip.after(slot);
    }
    if (slot) { slot.textContent = name; slot.title = name; slot.hidden = !name; }
    document.title = name ? `${name} · ${baseTitle}` : baseTitle;
  }

  function showPhase(state, view){
    document.body.dataset.phase = state.ended ? 'ended' : (view.phase || 'idle');
    document.body.dataset.timer = !view.phase ? 'idle' : (view.expired ? 'expired' : (view.paused ? 'paused' : 'running'));
    // Everyone can see that the clock is stopped on purpose, not frozen
    for (const badge of document.querySelectorAll('.paused-badge')) badge.hidden = !view.paused;
    // The coffee cup empties as the timer runs down, the mascot follows the mood of the
    // meeting, the chime rings once when time runs out, and the end gets confetti.
    document.body.style.setProperty('--timer-left', `${100 - view.percent}%`);
    // Full celebration only when every topic was covered; otherwise a contented ending
    Fun.setMood(state.ended ? (allCovered(state) ? 'party' : 'happy') : (!view.phase ? 'wait' : (view.expired ? 'alarm' : { create: 'happy', voting: 'think', discuss: 'talk' }[view.phase])));
    if (wasExpired === false && view.expired && Fun.soundOn()) Fun.chime();
    wasExpired = !!view.expired;
    if (wasEnded === false && state.ended && allCovered(state)) Fun.confetti();
    wasEnded = !!state.ended;
    const stepper = document.getElementById('stepper');
    let current = STEPS.indexOf(view.phase);
    let reached = current;
    if (current === -1) {
      // No timer running. The step that last ran is finished, except that between two
      // topics the meeting is still discussing; once nothing is left, all three are done.
      if (state.ended) reached = STEPS.length;
      else if (!(state.topics || []).length) reached = 0; // nothing has been collected (or everything was deleted)
      else if (state.lastPhase === 'discuss') {
        if (anythingLeft(state)) { current = 2; reached = 2; } else reached = STEPS.length;
      }
      else if (state.lastPhase) reached = STEPS.indexOf(state.lastPhase) + 1;
      else reached = 0;
    }
    for (const item of (stepper ? stepper.children : [])) {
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

  // Topics the meeting fully got through (a topic cut short by the end is only partly discussed)
  const discussedCount = (state) => (state.topics || []).filter((t) => t.column === 'done' && !t.partly).length;
  const partlyCount = (state) => (state.topics || []).filter((t) => t.partly).length;
  const allCovered = (state) => (state.topics || []).length > 0 && discussedCount(state) === state.topics.length;

  // "A similar topic already exists": the same words ignoring case, spacing, punctuation and
  // accents, or nearly the same set of words (the server's rule, see similarTitles)
  const topicKey = (title) => String(title || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/(\d)[.,:/](?=\d)/g, '$1x').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  function similarTitles(a, b){
    const x = topicKey(a); const y = topicKey(b);
    if (!x || !y) return false;
    if (x === y) return true;
    const wx = new Set(x.split(' ')); const wy = new Set(y.split(' '));
    if (wx.size < 3 || wy.size < 3) return false;
    // Numbers carry meaning ("standup at 9" is not "standup at 10", "from 9 to 10" is not
    // "from 10 to 9", "1.2" is not "2.1"): the same numbers, in the same order
    const numbers = (key) => key.split(' ').filter((w) => /\d/.test(w)).join(' ');
    if (numbers(x) !== numbers(y)) return false;
    let shared = 0;
    for (const w of wx) if (wy.has(w)) shared += 1;
    return shared / (wx.size + wy.size - shared) >= 0.75;
  }

  // Each topic keeps one paper colour wherever it is shown
  function noteClass(id){
    let sum = 0;
    for (const ch of String(id)) sum = (sum + ch.charCodeAt(0)) % 997;
    return `note-${sum % 5}`;
  }
  // Fills `container` with the faces of the people in the room
  function showPeople(container, state, max){
    if (!container) return;
    const key = JSON.stringify([state.people, state.totals && state.totals.participants]);
    if (container.dataset.key === key) return; // unchanged: do not redraw on every vote
    container.dataset.key = key;
    container.textContent = '';
    // Names are sent once enough people have joined; before that there is only the count
    const people = state.people || [];
    if (people.length) container.appendChild(Fun.chips(people, people.length, max || 8));
  }
  const react = (socket, emoji) => request(socket, 'react', { emoji });

  function plural(n, word){ return `${n} ${word}${n === 1 ? '' : 's'}`; }

  return { meetingId, showMeetingName, joinUrl, localOnly, shortUrl, confirm: confirmDialog, similarTitles, discussedCount, partlyCount, allCovered, noteClass, showPeople, react, now, syncClock, timerView, formatClock, connect, request, send, sortTopics, copyText, dialog, anyDialogOpen, qrSvg, showQr, plural, tallyText, votesText, formatDuration, timeSpent, tickTimeSpent, icon, el, showPhase, isOffline, idleLabel, CONTINUE_LABELS, PHASE_NAMES };
})();
