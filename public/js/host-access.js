/* Load host controllers only after the server confirms control permission. */
(function () {
  'use strict';
  const pin = (new URLSearchParams(location.search).get('pin') || '').trim();
  const panel = document.createElement('section');
  panel.id = 'host-access-status';
  panel.setAttribute('role', 'status');
  panel.style.cssText = 'max-width:560px;margin:60px auto;padding:24px;background:white;color:#172554;border-radius:16px;text-align:center';
  const message = document.createElement('p');
  const retry = document.createElement('button');
  retry.className = 'host-access-retry';
  retry.textContent = 'Thử lại';
  retry.hidden = true;
  panel.append(message, retry);
  document.body.appendChild(panel);
  let pending = false;
  function join() {
    location.replace('index.html?pin=' + encodeURIComponent(pin));
  }
  async function check() {
    if (pending) return;
    pending = true;
    message.textContent = 'Đang kiểm tra quyền chủ phòng…';
    retry.hidden = true;
    if (!/^\d{3}-\d{3}$/.test(pin)) {
      message.textContent = 'Mã PIN không hợp lệ.';
      pending = false;
      return;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch('/api/rooms/' + encodeURIComponent(pin), {
        credentials: 'same-origin', signal: controller.signal,
      });
      if (response.status === 401 || response.status === 403) { join(); return; }
      if (response.status === 404) {
        message.textContent = 'Phòng thi không tồn tại hoặc đã hết hạn.';
        return;
      }
      if (!response.ok) throw new Error('Room request failed');
      const data = await response.json();
      if (!data.success || !data.room || typeof data.canControl !== 'boolean') throw new Error('Invalid permission response');
      if (!data.canControl) { join(); return; }
      const script = document.createElement('script');
      script.src = document.querySelector('script[data-host-controller]').dataset.hostController;
      script.onload = () => {
        document.documentElement.classList.remove('host-access-pending');
        panel.remove();
      };
      script.onerror = () => {
        script.remove();
        message.textContent = 'Không tải được giao diện chủ phòng. Vui lòng thử lại.';
        retry.hidden = false;
      };
      document.body.appendChild(script);
    } catch (_) {
      message.textContent = 'Không thể kiểm tra quyền do kết nối gián đoạn. Vui lòng thử lại.';
      retry.hidden = false;
    } finally {
      clearTimeout(timeout);
      pending = false;
    }
  }
  retry.addEventListener('click', check);
  check();
})();
