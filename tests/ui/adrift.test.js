'use strict';

// Local-only solo uses the shipped dictionary without a Socket.IO transport.
// Solo has no category toggle, so category filtering is exercised server-side.
const assert = require('node:assert/strict');
const path = require('node:path');
const { Browser, startStaticServer } = require('../helpers/browser');

async function run() {
  const server = await startStaticServer(path.resolve(__dirname, '../..'), { socketClient: false });
  let browser;
  let page;
  try {
    browser = await Browser.launch();
    page = await browser.newPage({ origin: server.origin, width: 320, height: 568 });
    await page.goto(server.origin + '/');
    await page.waitForFunction(() => wordLookupReady && wordCategoriesReady);
    assert.equal(await page.evaluate(() => typeof window.io), 'undefined');
    assert.equal(await page.evaluate(() => wordLookupClient.at.has('adrift')), true);
    assert.equal(await page.evaluate(() => wordLookupClient.at.has('azzzzt')), false);
    await page.evaluate(() => {
      const pairs = Object.keys(wordLookupClient).filter(key => wordLookupClient[key]?.size);
      const index = pairs.indexOf('at');
      if (index < 0) throw new Error('AT pair missing');
      window.__originalRandom = Math.random;
      Math.random = () => (index + 0.5) / pairs.length;
      const duration = document.querySelector('#soloRoundTime');
      duration.value = '60';
      duration.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.click('#soloBtn');
    await page.waitForFunction(() => soloMode && isWordInputOpen());
    await page.evaluate(() => { Math.random = window.__originalRandom; });
    assert.deepEqual(await page.evaluate(() => [
      document.querySelector('#tile1').textContent,
      document.querySelector('#tile2').textContent
    ]), ['A', 'T']);
    await page.focus('#wordInput');
    await page._send('Input.insertText', { text: 'azzzzt' });
    await page.press('Enter');
    assert.match(await page.evaluate(() => document.querySelector('#wordFeedback').textContent), /not in dictionary/i);
    assert.equal(await page.evaluate(() => submitted), false);
    assert.equal(await page.evaluate(() => soloScore), 0);
    await page.evaluate(() => document.querySelector('#wordInput').select());
    await page._send('Input.insertText', { text: 'ADRIFT' });
    await page.press('Enter');
    await page.waitForFunction(() => soloScore > 0 && document.querySelector('.screen.active')?.id === 'resultScreen');
    const score = await page.evaluate(() => soloScore);
    assert.ok([1, 2].includes(score),
      'solo awards one point plus a possible speed bonus');
    const recap = await page.evaluate(() => document.querySelector('#resultCards').textContent);
    assert.match(recap, /adrift/i);
    assert.match(recap, new RegExp(`${score}\\s+points?\\s+earned`, 'i'));
    assert.deepEqual(page.pageErrors, []);
    assert.deepEqual(page.consoleErrors, []);
    console.log('PASS offline solo ADRIFT and matching dictionary miss');
  } finally {
    if (page) await page.close();
    if (browser) await browser.close();
    await server.close();
  }
}

run().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
