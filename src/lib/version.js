import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

// Phát hiện bản app mới (sau mỗi lần cập nhật trên Vercel): máy đang mở app lâu vẫn chạy bản cũ.
// Kiểm tra mỗi 3 phút và khi quay lại tab; có bản mới thì hiện thanh nhắc,
// và tự tải lại khi người dùng chuyển sang trang khác (không làm mất nội dung đang gõ dở).
const current = () => [...document.scripts].map((s) => s.src).find((s) => /\/assets\/index-[^/]+\.js/.test(s))?.match(/index-[^/]+\.js/)?.[0] || '';

export function useNewVersion() {
  const [fresh, setFresh] = useState(false);
  const mine = useRef(current());
  const loc = useLocation();
  const first = useRef(true);
  useEffect(() => {
    if (!mine.current) return undefined; // chạy thử trên máy (dev) thì bỏ qua
    const check = async () => {
      try {
        const html = await fetch('/?_v=' + Date.now(), { cache: 'no-store' }).then((r) => r.text());
        const now = html.match(/index-[^"'/]+\.js/)?.[0];
        if (now && now !== mine.current) setFresh(true);
      } catch { /* mất mạng: bỏ qua */ }
    };
    check();
    const t = setInterval(check, 3 * 60 * 1000);
    const vis = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis); };
  }, []);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (fresh) window.location.reload();
  }, [loc.pathname]);
  return fresh;
}
