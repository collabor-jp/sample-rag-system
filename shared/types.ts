// 画面と API の共通の型。正本は docs/design-data-model.md「4.3. 型定義」。型だけを置く。
// ===== 保存するデータの 1 件に対応する型（キーは 4.2. の「キー」） =====
export type DocType = 'txt' | 'docx' | 'xlsx' | 'pptx' | 'pdf';
export type DocumentStatus = '利用中' | '利用中（要再登録）' | '未登録';
export type JobKind = '投入' | '作成' | '再計算' | '評価' | '質問の作成';
export type JobStatus = '待ち' | '実行中' | '完了' | '失敗';
export type LoadMode = 'txt' | 'converted';
export type SplitMode = 'para' | 'heading' | 'pc' | 'tree' | 'raptor' | 'graph' | 'table' | 'none';
export type ChunkSize = 200 | 500 | 1000 | 1500;
export type CollectionKind = 'chroma' | 'fts5' | 'docstore' | 'chroma_docstore' | 'sqlite_tables' | 'chroma_sqlite';
export type NodeKind = 'chunk' | 'parent' | 'leaf' | 'section' | 'chapter' | 'summary' | 'representation' | 'community';
export type Readiness = '利用可' | 'コレクション未作成';
export type QuestionCategory =
  | 'A 手順' | 'B 条件・例外' | 'C 版・時点' | 'D 広さの違い' | 'E 言い換え' | 'F 表の読み取り'
  | 'G 番号・名前' | 'H 表の条件検索' | 'I 横断のまとめ' | 'J 関係' | 'K 未記載' | 'L 食い違い';

/** 読み込み元（B-056）。文書の ID は「folder/ファイル名」 */
export type SourceKind = 'folder' | 'file';
export interface SourceRecord { sourceId: number; kind: SourceKind; name: string; folder: string; path: string; addedAt: string }
export interface DocumentRecord {
  docId: string; docType: DocType; title: string; sha256: string | null; ingestedAt: string | null;
  convertedPath: string | null; effectiveFrom: string | null; effectiveTo: string | null;
}
export interface CollectionRecord {
  collectionId: string; kind: CollectionKind; loadMode: LoadMode; splitMode: SplitMode; chunkSize: ChunkSize | null;
  hasMeta: boolean; ftsCollectionId: string | null; baseCollectionId: string | null; isBuiltin: boolean;
  embeddingProvider: string | null; embeddingModel: string | null; dimensions: number | null; builtAt: string | null; createdAt: string;
}
export interface NodeRecord {
  nodeId: string; collectionId: string; docId: string | null; kind: NodeKind; text: string;
  startPos: number | null; endPos: number | null; headingPath: string; parentId: string | null; level: number;
  effectiveFrom: string | null; effectiveTo: string | null; repKind: 'summary' | 'question' | 'table' | null;
}
export type LlmModel = 'claude-haiku-5-5' | 'claude-sonnet-5-5' | 'claude-opus-5-5';
export interface SettingRecord { key: 'llm_model'; value: string }
export type CustomFilter = 'none' | 'date';
export type CustomRetrieve = 'vec' | 'hybrid';
export type CustomContext = 'chunk' | 'parent';
/** 独自のパイプラインの段階の設定（B-041。docs/design-architecture.md「独自のパイプライン」） */
export interface CustomPipelineSettings { collectionId: string; filter: CustomFilter; retrieve: CustomRetrieve; rerank: boolean; context: CustomContext }
export interface CustomPipelineRecord extends CustomPipelineSettings { pipelineId: string; name: string; baseId: string; createdAt: string }
export interface JobRecord {
  jobId: number; kind: JobKind; target: string; pipelineId: string | null; collectionId: string | null; sourceId: number | null;
  /** 評価に使う評価セット（評価）。questionParamsJson は質問の作成の入力（GenerateInput の JSON） */
  questionSetId: number | null; questionParamsJson: string | null; status: JobStatus;
  done: number; total: number; message: string; createdAt: string; startedAt: string | null; finishedAt: string | null;
}
/** 処理のログの 1 行（FR-73）。STACK はスタックトレースの 1 行 */
export type JobLogLevel = 'INFO' | 'WARN' | 'ERROR' | 'STACK';
export interface JobLogRecord { jobId: number; seq: number; at: string; level: JobLogLevel; text: string }
export interface EvalRunRecord {
  runId: number; pipelineId: string; collectionId: string; jobId: number; status: '実行中' | '完了' | '失敗'; corpusDigest: string; llmModel: string;
  /** B-057 より前の実行で、既定の評価セットを取り込めなかったときだけ NULL */
  questionSetId: number | null;
  /** 評価に使ったベクトルのコレクションの埋め込みのモデル（違うものは「・」でつなぐ）。B-063 より前の実行は NULL */
  embeddingModel: string | null;
  startedAt: string; finishedAt: string | null; accuracy: number | null; basicAccuracy: number | null; recall: number | null;
  mrr: number | null; faithfulness: number | null; avgLatencySec: number | null; avgLlmCalls: number | null; avgTokens: number | null;
}
export interface EvalResultRecord {
  runId: number; questionId: string; category: QuestionCategory; isBasic: boolean; correct: boolean; reason: string;
  recall: number | null; reciprocalRank: number | null; faithfulness: number; latencySec: number; llmCalls: number; tokens: number;
  answer: string; sourcesJson: string;
}
/** 評価セット（B-057）。名前と版の組で 1 件。確定したものは変えない（BR-31） */
export type QuestionSetOrigin = 'csv' | 'llm';
export type QuestionSetStatus = '下書き' | '確定';
export interface QuestionSetRecord {
  questionSetId: number; name: string; version: number; origin: QuestionSetOrigin; status: QuestionSetStatus;
  /** 作り方の説明（CSV の場所／「自動で選んだ文書 n 本から作成」／「〜版 n から」） */
  source: string; docsJson: string; autoDocs: boolean; createdAt: string;
}
export interface Evidence { docId: string; quote: string }
/** K 未記載の確認（BR-33）。found は全文書の検索で答えがありそうだった箇所 */
export type KCheck = { state: 'none' } | { state: 'confirmed' } | { state: 'found'; docId: string; text: string };
export interface QuestionRecord {
  questionSetId: number; seq: number; questionId: string; category: QuestionCategory; isBasic: boolean; question: string;
  pointsJson: string; evidenceJson: string; note: string; kCheckJson: string | null;
}
export interface XlTableRecord { tableName: string; docId: string; sheetName: string; columnsJson: string; rowCount: number }
export interface GraphEntityRecord { entityId: number; name: string; type: '文書' | '手続き' | '様式' | '部署' | '業者' | '備品'; description: string; communityId: number | null }
export interface GraphRelationRecord { relationId: number; sourceId: number; targetId: number; relation: string; nodeId: string | null }
export interface GraphCommunityRecord { communityId: number; level: number; summary: string }

