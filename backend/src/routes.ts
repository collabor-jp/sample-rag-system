import { Router, type Request } from 'express';
import * as Q from './questionSets.js';
import * as S from './store.js';

// URL と業務ロジックの対応、入力の形の検査、ステータスコードへの変換だけを行う
export const routes = Router();
const body = (req: Request) => (req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const param = (req: Request, k: string) => String(req.params[k] ?? '');

routes.get('/status', (_req, res) => { res.json(S.statusView()); });
routes.post('/connection-check', async (req, res) => { res.json(await S.connectionCheck(body(req).target, body(req).provider)); });
routes.get('/settings', (_req, res) => { res.json(S.settingsView()); });
routes.put('/settings/keys', (req, res) => { res.json(S.saveKeys(body(req))); });
routes.put('/settings/provider', (req, res) => { res.json(S.setProvider(body(req).target, body(req).provider)); });
routes.put('/settings/embedding-model', (req, res) => { res.json(S.setEmbeddingModel(body(req).embeddingModel)); });
routes.put('/settings/llm-model', (req, res) => { res.json(S.setLlmModel(body(req).llmModel, body(req).provider)); });

routes.get('/documents', (_req, res) => { res.json(S.documentsView()); });
routes.post('/documents/ingest', (_req, res) => { res.status(202).json(S.startIngest()); });
routes.delete('/documents/:docId', async (req, res) => { res.json(await S.removeDocument(param(req, 'docId'))); });
routes.get('/fs', (req, res) => { res.json(S.fsView(req.query.path, req.query.kind)); });
routes.post('/sources', (req, res) => { res.status(201).json(S.addSource(body(req))); });
routes.post('/sources/:sourceId/ingest', (req, res) => { res.status(202).json(S.startSourceIngest(param(req, 'sourceId'))); });
routes.delete('/sources/:sourceId', async (req, res) => { res.json(await S.removeSource(param(req, 'sourceId'))); });

routes.get('/pipelines', (_req, res) => { res.json(S.pipelineRows()); });
routes.get('/pipelines/:pipelineId', (req, res) => { res.json(S.pipelineDetail(param(req, 'pipelineId'))); });
routes.post('/pipelines/:pipelineId/ask', async (req, res) => { res.json(await S.ask(param(req, 'pipelineId'), body(req))); });
routes.get('/pipelines/:pipelineId/evaluation', (req, res) => { res.json(S.evaluationView(param(req, 'pipelineId'), str(req.query.collectionId), req.query.questionSetId)); });
routes.post('/pipelines/:pipelineId/evaluations', async (req, res) => {
  res.status(202).json(await S.startEvaluation(param(req, 'pipelineId'), { collectionId: str(body(req).collectionId), questionSetId: body(req).questionSetId }));
});

routes.get('/custom-pipelines', (_req, res) => { res.json(S.customRows()); });
routes.get('/custom-pipelines/preview', (req, res) => { res.json(S.customPreview(req.query as Record<string, unknown>)); });
routes.post('/custom-pipelines', (req, res) => { res.status(201).json(S.createCustom(body(req))); });
routes.delete('/custom-pipelines/:pipelineId', (req, res) => { S.deleteCustom(param(req, 'pipelineId')); res.status(204).end(); });

routes.get('/comparison', (req, res) => { res.json(S.comparisonView(req.query.keys, req.query.questionSetId)); });

// 評価セット（B-057）
routes.get('/question-sets', async (_req, res) => { res.json(await Q.listView()); });
routes.post('/question-sets/import', async (req, res) => { res.status(201).json(await Q.importCsv(body(req).path)); });
routes.post('/question-sets/generate', (req, res) => { res.status(202).json(Q.startGenerate(body(req))); });
routes.get('/question-sets/:id', async (req, res) => { res.json(await Q.detailView(param(req, 'id'))); });
routes.get('/question-sets/:id/export', (req, res) => {
  const { fileName, body: csv } = Q.exportCsv(param(req, 'id'));
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
  res.type('text/csv; charset=utf-8').send(csv);
});
routes.post('/question-sets/:id/evaluations', async (req, res) => { res.status(202).json(await S.startSetEvaluation(param(req, 'id'), body(req).pipelineIds)); });
routes.get('/question-sets/:id/evaluation-targets', (req, res) => { res.json(S.setEvaluationTargets(param(req, 'id'))); });
routes.delete('/question-sets/:id', (req, res) => { Q.deleteSet(param(req, 'id')); res.status(204).end(); });
routes.post('/question-sets/:id/versions', async (req, res) => { res.status(201).json(await Q.newVersion(param(req, 'id'))); });
routes.post('/question-sets/:id/confirm', async (req, res) => { res.json(await Q.confirmSet(param(req, 'id'))); });
routes.post('/question-sets/:id/questions', async (req, res) => { res.status(201).json(await Q.addQuestion(param(req, 'id'), body(req))); });
routes.put('/question-sets/:id/questions/:questionId', async (req, res) => { res.json(await Q.updateQuestion(param(req, 'id'), param(req, 'questionId'), body(req))); });
routes.delete('/question-sets/:id/questions/:questionId', async (req, res) => { res.json(await Q.removeQuestion(param(req, 'id'), param(req, 'questionId'))); });
routes.post('/question-sets/:id/questions/:questionId/k-confirm', async (req, res) => { res.json(await Q.confirmK(param(req, 'id'), param(req, 'questionId'))); });
routes.get('/question-sets/:id/questions/:questionId/context', async (req, res) => { res.json(await Q.contextView(param(req, 'id'), param(req, 'questionId'), req.query.evidence)); });
routes.get('/jobs', (req, res) => { res.json(S.jobsView(req.query.kind, req.query.pipelineId)); });
routes.get('/jobs/:jobId/logs', (req, res) => { res.json(S.jobLogs(param(req, 'jobId'), req.query.after)); });

routes.get('/collections', (_req, res) => { res.json(S.collectionsView()); });
routes.get('/collections/preview', (req, res) => { res.json(S.collectionPreview(req.query as Record<string, unknown>)); });
routes.get('/collections/chunk-counts', (_req, res) => { res.json(S.chunkCounts()); });
routes.post('/collections', (req, res) => { res.status(202).json(S.createCollection(body(req))); });
routes.post('/collections/:collectionId/rebuild', (req, res) => { res.status(202).json(S.startRebuild(param(req, 'collectionId'))); });

routes.get('/stores', (_req, res) => { res.json(S.storeTree()); });
routes.get('/stores/:store/:name', async (req, res) => { res.json(await S.storeContent(param(req, 'store'), param(req, 'name'))); });
