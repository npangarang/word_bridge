'use strict';

// Optional offline, real-server mobile QA. Resizing emulates a viewport, not an OS keyboard.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Browser } = require('./helpers/browser');
const { captureStandings, assertStandings, assertNegativeControls } = require('./helpers/standings-oracle');
const { createGameServer } = require('../server');
const root = path.resolve(__dirname, '..');
const output = process.env.UI_SCREENSHOT_DIR || path.join(root, '.cache/wb-mobile/round-v2/polish');
const lookup = JSON.parse(fs.readFileSync(path.join(root, 'word_lookup.json')));
const names = ['ZinniaQuillington', 'BrambleWicklesworth', 'FizzlebottomMoon', 'CloverTanglewood',
  'WobbletonSparkle', 'PuddlewhiskFern', 'MossyThunderwick', 'NimbleberryCloud'];

async function screen(page, id) {
  await page.waitForFunction(expected => document.querySelector('.screen.active')?.id === expected, [id], 20000);
}

async function foreground(page) {
  await page._send('Page.bringToFront');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function capture(page, file, expectedScreen) {
  await foreground(page);
  if (expectedScreen) {
    assert.equal(await page.evaluate(() => document.querySelector('.screen.active')?.id), expectedScreen,
      `refusing stale ${file} screenshot`);
  }
  await page.screenshot(path.join(output, file));
}

async function client(browser, origin, name, captureTutorial = false) {
  const page = await browser.newPage({ origin, width: 320, height: 568 });
  try {
  // Explicit rather than relying on the harness default.
  await page.setViewport(320, 568, { mobile: true });
  await page._send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await page.goto(origin + '/');
  await page.waitForFunction(() => typeof socket !== 'undefined' && socket.connected &&
    typeof wordLookupClient !== 'undefined' && Object.keys(wordLookupClient).length > 0, [], 20000);
  if (captureTutorial) await tutorial(page);
  await page.evaluate(() => {
    window.__qaRoundEnds = [];
    window.__qaRecapSamples = [];
    socket.on('roundEnd', data => {
      window.__qaRoundEnds.push(data);
      window.__qaRecapSamples.push({
        round: data.round,
        screen: document.querySelector('.screen.active')?.id,
        tallies: [...document.querySelectorAll('#resultScores .standing-row')].map(row => ({
          id: row.dataset.playerId,
          value: Number(row.querySelector('.result-tally')?.textContent)
        }))
      });
    });
  });
  await page.evaluate(name => {
    document.querySelector('#playerNameInput').value = name;
    document.querySelector('#enterLobbyBtn').click();
  }, name);
  await page.waitForFunction(() => !!myPlayerId, [], 20000);
  await screen(page, 'lobbyScreen');
  return page;
  } catch (error) {
    await page.close();
    throw error;
  }
}

async function auditFit(page, selectors) {
  await foreground(page);
  const state = await page.evaluate(selectors => {
    const v = visualViewport, left = v.offsetLeft, top = v.offsetTop;
    return {
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      controls: selectors.map(selector => {
        const el = document.querySelector(selector);
        if (!el) return { selector, missing: true };
        const r = el.getBoundingClientRect(), style = getComputedStyle(el);
        let clipped = false;
        for (let parent = el.parentElement; parent; parent = parent.parentElement) {
          const ps = getComputedStyle(parent), pr = parent.getBoundingClientRect();
          if (ps.display === 'none' || ps.visibility === 'hidden' || parent.hidden) clipped = true;
          if (/(hidden|clip|auto|scroll)/.test(ps.overflowX) && (r.left < pr.left - 1 || r.right > pr.right + 1)) clipped = true;
          if (/(hidden|clip|auto|scroll)/.test(ps.overflowY) && (r.top < pr.top - 1 || r.bottom > pr.bottom + 1)) clipped = true;
        }
        return { selector, bounds: [r.left, r.top, r.right, r.bottom],
          fits: !clipped && style.visibility !== 'hidden' && style.display !== 'none' && r.width > 0 && r.height > 0 &&
            r.left >= left - 1 && r.right <= left + v.width + 1 &&
            r.top >= top - 1 && r.bottom <= top + v.height + 1 };
      })
    };
  }, selectors);
  assert.equal(state.overflow, false, JSON.stringify(state));
  assert.ok(state.controls.every(item => item.fits), JSON.stringify(state));
}

async function record(failures, label, action) {
  try { await action(); } catch (error) { failures.push(`${label}: ${error.message}`); }
}

async function tutorial(page) {
  await page.click('#howToPlayBtn');
  await page.waitForFunction(() => {
    const modal = document.querySelector('#tutorialModal');
    return modal && getComputedStyle(modal).display !== 'none' && modal.getClientRects().length > 0;
  });
  const dots = await page.evaluate(() => document.querySelectorAll('[data-tutorial-dot]').length);
  assert.equal(dots, 3, 'tutorial must expose exactly three steps');
  for (let i = 0; i < dots; i++) {
    await page.waitForFunction(index => {
      const dot = document.querySelectorAll('[data-tutorial-dot]')[index];
      const step = document.querySelector(`[data-tutorial-step="${index + 1}"]`);
      return dot?.getAttribute('aria-current') === 'step' && step &&
        step.getAttribute('aria-hidden') !== 'true' &&
        !step.getAnimations({ subtree: true }).some(animation => animation.playState === 'running');
    }, [i], 5000);
    await capture(page, `tutorial-${i + 1}.png`);
    if (i + 1 < dots) {
      await page.click('#tutorialNext');
      await foreground(page);
    }
  }
  await page.click('#tutorialClose');
}

async function submit(page, word) {
  // Input event exercises the app's normal validation, with fewer CDP calls than typing 8 words.
  await page.evaluate(word => {
    const input = document.querySelector('#wordInput');
    input.value = word;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#wordForm').requestSubmit();
  }, word);
  await page.waitForFunction(() => submitted && document.querySelector('#wordInput').disabled, [], 5000);
}

async function waitViewportLayout(page, width, height, compact) {
  await foreground(page);
  await page.waitForFunction(({ width, height, compact }) => {
    const screen = document.querySelector('#gameScreen');
    const peers = document.querySelector('#scoreHintPeers');
    const shown = el => !!el && el.getClientRects().length > 0 &&
      getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility === 'visible';
    if (Math.round(visualViewport.width) !== width || Math.round(visualViewport.height) !== height ||
        screen.classList.contains('short-viewport') !== compact) return false;
    if (compact) return getComputedStyle(peers).display === 'none';
    return shown(peers) && shown(document.querySelector('#gameScoreMyName')) &&
      shown(document.querySelector('#gameScoreMyStatus')) &&
      [...peers.querySelectorAll('.score-hint-opponent')].every(row =>
        shown(row) && shown(row.querySelector('.score-hint-opp-name')) &&
        shown(row.querySelector('.game-score-status')));
  }, [{ width, height, compact }], 5000);
}

async function statuses(page, expected, ownScore, word, viewport = [390, 640]) {
  await waitViewportLayout(page, ...viewport, false);
  await page.waitForFunction(expected => {
    const rows = [...document.querySelectorAll('#scoreHintPeers .score-hint-opponent')];
    return rows.length === expected.length && expected.every(({ id, status, score }) => {
      const row = rows.find(el => el.dataset.pid === id);
      return row && row.dataset.name === expected.find(item => item.id === id).name &&
        new RegExp(status === 'submitted' ? 'submitted|sent' : 'waiting', 'i').test(row.textContent) &&
        Number(row.dataset.score) === score;
    });
  }, [expected], 5000);
  const snapshot = await page.evaluate(({ expected, ownScore, word }) => {
    const rows = [...document.querySelectorAll('#scoreHintPeers .score-hint-opponent')];
    const me = document.querySelector('#scoreHintMeRow');
    const input = document.querySelector('#wordInput');
    return {
      scale: visualViewport.scale, ownScore: Number(document.querySelector('#scoreHintYou')?.textContent),
      ownWord: input?.value.toLowerCase(), ownSubmitted: submitted && input?.disabled,
      submitted,
      ownName: document.querySelector('#gameScoreMyName')?.innerText,
      expectedOwnName: players.find(player => player.id === myPlayerId)?.name,
      peers: rows.map(row => ({ id: row.dataset.pid, text: row.innerText, rawText: row.textContent,
        score: Number(row.dataset.score), name: row.dataset.name })),
      ownText: me?.innerText, active: document.querySelector('.screen.active')?.id
    };
  }, { expected, ownScore, word });
  assert.equal(snapshot.active, 'gameScreen');
  assert.equal(snapshot.scale, 1, `unexpected mobile zoom: ${JSON.stringify(snapshot)}`);
  assert.equal(snapshot.ownScore, ownScore, JSON.stringify(snapshot));
  assert.ok(snapshot.expectedOwnName && snapshot.ownName === snapshot.expectedOwnName,
    `own visible name missing: ${JSON.stringify(snapshot)}`);
  assert.match(snapshot.ownText || '', snapshot.submitted ? /submitted|sent/i : /waiting/i,
    `own visible status missing: ${JSON.stringify(snapshot)}`);
  for (const peer of expected) {
    const shown = snapshot.peers.find(item => item.id === peer.id);
    assert.ok(shown?.text.includes(peer.name) &&
      new RegExp(peer.status === 'submitted' ? 'submitted|sent' : 'waiting', 'i').test(shown.text),
    `peer name and status must be visible: ${JSON.stringify(shown)}`);
  }
  if (word) {
    assert.equal(snapshot.ownWord, word);
    assert.equal(snapshot.ownSubmitted, true, 'own accepted answer must remain visible and locked');
    assert.ok(snapshot.peers.every(peer =>
      !peer.rawText.replace(peer.name, '').toLowerCase().includes(word.toLowerCase())),
      `opponent answer leaked: ${JSON.stringify(snapshot.peers)}`);
  }
  await auditFit(page, ['#scoreHintMeRow', '#gameScoreMyName', '#gameScoreMyStatus',
    ...expected.flatMap(({ id }) => {
      const row = `#scoreHintPeers .score-hint-opponent[data-pid="${id}"]`;
      return [row, `${row} .score-hint-opp-name`, `${row} .game-score-status`];
    })]);
}

async function reachable(page, selector) {
  await foreground(page);
  await page.evaluate(selector => document.querySelector(selector)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), selector);
  await auditFit(page, [selector]);
}

