import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DODO_PRODUCTS } from './dodo-webhook.js';
import { MCPSHELF_INDEXNOW_KEY } from './submit-indexnow.js';

export interface McpDistributionAuditReport {
  ok: boolean;
  liveCheckoutUrls: string[];
  sandboxCheckoutUrls: string[];
  sitemapUrlCount: number;
  hasRobotsTxt: boolean;
  hasIndexNowKeyFile: boolean;
  hasOutboundTracker: boolean;
  issues: string[];
}

export function auditMcpShelfDistribution(
  rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
): McpDistributionAuditReport {
  const issues: string[] = [];
  const siteDir = path.join(rootDir, 'site');
  const allUrls = Object.values(DODO_PRODUCTS).map((p) => p.url);
  const sandboxCheckoutUrls = allUrls.filter((u) => {
    try {
      return new URL(u).hostname === 'test.checkout.dodopayments.com';
    } catch {
      return false;
    }
  });
  const liveCheckoutUrls = allUrls.filter((u) => u.startsWith('https://checkout.dodopayments.com/buy/'));

  if (liveCheckoutUrls.length === 0) issues.push('No live Dodo checkout URLs configured in DODO_PRODUCTS');
  if (sandboxCheckoutUrls.length > 0) issues.push(`Sandbox Dodo URLs found: ${sandboxCheckoutUrls.join(', ')}`);

  const sitemapPath = path.join(siteDir, 'sitemap.xml');
  const sitemapXml = fs.existsSync(sitemapPath) ? fs.readFileSync(sitemapPath, 'utf-8') : '';
  const sitemapUrlCount = (sitemapXml.match(/<loc>/g) || []).length;
  if (sitemapUrlCount === 0) issues.push('site/sitemap.xml missing or empty');

  const hasRobotsTxt = fs.existsSync(path.join(siteDir, 'robots.txt'));
  if (!hasRobotsTxt) issues.push('site/robots.txt missing');

  const hasIndexNowKeyFile = fs.existsSync(path.join(siteDir, `${MCPSHELF_INDEXNOW_KEY}.txt`));
  if (!hasIndexNowKeyFile) issues.push(`IndexNow key file ${MCPSHELF_INDEXNOW_KEY}.txt missing`);

  const hasOutboundTracker =
    fs.existsSync(path.join(siteDir, 'outbound-tracker.js')) &&
    fs.existsSync(path.join(siteDir, 'index.html')) &&
    fs.readFileSync(path.join(siteDir, 'index.html'), 'utf-8').includes('outbound-tracker.js');
  if (!hasOutboundTracker) issues.push('site/outbound-tracker.js missing or not included in site/index.html');

  return {
    ok: issues.length === 0,
    liveCheckoutUrls,
    sandboxCheckoutUrls,
    sitemapUrlCount,
    hasRobotsTxt,
    hasIndexNowKeyFile,
    hasOutboundTracker,
    issues,
  };
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();

if (isDirectRun) {
  const report = auditMcpShelfDistribution();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exit(1);
}
