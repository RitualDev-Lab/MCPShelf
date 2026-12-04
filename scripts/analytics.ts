import * as fs from 'node:fs';
import * as path from 'node:path';
import type { RegistryStateStore } from './state-store.js';

export type McpAnalyticsEventType =
  | 'pageview'
  | 'outbound_click'
  | 'install_copy'
  | 'badge_copy'
  | 'claim_click';

export interface McpAnalyticsEventInput {
  event: McpAnalyticsEventType;
  serverId: string;
  title?: string;
  targetUrl?: string;
  sourcePath?: string;
  referrer?: string;
  timestamp?: string;
}

export interface ServerAnalyticsRecord {
  serverId: string;
  title: string;
  pageviews: number;
  outboundClicks: number;
  installCopies: number;
  badgeCopies?: number;
  claimClicks?: number;
  badgeReferrals?: number;
  lastEventAt: string;
}

export interface McpAnalyticsState {
  servers: Record<string, ServerAnalyticsRecord>;
  recentEvents: McpAnalyticsEventInput[];
  updatedAt: string;
}

const ALLOWED_EVENTS = new Set<McpAnalyticsEventType>([
  'pageview',
  'outbound_click',
  'install_copy',
  'badge_copy',
  'claim_click',
]);

export function sanitizeServerId(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._/-]/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 140);
}

function sanitizeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    const u = new URL(raw.trim().slice(0, 500));
    if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'cursor:' || u.protocol === 'vscode:') {
      return u.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return undefined;
}

export function validateMcpAnalyticsEvent(payload: Record<string, unknown>): {
  valid: boolean;
  event?: McpAnalyticsEventInput;
  error?: string;
} {
  const event = String(payload.event || '').trim() as McpAnalyticsEventType;
  if (!ALLOWED_EVENTS.has(event)) {
    return {
      valid: false,
      error: 'event must be one of: pageview, outbound_click, install_copy, badge_copy, claim_click',
    };
  }
  const serverId = sanitizeServerId(payload.serverId || payload.slug || payload.title);
  if (!serverId) {
    return { valid: false, error: 'serverId (or slug/title) is required' };
  }
  return {
    valid: true,
    event: {
      event,
      serverId,
      title: payload.title ? String(payload.title).trim().slice(0, 140) : undefined,
      targetUrl: sanitizeHttpUrl(payload.targetUrl),
      sourcePath: payload.sourcePath ? String(payload.sourcePath).trim().slice(0, 200) : undefined,
      referrer: payload.referrer ? String(payload.referrer).trim().slice(0, 240) : undefined,
      timestamp: new Date().toISOString(),
    },
  };
}

const BADGE_REFERRAL_HOSTS = new Set([
  'github.com',
  'gist.github.com',
  'gitlab.com',
  'raw.githubusercontent.com',
]);

function isBadgeReferralSource(referrer?: string, sourcePath?: string): boolean {
  if (referrer) {
    try {
      const parsed = new URL(referrer.includes('://') ? referrer : `https://${referrer}`);
      const host = parsed.hostname.toLowerCase();
      if (
        BADGE_REFERRAL_HOSTS.has(host) ||
        host.endsWith('.github.com') ||
        host.endsWith('.gitlab.com')
      ) {
        return true;
      }
    } catch {
      // ignore malformed referrer
    }
  }
  if (sourcePath) {
    try {
      const parsedSource = new URL(sourcePath, 'https://mcp.ritualdev.in');
      const refParam = parsedSource.searchParams.get('ref')?.toLowerCase();
      const utmSource = parsedSource.searchParams.get('utm_source')?.toLowerCase();
      if (refParam === 'badge' || utmSource === 'github') {
        return true;
      }
    } catch {
      // ignore malformed path
    }
  }
  return false;
}

