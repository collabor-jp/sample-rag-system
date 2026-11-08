import fs from 'node:fs/promises';
import path from 'node:path';
import type { DocType } from '../../../shared/types.js';
import { CONFIG } from '../config.js';
import { docxToMarkdown } from './docx.js';
import { pdfToMarkdown } from './pdf.js';
import { pptxToMarkdown } from './pptx.js';
import { xlsxSheets, xlsxToMarkdown } from './xlsx.js';

export type { XlSheet } from './xlsx.js';
export { xlsxSheets };

export const DOC_TYPES: DocType[] = ['txt', 'docx', 'xlsx', 'pptx', 'pdf'];

export function docTypeOf(fileName: string): DocType | null {
  const ext = path.extname(fileName).slice(1).toLowerCase();
  return (DOC_TYPES as string[]).includes(ext) ? (ext as DocType) : null;
}

/** 文書の ID（corpus/ファイル名）からファイルのパスを求める。corpus/ の直下の名前だけを受け付ける */
export function corpusPath(docId: string): string {
  const name = docId.replace(/^corpus\//, '');
  if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) throw new Error('invalid document id');
  return path.join(CONFIG.corpusDir, name);
}

/** 文書を、検索に使う文字（txt はそのまま、それ以外は Markdown）にする */
export async function readAsMarkdown(docId: string, type: DocType): Promise<string> {
  const file = corpusPath(docId);
  switch (type) {
    case 'txt':
      return (await fs.readFile(file, 'utf8')).replace(/^﻿/, '').replace(/\r\n/g, '\n');
    case 'docx':
      return docxToMarkdown(file);
    case 'xlsx':
      return xlsxToMarkdown(file);
    case 'pptx':
      return pptxToMarkdown(file);
    case 'pdf':
      return pdfToMarkdown(file);
  }
}

/** Markdown 変換の結果を converted/ に置き、converted/ からのパスを返す（txt は置かない） */
export async function writeConverted(docId: string, markdown: string): Promise<string> {
  const name = `${docId.replace(/^corpus\//, '')}.md`;
  await fs.mkdir(CONFIG.convertedDir, { recursive: true });
  await fs.writeFile(path.join(CONFIG.convertedDir, name), markdown, 'utf8');
  return `converted/${name}`;
}

export async function readConverted(convertedPath: string): Promise<string | null> {
  try {
    return await fs.readFile(path.join(CONFIG.convertedDir, convertedPath.replace(/^converted\//, '')), 'utf8');
  } catch {
    return null;
  }
}
