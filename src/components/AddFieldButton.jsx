import { useState } from 'react';
import { arrayUnion, doc, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { slugKey } from '../lib/utils';
import { Field, Modal } from './ui';

export const FIELD_TYPES = [['text', 'Chữ'], ['textarea', 'Đoạn văn'], ['number', 'Số'], ['date', 'Ngày'], ['select', 'Danh sách chọn'], ['checkbox', 'Có/Không']];

// Nút "+ Thêm trường/cột" ngay trong form — chỉ quản trị thấy; lưu vào Cài đặt dùng chung
export default function AddFieldButton({ module, label = '+ Thêm trường', onAdded }) {
  const { isAdmin, config } = useApp();
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState(false);
  const has = (config?.customFields?.[module] || []).length > 0;
  const [f, setF] = useState({ label: '', type: 'text', options: '', required: false });
  const [err, setErr] = useState('');
  if (!isAdmin) return null;

  const save = async () => {
    if (!f.label.trim()) return setErr('Nhập tên trường');
    const field = {
      key: slugKey(f.label), label: f.label.trim(), type: f.type, required: !!f.required,
      options: f.type === 'select' ? f.options.split(',').map((s) => s.trim()).filter(Boolean) : [],
    };
    try {
      await setDoc(doc(db, 'settings', 'config'), { customFields: { [module]: arrayUnion(field) } }, { merge: true });
      onAdded?.(field);
      setF({ label: '', type: 'text', options: '', required: false });
      setOpen(false);
    } catch (e) { setErr(e.message); }
  };

  return (
    <>
      <button type="button" className="btn sm" onClick={() => setOpen(true)}>{label}</button>
      {has && <button type="button" className="btn sm" onClick={() => setEdit(true)}>✎ Sửa / xóa trường</button>}
      {edit && <EditFieldsModal module={module} onClose={() => setEdit(false)} />}
      {open && (
        <Modal title={label.replace('+ ', '')} onClose={() => setOpen(false)}>
          <div className="form-grid">
            <Field label="Tên trường / cột" required full>
              <input autoFocus value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="VD: Lot, Nhà sản xuất, Xuất xứ…" />
            </Field>
            <Field label="Kiểu dữ liệu">
              <select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>
                {FIELD_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </Field>
            <Field label="Bắt buộc nhập">
              <input type="checkbox" checked={f.required} onChange={(e) => setF({ ...f, required: e.target.checked })} />
            </Field>
            {f.type === 'select' && (
              <Field label="Các lựa chọn (cách nhau dấu phẩy)" full>
                <input value={f.options} onChange={(e) => setF({ ...f, options: e.target.value })} />
              </Field>
            )}
          </div>
          <p className="small">Trường mới áp dụng cho tất cả nhân viên. Đặt sai thì bấm <b>✎ Sửa / xóa trường</b> ngay cạnh nút này (hoặc vào Cài đặt).</p>
          {err && <div className="error-box">{err}</div>}
          <div className="form-actions">
            <button type="button" className="btn" onClick={() => setOpen(false)}>Hủy</button>
            <button type="button" className="btn primary" onClick={save}>Thêm</button>
          </div>
        </Modal>
      )}
    </>
  );
}

// Sửa trường đã thêm: đổi tên, kiểu, lựa chọn, bắt buộc, thứ tự, xóa. Dữ liệu đã nhập giữ nguyên (lưu theo mã trường, không theo tên).
export function EditFieldsModal({ module, onClose }) {
  const { config } = useApp();
  const [list, setList] = useState(() => (config?.customFields?.[module] || []).map((x) => ({ ...x, opt: (x.options || []).join(', ') })));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (i, p) => setList(list.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const move = (i, d) => { const j = i + d; if (j < 0 || j >= list.length) return; const a = [...list]; [a[i], a[j]] = [a[j], a[i]]; setList(a); };
  const save = async () => {
    if (list.some((x) => !String(x.label || '').trim())) return setErr('Tên trường không được để trống');
    setBusy(true);
    const out = list.map(({ opt, ...x }) => ({ ...x, label: x.label.trim(), options: x.type === 'select' ? String(opt || '').split(',').map((t) => t.trim()).filter(Boolean) : [] }));
    try { await setDoc(doc(db, 'settings', 'config'), { customFields: { [module]: out } }, { merge: true }); onClose(); } catch (e) { setErr(e.message); setBusy(false); }
  };
  return (
    <Modal title="✎ Sửa / xóa trường đã thêm" onClose={onClose} wide>
      <p className="small">Đổi tên hoặc kiểu không làm mất dữ liệu đã nhập. Xóa trường: dữ liệu cũ vẫn lưu nhưng không hiển thị nữa (thêm lại trường cùng tên không lấy lại được dữ liệu cũ).</p>
      <div className="table-wrap">
        <table className="ct-grid">
          <thead><tr><th>Tên trường</th><th>Kiểu</th><th>Lựa chọn (cách nhau dấu phẩy)</th><th>Bắt buộc</th><th /></tr></thead>
          <tbody>{list.map((f, i) => (
            <tr key={f.key}>
              <td><input value={f.label} onChange={(e) => set(i, { label: e.target.value })} /></td>
              <td><select value={f.type} onChange={(e) => set(i, { type: e.target.value })}>{FIELD_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></td>
              <td>{f.type === 'select' ? <input value={f.opt} onChange={(e) => set(i, { opt: e.target.value })} /> : <span className="small">—</span>}</td>
              <td style={{ textAlign: 'center' }}><input type="checkbox" checked={!!f.required} onChange={(e) => set(i, { required: e.target.checked })} /></td>
              <td className="nowrap">
                <button type="button" className="btn sm" disabled={!i} onClick={() => move(i, -1)}>▲</button>{' '}
                <button type="button" className="btn sm" disabled={i === list.length - 1} onClick={() => move(i, 1)}>▼</button>{' '}
                <button type="button" className="btn sm danger" onClick={() => window.confirm(`Xóa trường "${f.label}"?`) && setList(list.filter((_, j) => j !== i))}>Xóa</button>
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {!list.length && <p className="small">Không còn trường nào — bấm Lưu để xác nhận.</p>}
      {err && <div className="error-box">{err}</div>}
      <div className="form-actions">
        <button type="button" className="btn" onClick={onClose}>Hủy</button>
        <button type="button" className="btn primary" disabled={busy} onClick={save}>Lưu thay đổi</button>
      </div>
    </Modal>
  );
}
