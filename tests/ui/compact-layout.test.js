'use strict';

// Focused regressions for compact game layouts; viewport emulation is not an OS keyboard.
const assert = require('node:assert/strict');
const path = require('node:path');
const { Browser, startStaticServer } = require('../helpers/browser');
const { captureStandings, assertStandings, assertNegativeControls } = require('../helpers/standings-oracle');
const root = path.resolve(__dirname, '../..');
const shots = process.env.UI_SCREENSHOT_DIR || path.join(root, 'screenshots/ui');

async function game(browser, origin, { width, height, safeArea = null, score = 0 }) {
  const page = await browser.newPage({ origin, width, height, safeArea,
    initScripts: [`localStorage.removeItem('wb_comfort_mode')`] });
  await page.goto(origin + '/');
  await page.waitForFunction(() => window.__socket && document.querySelector('#wordInput') &&
    typeof wordLookupClient !== 'undefined' && Object.keys(wordLookupClient).length);
  const now = Date.now();
  const players = Array.from({ length: 8 }, (_, i) => ({
    id: `p${i + 1}`, name: `Player${i + 1}`, score: i === 0 ? score : i,
    ready: true, connected: true, submitted: false
  }));
  await page.evaluate(({ now, players }) => {
    window.__socket.fire('nameConfirmed', { playerId: 'p1', name: 'Player1', resumeToken: 'compact-test', resumed: false });
    window.__socket.fire('roomStateRestored', {
      code: 'UITEST', state: 'playing', hostId: 'p1', maxPlayers: 8, players,
      categories: { noun_adj_verb: true, countries: true, us_states: true, us_cities: true },
      matchId: 'compact-match', roundStart: {
        round: 1, totalRounds: 10, startLetter: 'A', endLetter: 'T',
        deadline: now + 30000, timeLeft: 30, matchId: 'compact-match'
      },
      ownSubmission: null, lastRoundEnd: null, gameEnd: null, pauseDeadline: null,
      playAgainVoterIds: [], serverNow: now
    });
  }, { now, players });
  await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'gameScreen');
  await page.waitForTimeout(800);
  return page;
}

async function assertNoOverlap(page, selectors, context) {
  const state = await page.evaluate(selectors => {
    const items = selectors.map(selector => {
      const element = document.querySelector(selector);
      if (!element) return { selector, missing: true };
      const r = element.getBoundingClientRect();
      return { selector, left: r.left, top: r.top, right: r.right, bottom: r.bottom,
        width: r.width, height: r.height };
    });
    const intersections = [];
    for (let a = 0; a < items.length; a++) for (let b = a + 1; b < items.length; b++) {
      const x = items[a], y = items[b];
      if (Math.min(x.right, y.right, innerWidth) > Math.max(x.left, y.left, 0) + 1 &&
          Math.min(x.bottom, y.bottom, innerHeight) > Math.max(x.top, y.top, 0) + 1) {
        intersections.push([x.selector, y.selector]);
      }
    }
    return { items, intersections };
  }, selectors);
  assert.ok(state.items.every(item => !item.missing && item.width > 0 && item.height > 0),
    `${context}: missing or zero-sized element ${JSON.stringify(state)}`);
  assert.deepEqual(state.intersections, [], `${context}: overlapping visible regions ${JSON.stringify(state)}`);
}

// Deliberately do not scroll: every named region must fit together in the
// visual viewport, not merely be reachable one at a time.
async function assertSimultaneous(page, selectors, interactive, context) {
  const state = await page.evaluate(({ selectors, interactive }) => {
    const viewport = visualViewport;
    const left = viewport.offsetLeft, top = viewport.offsetTop;
    const right = left + viewport.width, bottom = top + viewport.height;
    const items = selectors.map(selector => {
      const element = document.querySelector(selector);
      if (!element) return { selector, missing: true };
      const r = element.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { selector, left: r.left, right: r.right, top: r.top, bottom: r.bottom,
        width: r.width, height: r.height,
        fits: r.width > 0 && r.height > 0 && r.left >= left - 1 && r.right <= right + 1 &&
          r.top >= top - 1 && r.bottom <= bottom + 1,
        hit: !interactive.includes(selector) || !!hit && (hit === element || element.contains(hit)) };
    });
    return { items, scrollX, scrollY, viewport: { left, top, right, bottom },
      documentWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth,
      screenScrollTop: document.querySelector('.screen.active').scrollTop };
  }, { selectors, interactive });
  assert.ok(state.documentWidth <= state.clientWidth && Math.abs(state.scrollX) <= 1 &&
    Math.abs(state.scrollY) <= 1 && Math.abs(state.screenScrollTop) <= 1,
  `${context}: overflow or scrolled: ${JSON.stringify(state)}`);
  assert.ok(state.items.every(item => item.fits && item.hit),
    `${context}: controls do not fit simultaneously: ${JSON.stringify(state)}`);
}

