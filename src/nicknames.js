// A friendly name and colour for everyone in the room, so "12 people" becomes faces.
// It is worked out from the participant id with a one-way hash: the same person keeps the
// same name for the whole meeting, and the name says nothing about who they are or what
// they added or voted for (topics and votes stay anonymous).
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

function nicknameFor(participantId) {
  const hash = crypto.createHash('sha256').update(`nickname:${participantId}`).digest();
  return {
    name: `${MOODS[hash.readUInt16BE(0) % MOODS.length]} ${DRINKS[hash.readUInt16BE(2) % DRINKS.length]}`,
    hue: hash[4] % COLOURS,
  };
}

// The reactions people can send while a topic is being discussed
const REACTIONS = ['up', 'heart', 'laugh', 'think', 'clap', 'coffee'];

module.exports = { nicknameFor, REACTIONS, MOODS, DRINKS, COLOURS };
