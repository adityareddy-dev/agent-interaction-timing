/**
 * Clicks through docs/tool-call/try/, the page for checking entries by hand.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { openLab, skip, SURFACES } from './browser-lab.mjs';

// Runs in the page. Clicks every button, cancels the slow tool and returns what the page shows.
async function clickThrough() {
  const rows = [...document.querySelectorAll('.tools tbody tr')];
  const until = async (what, check) => {
    const deadline = performance.now() + 5000;
    while (!check()) {
      if (performance.now() > deadline) throw new Error(`Timed out: ${what}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const shown = () => [...document.querySelectorAll('.entries tbody tr:not(.empty)')]
    .map(row => [...row.cells].slice(0, 4).map(cell => cell.textContent));

  for (const [i, row] of rows.entries()) {
    const button = row.querySelector('button');
    button.click();
    if (i === rows.length - 1) {
      await until('the slow tool can be cancelled', () => button.textContent === 'Cancel');
      button.click();
    }
    await until(`an entry for ${button.getAttribute('aria-label')}`, () => shown().length === i + 1);
    await until('the button is ready again', () => button.textContent === 'Call');
  }
  return { state: document.querySelector('#state').textContent, native, shown: shown(), origin };
}

for (const [name, flags] of [
  // This also turns on the browser's own entry, if it has one.
  ['with experimental web platform features', [...SURFACES.current, '--enable-experimental-web-platform-features']],
  ['with WebMCP', SURFACES.current],
  ['with the WebMCP of Chrome 158 to 161', SURFACES.older],
]) {
  test(`the page for checking entries by hand works ${name}`, { skip }, async () => {
    const lab = await openLab(flags);
    try {
      const { state, native, shown, origin } = await lab.run('/tool-call/try/', clickThrough);
      assert.equal(/a script adds them/.test(state), !native);
      const caller = native ? ['page', origin] : ['unknown', 'null'];
      assert.deepEqual(shown, [
        ['wait_ten_seconds', 'cancelled', ...caller],
        ['always_fails', 'error', ...caller],
        ['find_order', 'success', ...caller],
        ['add_numbers', 'success', ...caller],
      ]);
    } finally {
      await lab.close();
    }
  });
}

test('the page for checking entries by hand says how to turn WebMCP on', { skip }, async () => {
  const lab = await openLab(['--disable-features=WebMCP,WebMCPv2']);
  try {
    const { state, enabled } = await lab.run('/tool-call/try/', () => ({
      state: document.querySelector('#state').textContent,
      enabled: document.querySelectorAll('button:enabled').length,
    }));
    assert.match(state, /^This browser has no WebMCP\./);
    assert.equal(enabled, 0);
  } finally {
    await lab.close();
  }
});
