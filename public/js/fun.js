// The playful layer: the mascot, confetti, flying reactions, an optional chime, and the
// faces of who is in the room. Nothing here is needed to run a meeting; all of it is skipped
// for people who ask their device for less motion.
window.Fun = (function(){
  const reduced = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const rand = (min, max) => min + Math.random() * (max - min);

  // ----- Mascot -----
  // One cup, six moods. The mood is a data attribute; the stylesheet shows the matching mouth.
  const MASCOT = `<svg xmlns="http://www.w3.org/2000/svg" class="mascot" viewBox="0 0 120 120" aria-hidden="true" focusable="false">
    <g class="m-all">
      <path class="m-steam" d="M44 27c-5-6 5-9 0-16"/>
      <path class="m-steam" d="M64 27c-5-6 5-9 0-16"/>
      <ellipse class="m-saucer" cx="56" cy="104" rx="46" ry="8"/>
      <path class="m-handle" d="M88 54h7a13 13 0 0 1 0 26h-9"/>
      <path class="m-cup" d="M22 40h68v34a26 26 0 0 1-26 26H48a26 26 0 0 1-26-26z"/>
      <ellipse class="m-coffee" cx="56" cy="40" rx="34" ry="7"/>
      <circle class="m-cheek" cx="35" cy="75" r="6"/>
      <circle class="m-cheek" cx="77" cy="75" r="6"/>
      <circle class="m-eye" cx="43" cy="64" r="4.6"/>
      <circle class="m-eye" cx="69" cy="64" r="4.6"/>
      <path class="m-line" data-m="happy" d="M47 74q9 9 18 0"/>
      <path class="m-line" data-m="wait" d="M49 77q7 3 14 0"/>
      <path class="m-line" data-m="think" d="M47 78q4.5-5 9 0t9 0"/>
      <ellipse class="m-fill" data-m="talk" cx="56" cy="78" rx="6.5" ry="5.5"/>
      <circle class="m-fill" data-m="alarm" cx="56" cy="79" r="6"/>
      <path class="m-line m-outside" data-m="alarm" d="M104 26v13M104 47v1"/>
      <path class="m-fill" data-m="party" d="M44 72h24a12 12 0 0 1-24 0z"/>
      <path class="m-tongue" data-m="party" d="M50 80a6.5 4 0 0 1 12 0a9 6 0 0 1-12 0z"/>
      <path class="m-line m-outside" data-m="party" d="M104 18l3 7 7 3-7 3-3 7-3-7-7-3 7-3z"/>
    </g>
  </svg>`;
  function mascot(mood, className){
    const svg = document.importNode(new DOMParser().parseFromString(MASCOT, 'image/svg+xml').documentElement, true);
    svg.setAttribute('data-mood', mood || 'happy');
    if (className) for (const name of className.split(' ')) svg.classList.add(name);
    return svg;
  }
  // <span data-mascot="happy" data-mascot-class="mascot-lg"></span> in a page becomes the mascot
  function mount(){
    for (const slot of document.querySelectorAll('[data-mascot]')) slot.replaceWith(mascot(slot.dataset.mascot, slot.dataset.mascotClass));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  function setMood(mood){
    for (const svg of document.querySelectorAll('svg.mascot:not([data-fixed])')) {
      if (svg.getAttribute('data-mood') !== mood) svg.setAttribute('data-mood', mood);
    }
  }

  // ----- Confetti and reactions -----
  function layer(className){
    let node = document.querySelector(`.${className}`);
    if (!node) {
      node = document.createElement('div');
      node.className = className;
      node.setAttribute('aria-hidden', 'true');
      document.body.appendChild(node);
    }
    return node;
  }
  function confetti(count){
    if (reduced()) return;
    const host = layer('confetti-layer');
    if (host.childElementCount > 0) return; // one burst at a time
    for (let i = 0; i < (count || 90); i += 1) {
      const piece = document.createElement('span');
      piece.className = `confetti c${i % 6}${i % 4 === 0 ? ' round' : ''}`;
      piece.style.setProperty('--x', `${rand(0, 100)}%`);
      piece.style.setProperty('--dur', `${rand(2.2, 3.8)}s`);
      piece.style.setProperty('--delay', `${rand(0, 0.9)}s`);
      piece.style.setProperty('--drift', `${rand(-90, 90)}px`);
      piece.style.setProperty('--spin', `${rand(360, 900)}deg`);
      host.appendChild(piece);
      setTimeout(() => piece.remove(), 5200);
    }
  }
  const EMOJI = { up: '👍', heart: '❤️', laugh: '😂', think: '🤔', clap: '👏', coffee: '☕' };
  const EMOJI_NAMES = { up: 'Thumbs up', heart: 'Love it', laugh: 'Ha ha', think: 'Hmm', clap: 'Applause', coffee: 'Coffee break' };
  // A reaction floats up the screen. `scale` makes them bigger (the shared board) or smaller;
  // `from` and `to` keep them to one part of the width, in percent.
  function fly(key, count, { scale = 1, from = 6, to = 90 } = {}){
    if (!EMOJI[key]) return;
    const host = layer('fly-layer');
    // Less motion asked for: the reaction shows for a moment in a corner instead of flying
    if (reduced()) {
      const still = document.createElement('span');
      still.className = 'fly still';
      still.textContent = EMOJI[key];
      host.textContent = '';
      host.appendChild(still);
      setTimeout(() => still.remove(), 1400);
      return;
    }
    for (let i = 0; i < Math.min(count || 1, 12); i += 1) {
      const one = document.createElement('span');
      one.className = 'fly';
      one.textContent = EMOJI[key];
      one.style.setProperty('--x', `${rand(from, to)}%`);
      one.style.setProperty('--size', `${rand(1.7, 2.9) * scale}rem`);
      one.style.setProperty('--dur', `${rand(2, 3.3)}s`);
      one.style.setProperty('--drift', `${rand(-60, 60)}px`);
      host.appendChild(one);
      setTimeout(() => one.remove(), 3600);
    }
  }

  // ----- Chime when time is up (off until someone turns it on) -----
  const SOUND_KEY = 'cafeLeanSound';
  let audio = null;
  function soundOn(){ try { return localStorage.getItem(SOUND_KEY) === 'on'; } catch { return false; } }
  function chime(){
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
      const start = audio.currentTime;
      [659.25, 880, 1318.5].forEach((frequency, i) => {
        const tone = audio.createOscillator();
        const volume = audio.createGain();
        const at = start + i * 0.17;
        tone.type = 'sine';
        tone.frequency.value = frequency;
        volume.gain.setValueAtTime(0.0001, at);
        volume.gain.exponentialRampToValueAtTime(0.22, at + 0.02);
        volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.6);
        tone.connect(volume).connect(audio.destination);
        tone.start(at);
        tone.stop(at + 0.65);
      });
    } catch { /* no sound on this device */ }
  }
  // Wires a button that turns the chime on and off. Turning it on plays it once, which is
  // also what lets the browser play it later without another tap.
  function soundToggle(button){
    if (!button) return;
    const show = () => {
      const on = soundOn();
      if (button.getAttribute('role') === 'switch') {
        button.setAttribute('aria-checked', String(on));
        button.querySelector('.switch-state').textContent = on ? 'On' : 'Off';
        const icon = button.querySelector('use');
        if (icon) icon.setAttribute('href', `/assets/icons.svg#${on ? 'bell' : 'bell-off'}`);
        return;
      }
      button.setAttribute('aria-pressed', String(on));
      // A button that shows its own words is named by them; an icon-only one needs a label
      const label = button.querySelector('.sound-label');
      if (label) button.removeAttribute('aria-label');
      else button.setAttribute('aria-label', on ? 'Chime when time is up: on' : 'Chime when time is up: off');
      button.title = on ? 'Chime when time is up: on' : 'Chime when time is up: off';
      const use = button.querySelector('use');
      if (use) use.setAttribute('href', `/assets/icons.svg#${on ? 'bell' : 'bell-off'}`);
      if (label) label.textContent = on ? 'Chime on' : 'Chime off';
    };
    button.addEventListener('click', () => {
      const next = !soundOn();
      try { localStorage.setItem(SOUND_KEY, next ? 'on' : 'off'); } catch { /* not remembered */ }
      if (next) chime();
      show();
      if (typeof toast === 'function') toast(next ? 'Chime on: it dings when time is up.' : 'Chime off.', 'info', 3000);
    });
    show();
  }

  // ----- Who is here -----
  // (Array.from keeps an emoji or an accented letter whole)
  const initials = (name) => String(name || '').split(' ').filter(Boolean).slice(0, 2).map((word) => Array.from(word)[0]).join('').toUpperCase();
  function face(person){
    const node = document.createElement('span');
    node.className = `face hue-${Number(person.hue) || 0}`;
    node.textContent = initials(person.name);
    node.title = person.name;
    return node;
  }
  // A row of overlapping faces, then "+12" for the ones that do not fit
  function faces(people, total, max){
    const row = document.createElement('span');
    row.className = 'faces';
    const shown = (people || []).slice(0, max || 8);
    for (const person of shown) row.appendChild(face(person));
    const rest = Math.max(0, (total || 0) - shown.length);
    if (rest > 0) {
      const more = document.createElement('span');
      more.className = 'face more';
      more.textContent = `+${rest}`;
      row.appendChild(more);
    }
    return row;
  }

  // Names next to the faces, for screens with room for them (the board, the facilitator)
  function chips(people, total, max){
    const row = document.createElement('span');
    row.className = 'chips';
    const shown = (people || []).slice(0, max || 8);
    for (const person of shown) {
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.appendChild(face(person));
      const name = document.createElement('span');
      name.className = 'chip-name';
      name.textContent = person.name;
      chip.appendChild(name);
      row.appendChild(chip);
    }
    const rest = Math.max(0, (total || 0) - shown.length);
    if (rest > 0) {
      const more = document.createElement('span');
      more.className = 'chip chip-more';
      more.textContent = `+${rest} more`;
      row.appendChild(more);
    }
    return row;
  }

  return { mascot, mount, setMood, confetti, fly, chime, soundOn, soundToggle, face, faces, chips, EMOJI, EMOJI_NAMES, reduced };
})();