export async function recordMcpAnalyticsEvent(
  stateStore: RegistryStateStore,
  payload: Record<string, unknown>,
): Promise<{ accepted: boolean; record?: ServerAnalyticsRecord; error?: string }> {
  const check = validateMcpAnalyticsEvent(payload);
  if (!check.valid || !check.event) {
    return { accepted: false, error: check.error };
  }
  const ev = check.event;
  const state = await stateStore.getJson<McpAnalyticsState>('outbound_analytics', {
    servers: {},
    recentEvents: [],
    updatedAt: new Date().toISOString(),
  });

  const existing = state.servers[ev.serverId] || {
    serverId: ev.serverId,
    title: ev.title || ev.serverId,
    pageviews: 0,
    outboundClicks: 0,
    installCopies: 0,
    badgeCopies: 0,
    claimClicks: 0,
    badgeReferrals: 0,
    lastEventAt: ev.timestamp || new Date().toISOString(),
  };

  if (ev.title && existing.title === existing.serverId) {
    existing.title = ev.title;
  }
  if (ev.event === 'pageview') {
    existing.pageviews += 1;
    if (isBadgeReferralSource(ev.referrer, ev.sourcePath)) {
      existing.badgeReferrals = (existing.badgeReferrals ?? 0) + 1;
    }
  } else if (ev.event === 'outbound_click') {
    existing.outboundClicks += 1;
  } else if (ev.event === 'install_copy') {
    existing.installCopies += 1;
  } else if (ev.event === 'badge_copy') {
    existing.badgeCopies = (existing.badgeCopies ?? 0) + 1;
  } else if (ev.event === 'claim_click') {
    existing.claimClicks = (existing.claimClicks ?? 0) + 1;
  }

  existing.lastEventAt = ev.timestamp || new Date().toISOString();
  state.servers[ev.serverId] = existing;
  state.recentEvents.unshift(ev);
  if (state.recentEvents.length > 200) {
    state.recentEvents.length = 200;
  }
  state.updatedAt = existing.lastEventAt;

  await stateStore.setJson('outbound_analytics', state);
  return { accepted: true, record: existing };
}

export async function getMcpAnalyticsSummary(
  stateStore: RegistryStateStore,
  serverIdFilter?: string,
): Promise<{
  totals: {
    pageviews: number;
    outboundClicks: number;
    installCopies: number;
    badgeCopies: number;
    claimClicks: number;
    badgeReferrals: number;
    trackedServers: number;
  };
  servers: ServerAnalyticsRecord[];
  updatedAt: string;
}> {
  const state = await stateStore.getJson<McpAnalyticsState>('outbound_analytics', {
    servers: {},
    recentEvents: [],
    updatedAt: new Date().toISOString(),
  });

  let servers = Object.values(state.servers);
  if (serverIdFilter) {
    const clean = sanitizeServerId(serverIdFilter);
    servers = servers.filter((s) => s.serverId === clean);
  }
  servers.sort(
    (a, b) =>
      (b.outboundClicks + b.installCopies) - (a.outboundClicks + a.installCopies),
  );

  const totals = servers.reduce(
    (acc, s) => {
      acc.pageviews += s.pageviews;
      acc.outboundClicks += s.outboundClicks;
      acc.installCopies += s.installCopies;
      acc.badgeCopies += s.badgeCopies ?? 0;
      acc.claimClicks += s.claimClicks ?? 0;
      acc.badgeReferrals += s.badgeReferrals ?? 0;
      return acc;
    },
    {
      pageviews: 0,
      outboundClicks: 0,
      installCopies: 0,
      badgeCopies: 0,
      claimClicks: 0,
      badgeReferrals: 0,
      trackedServers: servers.length,
    },
  );

  return { totals, servers, updatedAt: state.updatedAt };
}

export function buildMcpOutboundTrackerScript(
  defaultEndpoint = process.env.MCPSHELF_ANALYTICS_ENDPOINT || '',
): string {
  const escapedDefault = JSON.stringify(defaultEndpoint);
  return `(function () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.__MCPSHELF_TRACKER_READY) return;
  window.__MCPSHELF_TRACKER_READY = true;

  var STORAGE_KEY = 'mcpshelf_analytics_v1';
  var rawEndpoint = window.MCPSHELF_ANALYTICS_ENDPOINT || ${escapedDefault} || '';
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
    var m = path.match(/\\/servers\\/([^/.]+)(?:\\.html)?$/i);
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
      if (/^https?:\\/\\//i.test(href)) {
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
`;
}

export function writeMcpOutboundTrackerFile(siteDir: string, defaultEndpoint?: string): string {
  const outPath = path.join(siteDir, 'outbound-tracker.js');
  fs.writeFileSync(outPath, buildMcpOutboundTrackerScript(defaultEndpoint), 'utf-8');
  return outPath;
}
