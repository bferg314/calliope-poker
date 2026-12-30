import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const tag = (name: string): string | undefined => new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`).exec(html)?.[1];

const SITE = 'https://calliope.tinyibex.com/';

/** A JPEG's width and height, from its start-of-frame marker. */
function jpegSize(file: Buffer): [number, number] {
  let at = 2;
  while (at < file.length) {
    const marker = file[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xc2) return [file.readUInt16BE(at + 7), file.readUInt16BE(at + 5)];
    at += 2 + file.readUInt16BE(at + 2);
  }
  throw new Error('Not a JPEG');
}

describe('the link preview', () => {
  it('names a picture that is published, of the size it says and small enough for every app', () => {
    const image = tag('og:image')!;
    expect(image.startsWith(SITE)).toBe(true);
    const file = readFileSync(new URL(`../public/${image.slice(SITE.length)}`, import.meta.url));
    expect(jpegSize(file)).toEqual([Number(tag('og:image:width')), Number(tag('og:image:height'))]);
    expect(jpegSize(file)).toEqual([1200, 630]);
    expect(file.length).toBeLessThan(300 * 1024);
  });

  it('never names one address as the page, so a shared table still opens the table', () => {
    expect(tag('og:url')).toBeUndefined();
    expect(html).not.toMatch(/rel="canonical"/);
  });

  it('says the same in every tag', () => {
    expect(tag('og:title')).toBe(/<title>([^<]*)</.exec(html)?.[1]);
    expect(tag('og:description')).toBe(tag('description'));
    expect(tag('twitter:card')).toBe('summary_large_image');
    for (const name of ['title', 'description', 'image', 'image:alt']) {
      expect(tag(`og:${name}`)).toBeTruthy();
      expect(tag(`twitter:${name}`)).toBe(tag(`og:${name}`));
    }
  });
});
