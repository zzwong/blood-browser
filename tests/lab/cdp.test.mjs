import assert from 'node:assert/strict';
import test from 'node:test';
import { Browser } from './cdp.mjs';

for (const step of ['Target.createTarget', 'Target.attachToTarget']) {
  test(`dispose the new context when ${step} fails`, async () => {
    const browser = new Browser(), failure = new Error(step), disposed = [];
    browser.conn = {
      async send(method, params) {
        if (method === step) throw failure;
        if (method === 'Target.createBrowserContext') return { browserContextId: 'new' };
        if (method === 'Target.createTarget') return { targetId: 'tab' };
        if (method === 'Target.disposeBrowserContext') {
          disposed.push(params.browserContextId);
          throw new Error('already gone');
        }
      },
    };
    await assert.rejects(browser.page({ width: 800, height: 600 }), (error) => error === failure);
    assert.deepEqual(disposed, ['new']);
  });
}
