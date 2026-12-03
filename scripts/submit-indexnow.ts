/**
 * MCPShelf IndexNow Submission Engine
 * Submits sitemap.xml URLs to IndexNow (Bing, Yandex, Seznam, Naver) for instant crawl discovery.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const SITEMAP_PATH = path.join(ROOT, 'site', 'sitemap.xml');

export const MCPSHELF_HOST = 'mcp.ritualdev.in';
export const MCPSHELF_INDEXNOW_KEY = 'mcpshelf8c3e2a9f4b1d7e05a92c6f18';
export const MCPSHELF_KEY_LOCATION = `https://${MCPSHELF_HOST}/${MCPSHELF_INDEXNOW_KEY}.txt`;
const ENDPOINTS = ['https://api.indexnow.org/indexnow', 'https://www.bing.com/indexnow'];

export function extractUrlsFromSitemap(xml: string): string[] {
  const urls: string[] = [];
  for (const match of xml.matchAll(/<loc>(.*?)<\/loc>/g)) {
    if (match[1]?.trim()) urls.push(match[1].trim());
  }
  return urls;
}

export async function submitMcpIndexNow(): Promise<void> {
  const xml = await fs.readFile(SITEMAP_PATH, 'utf-8');
  const urls = extractUrlsFromSitemap(xml);
  if (urls.length === 0) {
    throw new Error('No URLs found in site/sitemap.xml');
  }

  const payload = {
    host: MCPSHELF_HOST,
    key: MCPSHELF_INDEXNOW_KEY,
    keyLocation: MCPSHELF_KEY_LOCATION,
    urlList: urls,
  };

  for (const endpoint of ENDPOINTS) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });
      console.log(`IndexNow ${endpoint} -> HTTP ${res.status} (${urls.length} URLs)`);
    } catch (err: any) {
      console.warn(`IndexNow warning (${endpoint}): ${err.message}`);
    }
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();

if (isDirectRun) {
  submitMcpIndexNow().catch((err) => {
    console.error('MCPShelf IndexNow failed:', err);
    process.exit(1);
  });
}
