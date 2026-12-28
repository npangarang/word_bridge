'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const zlib = require('node:zlib');
const { RegExpMatcher, englishDataset, englishRecommendedTransformers } = require('obscenity');
const { createGameServer } = require('../server');
const { connectRegistered, ManualClock } = require('./helpers/socket-client');
const lookup = require('../word_lookup.json');
const categories = require('../word_categories.json');
const root = path.resolve(__dirname, '..');

test('dictionary artifacts are complete, deduplicated and preserve category semantics', () => {
  const seen = new Set();
  for (const [key, words] of Object.entries(lookup)) {
    assert.deepEqual(words, [...words].sort());
    for (const word of words) {
      assert.match(word, /^[a-z]{3,20}$/);
      assert.equal(word[0] + word.at(-1), key);
      assert.equal(seen.has(word), false, `duplicate ${word}`);
      seen.add(word);
      assert.ok(Array.isArray(categories[word]), `missing categories for ${word}`);
    }
  }
  assert.equal(Object.keys(categories).length, seen.size);
  const previous = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root, 'dictionary/legacy-categories.json.gz'))));
  for (const [word, cats] of Object.entries(previous)) {
    assert.deepEqual(categories[word], cats, `existing categories changed for ${word}`);
  }
  for (const word of ['arab', 'arabic', 'american', 'palestinian', 'israeli', 'japanese', 'french',
    'arabs', 'americans', 'frenchmen', 'doomscroll', 'bioprinting', 'rewilding', 'upskilling',
    'colour', 'honour', 'theatre', 'organise', 'organised', 'organising',
    'international', 'communication', 'understanding', 'relationships',
    'extraordinary', 'possibilities', 'entertainment', 'environmental']) {
    assert.ok(seen.has(word), word);
  }
  for (const word of ['arab', 'arabic', 'arabs', 'americans', 'frenchmen', 'doomscroll', 'bioprinting'])
    assert.ok(categories[word].includes('noun_adj_verb'), word);
  for (const word of ['international', 'communication', 'understanding', 'relationships',
    'extraordinary', 'possibilities', 'entertainment', 'environmental'])
    assert.ok(categories[word].includes('noun_adj_verb'), word);
  // This WordNet adverb-only lemma is not mechanically tagged as a noun.
  assert.deepEqual(categories.absentmindedly, []);
  assert.ok(categories.france.includes('countries'));
  assert.ok(categories.texas.includes('us_states'));
  assert.ok(categories.chicago.includes('us_cities'));
  assert.ok(lookup.at.includes('adrift'));
  assert.ok(categories.adrift.includes('noun_adj_verb'));
  assert.equal(lookup.at.includes('azzzzt'), false);
  for (const word of ['azzzzzb', 'nigger', 'wetback', 'sodomise', 'sodomised']) assert.equal(seen.has(word), false);
  const matcher = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });
  for (const word of fs.readFileSync(path.join(root, 'dictionary/wordnet-wordnik-variants.txt'), 'utf8').split(/\r?\n/)) {
    if (!word || word.startsWith('#')) continue;
    assert.equal(matcher.hasMatch(word), false, `filtered variant ${word}`);
    assert.ok(seen.has(word), `missing variant ${word}`);
  }
});

