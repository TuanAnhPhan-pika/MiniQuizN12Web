/* GA4: production only. Never send room PINs, nicknames, exam text or URL queries. */
(function () {
  'use strict';
  if (window.MQC_Analytics) return;
  const enabled = location.protocol === 'https:' && location.hostname === 'miniquizn12web.ai.studio';
  const events = new Set(['exam_saved', 'room_created', 'room_joined', 'quiz_completed']);
  function track(name) {
    if (!enabled || !events.has(name)) return;
    window.gtag('event', name);
  }
  function trackOnce(name, localKey) {
    if (!enabled || !events.has(name)) return;
    const key = 'mqc_analytics_' + name + '_' + localKey;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, '1');
    } catch (_) { /* Analytics must not block the app when storage is unavailable. */ }
    track(name);
  }
  window.MQC_Analytics = { track, trackOnce };
  if (!enabled) return;

  const measurementId = 'G-TH6P29LC29';
  window.dataLayer = window.dataLayer || [];
  window.gtag = function () { window.dataLayer.push(arguments); };
  let referrer = '';
  try { referrer = new URL(document.referrer).origin + '/'; } catch (_) {}
  // Set globally as well as on the stream so subsequent events inherit safe URLs.
  const page = {
    page_location: location.origin + location.pathname,
    page_referrer: referrer,
    page_title: location.pathname === '/' ? 'index.html' : location.pathname.split('/').pop(),
  };
  window.gtag('js', new Date());
  window.gtag('set', page);
  window.gtag('config', measurementId, {
    ...page,
    send_page_view: false,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  });
  window.gtag('event', 'page_view', page);
  const script = document.createElement('script');
  script.async = true;
  script.src = 'https://www.googletagmanager.com/gtag/js?id=' + measurementId;
  document.head.appendChild(script);
})();
