'use strict';

// Offline real-server screenshot QA. Viewport resizing is not an OS keyboard.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Browser } = require('./helpers/browser');
const { createGameServer } = require('../server');
const root = path.resolve(__dirname, '..');
const output = process.env.UI_SCREENSHOT_DIR || path.join(root, '.cache/wb-mobile/screens');
const lookup = JSON.parse(fs.readFileSync(path.join(root, 'word_lookup.json')));

async function screen(page, id) {
  try {
    await page.waitForFunction(expected => document.querySelector('.screen.active')?.id === expected, [id], 20000);
  } catch (error) {
    throw new Error(`${error.message}; expected ${id}; active=${await page.evaluate(() =>
      document.querySelector('.screen.active')?.id)}; page errors=${JSON.stringify(page.pageErrors)}`);
  }
}
async function client(browser, origin, name) {
  const page = await browser.newPage({ origin, width: 320, height: 568 });
  await page.goto(origin + '/');
  await page.waitForFunction(() => document.getElementById('wordInput') && typeof myPlayerId !== 'undefined', [], 20000);
  await page.waitForFunction(() => typeof socket !== 'undefined' && socket.connected &&
    typeof wordLookupClient !== 'undefined' && Object.keys(wordLookupClient).length > 0, [], 20000);
  await page.evaluate(() => {
    window.__qaRoundEnds = [];
    socket.on('roundEnd', data => window.__qaRoundEnds.push(data));
  });
  await page.evaluate(name => {
    document.querySelector('#playerNameInput').value = name;
    document.querySelector('#enterLobbyBtn').click();
  }, name);
  await page.waitForFunction(() => !!myPlayerId, [], 20000);
  await screen(page, 'lobbyScreen');
  return page;
}
async function audit(page, selectors) {
  const result = await page.evaluate(selectors => {
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft || 0, top = viewport?.offsetTop || 0;
    const right = left + (viewport?.width || innerWidth), bottom = top + (viewport?.height || innerHeight);
    return {
      horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      controls: selectors.map(({ selector, interactive }) => {
        const element = document.querySelector(selector);
        if (!element) return { selector, missing: true };
        const r = element.getBoundingClientRect();
        const x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2;
        const hit = document.elementFromPoint(x, y);
        return { selector, bounds: [r.left, r.top, r.right, r.bottom],
          fits: r.width > 0 && r.height > 0 && r.left >= left - 1 && r.right <= right + 1 &&
            r.top >= top - 1 && r.bottom <= bottom + 1,
          hit: !interactive || !!hit && (hit === element || element.contains(hit)) };
      })
    };
  }, selectors);
  assert.equal(result.horizontalOverflow, false, JSON.stringify(result));
  for (const control of result.controls) {
    assert.ok(control.fits && control.hit, JSON.stringify(control));
  }
}
const gameplayControls = [
  { selector: '#tile1' }, { selector: '#tile2' }, { selector: '#timer' },
  { selector: '#wordInput', interactive: true }, { selector: '#submitWordBtn', interactive: true }
];
async function reachableContent(page, selector) {
  await page._send('Page.bringToFront');
  const state = await page.evaluate(async selector => {
    const element = document.querySelector(selector);
    if (!element) return { missing: true };
    element.scrollIntoView({ block: 'center', inline: 'nearest' });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const r = element.getBoundingClientRect();
    const view = visualViewport;
    const left = view?.offsetLeft || 0, top = view?.offsetTop || 0;
    const right = left + (view?.width || innerWidth), bottom = top + (view?.height || innerHeight);
    const style = getComputedStyle(element);
    return { selector, bounds: [r.left, r.top, r.right, r.bottom], text: element.textContent.trim(),
      visible: style.display !== 'none' && style.visibility !== 'hidden' && !element.closest('[hidden], [aria-hidden="true"]'),
      fits: r.width > 0 && r.height > 0 && r.left >= left - 1 && r.right <= right + 1 &&
        r.top >= top - 1 && r.bottom <= bottom + 1 };
  }, selector);
  assert.ok(state.visible && state.fits && state.text, JSON.stringify(state));
}
async function match(browser, origin, count, failures) {
  const pages = [];
  try {
    for (let i = 0; i < count; i++) pages.push(await client(browser, origin, `Player${i + 1}`));
    const host = pages[0];
    await host.click('#createRoomBtn');
    await screen(host, 'roomLobbyScreen');
    const code = await host.evaluate(() => myRoomCode);
    for (const page of pages.slice(1)) {
      await page.evaluate(code => {
        document.querySelector('#joinRoomInput').value = code;
        document.querySelector('#joinRoomBtn').click();
      }, code);
      await screen(page, 'roomLobbyScreen');
    }
    for (const page of pages) await page.click('#readyUpLobbyBtn');
    await host.waitForFunction(n => players.length === n && players.every(player => player.ready), [count], 20000);
    await host.click('#startGameBtn');
    for (let round = 1; round <= 2; round++) {
      await Promise.all(pages.map(page => page.waitForFunction(n => currentRound === n &&
        document.querySelector('.screen.active')?.id === 'gameScreen', [round], 20000)));
      try { await audit(host, gameplayControls); }
      catch (error) { failures.push(`${count}-player round ${round} fit: ${error.message}`); }
      for (const selector of ['#wordInput', '#submitWordBtn']) {
        try { await host._hitTarget(selector); }
        catch (error) { failures.push(`${count}-player round ${round} reachability: ${error.message}`); }
      }
      await host.screenshot(path.join(output, `real-${count}-players-round-${round}.png`));
      if (round === 1 && count === 2) {
        await host.setViewport(320, 460);
        await host.focus('#wordInput');
        for (const c of 'W'.repeat(20)) await host.press(c);
        const long = await host.evaluate(() => {
          const input = document.querySelector('#wordInput');
          const style = getComputedStyle(input);
          const canvas = document.createElement('canvas');
          const ctx = canvas.getContext('2d');
          ctx.font = style.font;
          return { value: input.value, textWidth: ctx.measureText(input.value.toUpperCase()).width +
              (parseFloat(style.letterSpacing) || 0) * Math.max(0, input.value.length - 1),
            available: input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) };
        });
        assert.equal(long.value.length, 20);
        try { await audit(host, gameplayControls); }
        catch (error) { failures.push(`keyboard-sized viewport fit: ${error.message}`); }
        for (const selector of ['#wordInput', '#submitWordBtn']) {
          try { await host._hitTarget(selector); }
          catch (error) { failures.push(`keyboard-sized viewport reachability: ${error.message}`); }
        }
        await host.screenshot(path.join(output, 'real-long-word-keyboard-sized-viewport.png'));
        if (long.textWidth > long.available + 1) {
          failures.push(`20-character word is not fully visible: ${JSON.stringify(long)}`);
        }
        await host.evaluate(() => {
          const input = document.querySelector('#wordInput');
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await host.setViewport(320, 568);
      }
      const pair = await host.evaluate(() => (currentStartLetter + currentEndLetter).toLowerCase());
      const word = (lookup[pair] || []).find(w => /^[a-z-]{3,20}$/.test(w));
      assert.ok(word, `missing word for ${pair}`);
      for (const page of pages) {
        await page.focus('#wordInput');
        for (const c of word) await page.press(c);
        await page.press('Enter');
        const locked = await page.evaluate(() => ({
          submitted, input: document.querySelector('#wordInput').disabled,
          button: document.querySelector('#submitWordBtn').disabled
        }));
        assert.deepEqual(locked, { submitted: true, input: true, button: true },
          'each answer must be submitted and locked before round end');
      }
      await Promise.all(pages.map(page => screen(page, 'resultScreen')));
      const serverResults = await host.evaluate(n => window.__qaRoundEnds.find(data => data.round === n), round);
      assert.equal(serverResults.results.length, count);
      assert.ok(serverResults.results.every(result => result.isValid && result.word.toLowerCase() === word),
        `server must accept every player's answer: ${JSON.stringify(serverResults.results)}`);
      assert.equal(serverResults.pauseTime, 15, 'round end must advertise the configured pause');
      assert.ok(Number.isFinite(serverResults.pauseDeadline) && serverResults.pauseDeadline > 0,
        'round end must advertise an absolute pause deadline');
      const countdown = await host.evaluate(deadline => ({
        displayed: Number.parseInt(document.querySelector('#autoAdvanceTime').textContent, 10),
        expected: Math.ceil(Math.max(0, deadline - serverNow()) / 1000)
      }), serverResults.pauseDeadline);
      assert.ok(Number.isFinite(countdown.displayed) &&
        Math.abs(countdown.displayed - countdown.expected) <= 1,
      `result countdown must follow the authoritative pause deadline: ${JSON.stringify(countdown)}`);
      const disclosure = await host.evaluate(() => {
        const details = document.querySelector('#resultStandings');
        return { exists: !!details, open: !!details?.open };
      });
      assert.deepEqual(disclosure, { exists: true, open: false }, 'standings default to collapsed each round');
      const results = await host.evaluate(() => ({
        standings: document.querySelectorAll('#resultScores .standing-row').length,
        own: document.querySelector('#resultCards')?.textContent.trim(),
        podium: document.querySelectorAll('#resultPodium .podium-entry').length,
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth
      }));
      assert.equal(results.podium, Math.min(count, 3), JSON.stringify(results));
      assert.ok(results.own, 'own round outcome must be present');
      assert.equal(results.overflow, false, 'results must not overflow horizontally');
      await host.screenshot(path.join(output, `real-${count}-players-result-${round}.png`));
      for (const selector of ['#resultCards', '#resultPodium', '#autoAdvanceIndicator']) {
        try { await reachableContent(host, selector); }
        catch (error) { failures.push(`${count}-player result ${round} ${selector}: ${error.message}`); }
      }
      await host._hitTarget('#resultStandings summary');
      await host.focus('#resultStandings summary');
      await host.press('Enter');
      assert.equal(await host.evaluate(() => document.querySelector('#resultStandings').open), true);
      assert.equal(results.standings, count, JSON.stringify(results));
      assert.equal(await host.evaluate(() => [...document.querySelectorAll('#resultScores .standing-row')]
        .every(row => row.getClientRects().length > 0)), true);
      for (let i = 1; i <= count; i++) {
        try { await reachableContent(host, `#resultScores .standing-row:nth-child(${i})`); }
        catch (error) { failures.push(`${count}-player standing ${i}: ${error.message}`); }
      }
      if (count === 8) {
        await reachableContent(host, '#resultStandings summary');
        await host.screenshot(path.join(output, `real-8-players-result-${round}-expanded.png`));
        await host.evaluate(() => document.querySelector('#resultScores .standing-row:last-child')
          .scrollIntoView({ block: 'end' }));
        await host.screenshot(path.join(output, `real-8-players-result-${round}-expanded-bottom.png`));
        const best = Math.max(...serverResults.results.map(result => result.totalScore));
        const nonWinner = serverResults.results.find(result => result.totalScore < best);
        assert.ok(nonWinner, '8-player evidence must include a player outside first place');
        const other = pages.findIndex((_, index) => serverResults.results[index].playerId === nonWinner.playerId);
        // Use stable identities, not assumptions about result ordering.
        const ids = await Promise.all(pages.map(page => page.evaluate(() => myPlayerId)));
        const otherPage = pages[ids.indexOf(nonWinner.playerId)];
        assert.ok(otherPage, `missing client for ${nonWinner.playerId}; index hint ${other}`);
        assert.equal(await otherPage.evaluate(() => document.querySelector('#resultStandings').open), false);
        const own = await otherPage.evaluate(() => document.querySelector('#resultCards').textContent);
        assert.match(own, /rank (?:[2-8])/i, 'non-winner must see own rank');
        for (const selector of ['#resultCards', '#resultPodium', '#autoAdvanceIndicator']) {
          try { await reachableContent(otherPage, selector); }
          catch (error) { failures.push(`8-player non-winner result ${round} ${selector}: ${error.message}`); }
        }
        await otherPage._hitTarget('#resultStandings summary');
        await otherPage.focus('#resultStandings summary');
        await otherPage.press('Enter');
        assert.equal(await otherPage.evaluate(() => document.querySelector('#resultStandings').open), true);
        for (let i = 1; i <= 8; i++) {
          try { await reachableContent(otherPage, `#resultScores .standing-row:nth-child(${i})`); }
          catch (error) { failures.push(`8-player non-winner standing ${i}: ${error.message}`); }
        }
        await otherPage.screenshot(path.join(output, `real-8-players-result-${round}-non-winner-expanded.png`));
      }
    }
    for (const page of pages) {
      assert.deepEqual(page.pageErrors, []);
      assert.deepEqual(page.consoleErrors, []);
    }
  } finally {
    for (const page of pages) await page.close();
  }
}
async function main() {
  fs.mkdirSync(output, { recursive: true });
  const server = createGameServer({ roundTime: 30, pauseTime: 15, totalRounds: 2, logger: null });
  await server.listen(0, '127.0.0.1');
  const origin = `http://127.0.0.1:${server.server.address().port}`;
  const browser = await Browser.launch();
  try {
    const failures = [];
    for (const count of [2, 3, 8]) await match(browser, origin, count, failures);
    assert.deepEqual(failures, []);
    console.log(`PASS real-server mobile screenshots and assertions: ${output}`);
  } finally {
    await browser.close();
    await server.close();
  }
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
