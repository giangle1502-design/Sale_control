import { useEffect, useMemo, useRef, useState } from 'react';
import { collection, doc, getDocs, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useQuery } from '../lib/hooks';
import { scopedQuery } from '../lib/data';
import { fmtDate, norm, num, orderKg, REVENUE_STATUSES, today } from '../lib/utils';

// ============================================================================
// Báo cáo tuần / tháng dùng chung: tự tổng hợp số liệu của 1 sale (hoặc cả công ty) trong kỳ
// + bảng hình để copy gửi Zalo.
// ============================================================================
const money = (v) => Math.round(num(v)).toLocaleString('en-US');
const tons = (kg) => (num(kg) / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 });
const daysLate = (due, ref) => (due && due < ref ? Math.round((Date.parse(ref) - Date.parse(due)) / 864e5) : 0);
const custKey = (x) => (x.customerId ? 'id:' + x.customerId : 'n:' + norm(x.customerName || '').replace(/ /g, ''));
const COMPANY = { VAP: 'VAP', PLA: 'PLA', DAM: 'DAM' };

// owner: email sale; '' = toàn công ty (chỉ quản trị)
export function usePeriodStats(owner, period) {
  const { isAdmin, email } = useApp();
  const me = owner || email;
  const scope = { me, isAdmin, staffFilter: owner, from: period.from, to: period.to };
  const deps = [owner, period.from, period.to];
  const acts = useQuery(() => scopedQuery('activities', scope), deps);
  const ords = useQuery(() => scopedQuery('orders', scope), deps);
  const pays = useQuery(() => scopedQuery('payments', scope), deps);
  const notes = useQuery(() => (owner ? query(collection(db, 'debtNotes'), where('by', '==', owner)) : query(collection(db, 'debtNotes'), where('day', '>=', period.from))), deps);

  // Công nợ theo hóa đơn (lần nhập mới nhất của từng pháp nhân)
  const [batchIds, setBatchIds] = useState(null);
  useEffect(() => onSnapshot(doc(db, 'settings', 'invoiceDebts'), (s) => setBatchIds(Object.values(s.data()?.entities || {}).map((m) => m.batchId).filter(Boolean)), () => setBatchIds([])), []);
  const inv = useQuery(
    () => (batchIds?.length ? query(collection(db, 'invoiceDebts'), where('batchId', 'in', batchIds.slice(0, 10)), ...(owner ? [where('ownerEmail', '==', owner)] : [])) : null),
    [(batchIds || []).join(','), owner]
  );

  // Khách mới chốt đơn: khách có đơn (đã chốt) trong kỳ và chưa từng có đơn đã chốt trước kỳ
  const rev = useMemo(() => ords.data.filter((o) => REVENUE_STATUSES.includes(o.status) && o.date >= period.from && o.date <= period.to), [ords.data, period.from, period.to]);
  const [newCust, setNewCust] = useState(null);
  useEffect(() => {
    let off = false;
    const ids = [...new Set(rev.map((o) => o.customerId).filter(Boolean))];
    if (!ids.length) { setNewCust([]); return undefined; }
    setNewCust(null);
    (async () => {
      const before = new Set();
      for (let i = 0; i < ids.length; i += 30) {
        const s = await getDocs(query(collection(db, 'orders'), where('customerId', 'in', ids.slice(i, i + 30)), ...(owner || !isAdmin ? [where('ownerEmail', '==', me)] : [])));
        s.docs.forEach((d) => { const o = d.data(); if (REVENUE_STATUSES.includes(o.status) && o.date < period.from) before.add(o.customerId); });
      }
      const seen = new Map();
      rev.forEach((o) => { if (o.customerId && !before.has(o.customerId) && !seen.has(o.customerId)) seen.set(o.customerId, o.customerName); });
      if (!off) setNewCust([...seen.values()]);
    })().catch(() => { if (!off) setNewCust([]); });
    return () => { off = true; };
  }, [rev.map((o) => o.id).join(','), owner, period.from]);

  return useMemo(() => {
    const ref = today();
    const inPer = (d) => d >= period.from && d <= period.to;
    const contactSet = new Map();
    acts.data.filter((a) => inPer(a.date || '')).forEach((a) => contactSet.set(custKey(a), a.customerName));
    const dn = notes.data.filter((n) => inPer(n.day || ''));
    dn.forEach((n) => contactSet.set('n:' + norm(n.customerName || '').replace(/ /g, ''), n.customerName));
    // gộp theo tên để khách vừa có hoạt động vừa có ghi nhận công nợ chỉ đếm 1 lần
    const byName = new Set([...contactSet.values()].map((x) => norm(x || '').replace(/ /g, '')));

    const late = { w1: 0, w2: 0, more: 0 };
    const longM = new Map();
    inv.data.forEach((r) => {
      const rem = num(r.remaining); if (rem <= 0) return;
      const d = daysLate(r.dueDate || r.date, ref); if (!d) return;
      if (d <= 7) late.w1 += rem; else if (d <= 14) late.w2 += rem; else {
        late.more += rem;
        const k = (r.entity || '') + '|' + norm(r.customerName || '');
        if (!longM.has(k)) longM.set(k, { entity: r.entity || '', name: r.customerName, owner: r.ownerEmail || '', amount: 0, invoices: 0, maxDays: 0 });
        const x = longM.get(k); x.amount += rem; x.invoices += 1; x.maxDays = Math.max(x.maxDays, d);
      }
    });
    return {
      loading: acts.loading || ords.loading || pays.loading || inv.loading || newCust === null || batchIds === null,
      error: acts.error || ords.error || pays.error || notes.error || inv.error,
      contacts: byName.size, contactTimes: acts.data.filter((a) => inPer(a.date || '')).length + dn.length,
      orders: rev.length, kg: rev.reduce((s, o) => s + orderKg(o), 0),
      newCust: newCust || [],
      collected: pays.data.filter((p) => inPer(p.date || '')).reduce((s, p) => s + num(p.amount), 0),
      late, longList: [...longM.values()].sort((a, b) => b.amount - a.amount),
      debtAsOf: ref,
    };
  }, [acts.data, ords.data, pays.data, notes.data, inv.data, newCust, rev, period.from, period.to, batchIds]);
}

