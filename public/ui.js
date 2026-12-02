// Lightweight UI helpers: toast notifications and plain-language error text.
// Styles are in /css/app.css (nothing is injected, so the page's Content-Security-Policy can forbid inline styles).
(function(){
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
      // The same message again (five topics added in a row) refreshes the one showing
      // instead of stacking copies over the page
      const same = Array.from(getHost().children).find((node) => node.textContent === message && node.classList.contains(type) && !node.classList.contains('leaving'));
      const t = same || document.createElement('div');
      if (!same) {
        t.className = `toast ${type}`;
        t.textContent = message;
        getHost().appendChild(t);
      }
      clearTimeout(t.leaveTimer); clearTimeout(t.removeTimer);
      t.leaveTimer = setTimeout(() => { t.classList.add('leaving'); }, Math.max(0, timeoutMs - 300));
      t.removeTimer = setTimeout(() => { t.remove(); }, timeoutMs);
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
    time_up: 'Time is up.',
    offline: 'No connection right now. Try again when it is back.',
    invalid_name: 'That name cannot be used. Try letters or numbers.',
    slow_down: 'One at a time!',
    nothing_to_undo: 'Too late to undo that.',
    same_topic: 'Choose a different topic to merge with.',
    meeting_ended: 'The meeting has ended.',
    reactions_off: 'The host has switched reactions off.',
    not_discussing: 'Reactions are for when a topic is being discussed.',
    invalid_number: 'Please enter a number.',
  };
  window.errorText = function(code){ return ERRORS[code] || 'That did not work. Please try again.'; };
})();
