import fs from 'node:fs';
import fsp from 'node:fs/promises';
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

/** 文書の ID（「フォルダー名/ファイル名」。BR-29）を分ける。どちらも「/」「\\」「..」を含まないものだけを受け付ける */
export function splitDocId(docId: string): { folder: string; file: string } {
  const i = docId.indexOf('/');
  const folder = docId.slice(0, i), file = docId.slice(i + 1);
  const bad = (x: string) => !x || x.includes('/') || x.includes('\\') || x.includes('..');
  if (i < 0 || bad(folder) || bad(file)) throw new Error('invalid document id');
  return { folder, file };
}
export const fileNameOf = (docId: string) => docId.slice(docId.indexOf('/') + 1);

/** 隠しファイル・シンボリックリンクを除いた、読み込める形式の通常のファイルか（BR-29） */
function isReadableFile(full: string, name: string): boolean {
  if (name.startsWith('.') || !docTypeOf(name)) return false;
  try { return fs.lstatSync(full).isFile(); } catch { return false; }
}
function isPlainDir(full: string, name: string): boolean {
  if (name.startsWith('.')) return false;
  try { return fs.lstatSync(full).isDirectory(); } catch { return false; }
}

/** フォルダーの直下の、読み込める形式のファイルの名前（サブフォルダーの中は読まない） */
export function readableFilesIn(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((n) => isReadableFile(path.join(dir, n), n)).sort((a, b) => a.localeCompare(b, 'ja'));
  } catch {
    return [];
  }
}

/** シンボリックリンクを解いた絶対パスが BROWSE_ROOT（またはその下）なら返す。外・存在しないなら null */
export function resolveUnderRoot(p: string): string | null {
  try {
    const real = fs.realpathSync(path.resolve(p));
    const root = fs.realpathSync(CONFIG.browseRoot);
    return real === root || real.startsWith(root + path.sep) ? real : null;
  } catch {
    return null;
  }
}
export const isSymlink = (p: string) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };
export const isFolder = (p: string) => isPlainDir(p, path.basename(p));
export const isReadable = (p: string) => isReadableFile(p, path.basename(p));

/** 追加のダイアログに出す、フォルダー（直下の読み込めるファイルの件数つき）と読み込めるファイル。中身は読まない */
export function listFolder(dir: string): { dirs: { name: string; path: string; fileCount: number }[]; files: { name: string; path: string; docType: DocType }[] } {
  let names: string[] = [];
  try { names = fs.readdirSync(dir).sort((a, b) => a.localeCompare(b, 'ja')); } catch { names = []; }
  const dirs = names.filter((n) => isPlainDir(path.join(dir, n), n)).map((n) => ({ name: n, path: path.join(dir, n), fileCount: readableFilesIn(path.join(dir, n)).length }));
  const files = names.filter((n) => isReadableFile(path.join(dir, n), n)).map((n) => ({ name: n, path: path.join(dir, n), docType: docTypeOf(n) as DocType }));
  return { dirs, files };
}

/** 文書を、検索に使う文字（txt はそのまま、それ以外は Markdown）にする。file は読み込み元から求めたパス */
export async function readAsMarkdown(file: string, type: DocType): Promise<string> {
  switch (type) {
    case 'txt':
      return (await fsp.readFile(file, 'utf8')).replace(/^﻿/, '').replace(/\r\n/g, '\n');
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
  const { folder, file } = splitDocId(docId);
  // 読み込み元が違えば同じファイル名がありうるので、フォルダー名のフォルダーの下に置く（B-056）
  await fsp.mkdir(path.join(CONFIG.convertedDir, folder), { recursive: true });
  await fsp.writeFile(path.join(CONFIG.convertedDir, folder, `${file}.md`), markdown, 'utf8');
  return `converted/${folder}/${file}.md`;
}

export async function readConverted(convertedPath: string): Promise<string | null> {
  try {
    return await fsp.readFile(path.join(CONFIG.convertedDir, convertedPath.replace(/^converted\//, '')), 'utf8');
  } catch {
    return null;
  }
}
