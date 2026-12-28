'use strict';

// Focused native-input regressions; uses the same offline CDP fixture as the
// legacy UI suite. A resized viewport models available space, not an OS IME.
const assert = require('node:assert/strict');
const path = require('node:path');
const { Browser, startStaticServer } = require('../helpers/browser');
const { captureStandings, assertStandings } = require('../helpers/standings-oracle');

const root = path.resolve(__dirname, '../..');
const snapshot = () => ({
  code: 'UITEST', state: 'playing', hostId: 'p1', maxPlayers: 8,
  categories: { noun_adj_verb: true, countries: true, us_states: true, us_cities: true },
  players: [{ id: 'p1', name: 'Tester', score: 0, ready: true, connected: true }],
  matchId: 'native-test', roundStart: {
    round: 1, totalRounds: 10, startLetter: 'A', endLetter: 'T',
    timeLeft: 30, deadline: Date.now() + 30000, matchId: 'native-test'
  },
  ownSubmission: null, lastRoundEnd: null, gameEnd: null,
  pauseDeadline: null, playAgainVoterIds: [], serverNow: Date.now()
});

async function run() {
  const server = await startStaticServer(root);
  const browser = await Browser.launch();
  let page;
  let soloServer;
  try {
    page = await browser.newPage({ origin: server.origin, width: 320, height: 568 });
    await page.goto(server.origin + '/');
    await page.waitForFunction(() => window.__socket && document.querySelector('#wordInput'));
    await page.waitForFunction(() => wordLookupReady && wordCategoriesReady);
    await page.evaluate(state => {
      window.__socket.fire('nameConfirmed', { playerId: 'p1', name: 'Tester', resumeToken: 'native-token', resumed: false });
      window.__socket.fire('roomStateRestored', state);
    }, snapshot());
    await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'gameScreen');
    const semantics = await page.evaluate(() => ({
      type: document.querySelector('#wordInput').type,
      form: document.querySelector('#wordInput').form?.id,
      keyboard: !!document.querySelector('#gameKeyboard, .word-key'),
      reactions: !!document.querySelector('#gameReactions, .reaction-btn')
    }));
    assert.deepEqual(semantics, { type: 'text', form: 'wordForm', keyboard: false, reactions: false });
    await page.tap('#wordInput');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'wordInput',
      'tapping the input must focus it when automatic keyboard opening is unavailable');
    // CDP insertText exercises the browser's native text insertion, selection,
    // and input events (it does not claim to exercise an operating-system IME).
    await page._send('Input.insertText', { text: 'axxt' });
    await page.evaluate(() => document.querySelector('#wordInput').setSelectionRange(1, 3));
    await page._send('Input.insertText', { text: 'r' });
    assert.equal((await page.evaluate(() => document.querySelector('#wordInput').value)).toLowerCase(), 'art');
    await page.evaluate(() => document.querySelector('#wordInput').select());
    await page._send('Input.insertText', { text: 'a1r!t' });
    assert.equal((await page.evaluate(() => document.querySelector('#wordInput').value)).toLowerCase(), 'art');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'wordInput',
      'native text insertion and sanitization must preserve the input focus');
    await page.evaluate(() => {
      const probe = document.createElement('input');
      probe.id = '__otherEditable';
      document.querySelector('#gameScreen').appendChild(probe);
      probe.focus();
    });
    await page.press('x');
    assert.deepEqual(await page.evaluate(() => ({
      other: document.querySelector('#__otherEditable').value,
      word: document.querySelector('#wordInput').value.toLowerCase(),
      focus: document.activeElement.id
    })), { other: 'x', word: 'art', focus: '__otherEditable' },
    'editing another field must not leak into or steal focus for the answer');
    await page.evaluate(() => document.querySelector('#__otherEditable').remove());
    await page.focus('#wordInput');
    await page.evaluate(() => document.querySelector('#wordInput').select());
    await page._send('Input.insertText', { text: 'a'.repeat(25) });
    assert.equal((await page.evaluate(() => document.querySelector('#wordInput').value)).length, 20);
    // Some browser edits deliver input without a usable beforeinput snapshot.
    // Seed through the app, then emulate that post-mutation input event.
    await page.evaluate(() => document.querySelector('#wordInput').select());
    await page._send('Input.insertText', { text: 'abcdefghijklmnopqrst' });
    assert.equal(await page.evaluate(() => document.querySelector('#wordInput').value), 'abcdefghijklmnopqrst');
    const noBeforeInput = await page.evaluate(() => {
      const input = document.querySelector('#wordInput');
      input.setSelectionRange(1, 1);
      input.value = 'aXYbcdefghijklmnopqrst';
      input.setSelectionRange(3, 3);
      input.dispatchEvent(new InputEvent('input', {
        bubbles: true, cancelable: false, inputType: 'insertText', data: 'XY'
      }));
      return { value: input.value, start: input.selectionStart, end: input.selectionEnd,
        focused: document.activeElement === input };
    });
    assert.deepEqual(noBeforeInput, {
      value: 'abcdefghijklmnopqrst', start: 1, end: 1, focused: true
    }, 'over-cap insertion without beforeinput must preserve the whole draft and suffix');
    const replacementWithoutBeforeInput = await page.evaluate(() => {
      const input = document.querySelector('#wordInput');
      input.setSelectionRange(1, 3);
      input.value = 'aWXYZdefghijklmnopqrst';
      input.setSelectionRange(5, 5);
      input.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: false,
        inputType: 'insertFromPaste', data: 'WXYZ' }));
      return { value: input.value, start: input.selectionStart, end: input.selectionEnd };
    });
    assert.deepEqual(replacementWithoutBeforeInput,
      { value: 'aWXdefghijklmnopqrst', start: 3, end: 3 },
      'over-cap replacement without beforeinput must retain unselected text');
    await page.evaluate(() => document.querySelector('#wordInput').select());
    await page._send('Input.insertText', { text: 'a'.repeat(20) });
    const repeated = await page.evaluate(() => {
      const input = document.querySelector('#wordInput');
      input.setSelectionRange(10, 10);
      input.value = 'a'.repeat(21);
      input.setSelectionRange(11, 11);
      input.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: false,
        inputType: 'insertText', data: 'a' }));
      return { value: input.value, caret: input.selectionStart };
    });
    assert.deepEqual(repeated, { value: 'a'.repeat(20), caret: 10 },
      'the post-edit caret must disambiguate insertion among repeated characters');
    await page.evaluate(() => document.querySelector('#wordInput').select());
    await page._send('Input.insertText', { text: 'abcdefghijklmnopqrst' });
    await page.evaluate(() => document.querySelector('#wordInput').setSelectionRange(1, 3));
    await page._send('Input.insertText', { text: 'WXYZ' });
    assert.deepEqual(await page.evaluate(() => {
      const input = document.querySelector('#wordInput');
      return { value: input.value, start: input.selectionStart, end: input.selectionEnd };
    }), { value: 'aWXdefghijklmnopqrst', start: 3, end: 3 },
    'over-cap replacement must preserve the unselected suffix and limit inserted text');
    await page.evaluate(() => document.querySelector('#wordInput').select());
    for (const letter of 'art') await page.press(letter);
    assert.equal((await page.evaluate(() => document.querySelector('#wordInput').value)).toLowerCase(), 'art');
    await page.evaluate(() => {
      const input = document.querySelector('#wordInput');
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', isComposing: true, bubbles: true, cancelable: true
      }));
      document.querySelector('#wordForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    assert.equal((await page.evaluate(() => window.__socketEmits.filter(item => item.event === 'submitWord'))).length, 0,
      'composition must not submit a partial word');
    await page.evaluate(() => document.querySelector('#wordInput').dispatchEvent(
      new CompositionEvent('compositionend', { bubbles: true })));
    await page.waitForTimeout(20);
    await page.press('Enter');
    const submits = await page.evaluate(() => window.__socketEmits.filter(item => item.event === 'submitWord'));
    assert.deepEqual(submits.map(item => item.data), [{ word: 'art', matchId: 'native-test', round: 1 }]);
    await page.evaluate(() => window.__socket.fire('roundStart', {
      round: 2, totalRounds: 10, startLetter: 'A', endLetter: 'T',
      deadline: Date.now() + 30000, timeLeft: 30, matchId: 'native-test'
    }));
    await page.waitForFunction(() => document.querySelector('#wordInput').value === '');
    assert.deepEqual(page.pageErrors, []);
    assert.deepEqual(page.consoleErrors, []);
    console.log('PASS native input semantics, submission and round reset');
    await page.close();
    const delayDictionary = `(() => {
      const original = window.fetch.bind(window);
      window.__dictionaryGates = {};
      window.fetch = (url, ...args) => {
        if (url === '/word_lookup.json' || url === '/word_categories.json') {
          return new Promise(resolve => {
            window.__dictionaryGates[url] = () => resolve(original(url, ...args));
          });
        }
        return original(url, ...args);
      };
    })()`;
    page = await browser.newPage({ origin: server.origin, width: 320, height: 568, initScripts: [delayDictionary] });
    await page.goto(server.origin + '/');
    await page.waitForFunction(() => window.__socket && window.__dictionaryGates['/word_lookup.json'] &&
      window.__dictionaryGates['/word_categories.json']);
    const delayedState = snapshot();
    delayedState.categories.countries = false;
    await page.evaluate(state => {
      window.__socket.fire('nameConfirmed', { playerId: 'p1', name: 'Tester', resumeToken: 'native-token', resumed: true });
      window.__socket.fire('roomStateRestored', state);
    }, delayedState);
    await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'gameScreen' && isWordInputOpen());
    await page.focus('#wordInput');
    for (const letter of 'art') await page.press(letter);
    await page.press('Enter');
    const waiting = () => page.evaluate(() => ({
      draft: document.querySelector('#wordInput').value.toLowerCase(),
      feedback: document.querySelector('#wordFeedback').textContent,
      invalid: document.querySelector('#wordInput').getAttribute('aria-invalid'),
      submits: window.__socketEmits.filter(item => item.event === 'submitWord').length,
      lookup: wordLookupReady, categories: wordCategoriesReady
    }));
    let pending = await waiting();
    assert.equal(pending.draft, 'art');
    assert.match(pending.feedback, /dictionary loading/i);
    assert.equal(pending.invalid, null);
    assert.equal(pending.submits, 0);
    assert.equal(pending.lookup, false);
    assert.equal(pending.categories, false);
    assert.match(await page.evaluate(() => validateClientWord('art', 'A', 'T').reason), /not in dictionary/i,
      'without a readiness guard an unloaded lookup would misclassify a valid word');
    await page.evaluate(() => window.__dictionaryGates['/word_lookup.json']());
    await page.waitForFunction(() => wordLookupReady);
    await page.press('Enter');
    pending = await waiting();
    assert.equal(pending.draft, 'art');
    assert.match(pending.feedback, /dictionary loading/i);
    assert.equal(pending.submits, 0);
    assert.equal(pending.categories, false);
    assert.match(await page.evaluate(() => validateClientWord('art', 'A', 'T').reason), /selected categories/i,
      'without a readiness guard unloaded tags would misclassify a valid category word');
    await page.evaluate(() => window.__dictionaryGates['/word_categories.json']());
    await page.waitForFunction(() => wordCategoriesReady);
    await page.press('Enter');
    assert.deepEqual((await page.evaluate(() => window.__socketEmits.filter(item => item.event === 'submitWord')))
      .map(item => item.data), [{ word: 'art', matchId: 'native-test', round: 1 }]);
    await page.evaluate(() => window.__socket.fire('roundStart', {
      round: 2, totalRounds: 10, startLetter: 'A', endLetter: 'T',
      deadline: Date.now() + 30000, timeLeft: 30, matchId: 'native-test'
    }));
    await page.waitForFunction(() => isWordInputOpen() && !document.querySelector('#wordInput').disabled);
    await page.focus('#wordInput');
    for (const letter of 'abt') await page.press(letter);
    await page.press('Enter');
    assert.match(await page.evaluate(() => document.querySelector('#wordFeedback').textContent), /not in dictionary/i);
    assert.equal((await page.evaluate(() => window.__socketEmits.filter(item => item.event === 'submitWord'))).length, 1,
      'invalid words must remain rejected after dictionary load');
    assert.deepEqual(page.pageErrors, []);
    await page.close();
    console.log('PASS resumed input keeps drafts while dictionary and categories load independently');

    // Restore directly into the result phase while the lookup is ready but
    // category tags are still in flight. A supplied valid example may be
    // shown immediately or safely rendered when the tags arrive.
    page = await browser.newPage({ origin: server.origin, width: 320, height: 568,
      initScripts: [delayDictionary, `localStorage.setItem('wb_comfort_mode', 'true')`] });
    await page.goto(server.origin + '/');
    await page.waitForFunction(() => window.__socket && window.__dictionaryGates['/word_lookup.json'] &&
      window.__dictionaryGates['/word_categories.json']);
    await page.evaluate(() => window.__dictionaryGates['/word_lookup.json']());
    await page.waitForFunction(() => wordLookupReady && !wordCategoriesReady);
    const paused = snapshot();
    paused.state = 'paused';
    paused.categories = { noun_adj_verb: true, countries: false, us_states: false, us_cities: false };
    paused.pauseDeadline = Date.now() + 30000;
    paused.lastRoundEnd = { round: 1, matchId: 'native-test', totalRounds: 10, pair: ['A', 'T'], pauseTime: 30,
      results: [], examples: ['adapt'] };
    await page.evaluate(state => {
      window.__socket.fire('nameConfirmed', { playerId: 'p1', name: 'Tester', resumeToken: 'native-token', resumed: true });
      window.__socket.fire('roomStateRestored', state);
    }, paused);
    await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'resultScreen');
    await page.evaluate(() => window.__dictionaryGates['/word_categories.json']());
    await page.waitForFunction(() => wordCategoriesReady);
    await page.waitForFunction(() => document.querySelector('#exampleWord')?.textContent === 'adapt');
    assert.equal(await page.evaluate(() => document.querySelector('.screen.active')?.id), 'resultScreen');
    // Czechia is a country-only dictionary entry, whereas cabala is enabled.
    assert.deepEqual(await page.evaluate(() => ({
      excluded: validateClientWord('czechia', 'C', 'A').valid,
      enabled: validateClientWord('cabala', 'C', 'A').valid
    })), { excluded: false, enabled: true });
    const excludedRestore = { ...paused, lastRoundEnd: { ...paused.lastRoundEnd, pair: ['C', 'A'], examples: ['czechia'] } };
    await page.evaluate(state => window.__socket.fire('roomStateRestored', state), excludedRestore);
    assert.notEqual(await page.evaluate(() => document.querySelector('#exampleWord').textContent), 'czechia',
      'an example excluded by the room categories must not appear after category data loads');
    await page.evaluate(() => window.__socket.fire('roundStart', {
      round: 2, totalRounds: 10, startLetter: 'C', endLetter: 'A',
      deadline: Date.now() + 30000, timeLeft: 30, matchId: 'native-test'
    }));
    await page.waitForFunction(() => isWordInputOpen() && !document.querySelector('#wordInput').disabled);
    await page.focus('#wordInput');
    await page._send('Input.insertText', { text: 'czechia' });
    await page.press('Enter');
    assert.match(await page.evaluate(() => document.querySelector('#wordFeedback').textContent), /selected categories/i);
    assert.equal(await page.evaluate(() => window.__socketEmits.filter(item => item.event === 'submitWord').length), 0,
      'submissions must still enforce category filtering');
    assert.deepEqual(page.pageErrors, []);
    await page.close();
    console.log('PASS paused restore examples and strict category validation after delayed tags');

    // Hold the result entrance between scheduling and activation to exercise
    // data arriving in that gap, even when phase screens normally switch
    // synchronously in this configuration.
    page = await browser.newPage({ origin: server.origin, width: 320, height: 568, initScripts: [delayDictionary] });
    await page.goto(server.origin + '/');
    await page.waitForFunction(() => window.__socket && window.__dictionaryGates['/word_lookup.json'] &&
      window.__dictionaryGates['/word_categories.json']);
    await page.evaluate(() => window.__dictionaryGates['/word_lookup.json']());
    await page.waitForFunction(() => wordLookupReady && !wordCategoriesReady);
    const playing = snapshot();
    playing.categories = paused.categories;
    await page.evaluate(state => {
      window.__socket.fire('nameConfirmed', { playerId: 'p1', name: 'Tester', resumeToken: 'native-token', resumed: true });
      window.__socket.fire('roomStateRestored', state);
      const originalShowScreen = showScreen;
      showScreen = (id, instant) => {
        if (id === 'resultScreen') {
          window.__activateResult = () => {
            showScreen = originalShowScreen;
            originalShowScreen(id, instant);
          };
        } else {
          originalShowScreen(id, instant);
        }
      };
      window.__socket.fire('roundEnd', {
        round: 1, matchId: 'native-test', totalRounds: 10, pair: ['A', 'T'], pauseTime: 30,
        pauseDeadline: Date.now() + 30000,
        results: [], examples: ['adapt']
      });
    }, playing);
    assert.equal(await page.evaluate(() => document.querySelector('.screen.active')?.id), 'gameScreen');
    await page.evaluate(() => window.__dictionaryGates['/word_categories.json']());
    await page.waitForFunction(() => wordCategoriesReady);
    assert.equal(await page.evaluate(() => document.querySelector('.screen.active')?.id), 'gameScreen');
    await page.evaluate(() => window.__activateResult());
    assert.equal(await page.evaluate(() => document.querySelector('.screen.active')?.id), 'resultScreen');
    assert.equal(await page.evaluate(() => document.querySelector('#exampleWord').textContent), 'adapt',
      'data arriving before result activation must be rendered on entrance');
    assert.deepEqual(page.pageErrors, []);
    await page.close();
    console.log('PASS delayed categories during result entrance');

    for (const outcome of ['next round', 'expired deadline']) {
      page = await browser.newPage({ origin: server.origin, width: 320, height: 568, initScripts: [delayDictionary] });
      await page.goto(server.origin + '/');
      await page.waitForFunction(() => window.__socket && window.__dictionaryGates['/word_lookup.json'] &&
        window.__dictionaryGates['/word_categories.json']);
      await page.evaluate(() => window.__dictionaryGates['/word_lookup.json']());
      await page.waitForFunction(() => wordLookupReady && !wordCategoriesReady);
      const state = { ...paused, pauseDeadline: Date.now() + 30000 };
      await page.evaluate(state => {
        window.__socket.fire('nameConfirmed', { playerId: 'p1', name: 'Tester', resumeToken: 'native-token', resumed: true });
        window.__socket.fire('roomStateRestored', state);
      }, state);
      await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'resultScreen');
      const before = await page.evaluate(() => document.querySelector('#examplesContainer').innerHTML);
      if (outcome === 'next round') {
        await page.evaluate(() => window.__socket.fire('roundStart', {
          round: 2, totalRounds: 10, startLetter: 'A', endLetter: 'T',
          deadline: Date.now() + 30000, timeLeft: 30, matchId: 'native-test'
        }));
        await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'gameScreen');
      } else {
        await page.evaluate(() => { serverClockOffset = 60000; });
      }
      await page.evaluate(() => window.__dictionaryGates['/word_categories.json']());
      await page.waitForFunction(() => wordCategoriesReady);
      assert.equal(await page.evaluate(() => document.querySelector('#examplesContainer').innerHTML), before,
        `late category data must not rerender after ${outcome}`);
      assert.equal(await page.evaluate(() => resultAlternatives), null,
        `late category data must not start a carousel after ${outcome}`);
      assert.equal(await page.evaluate(() => document.querySelector('.screen.active')?.id),
        outcome === 'next round' ? 'gameScreen' : 'resultScreen');
      assert.deepEqual(page.pageErrors, []);
      await page.close();
    }
    console.log('PASS delayed examples do not revive a past phase or deadline');

    // Solo admits as soon as lookup data is available and uses all categories.
    // A filtered multiplayer room, in contrast, must wait for category tags.
    const categoryFailureGate = `(() => {
      const original = window.fetch.bind(window);
      window.fetch = (url, ...args) => url === '/word_categories.json'
        ? new Promise((resolve, reject) => { window.__rejectCategories = () => reject(new Error('test category failure')); })
        : original(url, ...args);
    })()`;
    for (const categoryState of ['blocked', 'unavailable']) {
      page = await browser.newPage({ origin: server.origin, width: 320, height: 568,
        initScripts: [categoryFailureGate] });
      await page.goto(server.origin + '/');
      await page.waitForFunction(() => window.__socket && window.__rejectCategories && wordLookupReady);
      if (categoryState === 'unavailable') {
        await page.evaluate(() => window.__rejectCategories());
        await page.waitForFunction(() => wordDataFailed);
      }
      const filtered = snapshot();
      filtered.categories.countries = false;
      await page.evaluate(state => {
        window.__socket.fire('nameConfirmed', { playerId: 'p1', name: 'Tester', resumeToken: 'native-token', resumed: true });
        window.__socket.fire('roomStateRestored', state);
      }, filtered);
      await page.waitForFunction(() => isWordInputOpen());
      await page.focus('#wordInput');
      await page._send('Input.insertText', { text: 'art' });
      await page.press('Enter');
      assert.equal(await page.evaluate(() => window.__socketEmits.filter(item => item.event === 'submitWord').length), 0,
        `filtered multiplayer must fail closed with categories ${categoryState}`);
      assert.match(await page.evaluate(() => document.querySelector('#wordFeedback').textContent),
        categoryState === 'blocked' ? /dictionary loading/i : /dictionary unavailable/i);
      assert.equal(await page.evaluate(() => document.querySelector('#wordInput').value.toLowerCase()), 'art');
      assert.deepEqual(page.pageErrors, []);
      await page.close();

      page = await browser.newPage({ origin: server.origin, width: 320, height: 568,
        initScripts: [categoryFailureGate] });
      await page.goto(server.origin + '/');
      await page.waitForFunction(() => window.__rejectCategories && wordLookupReady);
      if (categoryState === 'unavailable') {
        await page.evaluate(() => window.__rejectCategories());
        await page.waitForFunction(() => wordDataFailed);
      }
      assert.equal(await page.evaluate(() => wordCategoriesReady), false);
      await page.click('#soloBtn');
      await page.waitForFunction(() => soloMode && isWordInputOpen());
      await page.evaluate(() => { currentStartLetter = 'A'; currentEndLetter = 'B'; });
      await page.focus('#wordInput');
      await page._send('Input.insertText', { text: 'arab' });
      await page.press('Enter');
      assert.equal(await page.evaluate(() => submitted), true,
        `solo valid answer must submit with categories ${categoryState}`);
      await page.waitForFunction(() => soloScore > 0 && document.querySelector('.screen.active')?.id === 'resultScreen');
      assert.deepEqual(page.pageErrors, []);
      await page.close();
    }
    console.log('PASS solo lookup-only scoring and filtered multiplayer fail-closed without categories');

    soloServer = await startStaticServer(root, { socketClient: false });
    page = await browser.newPage({ origin: soloServer.origin, width: 320, height: 568 });
    await page.goto(soloServer.origin + '/');
    await page.waitForFunction(() => document.querySelector('#wordInput') && wordLookupReady && wordCategoriesReady);
    assert.equal(await page.evaluate(() => typeof window.io), 'undefined',
      'solo dictionary submissions must work without a socket client');
    assert.equal(await page.evaluate(() => !!wordLookupClient.ab?.has('arab')), true,
      'the actual generated solo dictionary must contain arab');
    await page.click('#soloBtn');
    await page.waitForFunction(() => soloMode && document.querySelector('.screen.active')?.id === 'gameScreen');
    await page.evaluate(() => {
      currentStartLetter = 'A';
      currentEndLetter = 'B';
    });
    await page.focus('#wordInput');
    for (const letter of 'arab') await page.press(letter);
    await page.press('Enter');
    await page.waitForFunction(() => submitted || document.querySelector('.screen.active')?.id === 'resultScreen');
    await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'resultScreen');
    assert.equal(await page.evaluate(() => {
      const standings = document.querySelector('#resultStandings');
      return !standings || standings.hidden || getComputedStyle(standings).display === 'none';
    }), true, 'solo results must hide multiplayer standings');
    assert.equal(await page.evaluate(() => !!wordLookupClient.cn?.has('communication')), true,
      'the actual generated solo dictionary must contain the 13-letter word communication');
    const firstScore = await page.evaluate(() => soloScore);
    await page.evaluate(() => startSoloRound());
    await page.waitForFunction(() => currentRound === 2 &&
      document.querySelector('.screen.active')?.id === 'gameScreen');
    await page.evaluate(() => { currentStartLetter = 'C'; currentEndLetter = 'N'; });
    await page.tap('#wordInput');
    for (const letter of 'communication') await page.press(letter);
    await page.press('Enter');
    await page.waitForFunction(previous => soloScore > previous &&
      document.querySelector('.screen.active')?.id === 'resultScreen', [firstScore], 5000);
    assert.deepEqual(page.pageErrors, []);
    assert.deepEqual(page.consoleErrors, []);
    console.log('PASS solo arab and communication from generated dictionary');
    await page.close();
    await soloServer.close();
    soloServer = null;

    // Controlled VisualViewport offsets test the app's resize/scroll handling;
    // they are not evidence of real Safari or an actual system keyboard.
    const viewportScript = `(() => {
      const viewport = new EventTarget();
      Object.assign(viewport, { width: 320, height: 400, offsetLeft: 0, offsetTop: 40, scale: 1 });
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
      window.__testViewport = viewport;
    })()`;
    page = await browser.newPage({ origin: server.origin, width: 320, height: 568, initScripts: [viewportScript] });
    await page.goto(server.origin + '/');
    await page.waitForFunction(() => window.__socket && document.querySelector('#wordInput'));
    await page.evaluate(state => {
      window.__socket.fire('nameConfirmed', { playerId: 'p1', name: 'Tester', resumeToken: 'native-token', resumed: false });
      window.__socket.fire('roomStateRestored', state);
    }, snapshot());
    await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'gameScreen');
    const vars = () => page.evaluate(() => {
      const style = document.documentElement.style;
      return ['width', 'height', 'left', 'top'].map(key => style.getPropertyValue(`--phase-view-${key}`));
    });
    assert.deepEqual(await vars(), ['320px', '400px', '0px', '40px']);
    await page.evaluate(() => {
      Object.assign(window.__testViewport, { width: 280, height: 320, offsetLeft: 12, offsetTop: 75 });
      window.__testViewport.dispatchEvent(new Event('scroll'));
    });
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--phase-view-top') === '75px');
    assert.deepEqual(await vars(), ['280px', '320px', '12px', '75px']);
    await page.evaluate(() => {
      window.__testViewport.scale = 2;
      window.__testViewport.dispatchEvent(new Event('resize'));
    });
    await page.waitForFunction(() => !document.documentElement.style.getPropertyValue('--phase-view-height'));
    await page.setViewport(568, 320);
    await page._hitTarget('#wordInput');
    await page._hitTarget('#submitWordBtn');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), true);
    assert.deepEqual(page.pageErrors, []);
    await page.close();

    // Competition ranks remain equal on ties, including the current player
    // outside first place; the full roster remains visible.
    for (const reduced of [false, true]) {
      page = await browser.newPage({ origin: server.origin, width: 320, height: 568,
        media: reduced ? { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] } : null,
        initScripts: [`localStorage.removeItem('wb_comfort_mode')`] });
      await page.goto(server.origin + '/');
      await page.waitForFunction(() => window.__socket && typeof wordLookupClient !== 'undefined' &&
        Object.keys(wordLookupClient).length);
      const state = snapshot();
      state.players = ['Tester', 'Ada', 'Bea', 'Cal'].map((name, index) =>
        ({ id: `p${index + 1}`, name, score: 0, ready: true, connected: true }));
      await page.evaluate(state => {
        window.__socket.fire('nameConfirmed', { playerId: 'p1', name: 'Tester', resumeToken: 'native-token', resumed: false });
        window.__socket.fire('roomStateRestored', state);
      }, state);
      await page.evaluate(() => window.__socket.fire('roundEnd', {
        round: 1, matchId: 'native-test', totalRounds: 10, pair: ['A', 'T'], pauseTime: 10,
        pauseDeadline: Date.now() + 10000,
        results: [
          { playerId: 'p1', name: 'Tester', word: 'art', isValid: true, points: 3, priorScore: 0, totalScore: 3 },
          { playerId: 'p2', name: 'Ada', word: 'ant', isValid: true, points: 3, priorScore: 5, totalScore: 8 },
          { playerId: 'p3', name: 'Bea', word: 'act', isValid: true, points: 3, priorScore: 5, totalScore: 8 },
          { playerId: 'p4', name: 'Cal', word: '', isValid: false, points: 0, priorScore: 5, totalScore: 5 }
        ],
        examples: ['adapt', 'adult']
      }));
      await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'resultScreen');
      await page._send('Page.bringToFront');
      await page.waitForFunction(() => document.querySelector('#resultScores .standing-row.is-you .result-tally')?.textContent === '3');
      assert.equal(await page.evaluate(() => {
        const standings = document.querySelector('#resultStandings');
        return !!standings && !standings.hidden && getComputedStyle(standings).display !== 'none';
      }), true, 'multiplayer standings must be visible');
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('#resultScores .standing-row')]
        .every(row => row.getClientRects().length > 0)), true, 'standings must expose all rows');
      const result = await page.evaluate(() => ({
        standings: [...document.querySelectorAll('#resultScores .standing-row')].map(el => Number(el.dataset.rank)),
        own: (() => {
          const row = document.querySelector('#resultScores .standing-row.is-you');
          const readVisible = selector => {
            const el = row?.querySelector(selector);
            return el && el.getClientRects().length && getComputedStyle(el).visibility === 'visible'
              ? el.textContent.trim() : null;
          };
          return { playerId: row?.dataset.playerId, name: readVisible('.standing-name'),
            word: readVisible('.standing-word'), rank: readVisible('.standing-place [aria-hidden="true"]'),
            earned: readVisible('.standing-gain [aria-hidden="true"]'),
            total: readVisible('.result-tally'),
            accessibleTotal: row?.querySelector('.standing-total .sr-only')?.textContent.trim() };
        })(),
        live: document.querySelector('#exampleWord').closest('[aria-live]')?.getAttribute('aria-live') || null,
        carousel: !!resultAlternatives,
        example: document.querySelector('#exampleWord').textContent
      }));
      assert.deepEqual(result.standings, [1, 1, 3, 4]);
      assert.deepEqual(result.own, { playerId: 'p1', name: 'Tester (you)', word: 'art',
        rank: '4', earned: '+3', total: '3', accessibleTotal: 'Total 3 points' },
      'own row must visibly show the authoritative word, rank, earned points and final total');
      assert.ok(result.live === null || result.live === 'off');
      assert.equal(result.carousel, !reduced);
      if (!reduced) {
        await page.waitForFunction(first => document.querySelector('#exampleWord').textContent !== first, [result.example], 3000);
        const alternatives = (examples, categories = snapshot().categories) => page.evaluate(state => {
          window.__socket.fire('roomStateRestored', state);
          return { word: document.querySelector('#exampleWord').textContent, running: !!resultAlternatives };
        }, { ...snapshot(), state: 'paused', categories, pauseDeadline: Date.now() + 10000,
          lastRoundEnd: { matchId: 'native-test', round: 1, totalRounds: 10, pair: ['A', 'T'], pauseTime: 10,
            results: [{ playerId: 'p1', name: 'Tester', word: 'art', isValid: true, points: 3, totalScore: 3 }],
            examples } });
        assert.deepEqual(await alternatives([]), { word: 'No other word to show', running: false });
        assert.deepEqual(await alternatives(['adapt']), { word: 'adapt', running: false });
        await page.evaluate(() => window.__socket.fire('categoriesUpdated', { categories: {
          noun_adj_verb: false, countries: false, us_states: false, us_cities: false
        } }));
        assert.deepEqual(await alternatives(['adapt'], {
          noun_adj_verb: false, countries: false, us_states: false, us_cities: false
        }), { word: 'No other word to show', running: false },
          'alternatives must obey the active category filter');
      }
      await page.evaluate(() => window.__socket.fire('roundStart', {
        round: 2, totalRounds: 10, startLetter: 'A', endLetter: 'T',
        deadline: Date.now() + 30000, timeLeft: 30, matchId: 'native-test'
      }));
      await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'gameScreen');
      assert.equal(await page.evaluate(() => resultAlternatives === null && resultClock === null), true,
        'result timers must be cleaned up on round transition');
      assert.deepEqual(page.pageErrors, []);
      assert.deepEqual(page.consoleErrors, []);
      await page.close();
    }
    for (const mode of ['animated', 'reduced', 'interrupted']) {
      page = await browser.newPage({ origin: server.origin, width: 390, height: 640,
        media: mode === 'reduced' ? { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] } : null,
        initScripts: [`localStorage.removeItem('wb_comfort_mode')`] });
      await page.goto(server.origin + '/');
      await page.waitForFunction(() => window.__socket && wordLookupReady && wordCategoriesReady);
      const state = snapshot();
      state.players = [
        { id: 'p1', name: 'Tester', score: 1, ready: true, connected: true },
        { id: 'p2', name: 'Ada', score: 10, ready: true, connected: true }
      ];
      await page.evaluate(state => {
        window.__socket.fire('nameConfirmed', { playerId: 'p1', name: 'Tester', resumeToken: 'native-token', resumed: false });
        window.__socket.fire('roomStateRestored', state);
      }, state);
      await page._send('Page.bringToFront');
      const roundEnd = {
        matchId: 'native-test', round: 1, totalRounds: 10, pair: ['A', 'T'],
        pauseTime: 5, pauseDeadline: Date.now() + 5000, examples: ['adapt'],
        results: [
          { playerId: 'p1', name: 'Tester', word: 'acknowledgment', isValid: true,
            points: 14, bonus: 0, priorScore: 1, totalScore: 15 },
          { playerId: 'p2', name: 'Ada', word: 'art', isValid: true,
            points: 3, bonus: 0, priorScore: 10, totalScore: 13 }
        ]
      };
      const initial = await page.evaluate(data => {
        window.__socket.fire('roundEnd', data);
        const rows = [...document.querySelectorAll('#resultScores .standing-row')];
        const row = rows[0];
        return { order: rows.map(item => item.dataset.playerId), rank: row?.dataset.rank,
          tally: Number(row?.querySelector('.result-tally')?.textContent),
          movement: row?.getAnimations().length || 0,
          accessible: row?.querySelector('.standing-total .sr-only')?.textContent };
      }, roundEnd);
      assert.deepEqual(initial.order, ['p1', 'p2'], 'final authoritative order is in the DOM immediately');
      assert.equal(initial.rank, '1');
      assert.match(initial.accessible, /15/);
      if (mode === 'reduced') {
        assert.equal(initial.tally, 15);
        assert.equal(initial.movement, 0);
      } else {
        assert.equal(initial.tally, 1, 'count-up starts at the prior score');
        assert.ok(initial.movement > 0, 'reordered row must have a movement animation');
        const middle = await page.evaluate(async () => {
          const row = document.querySelector('#resultScores [data-player-id="p1"]');
          const start = performance.now();
          while (performance.now() - start < 150) await new Promise(requestAnimationFrame);
          return { tally: Number(row.querySelector('.result-tally').textContent),
            transform: getComputedStyle(row).transform };
        });
        assert.ok(middle.tally > 1 && middle.tally < 15, `intermediate tally: ${middle.tally}`);
        assert.notEqual(middle.transform, 'none', 'reordered row is visibly moving');
        if (mode === 'interrupted') {
          await page.setEmulatedMedia({ features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        }
      }
      await page.waitForFunction(() => {
        const row = document.querySelector('#resultScores [data-player-id="p1"]');
        return getComputedStyle(document.querySelector('#resultScreen')).opacity === '1' &&
          row?.querySelector('.result-tally')?.textContent === '15' &&
          !row.getAnimations().some(animation => animation.playState === 'running');
      });
      assertStandings((await captureStandings(page)).genuine, roundEnd.results);
      const replay = await page.evaluate(({ data, state }) => {
        const row = document.querySelector('#resultScores [data-player-id="p1"]');
        window.__socket.fire('roundEnd', data);
        const duplicate = document.querySelector('#resultScores [data-player-id="p1"]');
        const duplicateUnchanged = row === duplicate && duplicate.querySelector('.result-tally').textContent === '15';
        window.__socket.fire('roomStateRestored', {
          ...state, state: 'paused', pauseDeadline: data.pauseDeadline, lastRoundEnd: data
        });
        const restored = document.querySelector('#resultScores [data-player-id="p1"]');
        return { duplicateUnchanged, tally: restored.querySelector('.result-tally').textContent,
          running: restored.getAnimations().some(animation => animation.playState === 'running'),
          order: [...document.querySelectorAll('#resultScores .standing-row')].map(item => item.dataset.playerId) };
      }, { data: roundEnd, state });
      assert.deepEqual(replay, { duplicateUnchanged: true, tally: '15', running: false, order: ['p1', 'p2'] },
        'duplicate delivery and paused restore must not replay the result motion');
      assertStandings((await captureStandings(page)).genuine, roundEnd.results);
      assert.deepEqual(page.pageErrors, []);
      await page.close();
    }
    page = null;
    console.log('PASS viewport offsets, orientation, standings, score motion, and carousel cleanup');
  } finally {
    if (page) await page.close();
    if (soloServer) await soloServer.close();
    await browser.close();
    await server.close();
  }
}
run().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
