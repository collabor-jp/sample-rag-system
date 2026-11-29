import type { Tab } from './components/Header';

export interface Nav {
  /** SC-01・SC-07・SC-02：開いている明細 */
  detail: string | null;
  view: null | 'eval';
  /** SC-04 の絞り込み */
  jobKind: string;
  jobPipeline: string;
  /** SC-05 で開くもの（store/name） */
  store: { store: string; name: string } | null;
  /** SC-03 の比べるパイプライン（pipelineId:collectionId） */
  compareKeys: string[] | null;
  /** SC-02・SC-03「パイプラインの評価」で選んでいる評価セット（null は既定のもの） */
  questionSetId: number | null;
  /** SC-03「パイプラインの評価を比較」で選んでいる評価セット（null は既定のもの。B-069） */
  compareQuestionSetId: number | null;
  /** SC-03 で明細を開いている評価セット */
  questionSetOpen: number | null;
}

export interface Ctx {
  /** 処理が待ち・実行中の間、2 秒ごとに増える。画面はこれを見て取り直す */
  tick: number;
  nav: Nav;
  setNav: (patch: Partial<Nav>) => void;
  goto: (tab: Tab, patch?: Partial<Nav>) => void;
  ok: (text: string) => void;
  err: (e: unknown) => void;
  /** 処理を受け付けた・設定を変えたときに、ヘッダーをすぐ取り直す */
  refreshStatus: () => void;
}