async function readable(page, selector, expected) {
  return page.evaluate(({ selector, expected }) => {
    const element = document.querySelector(selector);
    if (!element) return { error: 'missing' };
    element.scrollIntoView({ block: 'center', inline: 'nearest' });
    const range = document.createRange();
    range.selectNodeContents(element);
    const text = element.textContent.trim();
    const r = range.getBoundingClientRect();
    const ancestors = [];
    for (let parent = element; parent && parent !== document.body; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      const box = parent.getBoundingClientRect();
      if (/(hidden|clip|auto|scroll)/.test(style.overflowX + ' ' + style.overflowY)) {
        ancestors.push({ id: parent.id, left: box.left, right: box.right, top: box.top, bottom: box.bottom,
          x: style.overflowX, y: style.overflowY });
      }
    }
    const clipped = ancestors.filter(box =>
      (/(hidden|clip|auto|scroll)/.test(box.x) && (r.left < box.left - 1 || r.right > box.right + 1)) ||
      (/(hidden|clip|auto|scroll)/.test(box.y) && (r.top < box.top - 1 || r.bottom > box.bottom + 1)));
    return { text, expected, bounds: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
      fitsViewport: r.width > 0 && r.height > 0 && r.left >= -1 && r.right <= innerWidth + 1 &&
        r.top >= -1 && r.bottom <= innerHeight + 1,
      clipped };
  }, { selector, expected });
}

