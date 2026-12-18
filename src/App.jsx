import { useState } from 'react';
import HrFrame from './pages/HrFrame';
import { Navigate, Route, Routes } from 'react-router-dom';
import { sendEmailVerification } from 'firebase/auth';
import { useApp } from './context/AppContext';
import Layout from './components/Layout';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import DailyNotes from './pages/DailyNotes';
import Activities from './pages/Activities';
import Orders from './pages/Orders';
import Quotes from './pages/Quotes';
import Debts from './pages/Debts';
import Tasks from './pages/Tasks';
import Customers from './pages/Customers';
import Products from './pages/Products';
import Staff from './pages/Staff';
import Settings from './pages/Settings';
import SalesAnalysis from './pages/SalesAnalysis';
import PurchaseRequests from './pages/PurchaseRequests';
import Shipments from './pages/Shipments';
import EcountOrders from './pages/EcountOrders';
import Inventory from './pages/Inventory';
import Chat from './pages/Chat';
import Gifts from './pages/Gifts';

export default function App() {
  const { user, allowed, isAdmin, isAccountant, loading, logout, email } = useApp();
  if (loading) return <div className="center">Đang tải…</div>;
  if (!user) return <Login />;
  if (!user.emailVerified) return <VerifyEmail user={user} logout={logout} />;
  if (!allowed)
    return (
      <div className="center">
        <div className="card narrow">
          <h2>Chưa được cấp quyền</h2>
          <p>Tài khoản <b>{email}</b> chưa có trong danh sách nhân viên. Vui lòng báo quản lý thêm email này ở mục <i>Nhân viên</i>.</p>
          <button className="btn" onClick={logout}>Đăng xuất</button>
        </div>
      </div>
    );
  if (isAccountant) {
    // Kế toán chỉ vào được mục Công nợ
    return (
      <Routes>
        <Route element={<Layout />}>
          <Route path="cong-no" element={<Debts />} />
          <Route path="tro-chuyen" element={<Chat />} />
          <Route path="*" element={<Navigate to="/cong-no" />} />
        </Route>
      </Routes>
    );
  }
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="nhat-ky" element={<DailyNotes />} />
        <Route path="hoat-dong" element={<Activities />} />
        <Route path="bao-gia" element={<Quotes />} />
        <Route path="don-hang" element={<Orders />} />
        <Route path="don-chot" element={<EcountOrders />} />
        <Route path="cong-no" element={<Debts />} />
        <Route path="cong-viec" element={<Tasks />} />
        <Route path="qua-tang" element={<Gifts />} />
        <Route path="ns/:page" element={<HrFrame />} />
        <Route path="mua-hang" element={<PurchaseRequests />} />
        <Route path="hang-da-xuat" element={<Shipments />} />
        <Route path="ton-kho" element={<Inventory />} />
        <Route path="tro-chuyen" element={<Chat />} />
        <Route path="khach-hang" element={<Customers />} />
        <Route path="mat-hang" element={<Products />} />
        {isAdmin && <Route path="nhan-vien" element={<Staff />} />}
        {isAdmin && <Route path="cai-dat" element={<Settings />} />}
        {isAdmin && <Route path="phan-tich-ban-hang" element={<SalesAnalysis />} />}
        <Route path="*" element={<Navigate to="/" />} />
      </Route>
    </Routes>
  );
}

function VerifyEmail({ user, logout }) {
  const [msg, setMsg] = useState('');
  return (
    <div className="center">
      <div className="card narrow">
        <h2>Xác nhận email</h2>
        <p>Đã gửi thư xác nhận tới <b>{user.email}</b>. Mở hộp thư (kể cả mục Spam), bấm link xác nhận rồi quay lại bấm nút bên dưới.</p>
        {msg && <div className="ok-box">{msg}</div>}
        <button className="btn primary" onClick={async () => { await user.reload(); await user.getIdToken(true); window.location.reload(); }}>
          Tôi đã xác nhận
        </button>
        <button className="btn" onClick={() => sendEmailVerification(user).then(() => setMsg('Đã gửi lại thư xác nhận.')).catch((e) => setMsg(e.message))}>
          Gửi lại thư
        </button>
        <button className="btn ghost" onClick={logout}>Đăng xuất</button>
      </div>
    </div>
  );
}
