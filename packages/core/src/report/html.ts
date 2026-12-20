// HTML renderer: one self-contained page. It reads the report document and adds layout only (elements
// and one fixed style block); every word comes from the document. It holds no script, no link, no image,
// no font and no address of any kind, so the page loads nothing; its Content-Security-Policy allows no
// load at all and only the one style block, named by its SHA-256. Every value from the report is
// escaped by escapeHtml() and appears only as element text: no attribute ever carries a value from the
// report.
import type { Block, Line, ReportDocument, Segment } from './document.js';

/**
 * The page's only style: system font stacks, neutral colours with no colour that carries meaning, a
 * dark scheme and a print layout. It holds nothing from the report. STYLE_HASH is its SHA-256 in
 * base64, and a test recomputes it, so any change here must change the hash too.
 */
export const STYLE = `
:root { color-scheme: light dark; }
body {
  margin: 0 auto;
  max-width: 52rem;
  padding: 1.5rem;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-size: 1rem;
  line-height: 1.6;
  color: #1f1f1f;
  background: #ffffff;
}
h1 { font-size: 1.75rem; line-height: 1.25; margin: 0 0 1rem; }
h2 { font-size: 1.375rem; line-height: 1.3; margin: 2rem 0 0.75rem; padding-bottom: 0.25rem; border-bottom: 1px solid #d0d0d0; }
h3 { font-size: 1.125rem; line-height: 1.35; margin: 1.5rem 0 0.5rem; }
p, ul, ol { margin: 0 0 0.75rem; }
ul, ol { padding-left: 1.5rem; }
li { margin: 0.25rem 0; }
table { border-collapse: collapse; margin: 0 0 1rem; }
th, td { border: 1px solid #c4c4c4; padding: 0.375rem 0.75rem; text-align: left; vertical-align: top; }
th { background: #f2f2f2; font-weight: 600; }
code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  font-size: 0.9em;
  background: #f2f2f2;
  padding: 0.1em 0.3em;
  border-radius: 3px;
  overflow-wrap: anywhere;
}
hr { border: 0; border-top: 1px solid #d0d0d0; margin: 2rem 0; }
@media (prefers-color-scheme: dark) {
  body { color: #e6e6e6; background: #161616; }
  h2 { border-bottom-color: #3a3a3a; }
  th, td { border-color: #4a4a4a; }
  th, code { background: #262626; }
  hr { border-top-color: #3a3a3a; }
}
@media print {
  body { max-width: none; padding: 0; font-size: 11pt; color: #000000; background: #ffffff; }
  h2 { border-bottom-color: #888888; }
  th, td { border-color: #888888; }
  th, code { background: none; }
  hr { border-top-color: #888888; }
  h2, h3 { break-after: avoid; }
  tr, li { break-inside: avoid; }
}
`;

/** The SHA-256 of STYLE, in base64, as the Content-Security-Policy names it. */
export const STYLE_HASH = 'sha256-0zvvAJIkKRPl1tk0+iRDbhRgaQ5Jhue2CE9XR4Nf3Gw=';

const ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
});

/** The one escape for every value from the report: & < > " and ' become entities. */
const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ENTITIES[c] ?? c);

const segment = (s: Segment): string =>
  s.code ? `<code>${escapeHtml(s.t)}</code>` : s.strong ? `<strong>${escapeHtml(s.t)}</strong>` : escapeHtml(s.t);
const line = (segments: Line): string => segments.map(segment).join('');
const plainText = (segments: Line): string => segments.map((s) => s.t).join('');

function block(b: Block): string {
  switch (b.type) {
    case 'title':
      return `<h1>${line(b.text)}</h1>`;
    case 'h2':
      return `<h2>${line(b.text)}</h2>`;
    case 'h3':
      return `<h3>${line(b.text)}</h3>`;
    case 'para':
      return `<p>${line(b.text)}</p>`;
    case 'list':
      return [
        ...(b.lead ? [`<p>${line(b.lead)}</p>`] : []),
        '<ul>',
        ...b.items.map((i) => `<li>${line(i)}</li>`),
        '</ul>',
      ].join('\n');
    case 'numbered':
      return ['<ol>', ...b.items.map((i) => `<li>${line(i)}</li>`), '</ol>'].join('\n');
    case 'table':
      return [
        '<table>',
        '<thead>',
        `<tr><th>${escapeHtml(b.head[0])}</th><th>${escapeHtml(b.head[1])}</th></tr>`,
        '</thead>',
        '<tbody>',
        ...b.rows.map(([a, c]) => `<tr><td>${escapeHtml(a)}</td><td>${escapeHtml(c)}</td></tr>`),
        '</tbody>',
        '</table>',
      ].join('\n');
    case 'rule':
      return '<hr>';
  }
}

/** The whole page. The title element holds the plain text of the document's title block. */
export function renderHtml(doc: ReportDocument<unknown>): string {
  const title = doc.blocks.find((b): b is Extract<Block, { type: 'title' }> => b.type === 'title');
  return [
    '<!DOCTYPE html>',
    '<html lang="en-GB">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="referrer" content="no-referrer">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src '${STYLE_HASH}'">`,
    `<title>${title === undefined ? '' : escapeHtml(plainText(title.text))}</title>`,
    `<style>${STYLE}</style>`,
    '</head>',
    '<body>',
    ...doc.blocks.map(block),
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