async function run() {
  const server = await startStaticServer(root);
  const browser = await Browser.launch();
  const pages = [];
  const failures = [];
  const controls = ['#tile1', '#tile2', '#timer', '#wordForm label', '#wordInput', '#submitWordBtn'];
  try {
    try {
      const page = await game(browser, server.origin, { width: 320, height: 360 });
      pages.push(page);
      await assertSimultaneous(page, controls, ['#wordInput', '#submitWordBtn'],
        '320x360 keyboard-height gameplay');
      assert.deepEqual(page.pageErrors, []);
      console.log('PASS keyboard-height gameplay controls fit together without scrolling');
    } catch (error) { failures.push(`keyboard-height gameplay: ${error.message}`); console.error(`FAIL ${failures.at(-1)}`); }

    for (const [width, height] of [[320, 360], [320, 568], [390, 640]]) try {
      const page = await game(browser, server.origin, { width, height });
      pages.push(page);
      // Mobile device metrics emulate a browser viewport, not an OS keyboard.
      await page.setViewport(width, height, { mobile: true });
      await page._send('Page.bringToFront');
      await page.waitForFunction(() => wordLookupReady && wordCategoriesReady);
      await page.tap('#wordInput');
      await page._send('Input.insertText', { text: 'ar' });
      await page.setViewport(width, Math.min(height, 360), { mobile: true });
      assert.equal(await page.evaluate(() => document.querySelector('#wordInput').value.toLowerCase()), 'ar');
      assert.equal(await page.evaluate(() => visualViewport.scale), 1, 'focusing must not zoom');
      await assertSimultaneous(page, controls, ['#wordInput', '#submitWordBtn'],
        `${width}x${Math.min(height, 360)} above-keyboard gameplay`);
      await page.waitForFunction(() => document.querySelector('#gameScreen').classList.contains('short-viewport') &&
        getComputedStyle(document.querySelector('#scoreHintPeers')).display === 'none');
      await page.evaluate(() => window.__socket.fire('playerSubmitted', { playerId: 'p2', playerName: 'Player2' }));
      await page.setViewport(width, 640, { mobile: true });
      await page.waitForFunction(() => !document.querySelector('#gameScreen').classList.contains('short-viewport') &&
        document.querySelector('#scoreHintPeers .score-hint-opponent')?.getBoundingClientRect().height > 0);
      const roster = ['#scoreHintMeRow', '#gameScoreMyName', '#gameScoreMyStatus',
        ...Array.from({ length: 7 }, (_, i) => `#scoreHintPeers .score-hint-opponent[data-pid="p${i + 2}"]`)];
      const checkRoster = async ownStatus => {
        await assertSimultaneous(page, roster, [], 'same-round expanded roster');
        const shown = await page.evaluate(() => ({
          own: document.querySelector('#scoreHintMeRow').innerText,
          peers: [...document.querySelectorAll('#scoreHintPeers .score-hint-opponent')].map(row => row.innerText)
        }));
        assert.match(shown.own, ownStatus);
        assert.ok(shown.own.includes('Player1'), `visible own name missing: ${JSON.stringify(shown)}`);
        assert.equal(shown.peers.length, 7);
        for (let i = 2; i <= 8; i++) {
          assert.ok(shown.peers.some(text => text.includes(`Player${i}`) &&
            (i === 2 ? /submitted|sent/i : /waiting/i).test(text)),
          `visible mixed-status roster missing Player${i}: ${JSON.stringify(shown)}`);
        }
      };
      await checkRoster(/waiting/i);
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'wordInput',
        'unsent same-round growth must retain focus');
      await page.setViewport(width, Math.min(height, 360), { mobile: true });
      await page.waitForFunction(() => document.querySelector('#gameScreen').classList.contains('short-viewport') &&
        getComputedStyle(document.querySelector('#scoreHintPeers')).display === 'none');
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'wordInput',
        'shrinking again must retain focus');
      await assertSimultaneous(page, controls, ['#wordInput', '#submitWordBtn'], 'same-round compact shrink');
      await page._send('Input.insertText', { text: 't' });
      await page.press('Enter');
      assert.deepEqual(await page.evaluate(() => window.__socketEmits.filter(item => item.event === 'submitWord')
        .map(item => item.data)), [{ word: 'art', matchId: 'compact-match', round: 1 }]);
      await page.evaluate(() => window.__socket.fire('roundStart', {
        round: 1, totalRounds: 10, startLetter: 'B', endLetter: 'Y',
        deadline: Date.now() + 30000, timeLeft: 30, matchId: 'stale-match'
      }));
      assert.deepEqual(await page.evaluate(() => {
        const field = document.querySelector('#wordInput');
        return [field.value.toLowerCase(), field.disabled, document.querySelector('#tile1').textContent];
      }), ['art', true, 'A'], 'a stale match cannot replace the accepted entry');
      await page.setViewport(width, 640, { mobile: true });
      await page.waitForFunction(() => document.querySelector('#scoreHintPeers .score-hint-opponent')?.getBoundingClientRect().height > 0);
      await checkRoster(/submitted|sent/i);
      assert.deepEqual(await page.evaluate(() => {
        const input = document.querySelector('#wordInput'), button = document.querySelector('#submitWordBtn');
        const r = button.getBoundingClientRect();
        return [input.value.toLowerCase(), input.disabled,
          button.hidden || getComputedStyle(button).display === 'none' || r.width === 0 || r.height === 0];
      }), ['art', true, true], 'same-round submitted growth keeps the answer and hides Submit');
      await page.setViewport(width, height, { mobile: true });
      await page.evaluate(() => window.__socket.fire('roundStart', {
        round: 2, totalRounds: 10, startLetter: 'A', endLetter: 'T',
        deadline: Date.now() + 30000, timeLeft: 30, matchId: 'compact-match'
      }));
      await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'gameScreen' &&
        !document.querySelector('#wordInput').disabled && !document.querySelector('#wordInput').value);
      await page.waitForFunction(() => document.activeElement.id === 'wordInput');
      assert.equal(await page.evaluate(() => visualViewport.scale), 1);
      assert.deepEqual(page.pageErrors, []);
      console.log(`PASS mobile draft, submit and next focus ${width}x${height}`);
    } catch (error) { failures.push(`mobile draft ${width}x${height}: ${error.message}`); console.error(`FAIL ${failures.at(-1)}`); }

    for (const [width, height] of [[320, 568], [390, 640]]) try {
      const page = await game(browser, server.origin, { width, height });
      pages.push(page);
      await page._send('Page.bringToFront');
      const results = Array.from({ length: 8 }, (_, i) => ({
          playerId: `p${i + 1}`, name: `Player${i + 1}LongNameXXXXX`,
          word: i === 0 ? 'abcdefghijklmnopqrst' : i === 1 ? 'adapt' : i === 2 ? 'adult' :
            i === 6 ? '' : i === 7 ? '(no submission)' : 'art',
          isValid: i !== 0 && i < 6, timeTaken: 1 + i / 10, points: i === 0 || i >= 6 ? 0 : i === 1 || i === 2 ? 5 : 3,
          bonus: 0, priorScore: 8 - i,
          totalScore: 8 - i + (i === 0 || i >= 6 ? 0 : i === 1 || i === 2 ? 5 : 3)
        }));
      await page.evaluate(results => {
        window.__socket.fire('roundEnd', { results, pair: ['A', 'T'], round: 1, matchId: 'compact-match',
          totalRounds: 10, examples: ['adrift'], pauseTime: 5, pauseDeadline: Date.now() + 5000 });
      }, results);
      await page.waitForFunction(() => {
        const screen = document.querySelector('#resultScreen');
        return screen.classList.contains('active') && getComputedStyle(screen).opacity === '1' &&
          !screen.getAnimations({ subtree: true }).some(animation => animation.playState === 'running');
      });
      assert.equal(await page.evaluate(() => document.querySelectorAll('#resultScores .standing-row').length), 8);
      const publicStandings = await captureStandings(page, true);
      assertStandings(publicStandings.genuine, results);
      assertNegativeControls(publicStandings.controls, results);
      assertStandings((await captureStandings(page)).genuine, results);
      const legend = await readable(page, '#longestWordLegend', '◆ Longest valid word');
      assert.equal(legend.text, '◆ Longest valid word');
      assert.ok(legend.fitsViewport && !legend.clipped.length, `legend clipped: ${JSON.stringify(legend)}`);
      await assertSimultaneous(page, ['.result-heading',
        ...Array.from({ length: 8 }, (_, i) => `#resultScores .standing-row[data-player-id="p${i + 1}"]`),
        '#examplesContainer'], [], `${width}x${height} complete recap`);
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('#resultScores .standing-row')]
        .every(row => /LongNameXXXXX/.test(row.textContent))), true);
      assert.match(await page.evaluate(() => document.querySelector('#resultScores [data-player-id="p1"]').textContent),
        /abcdefghijklmnopqrst.*invalid/i);
      const noValid = results.map(result => ({ ...result, isValid: false, points: 0,
        priorScore: result.totalScore }));
      await page.evaluate(results => {
        window.__socket.fire('roundStart', { round: 2, totalRounds: 10, startLetter: 'A', endLetter: 'T',
          deadline: Date.now() + 30000, timeLeft: 30, matchId: 'compact-match' });
        window.__socket.fire('roundEnd', { results, pair: ['A', 'T'], round: 2, matchId: 'compact-match',
          totalRounds: 10, examples: ['adrift'], pauseTime: 5, pauseDeadline: Date.now() + 5000 });
      }, noValid);
      await page.waitForFunction(() => document.querySelector('#resultScreen').classList.contains('active') &&
        getComputedStyle(document.querySelector('#resultScreen')).opacity === '1' &&
        !document.querySelector('#resultScores').getAnimations({ subtree: true })
          .some(animation => animation.playState === 'running'));
      assertStandings((await captureStandings(page)).genuine, noValid);
      assert.deepEqual(page.pageErrors, []);
      console.log(`PASS eight-player recap rows and longest ties at ${width}x${height}`);
    } catch (error) { failures.push(`eight-player recap ${width}x${height}: ${error.message}`); console.error(`FAIL ${failures.at(-1)}`); }

    try {
      const page = await browser.newPage({ origin: server.origin, width: 568, height: 320,
        initScripts: [`localStorage.setItem('wb_comfort_mode', JSON.stringify({ enabled: true }))`] });
      pages.push(page);
      await page.goto(server.origin + '/');
      await page.waitForFunction(() => window.__socket && typeof showScreen === 'function');
      await page.evaluate(() => {
        window.__socket.fire('nameConfirmed', { playerId: 'p1', name: 'Tester', resumeToken: 'modal-test', resumed: false });
        window.__socket.fire('onlinePlayers', [{ id: 'p1', name: 'Tester', status: 'online' },
          { id: 'p2', name: 'Opponent', status: 'online' }]);
        showScreen('lobbyScreen');
      });
      await page.waitForFunction(() => document.querySelector('.screen.active')?.id === 'lobbyScreen' &&
        !!document.querySelector('#onlinePlayers .challenge-btn'));
      await page.focus('#onlinePlayers .challenge-btn');
      await page.press('Enter');
      await page.waitForFunction(() => document.querySelector('#challengeModal').classList.contains('active'));
      async function focusVisible(label) {
        const state = await page.evaluate(() => {
          const modal = document.querySelector('#challengeModal .modal-content');
          const focused = document.activeElement;
          const r = focused.getBoundingClientRect(), m = modal.getBoundingClientRect(), v = visualViewport;
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return { id: focused.id, inside: modal.contains(focused), hit: hit === focused || focused.contains(hit),
            fits: r.width > 0 && r.height > 0 && r.left >= Math.max(m.left, v.offsetLeft) - 1 &&
              r.right <= Math.min(m.right, v.offsetLeft + v.width) + 1 &&
              r.top >= Math.max(m.top, v.offsetTop) - 1 &&
              r.bottom <= Math.min(m.bottom, v.offsetTop + v.height) + 1 };
        });
        assert.ok(state.inside && state.fits && state.hit, `${label}: ${JSON.stringify(state)}`);
      }
      assert.equal(await page.evaluate(() => document.body.classList.contains('comfort-mode')), true);
      await focusVisible('initial challenge focus');
      await page.press('Tab');
      await focusVisible('challenge focus after Tab');
      assert.deepEqual(page.pageErrors, []);
      console.log('PASS short Comfort challenge focus is visible inside the modal');
    } catch (error) { failures.push(`short Comfort challenge: ${error.message}`); console.error(`FAIL ${failures.at(-1)}`); }

    try {
    const landscape = await game(browser, server.origin, { width: 568, height: 320,
      safeArea: { top: 0, right: 44, bottom: 21, left: 44 } });
    pages.push(landscape);
    for (const target of ['#wordInput', '#submitWordBtn']) {
      await landscape._hitTarget(target);
      await landscape.screenshot(path.join(shots, 'compact-notched-landscape.png'));
      await assertNoOverlap(landscape, controls, `notched landscape after reaching ${target}`);
    }
    assert.deepEqual(landscape.pageErrors, []);
    console.log('PASS notched landscape has reachable, non-overlapping gameplay controls');
    } catch (error) { failures.push(`notched landscape: ${error.message}`); console.error(`FAIL ${failures.at(-1)}`); }

    for (const score of [99, 999]) {
      try {
      const page = await game(browser, server.origin, { width: 320, height: 280, score });
      pages.push(page);
      const state = await readable(page, '#scoreHintYou', String(score));
      const row = await readable(page, '#scoreHintMeRow', `You: ${score}`);
      await page.screenshot(path.join(shots, `compact-8players-score-${score}.png`));
      assert.equal(state.text, String(score));
      assert.ok(state.fitsViewport && !state.clipped.length, `compact score clipped: ${JSON.stringify(state)}`);
      assert.match(row.text, /You\s*:/i);
      assert.ok(row.text.includes(String(score)) && row.fitsViewport && !row.clipped.length,
        `compact own-score label and value must both be visible: ${JSON.stringify(row)}`);
      assert.deepEqual(page.pageErrors, []);
      console.log(`PASS 320x280 eight-player HUD shows ${score}`);
      } catch (error) { failures.push(`compact score ${score}: ${error.message}`); console.error(`FAIL ${failures.at(-1)}`); }
    }

    try {
    const notice = await game(browser, server.origin, { width: 320, height: 568 });
    pages.push(notice);
    await notice.evaluate(() => window.__socket.fire('opponentDisconnected', {
      playerId: 'p2', playerName: 'Player2'
    }));
    await notice.waitForFunction(() => !!document.querySelector('#gameDisconnectNotice .game-disconnect-summary'));
    const summary = await readable(notice, '#gameDisconnectNotice .game-disconnect-summary', '1 player disconnected.');
    await notice.screenshot(path.join(shots, 'compact-disconnect-notice.png'));
    assert.match(summary.text, /1 player disconnected/i);
    assert.ok(summary.fitsViewport && !summary.clipped.length, `disconnect text clipped: ${JSON.stringify(summary)}`);
    await assertNoOverlap(notice, ['#gameDisconnectNotice', ...controls],
      '320x568 disconnect notice');
    assert.deepEqual(notice.pageErrors, []);
    console.log('PASS disconnect notice text remains readable and off gameplay controls');
    } catch (error) { failures.push(`disconnect notice: ${error.message}`); console.error(`FAIL ${failures.at(-1)}`); }
    assert.deepEqual(failures, []);
  } finally {
    for (const page of pages) await page.close();
    await browser.close();
    await server.close();
  }
}
run().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
