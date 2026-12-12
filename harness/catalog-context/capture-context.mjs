import assert from 'node:assert/strict';
import { withBrowser } from './local-browser.mjs';
import { catalog, steps } from './catalog-fixture.mjs';
import { measureShoppingContext } from './catalog-context.mjs';

await withBrowser(new Map(), async (page, browser) => {
  const report = await page.evaluate(measureShoppingContext, { catalog, steps });
  console.log(JSON.stringify({ ...browser, ...report }, null, 2));
  assert.equal(report.status, 'measured');
  assert.equal(report.rows.length, 16);
});
