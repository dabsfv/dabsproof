// The HTML renderer, for every report case, static, live, log and code: a page that loads nothing, with one fixed
// style block named by its hash, and no words of its own. A hostile document shows that every value
// from the report is escaped and only ever appears as element text.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { type Block, type Line, lintWording, type ReportDocument, renderHtml } from '../src/index.js';
import { STYLE, STYLE_HASH } from '../src/report/html.js';
import { CASES, CODE_CASES, LIVE_CASES, LOG_CASES } from './golden-cases.js';

/** The five entities the renderer writes, turned back into their characters (&amp; last). */
const decode = (s: string) =>
  s
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');

const STYLE_ELEMENT = /<style>([\s\S]*?)<\/style>/g;

/** The page's text: the style element and every tag removed, the line breaks between tags dropped, decoded. */
const visibleText = (html: string) =>
  decode(
    html
      .replace(STYLE_ELEMENT, '')
      .replace(/>\n+</g, '><')
      .replace(/\n$/, '')
      .replace(/<[^>]*>/g, ''),
  );

const plain = (l: Line) => l.map((s) => s.t).join('');
/** A block's own words, in the order the page shows them. */
function words(b: Block): string {
  switch (b.type) {
    case 'title':
    case 'h2':
    case 'h3':
    case 'para':
      return plain(b.text);
    case 'list':
      return [...(b.lead ? [plain(b.lead)] : []), ...b.items.map(plain)].join('');
    case 'numbered':
      return b.items.map(plain).join('');
    case 'table':
      return [...b.head, ...b.rows.flat()].join('');
    case 'rule':
      return '';
  }
}
/** The document's words in page order: the title element first, then every block. */
const documentWords = (doc: ReportDocument<unknown>) => {
  const title = doc.blocks.find((b): b is Extract<Block, { type: 'title' }> => b.type === 'title');
  return `${title === undefined ? '' : plain(title.text)}${doc.blocks.map(words).join('')}`;
};

const body = (html: string) => html.slice(html.indexOf('<body>'), html.indexOf('</body>'));
const recomputed = `sha256-${createHash('sha256').update(STYLE, 'utf8').digest('base64')}`;

const FORBIDDEN = [
  '<script',
  '<link',
  '<img',
  '<iframe',
  '<form',
  'src=',
  'href=',
  'url(',
  '@import',
  'http:',
  'https:',
];

describe('renderHtml, every report case', () => {
  it('names the style block by its own SHA-256', () => {
    expect(STYLE_HASH).toBe(recomputed);
  });

  it('has a style that holds no load and cannot close its element', () => {
    for (const t of ['url(', '@import', 'http:', 'https:', '<', '@font-face']) expect(STYLE.includes(t), t).toBe(false);
  });

  for (const c of [...CASES, ...LIVE_CASES, ...LOG_CASES, ...CODE_CASES]) {
    describe(c.name, () => {
      const doc = c.doc();
      const html = renderHtml(doc);

      it('loads nothing: no script, link, image, frame, form, source, address or event attribute', () => {
        const lower = html.toLowerCase();
        for (const t of FORBIDDEN) expect(lower.includes(t), t).toBe(false);
        expect(/<[^>]*\son[a-z]+\s*=/i.test(html)).toBe(false);
      });

      it('has exactly one style element, whose text is STYLE, and a policy naming its hash', () => {
        const styles = [...html.matchAll(STYLE_ELEMENT)];
        expect(styles.length).toBe(1);
        expect(styles[0]?.[1]).toBe(STYLE);
        expect(html).toContain(
          `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src '${recomputed}'">`,
        );
      });

      it('shows the document’s own words in order, and no others', () => {
        expect(visibleText(html)).toBe(documentWords(doc));
      });

      it('writes only the five entities, and no quote inside the body', () => {
        expect(/&(?!amp;|lt;|gt;|quot;|#39;)/.test(html)).toBe(false);
        expect(/["']/.test(body(html))).toBe(false);
      });

      it('passes the wording lint', () => {
        expect(lintWording(visibleText(html))).toEqual([]);
      });
    });
  }
});

describe('renderHtml, a hostile document', () => {
  const H = `<script>alert("x")</script> & 'q' &amp; <img src=x onerror=y>`;
  const doc: ReportDocument<unknown> = {
    json: {},
    blocks: [
      { type: 'title', text: [{ t: `title ${H}` }] },
      { type: 'para', text: [{ t: `para ${H}` }, { t: `code ${H}`, code: true }, { t: `strong ${H}`, strong: true }] },
      { type: 'list', lead: [{ t: `lead ${H}` }], items: [[{ t: `item ${H}` }]] },
      { type: 'numbered', items: [[{ t: `numbered ${H}` }]] },
      { type: 'table', head: [`head one ${H}`, `head two ${H}`], rows: [[`cell one ${H}`, `cell two ${H}`]] },
      { type: 'h2', text: [{ t: `h2 ${H}` }] },
      { type: 'h3', text: [{ t: `h3 ${H}` }] },
      { type: 'rule' },
    ],
  };
  const html = renderHtml(doc);
  const escaped =
    '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;q&#39; &amp;amp; &lt;img src=x onerror=y&gt;';

  it('comes out escaped: no element, attribute or quote from the report', () => {
    expect(html.toLowerCase().includes('<script')).toBe(false);
    expect(html.toLowerCase().includes('<img')).toBe(false);
    expect(/<[^>]*\son[a-z]+\s*=/i.test(html)).toBe(false);
    expect(/["']/.test(body(html))).toBe(false);
    // Once in the title element, and once in each of the thirteen places in the body.
    expect(html.split(escaped).length - 1).toBe(14);
  });

  it('decodes back to the input, in order', () => {
    expect(visibleText(html)).toBe(documentWords(doc));
    expect(html).toContain(`<title>title ${escaped}</title>`);
    expect(html).toContain(`<code>code ${escaped}</code>`);
    expect(html).toContain(`<strong>strong ${escaped}</strong>`);
    expect(html).toContain(`<tr><td>cell one ${escaped}</td><td>cell two ${escaped}</td></tr>`);
  });
});
