const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { browser } = require('../helpers/browser.cjs');
const { root } = require('../helpers/load.cjs');

test('GA4 uses the production stream, safe URLs and a single page view', t => {
  const b = browser('<!doctype html><head></head><body></body>', {
    url: 'https://miniquizn12web.ai.studio/room.html?pin=123-456&nick=PrivateName#secret',
    referrer: 'https://miniquizn12web.ai.studio/index.html?nick=PrivateName',
  });
  t.after(() => b.close());
  b.run('public/js/analytics.js');
  b.run('public/js/analytics.js');
  const w = b.window;
  const calls = w.dataLayer.map(args => Array.from(args));
  const config = calls.find(args => args[0] === 'config');
  assert.equal(config[1], 'G-TH6P29LC29');
  assert.equal(config[2].send_page_view, false);
  assert.equal(config[2].allow_google_signals, false);
  assert.equal(config[2].page_location, 'https://miniquizn12web.ai.studio/room.html');
  assert.equal(config[2].page_referrer, 'https://miniquizn12web.ai.studio/');
  assert.equal(calls.filter(args => args[0] === 'event' && args[1] === 'page_view').length, 1);
  assert.equal(w.document.querySelectorAll('script').length, 1);
  assert.equal(w.document.querySelector('script').async, true);
  assert.match(w.document.querySelector('script').src, /gtag\/js\?id=G-TH6P29LC29$/);
  w.MQC_Analytics.track('room_created', { nick: 'PrivateName' });
  w.MQC_Analytics.trackOnce('quiz_completed', 'local-only-secret');
  w.MQC_Analytics.trackOnce('quiz_completed', 'local-only-secret');
  w.MQC_Analytics.track('PrivateName');
  assert.equal(w.dataLayer.filter(args => args[1] === 'quiz_completed').length, 1);
  assert.equal(w.dataLayer.filter(args => args[1] === 'room_created').length, 1);
  assert.doesNotMatch(JSON.stringify(w.dataLayer), /PrivateName|123-456|local-only-secret|#secret/);
  Object.defineProperty(w, 'sessionStorage', { get() { throw new Error('blocked'); } });
  assert.doesNotThrow(() => w.MQC_Analytics.trackOnce('room_joined', 'blocked'));
});

for (const url of ['http://localhost:3000/', 'https://quiz.test/', 'https://miniquizn12web.ai.studio.evil.test/']) {
  test('GA4 is disabled outside production: ' + url, t => {
    const b = browser(undefined, { url });
    t.after(() => b.close());
    b.run('public/js/analytics.js');
    assert.doesNotThrow(() => b.window.MQC_Analytics.track('room_created'));
    assert.doesNotThrow(() => b.window.MQC_Analytics.trackOnce('quiz_completed', 'test'));
    assert.equal(b.window.dataLayer, undefined);
    assert.equal(b.window.document.querySelector('script'), null);
  });
}

test('all eight application pages include Analytics once', () => {
  for (const file of fs.readdirSync(path.join(root, 'public')).filter(file => file.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(root, 'public', file), 'utf8');
    assert.equal((html.match(/src="js\/analytics.js"/g) || []).length, 1, file);
    assert.doesNotMatch(html, /gtm\.js|GTM-KQ3KWWHR/);
  }
});
