'use strict';

/**
 * WordBridge input / animation / viewport regression tests.
 *
 * Run with a local browser:
 *   CHROME_PATH=/usr/sbin/chromium node tests/ui/game-ui.test.js
 *
 * No npm install or network access is required. Screenshots are written to
 * screenshots/ui/ (already gitignored); override with UI_SCREENSHOT_DIR.
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const {
  Browser,
  startStaticServer
} = require('../helpers/browser');

const ROOT = path.resolve(__dirname, '..', '..');
const SCREENSHOTS = process.env.UI_SCREENSHOT_DIR || path.join(ROOT, 'screenshots', 'ui');
const UI_MATCH_ID = 'ui-test-match-1';

function playingSnapshot({
  deadlineMs = 10000,
  round = 1,
  totalRounds = 10,
  playerNames = null,
  playerScores = null,
  submittedOpponents = 0
} = {}) {
  const now = Date.now();
  const matchId = UI_MATCH_ID;
  const names = playerNames && playerNames.length ? playerNames : ['Tester'];
  return {
    code: 'UITEST',
    state: 'playing',
    hostId: 'p1',
    maxPlayers: 8,
    categories: { noun_adj_verb: true, countries: true, us_states: true, us_cities: true },
    players: names.map((name, index) => ({
      id: `p${index + 1}`,
      name,
      score: playerScores && playerScores[index] !== undefined ? playerScores[index] : 0,
      ready: true,
      comfortMode: false,
      connected: true,
      submitted: index > 0 && index <= submittedOpponents
    })),
    matchId,
    roundStart: {
      round,
      totalRounds,
      startLetter: 'A',
      endLetter: 'T',
      timeLeft: 10,
      deadline: now + deadlineMs,
      matchId
    },
    ownSubmission: null,
    lastRoundEnd: null,
    gameEnd: null,
    pauseDeadline: null,
    playAgainVoterIds: [],
    serverNow: now
  };
}

async function firePlayingState(page, options = {}) {
  const snapshot = playingSnapshot(options);
  await page.evaluate(state => {
    window.__socket.fire('nameConfirmed', {
      playerId: 'p1',
      name: 'Tester',
      resumeToken: 'ui-test-resume-token',
      resumed: false
    });
    window.__socket.fire('roomStateRestored', state);
  }, snapshot);
}

const COMFORT_INIT = `(() => {
  try { localStorage.setItem('wb_comfort_mode', JSON.stringify({ enabled: true })); } catch (e) {}
})()`;

// The browser profile (and therefore localStorage) is shared by every page in
// this suite. Clear the persisted comfort preference unless a test asks for
// it, otherwise later viewport/contrast tests silently run in Comfort Mode.
const NO_COMFORT_INIT = `(() => {
  try { localStorage.removeItem('wb_comfort_mode'); } catch (e) {}
})()`;

const soloBestInit = value => `(() => {
  try { localStorage.setItem('wb_solo_best_v1', ${JSON.stringify(String(value))}); } catch (e) {}
})()`;

const VIEWPORTS = [
  { name: 'phone-320x568', width: 320, height: 568 },
  { name: 'phone-360x640', width: 360, height: 640 },
  { name: 'phone-390x844', width: 390, height: 844 },
  { name: 'landscape-568x320', width: 568, height: 320 },
  { name: 'landscape-667x375', width: 667, height: 375 },
  { name: 'landscape-844x390', width: 844, height: 390 },
  { name: 'narrow-280x653', width: 280, height: 653 },
  { name: 'short-320x480', width: 320, height: 480 }
];

async function openGame(browser, origin, options = {}) {
  const {
    width = 390,
    height = 844,
    deadlineMs = 10000,
    comfort = false,
    safeArea = null,
    reduceMotion = false,
    contrast = false,
    waitMs = 1000,
    playerNames = null,
    playerScores = null,
    submittedOpponents = 0
  } = options;

  const mediaFeatures = [];
  if (reduceMotion) mediaFeatures.push({ name: 'prefers-reduced-motion', value: 'reduce' });
  if (contrast) mediaFeatures.push({ name: 'prefers-contrast', value: 'more' });
  const media = mediaFeatures.length ? { features: mediaFeatures } : null;
  const initScripts = [comfort ? COMFORT_INIT : NO_COMFORT_INIT];

  const page = await browser.newPage({
    width,
    height,
    origin,
    safeArea,
    media,
    initScripts
  });

  await page.goto(origin + '/');
  await page.waitForFunction(() => window.__socket && document.getElementById('wordInput'));
  // The client checks the dictionary before allowing a valid submission.
  await page.waitForFunction(() => {
    try {
      return typeof wordLookupClient !== 'undefined' &&
        Object.keys(wordLookupClient).length > 0 &&
        typeof wordCategoriesClient !== 'undefined' &&
        Object.keys(wordCategoriesClient).length > 0;
    } catch {
      return false;
    }
  }, [], 8000);

  await firePlayingState(page, { deadlineMs, playerNames, playerScores, submittedOpponents });

  await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'gameScreen');
  await page.waitForTimeout(waitMs);
  if (await page.evaluate(() => !document.getElementById('wordInput').disabled)) await page.focus('#wordInput');
  return page;
}

async function openNamePage(browser, origin, options = {}) {
  const {
    width = 390,
    height = 844,
    initScripts = [],
    safeArea = null
  } = options;
  const page = await browser.newPage({ width, height, origin, initScripts, safeArea });
  await page.goto(origin + '/');
  await page.waitForFunction(() => {
    try {
      return !!document.getElementById('soloBtn') &&
        typeof wordLookupClient !== 'undefined' &&
        Object.keys(wordLookupClient).length > 0 &&
        typeof wordCategoriesClient !== 'undefined' &&
        Object.keys(wordCategoriesClient).length > 0;
    } catch {
      return false;
    }
  }, [], 8000);
  return page;
}

async function startSolo(page) {
  await page.click('#soloBtn');
  await page.waitForFunction(() => (
    typeof soloMode !== 'undefined' &&
    soloMode &&
    document.querySelector('.screen.active')?.id === 'gameScreen'
  ), [], 5000);
  await page.waitForTimeout(250);
  await page.focus('#wordInput');
}

function soloWordForCurrentPair(page) {
  return page.evaluate(() => {
    const key = (currentStartLetter + currentEndLetter).toLowerCase();
    const words = [...(wordLookupClient[key] || [])];
    return words.find(word => /^[a-z]{3,20}$/.test(word)) || null;
  });
}

async function typeWord(page, word) {
  await page.focus('#wordInput');
  for (const character of word) await page.press(character);
}

async function pressEscape(page) {
  const key = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 };
  await page._send('Input.dispatchKeyEvent', { ...key, type: 'keyDown' });
  await page._send('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
}

async function pressScrollKey(page, key) {
  const vk = { ArrowDown: 40, PageDown: 34 }[key];
  const event = { key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
  await page._send('Input.dispatchKeyEvent', { ...event, type: 'keyDown' });
  await page._send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
}

async function showEightPlayerRecap(page, playerNames) {
  await page.evaluate(({ names, matchId }) => {
    window.__socket.fire('roundEnd', {
      results: names.map((name, i) => ({
        playerId: `p${i + 1}`, name, word: i === 0 ? 'adrift' : 'art', isValid: true,
        timeTaken: i + 1, points: i === 0 ? 7 : 3, bonus: i === 0 ? 1 : 0,
        priorScore: 0, totalScore: i === 0 ? 7 : 3
      })),
      pair: ['A', 'T'], matchId, round: 1, totalRounds: 10,
      pauseTime: 5, pauseDeadline: Date.now() + 5000, examples: ['apricot']
    });
  }, { names: playerNames, matchId: UI_MATCH_ID });
  await page.waitForFunction(() => document.querySelector('#resultScreen.active #resultScores')?.children.length === 8);
}

async function checkKeyboardScroll(page, screenId, lastRow, nameSelector, detailSelector, expected) {
  const geometry = () => page.evaluate(({ id, last, name, detail }) => {
    const panel = document.getElementById(id);
    const row = panel.querySelector(last);
    const rect = row.getBoundingClientRect();
    const clip = panel.getBoundingClientRect();
    const readable = selector => {
      const element = row.querySelector(selector);
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2));
    };
    return {
      focus: document.activeElement.id,
      tabIndex: panel.getAttribute('tabindex'),
      label: panel.getAttribute('aria-label') ??
        document.getElementById(panel.getAttribute('aria-labelledby'))?.textContent.trim(),
      role: panel.getAttribute('role'),
      overflow: panel.scrollHeight - panel.clientHeight,
      scroll: panel.scrollTop,
      documentScroll: document.scrollingElement.scrollTop,
      clipped: rect.bottom > Math.min(clip.bottom, innerHeight) + 1,
      readable: rect.top >= clip.top && readable(name) && readable(detail),
      text: [row.querySelector(name).textContent.trim(), row.querySelector(detail).textContent.trim()]
    };
  }, { id: screenId, last: lastRow, name: nameSelector, detail: detailSelector });

  const initial = await geometry();
  assert.notEqual(initial.focus, screenId, 'phase changes must not focus the scroll surface');
  assert.ok(initial.overflow > 0 && initial.clipped && !initial.readable, JSON.stringify(initial));
  await page.evaluate(() => {
    window.__scrollKeys = [];
    document.addEventListener('keydown', event => {
      window.__scrollKeys.push({ key: event.key, trusted: event.isTrusted, target: event.target.id });
    });
  });
  // After a disabled input loses focus, Tab can pass through the browser UI
  // before coming back to the first page stop. Never focus or click the panel.
  for (let i = 0; i < 2; i++) {
    await page.press('Tab');
    if ((await geometry()).focus === screenId) break;
  }
  const focused = await geometry();
  // Chromium can supply a tab stop for some scroll boxes. Require the markup
  // contract as well as native traversal so that behavior cannot hide a regression.
  assert.equal(focused.tabIndex, '0', `${screenId} needs an explicit tab stop`);
  assert.equal(focused.role, 'region');
  assert.match(focused.label, expected.label);
  assert.equal(focused.focus, screenId, 'trusted Tab must reach the scroll surface');
  assert.equal(focused.scroll, initial.scroll, 'Tab alone must not reveal the bottom row');
  const ring = await page.evaluate(async id => {
    const panel = document.getElementById(id);
    // Reduced-motion styles supply a brief transition duration even on the
    // phase surface. Inspect the settled ring, not an interpolated offset.
    await Promise.all(panel.getAnimations().filter(animation => animation.transitionProperty === 'outline-offset')
      .map(animation => animation.finished));
    const style = getComputedStyle(panel);
    return { visible: panel.matches(':focus-visible'), style: style.outlineStyle,
      width: parseFloat(style.outlineWidth), offset: parseFloat(style.outlineOffset) };
  }, screenId);
  assert.ok(ring.visible && ring.style === 'solid' && ring.width >= 2 && ring.offset < 0,
    `the keyboard ring must be visible inside the fixed viewport: ${JSON.stringify(ring)}`);

  await pressScrollKey(page, 'ArrowDown');
  await page.waitForFunction(({ id, initialScroll }) => document.getElementById(id).scrollTop > initialScroll,
    [{ id: screenId, initialScroll: focused.scroll }]);
  await pressScrollKey(page, 'PageDown');
  await page.waitForFunction(({ id, selector }) => {
    const panel = document.getElementById(id);
    return panel.querySelector(selector).getBoundingClientRect().bottom <=
      Math.min(innerHeight, panel.getBoundingClientRect().bottom) + 1;
  }, [{ id: screenId, selector: lastRow }]);
  const revealed = await geometry();
  assert.ok(revealed.scroll > focused.scroll && !revealed.clipped && revealed.readable, JSON.stringify(revealed));
  assert.equal(revealed.documentScroll, initial.documentScroll, 'the panel scrolled, not the document');
  assert.equal(revealed.focus, screenId);
  assert.deepEqual(revealed.text, expected.row);
  const keys = await page.evaluate(() => window.__scrollKeys);
  assert.ok(keys.some(key => key.key === 'Tab' && key.trusted));
  assert.deepEqual(keys.slice(-2), ['ArrowDown', 'PageDown'].map(key => ({ key, trusted: true, target: screenId })));
}

async function fireNextLiveRound(page, deadlineMs = 10000) {
  await page.evaluate(({ deadline, matchId }) => {
    window.__socket.fire('roundStart', {
      round: 2,
      totalRounds: 10,
      startLetter: 'A',
      endLetter: 'T',
      deadline: Date.now() + deadline,
      timeLeft: 10,
      matchId
    });
  }, { deadline: deadlineMs, matchId: UI_MATCH_ID });
}

async function resetRound(page, deadlineMs = 10000) {
  await fireNextLiveRound(page, deadlineMs);
  await page.waitForTimeout(700);
}

async function readNextRoundFocus(page) {
  // The live handler can complete the focus immediately or on its queued frame.
  return page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return {
      screen: document.querySelector('.screen.active')?.id,
      round: document.getElementById('currentRound').textContent,
      focus: document.activeElement.id || document.activeElement.tagName,
      ready: !document.getElementById('wordInput').disabled
    };
  });
}

function wordValue(page) {
  return page.evaluate(() => document.getElementById('wordInput').value.toUpperCase());
}

function feedback(page) {
  return page.evaluate(() => document.getElementById('wordFeedback').textContent.trim());
}

function emitted(page) {
  return page.evaluate(() => window.__socketEmits);
}

async function controlGeometry(page) {
  return page.evaluate(() => {
    const controls = ['wordInput', 'submitWordBtn', 'tile1', 'tile2', 'timer']
      .map(id => document.getElementById(id));
    const rect = element => {
      const r = element.getBoundingClientRect();
      return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const clipped = controls.filter(el => {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return r.width < 1 || r.height < 1 || style.visibility === 'hidden' || style.display === 'none' ||
        r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1;
    }).map(el => el.id);
    const covered = controls.filter(el => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
      return !hit || !(el === hit || el.contains(hit));
    }).map(el => el.id);
    const game = document.getElementById('gameScreen');
    const bounds = game.getBoundingClientRect();
    const style = getComputedStyle(game);
    const safe = { left: bounds.left + parseFloat(style.paddingLeft),
      right: bounds.right - parseFloat(style.paddingRight),
      top: bounds.top + parseFloat(style.paddingTop),
      bottom: bounds.bottom - parseFloat(style.paddingBottom) };
    const outsideSafeArea = controls.filter(el => {
      const r = el.getBoundingClientRect();
      return r.left < safe.left - 1 || r.right > safe.right + 1 ||
        r.top < safe.top - 1 || r.bottom > safe.bottom + 1;
    }).map(el => el.id);
    return { clipped, covered, outsideSafeArea, innerWidth, innerHeight,
      docScrollWidth: document.documentElement.scrollWidth, feedbackRect: rect(document.getElementById('wordFeedback')),
      input: rect(document.getElementById('wordInput')) };
  });
}

function readScoreboard(page) {
  return page.evaluate(() => {
    const rect = element => {
      const r = element.getBoundingClientRect();
      return {
        top: +r.top.toFixed(1),
        right: +r.right.toFixed(1),
        bottom: +r.bottom.toFixed(1),
        left: +r.left.toFixed(1),
        width: +r.width.toFixed(1),
        height: +r.height.toFixed(1)
      };
    };
    const rowData = element => {
      const nameEl = element.querySelector('.score-hint-opp-name');
      const scoreEl = element.querySelector('.score-hint-opp-score');
      return {
        pid: element.dataset.pid || null,
        name: nameEl ? nameEl.textContent : null,
        score: scoreEl ? scoreEl.textContent : null,
        label: element.getAttribute('aria-label'),
        title: element.title,
        nameOverflow: nameEl
          ? { scrollWidth: nameEl.scrollWidth, clientWidth: nameEl.clientWidth, textOverflow: getComputedStyle(nameEl).textOverflow }
          : null
      };
    };
    const opponents = [...document.querySelectorAll('#scoreHint .score-hint-opponent')];
    return {
      you: document.getElementById('scoreHintYou').textContent,
      best: document.getElementById('scoreHintBest').textContent,
      bestHidden: document.getElementById('scoreHintBestRow').hidden,
      emptyHidden: document.getElementById('scoreHintEmpty').hidden,
      opponents: opponents.map(rowData),
      opponentRects: opponents.map(rect),
      scoreboard: rect(document.getElementById('scoreHint'))
    };
  });
}

async function testCriticalTiles(page, { expectShake = true } = {}) {
  await page.waitForFunction(() => document.getElementById('gameScreen').classList.contains('screen-critical'));

  const state = await page.evaluate(async () => {
    const tiles = document.querySelector('.tiles');
    const sample = () => {      const tile1 = document.getElementById('tile1');
      const tile2 = document.getElementById('tile2');
      const style1 = getComputedStyle(tile1);
      const style2 = getComputedStyle(tile2);
      const tilesStyle = getComputedStyle(tiles);
      const rect2 = tile2.getBoundingClientRect();
      return {
        opacity1: style1.opacity,
        opacity2: style2.opacity,
        visibility1: style1.visibility,
        visibility2: style2.visibility,
        width2: rect2.width,
        height2: rect2.height,
        transform: tilesStyle.transform,
        animationName: tilesStyle.animationName,
        animationPlayState: tilesStyle.animationPlayState
      };
    };

    // Let the style/animation frame settle before sampling steady-state
    // visibility; the onset-during-entrance test above deliberately samples
    // the very first frame instead.
    await new Promise(resolve => requestAnimationFrame(resolve));
    const samples = [sample()];
    for (let i = 0; i < 12; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 50));
      samples.push(sample());
    }
    return {
      samples,
      tile1: document.getElementById('tile1').textContent,
      tile2: document.getElementById('tile2').textContent,
      critical: document.getElementById('gameScreen').classList.contains('screen-critical')
    };
  });

  assert.equal(state.critical, true, 'critical shake state should be active');
  assert.equal(state.tile1, 'A');
  assert.equal(state.tile2, 'T');
  const bad = state.samples.filter(sample =>
    sample.opacity1 !== '1' ||
    sample.opacity2 !== '1' ||
    sample.visibility1 !== 'visible' ||
    sample.visibility2 !== 'visible' ||
    sample.width2 < 1 ||
    sample.height2 < 1
  );
  assert.deepEqual(
    bad,
    [],
    `both letter tiles must stay visible through every sampled shake frame: ${JSON.stringify(bad)}`
  );

  const first = state.samples[0];
  if (expectShake) {
    assert.match(first.animationName, /tileShake/,
      `the critical shake must animate the tiles container (got ${first.animationName})`);
    assert.equal(first.animationPlayState, 'running',
      `the critical shake must actually be running (got ${first.animationPlayState})`);
    assert.ok(
      state.samples.some(sample => sample.transform !== first.transform),
      `the critical shake must move the tiles over time: ${JSON.stringify(state.samples.map(s => s.transform))}`
    );
  } else {
    assert.equal(first.animationName, 'none', 'this mode must suppress the critical shake');
  }
  return state;
}

async function testCriticalOnsetDuringEntrance(page) {
  await page.waitForFunction(() => document.getElementById('gameScreen').classList.contains('screen-critical'));

  const state = await page.evaluate(async () => {
    const sample = () => {
      const tile2 = document.getElementById('tile2');
      const style1 = getComputedStyle(document.getElementById('tile1'));
      const style2 = getComputedStyle(tile2);
      const rect2 = tile2.getBoundingClientRect();
      return {
        opacity1: style1.opacity,
        opacity2: style2.opacity,
        visibility2: style2.visibility,
        width2: rect2.width,
        height2: rect2.height
      };
    };
    const samples = [sample()];
    await new Promise(resolve => requestAnimationFrame(resolve));
    samples.push(sample());
    for (let i = 0; i < 6; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 50));
      samples.push(sample());
    }
    return { samples };
  });

  const bad = state.samples.filter(sample =>
    sample.opacity1 !== '1' ||
    sample.opacity2 !== '1' ||
    sample.visibility2 !== 'visible' ||
    sample.width2 < 1 ||
    sample.height2 < 1
  );
  assert.deepEqual(
    bad,
    [],
    `the second tile must not flash dark when critical starts during its entrance: ${JSON.stringify(bad)}`
  );
  return state;
}

async function run() {
  const server = await startStaticServer(ROOT);
  const browser = await Browser.launch();
  const results = [];

  async function test(name, fn) {
    try {
      await fn();
      results.push({ ok: true, name });
      console.log(`PASS  ${name}`);
    } catch (error) {
      results.push({ ok: false, name, error });
      console.log(`FAIL  ${name}\n      ${error.message}`);
    }
  }

  try {
    await test('game exposes a native text input and no custom keyboard or reactions', async () => {
      const page = await openGame(browser, server.origin);
      try {
        const info = await page.evaluate(() => {
          const input = document.getElementById('wordInput');
          return { type: input.type, form: input.form?.id, labelled: !!input.labels?.length,
            help: input.getAttribute('aria-describedby'), keyboard: !!document.querySelector('#gameKeyboard, .word-key'),
            reactions: !!document.querySelector('#gameReactions, .reaction-btn') };
        });
        assert.equal(info.type, 'text');
        assert.equal(info.form, 'wordForm');
        assert.equal(info.labelled, true);
        assert.match(info.help, /wordInputHelp/);
        assert.equal(info.keyboard, false);
        assert.equal(info.reactions, false);
        assert.deepEqual(page.pageErrors, []);
        await page.screenshot(path.join(SCREENSHOTS, 'game-native-input-390x844.png'));
      } finally { await page.close(); }
    });

    await test('scoreboard lists named opponents in score order and updates on restore', async () => {
      const page = await openGame(browser, server.origin, {
        width: 390,
        height: 844,
        playerNames: ['Tester', 'Alice', 'Bob', 'Cara'],
        playerScores: [0, 1, 4, 4]
      });
      try {
        let board = await readScoreboard(page);
        assert.equal(board.you, '0');
        assert.equal(board.bestHidden, true);
        assert.deepEqual(board.opponents.map(row => `${row.name} ${row.score}`), ['Bob 4', 'Cara 4', 'Alice 1'],
          'descending score with roster order breaking ties');
        assert.match(board.opponents.find(row => row.name === 'Alice').label, /^Alice: 1 point, waiting$/i);
        assert.equal(
          await page.evaluate(() => document.getElementById('scoreHintMeRow').getAttribute('aria-label')),
          'You: 0 points'
        );
        assert.equal(board.emptyHidden, true);

        const updated = playingSnapshot({
          playerNames: ['Tester', 'Alice', 'Bob', 'Cara'],
          playerScores: [0, 2, 4, 7]
        });
        await page.evaluate(state => window.__socket.fire('roomStateRestored', state), updated);
        await page.waitForTimeout(150);
        board = await readScoreboard(page);
        assert.deepEqual(board.opponents.map(row => `${row.name} ${row.score}`), ['Cara 7', 'Bob 4', 'Alice 2'],
          'a restore must re-render names and re-sort live scores');
        assert.equal(await page.evaluate(() => document.querySelectorAll('#scoreHint .score-hint-opponent').length), 3,
          'score updates must not duplicate rows');
        assert.equal(await page.evaluate(() => document.getElementById('scoreHint').getAttribute('aria-live')), 'polite');

        // The live roundEnd -> roundStart path must update the same rows too.
        await page.evaluate(() => {
          const results = [
            { playerId: 'p1', name: 'Tester', word: 'art', isValid: true, timeTaken: 1.2, points: 3, bonus: 0, priorScore: 0, totalScore: 3 },
            { playerId: 'p2', name: 'Alice', word: 'ant', isValid: true, timeTaken: 1.6, points: 3, bonus: 0, priorScore: 2, totalScore: 5 },
            { playerId: 'p3', name: 'Bob', word: 'at', isValid: false, timeTaken: 2, points: 0, bonus: 0, priorScore: 4, totalScore: 4 },
            { playerId: 'p4', name: 'Cara', word: 'art', isValid: true, timeTaken: 1.1, points: 4, bonus: 1, priorScore: 7, totalScore: 11 }
          ];
          window.__socket.fire('roundEnd', {
            results,
            pair: ['A', 'T'],
            matchId: 'ui-test-match-1',
            pauseTime: 5,
            pauseDeadline: Date.now() + 5000,
            round: 1,
            totalRounds: 10,
            examples: ['art']
          });
        });
        await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'resultScreen');
        await page.evaluate(deadline => {
          window.__socket.fire('roundStart', {
            round: 2,
            totalRounds: 10,
            startLetter: 'A',
            endLetter: 'T',
            deadline: Date.now() + deadline,
            timeLeft: 10,
            matchId: 'ui-test-match-1'
          });
        }, 10000);
        await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'gameScreen');
        board = await readScoreboard(page);
        assert.deepEqual(board.opponents.map(row => `${row.name} ${row.score}`), ['Cara 11', 'Alice 5', 'Bob 4'],
          'round score changes must re-sort named rows live');
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    await test('scoreboard supports 2, 4 and 8 players without clipping on a 320px screen', async () => {
      const guests = ['Blake', 'Casey', 'Dana', 'Eli', 'Frank', 'Gale', 'Hana'];
      for (const count of [2, 4, 8]) {
        const names = ['Tester', ...guests.slice(0, count - 1)];
        const scores = [0, 5, 3, 1, 7, 2, 4, 6].slice(0, count);
        const page = await openGame(browser, server.origin, {
          width: 320,
          height: 568,
          playerNames: names,
          playerScores: scores
        });
        try {
          const board = await readScoreboard(page);
          assert.equal(board.opponents.length, count - 1, `${count}-player scoreboard should show every opponent`);
          const geometry = await controlGeometry(page);
          assert.deepEqual(geometry.clipped, [], `${count}-player clipped: ${JSON.stringify(geometry.clipped)}`);
          assert.deepEqual(geometry.outsideSafeArea, [], `${count}-player outside safe area: ${JSON.stringify(geometry.outsideSafeArea)}`);
          assert.deepEqual(geometry.covered, [], `${count}-player covered: ${JSON.stringify(geometry.covered)}`);
          assert.ok(board.scoreboard.right <= 320 && board.scoreboard.left >= 0);
          if (count === 8) {
            await page.screenshot(path.join(SCREENSHOTS, 'game-8players-named-scores-320x568.png'));
          }
          assert.deepEqual(page.pageErrors, []);
        } finally {
          await page.close();
        }
      }
    });

    await test('expanded eight-player scoreboard exposes every name, score and submission status', async () => {
      const names = ['Tester', 'AlexandriaTheGreat', 'BeatriceLongName', 'CassandraLongName',
        'DaphneLongName', 'EleanorLongName', 'FrederickLongName', 'GuinevereLongName'];
      const scores = [2, 13, 11, 9, 7, 5, 3, 1];
      const page = await openGame(browser, server.origin, { width: 390, height: 844,
        playerNames: names, playerScores: scores, submittedOpponents: 4 });
      try {
        const rows = await page.evaluate(() => [
          document.querySelector('#scoreHintMeRow'),
          ...document.querySelectorAll('#scoreHint .score-hint-opponent')
        ].map(el => ({ pid: el.dataset.pid, text: el.textContent, status: el.dataset.status,
          score: el.querySelector('#scoreHintYou, .score-hint-opp-score')?.textContent.trim(),
          visible: !!el.getClientRects().length && getComputedStyle(el).visibility === 'visible' })));
        assert.equal(rows.length, 8);
        for (let i = 0; i < 8; i++) {
          const row = rows.find(item => item.pid === `p${i + 1}`);
          assert.ok(row && row.visible, `player ${i + 1} is visibly present`);
          assert.ok(row.text.includes(names[i]), `player ${i + 1} name`);
          assert.equal(row.score, String(scores[i]), `player ${i + 1} displayed score`);
          assert.match(row.status, i > 0 && i <= 4 ? /submitted/i : /waiting/i);
        }
        assert.match(await page.evaluate(() => document.querySelector('#submissionsStatus').textContent), /4\s*\/\s*8/);
        await page.evaluate(() => window.__socket.fire('playerSubmitted', {
          playerId: 'p6', playerName: 'EleanorLongName', word: 'secretanswer'
        }));
        assert.match(await page.evaluate(() => document.querySelector('#submissionsStatus').textContent), /5\s*\/\s*8/);
        assert.match(await page.evaluate(() => document.querySelector('#scoreHint [data-pid="p6"]').dataset.status), /submitted/i);
        assert.doesNotMatch(await page.evaluate(() => document.querySelector('#gameScreen').textContent), /secretanswer/i,
          'opponents’ answers must never appear in the waiting scoreboard');
        assert.deepEqual(page.pageErrors, []);
      } finally { await page.close(); }
    });

    await test('long opponent names wrap without clipping and retain their accessible label', async () => {
      const page = await openGame(browser, server.origin, {
        width: 320,
        height: 568,
        playerNames: ['Tester', 'AlexandriaTheGreat'],
        playerScores: [0, 3]
      });
      try {
        const board = await readScoreboard(page);
        const row = board.opponents[0];
        assert.equal(row.name, 'AlexandriaTheGreat');
        assert.equal(row.score, '3');
        assert.match(row.label, /AlexandriaTheGreat/);
        assert.match(row.label, /3 points/);
        const textGeometry = await page.evaluate(() => {
          const el = document.querySelector('#scoreHint .score-hint-opp-name');
          el.scrollIntoView({ block: 'center', inline: 'nearest' });
          const range = document.createRange();
          range.selectNodeContents(el);
          const text = [...range.getClientRects()].map(r => ({
            left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height
          }));
          const clips = [];
          for (let ancestor = el; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
            const style = getComputedStyle(ancestor), box = ancestor.getBoundingClientRect();
            for (const r of text) if (
              (/(hidden|clip|auto|scroll)/.test(style.overflowX) && (r.left < box.left - 1 || r.right > box.right + 1)) ||
              (/(hidden|clip|auto|scroll)/.test(style.overflowY) && (r.top < box.top - 1 || r.bottom > box.bottom + 1))
            ) clips.push(ancestor.id || ancestor.className);
          }
          return { text, clips, wrap: getComputedStyle(el).whiteSpace,
            inside: text.every(r => r.width > 0 && r.height > 0 && r.left >= -1 &&
              r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1) };
        });
        assert.equal(textGeometry.wrap, 'normal');
        assert.ok(textGeometry.text.length && textGeometry.inside && !textGeometry.clips.length,
          `full name must remain readable without clipping: ${JSON.stringify(textGeometry)}`);
        const geometry = await controlGeometry(page);
        assert.deepEqual(geometry.clipped, [], `long-name clipped: ${JSON.stringify(geometry.clipped)}`);
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    await test('native typing, selection, delete, hyphen and Enter submit exactly once', async () => {
      const page = await openGame(browser, server.origin);
      try {
        await page.focus('#wordInput');
        await typeWord(page, 'axxt');
        await page.evaluate(() => document.getElementById('wordInput').setSelectionRange(1, 3));
        await page._send('Input.insertText', { text: 'r' });
        assert.equal(await wordValue(page), 'ART');
        await page.evaluate(() => {
          const input = document.getElementById('wordInput');
          input.setSelectionRange(input.value.length, input.value.length);
        });
        await page.press('-');
        assert.equal(await wordValue(page), 'ART-');
        await page.press('Backspace');
        assert.equal(await wordValue(page), 'ART');
        await page.press('Enter');
        const submits = (await emitted(page)).filter(item => item.event === 'submitWord');
        assert.deepEqual(submits.map(item => item.data), [{ word: 'art', matchId: UI_MATCH_ID, round: 1 }]);
        assert.equal(await page.evaluate(() => document.getElementById('wordInput').disabled), true);
        assert.deepEqual(page.pageErrors, []);
      } finally { await page.close(); }
    });

    await test('validation preserves entry, enforces pair and dictionary, then permits retry', async () => {
      const page = await openGame(browser, server.origin);
      try {
        await page.click('#submitWordBtn');
        assert.match(await feedback(page), /Type a word first/i);
        for (const [word, message] of [['at', /at least 3 letters/i], ['abt', /not in dictionary/i],
          ['bat', /start with A/i], ['arc', /end with T/i]]) {
          await page.evaluate(() => document.getElementById('wordInput').select());
          await page._send('Input.insertText', { text: word });
          await page.click('#submitWordBtn');
          assert.match(await feedback(page), message);
          assert.equal(await wordValue(page), word.toUpperCase());
          assert.equal((await emitted(page)).filter(item => item.event === 'submitWord').length, 0);
        }
        await page.focus('#wordInput');
        await page.evaluate(() => document.getElementById('wordInput').select());
        await page._send('Input.insertText', { text: 'art' });
        await page.press('Enter');
        assert.deepEqual((await emitted(page)).filter(item => item.event === 'submitWord').map(item => item.data),
          [{ word: 'art', matchId: UI_MATCH_ID, round: 1 }]);
        assert.deepEqual(page.pageErrors, []);
      } finally { await page.close(); }
    });

    await test('category rejection preserves native input and retry succeeds', async () => {
      const page = await openGame(browser, server.origin);
      try {
        await page.evaluate(() => window.__socket.fire('categoriesUpdated', { categories: {
          noun_adj_verb: false, countries: false, us_states: false, us_cities: false
        } }));
        await typeWord(page, 'art');
        await page.press('Enter');
        assert.match(await feedback(page), /selected categories/i);
        assert.equal(await wordValue(page), 'ART');
        assert.equal((await emitted(page)).filter(item => item.event === 'submitWord').length, 0);
        assert.equal(await page.evaluate(() => document.getElementById('wordInput').disabled), false);
        await page.evaluate(() => window.__socket.fire('categoriesUpdated', { categories: {
          noun_adj_verb: true, countries: true, us_states: true, us_cities: true
        } }));
        await page.focus('#wordInput');
        await page.press('Enter');
        assert.deepEqual((await emitted(page)).filter(item => item.event === 'submitWord').map(item => item.data),
          [{ word: 'art', matchId: UI_MATCH_ID, round: 1 }]);
        await page.evaluate(() => window.__socket.fire('error', {
          code: 'category_mismatch', message: 'Word does not match the selected categories'
        }));
        await page.waitForTimeout(100);
        assert.equal(await wordValue(page), 'ART');
        assert.equal(await page.evaluate(() => document.getElementById('wordInput').disabled), false);
        assert.match(await feedback(page), /selected categories/i);
        assert.deepEqual(page.pageErrors, []);
      } finally { await page.close(); }
    });

    await test('timer expiry disables input without sending', async () => {
      const page = await openGame(browser, server.origin, { deadlineMs: 1100, waitMs: 1500 });
      try {
        assert.equal(await page.evaluate(() => document.getElementById('wordInput').disabled), true);
        assert.equal(await page.evaluate(() => document.getElementById('submitWordBtn').disabled), true);
        assert.match(await feedback(page), /Time's up/);
        assert.equal((await emitted(page)).filter(item => item.event === 'submitWord').length, 0);
        assert.deepEqual(page.pageErrors, []);
      } finally { await page.close(); }
    });

    await test('both pair letters stay visible through the low-timer shake', async () => {
      const page = await openGame(browser, server.origin, { deadlineMs: 5000 });
      try {
        const state = await testCriticalTiles(page);
        assert.match(state.samples[0].animationName, /tileShake/);
        await page.screenshot(path.join(SCREENSHOTS, 'critical-shake-390x844.png'));
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    await test('both pair letters are visible the instant critical starts during the tile entrance', async () => {
      // 4.15s leaves the critical threshold only ~150ms after the round starts,
      // while the delayed second-tile entrance is still at its 0% frame.
      const page = await openGame(browser, server.origin, { deadlineMs: 4150, waitMs: 0 });
      try {
        await testCriticalOnsetDuringEntrance(page);
        await page.screenshot(path.join(SCREENSHOTS, 'critical-onset-during-entrance-390x844.png'));
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    await test('both pair letters are visible when a round starts already in the critical window', async () => {
      const page = await openGame(browser, server.origin, { deadlineMs: 3000, waitMs: 300 });
      try {
        await page.waitForFunction(() => document.getElementById('gameScreen').classList.contains('screen-critical'));
        const state = await page.evaluate(() => ({
          tile1: document.getElementById('tile1').textContent,
          tile2: document.getElementById('tile2').textContent,
          opacity1: getComputedStyle(document.getElementById('tile1')).opacity,
          opacity2: getComputedStyle(document.getElementById('tile2')).opacity,
          width2: document.getElementById('tile2').getBoundingClientRect().width
        }));
        assert.equal(state.tile1, 'A');
        assert.equal(state.tile2, 'T');
        assert.equal(state.opacity1, '1');
        assert.equal(state.opacity2, '1', 'second tile must not enter dark in an already-critical round');
        assert.ok(state.width2 > 0);
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    await test('both pair letters stay visible in Comfort Mode during the shake', async () => {
      const page = await openGame(browser, server.origin, {
        width: 320,
        height: 568,
        deadlineMs: 5000,
        comfort: true,
        playerNames: ['Tester', 'Blake', 'Casey', 'Dana', 'Eli', 'Frank', 'Gale', 'Hana'],
        submittedOpponents: 7
      });
      try {
        assert.equal(await page.evaluate(() => document.body.classList.contains('comfort-mode')), true);
        await testCriticalTiles(page, { expectShake: false });
        const geometry = await controlGeometry(page);
        assert.deepEqual(geometry.clipped, [], `clipped controls: ${JSON.stringify(geometry.clipped)}`);
        assert.ok(geometry.feedbackRect.height > 0, 'feedback line must remain visible in Comfort Mode');
        await page.screenshot(path.join(SCREENSHOTS, 'critical-shake-comfort-320x568.png'));
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    await test('both pair letters stay visible with reduced motion', async () => {
      const page = await openGame(browser, server.origin, {
        deadlineMs: 5000,
        reduceMotion: true
      });
      try {
        await testCriticalTiles(page, { expectShake: false });
        await page.screenshot(path.join(SCREENSHOTS, 'critical-shake-reduced-motion-390x844.png'));
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    await test('high-contrast mode keeps native input and critical tiles legible', async () => {
      const page = await openGame(browser, server.origin, { width: 320, height: 568, deadlineMs: 5000, contrast: true });
      try {
        const style = await page.evaluate(() => {
          const input = document.getElementById('wordInput');
          const css = getComputedStyle(input);
          const luminance = value => {
            const channels = value.match(/\d+/g).slice(0, 3).map(Number).map(channel => {
              const normalized = channel / 255;
              return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
          };
          const levels = [luminance(css.color), luminance(css.backgroundColor)].sort((a, b) => b - a);
          return { border: css.borderTopColor, width: input.getBoundingClientRect().width,
            contrast: (levels[0] + 0.05) / (levels[1] + 0.05) };
        });
        assert.ok(style.width > 0);
        assert.ok(style.border);
        assert.ok(style.contrast >= 4.5, `input text contrast is ${style.contrast}`);
        await testCriticalTiles(page);
        assert.deepEqual(page.pageErrors, []);
      } finally { await page.close(); }
    });

    await test('a same-round reconnect preserves a partially typed answer', async () => {
      const page = await openGame(browser, server.origin);
      try {
        await page.press('a');
        await page.press('r');
        assert.equal(await wordValue(page), 'AR');

        await page.evaluate(state => {
          window.__socket.fire('nameConfirmed', {
            playerId: 'p1',
            name: 'Tester',
            resumeToken: 'ui-test-resume-token',
            resumed: true
          });
          window.__socket.fire('roomStateRestored', state);
        }, playingSnapshot({ deadlineMs: 10000 }));
        await page.waitForTimeout(120);
        assert.equal(await wordValue(page), 'AR', 'same round/match restore must keep the typed answer');
        assert.equal(await page.evaluate(() => isWordInputOpen()), true);

        await page.evaluate(state => {
          window.__socket.fire('roomStateRestored', state);
        }, playingSnapshot({ deadlineMs: 10000, round: 2 }));
        await page.waitForTimeout(120);
        assert.equal(await page.evaluate(() => currentWord), '', 'a different round must start with an empty answer');
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    await test('a successful transport connect clears a stale browserOffline flag', async () => {
      const page = await openGame(browser, server.origin);
      try {
        await page.evaluate(() => {
          browserOffline = true;
          window.__socket.connected = false;
          window.__socket.connect();
        });
        assert.equal(await page.evaluate(() => browserOffline), false,
          'a live handshake proves connectivity even without an online event');
        await page.evaluate(state => {
          window.__socket.fire('roomStateRestored', state);
        }, playingSnapshot({ deadlineMs: 10000 }));
        await page.waitForTimeout(120);
        assert.equal(await page.evaluate(() => isWordInputOpen()), true,
          'input must reopen after the reconnect snapshot');
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    await test('server-initiated disconnect retries; client-initiated disconnect does not', async () => {
      const page = await openGame(browser, server.origin);
      try {
        await page.evaluate(() => {
          window.__socketConnectCalls = 0;
          window.__socket.connected = false;
          window.__socket.fire('disconnect', 'io client disconnect');
        });
        await page.waitForTimeout(600);
        assert.equal(await page.evaluate(() => window.__socketConnectCalls), 0,
          'a client-initiated disconnect must not auto-retry');

        await page.evaluate(() => {
          window.__socketConnectCalls = 0;
          window.__socket.connected = false;
          window.__socket.fire('disconnect', 'io server disconnect');
        });
        await page.waitForTimeout(600);
        assert.ok(await page.evaluate(() => window.__socketConnectCalls) >= 1,
          'a server-rejected resume claim must retry the same token');
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    await test('exhausted duplicate-tab retries offer an explicit new-player path', async () => {
      const page = await openGame(browser, server.origin);
      try {
        await page.evaluate(() => {
          handleResumeInUse();
          cancelResumeRetry();
          resumeConflict = true;
          resumeRetryAttempt = RESUME_RETRY_DELAYS.length;
          scheduleResumeRetry();
        });
        await page.waitForFunction(
          () => document.querySelector('.screen.active')?.id === 'nameScreen',
          [],
          2000
        );
        const conflict = await page.evaluate(() => ({
          button: document.getElementById('enterLobbyBtn').textContent,
          token: sessionStorage.getItem('wb_resume_token'),
          error: document.getElementById('nameError').textContent
        }));
        assert.equal(conflict.button, 'PLAY AS NEW PLAYER');
        assert.equal(conflict.token, 'ui-test-resume-token', 'the old token is kept until an explicit choice');
        assert.match(conflict.error, /another tab/i);

        await page.evaluate(() => {
          document.getElementById('playerNameInput').value = 'Tester';
        });
        await page.click('#enterLobbyBtn');
        const emittedEvents = await emitted(page);
        assert.equal(emittedEvents.filter(item => item.event === 'setName').length, 1,
          'explicit name entry must create a new session');
        assert.equal(await page.evaluate(() => sessionStorage.getItem('wb_resume_token')), null,
          'choosing a new player must drop the conflicting token');
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    const eightPlayers = Array.from({ length: 8 }, (_, index) => `Player${index + 1}`);
    for (const viewport of VIEWPORTS) {
      await test(`viewport ${viewport.name}: native controls remain reachable without horizontal overflow`, async () => {
        const page = await openGame(browser, server.origin, { ...viewport, deadlineMs: 9000,
          playerNames: eightPlayers, submittedOpponents: 7 });
        try {
          for (const selector of ['#wordInput', '#submitWordBtn']) {
            await page._hitTarget(selector);
          }
          const state = await page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth, width: document.documentElement.clientWidth,
            inputEnabled: !document.getElementById('wordInput').disabled
          }));
          assert.ok(state.scrollWidth <= state.width + 1, JSON.stringify(state));
          assert.equal(state.inputEnabled, true);
          await page.screenshot(path.join(SCREENSHOTS, `game-8players-${viewport.name}.png`));
          assert.deepEqual(page.pageErrors, []);
        } finally { await page.close(); }
      });
    }

    await test('320px two-player HUD and input remain reachable', async () => {
      const page = await openGame(browser, server.origin, { width: 320, height: 568,
        playerNames: ['Tester', 'Opponent'], submittedOpponents: 1 });
      try {
        await page._hitTarget('#wordInput');
        await page._hitTarget('#submitWordBtn');
        const board = await readScoreboard(page);
        assert.equal(board.opponents.length, 1);
        assert.deepEqual(page.pageErrors, []);
      } finally { await page.close(); }
    });

    for (const phase of ['post-submit roster', 'round results']) {
      await test(`keyboard overflow: ${phase} exposes lower rows using Tab and native scroll keys`, async () => {
        const page = await openGame(browser, server.origin, {
          width: 320, height: 420, playerNames: eightPlayers, submittedOpponents: 2, reduceMotion: true
        });
        try {
          // Keep the full roster mounted while enlarged text makes the phase
          // overflow. The ordinary keyboard-compact mode intentionally omits peers.
          await page.evaluate(() => document.documentElement.style.setProperty('--text-scale', '1.65'));
          if (phase === 'post-submit roster') {
            await typeWord(page, 'art');
            await page.press('Enter');
            assert.equal(await page.evaluate(() => document.getElementById('wordInput').disabled &&
              document.getElementById('submitWordBtn').hidden), true);
            assert.match(await feedback(page), /word sent/i);
            await checkKeyboardScroll(page, 'gameScreen', '.score-hint-opponent:last-child',
              '.score-hint-opp-name', '.game-score-status', { label: /scoreboard/i, row: ['Player8', 'Waiting'] });
          } else {
            await showEightPlayerRecap(page, eightPlayers);
            await checkKeyboardScroll(page, 'resultScreen', '.standing-row:last-child',
              '.standing-name', '.standing-word', { label: /round 1 results/i, row: ['Player8', 'art'] });
            assert.equal(await page.evaluate(() => !document.hidden && authoritativeReady && socket.connected &&
              document.activeElement === document.getElementById('resultScreen')), true,
            'the scrolled recap must still own focus in an authoritative, visible page');
            await fireNextLiveRound(page);
            assert.deepEqual(await readNextRoundFocus(page), {
              screen: 'gameScreen', round: '2', focus: 'wordInput', ready: true
            }, 'an ordinary live round should hand off from the outgoing recap to the native word input');
            // No test-side input focus: these characters must go to the element
            // that the actual roundStart handler chose.
            for (const character of 'art') await page.press(character);
            assert.equal(await wordValue(page), 'ART');
          }
          assert.deepEqual(page.pageErrors, []);
        } finally { await page.close(); }
      });
    }

    await test('live next round does not steal focus from the profile settings editor', async () => {
      const page = await openGame(browser, server.origin, { playerNames: eightPlayers, reduceMotion: true });
      try {
        await showEightPlayerRecap(page, eightPlayers);
        await page.evaluate(() => showModal('profileModal', '#profileNameInput'));
        assert.equal(await page.evaluate(() => document.activeElement.id), 'profileNameInput');
        await fireNextLiveRound(page);
        assert.deepEqual(await readNextRoundFocus(page), {
          screen: 'gameScreen', round: '2', focus: 'profileNameInput', ready: false
        });
        await page.press('x');
        assert.equal(await page.evaluate(() => document.getElementById('profileNameInput').value), 'x');
        assert.equal(await wordValue(page), '');
        await pressEscape(page);
        const afterClose = await readNextRoundFocus(page);
        assert.equal(afterClose.ready, true);
        assert.notEqual(afterClose.focus, 'wordInput', 'closing settings must not replay a skipped focus request');
        assert.deepEqual(page.pageErrors, []);
      } finally { await page.close(); }
    });

    await test('the longest valid word legend fits the narrow standings header', async () => {
      const page = await openGame(browser, server.origin, {
        width: 320, height: 568, playerNames: eightPlayers, reduceMotion: true
      });
      try {
        await showEightPlayerRecap(page, eightPlayers);
        const header = await page.evaluate(() => {
          const title = document.getElementById('standingsTitle').getBoundingClientRect();
          const legend = document.getElementById('longestWordLegend');
          const text = document.createRange();
          text.selectNodeContents(legend);
          const box = text.getBoundingClientRect();
          const panel = document.getElementById('resultStandings').getBoundingClientRect();
          return {
            copy: legend.innerText.trim(), lines: text.getClientRects().length,
            besideTitle: box.top < title.bottom && box.bottom > title.top && box.left > title.right,
            withinPanel: box.right <= panel.right && panel.right <= innerWidth,
            recapFits: document.getElementById('resultScreen').scrollHeight <= innerHeight
          };
        });
        assert.deepEqual(header, {
          copy: '◆ Longest valid word', lines: 1, besideTitle: true, withinPanel: true, recapFits: true
        });
        assert.deepEqual(page.pageErrors, []);
      } finally { await page.close(); }
    });

    await test('lobby/help/results retain normal document scrolling', async () => {
      const lobbyPage = await browser.newPage({
        width: 320,
        height: 480,
        origin: server.origin
      });
      try {
        await lobbyPage.goto(server.origin + '/');
        await lobbyPage.waitForFunction(() => window.__socket && document.getElementById('howToPlayBtn'));
        await lobbyPage.click('#howToPlayBtn');
        await lobbyPage.waitForTimeout(150);
        const help = await lobbyPage.evaluate(() => {
          const content = document.querySelector('#tutorialModal .modal-content');
          return {
            htmlOverflow: getComputedStyle(document.documentElement).overflowY,
            bodyOverflow: getComputedStyle(document.body).overflowY,
            modalWidth: content.getBoundingClientRect().width,
            viewportWidth: innerWidth,
            active: document.getElementById('tutorialModal').classList.contains('active')
          };
        });
        assert.equal(help.active, true);
        assert.notEqual(help.htmlOverflow, 'hidden');
        assert.notEqual(help.bodyOverflow, 'hidden');
        assert.ok(help.modalWidth > 0 && help.modalWidth <= help.viewportWidth,
          'tutorial content must fit the viewport');
      } finally {
        await lobbyPage.close();
      }

      const gamePage = await openGame(browser, server.origin);
      try {
        await gamePage.evaluate(() => showScreen('resultScreen'));
        await gamePage.waitForTimeout(900);
        const result = await gamePage.evaluate(() => ({
          gameActive: document.getElementById('gameScreen').classList.contains('active'),
          gameDisplay: getComputedStyle(document.getElementById('gameScreen')).display,
          gamePosition: getComputedStyle(document.getElementById('gameScreen')).position,
          htmlOverflow: getComputedStyle(document.documentElement).overflowY,
          bodyOverflow: getComputedStyle(document.body).overflowY
        }));
        assert.equal(result.gameActive, false);
        assert.equal(result.gameDisplay, 'none');
        assert.notEqual(result.gamePosition, 'fixed');
        const resultScroll = await gamePage.evaluate(() => {
          const screen = document.getElementById('resultScreen');
          return { overflow: getComputedStyle(screen).overflowY, client: screen.clientHeight,
            scroll: screen.scrollHeight };
        });
        assert.match(resultScroll.overflow, /auto|scroll/);
        assert.deepEqual(gamePage.pageErrors, []);
      } finally {
        await gamePage.close();
      }
    });

    await test('all tutorial steps and controls are vertically reachable in short and enlarged layouts', async () => {
      for (const { height, scale } of [{ height: 480, scale: 1 }, { height: 360, scale: 1.65 }]) {
        const page = await browser.newPage({
          origin: server.origin, width: 320, height,
          media: { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] },
          initScripts: [NO_COMFORT_INIT]
        });
        try {
          await page.goto(server.origin + '/');
          await page.waitForFunction(() => document.querySelector('#howToPlayBtn'));
          await page.evaluate(textScale => document.documentElement.style.setProperty('--text-scale', textScale), scale);
          await page.click('#howToPlayBtn');
          for (const [index, tail] of ['.tutorial-letter.end', '.tutorial-step-note',
            '.tutorial-scoring > div:last-child dd'].entries()) {
            const step = index + 1;
            const geometry = () => page.evaluate(({ step, tail }) => {
              const stage = document.getElementById('tutorialSteps');
              const lesson = document.getElementById(`tutorialStep${step}`);
              const panel = stage.getBoundingClientRect();
              const visible = (box, clip, element) =>
                box.width > 0 && box.height > 0 && box.top >= Math.max(0, clip.top) - 1 &&
                box.bottom <= Math.min(innerHeight, clip.bottom) + 1 &&
                element.contains(document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2));
              const tailElement = lesson.querySelector(tail);
              const lastText = tailElement.lastChild;
              const end = document.createRange();
              end.setStart(lastText, lastText.length - 1);
              end.setEnd(lastText, lastText.length);
              const title = lesson.querySelector('h2');
              const card = stage.parentElement.getBoundingClientRect();
              const controls = [...stage.parentElement.querySelectorAll('button:not([hidden])')];
              return {
                current: Number(document.querySelector('[data-tutorial-dot][aria-current="step"]')?.dataset.tutorialDot),
                titleVisible: visible(title.getBoundingClientRect(), panel, title),
                tailVisible: visible(end.getBoundingClientRect(), panel, tailElement),
                controlsVisible: controls.every(control => visible(control.getBoundingClientRect(), card, control)),
                stageHeight: stage.clientHeight, overflow: stage.scrollHeight - stage.clientHeight,
                overflowMode: getComputedStyle(stage).overflowY, scroll: stage.scrollTop,
                focused: document.activeElement.id
              };
            }, { step, tail });

            const start = await geometry();
            const context = `${height}px height, ${scale}× text, step ${step}`;
            assert.equal(start.current, step, context);
            assert.ok(start.titleVisible && start.controlsVisible && start.stageHeight > 0,
              `${context}: title and all visible controls must start in view: ${JSON.stringify(start)}`);
            assert.equal(start.scroll, 0, `${context}: the new step starts at the top`);
            if (step > 1) await page.press('Tab'); // Last action wraps to Close.
            await page.press('Tab'); // Close to instructions.
            assert.equal((await geometry()).focused, 'tutorialSteps', context);
            if (scale > 1 && step === 3) {
              assert.ok(!start.tailVisible, `${context}: fixture must exercise clipped lesson text`);
            }
            if (!start.tailVisible) {
              assert.ok(start.overflow > 0 && /^(auto|scroll)$/.test(start.overflowMode),
                `${context}: clipped lesson text needs a native scroller`);
              let reach = await geometry();
              for (let i = 0; i < 4 && !reach.tailVisible; i++) {
                await pressScrollKey(page, 'PageDown');
                const prior = reach.scroll;
                await page.waitForFunction(previous => {
                  const stage = document.getElementById('tutorialSteps');
                  return stage.scrollTop > previous;
                }, [prior]);
                // Let the browser complete the default key scroll before sampling its end.
                await page.waitForTimeout(200);
                reach = await geometry();
              }
              assert.ok(reach.tailVisible && reach.scroll > 0 && reach.controlsVisible,
                `${context}: keyboard scrolling must reveal the lesson's last line, not hide the controls: ${JSON.stringify(reach)}`);
            }
            for (let dot = 1; dot <= 3; dot++) {
              await page.press('Tab');
              assert.equal(await page.evaluate(() => document.activeElement.dataset.tutorialDot), String(dot), context);
            }
            if (step > 1) {
              await page.press('Tab');
              assert.equal((await geometry()).focused, 'tutorialBack', context);
            }
            await page.press('Tab');
            assert.equal((await geometry()).focused, step === 3 ? 'tutorialGotItBtn' : 'tutorialNext', context);
            await page.press('Enter');
          }
          assert.equal(await page.evaluate(() => document.activeElement.id), 'howToPlayBtn',
            'activating Got it closes the tutorial and restores focus');
          assert.deepEqual(page.pageErrors, []);
        } finally { await page.close(); }
      }
    });

    await test('tutorial navigation, keyboard dismissal and reopening', async () => {
      for (const reduced of [false, true]) {
        const page = await browser.newPage({ origin: server.origin, width: 320, height: 568,
          media: reduced ? { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] } : null,
          initScripts: [NO_COMFORT_INIT] });
        try {
          await page.goto(server.origin + '/');
          await page.waitForFunction(() => document.querySelector('#howToPlayBtn'));
          await page.focus('#howToPlayBtn');
          await page.click('#howToPlayBtn');
          await page.waitForFunction(() => document.querySelector('#tutorialModal').classList.contains('active'));
          await page.focus('#tutorialNext');
          await page.press('Tab');
          assert.equal(await page.evaluate(() => document.activeElement.id), 'tutorialClose',
            'Tab must wrap from the last tutorial control to the first');
          await page.press('Tab', { modifiers: 8 });
          assert.equal(await page.evaluate(() => document.activeElement.id), 'tutorialNext',
            'Shift+Tab must wrap from the first tutorial control to the last');
          assert.equal(await page.evaluate(() => document.querySelectorAll('[data-tutorial-dot]').length), 3);
          const visibleText = () => page.evaluate(() => document.querySelector(
            '#tutorialModal [data-tutorial-step]:not([aria-hidden="true"])').textContent);
          const step = () => page.evaluate(() => document.querySelector('[data-tutorial-dot][aria-current="step"]')?.dataset.tutorialDot);
          assert.match(await visibleText(), /letters/i);
          assert.equal(await step(), '1');
          if (reduced) {
            assert.equal(await page.evaluate(() => document.querySelector('#tutorialModal').getAnimations({ subtree: true })
              .some(animation => animation.playState === 'running')), false, 'reduced motion must suppress tutorial animation');
          }
          assert.equal(await page.evaluate(() => {
            const dot = document.querySelectorAll('[data-tutorial-dot]')[1];
            dot.focus();
            return document.activeElement === dot;
          }), true, 'tutorial dots must be keyboard focusable');
          await page.press('Enter');
          assert.equal(await step(), '2');
          for (const word of ['ART', 'ADRIFT', 'APRICOT']) assert.match(await visibleText(), new RegExp(word, 'i'));
          assert.match(await visibleText(), /20 characters/i);
          await page.focus('#tutorialNext');
          await page.press('Enter');
          assert.equal(await step(), '3');
          assert.match(await visibleText(), /point per character/i);
          assert.match(await visibleText(), /first valid/i);
          assert.match(await visibleText(), /solo/i);
          assert.match(await visibleText(), /hyphens/i);
          assert.match(await visibleText(), /3 seconds/i);
          await page.focus('#tutorialBack');
          await page.press('Enter');
          assert.equal(await step(), '2');
          await page.focus('[data-tutorial-dot="3"]');
          await page.press('Enter');
          assert.equal(await step(), '3');
          await page.focus('[data-tutorial-dot="1"]');
          await page.press('Enter');
          assert.equal(await step(), '1');
          await pressEscape(page);
          assert.equal(await page.evaluate(() => document.querySelector('#tutorialModal').classList.contains('active')), false);
          assert.equal(await page.evaluate(() => document.querySelector('#tutorialModal').contains(document.activeElement)), false,
            'closing the dialog must not leave keyboard focus in hidden content');
          assert.equal(await page.evaluate(() => document.activeElement.id), 'howToPlayBtn',
            'Escape must restore focus to the opener');
          await page.click('#howToPlayBtn');
          await page.waitForFunction(() => document.querySelector('#tutorialModal').classList.contains('active'));
          assert.match(await visibleText(), /letters/i, 'reopening starts at the first step');
          await page.focus('#tutorialNext');
          await page.press('Enter');
          // Interrupt an in-flight transition with a media preference change.
          await page.setEmulatedMedia({ features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
          await pressEscape(page);
          assert.equal(await page.evaluate(() => document.querySelector('#tutorialModal').classList.contains('active')), false);
          assert.equal(await page.evaluate(() => document.querySelector('#tutorialModal').getAnimations({ subtree: true })
            .some(animation => animation.playState === 'running')), false, 'closing interrupted tutorial cleans up motion');
          assert.deepEqual(page.pageErrors, []);
        } finally { await page.close(); }
      }
    });

    await test('viewport-fit and safe-area insets preserve reachable controls in portrait and landscape', async () => {
      for (const fixture of [
        { width: 390, height: 844, safeArea: { top: 47, right: 0, bottom: 34, left: 0 } },
        { width: 568, height: 320, safeArea: { top: 0, right: 44, bottom: 21, left: 44 } }
      ]) {
        const page = await openGame(browser, server.origin, { ...fixture, playerNames: eightPlayers });
        try {
          assert.match(await page.evaluate(() => document.querySelector('meta[name="viewport"]').content), /viewport-fit=cover/);
          for (const selector of ['#wordInput', '#submitWordBtn']) {
            const point = await page._hitTarget(selector);
            assert.ok(point.x >= fixture.safeArea.left && point.x <= fixture.width - fixture.safeArea.right);
            assert.ok(point.y >= fixture.safeArea.top && point.y <= fixture.height - fixture.safeArea.bottom);
          }
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), true);
          assert.deepEqual(page.pageErrors, []);
        } finally { await page.close(); }
      }
    });

    const disconnectScenarios = [
      { name: 'comfort-portrait-320x568', width: 320, height: 568, safeArea: null },
      {
        name: 'comfort-portrait-320x568-notched',
        width: 320,
        height: 568,
        safeArea: { top: 47, right: 0, bottom: 34, left: 0 }
      },
      { name: 'comfort-landscape-568x320', width: 568, height: 320, safeArea: null },
      {
        name: 'comfort-landscape-568x320-notched',
        width: 568,
        height: 320,
        safeArea: { top: 0, right: 44, bottom: 21, left: 44 }
      }
    ];
    const disconnectedNames = Array.from(
      { length: 7 },
      (_, index) => `Player${index + 2}`.padEnd(20, 'X')
    );
    const fullRoster = ['Tester', ...disconnectedNames];

    for (const scenario of disconnectScenarios) {
      await test(`disconnect notice stays off tiles and native input (${scenario.name})`, async () => {
        const page = await openGame(browser, server.origin, {
          width: scenario.width,
          height: scenario.height,
          comfort: true,
          safeArea: scenario.safeArea,
          playerNames: fullRoster
        });
        try {
          assert.equal(scenario.safeArea !== null, scenario.name.includes('notched'));
          assert.ok(disconnectedNames.every(name => name.length === 20));

          await page.evaluate((names) => {
            for (let index = 0; index < names.length; index += 1) {
              window.__socket.fire('opponentDisconnected', {
                playerId: `p${index + 2}`,
                playerName: names[index]
              });
            }
          }, disconnectedNames);
          await page.waitForTimeout(300);

          const state = await page.evaluate((names) => {
            const banner = document.getElementById('gameDisconnectNotice') ||
              document.getElementById('disconnectBanner');
            const game = document.getElementById('gameScreen');
            const style = getComputedStyle(game);
            if (!banner) return { missing: true };

            const box = element => {
              const r = element.getBoundingClientRect();
              return {
                top: r.top,
                right: r.right,
                bottom: r.bottom,
                left: r.left,
                width: r.width,
                height: r.height
              };
            };
            const intersects = (a, b) => !(
              a.right <= b.left || a.left >= b.right ||
              a.bottom <= b.top || a.top >= b.bottom
            );
            const bannerBox = box(banner);
            const controls = [
              document.getElementById('submitWordBtn'),
              document.getElementById('wordInput'),
              document.getElementById('tile1'),
              document.getElementById('tile2')
            ].map(element => ({
              label: element.id || element.dataset.key || element.getAttribute('aria-label') || element.textContent.trim(),
              box: box(element),
              element
            }));

            const overlaps = controls
              .filter(control => intersects(control.box, bannerBox))
              .map(control => control.label);
            const sampledCovered = controls
              .filter(control => {
                const { box: r } = control;
                const hit = document.elementFromPoint(
                  r.left + r.width / 2,
                  r.top + r.height / 2
                );
                return !!hit && (hit === banner || banner.contains(hit) || !!hit.closest('#gameDisconnectNotice, #disconnectBanner'));
              })
              .map(control => control.label);

            const summary = banner.querySelector('.game-disconnect-summary');
            return {
              missing: false,
              role: banner.getAttribute('role'),
              position: getComputedStyle(banner).position,
              bannerBox,
              bannerText: banner.textContent,
              summary: summary ? summary.textContent.trim() : null,
              allDisconnectedNamesPresent: names.every(name => banner.textContent.includes(name)),
              overlaps,
              sampledCovered,
              paddingTop: parseFloat(style.paddingTop),
              paddingLeft: parseFloat(style.paddingLeft),
              paddingRight: parseFloat(style.paddingRight)
            };
          }, disconnectedNames);

          await page.screenshot(path.join(SCREENSHOTS, `disconnect-notice-${scenario.name}.png`));

          assert.equal(state.missing, false, 'disconnect notice was not rendered');
          assert.deepEqual(state.overlaps, [], `notice overlaps controls: ${JSON.stringify(state.overlaps)}`);
          assert.deepEqual(state.sampledCovered, [], `notice visually covers controls: ${JSON.stringify(state.sampledCovered)}`);
          assert.equal(state.position, 'static', 'game notice must live in the HUD, not the global fixed overlay');
          assert.equal(state.role, 'alert');
          assert.equal(state.summary, '7 players disconnected. Waiting to reconnect.');
          assert.equal(state.allDisconnectedNamesPresent, true, 'full disconnected names must remain accessible');
          assert.ok(state.bannerBox.height <= 40, `game notice must stay compact, got ${state.bannerBox.height}px`);

          const safeArea = scenario.safeArea;
          if (safeArea) {
            assert.ok(state.bannerBox.top >= safeArea.top - 0.5, 'notice must respect top safe area');
            assert.ok(state.bannerBox.left >= safeArea.left - 0.5, 'notice must respect left safe area');
            assert.ok(state.bannerBox.right <= scenario.width - safeArea.right + 0.5, 'notice must respect right safe area');
          }
          const geometry = await controlGeometry(page);
          assert.deepEqual(geometry.clipped, [], `controls clipped after notice: ${JSON.stringify(geometry.clipped)}`);
          assert.deepEqual(page.pageErrors, []);
        } finally {
          await page.close();
        }
      });
    }

    await test('conflict button copy fits on a safe-area phone without layout overflow', async () => {
      const page = await browser.newPage({
        width: 320,
        height: 568,
        origin: server.origin,
        safeArea: { top: 47, right: 0, bottom: 34, left: 0 }
      });
      try {
        await page.goto(server.origin + '/');
        await page.waitForFunction(() => window.__socket && document.getElementById('enterLobbyBtn'));
        const state = await page.evaluate(() => {
          setEnterButtonLabel(true);
          const button = document.getElementById('enterLobbyBtn');
          const rect = button.getBoundingClientRect();
          const container = getComputedStyle(document.querySelector('.container'));
          return {
            label: button.textContent,
            ariaLabel: button.getAttribute('aria-label'),
            fitsText: button.scrollWidth <= button.clientWidth + 1,
            insideViewport: rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
            horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
            paddingTop: parseFloat(container.paddingTop),
            paddingBottom: parseFloat(container.paddingBottom)
          };
        });
        assert.equal(state.label, 'PLAY AS NEW PLAYER');
        assert.equal(state.ariaLabel, 'PLAY AS NEW PLAYER');
        assert.equal(state.fitsText, true);
        assert.equal(state.insideViewport, true);
        assert.equal(state.horizontalOverflow, false);
        assert.ok(state.paddingTop >= 47);
        assert.ok(state.paddingBottom >= 34);
        await page.focus('#enterLobbyBtn');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'enterLobbyBtn');
        await page.screenshot(path.join(SCREENSHOTS, 'name-conflict-safearea-320x568.png'));
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    for (const owner of ['recap', 'profile settings']) {
      await test(`solo automatic next round handles focus from ${owner}`, async () => {
        const page = await openNamePage(browser, server.origin);
        try {
          await page.click('#soloBtn');
          await page.waitForFunction(() => document.querySelector('#gameScreen.solo-mode.active') &&
            currentRound === 1 && !document.getElementById('wordInput').disabled);
          const matchId = await page.evaluate(() => currentMatchId);
          const word = await soloWordForCurrentPair(page);
          assert.ok(word, 'the actual solo pair must have a typeable answer');
          await page.click('#wordInput');
          for (const character of word) await page.press(character);
          await page.press('Enter');
          await page.waitForFunction(() => document.querySelector('#resultScreen.active #resultCards .own-word'));
          assert.equal(await page.evaluate(() => document.querySelector('#resultCards .own-word').textContent), word);

          if (owner === 'recap') {
            assert.equal(await page.evaluate(() => {
              window.__trustedSoloTab = false;
              document.addEventListener('keydown', event => {
                if (event.key === 'Tab' && event.isTrusted) window.__trustedSoloTab = true;
              });
              return !document.hidden && document.activeElement !== document.getElementById('resultScreen');
            }), true, 'the visible recap must not already have focus');
            for (let i = 0; i < 2; i++) {
              await page.press('Tab');
              if (await page.evaluate(() => document.activeElement.id === 'resultScreen')) break;
            }
            assert.equal(await page.evaluate(() => window.__trustedSoloTab &&
              document.activeElement === document.getElementById('resultScreen') &&
              currentRound === 1 && !document.hidden), true, 'trusted Tab must reach the real solo recap');
          } else {
            await page.evaluate(() => showModal('profileModal', '#profileNameInput'));
            assert.equal(await page.evaluate(() => document.activeElement.id), 'profileNameInput');
          }

          // Advance by the production solo timer, not by sending another event.
          await page.waitForFunction(() => document.querySelector('#gameScreen.solo-mode.active') && currentRound === 2);
          assert.equal(await page.evaluate(() => currentMatchId), matchId);
          assert.deepEqual(await readNextRoundFocus(page), {
            screen: 'gameScreen', round: '2',
            focus: owner === 'recap' ? 'wordInput' : 'profileNameInput',
            ready: owner === 'recap'
          }, `automatic solo advance must respect focus ownership from ${owner}`);
          if (owner === 'recap') {
            // No Tab, click or scripted focus after the automatic advance.
            await page.press('a');
            assert.equal(await wordValue(page), 'A');
          } else {
            await page.press('x');
            assert.equal(await page.evaluate(() => document.getElementById('profileNameInput').value), 'x');
            assert.equal(await wordValue(page), '');
            await pressEscape(page);
            const afterClose = await readNextRoundFocus(page);
            assert.equal(afterClose.ready, true);
            assert.notEqual(afterClose.focus, 'wordInput', 'closing settings must not replay skipped focus');
          }
          assert.deepEqual(page.pageErrors, []);
        } finally { await page.close(); }
      });
    }

    await test('solo scores a fast valid word, shows BEST in the score slot, and emits no room events', async () => {
      const page = await openNamePage(browser, server.origin, {
        initScripts: [soloBestInit(42)]
      });
      try {
        const entry = await page.evaluate(() => {
          const button = document.getElementById('soloBtn');
          const badge = document.getElementById('soloBestName');
          const b = button.getBoundingClientRect();
          const s = badge.getBoundingClientRect();
          return {
            buttonText: button.textContent.trim(),
            badgeText: badge.textContent.trim(),
            sameRow: Math.abs((b.top + b.bottom) / 2 - (s.top + s.bottom) / 2) < 4,
            buttonLeftOfBadge: b.right <= s.left + 1,
            best: soloBest
          };
        });
        assert.equal(entry.buttonText, 'SOLO');
        assert.equal(entry.badgeText, 'BEST 42');
        assert.equal(entry.sameRow, true, 'BEST must sit next to the SOLO button');
        assert.equal(entry.buttonLeftOfBadge, true);
        assert.equal(entry.best, 42);

        await startSolo(page);
        const round = await page.evaluate(() => ({
          mode: soloMode,
          round: currentRound,
          total: totalRounds,
          remaining: roundDeadline - Date.now(),
          active: document.querySelector('.screen.active')?.id
        }));
        assert.equal(round.mode, true);
        assert.equal(round.round, 1);
        assert.equal(round.total, 10);
        assert.equal(round.active, 'gameScreen');
        assert.ok(round.remaining > 0 && round.remaining <= 10000);

        const board = await readScoreboard(page);
        assert.equal(board.bestHidden, false, 'solo score slot must show BEST');
        assert.equal(board.best, '42');
        assert.equal(board.you, '0');
        assert.equal(board.opponents.length, 0);
        await page.screenshot(path.join(SCREENSHOTS, 'solo-round-390x844.png'));

        const word = await soloWordForCurrentPair(page);
        assert.ok(word, 'solo round must expose a typeable dictionary word');
        await typeWord(page, word);
        await page.press('Enter');
        await page.waitForFunction(() => (
          document.querySelector('.screen.active')?.id === 'resultScreen' &&
          typeof soloScore !== 'undefined' && soloScore === 2
        ), [], 5000);

        const result = await page.evaluate(() => ({
          score: soloScore,
          resultText: document.getElementById('resultCards').textContent,
          bestStored: localStorage.getItem('wb_solo_best_v1'),
          emits: window.__socketEmits
        }));
        assert.equal(result.score, 2, 'valid word must score 1 point plus the within-3s bonus');
        assert.match(result.resultText, /2 points.*earned/i);
        assert.match(result.resultText, /speed bonus/i);
        // A duplicate end (submit timeout racing the round timer) must be inert.
        await page.evaluate(() => endSoloRound());
        assert.equal(await page.evaluate(() => soloScore), 2);
        await page.screenshot(path.join(SCREENSHOTS, 'solo-result-390x844.png'));
        assert.equal(result.bestStored, '42', 'a lower solo run must not overwrite the stored best');
        const forbidden = ['createRoom', 'joinRoom', 'submitWord', 'readyUp', 'startGame', 'requestPlayAgain'];
        assert.deepEqual(result.emits.filter(item => forbidden.includes(item.event)), [],
          'solo must not emit room or submission events');
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    await test('solo awards no speed bonus after 3 seconds and scores 0 for a missed round', async () => {
      const page = await openNamePage(browser, server.origin);
      try {
        await startSolo(page);
        const word = await soloWordForCurrentPair(page);
        assert.ok(word);
        await page.evaluate(() => { soloRoundStartTime = Date.now() - 4000; });
        await typeWord(page, word);
        await page.press('Enter');
        await page.waitForFunction(() => (
          document.querySelector('.screen.active')?.id === 'resultScreen' &&
          typeof soloScore !== 'undefined' && soloScore === 1
        ), [], 5000);

        let result = await page.evaluate(() => ({
          score: soloScore,
          text: document.getElementById('resultCards').textContent
        }));
        assert.equal(result.score, 1, 'a valid word after 3s scores one point, not two');
        assert.match(result.text, /1 point.*earned/i);
        assert.doesNotMatch(result.text, /1 points/);
        assert.doesNotMatch(result.text, /speed bonus/);

        // Skip the results pause; then let the second round expire untouched.
        await page.evaluate(() => startSoloRound());
        await page.waitForFunction(() => (
          document.querySelector('.screen.active')?.id === 'gameScreen' &&
          currentRound === 2
        ), [], 5000);
        await page.evaluate(() => { roundDeadline = Date.now() + 120; });
        await page.waitForFunction(() => (
          document.querySelector('.screen.active')?.id === 'resultScreen' &&
          currentRound === 2
        ), [], 5000);

        result = await page.evaluate(() => ({
          score: soloScore,
          text: document.getElementById('resultCards').textContent
        }));
        assert.equal(result.score, 1, 'a missed round must add zero');
        assert.match(result.text, /No word submitted/i);
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    await test('solo best persists, marks NEW BEST, replays fresh, and returns to the menu', async () => {
      const page = await openNamePage(browser, server.origin, {
        initScripts: [soloBestInit(5)]
      });
      try {
        await startSolo(page);
        await page.evaluate(() => {
          soloScore = 7;
          soloPreviousBest = 5;
          soloRound = 10;
          finishSoloRun();
        });
        await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'endScreen', [], 5000);

        let end = await page.evaluate(() => ({
          stored: localStorage.getItem('wb_solo_best_v1'),
          best: soloBest,
          endBest: document.getElementById('soloBestEnd').textContent,
          newBestHidden: document.getElementById('soloNewBestBadge').hidden,
          winner: document.getElementById('winnerDisplay').textContent,
          playAgainDisplay: document.getElementById('playAgainBtn').style.display,
          returnText: document.getElementById('returnToLobbyBtn').textContent
        }));
        assert.equal(end.stored, '7');
        assert.equal(end.best, 7);
        assert.equal(end.endBest, '7');
        assert.equal(end.newBestHidden, false, 'beating the stored best must show NEW BEST');
        assert.match(end.winner, /NEW BEST/);
        assert.equal(end.playAgainDisplay, 'inline-block');
        assert.equal(end.returnText, 'MAIN MENU');
        await page.screenshot(path.join(SCREENSHOTS, 'solo-end-390x844.png'));

        await page.click('#playAgainBtn');
        await page.waitForFunction(() => (
          document.querySelector('.screen.active')?.id === 'gameScreen' &&
          currentRound === 1 &&
          soloScore === 0
        ), [], 5000);
        const replay = await page.evaluate(() => ({
          best: soloBest,
          bestInSlot: document.getElementById('scoreHintBest').textContent,
          newBestHidden: document.getElementById('soloNewBestBadge').hidden
        }));
        assert.equal(replay.best, 7);
        assert.equal(replay.bestInSlot, '7');
        assert.equal(replay.newBestHidden, true);

        await page.evaluate(() => {
          soloScore = 3;
          soloRound = 10;
          soloPreviousBest = 7;
          finishSoloRun();
        });
        await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'endScreen', [], 5000);
        end = await page.evaluate(() => ({
          stored: localStorage.getItem('wb_solo_best_v1'),
          endBest: document.getElementById('soloBestEnd').textContent,
          newBestHidden: document.getElementById('soloNewBestBadge').hidden,
          winner: document.getElementById('winnerDisplay').textContent
        }));
        assert.equal(end.stored, '7', 'a worse replay must preserve the stored best');
        assert.equal(end.endBest, '7');
        assert.equal(end.newBestHidden, true);
        assert.match(end.winner, /SOLO SCORE 3/);

        await page.click('#returnToLobbyBtn');
        await page.waitForFunction(() => (
          document.querySelector('.screen.active')?.id === 'nameScreen' &&
          soloMode === false
        ), [], 5000);
        const menu = await page.evaluate(() => ({
          badge: document.getElementById('soloBestName').textContent,
          playAgainDisplay: document.getElementById('playAgainBtn').style.display
        }));
        assert.equal(menu.badge, 'BEST 7');
        assert.equal(menu.playAgainDisplay, 'none');
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    await test('solo end screen and announcement use singular and plural point forms', async () => {
      const page = await openNamePage(browser, server.origin);
      try {
        const readEnd = () => page.evaluate(() => ({
          winner: document.getElementById('winnerDisplay').textContent,
          announce: document.getElementById('srAnnounce').textContent,
          rankText: document.querySelector('#finalRankings .rank-score')?.textContent,
          rankLabel: document.querySelector('#finalRankings .rank-score')?.getAttribute('aria-label')
        }));

        await startSolo(page);
        await page.evaluate(() => {
          soloPreviousBest = 0;
          soloScore = 1;
          soloRound = 10;
          finishSoloRun();
        });
        await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'endScreen');
        let end = await readEnd();
        assert.equal(end.winner, 'NEW BEST — 1 point!');
        assert.equal(end.rankText, '1 pt');
        assert.equal(end.rankLabel, '1 point');
        assert.match(end.announce, /NEW BEST — 1 point!/);
        assert.match(end.announce, /Best 1 point\./);
        assert.doesNotMatch(end.announce, /1 points/);

        await page.click('#playAgainBtn');
        await page.waitForFunction(() => (
          document.querySelector('.screen.active')?.id === 'gameScreen' &&
          currentRound === 1
        ), [], 5000);
        await page.evaluate(() => {
          soloPreviousBest = 1;
          soloScore = 2;
          soloRound = 10;
          finishSoloRun();
        });
        await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'endScreen');
        end = await readEnd();
        assert.equal(end.winner, 'NEW BEST — 2 points!');
        assert.equal(end.rankText, '2 pts');
        assert.equal(end.rankLabel, '2 points');
        assert.match(end.announce, /NEW BEST — 2 points!/);
        assert.match(end.announce, /Best 2 points\./);
        assert.doesNotMatch(end.announce, /2 point\./);
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    await test('solo end-screen ranking label is exactly You and never truncates', async () => {
      const viewports = [
        { name: '320x568', width: 320, height: 568 },
        { name: '390x844', width: 390, height: 844 }
      ];
      for (const viewport of viewports) {
        const page = await openNamePage(browser, server.origin, {
          width: viewport.width,
          height: viewport.height
        });
        try {
          await startSolo(page);
          await page.evaluate(() => {
            soloPreviousBest = 0;
            soloScore = 1;
            soloRound = 10;
            finishSoloRun();
          });
          await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'endScreen');

          const state = await page.evaluate(() => {
            const nameEl = document.querySelector('#finalRankings .rank-name');
            const row = document.querySelector('#finalRankings .ranking-row');
            const rect = nameEl.getBoundingClientRect();
            return {
              text: nameEl.textContent,
              rowText: row ? row.textContent : '',
              scrollWidth: nameEl.scrollWidth,
              clientWidth: nameEl.clientWidth,
              width: rect.width
            };
          });

          assert.equal(state.text, 'You', `${viewport.name}: solo ranking label must be exactly You`);
          assert.doesNotMatch(state.rowText, /\(you\)/);
          assert.ok(state.width > 0, `${viewport.name}: ranking label must be visible`);
          assert.ok(
            state.scrollWidth <= state.clientWidth,
            `${viewport.name}: solo You label truncated (${state.scrollWidth} > ${state.clientWidth})`
          );
          await page.screenshot(path.join(SCREENSHOTS, `solo-end-label-${viewport.name}.png`));
          assert.deepEqual(page.pageErrors, []);
        } finally {
          await page.close();
        }
      }
    });

    await test('standings and round-result announcements use singular and plural point forms', async () => {
      const page = await openGame(browser, server.origin, {
        playerNames: ['Tester', 'Opponent']
      });
      try {
        const endWithScore = score => page.evaluate(points => {
          applyGameEnd({
            players: [
              { id: 'p1', name: 'Tester' },
              { id: 'p2', name: 'Opponent' }
            ],
            rankings: [
              { id: 'p1', name: 'Tester', score: points },
              { id: 'p2', name: 'Opponent', score: 0 }
            ],
            winnerId: 'p1',
            isTie: false,
            canPlayAgain: true,
            forfeit: false
          });
        }, score);
        const endState = () => page.evaluate(() => ({
          announce: document.getElementById('srAnnounce').textContent,
          rankName: document.querySelector('#finalRankings .rank-name')?.textContent,
          rankText: document.querySelector('#finalRankings .rank-score')?.textContent,
          rankLabel: document.querySelector('#finalRankings .rank-score')?.getAttribute('aria-label')
        }));

        await endWithScore(1);
        await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'endScreen');
        let state = await endState();
        assert.equal(state.rankName, 'Tester (you)', 'multiplayer must keep the (you) marker');
        assert.match(state.announce, /1\. Tester — 1 point\./);
        assert.doesNotMatch(state.announce, /1 points/);
        assert.equal(state.rankText, '1 pt');
        assert.equal(state.rankLabel, '1 point');

        await endWithScore(2);
        await page.waitForTimeout(50);
        state = await endState();
        assert.match(state.announce, /1\. Tester — 2 points\./);
        assert.equal(state.rankText, '2 pts');
        assert.equal(state.rankLabel, '2 points');

        // One and two earned points are real solo outcomes, not possible
        // multiplayer scores for a valid three-character word. Exercise the
        // actual submission/round lifecycle instead of delivering a stale
        // synthetic roundEnd from the end screen.
        const soloPage = await openNamePage(browser, server.origin);
        try {
          await startSolo(soloPage);
          await soloPage.evaluate(() => {
            currentStartLetter = 'A'; currentEndLetter = 'T';
            soloRoundStartTime = Date.now() - 4000;
          });
          await typeWord(soloPage, 'art');
          await soloPage.press('Enter');
          await soloPage.waitForFunction(() => soloScore === 1 &&
            document.querySelector('.screen.active')?.id === 'resultScreen');
          let announce = await soloPage.evaluate(() => document.getElementById('srAnnounce').textContent);
          assert.match(announce, /art.*1 point.*earned.*Total 1 point/i);
          assert.doesNotMatch(announce, /1 points/);
          assert.match(await soloPage.evaluate(() => document.getElementById('resultCards').textContent), /1 point.*earned/i);

          await soloPage.evaluate(() => startSoloRound());
          await soloPage.waitForFunction(() => currentRound === 2 &&
            document.querySelector('.screen.active')?.id === 'gameScreen');
          await soloPage.evaluate(() => {
            currentStartLetter = 'A'; currentEndLetter = 'T';
            soloRoundStartTime = Date.now();
          });
          await typeWord(soloPage, 'art');
          await soloPage.press('Enter');
          await soloPage.waitForFunction(() => soloScore === 3 &&
            document.querySelector('.screen.active')?.id === 'resultScreen');
          announce = await soloPage.evaluate(() => document.getElementById('srAnnounce').textContent);
          assert.match(announce, /art.*2 points.*earned.*Total 3 points/i);
          assert.match(await soloPage.evaluate(() => document.getElementById('resultCards').textContent), /2 points.*earned/i);
          assert.deepEqual(soloPage.pageErrors, []);
        } finally { await soloPage.close(); }
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    await test('corrupt solo best storage falls back to zero without throwing', async () => {
      const page = await openNamePage(browser, server.origin, {
        initScripts: [soloBestInit('{not valid json')]
      });
      try {
        const state = await page.evaluate(() => ({
          best: soloBest,
          badge: document.getElementById('soloBestName').textContent,
          raw: localStorage.getItem('wb_solo_best_v1')
        }));
        assert.equal(state.best, 0);
        assert.equal(state.badge, 'BEST 0');
        assert.equal(state.raw, '{not valid json');
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

    await test('solo completes a scoring round with no socket client at all', async () => {
      const noSocketServer = await startStaticServer(ROOT, { socketClient: false });
      const page = await openNamePage(browser, noSocketServer.origin, {
        initScripts: [NO_COMFORT_INIT]
      });
      try {
        const boot = await page.evaluate(() => ({
          ioType: typeof window.io,
          fakeSocket: typeof window.__socket,
          connected: socket.connected,
          soloButton: !!document.getElementById('soloBtn')
        }));
        assert.equal(boot.ioType, 'undefined');
        assert.equal(boot.fakeSocket, 'undefined');
        assert.equal(boot.connected, false);
        assert.equal(boot.soloButton, true);

        await startSolo(page);
        assert.equal(await page.evaluate(() => soloMode), true);
        const word = await soloWordForCurrentPair(page);
        assert.ok(word);
        await typeWord(page, word);
        await page.press('Enter');
        await page.waitForFunction(() => (
          document.querySelector('.screen.active')?.id === 'resultScreen' &&
          soloScore === 2
        ), [], 5000);

        const state = await page.evaluate(() => ({
          score: soloScore,
          resultText: document.getElementById('resultCards').textContent,
          fakeSocket: typeof window.__socket
        }));
        assert.equal(state.score, 2);
        assert.match(state.resultText, /2 points.*earned/i);
        assert.equal(state.fakeSocket, 'undefined');
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
        await noSocketServer.close();
      }
    });

    await test('browser harness blocks external requests and records no page exceptions', async () => {
      const page = await openGame(browser, server.origin);
      try {
        await page.evaluate(() => fetch('https://example.invalid/wordbridge-offline-probe').catch(() => null));
        assert.equal(page.blockedExternal.length > 0, true, 'expected the external request to be blocked');
        assert.equal(
          page.blockedExternal.every(url => !url.startsWith(server.origin)),
          true,
          `local URL was blocked: ${JSON.stringify(page.blockedExternal)}`
        );
        assert.equal(
          page.requestedUrls.every(url => url.startsWith(server.origin) || page.blockedExternal.includes(url)),
          true
        );
        assert.deepEqual(page.pageErrors, []);
      } finally {
        await page.close();
      }
    });

  } finally {
    await browser.close();
    await server.close();
  }

  const failed = results.filter(result => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) {
    console.log('Failures:');
    for (const failure of failed) console.log(`- ${failure.name}: ${failure.error.message}`);
    process.exitCode = 1;
  } else {
    console.log(`Screenshots: ${SCREENSHOTS}`);
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