// Số liệu sale tự nhập (để trống = dùng số tự động)
export const MANUAL = [
  ['contacts', 'Tổng số khách đã liên hệ', 'khách'], ['contactTimes', 'Số lượt liên hệ', 'lượt'],
  ['tons', 'Số lượng hàng đã chốt đơn', 'tấn'], ['orders', 'Số đơn đã chốt', 'đơn'],
  ['newCount', 'Số khách mới chốt đơn', 'khách'], ['collected', 'Tổng tiền đã thu nợ', 'đ'],
  ['w1', 'Nợ quá hạn đến 1 tuần', 'đ'], ['w2', 'Nợ quá hạn 2 tuần', 'đ'], ['more', 'Nợ quá hạn hơn 2 tuần', 'đ'],
];
const autoVal = (s, k) => ({ contacts: s.contacts, contactTimes: s.contactTimes, tons: num(s.kg) / 1000, orders: s.orders, newCount: (s.newCust || []).length, collected: s.collected, w1: s.late?.w1, w2: s.late?.w2, more: s.late?.more }[k]);
export const autoOf = autoVal;
const has = (v) => v !== undefined && v !== null && String(v).trim() !== '';
// Gộp số tự động + số tự nhập (m) + khách nợ lâu tự thêm (extra) → số liệu hiển thị
export function mergeStats(s, m = {}, extra = [], newNames = '') {
  const v = (k) => (has(m[k]) ? num(m[k]) : num(autoVal(s, k)));
  const man = Object.fromEntries(MANUAL.map(([k]) => [k, has(m[k])]));
  const names = newNames.trim() ? newNames.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean) : s.newCust || [];
  const ex = (extra || []).filter((r) => r.name && String(r.name).trim()).map((r) => ({ name: r.name, entity: '', owner: '', amount: num(r.amount), invoices: num(r.invoices) || '', maxDays: num(r.days), manual: true }));
  return {
    ...s, contacts: v('contacts'), contactTimes: v('contactTimes'), kg: v('tons') * 1000, orders: v('orders'),
    newCount: v('newCount'), newCust: names, collected: v('collected'), late: { w1: v('w1'), w2: v('w2'), more: v('more') },
    longList: [...(s.longList || []), ...ex], man,
  };
}

