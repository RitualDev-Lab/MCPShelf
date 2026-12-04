(function () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.__MCPSHELF_TRACKER_READY) return;
  window.__MCPSHELF_TRACKER_READY = true;

  var STORAGE_KEY = 'mcpshelf_analytics_v1';
  var rawEndpoint = window.MCPSHELF_ANALYTICS_ENDPOINT || "" || '';
  if (!rawEndpoint) {
    try { rawEndpoint = localStorage.getItem('mcpshelf_analytics_endpoint') || ''; } catch (e) {}
  }
  if (!rawEndpoint && window.location && window.location.hostname === 'mcp.ritualdev.in') {
    rawEndpoint = 'https://api.ritualdev.in/api/v1/analytics/event';
  }
  var endpoint = '';
  if (rawEndpoint && typeof rawEndpoint === 'string') {
    try {
      var epUrl = new URL(rawEndpoint, window.location.origin);
      if (epUrl.protocol === 'https:' || epUrl.protocol === 'http:') {
        endpoint = epUrl.toString();
      }
    } catch (e) {}
  }

  function deriveServerSlug() {
    var path = window.location.pathname || '/';
    var m = path.match(/\/servers\/([^/.]+)(?:\.html)?$/i);
    if (m && m[1]) return m[1].toLowerCase();
    return 'registry-home';
  }

  function persistLocal(payload) {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      var data = raw ? JSON.parse(raw) : { counts: {} };
      if (!data.counts[payload.serverId]) {
        data.counts[payload.serverId] = {
          pageview: 0,
          outbound_click: 0,
          install_copy: 0,
          badge_copy: 0,
          claim_click: 0
        };
      }
      data.counts[payload.serverId][payload.event] = (data.counts[payload.serverId][payload.event] || 0) + 1;
      data.updatedAt = new Date().toISOString();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch (e) {}
  }

  function emit(event, serverId, title, targetUrl, referrer) {
    var payload = {
      event: event,
      serverId: String(serverId || deriveServerSlug()).toLowerCase().slice(0, 140),
      title: title ? String(title).slice(0, 140) : undefined,
      targetUrl: targetUrl ? String(targetUrl).slice(0, 500) : undefined,
      sourcePath: (window.location.pathname || '/') + (window.location.search || ''),
      referrer: referrer ? String(referrer).slice(0, 240) : (document.referrer ? String(document.referrer).slice(0, 240) : undefined)
    };
    persistLocal(payload);
    if (!endpoint) return;
    var body = JSON.stringify(payload);
    try {
      if (navigator.sendBeacon) {
        var blob = new Blob([body], { type: 'application/json' });
        if (navigator.sendBeacon(endpoint, blob)) return;
      }
      if (window.fetch) {
        window.fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: body,
          keepalive: true
        }).catch(function () {});
      }
    } catch (e) {}
  }

  window.mcpshelfTrack = emit;
  emit('pageview', deriveServerSlug(), document.title || '');

  document.addEventListener('click', function (ev) {
    var target = ev.target && ev.target.closest ? ev.target.closest('a, button') : null;
    if (!target) return;

    if (target.tagName === 'A') {
      var href = target.getAttribute('href') || '';
      if (!href || href.startsWith('#')) return;
      var card = target.closest('[data-server-id], [data-id]');
      var serverId = target.getAttribute('data-server-id') || (card && (card.getAttribute('data-server-id') || card.getAttribute('data-id'))) || deriveServerSlug();
      if (target.hasAttribute('data-claim-action')) {
        emit('claim_click', serverId, target.getAttribute('data-claim-action') || document.title || '', href);
      }
      if (/^(cursor|vscode):/i.test(href)) {
        emit('install_copy', serverId, document.title || '', href);
        return;
      }
      if (/^https?:\/\//i.test(href)) {
        try {
          var parsed = new URL(href);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
          if (parsed.hostname === window.location.hostname) return;
          var host = parsed.hostname.toLowerCase();
          if (host === 'twitter.com' || host.endsWith('.twitter.com') || ((host === 'x.com' || host.endsWith('.x.com')) && parsed.pathname.indexOf('/intent') === 0)) return;
          emit('outbound_click', serverId, target.textContent.trim(), href);
        } catch (e) {}
      }
      return;
    }

    if (target.tagName === 'BUTTON') {
      var id = target.id || '';
      var onclickCode = target.getAttribute('onclick') || '';
      if (target.hasAttribute('data-copy-badge') || /copyBadgeSnippet/i.test(onclickCode)) {
        return;
      }
      if (target.hasAttribute('data-copy') || /copy/i.test(id) || /copy/i.test(onclickCode)) {
        emit('install_copy', target.getAttribute('data-server-id') || deriveServerSlug(), document.title || '');
      }
    }
  }, { passive: true });
})();
