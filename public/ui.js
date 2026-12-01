// Lightweight UI helpers: toast notifications and injected styles
(function(){
  const style = document.createElement('style');
  style.textContent = `
    #toastHost { position: fixed; right: 16px; bottom: 16px; display: flex; flex-direction: column; gap: 8px; z-index: 99999; }
    .toast { min-width: 220px; max-width: 360px; color: #fff; padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.15); background: #0f1630cc; backdrop-filter: blur(6px); box-shadow: 0 6px 16px rgba(0,0,0,0.35); font: 14px/1.4 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
    .toast.success { border-color: #10b98155; background: #064e3bcc; }
    .toast.error { border-color: #ef444455; background: #7f1d1dcc; }
    .toast.info { border-color: #3b82f655; background: #0b254dcc; }
  `;
  document.head.appendChild(style);

  // This file is loaded from <head>, before <body> exists, so the host is created on first use.
  let host = null;
  function getHost(){
    if (host && host.isConnected) return host;
    host = document.createElement('div');
    host.id = 'toastHost';
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    document.body.appendChild(host);
    return host;
  }

  window.toast = function(message, type='info', timeoutMs=2800){
    try {
      const t = document.createElement('div');
      t.className = `toast ${type}`;
      t.textContent = message;
      getHost().appendChild(t);
      setTimeout(() => { t.style.opacity = '0'; t.style.transform = 'translateY(4px)'; }, Math.max(0, timeoutMs - 300));
      setTimeout(() => { t.remove(); }, timeoutMs);
    } catch (e) { /* fallback */ alert(message); }
  };

  // Plain-language text for the error codes the server returns in acknowledgements.
  const ERRORS = {
    not_authorized: 'This device is not signed in as the facilitator for this meeting.',
    not_participant: 'Could not confirm who you are. Reload the page and make sure cookies are allowed.',
    not_joined: 'Not connected to the meeting yet. Try again in a moment.',
    rate_limited: 'Slow down a little and try again.',
    voting_closed: 'Voting is not open right now.',
    no_votes_left: 'No votes remaining.',
    not_create_phase: 'Topics can only be added while topics are being collected.',
    invalid_title: 'Please type a topic first.',
    too_many_topics: 'You have added the maximum number of topics.',
    meeting_full: 'This meeting has reached its topic limit.',
    no_topic: 'There is no topic to discuss yet.',
    unknown_topic: 'That topic no longer exists.',
    not_yours: 'You can only change topics you added yourself.',
    topic_locked: 'This topic has already been voted on or discussed, so it can no longer be changed.',
    invalid_notes: 'Those notes could not be saved.',
    no_continue_vote: 'That question is closed.',
    invalid_choice: 'That answer was not understood.',
    invalid_option: 'That setting could not be changed.',
    meeting_busy: 'This meeting has reached the number of devices it can hold.',
    topic_closed: 'That topic is no longer open for votes.',
    no_vote_to_remove: 'You have no votes on that topic.',
    no_phase: 'No timer is running.',
    not_running: 'The timer is not running.',
    not_paused: 'The timer is not paused.',
    time_up: 'Time is up. Waiting for the facilitator.',
    invalid_number: 'Please enter a number.',
    timeout: 'The server did not answer. Check your connection and try again.',
  };
  window.errorText = function(code){ return ERRORS[code] || 'That did not work. Please try again.'; };
})();
