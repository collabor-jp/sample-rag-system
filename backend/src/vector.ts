import { ChromaClient, type Collection, type Metadata, type Where } from 'chromadb';
import { APP_SYSTEM, portOf } from '../../shared/ports.js';
import { CONFIG, dimsOf, modelOfName } from './config.js';

// Chroma にはチャンクの ID・ベクトル・検索に使うメタデータだけを置く。本文は SQLite3 の nodes。
const url = new URL(CONFIG.chromaUrl);
const client = new ChromaClient({ host: url.hostname, port: Number(url.port || portOf(APP_SYSTEM, 'chroma')), ssl: url.protocol === 'https:' });
const cache = new Map<string, Collection>();

export type VectorMeta = Record<string, string | number | boolean>;

async function coll(name: string): Promise<Collection> {
  const hit = cache.get(name);
  if (hit) return hit;
  const c = await client.getOrCreateCollection({
    name,
    embeddingFunction: null,
    configuration: { hnsw: { space: 'cosine' } },
    metadata: { embedding_provider: CONFIG.embeddingProvider, embedding_model: modelOfName(name), dimensions: dimsOf(modelOfName(name)) },
  });
  cache.set(name, c);
  return c;
}

export async function heartbeat(): Promise<boolean> {
  try {
    await client.heartbeat();
    return true;
  } catch {
    return false;
  }
}

export async function addVectors(name: string, items: { id: string; embedding: number[]; metadata: VectorMeta }[]): Promise<void> {
  const c = await coll(name);
  for (let i = 0; i < items.length; i += 300) {
    const part = items.slice(i, i + 300);
    await c.add({ ids: part.map((x) => x.id), embeddings: part.map((x) => x.embedding), metadatas: part.map((x) => x.metadata as Metadata) });
  }
}

export async function updateVectorMeta(name: string, items: { id: string; metadata: VectorMeta }[]): Promise<void> {
  if (!items.length) return;
  const c = await coll(name);
  for (let i = 0; i < items.length; i += 300) {
    const part = items.slice(i, i + 300);
    await c.update({ ids: part.map((x) => x.id), metadatas: part.map((x) => x.metadata as Metadata) });
  }
}

export async function deleteVectors(name: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const c = await coll(name);
  for (let i = 0; i < ids.length; i += 300) await c.delete({ ids: ids.slice(i, i + 300) });
}

export async function dropCollection(name: string): Promise<void> {
  cache.delete(name);
  try {
    await client.deleteCollection({ name });
  } catch {
    // ないときは何もしない
  }
}

export async function queryVectors(name: string, embedding: number[], n: number, where?: Where): Promise<{ id: string; score: number }[]> {
  const c = await coll(name);
  const count = await c.count();
  if (!count) return [];
  const res = await c.query({ queryEmbeddings: [embedding], nResults: Math.min(n, count), where, include: ['distances'] as never });
  const ids = res.ids[0] ?? [];
  const dists = res.distances[0] ?? [];
  return ids.map((id, i) => ({ id, score: Math.round((1 - (dists[i] ?? 1)) * 100) / 100 }));
}

export async function countVectors(name: string): Promise<number> {
  return (await coll(name)).count();
}

export async function headVectors(name: string, limit: number): Promise<{ ids: string[]; metadatas: (Record<string, unknown> | null)[] }> {
  const c = await coll(name);
  const res = await c.get({ limit, include: ['metadatas'] as never });
  return { ids: res.ids, metadatas: res.metadatas as (Record<string, unknown> | null)[] };
}
