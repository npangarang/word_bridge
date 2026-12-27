# Dictionary provenance and rebuilding

Run `node build_lookup.js` from the project root with the locked npm
dependencies installed. The build uses only files in the checkout and performs
no network requests. It outputs sorted, deduplicated JSON.

* `words_scowl70.txt`, `countries.txt`, `us_states.txt`, `us_cities.txt` and
  `demonyms.txt` were already present in the repository. The first is labelled
  SCOWL 70 in the project; its exact upstream version and full attribution
  were not recorded. Do not infer a specific upstream revision or license
  from that label. The other historical lists likewise have no recorded
  upstream provenance.
* `legacy-categories.json.gz` is a deterministic gzip snapshot of the
  pre-change `word_categories.json`, not an independently licensed POS
  database. SHA-256:
  `9a3b39b904234a70195d714e02e8641bbdff801023b812332e606f4498fdb75a`.
  It preserves the shipped POS categories, avoiding the previous build's
  unpinned network download. Historical upstream POS licensing/provenance is
  not recorded; this snapshot does not resolve that historical gap.
* `curated-inflections.txt`, `curated-modern.txt`, and `curated-general.txt`
  are original curated lists contributed under the repository's MIT license
  (`../LICENSE`).
  The former contains common demonyms and their standard plurals; the latter
  contains contemporary vocabulary and attested-style inflections, especially
  computing, communication, technology and everyday life. The general list
  adds vocabulary and inflections from health, ecology, work, identity and
  other topics. Entries are
  explicit, not produced at build time by unconstrained suffix rules. The
  existing `demonyms.txt` is also now actually consumed. New curated entries
  are tagged noun/adjective/verb; existing words' tags remain unchanged and
  place tags remain additive.
* The locked `obscenity` dependency supplies the existing profanity matcher,
  subject to its own license. The existing explicit supplementary slur list
  remains in `build_lookup.js`; there is no `slurs_blacklist.txt` in the
  checkout. No demonym bypasses either filter.
* `wordnet-wordnik-variants.txt` is a derived, pinned list of 1,215
  predominantly British spelling variants and inflections. Its inputs are:
  * Wordnik's word list, commit
    `46e6215d0f90356afe9c8ba4be347e7e98cb425c`:
    `https://raw.githubusercontent.com/wordnik/wordlist/46e6215d0f90356afe9c8ba4be347e7e98cb425c/wordlist-20210729.txt`
    (SHA-256 `bfd1b4eb4ade1ba81e84c7e24248b9a1aecec9d9baa427453b367a83e30e0451`).
    Wordnik's MIT notice is in `WORDNIK-LICENSE.txt`.
  * Princeton WordNet 3.0:
    `https://wordnetcode.princeton.edu/3.0/WordNet-3.0.tar.gz`
    (SHA-256 `640db279c949a88f61f851dd54ebbb22d003f8b90b85267042ef85a3781d3a52`).
    WordNet 3.0 Copyright 2006 by Princeton University. All rights reserved.
    Its database license and required notices are in `WORDNET-LICENSE.txt`.

  To reproduce the derived list, obtain those exact data files separately,
  extract only `WordNet-3.0/dict/index.noun`, `index.verb`, `index.adj` and
  `index.adv` into a local directory, then run:

  ```
  node dictionary/derive-variants.js WORDNIK_FILE WORDNET_DICT_DIR > variants.txt
  ```

  Compare `variants.txt` with the committed derived file. The script verifies
  the Wordnik and individual WordNet index hashes; it does not download or
  execute source data. It matches spelling-rule candidates against both
  sources, requiring the known existing spelling and candidate to share an
  actual WordNet synset in the same part of speech. Verb inflections must
  also be individually listed by Wordnik and have the corresponding
  existing spelling. The existing profanity matcher and supplementary exact
  exclusions are applied, with additional explicit sexual-term exclusions.
  The resulting vocabulary includes common forms such as `colour`, `theatre`,
  `honour`, `organise`, and `organised`, as well as less common technical
  variants; source membership is not a claim that every form is common.
  The build consumes only the committed derived list, not the inputs or the
  optional derivation script.

Words outside the game's existing 3–20 lowercase ASCII letter constraint are
excluded. This is a vocabulary expansion, not a claim of comprehensive English
coverage.

## Longer words and POS

The 13–20-letter expansion reads the existing `words_scowl70.txt`, plus the
same curated and place sources as shorter words. The usual obscenity matcher
and supplementary exact slur set apply; no source bypasses them. Of 11,629
distinct eligible 13–20-letter SCOWL entries, the matcher excludes 18 and
the supplementary set excludes none. The result includes 11,611 SCOWL long
words and eight additional words from existing curated/place sources.

`wordnet-long-pos.txt` is derived from the pinned WordNet 3.0 noun, verb,
and adjective indexes and their corresponding exception files. Only SCOWL
words directly present as lemmas, or as listed exceptions with a base present
in the matching POS index, receive this tag. Adverb-only index entries are
not mapped to noun/adjective/verb. The selected common examples in
`curated-general.txt` carry independently curated noun/adjective/verb tags,
including inflections not covered by WordNet exception files.

To reproduce this optional POS input, extract the exact `dict/index.noun`,
`dict/index.verb`, `dict/index.adj`, `dict/noun.exc`, `dict/verb.exc` and
`dict/adj.exc` members from the pinned archive into one local directory, then
run `node dictionary/derive-long-pos.js WORDNET_DICT_DIR > long-pos.txt`.
The script verifies all six hashes. It emits 3,043 SCOWL words before the
build's profanity filter. This preparation is not part of the offline build.

Existing category entries are unchanged. New long words without reliable POS
evidence remain untagged: they are accepted when every selectable category is
enabled, but rejected when any category is disabled because a filtered game
requires an enabled tag. Place categories remain additive.

## Additional source search

A bounded local check also found an English spell-check binary installed with
Neovim 0.12.5-1 (`en.utf-8.spl`, SHA-256
`fecabdc949b6a39d32c0899fa2545eab25e63f2ed0a33c4ad1511426384d3070`).
The package's listed code licenses do not establish the provenance and
redistribution terms of that compiled word list. It was therefore neither
extracted nor included. Do not treat the snapshot or the Neovim package license as evidence that the
historical dictionary data's source licensing has been resolved.
