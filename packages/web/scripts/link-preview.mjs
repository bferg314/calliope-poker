#!/usr/bin/env node
// Draw link-preview.html as the 1200x630 picture that apps show beside a shared link.
//
//   node packages/web/scripts/link-preview.mjs                      # writes public/link-preview.jpg
//   node packages/web/scripts/link-preview.mjs link-preview-2.jpg   # another name in public/
//
// Apps cache a preview by its address. After changing the picture, give it a new name
// and point og:image and twitter:image in index.html at it (test/linkPreview.test.ts checks them).
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const name = process.argv[2] ?? 'link-preview.jpg';
const out = fileURLToPath(new URL(`../public/${name}`, import.meta.url));

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.goto(new URL('link-preview.html', import.meta.url).href);
  // Fail on a missing font or picture rather than draw without it.
  await page.evaluate(async () => {
    await document.fonts.ready;
    const fonts = [...document.fonts];
    if (!fonts.length || fonts.some((f) => f.status !== 'loaded')) throw new Error('A font did not load. Run npm ci first.');
    await Promise.all([...document.images].map((i) => i.decode()));
  });
  await page.screenshot({ path: out, type: 'jpeg', quality: 86 });
} finally {
  await browser.close();
}
console.log(`Wrote ${out}, ${Math.round(statSync(out).size / 1024)} KB.`);
