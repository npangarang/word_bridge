'use strict';

// Optional preparation from WordNet 3.0 index data, never run by the build.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dir = process.argv[2];
if (!dir) throw new Error('Usage: node dictionary/derive-long-pos.js WORDNET_DICT_DIR');
const hashes = {
  noun: 'a490d99d93d017bf4822fe2f0ffa51fd73911ce271dc7535fade21f8814b5a04',
  verb: 'c7c79b558d787f1e31c6f8b3eeadb8fcbb26a64545ecc1241e21d9b61f95ee8e',
  adj: '42f58dda2c7cff66eb8fa55ba62e0a873a9b3f43c878e8201108f5dab6dcff28'
};
const excHashes = {
  noun: '2b5d675c380b39ecf595af9fa9d4e7feb1d58c643b0bff08c40ed5bfe41fab7a',
  verb: 'dbbcf9a601b2d77e934e413b91d90e88ec7f933a8b77cfc00602a923b891b42c',
  adj: '8824cc24bbedd797b9702316b27f07cd4c2b76b629539f0a1276f03926758016'
};
const scowl = new Set(fs.readFileSync(path.join(__dirname, '../words_scowl70.txt'), 'utf8')
  .split(/\r?\n/).map(s => s.trim().toLowerCase()).filter(s => /^[a-z]{13,20}$/.test(s)));
const words = new Set();
for (const [pos, expected] of Object.entries(hashes)) {
  const data = fs.readFileSync(path.join(dir, `index.${pos}`));
  if (crypto.createHash('sha256').update(data).digest('hex') !== expected) throw new Error(`Unexpected index.${pos} hash`);
  const lemmas = new Set();
  for (const line of data.toString('utf8').split('\n')) {
    if (!line || line[0] === ' ') continue;
    const word = line.split(' ')[0];
    lemmas.add(word);
    if (scowl.has(word)) words.add(word);
  }
  const exceptions = fs.readFileSync(path.join(dir, `${pos}.exc`));
  if (crypto.createHash('sha256').update(exceptions).digest('hex') !== excHashes[pos]) throw new Error(`Unexpected ${pos}.exc hash`);
  for (const line of exceptions.toString('utf8').split('\n')) {
    const [inflection, ...bases] = line.trim().split(/\s+/);
    if (scowl.has(inflection) && bases.some(base => lemmas.has(base))) words.add(inflection);
  }
}
process.stdout.write('# WordNet 3.0 long SCOWL lemmas and exceptions; see dictionary/README.md.\n' +
  [...words].sort().join('\n') + '\n');
