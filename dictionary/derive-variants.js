'use strict';

// Optional source preparation, not part of the offline dictionary build.
// Inputs: Wordnik's pinned text file and an extracted WordNet 3.0 dict directory.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { RegExpMatcher, englishDataset, englishRecommendedTransformers } = require('obscenity');

const [wordnikFile, indexDir] = process.argv.slice(2);
if (!wordnikFile || !indexDir) throw new Error('Usage: node dictionary/derive-variants.js WORDNIK_FILE WORDNET_DICT_DIR');
const root = path.join(__dirname, '..');
const sha = data => crypto.createHash('sha256').update(data).digest('hex');
const input = fs.readFileSync(wordnikFile);
if (sha(input) !== 'bfd1b4eb4ade1ba81e84c7e24248b9a1aecec9d9baa427453b367a83e30e0451') {
  throw new Error('Unexpected Wordnik file hash');
}
const dictionary = new Set(input.toString('utf8').split(/\r?\n/).map(s => s.replace(/^"|"$/g, '')));
const historical = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'legacy-categories.json.gz'))));
const existing = new Set(Object.keys(historical));
for (const file of ['demonyms.txt', 'dictionary/curated-inflections.txt', 'dictionary/curated-modern.txt', 'dictionary/curated-general.txt']) {
  for (const word of fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/)) {
    if (/^[a-z]{3,12}$/.test(word)) existing.add(word);
  }
}
const indexes = new Map();
const indexHashes = {
  noun: 'a490d99d93d017bf4822fe2f0ffa51fd73911ce271dc7535fade21f8814b5a04',
  verb: 'c7c79b558d787f1e31c6f8b3eeadb8fcbb26a64545ecc1241e21d9b61f95ee8e',
  adj: '42f58dda2c7cff66eb8fa55ba62e0a873a9b3f43c878e8201108f5dab6dcff28',
  adv: '6f5465ed5758fe9c8a2f7ec17b1300f3aa875756c70ff7cba162f7e71bcf88ea'
};
for (const pos of ['noun', 'verb', 'adj', 'adv']) {
  const bytes = fs.readFileSync(path.join(indexDir, `index.${pos}`));
  if (sha(bytes) !== indexHashes[pos]) throw new Error(`Unexpected WordNet index.${pos} hash`);
  const data = bytes.toString('utf8');
  const index = new Map();
  for (const line of data.split('\n')) {
    if (!line || line[0] === ' ') continue;
    const fields = line.trim().split(/\s+/);
    const pointers = Number(fields[3]);
    if (!Number.isInteger(pointers)) continue;
    index.set(fields[0], new Set(fields.slice(6 + pointers)));
  }
  indexes.set(pos, index);
}
const matcher = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });
const extra = new Set(['cips', 'kcabtew', 'scips', 'skcabtew'].map(s => [...s].reverse().join('')));
// Exclude explicit sexual terms that pass the generic matcher's rules.
const sensitiveRoots = ['sodomise', 'sodomize'];
const allowed = word => /^[a-z]{3,12}$/.test(word) && dictionary.has(word) &&
  !existing.has(word) && !matcher.hasMatch(word) && !extra.has(word) &&
  !sensitiveRoots.some(root => word.startsWith(root.slice(0, -1)));

const rules = [['our', 'or'], ['ise', 'ize'], ['yse', 'yze'],
  ['isation', 'ization'], ['iser', 'izer'], ['ising', 'izing'],
  ['ised', 'ized'], ['re', 'er'], ['ll', 'l'], ['ae', 'e'], ['oe', 'e']];
const results = new Set();
for (const [pos, index] of indexes) {
  for (const [word, senses] of index) {
    if (!allowed(word)) continue;
    for (const [from, to] of rules) {
      for (let i = word.indexOf(from); i !== -1; i = word.indexOf(from, i + 1)) {
        const base = word.slice(0, i) + to + word.slice(i + from.length);
        const baseSenses = index.get(base);
        if (!existing.has(base) || !baseSenses || ![...senses].some(sense => baseSenses.has(sense))) continue;
        results.add(word);
        if (pos !== 'verb') continue;
        for (const suffix of ['s', 'ed', 'ing']) {
          const variants = [[word + suffix, base + suffix]];
          if (word.endsWith('e') && base.endsWith('e')) {
            variants.push([word.slice(0, -1) + suffix, base.slice(0, -1) + suffix]);
          }
          for (const [variant, known] of variants) {
            if (existing.has(known) && allowed(variant)) results.add(variant);
          }
        }
      }
    }
  }
}
process.stdout.write('# Derived spelling variants; see dictionary/README.md for provenance.\n' +
  [...results].sort().join('\n') + '\n');
