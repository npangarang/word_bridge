'use strict';

// Focused regressions for compact game layouts; viewport emulation is not an OS keyboard.
const assert = require('node:assert/strict');
const path = require('node:path');
const { Browser, startStaticServer } = require('../helpers/browser');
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
