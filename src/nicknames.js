// A friendly name and colour for everyone in the room, so "12 people" becomes faces.
// It is worked out from the participant id with a keyed one-way hash: the same person keeps
// the same name for the whole meeting, and nobody without the server's secret (not even
// someone holding the state file, which stores participant ids next to topics and votes)
// can work out which name belongs to which id.
const crypto = require('crypto');

const MOODS = [
  'Zippy', 'Mellow', 'Bold', 'Cozy', 'Sunny', 'Frothy', 'Snappy', 'Dreamy', 'Peppy', 'Chill',
  'Toasty', 'Bubbly', 'Jazzy', 'Witty', 'Breezy', 'Sparkly', 'Smooth', 'Plucky', 'Nifty', 'Merry',
  'Dapper', 'Fuzzy', 'Golden', 'Minty', 'Perky', 'Silky', 'Spicy', 'Sweet', 'Velvet', 'Wild',
  'Brave', 'Clever', 'Gentle', 'Happy', 'Jolly', 'Lucky', 'Mighty', 'Quiet', 'Swift', 'Curious',
];
const DRINKS = [
  'Latte', 'Mocha', 'Espresso', 'Cortado', 'Macchiato', 'Americano', 'Cappuccino', 'Flat White', 'Chai', 'Matcha',
  'Affogato', 'Ristretto', 'Cold Brew', 'Frappe', 'Decaf', 'Doppio', 'Lungo', 'Breve', 'Oolong', 'Cocoa',
  'Biscotti', 'Croissant', 'Muffin', 'Scone', 'Bagel', 'Brownie', 'Cookie', 'Donut', 'Pretzel', 'Waffle',
  'Bean', 'Crema', 'Kettle', 'Teapot', 'Saucer', 'Sugar Cube', 'Cinnamon', 'Vanilla', 'Hazelnut', 'Caramel',
];
const COLOURS = 8; // the stylesheet has this many avatar colours (.hue-0 to .hue-7)

function nicknameFor(participantId, secret) {
  const hash = crypto.createHmac('sha256', secret).update(`nickname:${participantId}`).digest();
  return {
    name: `${MOODS[hash.readUInt16BE(0) % MOODS.length]} ${DRINKS[hash.readUInt16BE(2) % DRINKS.length]}`,
    hue: hash[4] % COLOURS,
  };
}
// Where someone sits in the list of people: fixed for the meeting and unrelated to when they
// arrived, so the list's order says nothing about who joined (or did anything) when.
function orderFor(participantId, secret) {
  return crypto.createHmac('sha256', secret).update(`order:${participantId}`).digest('hex');
}

// A name someone typed for themselves: one line, at most 24 characters, no invisible or
// direction-changing characters. Returns null when nothing usable is left.
const NAME_MAX = 24;
function cleanName(raw) {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const visible = raw.slice(0, 400).replace(/[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u115f\u1160\u2800\u3164\uffa0]/g, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ');
  const name = Array.from(visible.replace(/\s+/g, ' ').trim()).slice(0, NAME_MAX).join('').trim();
  return name || null;
}

// The reactions people can send while a topic is being discussed
const REACTIONS = ['up', 'heart', 'laugh', 'think', 'clap', 'coffee'];

module.exports = { nicknameFor, orderFor, cleanName, REACTIONS, MOODS, DRINKS, COLOURS, NAME_MAX };