// Bản tóm tắt để lưu kèm báo cáo (xem lại sau, không phụ thuộc dữ liệu đổi về sau)
export const statsSnapshot = (s) => ({
  contacts: s.contacts, contactTimes: s.contactTimes, orders: s.orders, kg: s.kg, newCust: s.newCust, newCount: s.newCount ?? (s.newCust || []).length, collected: s.collected,
  late: s.late, longList: (s.longList || []).slice(0, 60), debtAsOf: s.debtAsOf, man: s.man || {},
});

// Bảng báo cáo (dùng làm hình gửi Zalo)
export function ReportCard({ title, who, s, note, showOwner, staffName }) {
  const cell = { border: '1px solid #cfd6e4', padding: '6px 10px' };
  const numCell = { ...cell, textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 600 };
  const lateTotal = num(s.late?.w1) + num(s.late?.w2) + num(s.late?.more);
  const M = ({ k }) => (s.man?.[k] ? <span title="Sale tự nhập" style={{ color: '#8a5a00', fontWeight: 400 }}> ✎</span> : null);
  const nc = s.newCount ?? (s.newCust || []).length;
  return (
    <div style={{ background: '#fff', color: '#1d2433', padding: 18, width: 720, maxWidth: '100%', fontFamily: 'Inter, Arial, sans-serif', fontSize: 14, border: '1px solid #e3e8f0', borderRadius: 8 }}>
      <div style={{ fontSize: 18, fontWeight: 700, color: '#14213d' }}>{title}</div>
      <div style={{ color: '#5b6475', marginBottom: 10 }}>{who}</div>
      <table style={{ borderCollapse: 'collapse', width: '100%' }}>
        <tbody>
          <tr><td style={cell}>Tổng số khách đã liên hệ</td><td style={numCell}>{num(s.contacts).toLocaleString('en-US')} khách<M k="contacts" /> <span style={{ fontWeight: 400, color: '#5b6475' }}>({num(s.contactTimes).toLocaleString('en-US')} lượt)</span></td></tr>
          <tr><td style={cell}>Tổng số lượng hàng đã chốt đơn</td><td style={numCell}>{tons(s.kg)} tấn<M k="tons" /> <span style={{ fontWeight: 400, color: '#5b6475' }}>({num(s.orders)} đơn)</span><M k="orders" /></td></tr>
          <tr><td style={cell}>Số khách mới chốt đơn</td><td style={numCell}>{nc}<M k="newCount" />{(s.newCust || []).length ? <div style={{ fontWeight: 400, fontSize: 12, color: '#5b6475', whiteSpace: 'normal' }}>{s.newCust.join(', ')}</div> : null}</td></tr>
          <tr><td style={cell}>Tổng số tiền đã thu nợ</td><td style={{ ...numCell, color: '#1b7a3a' }}>{money(s.collected)} đ<M k="collected" /></td></tr>
          <tr><td style={{ ...cell, background: '#f4f6fa' }} colSpan={2}><b>Nợ quá hạn chưa thu</b> <span style={{ color: '#5b6475', fontSize: 12 }}>(theo công nợ hóa đơn đến {fmtDate(s.debtAsOf)})</span></td></tr>
          <tr><td style={cell}>· Quá hạn đến 1 tuần (1–7 ngày)</td><td style={numCell}>{money(s.late?.w1)} đ<M k="w1" /></td></tr>
          <tr><td style={cell}>· Quá hạn 2 tuần (8–14 ngày)</td><td style={{ ...numCell, color: '#b26a00' }}>{money(s.late?.w2)} đ<M k="w2" /></td></tr>
          <tr><td style={cell}>· Quá hạn hơn 2 tuần (trên 14 ngày)</td><td style={{ ...numCell, color: '#c62828' }}>{money(s.late?.more)} đ<M k="more" /></td></tr>
          <tr><td style={{ ...cell, fontWeight: 700 }}>Tổng nợ quá hạn</td><td style={{ ...numCell, color: '#c62828' }}>{money(lateTotal)} đ</td></tr>
        </tbody>
      </table>
      <div style={{ fontWeight: 700, margin: '14px 0 6px' }}>Khách hàng nợ lâu &gt; 14 ngày ({(s.longList || []).length})</div>
      {!(s.longList || []).length ? <div style={{ color: '#5b6475' }}>Không có.</div> : (
        <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13 }}>
          <thead><tr style={{ background: '#eef2f8' }}><th style={cell}>#</th><th style={{ ...cell, textAlign: 'left' }}>Khách hàng</th>{showOwner && <th style={cell}>Sale</th>}<th style={cell}>Số HĐ</th><th style={cell}>Quá hạn lâu nhất</th><th style={cell}>Số tiền quá hạn</th></tr></thead>
          <tbody>{s.longList.map((r, i) => (
            <tr key={i}><td style={{ ...cell, textAlign: 'center' }}>{i + 1}</td><td style={cell}>{r.name}{r.entity && <span style={{ color: '#5b6475', fontSize: 12 }}> · {COMPANY[r.entity] || r.entity}</span>}</td>{showOwner && <td style={cell}>{r.owner ? staffName(r.owner) : ''}</td>}<td style={{ ...cell, textAlign: 'center' }}>{r.invoices}{r.manual && <span title="Sale tự thêm" style={{ color: '#8a5a00' }}> ✎</span>}</td><td style={{ ...cell, textAlign: 'center', color: '#c62828' }}>{r.maxDays ? `${r.maxDays} ngày` : ''}</td><td style={numCell}>{money(r.amount)}</td></tr>
          ))}</tbody>
        </table>
      )}
      {Object.values(s.man || {}).some(Boolean) || (s.longList || []).some((r) => r.manual) ? <div style={{ fontSize: 12, color: '#8a5a00', marginTop: 6 }}>✎ = số liệu sale tự nhập</div> : null}
      <div style={{ fontWeight: 700, margin: '14px 0 6px' }}>Ghi chú từ Sale</div>
      <div style={{ whiteSpace: 'pre-wrap', border: '1px solid #e3e8f0', borderRadius: 6, padding: 8, minHeight: 36, background: '#fafbfd' }}>{note || <span style={{ color: '#8a93a6' }}>(chưa có ghi chú)</span>}</div>
    </div>
  );
}

// Nút copy hình (dán thẳng vào Zalo); trình duyệt không cho copy thì tải file PNG
export function CopyImageButton({ target, fileName }) {
  const [msg, setMsg] = useState('');
  const run = async () => {
    setMsg('Đang tạo hình…');
    try {
      const { toBlob } = await import('html-to-image');
      const blob = await toBlob(target.current, { backgroundColor: '#ffffff', pixelRatio: 2 });
      try {
        await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
        setMsg('✓ Đã copy hình — mở Zalo và bấm Ctrl+V để gửi');
      } catch {
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = (fileName || 'BaoCao') + '.png'; a.click();
        setMsg('Trình duyệt không cho copy — đã tải hình về máy, gửi file này qua Zalo');
      }
    } catch (e) { setMsg('Lỗi tạo hình: ' + e.message); }
    setTimeout(() => setMsg(''), 6000);
  };
  return <span><button type="button" className="btn primary" onClick={run}>📷 Copy hình gửi Zalo</button>{msg && <span className="small" style={{ marginLeft: 8 }}>{msg}</span>}</span>;
}

export function useCardRef() { return useRef(null); }