// ===== 画面に返す型（名称と計算で求める値を足したもの。〇〇View） =====
export interface PipelineKey { pipelineId: string; collectionId: string }
export interface StatusView {
  /** 使っている接続先のモデル（Azure はデプロイ名。B-072） */
  llmModel: string; llmModels: string[];
  embeddingProvider: EmbeddingProvider; embeddingModel: string; embeddingDimensions: number; llmProvider: LlmProvider;
  runningJob: JobView | null; hasPendingJobs: boolean;
}
/** 接続の確認（FR-99）。確かめなかった方は null。message は OK の説明か、失敗の MSG-E41・E42 */
export interface ConnectionCheckResult {
  embedding: 'OK' | '失敗' | null; llm: 'OK' | '失敗' | null; error: string | null;
  messages: { embedding: string | null; llm: string | null }; checkedAt: string;
}
export type ConnectionTarget = 'llm' | 'embedding';
/** 接続先（B-071）。埋め込みは OpenAI か Azure OpenAI、LLM は Anthropic か Azure 上の Claude（どちらの Azure も社内のゲートウェイ〔AOAI〕。B-072） */
export type EmbeddingProvider = 'openai' | 'azure';
export type LlmProvider = 'anthropic' | 'foundry';
export type Provider = EmbeddingProvider | LlmProvider;
/** 接続先の並び。AOAI（azure・foundry）を先に置き、既定にする（B-072） */
export const PROVIDERS: Record<ConnectionTarget, Provider[]> = { embedding: ['azure', 'openai'], llm: ['foundry', 'anthropic'] };
/** ヘッダー・メッセージ・タブに出す接続先の名前。Azure は埋め込みも LLM も社内のゲートウェイなので「AOAI」 */
export const PROVIDER_LABEL: Record<Provider, string> = { openai: 'OpenAI', azure: 'AOAI', anthropic: 'Anthropic', foundry: 'AOAI' };
export type EmbeddingModel = 'text-embedding-3-small' | 'text-embedding-3-large';
/** SC-08 設定（B-053）。API キーは有無だけを返し、値は返さない（BR-16） */
export interface SettingsView {
  providers: { embedding: EmbeddingProvider; llm: LlmProvider };
  /** azure・foundry は、どちらも AOAI_API_KEY があるか */
  keys: Record<Provider, boolean>;
  /** AOAI の接続情報（.env の AOAI_ENDPOINT・AOAI_API_VERSION。秘密ではないので値を返す。未設定は null。B-072） */
  azure: { endpoint: string | null; apiVersion: string | null };
  /** 接続先ごとの LLM のモデルと選べるモデル（foundry は AOAI_DEPLOYMENT と AOAI_DEPLOYMENTS。未設定は null） */
  llm: { anthropic: { model: string; models: string[] }; foundry: { model: string | null; models: string[] } };
  embeddingModel: string; embeddingModels: { model: EmbeddingModel; dimensions: number }[];
  busy: boolean;
}
export interface DocumentView { docId: string; name: string; docType: DocType; status: DocumentStatus; markdown: '不要' | '変換済み' | '—'; ingestedAt: string | null; canDelete: boolean }
export interface DocumentTally { registered: number; stale: number; unregistered: number }
/** SC-00 の表の 1 段め。documents が 2 段め */
export interface DocumentSourceView { sourceId: number; kind: SourceKind; label: string; path: string; tally: DocumentTally; canIngest: boolean; documents: DocumentView[] }
/** documents はすべての読み込み元の文書（sources の documents を並べたもの） */
export interface DocumentListView { summary: { total: number } & DocumentTally; sources: DocumentSourceView[]; documents: DocumentView[] }
export interface FsDirView { name: string; path: string; fileCount: number }
export interface FsFileView { name: string; path: string; docType: DocType | 'csv' }
/** 追加のダイアログでたどる PC のフォルダー（B-056）。parent は BROWSE_ROOT では null */
export interface FsListView { path: string; parent: string | null; dirs: FsDirView[]; files: FsFileView[] }
export interface StageCell { value: string; changed: boolean }
export interface ChoiceOption { value: string; label: string; disabled: boolean; reason: string | null }
export interface PipelineRowView extends PipelineKey {
  no: string; name: string; isCustom: boolean; collectionChanged: boolean;
  load: StageCell; split: StageCell; index: StageCell; route: StageCell;
  filter: StageCell; retrieve: StageCell; rerank: StageCell; context: StageCell;
  baseId: string | null; readiness: Readiness; accuracy: number | null;
}
export interface NeededCollectionView { collectionId: string; kindLabel: string; readiness: '準備済み' | '未作成' }
export interface PipelineDetailView extends PipelineRowView {
  description: string; neededCollections: NeededCollectionView[]; blockedReason: string | null; evaluated: boolean; canDelete: boolean;
}
export interface SourceView { rank: number; docId: string | null; docName: string; headingPath: string; excerpt: string; score: number }
export interface AskResult extends PipelineKey {
  answer: string; isNoInfo: boolean; route: string | null; sources: SourceView[];
  latencySec: number; llmCalls: number; tokens: number; headingNote: string;
}
export interface Delta { text: string; tone: 'good' | 'bad' | 'none' }
export interface KpiView { label: string; value: string; delta: Delta | null; note: string }
export interface TypeCompareRow { category: QuestionCategory | '全体（根拠の取得率）'; base: string; current: string; currentHigher: boolean; delta: Delta }
export interface RunView { runId: number; at: string; llmModel: string; questionSetLabel: string; corpusLabel: string; isCurrentCorpus: boolean; accuracy: number; basicAccuracy: number | null; recall: number; mrr: number; faithfulness: number }
export interface QuestionResultView {
  questionId: string; category: QuestionCategory; question: string; correct: boolean; baseCorrect: boolean | null;
  change: '改善' | '悪化' | '変化なし' | '—'; reason: string;
}
export interface EvaluationView extends PipelineKey {
  name: string; questionSet: QuestionSetOption | null; baseKey: PipelineKey | null; baseState: 'なし' | '未評価' | '評価済み';
  kpis: KpiView[]; typeCompare: TypeCompareRow[]; runs: RunView[]; questions: QuestionResultView[];
}
export interface ComparisonRow extends PipelineKey {
  no: string; name: string; accuracy: number; basicAccuracy: number | null; recall: number; mrr: number;
  faithfulness: number; avgLatencySec: number; avgLlmCalls: number; avgTokens: number; llmModel: string; embeddingModel: string | null;
}
export interface CompareCell { value: string; best: boolean }
/** 指標の行を開いたときに出すもの（FR-102）。null は開かない行（応答時間・LLM 呼び出し・トークン数） */
export type CompareDetail = 'correct' | 'recall' | 'rank';
export interface CompareTableRow { label: string; isTotal: boolean; cells: CompareCell[]; detail: CompareDetail | null; questionIds: string[] }
/** 質問ごとの結果の 1 セル（選んだ組み合わせの最新の実行の eval_results）。recallPct・rank は K 未記載で null、rank は重なる根拠がなければ null */
export interface CompareQuestionCell { correct: boolean; answer: string; recallPct: number | null; rank: number | null }
export interface CompareQuestionRow {
  questionId: string; category: QuestionCategory; isBasic: boolean; question: string; points: string[];
  /** selected と同じ並び */
  cells: CompareQuestionCell[];
}
export interface ComparisonView {
  questionSet: QuestionSetOption | null; corpus: { docCount: number; digest: string };
  all: ComparisonRow[]; selected: (PipelineKey & { name: string; colorIndex: number; embeddingModel: string | null })[];
  table: CompareTableRow[]; chart: { category: QuestionCategory; values: number[] }[];
  /** 評価セットの質問の順 */
  questions: CompareQuestionRow[];
}
export interface JobView extends JobRecord { progressPct: number }
export type QuestionCheck = '照合済み' | '要確認' | '対象外' | '答えなし（検索）' | '確かめ済み';
export interface QuestionSetRowView {
  questionSetId: number; name: string; version: number; label: string; origin: 'CSV' | 'LLM'; status: QuestionSetStatus; source: string; createdAt: string;
  questionCount: number; checkCount: number; runCount: number; canNewVersion: boolean; canDelete: boolean; deleteReason: string | null;
  /** 評価セットの行の［評価を実行］（FR-101）。押せないときの理由はツールチップに出す */
  canRun: boolean; runReason: string | null;
}
/** label は「名前 版 n」、optionLabel はセレクトの表記「名前（版 n・n 問・要確認 n）」。evaluated は評価の完了した実行があるか（B-061） */
export interface QuestionSetOption { questionSetId: number; label: string; optionLabel: string; checkCount: number; evaluated: boolean }
export interface QuestionSetListView {
  summary: { total: number; fixed: number; draft: number; check: number }; sets: QuestionSetRowView[];
  /** 評価で選べる評価セット（確定したもの）。SC-03 は evaluated のものだけを出す */
  options: QuestionSetOption[];
}
export interface QuestionView {
  seq: number; questionId: string; category: QuestionCategory; isBasic: boolean; question: string; points: string[]; evidence: Evidence[]; note: string;
  check: QuestionCheck; checkReason: string | null; kFound: { docId: string; text: string } | null;
}
export interface QuestionSetDetailView extends QuestionSetRowView {
  docs: string[]; autoDocs: boolean; categories: { category: QuestionCategory; count: number }[]; questions: QuestionView[];
  canEdit: boolean; canConfirm: boolean; confirmReason: string | null; nextVersion: number;
}
/** 根拠の前後（FR-39）。found が false のときは、抜き出し文が文書の今の中身にない */
export interface ContextView { docId: string; found: boolean; heading: string; before: string; pre: string; match: string; post: string; after: string }
/** 質問の作成の目安（FR-38） */
export interface GeneratePlanView { businessDocs: number; documents: { docId: string; name: string }[] }
export type JobLogView = JobLogRecord;
export interface CollectionView {
  collectionId: string; kindLabel: string; usedByBuiltin: string[]; usedByCustom: string[]; count: number | null; countNote: string;
  /** そのコレクションの埋め込みのモデルと次元数（BR-02）。ベクトルを持たないものは null */
  readiness: '準備済み' | '未作成'; embeddingModel: EmbeddingModel | null; dimensions: number | null;
  builtAt: string | null; canView: boolean;
  /** ［作成］／［再計算］のどちらを出すか。組に入る行で、主と一緒に作るものは null（BR-35） */
  action: '作成' | '再計算' | null;
  /** action が null のとき、一緒に作る主のコレクション */
  withPrimary: string | null;
  /** 同じ組の作成・再計算が待ちか実行中なら MSG-E70。押せない理由 */
  blockedReason: string | null;
}
export interface CollectionListView {
  embedding: { provider: string; model: string; dimensions: number }; collections: CollectionView[];
  nodeKinds: { kind: NodeKind; count: number }[];
}
export interface CollectionPreview { name: string; ftsName: string | null; error: string | null }
export interface CustomPipelinePreview {
  baseId: string; settings: CustomPipelineSettings; bases: { pipelineId: string; label: string }[];
  cells: { load: StageCell; split: StageCell; index: StageCell; collection: StageCell; route: StageCell; filter: StageCell; retrieve: StageCell; rerank: StageCell; context: StageCell };
  options: { collectionId: ChoiceOption[]; filter: ChoiceOption[]; retrieve: ChoiceOption[]; rerank: ChoiceOption[]; context: ChoiceOption[] };
  /** 保存できない理由（名前が空・重なり・選んだ組み合わせが成り立たない）。保存できるときは null */
  error: string | null;
}
export interface ChunkCountView { columns: string[]; totals: number[]; rows: { docId: string; name: string; docType: DocType; counts: (number | null)[] }[] }
export interface StoreItemView { store: string; kind: string; name: string; rows: number | null; disabled: boolean }
export interface StoreTreeView { stores: { store: string; path: string; groups: { label: string; items: StoreItemView[] }[] }[] }
export interface StoreContentView {
  store: string; kind: string; name: string; rows: number; description: string;
  meta: { key: string; value: string }[]; columns: string[]; data: string[][];
  /** 行ごとのチャンクの本文（切らない）。Chroma のコレクションと nodes だけ。行のツールチップに出す（FR-82） */
  rowTexts?: string[];
}

