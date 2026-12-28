'use strict';

const assert = require('node:assert/strict');

// Capture the painted labels, not data-rank/data-longest or screen-reader-only text.
// The optional negative controls are restored synchronously before returning.
async function captureStandings(page, negativeControls = false) {
  return page.evaluate(negativeControls => {
    function visible(el, text = false) {
      if (!el || !el.getClientRects().length) return false;
      for (let node = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (node.hidden || style.display === 'none' || style.visibility !== 'visible' ||
            Number(style.opacity) === 0 || /^rect\(\s*0(?:px)?[, ]+\s*0(?:px)?[, ]+\s*0(?:px)?[, ]+\s*0(?:px)?\s*\)$/.test(style.clip) ||
            /^inset\(\s*50%(\s+50%){0,3}\s*\)$/.test(style.clipPath)) return false;
      }
      const r = el.getBoundingClientRect();
      if (!text) return r.width > 0 && r.height > 0;
      const range = document.createRange();
      range.selectNodeContents(el);
      const t = range.getBoundingClientRect();
      // A 1px clipped screen-reader box is not painted text. Do not compare
      // against viewport or scroll panels: lower rows can be scroll-reachable.
      return Math.min(r.right, t.right) - Math.max(r.left, t.left) > 1 &&
        Math.min(r.bottom, t.bottom) - Math.max(r.top, t.top) > 1;
    }
    function snapshot() {
      const legend = document.querySelector('#longestWordLegend');
      return {
        legend: visible(legend, true) ? legend.textContent.trim() : null,
        legendHidden: !!legend?.hidden,
        rows: [...document.querySelectorAll('#resultScores .standing-row')].map(row => {
          const text = selector => {
            const el = row.querySelector(selector);
            return visible(el, true) ? el.textContent.trim() : null;
          };
          return { id: row.dataset.playerId, visible: visible(row), top: row.getBoundingClientRect().top,
            rank: text('.standing-place [aria-hidden="true"]'),
            diamond: text('.standing-diamond'), status: text('.standing-status') };
        })
      };
    }
    const genuine = snapshot();
    const controls = {};
    if (negativeControls) {
      const rank = document.querySelector('.standing-place [aria-hidden="true"]');
      const diamond = document.querySelector('.standing-diamond');
      const invalid = [...document.querySelectorAll('.standing-status')].find(el => /invalid/i.test(el.textContent));
      const noAnswer = [...document.querySelectorAll('.standing-status')].find(el => /no answer/i.test(el.textContent));
      for (const [name, el] of [['rank', rank], ['diamond', diamond], ['invalid', invalid], ['noAnswer', noAnswer]]) {
        if (!el) continue;
        const previous = el.style.display;
        try { el.style.display = 'none'; controls[name] = snapshot(); }
        finally { el.style.display = previous; }
        const hadClass = el.classList.contains('sr-only');
        try { el.classList.add('sr-only'); controls[`${name}Clipped`] = snapshot(); }
        finally { if (!hadClass) el.classList.remove('sr-only'); }
      }
      const list = document.querySelector('#resultScores');
      const first = list?.children[0], second = list?.children[1];
      if (first && second) {
        try { list.insertBefore(second, first); controls.order = snapshot(); }
        finally { list.insertBefore(first, second); }
      }
    }
    return { genuine, controls };
  }, negativeControls);
}

function assertStandings(snapshot, results) {
  const ordered = [...results].sort((a, b) => b.totalScore - a.totalScore);
  const wordOf = result => {
    const word = typeof result.word === 'string' ? result.word.trim() : '';
    return !word || word === '(no submission)' ? '' : word.replace(/^\((.*)\)$/, '$1');
  };
  const valid = results.filter(result => result.isValid && wordOf(result));
  const maxLength = Math.max(0, ...valid.map(result => wordOf(result).length));
  if (maxLength) assert.match(snapshot.legend || '', /^◆\s*Longest valid word$/i, 'visible qualified legend');
  else {
    assert.equal(snapshot.legend, null, 'legend must be hidden without a valid answer');
    assert.equal(snapshot.legendHidden, true, 'legend hidden attribute must reflect no valid answer');
  }
  assert.deepEqual(snapshot.rows.map(row => row.id), ordered.map(result => result.playerId),
    'DOM standings order must follow totals and preserve input seat order on ties');
  assert.ok(snapshot.rows.every((row, i, rows) => row.visible && (!i || row.top > rows[i - 1].top)),
    'displayed rows must follow DOM order');
  for (const [i, result] of ordered.entries()) {
    const row = snapshot.rows[i];
    const rank = 1 + results.filter(other => other.totalScore > result.totalScore).length;
    const tied = results.filter(other => other.totalScore === result.totalScore).length > 1;
    assert.equal(row.rank, `${rank}${tied ? '=' : ''}`, `visible rank/tie for ${result.playerId}`);
    const word = wordOf(result);
    const longest = result.isValid && word.length > 0 && word.length === maxLength;
    assert.equal(row.diamond, longest ? '◆' : null, `visible longest diamond for ${result.playerId}`);
    assert.equal(row.status, !word ? 'No answer' : !result.isValid ? 'Invalid' : null,
      `visible ${!word ? 'no answer' : 'invalid'} marker for ${result.playerId}`);
  }
}

function assertNegativeControls(controls, results, requireInvalid = true) {
  const messages = { rank: /visible rank\/tie for /, diamond: /visible longest diamond for /,
    invalid: /visible invalid marker for /, noAnswer: /visible no answer marker for /,
    order: /DOM standings order must follow totals/ };
  for (const name of ['rank', 'diamond', ...(requireInvalid ? ['invalid'] : []),
    ...(controls.noAnswer ? ['noAnswer'] : []), 'order']) {
    assert.ok(controls[name], `missing ${name} negative control`);
    assert.throws(() => assertStandings(controls[name], results), messages[name],
      `${name} tampering must fail the public standings oracle`);
    if (name !== 'order') {
      assert.ok(controls[`${name}Clipped`], `missing ${name} clipped negative control`);
      assert.throws(() => assertStandings(controls[`${name}Clipped`], results), messages[name],
        `${name} screen-reader-only tampering must fail the public standings oracle`);
    }
  }
}

module.exports = { captureStandings, assertStandings, assertNegativeControls };