async function match(browser, origin, count, failures) {
  const pages = [];
  const originalRandom = Math.random;
  let pairDraws = 0;
  try {
    // Parallel setup keeps eight-player runs comfortably within match deadlines.
    const created = await Promise.allSettled(names.slice(0, count).map((name, i) =>
      client(browser, origin, name, count === 2 && i === 0)));
    pages.push(...created.filter(r => r.status === 'fulfilled').map(r => r.value));
    const rejected = created.find(r => r.status === 'rejected');
    if (rejected) throw rejected.reason;
    const host = pages[0];
    await host.click('#createRoomBtn');
    await screen(host, 'roomLobbyScreen');
    const code = await host.evaluate(() => myRoomCode);
    await Promise.all(pages.slice(1).map(async page => {
      await page.evaluate(code => {
        document.querySelector('#joinRoomInput').value = code;
        document.querySelector('#joinRoomBtn').click();
      }, code);
      await screen(page, 'roomLobbyScreen');
    }));
    await Promise.all(pages.map(page => page.click('#readyUpLobbyBtn')));
    await host.waitForFunction(n => players.length === n && players.every(player => player.ready), [count], 20000);
    const ids = await Promise.all(pages.map(page => page.evaluate(() => myPlayerId)));
    if (count === 2) await host.setViewport(320, 360, { mobile: true });
    await foreground(host);
    // Only intercept the in-process server's pair draw; room codes, socket.io,
    // browser behavior, and every other Math.random caller remain unchanged.
    // With the default all-categories-enabled lobby the server uses this same
    // insertion-ordered set of nonempty production lookup keys.
    const keys = Object.keys(lookup).filter(key => lookup[key]?.length);
    const atIndex = keys.indexOf('at');
    assert.ok(atIndex >= 0 && lookup.at.includes('art') && lookup.at.includes('adrift'));
    Math.random = function qaPairRandom() {
      if (/\bat getRandomPair \(/.test(new Error().stack || '')) {
        pairDraws++;
        return (atIndex + 0.5) / keys.length;
      }
      return originalRandom();
    };
    await host.click('#startGameBtn');
    let firstRanks;
    let scores = Object.fromEntries(ids.map(id => [id, 0]));
    for (let round = 1; round <= 2; round++) {
      await Promise.all(pages.map(page => page.waitForFunction(n => currentRound === n &&
        document.querySelector('.screen.active')?.id === 'gameScreen', [round], 20000)));
      await foreground(host);
      const controls = ['#tile1', '#tile2', '#timer', '#wordInput', '#submitWordBtn'];
      const pair = await host.evaluate(() => (currentStartLetter + currentEndLetter).toLowerCase());
      assert.equal(pair, 'at', 'authoritative server must draw A–T');
      const valid = round === 1 ? 'art' : 'adrift';
      const invalid = pair[0] + 'z'.repeat(18) + pair[1];
      const expectedPeers = (view, sent) => ids.map((id, i) => ({
        id, name: names[i], status: sent.includes(i) ? 'submitted' : 'waiting', score: scores[id]
      })).filter((_, i) => i !== view);
      assert.ok(!(lookup[pair] || []).includes(invalid), `invented word unexpectedly in dictionary: ${invalid}`);
      assert.ok(invalid.length > valid.length, 'invalid answer must be longer than valid answers');
      if (round === 2 && count === 2) {
        assert.equal(await host.evaluate(() => document.activeElement?.id), 'wordInput',
          'next round must restore default focus after viewport growth');
      }
      if (round === 1 && count === 2) {
        assert.equal(await host.evaluate(() => document.activeElement?.id), 'wordInput',
          'round must initially focus the input');
        await host._send('Input.insertText', { text: 'W'.repeat(20) });
        const textFit = await host.evaluate(() => {
          const input = document.querySelector('#wordInput'), style = getComputedStyle(input);
          const ctx = document.createElement('canvas').getContext('2d');
          ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          return { value: input.value, measured: ctx.measureText(input.value).width +
            (parseFloat(style.letterSpacing) || 0) * Math.max(0, input.value.length - 1),
            available: input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) };
        });
        assert.equal(textFit.value, 'W'.repeat(20));
        await record(failures, '20-character compact input text fit', async () =>
          assert.ok(textFit.measured <= textFit.available + 1, JSON.stringify(textFit)));
        await capture(host, 'game-320x360-long-word.png', 'gameScreen');
        for (const [width, height] of [[320, 360], [320, 568], [390, 640], [320, 360]]) {
          await host.setViewport(width, height, { mobile: true });
          await waitViewportLayout(host, width, height, height === 360);
          assert.equal(await host.evaluate(() => document.activeElement?.id), 'wordInput',
            `focus lost at ${width}x${height}`);
          await record(failures, `${width}x${height} simultaneous fit`, () => auditFit(host, controls));
          if (height === 568 || height === 640) {
            await statuses(host, expectedPeers(0, []), scores[ids[0]], undefined, [width, height]);
            assert.equal(await host.evaluate(() => document.activeElement?.id), 'wordInput',
              'same-round growth must retain input focus while roster is visible');
          }
          await capture(host, `game-${width}x${height}.png`, 'gameScreen');
          for (const selector of ['#wordInput', '#submitWordBtn']) {
            await record(failures, `${width}x${height} reach ${selector}`, () => host._hitTarget(selector));
          }
        }
        await host.press('a', { modifiers: 2 });
        await host._send('Input.insertText', { text: valid });
        await host.press('Enter');
        await host.waitForFunction(() => submitted && document.querySelector('#wordInput').disabled, [], 5000);
        await host.setViewport(320, 568, { mobile: true });
        await statuses(host, expectedPeers(0, [0]), scores[ids[0]], valid, [320, 568]);
        assert.equal(await host.evaluate(() => {
          const el = document.querySelector('#submitWordBtn'), r = el.getBoundingClientRect();
          return getComputedStyle(el).display === 'none' || el.hidden || r.width === 0 || r.height === 0;
        }), true, 'submitted growth must not show a giant disabled Submit');
      }
      // Statuses may intentionally be suppressed in compact-height layouts.
      await Promise.all(pages.map(page => page.setViewport(390, 640, { mobile: true })));
      if (!(round === 1 && count === 2)) {
        await capture(host, `real-${count}-round-${round}-waiting.png`, 'gameScreen');
      }
      if (!(round === 1 && count === 2)) {
        await record(failures, `${count}-player gameplay simultaneous fit`, () => auditFit(host, controls));
        for (const selector of ['#wordInput', '#submitWordBtn']) {
          await record(failures, `${count}-player gameplay reach ${selector}`, () => host._hitTarget(selector));
        }
      }
      await statuses(host, expectedPeers(0, round === 1 && count === 2 ? [0] : []), scores[ids[0]]);
      // Round 1 host wins speed; round 2 host's longer invalid answer cannot win longest.
      const order = round === 1 ? pages.map((_, i) => i) : [1, 0, ...pages.map((_, i) => i).slice(2)];
      if (!(round === 1 && count === 2)) await submit(pages[order[0]], valid);
      if (round === 1) {
        await statuses(pages[1], expectedPeers(1, [0]), scores[ids[1]]);
        await capture(pages[1], `real-${count}-round-${round}-mixed-status.png`, 'gameScreen');
      }
      // Keep the final participant unsubmitted while viewing a submitted player's phone.
      const last = round === 1 ? count - 1 : 0;
      for (const i of order.slice(1).filter(i => i !== last)) await submit(pages[i], valid);
      const observer = round === 1 ? 0 : 1;
      const sent = ids.map((_, i) => i).filter(i => i !== last);
      await statuses(pages[observer], expectedPeers(observer, sent), scores[ids[observer]], valid);
      await capture(pages[observer], `real-${count}-round-${round}-own-submitted-live.png`, 'gameScreen');
      if (count === 8) await host.setViewport(round === 1 ? 320 : 390, round === 1 ? 568 : 640, { mobile: true });
      if (round === 2) {
        await host.evaluate(word => {
          const input = document.querySelector('#wordInput');
          input.value = word;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }, invalid);
        await capture(host, `real-${count}-round-${round}-long-invented-word.png`, 'gameScreen');
        // The normal form rejects invalid words locally. Send one through the real
        // socket to exercise the server-authoritative invalid-result rendering.
        await host.evaluate(word => {
          socket.emit('submitWord', { word, matchId: currentMatchId, round: currentRound });
        }, invalid);
      } else await submit(pages[last], valid);
      await Promise.all(pages.map(page => screen(page, 'resultScreen')));
      const data = await host.evaluate(n => window.__qaRoundEnds.find(item => item.round === n), round);
      assert.equal(data.results.length, count);
      assert.equal(data.pauseTime, 5);
      assert.ok(Number.isFinite(data.pauseDeadline));
      const results = data.results;
      assert.ok(results.every(r => r.playerId === ids[0] && round === 2
        ? !r.isValid && r.word.replace(/[()]/g, '') === invalid
        : r.isValid && r.word.toLowerCase() === valid), JSON.stringify(results));
      await foreground(host);
      const initial = await host.evaluate(n => window.__qaRecapSamples.find(sample => sample.round === n), round);
      assert.equal(initial.screen, 'resultScreen', 'recap sample must come from the live result phase');
      assert.equal(initial.tallies.length, count);
      for (const result of results) {
        assert.equal(result.priorScore, scores[result.playerId], 'server must report actual prior total');
        assert.equal(result.totalScore, result.priorScore + result.points, 'points include any bonus');
        const tally = initial.tallies.find(item => item.id === result.playerId);
        assert.ok(tally && Number.isFinite(tally.value) &&
          tally.value >= result.priorScore && tally.value <= result.totalScore,
        `tween outside authoritative totals: ${JSON.stringify({ tally, result })}`);
      }
      assert.ok(results.some(result => {
        const tally = initial.tallies.find(item => item.id === result.playerId);
        return result.totalScore > result.priorScore && tally.value < result.totalScore;
      }), 'foreground host must sample a live tally transition');
      await host.waitForFunction(expected => document.querySelector('.screen.active')?.id === 'resultScreen' &&
        !document.querySelector('#resultScores').getAnimations({ subtree: true })
          .some(animation => animation.playState === 'running') &&
        expected.every(result => {
          const row = [...document.querySelectorAll('#resultScores .standing-row')]
            .find(item => item.dataset.playerId === result.playerId);
          return row && Number(row.querySelector('.result-tally')?.textContent) === result.totalScore;
        }), [results], 2500);
      const ui = await host.evaluate(() => {
        const disclosure = document.querySelector('#resultStandings');
        return {
          active: document.querySelector('.screen.active')?.id,
          visible: !!disclosure && !disclosure.hidden && getComputedStyle(disclosure).display !== 'none',
          legendVisible: !!document.querySelector('#longestWordLegend') &&
            !document.querySelector('#longestWordLegend').hidden &&
            getComputedStyle(document.querySelector('#longestWordLegend')).display !== 'none',
          displayed: parseInt(document.querySelector('#autoAdvanceTime')?.textContent, 10),
          rows: [...document.querySelectorAll('#resultScores .standing-row')].map(row => ({
            id: row.dataset.playerId, rank: Number(row.dataset.rank), longest: row.dataset.longest === 'true',
            own: row.classList.contains('is-you'), text: row.textContent.trim(),
            word: row.querySelector('.standing-word')?.textContent.trim(),
            gain: row.querySelector('.standing-gain')?.textContent.trim(),
            total: row.querySelector('.standing-total .sr-only')?.textContent.trim(),
            tally: row.querySelector('.standing-total .result-tally')?.textContent.trim(),
            tallyHidden: row.querySelector('.standing-total .result-tally')?.getAttribute('aria-hidden')
          }))
        };
      });
      assert.equal(ui.active, 'resultScreen');
      assert.ok(ui.visible, 'multiplayer standings must be visible');
      assert.ok(ui.legendVisible, 'valid answers must show the longest-word legend');
      const publicStandings = await captureStandings(host, round === 2);
      assertStandings(publicStandings.genuine, results);
      if (round === 2) {
        assertNegativeControls(publicStandings.controls, results);
        assertStandings((await captureStandings(host)).genuine, results);
      }
      assert.equal(ui.rows.length, count);
      assert.equal(ui.rows.filter(row => row.own).length, 1);
      assert.equal(ui.rows.find(row => row.own).id, ids[0], 'own recap must use the is-you standing row');
      const maxLength = Math.max(...results.filter(r => r.isValid).map(r => r.word.length));
      const ranks = {};
      for (const result of results) {
        const row = ui.rows.find(item => item.id === result.playerId);
        assert.ok(row, `missing row for ${result.playerId}: ${JSON.stringify(ui.rows)}`);
        const rank = 1 + results.filter(other => other.totalScore > result.totalScore).length;
        assert.equal(row.rank, rank, JSON.stringify(row));
        assert.equal(row.longest, result.isValid && result.word.length === maxLength, JSON.stringify(row));
        assert.ok(row.text.includes(result.name), JSON.stringify(row));
        assert.equal(row.word?.toLowerCase(), result.word.replace(/[()]/g, '').toLowerCase());
        assert.ok(row.gain?.includes(`+${result.points}`), JSON.stringify(row));
        assert.match(row.total || '', new RegExp(`\\b${result.totalScore}\\b`));
        assert.equal(Number(row.tally), result.totalScore);
        assert.equal(row.tallyHidden, 'true');
        ranks[result.playerId] = publicStandings.genuine.rows.find(item => item.id === result.playerId).rank;
      }
      fs.writeFileSync(path.join(output, `real-${count}-round-${round}-scores.json`), JSON.stringify({
        round, sample: initial, scores: results.map(result => ({
          playerId: result.playerId, priorScore: result.priorScore, points: result.points,
          finalScore: result.totalScore, displayedFinal: ui.rows.find(row => row.id === result.playerId).tally
        }))
      }, null, 2) + '\n');
      if (round === 1) firstRanks = ranks;
      else assert.ok(ids.some(id => parseInt(firstRanks[id], 10) !== parseInt(ranks[id], 10)),
        'at least one visibly rendered rank number must change');
      scores = Object.fromEntries(results.map(result => [result.playerId, result.totalScore]));
      const expected = await host.evaluate(deadline => Math.ceil(Math.max(0, deadline - serverNow()) / 1000), data.pauseDeadline);
      assert.ok(Number.isFinite(ui.displayed) && Math.abs(ui.displayed - expected) <= 1,
        `countdown mismatch: ${ui.displayed} vs ${expected}`);
      await capture(host, `real-${count}-round-${round}-results.png`, 'resultScreen');
      if (count === 8) {
        const all = ['#resultScreen .result-heading', '#examplesContainer',
          ...Array.from({ length: count }, (_, i) => `#resultScores .standing-row:nth-child(${i + 1})`)];
        await record(failures, `8-player round ${round} simultaneous recap fit`, () => auditFit(host, all));
        for (const selector of all) {
          await record(failures, `8-player round ${round} reach ${selector}`, () => reachable(host, selector));
        }
      }
    }
    for (const page of pages) {
      assert.deepEqual(page.pageErrors, []);
      assert.deepEqual(page.consoleErrors, []);
    }
    assert.equal(pairDraws, 2, 'exactly two authoritative pair draws per match');
  } finally {
    Math.random = originalRandom;
    await Promise.all(pages.map(page => page.close()));
  }
}

async function main() {
  fs.mkdirSync(output, { recursive: true });
  const server = createGameServer({ roundTime: 60, pauseTime: 5, totalRounds: 2, logger: null });
  await server.listen(0, '127.0.0.1');
  const origin = `http://127.0.0.1:${server.server.address().port}`;
  let browser;
  try {
    browser = await Browser.launch();
    const failures = [];
    for (const count of [2, 4, 8]) await match(browser, origin, count, failures);
    assert.deepEqual(failures, []);
    console.log(`PASS real-server mobile screenshots and assertions: ${output}`);
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
