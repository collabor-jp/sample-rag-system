import mammoth from 'mammoth';
import TurndownService from 'turndown';

// Word の見出しのスタイルを # の見出しに、表を Markdown の表にする
const td = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced' });

const cellText = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').replace(/\|/g, '｜').trim();

td.addRule('table', {
  filter: 'table',
  replacement: (_content, node) => {
    const rows = Array.from((node as unknown as Element).querySelectorAll('tr'))
      .map((tr) => Array.from(tr.querySelectorAll('th,td')).map(cellText));
    if (!rows.length) return '';
    const width = Math.max(...rows.map((r) => r.length));
    const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`;
    return `\n\n${line(rows[0])}\n| ${Array.from({ length: width }, () => '---').join(' | ')} |\n${rows.slice(1).map(line).join('\n')}\n\n`;
  },
});

export async function docxToMarkdown(file: string): Promise<string> {
  const { value } = await mammoth.convertToHtml({ path: file });
  return td.turndown(value).replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
