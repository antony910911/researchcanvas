import { BOARD_COLORS, BOARD_PATTERNS, FONTS, setLook, useLook } from '../look/look';

const SCALES = [
  { v: 0.9, label: '小' },
  { v: 1, label: '標準' },
  { v: 1.12, label: '大' },
  { v: 1.25, label: '特大' },
];

/** 外觀：字型、字級、白板（每台裝置各自設定） */
export default function LookSettings() {
  const look = useLook();
  const font = FONTS.find((f) => f.id === look.font) ?? FONTS[0];
  const box = { border: '1px solid var(--border)', borderRadius: 14, padding: 12 } as const;
  return (
    <div style={box} className="stack">
      <div className="grid2">
        <label className="field"><span>字型</span>
          <select value={look.font} onChange={(e) => setLook({ font: e.target.value })}>
            {FONTS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
        </label>
        <div className="field">
          <span className="small" style={{ display: 'block', fontWeight: 600, color: 'var(--text-2)', marginBottom: 4 }}>字級</span>
          <div className="row" style={{ gap: 6 }}>
            {SCALES.map((s) => (
              <button key={s.v} className={'chip' + (look.scale === s.v ? ' on' : '')} onClick={() => setLook({ scale: s.v })}>{s.label}</button>
            ))}
          </div>
        </div>
      </div>
      <div className="font-preview" style={{ fontFamily: font.stack }}>
        厭氧醱酵的揮發性脂肪酸（VFA）警戒門檻是多少？ Research Canvas 0123
      </div>
      {font.note && <div className="small muted">{font.note}</div>}
      <div>
        <div className="small" style={{ fontWeight: 600, color: 'var(--text-2)', marginBottom: 6 }}>白板顏色</div>
        <div className="swatches">
          {BOARD_COLORS.map((c) => (
            <button key={c.id} className={'swatch' + (look.boardColor === c.color ? ' on' : '')} style={{ background: c.color }} title={c.label} aria-label={c.label} onClick={() => setLook({ boardColor: c.color })} />
          ))}
          <label className={'swatch swatch-custom' + (BOARD_COLORS.some((c) => c.color === look.boardColor) ? '' : ' on')} title="自訂顏色">
            <input type="color" value={look.boardColor} onChange={(e) => setLook({ boardColor: e.target.value })} aria-label="自訂白板顏色" />
          </label>
          <span style={{ width: 8 }} />
          {BOARD_PATTERNS.map((p) => (
            <button key={p.id} className={'chip' + (look.boardPattern === p.id ? ' on' : '')} onClick={() => setLook({ boardPattern: p.id })}>{p.label}</button>
          ))}
        </div>
      </div>
      <div className="small muted">外觀只存在這台裝置。便利貼顏色則跟著便利貼一起同步；在白板上選取便利貼即可換色。</div>
    </div>
  );
}
