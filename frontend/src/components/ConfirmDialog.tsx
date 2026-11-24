/** tone：danger は削除（錆色の［削除する］）、primary は元に戻せるが影響の大きい変更（緑青。埋め込みのモデルの切り替え） */
export function ConfirmDialog({ title, body, okLabel, onOk, onCancel, busy, tone = 'danger' }: {
  title: string; body: string; okLabel: string; onOk: () => void; onCancel: () => void; busy: boolean; tone?: 'danger' | 'primary';
}) {
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(43, 38, 32, 0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 10 }}>
      <div role="dialog" aria-modal="true" aria-labelledby="dlgt" className="card"
        style={{ width: '100%', maxWidth: 440, padding: 24, display: 'flex', flexDirection: 'column', gap: 14, boxShadow: '0 12px 40px rgba(43,38,32,0.2)' }}>
        <h2 id="dlgt" style={{ margin: 0, fontSize: 17 }}>{title}</h2>
        <p style={{ margin: 0, fontSize: 14, lineHeight: 1.7 }}>{body}</p>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn" onClick={onCancel} data-testid="cancel-delete">キャンセル</button>
          <button type="button" className="btn btn-primary" style={tone === 'danger' ? { background: '#9A3418', borderColor: '#9A3418' } : undefined}
            onClick={onOk} disabled={busy} data-testid="confirm-delete">{okLabel}</button>
        </div>
      </div>
    </div>
  );
}