// ===== 画面から送る型（〇〇Input） =====
export interface AskInput { question: string; collectionId?: string }
export interface EvaluationInput { collectionId?: string; questionSetId?: number }
/** 評価セットの行の［評価を実行］（FR-101）。選んだパイプライン（1 つ以上） */
export interface SetEvaluationInput { pipelineIds: string[] }
export interface QuestionInput { questionId: string; category: QuestionCategory; question: string; points: string[]; evidence: Evidence[]; note: string }
/** docIds を渡したときは［詳しく設定する］（文書と counts を自分で選ぶ）。渡さないときは total（24／48）を 12 の種類に等分し、文書は自動で選ぶ */
export interface GenerateInput { name: string; total?: 24 | 48; docIds?: string[]; counts?: Partial<Record<QuestionCategory, number>> }
export interface CsvImportInput { path: string }
export interface CustomPipelineInput extends CustomPipelineSettings { name: string; baseId: string }
export interface CollectionInput { load: LoadMode; split: 'para' | 'heading'; size: ChunkSize; meta: boolean; fts: boolean; model: EmbeddingModel }

// ===== 共通（処理の受付・エラーの本文 ApiErrorBody など） =====
export interface JobAccepted { jobId: number; collectionId?: string }
export interface EvaluationsAccepted { jobIds: number[] }
/** 評価を実行のダイアログの 1 行（FR-101・B-067）。評価できるか（reason が null）と、その評価セットでの評価の状態はバックエンドが決める */
export interface SetEvaluationTargetView extends PipelineKey {
  no: string; name: string; reason: string | null;
  state: '評価済み' | '文書が変わった後は未評価' | '未評価';
  /** 最新の実行の日時（「YYYY-MM-DD HH:MM」）と正答率。未評価なら null */
  lastRunAt: string | null; accuracy: number | null;
}
export interface ApiErrorBody { error: string; details?: string[] }
export interface LlmModelInput { llmModel: string; provider?: LlmProvider }