test('offline build reproduces the checked-in artifacts byte for byte', (t) => {
  const base = process.env.TMPDIR || path.join(root, '.cache', 'wb-mobile', 'round-v2');
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'dictionary-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const file of ['words_scowl70.txt', 'countries.txt', 'us_states.txt', 'us_cities.txt', 'demonyms.txt']) {
    fs.copyFileSync(path.join(root, file), path.join(dir, file));
  }
  fs.cpSync(path.join(root, 'dictionary'), path.join(dir, 'dictionary'), { recursive: true });
  const result = spawnSync(process.execPath, [path.join(root, 'build_lookup.js')], { cwd: dir, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  for (const file of ['word_lookup.json', 'word_categories.json']) {
    assert.deepEqual(fs.readFileSync(path.join(dir, file)), fs.readFileSync(path.join(root, file)), file);
  }
});

for (const [valid, pair, nonsense, nounOnly] of [['Arab', 'ab', 'azzzzzb'], ['Colour', 'cr', 'czzzzzr'], ['international', 'il', 'izzzzzl'], ['buckminsterfullerene', 'be', 'bzzzzze'], ['absolutization', 'an', 'azzzzzn'], ['international', 'il', 'izzzzzl', true], ['ADRIFT', 'at', 'azzzzt'], ['ADRIFT', 'at', 'azzzzt', true]]) {
test(`real server accepts ${valid}${nounOnly ? ' with noun category selected' : ''} and rejects a matching nonsense word`, async (t) => {
  const clock = new ManualClock();
  const server = createGameServer({ now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, logger: null });
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.close();
    await server.close();
  });
  const address = await server.listen(0, '127.0.0.1');
  const url = `http://127.0.0.1:${address.port}`;
  const a = await connectRegistered(url, 'Alice');
  clients.push(a.client);
  const b = await connectRegistered(url, 'Bob');
  clients.push(b.client);
  a.client.emit('createRoom');
  const room = await a.client.waitFor('roomCreated');
  b.client.emit('joinRoom', { code: room.code });
  await b.client.waitFor('roomJoined');
  if (nounOnly) {
    a.client.emit('updateCategories', { noun_adj_verb: true, countries: false, us_states: false, us_cities: false });
    await a.client.waitFor('categoriesUpdated');
  }
  for (const player of [a, b]) {
    player.client.emit('readyUp');
    await player.client.waitFor('playerLobbyReady', data => data.playerId === player.confirmed.playerId);
  }
  // The server draws from insertion-ordered, sorted lookup keys.
  const keys = Object.keys(lookup).filter(key => !nounOnly ||
    lookup[key].some(word => categories[word].includes('noun_adj_verb')));
  const originalRandom = Math.random;
  let round;
  try {
    Math.random = () => (keys.indexOf(pair) + 0.5) / keys.length;
    a.client.emit('startGame');
    round = await a.client.waitFor('roundStart');
  } finally {
    Math.random = originalRandom;
  }
  assert.equal(round.startLetter + round.endLetter, pair.toUpperCase());
  a.client.emit('submitWord', { word: 'a'.repeat(21), matchId: round.matchId, round: round.round });
  assert.equal((await a.client.waitFor('error')).code, 'invalid_submission');
  a.client.emit('submitWord', { word: valid, matchId: round.matchId, round: round.round });
  b.client.emit('submitWord', { word: nonsense, matchId: round.matchId, round: round.round });
  const end = await a.client.waitFor('roundEnd');
  assert.equal(end.results.find(r => r.playerId === a.confirmed.playerId).isValid, true);
  assert.equal(end.results.find(r => r.playerId === b.confirmed.playerId).isValid, false);
});
}

test('production server excludes AT from the pair pool when nouns are disabled', async (t) => {
  const enabled = ['countries', 'us_states', 'us_cities'];
  assert.ok(lookup.at.length > 0);
  assert.equal(lookup.at.some(word => categories[word].some(cat => enabled.includes(cat))), false);
  const keys = Object.keys(lookup).filter(key =>
    lookup[key].some(word => categories[word].some(cat => enabled.includes(cat))));
  assert.ok(keys.length > 0);
  assert.equal(keys.includes('at'), false);
  const clock = new ManualClock();
  const server = createGameServer({ now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, logger: null });
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.close();
    await server.close();
  });
  const address = await server.listen(0, '127.0.0.1');
  const url = `http://127.0.0.1:${address.port}`;
  const a = await connectRegistered(url, 'Alice');
  clients.push(a.client);
  const b = await connectRegistered(url, 'Bob');
  clients.push(b.client);
  a.client.emit('createRoom');
  const room = await a.client.waitFor('roomCreated');
  b.client.emit('joinRoom', { code: room.code });
  await b.client.waitFor('roomJoined');
  a.client.emit('updateCategories', { noun_adj_verb: false, countries: true, us_states: true, us_cities: true });
  await a.client.waitFor('categoriesUpdated');
  for (const player of [a, b]) {
    player.client.emit('readyUp');
    await player.client.waitFor('playerLobbyReady', data => data.playerId === player.confirmed.playerId);
  }
  // Probe the index AT would occupy in the unfiltered catalog.
  const draw = (Object.keys(lookup).indexOf('at') + 0.5) / Object.keys(lookup).length;
  const originalRandom = Math.random;
  let round;
  try {
    Math.random = () => draw;
    a.client.emit('startGame');
    round = await a.client.waitFor('roundStart');
  } finally {
    Math.random = originalRandom;
  }
  assert.equal(round.startLetter + round.endLetter, keys[Math.floor(draw * keys.length)].toUpperCase());
  assert.notEqual(round.startLetter + round.endLetter, 'AT');
});

