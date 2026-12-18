import { useMemo, useState } from 'react';
import { collection, doc, getDocs, query, serverTimestamp, updateDoc, where, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useQuery } from '../lib/hooks';
import { fmtDate, fmtMoney, fmtNum, norm } from '../lib/utils';
import { cellText, readWorkbook, sheetRows, toNumber } from '../lib/excelImport';
import { ErrorBox, FilterBar, Modal, Stat, useRange } from '../components/ui';
import ColumnTable from '../components/ColumnTable';
import { staffForGroup } from './Receivables';

// ============================================================================
// Đơn chốt (Ecount): nhập file "Chi tiết tình hình đơn bán hàng" thay cho việc tạo đơn trên app.
// - ecountOrders/{pháp nhân_số đơn_mã hàng_n}: từng dòng đơn; sale đánh dấu "Loại bỏ" (đơn hủy, chờ sửa trên Ecount).
// - ecountCust/{pháp nhân_mã KH}: khách mới / khách cũ (sale tự xác nhận; app gợi ý theo danh mục khách hàng).
// Nhập lại cùng khoảng ngày: dòng không còn trong file (đã xóa trên Ecount) bị xóa, dấu "Loại bỏ" được giữ.
// ============================================================================
const tons = (kg) => fmtNum(num0(kg) / 1000, 3);
const num0 = (v) => Number(v) || 0;
const safeId = (s) => String(s).replace(/[/\s.#$[\]]+/g, '_').slice(0, 300);
const sq = (s) => norm(s).replace(/ /g, '');
export const custId = (entity, cc, cn) => safeId(`${entity}_${cc || sq(cn)}`);
const ENT = [['VAP', 'Việt An Pha'], ['PLA', 'Plastics Việt Nam'], ['DAM', 'Diamond']];

const COLS = {
  d: ['ngay'], so: ['ngay so'], sp: ['ten nguoi phu trach', 'nguoi phu trach', 'nhan vien'],
  cn: ['ten khach hang nha cung cap', 'ten khach hang'], cc: ['ma khach hang nha cung cap', 'ma khach hang'],
  ic: ['ma mat hang', 'ma hang'], in: ['ten mat hang thong so', 'ten mat hang', 'ten hang'],
  q: ['so luong don hang', 'so luong'], p: ['don gia'], a: ['tong', 'thanh tien'], net: ['so tien truoc thue'], note: ['ghi chu'],
};
export function parseEcountOrders(rows) {
  const hr = rows.findIndex((r) => r.some((c) => norm(c) === 'ngay so') && r.some((c) => norm(c).startsWith('so luong')));
  if (hr < 0) throw new Error('Không thấy dòng tiêu đề (cần cột "Ngày-Số" và "Số lượng đơn hàng"). Dùng báo cáo "Chi tiết tình hình đơn bán hàng" của Ecount.');
  const head = rows[hr].map(norm);
  const idx = Object.fromEntries(Object.entries(COLS).map(([k, al]) => [k, head.findIndex((h) => al.includes(h))]));
  if (idx.so < 0 || idx.q < 0 || (idx.cn < 0 && idx.cc < 0)) throw new Error('Thiếu cột Ngày-Số / Số lượng đơn hàng / Khách hàng.');
  const title = rows.slice(0, hr).map((r) => r.map(cellText).join(' ')).join(' ');
  const t = norm(title);
  const entity = t.includes('viet an pha') ? 'VAP' : t.includes('diamond') ? 'DAM' : t.includes('plastic') ? 'PLA' : '';
  const g = (r, k) => (idx[k] >= 0 ? r[idx[k]] : '');
  const out = []; let fileQty = null;
  rows.slice(hr + 1).forEach((r) => {
    const first = norm(cellText(r[0]));
    if (first === 'tong cong') fileQty = toNumber(g(r, 'q'));
    const so = cellText(g(r, 'so'));
    const m = (so || cellText(g(r, 'd'))).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (!so || !m) return;
    out.push({
      d: `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`, so: so.replace(/\s+/g, ' ').trim(),
      sp: cellText(g(r, 'sp')), cn: cellText(g(r, 'cn')), cc: cellText(g(r, 'cc')), ic: cellText(g(r, 'ic')), in: cellText(g(r, 'in')),
      q: toNumber(g(r, 'q')), p: toNumber(g(r, 'p')), a: toNumber(g(r, 'a')), net: toNumber(g(r, 'net')), note: cellText(g(r, 'note')),
    });
  });
  return { rows: out, entity, fileQty, title };
}

// Khách mới / cũ hiệu lực: sale xác nhận > gợi ý của app
export const isNewOf = (c) => (c?.isNew === true || c?.isNew === false ? c.isNew : c?.guess ?? null);

export default function EcountOrders() {
  const { email, isAdmin, isAccountant, staffName } = useApp();
  const seeAll = isAdmin || isAccountant;
  const [range, setRange] = useRange('Tháng này');
  const [staff, setStaff] = useState('');
  const [tab, setTab] = useState('cust');
  const [imp, setImp] = useState(false);
  const [drop, setDrop] = useState(null);
  const [err, setErr] = useState('');
  const owner = seeAll ? staff : email;

  const ords = useQuery(() => (owner
    ? query(collection(db, 'ecountOrders'), where('ownerEmail', '==', owner))
    : query(collection(db, 'ecountOrders'), where('d', '>=', range.from || '2000-01-01'), where('d', '<=', range.to || '2999-12-31'))), [owner, range.from, range.to]);
  const custs = useQuery(() => (owner ? query(collection(db, 'ecountCust'), where('ownerEmail', '==', owner)) : collection(db, 'ecountCust')), [owner]);
  const cMap = useMemo(() => new Map(custs.data.map((c) => [c.id, c])), [custs.data]);

  const inR = (d) => (!range.from || d >= range.from) && (!range.to || d <= range.to);
  const rows = ords.data.filter((o) => inR(o.d));
  const live = rows.filter((o) => !o.excluded);
  const dropped = ords.data.filter((o) => o.excluded);

  const byCust = useMemo(() => {
    const m = new Map();
    live.forEach((o) => {
      const k = custId(o.entity, o.cc, o.cn);
      if (!m.has(k)) m.set(k, { id: k, entity: o.entity, cc: o.cc, cn: o.cn, ownerEmail: o.ownerEmail, sp: o.sp, q: 0, a: 0, so: new Set(), lines: 0 });
      const x = m.get(k); x.q += num0(o.q); x.a += num0(o.a); x.so.add(o.so); x.lines += 1;
    });
    return [...m.values()].map((x) => {
      const c = cMap.get(x.id);
      return { ...x, orders: x.so.size, firstDate: c?.firstDate || '', flag: c?.isNew, guess: c?.guess ?? null, isNew: isNewOf(c), cdoc: c };
    }).sort((a, b) => b.q - a.q);
  }, [live, cMap]);
  const newCount = byCust.filter((x) => x.isNew === true && inR(x.firstDate || '')).length;
  const unknown = byCust.filter((x) => x.isNew === null).length;

  const canEdit = (x) => isAdmin || x.ownerEmail === email;
  const setNew = async (x, v) => {
    setErr('');
    try { await updateDoc(doc(db, 'ecountCust', x.id), { isNew: v === '' ? null : v === 'new', setBy: email, setAt: serverTimestamp() }); } catch (e) { setErr(e.message); }
  };
  const restore = async (o) => {
    try { await updateDoc(doc(db, 'ecountOrders', o.id), { excluded: false, excludeNote: '', excludedBy: email, excludedAt: serverTimestamp() }); } catch (e) { setErr(e.message); }
  };

  const NewSel = ({ x }) => (
    <select value={x.flag === true ? 'new' : x.flag === false ? 'old' : ''} disabled={!canEdit(x)} onChange={(e) => setNew(x, e.target.value)}
      style={{ borderColor: x.isNew === null ? 'var(--red)' : undefined }}>
      <option value="">{x.guess === true ? 'Gợi ý: Khách mới' : x.guess === false ? 'Gợi ý: Khách cũ' : '— Chưa xác định —'}</option>
      <option value="new">Khách mới</option>
      <option value="old">Khách cũ</option>
    </select>
  );

  const custCols = [
    { k: 'cn', l: 'Khách hàng', v: (x) => x.cn, render: (x) => <div><b>{x.cn}</b><div className="small">{x.cc} · {x.entity}</div></div> },
    { k: 'sale', l: 'Sale', v: (x) => (x.ownerEmail ? staffName(x.ownerEmail) : x.sp) },
    { k: 'orders', l: 'Số đơn', v: (x) => x.orders, num: true },
    { k: 'q', l: 'SL chốt (tấn)', v: (x) => +(x.q / 1000).toFixed(3), num: true, render: (x) => <b>{tons(x.q)}</b> },
    { k: 'a', l: 'Thành tiền', v: (x) => x.a, num: true },
    { k: 'first', l: 'Đơn đầu tiên (từ khi nhập)', v: (x) => fmtDate(x.firstDate) },
    { k: 'isNew', l: 'Khách mới / cũ', v: (x) => (x.isNew === true ? 'Khách mới' : x.isNew === false ? 'Khách cũ' : 'Chưa xác định'), render: (x) => <NewSel x={x} /> },
  ];
  const lineCols = [
    { k: 'd', l: 'Ngày', v: (o) => fmtDate(o.d) },
    { k: 'so', l: 'Số đơn (Ngày-Số)', v: (o) => o.so },
    { k: 'cn', l: 'Khách hàng', v: (o) => o.cn },
    { k: 'cc', l: 'Mã KH', v: (o) => o.cc },
    { k: 'ic', l: 'Mã hàng', v: (o) => o.ic },
    { k: 'in', l: 'Tên hàng', v: (o) => o.in },
    { k: 'q', l: 'SL (kg)', v: (o) => o.q, num: true },
    { k: 'p', l: 'Đơn giá', v: (o) => o.p, num: true },
    { k: 'a', l: 'Thành tiền', v: (o) => o.a, num: true },
    { k: 'sale', l: 'Sale', v: (o) => (o.ownerEmail ? staffName(o.ownerEmail) : o.sp) },
    { k: 'ent', l: 'Pháp nhân', v: (o) => o.entity },
    { k: 'note', l: 'Ghi chú', v: (o) => o.note },
  ];
  const dropCols = [
    ...lineCols.filter((c) => ['d', 'so', 'cn', 'ic', 'q', 'a', 'sale'].includes(c.k)),
    { k: 'why', l: 'Lý do loại bỏ', v: (o) => o.excludeNote || '' },
    { k: 'by', l: 'Người đánh dấu', v: (o) => (o.excludedBy ? staffName(o.excludedBy) : '') },
    { k: 'at', l: 'Lúc', v: (o) => (o.excludedAt?.toDate ? fmtDate(o.excludedAt.toDate().toISOString().slice(0, 10)) : '') },
  ];

  return (
    <div>
      <div className="page-head">
        <h1>📥 Đơn chốt (Ecount)</h1>
        {isAdmin && <button className="btn primary" onClick={() => setImp(true)}>⬆ Nhập file đơn bán Ecount</button>}
      </div>
      <p className="small">Không cần tạo lại đơn trên app: quản trị nhập file <b>Chi tiết tình hình đơn bán hàng</b> của Ecount (theo tuần/tháng). Sale chỉ cần: (1) chọn <b>Khách mới / Khách cũ</b> cho khách của mình, (2) đánh dấu <b>Loại bỏ</b> đơn đã hủy để kỳ sau sửa trên Ecount. Số liệu tự vào Báo cáo tuần/tháng.</p>
      <FilterBar range={range} setRange={setRange} staff={staff} setStaff={setStaff} />
      <ErrorBox error={ords.error || custs.error || err} />
      <div className="stats">
        <Stat label="Đã chốt" value={tons(live.reduce((t, o) => t + num0(o.q), 0)) + ' tấn'} sub={`${new Set(live.map((o) => o.so)).size} đơn · ${fmtMoney(live.reduce((t, o) => t + num0(o.a), 0))}`} tone="green" />
        <Stat label="Số khách chốt đơn" value={byCust.length} />
        <Stat label="Khách mới chốt đơn" value={newCount} tone="green" />
        <Stat label="Chưa xác định mới/cũ" value={unknown} tone={unknown ? 'red' : undefined} sub={unknown ? 'Sale cần chọn' : ''} onClick={() => setTab('cust')} />
        <Stat label="Đơn loại bỏ" value={new Set(dropped.map((o) => o.so)).size} sub="chờ cập nhật Ecount" onClick={() => setTab('drop')} />
      </div>
      <div className="presets" style={{ margin: '6px 0 10px' }}>
        <button className={'chip' + (tab === 'cust' ? ' on' : '')} onClick={() => setTab('cust')}>👥 Theo khách hàng</button>
        <button className={'chip' + (tab === 'line' ? ' on' : '')} onClick={() => setTab('line')}>🗒 Chi tiết đơn</button>
        <button className={'chip' + (tab === 'drop' ? ' on' : '')} onClick={() => setTab('drop')}>🚫 Đơn loại bỏ ({dropped.length})</button>
      </div>
      {ords.loading ? <p className="small">Đang tải…</p> : tab === 'cust' ? (
        <ColumnTable id="ecountCust" columns={custCols} rows={byCust} rowKey={(x) => x.id} exportName="DonChot_TheoKhach" empty="Chưa có đơn trong khoảng ngày này — quản trị nhập file Ecount" />
      ) : tab === 'line' ? (
        <ColumnTable id="ecountLines" columns={lineCols} rows={live} exportName="DonChot_ChiTiet" empty="Chưa có đơn" defaultHidden={['cc', 'ent', 'note']}
          actions={(o) => ((isAdmin || o.ownerEmail === email) ? <button className="btn sm danger" onClick={() => setDrop(o)}>🚫 Loại bỏ</button> : null)} />
      ) : (
        <>
          <p className="small">Đơn sale đã đánh dấu loại bỏ (không tính vào số chốt). Xuất Excel danh sách này để cập nhật trên Ecount theo tuần/tháng. Sau khi sửa trên Ecount và nhập lại file, đơn đã xóa trên Ecount sẽ tự biến mất khỏi danh sách.</p>
          <ColumnTable id="ecountDrop" columns={dropCols} rows={dropped} exportName="DonLoaiBo_CapNhatEcount" empty="Không có đơn loại bỏ"
            actions={(o) => ((isAdmin || o.ownerEmail === email) ? <button className="btn sm" onClick={() => restore(o)}>↺ Khôi phục</button> : null)} />
        </>
      )}
      {imp && <ImportEcountOrders onClose={() => setImp(false)} />}
      {drop && <DropModal o={drop} all={ords.data} onClose={() => setDrop(null)} />}
    </div>
  );
}

// Loại bỏ cả đơn (mọi dòng cùng số đơn) hoặc chỉ 1 dòng
function DropModal({ o, all, onClose }) {
  const { email } = useApp();
  const same = all.filter((x) => x.so === o.so && x.entity === o.entity && !x.excluded);
  const [whole, setWhole] = useState(true);
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const run = async () => {
    if (!note.trim()) return setErr('Ghi lý do loại bỏ (VD: khách hủy, trùng đơn, sai số lượng…)');
    try {
      const b = writeBatch(db);
      (whole ? same : [o]).forEach((x) => b.update(doc(db, 'ecountOrders', x.id), { excluded: true, excludeNote: note.trim(), excludedBy: email, excludedAt: serverTimestamp() }));
      await b.commit(); onClose();
    } catch (e) { setErr(e.message); }
  };
  return (
    <Modal title={`🚫 Loại bỏ đơn ${o.so}`} onClose={onClose}>
      <p className="small">{o.cn} · {o.ic} · {fmtNum(o.q, 0)} kg. Đơn loại bỏ không tính vào số chốt và nằm trong danh sách "Đơn loại bỏ" để cập nhật Ecount.</p>
      {same.length > 1 && <label className="small"><input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} /> Loại bỏ cả đơn ({same.length} dòng hàng)</label>}
      <textarea rows={3} style={{ width: '100%', marginTop: 8 }} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Lý do: khách hủy, trùng đơn, sai số lượng…" />
      {err && <div className="error-box">{err}</div>}
      <div className="form-actions"><button className="btn" onClick={onClose}>Hủy</button><button className="btn danger" onClick={run}>Loại bỏ</button></div>
    </Modal>
  );
}

function ImportEcountOrders({ onClose }) {
  const { email, staffList } = useApp();
  const [res, setRes] = useState(null);
  const [entity, setEntity] = useState('');
  const [fileName, setFileName] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [done, setDone] = useState('');

  const load = async (file) => {
    setErr(''); setDone(''); setRes(null);
    try {
      const r = parseEcountOrders(sheetRows(await readWorkbook(file)));
      if (!r.rows.length) throw new Error('Không đọc được dòng đơn nào.');
      r.rows.forEach((x) => { x.ownerEmail = staffForGroup(staffList, x.sp, x.sp)?.email || ''; });
      setRes(r); setEntity(r.entity || ''); setFileName(file.name);
    } catch (e) { setErr(e.message); }
  };
  const dates = res ? res.rows.map((r) => r.d).sort() : [];
  const qty = res ? res.rows.reduce((t, r) => t + r.q, 0) : 0;
  const unmatched = res ? [...new Set(res.rows.filter((r) => !r.ownerEmail).map((r) => r.sp))] : [];

  const run = async () => {
    if (!entity) return setErr('Chọn pháp nhân của file');
    setBusy('Đang đọc dữ liệu cũ…'); setErr('');
    try {
      const from = dates[0]; const to = dates[dates.length - 1];
      const old = (await getDocs(query(collection(db, 'ecountOrders'), where('d', '>=', from), where('d', '<=', to)))).docs
        .map((d) => ({ id: d.id, ...d.data() })).filter((x) => x.entity === entity);
      const oldMap = new Map(old.map((x) => [x.id, x]));
      // id: pháp nhân + số đơn + mã hàng (+ số thứ tự nếu trùng trong cùng đơn)
      const seen = new Map();
      const rows = res.rows.map((x) => {
        const base = safeId(`${entity}_${x.so}_${x.ic}`);
        const n = (seen.get(base) || 0) + 1; seen.set(base, n);
        const id = n > 1 ? `${base}_${n}` : base;
        const o = oldMap.get(id);
        return { id, ...x, entity, excluded: !!o?.excluded, excludeNote: o?.excludeNote || '', excludedBy: o?.excludedBy || '', ...(o?.excludedAt ? { excludedAt: o.excludedAt } : {}) };
      });
      const keep = new Set(rows.map((x) => x.id));
      const gone = old.filter((x) => !keep.has(x.id));
      // Khách: ngày đơn đầu tiên + gợi ý mới/cũ theo danh mục khách hàng
      setBusy('Đang đối chiếu khách hàng…');
      const cs = (await getDocs(collection(db, 'customers'))).docs.map((d) => d.data());
      const byCode = new Map(); const byName = new Map();
      cs.forEach((c) => { if (c.code) byCode.set(sq(c.code), c); byName.set(sq(c.name), c); });
      const ecs = new Map((await getDocs(collection(db, 'ecountCust'))).docs.map((d) => [d.id, d.data()]));
      const cust = new Map();
      rows.forEach((x) => {
        const id = custId(entity, x.cc, x.cn);
        const c = cust.get(id) || { entity, cc: x.cc, cn: x.cn, ownerEmail: x.ownerEmail, firstDate: x.d };
        if (x.d < c.firstDate) c.firstDate = x.d;
        cust.set(id, c);
      });
      let ops = [];
      rows.forEach(({ id, ...x }) => ops.push(['set', doc(db, 'ecountOrders', id), { ...x, fileName, importedAt: serverTimestamp(), importedBy: email }]));
      gone.forEach((x) => ops.push(['del', doc(db, 'ecountOrders', x.id)]));
      cust.forEach((c, id) => {
        const e = ecs.get(id);
        const app = byCode.get(sq(c.cc)) || byName.get(sq(c.cn));
        const guess = e?.firstDate && e.firstDate < c.firstDate ? false : app ? (app.customerType === 'Khách mới' ? true : app.customerType ? false : null) : null;
        ops.push(['merge', doc(db, 'ecountCust', id), {
          entity, cc: c.cc, cn: c.cn, ownerEmail: c.ownerEmail || e?.ownerEmail || '',
          firstDate: e?.firstDate && e.firstDate < c.firstDate ? e.firstDate : c.firstDate,
          guess: e?.guess ?? guess, ...(e && 'isNew' in e ? {} : { isNew: null }),
        }]);
      });
      for (let i = 0; i < ops.length; i += 400) {
        const b = writeBatch(db);
        ops.slice(i, i + 400).forEach(([t, ref, data]) => (t === 'del' ? b.delete(ref) : t === 'merge' ? b.set(ref, data, { merge: true }) : b.set(ref, data)));
        await b.commit();
        setBusy(`Đã ghi ${Math.min(i + 400, ops.length)}/${ops.length}…`);
      }
      setDone(`Xong ${entity}: ${rows.length} dòng đơn (${fmtDate(from)} → ${fmtDate(to)}), ${cust.size} khách; xóa ${gone.length} dòng không còn trên Ecount; giữ ${rows.filter((x) => x.excluded).length} dòng đã đánh dấu loại bỏ.`);
      setRes(null);
    } catch (e) { setErr(e.message); }
    setBusy('');
  };

  return (
    <Modal title="Nhập file đơn bán Ecount" onClose={onClose} wide>
      <p className="small">Trên Ecount xuất <b>Chi tiết tình hình đơn bán hàng</b> theo tuần/tháng, mỗi pháp nhân 1 file. Nhập lại cùng khoảng ngày sẽ <b>thay</b> dữ liệu cũ của khoảng đó: đơn đã xóa/sửa trên Ecount được cập nhật, dấu "Loại bỏ" và khách mới/cũ sale đã chọn được giữ.</p>
      <input type="file" accept=".xlsx,.xls" onChange={(e) => e.target.files[0] && load(e.target.files[0])} />
      {err && <div className="error-box" style={{ marginTop: 10 }}>{err}</div>}
      {done && <div className="ok-box" style={{ marginTop: 10 }}>{done}</div>}
      {res && (
        <>
          <div className="filters" style={{ marginTop: 10 }}>
            <span className="small">Pháp nhân:</span>
            <select value={entity} onChange={(e) => setEntity(e.target.value)}><option value="">— chọn —</option>{ENT.map(([k, l]) => <option key={k} value={k}>{k} – {l}</option>)}</select>
            {res.entity && <span className="small">(nhận từ tiêu đề file)</span>}
          </div>
          <div className="stats" style={{ marginTop: 8 }}>
            <Stat label="Số dòng" value={res.rows.length} sub={`${fmtDate(dates[0])} → ${fmtDate(dates[dates.length - 1])}`} />
            <Stat label="Số đơn" value={new Set(res.rows.map((r) => r.so)).size} />
            <Stat label="Số lượng" value={tons(qty) + ' tấn'} tone="green" sub={res.fileQty != null ? (Math.abs(res.fileQty - qty) < 1 ? '✔ Khớp dòng Tổng cộng' : `Tổng cộng trong file: ${fmtNum(res.fileQty, 0)} kg`) : ''} />
          </div>
          {unmatched.length > 0 && <p className="small">Sale chưa khớp nhân viên: <b>{unmatched.join(', ')}</b> — kiểm tra Họ tên nhân viên trong mục Nhân viên.</p>}
        </>
      )}
      {busy && <div className="ok-box" style={{ marginTop: 10 }}>{busy}</div>}
      <div className="form-actions">
        <button type="button" className="btn" onClick={onClose}>Đóng</button>
        {res && <button type="button" className="btn primary" disabled={!!busy} onClick={run}>Nhập {res.rows.length} dòng</button>}
      </div>
    </Modal>
  );
}