test('unchanged server rejects ADRIFT on an AT pair available through a fixture category', async (t) => {
  // Keep the copied server under the project so its dependencies still resolve.
  const scratch = process.env.TMPDIR && path.resolve(process.env.TMPDIR);
  const base = scratch?.startsWith(root + path.sep) ? scratch : path.join(root, '.cache', 'wb-mobile', 'round-v2');
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'adrift-fixture-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.copyFileSync(path.join(root, 'server.js'), path.join(dir, 'server.js'));
  fs.writeFileSync(path.join(dir, 'word_lookup.json'), JSON.stringify({ at: ['adrift', 'art'] }));
  fs.writeFileSync(path.join(dir, 'word_categories.json'), JSON.stringify({
    adrift: categories.adrift, art: ['countries'] // Test-only tag, not a production classification.
  }));
  assert.deepEqual(categories.adrift, ['noun_adj_verb']);
  const fixtureServer = require(path.join(dir, 'server.js'));
  const clock = new ManualClock();
  const server = fixtureServer.createGameServer({ now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, logger: null });
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.close();
    await server.close();
  });
  const address = await server.listen(0, '127.0.0.1');
  const url = `http://127.0.0.1:${address.port}`;
  const a = await connectRegistered(url, 'Alice');
  clients.push(a.client);
  const b = await connectRegistered(url, 'Bob');
  clients.push(b.client);
  a.client.emit('createRoom');
  const room = await a.client.waitFor('roomCreated');
  b.client.emit('joinRoom', { code: room.code });
  await b.client.waitFor('roomJoined');
  a.client.emit('updateCategories', { noun_adj_verb: false, countries: true, us_states: false, us_cities: false });
  await a.client.waitFor('categoriesUpdated');
  for (const player of [a, b]) {
    player.client.emit('readyUp');
    await player.client.waitFor('playerLobbyReady', data => data.playerId === player.confirmed.playerId);
  }
  a.client.emit('startGame');
  const round = await a.client.waitFor('roundStart');
  assert.equal(round.startLetter + round.endLetter, 'AT');
  a.client.emit('submitWord', { word: 'ADRIFT', matchId: round.matchId, round: round.round });
  assert.equal((await a.client.waitFor('error')).code, 'category_mismatch');
  a.client.emit('submitWord', { word: 'art', matchId: round.matchId, round: round.round });
  b.client.emit('submitWord', { word: 'azzzzt', matchId: round.matchId, round: round.round });
  const end = await a.client.waitFor('roundEnd');
  const { word, isValid, points, bonus, priorScore, totalScore } =
    end.results.find(r => r.playerId === a.confirmed.playerId);
  assert.deepEqual({ word, isValid, points, bonus, priorScore, totalScore }, {
    word: 'art', isValid: true, points: 4, bonus: 1, priorScore: 0, totalScore: 4
  });
  assert.equal(end.results.find(r => r.playerId === b.confirmed.playerId).isValid, false);
});

test('server applies category filtering to the curated demonym', async (t) => {
  const clock = new ManualClock();
  const server = createGameServer({ now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, logger: null });
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.close();
    await server.close();
  });
  const address = await server.listen(0, '127.0.0.1');
  const url = `http://127.0.0.1:${address.port}`;
  const a = await connectRegistered(url, 'Alice');
  clients.push(a.client);
  const b = await connectRegistered(url, 'Bob');
  clients.push(b.client);
  a.client.emit('createRoom');
  const room = await a.client.waitFor('roomCreated');
  b.client.emit('joinRoom', { code: room.code });
  await b.client.waitFor('roomJoined');
  a.client.emit('updateCategories', { noun_adj_verb: false, countries: true, us_states: false, us_cities: false });
  await a.client.waitFor('categoriesUpdated');
  for (const player of [a, b]) {
    player.client.emit('readyUp');
    await player.client.waitFor('playerLobbyReady', data => data.playerId === player.confirmed.playerId);
  }
  // Country-only pair selection includes AN (for example, "afghanistan");
  // derive its actual filtered position from the same published artifacts.
  const keys = Object.keys(lookup).filter(key =>
    lookup[key].some(word => categories[word].includes('countries')));
  assert.ok(keys.includes('an'));
  const originalRandom = Math.random;
  let round;
  try {
    Math.random = () => (keys.indexOf('an') + 0.5) / keys.length;
    a.client.emit('startGame');
    round = await a.client.waitFor('roundStart');
  } finally {
    Math.random = originalRandom;
  }
  assert.equal(round.startLetter + round.endLetter, 'AN');
  assert.deepEqual(categories.absolutization, []);
  a.client.emit('submitWord', { word: 'absolutization', matchId: round.matchId, round: round.round });
  assert.equal((await a.client.waitFor('error')).code, 'category_mismatch');
  a.client.emit('submitWord', { word: 'arabian', matchId: round.matchId, round: round.round });
  const error = await a.client.waitFor('error');
  assert.equal(error.code, 'category_mismatch');
});
