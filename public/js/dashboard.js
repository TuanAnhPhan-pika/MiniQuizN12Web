  /* ── Colorize title ── */
  document.getElementById('app-title').innerHTML =
    [...'Mini Quiz Classroom'].map(ch =>
      ch === ' ' ? '<span class="space"> </span>' : '<span>' + ch + '</span>'
    ).join('');

  /* ── Dark mode ── */
  (function () {
    const btn = document.getElementById('btn-dark');
    const saved = localStorage.getItem('mqc-dark');
    if (saved === '1') document.body.classList.add('dark');
    buildStars();
    if (btn) {
      btn.addEventListener('click', function () {
        const isDark = document.body.classList.toggle('dark');
        localStorage.setItem('mqc-dark', isDark ? '1' : '0');
      });
    }
    function buildStars() {
      const el = document.getElementById('stars');
      if (!el) return;
      el.innerHTML = '';
      for (let i = 0; i < 60; i++) {
        const s = document.createElement('div');
        s.className = 'star';
        const size = Math.random() * 2.5 + 1;
        s.style.cssText = [
          'width:' + size + 'px',
          'height:' + size + 'px',
          'top:' + (Math.random() * 90) + '%',
          'left:' + (Math.random() * 100) + '%',
          'animation-delay:' + (Math.random() * 3) + 's',
          'animation-duration:' + (Math.random() * 2 + 1.5) + 's',
        ].join(';');
        el.appendChild(s);
      }
    }
  })();

  /* ── PIN mask ── */
  const pinInput = document.getElementById('pin-input');
  if (pinInput) {
    pinInput.addEventListener('input', function () {
      let raw = this.value.replace(/[^0-9]/g, '').slice(0, 6);
      this.value = raw.length > 3 ? raw.slice(0, 3) + '-' + raw.slice(3) : raw;
      document.getElementById('error-msg')?.classList.remove('show');
      pinInput.style.borderColor = '';
    });
    pinInput.addEventListener('keydown', e => { if (e.key === 'Enter') handleJoin(); });
  }

  /* ── Valid rooms & Realtime Server PIN check ── */
  let validatedPin = '';

  async function handleJoin() {
    const pin = pinInput.value.trim();
    if (!/^[0-9]{3}-[0-9]{3}$/.test(pin)) {
      document.getElementById('error-msg').textContent = '❌ Mã phòng sai hoặc không tồn tại';
      document.getElementById('error-msg').classList.add('show');
      pinInput.style.borderColor = '#D32F2F';
      return;
    }

    // 1. Kiểm tra trực tiếp qua Server API để các máy khác nhau đều kết nối được
    let isValid = false;
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(pin)}?check=1`);
      if (res.ok) {
        const data = await res.json();
        if (data.finished || data.room?.status === 'finished') {
          document.getElementById('error-msg').textContent = '❌ Phòng đã kết thúc';
          document.getElementById('error-msg').classList.add('show');
          pinInput.style.borderColor = '#D32F2F';
          return;
        }
        if (data.locked) {
          document.getElementById('error-msg').textContent = '❌ Phòng thi đang khóa, không thể vào';
          document.getElementById('error-msg').classList.add('show');
          pinInput.style.borderColor = '#D32F2F';
          return;
        }
        if (data.full) {
          document.getElementById('error-msg').textContent = '❌ Phòng không còn chỗ trống';
          document.getElementById('error-msg').classList.add('show');
          pinInput.style.borderColor = '#D32F2F';
          return;
        }
        if (data.success && data.room) {
          isValid = true;
          const customRooms = JSON.parse(localStorage.getItem('mqc_custom_rooms') || '{}');
          customRooms[pin] = data.room;
          localStorage.setItem('mqc_custom_rooms', JSON.stringify(customRooms));
        }
      }
    } catch (err) {
      console.warn('Lỗi kết nối server, kiểm tra offline fallback:', err);
    }

    // 2. Fallback offline cho các phòng mẫu mặc định
    if (!isValid) {
      try {
        const customRooms = JSON.parse(localStorage.getItem('mqc_custom_rooms') || '{}');
        const room = customRooms[pin];
        if (room) {
          if (room.status === 'finished') {
            document.getElementById('error-msg').textContent = '❌ Phòng đã kết thúc';
            document.getElementById('error-msg').classList.add('show');
            pinInput.style.borderColor = '#D32F2F';
            return;
          }
          if (room.isLocked) {
            document.getElementById('error-msg').textContent = '❌ Phòng thi đang khóa, không thể vào';
            document.getElementById('error-msg').classList.add('show');
            pinInput.style.borderColor = '#D32F2F';
            return;
          }
          const waitingPlayers = JSON.parse(localStorage.getItem(`mqc_waiting_players_${pin}`) || '[]');
          const cap = Number(room.capacity) || 40;
          if (waitingPlayers.length >= cap) {
            document.getElementById('error-msg').textContent = '❌ Phòng không còn chỗ trống';
            document.getElementById('error-msg').classList.add('show');
            pinInput.style.borderColor = '#D32F2F';
            return;
          }
          isValid = true;
        }
      } catch(e) {}

      if (!isValid) {
        const DEFAULT_ROOMS = new Set(['363-636', '123-456', '000-000', '888-999', '777-888']);
        if (DEFAULT_ROOMS.has(pin)) {
          isValid = true;
        }
      }
    }

    if (!isValid) {
      document.getElementById('error-msg').textContent = '❌ Mã phòng sai hoặc không tồn tại';
      document.getElementById('error-msg').classList.add('show');
      pinInput.style.borderColor = '#D32F2F';
      return;
    }

    validatedPin = pin;
    document.getElementById('dash-view-main').style.display = 'none';
    document.getElementById('step-nick').style.display = 'flex';
    buildAvatarGrid();
    const nickInput = document.getElementById('nickname-input');
    if (nickInput) {
      const userLabel = document.getElementById('user-chip-label')?.textContent || '';
      const match = userLabel.match(/^([^(]+)/);
      if (match) nickInput.value = match[1].trim();
    }
    nickInput?.focus();
  }

  /* ── Quay lại lưới Dashboard từ màn hình chọn Avatar ── */
  function backToDashboardGrid() {
    document.getElementById('step-nick').style.display = 'none';
    document.getElementById('dash-view-main').style.display = 'grid';
    document.getElementById('pin-input').focus();
  }

  /* ── Avatar grid ── */
  const AVATARS = [
    '01','02','03','04','06','08','09','10','11','13','14','15',
    '17','18','19','20','21','22','23','24','26','27','28','29',
    '30','31','32','33','34','36','37','38','39','40','41','42'
  ];
  let selectedAvatar = AVATARS[0];

  function buildAvatarGrid() {
    const grid = document.getElementById('avatar-grid');
    grid.innerHTML = '';
    AVATARS.forEach(id => {
      const btn = document.createElement('button');
      btn.className = 'av-btn' + (id === selectedAvatar ? ' selected' : '');
      btn.dataset.id = id;
      const img = document.createElement('img');
      img.src = 'characters/' + id + '.png';
      img.alt = id;
      img.loading = 'lazy';
      btn.appendChild(img);
      btn.addEventListener('click', () => selectAvatar(id));
      grid.appendChild(btn);
    });
  }

  function selectAvatar(id) {
    selectedAvatar = id;
    const prev = document.getElementById('avatar-preview');
    prev.classList.remove('pop');
    void prev.offsetWidth;
    prev.classList.add('pop');
    prev.src = 'characters/' + id + '.png';
    document.querySelectorAll('.av-btn').forEach(b =>
      b.classList.toggle('selected', b.dataset.id === id)
    );
  }

  function handleEnter() {
    const nick = document.getElementById('nickname-input').value.trim();
    if (!nick) {
      document.getElementById('error-nick').classList.add('show');
      return;
    }
    const url = 'waiting-room-for-guests.html?pin=' + validatedPin
      + '&nick=' + encodeURIComponent(nick)
      + '&av=' + selectedAvatar;
    window.location.href = url;
  }

  document.getElementById('nickname-input')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') handleEnter();
  });
  document.getElementById('nickname-input')?.addEventListener('input', () => {
    document.getElementById('error-nick').classList.remove('show');
  });

  /* ── Action Handlers ── */
  function handleCreateExam() {
    window.location.href = 'create-exam.html';
  }

  function handleCreateRoom() {
    window.location.href = 'create-room.html';
  }

  let currentAuthUsername = '';

  /* ── Auth: gate trang, hiển thị user, đăng xuất, đổi tên/mật khẩu ── */
  (async function checkAuth() {
    try {
      const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
      if (!res.ok) { window.location.href = 'index.html?needLogin=1'; return; }
      const data = await res.json();
      if (!data.authenticated) { window.location.href = 'index.html?needLogin=1'; return; }
      if (data.token && window.MQC_Auth) {
        window.MQC_Auth.setToken(data.token);
      }
      const u = data.user || data;
      const dName = u.displayName || u.username || 'Thầy Cô';
      const uName = u.username || '';
      currentAuthUsername = uName;
      document.getElementById('user-chip-label').textContent = uName ? `${dName} (${uName})` : dName;
    } catch (err) {
      window.location.href = 'index.html?needLogin=1';
      return;
    }

    try {
      loadUserHistory();
      loadHostedRoomsHistory();

      // Tự động nhận mã PIN nếu mở từ quét QR
      const urlParams = new URLSearchParams(window.location.search);
      const pinParam = urlParams.get('pin');
      if (pinParam) {
        const pinEl = document.getElementById('pin-input');
        if (pinEl) {
          let raw = pinParam.replace(/[^0-9]/g, '').slice(0, 6);
          pinEl.value = raw.length > 3 ? raw.slice(0, 3) + '-' + raw.slice(3) : raw;
          handleJoin();
        }
      }
    } catch (err) {
      console.warn('Lỗi khởi tạo dữ liệu dashboard:', err);
    }
  })();

  /* ── Lịch sử thi đấu của User trong Dashboard ── */
  let userHistoryData = [];

  function historyTimestamp(item) {
    for (const value of [item.finishedAt, item.createdAt]) {
      if (value === undefined || value === null || value === '') continue;
      const timestamp = Number(value) || Date.parse(value);
      if (Number.isFinite(timestamp) && timestamp > 0) return timestamp;
    }
    // Dữ liệu cũ có thể chỉ lưu giờ/ngày theo định dạng Việt Nam.
    const formatted = String(item.formattedTime || '');
    const date = formatted.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    const time = formatted.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (date) {
      const timestamp = new Date(Number(date[3]), Number(date[2]) - 1, Number(date[1]),
        time ? Number(time[1]) : 0, time ? Number(time[2]) : 0, time ? Number(time[3] || 0) : 0).getTime();
      if (Number.isFinite(timestamp)) return timestamp;
    }
    return 0;
  }

  function newestHistoryFirst(list) {
    return (Array.isArray(list) ? [...list] : []).sort((a, b) => historyTimestamp(b) - historyTimestamp(a));
  }

  async function loadUserHistory() {
    try {
      const res = await fetch('/api/history', { credentials: 'same-origin' });
      if (!res.ok) return;
      const data = await res.json();
      userHistoryData = newestHistoryFirst(data.history);
      renderHistoryList(userHistoryData);
    } catch (e) {
      console.warn('Lỗi tải lịch sử:', e);
    }
  }

  function renderHistoryList(list) {
    const countEl = document.getElementById('hist-count');
    const listEl = document.getElementById('hist-list');
    if (!listEl) return;
    countEl.textContent = list.length;

    if (!list || list.length === 0) {
      listEl.innerHTML = '<div class="history-empty">Bạn chưa làm bài thi nào</div>';
      return;
    }

    const rankIcons = ['🥇', '🥈', '🥉'];
    listEl.innerHTML = list.map((item, idx) => {
      const rankNum = Number(item.rank) || 1;
      const rankIcon = rankIcons[rankNum - 1] || ('#' + rankNum);
      const titleStr = item.roomTitle || item.examTitle || ('Đề thi PIN: ' + item.pin);
      
      let timeStr = item.formattedTime || '';
      if (!timeStr && (item.finishedAt || item.createdAt)) {
        try {
          const d = new Date(Number(item.finishedAt || item.createdAt));
          if (!isNaN(d.getTime())) {
            timeStr = d.toLocaleDateString('vi-VN', {
              day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
            });
          }
        } catch(e) {}
      }
      if (!timeStr) timeStr = 'Gần đây';

      const correctCount = item.correctCount !== undefined ? item.correctCount : 0;
      const totalQuestions = item.totalQuestions !== undefined ? item.totalQuestions : 0;

      return `
        <div class="history-item" onclick="openHistoryDetails(${idx})" title="Bấm để xem chi tiết bài làm: ${escapeHtml(titleStr)}">
          <div class="history-item-top">
            <span class="history-title-text" title="${escapeHtml(titleStr)}">${escapeHtml(titleStr)}</span>
            <span class="history-rank">${rankIcon}</span>
          </div>
          <div class="history-item-bottom">
            <span>${timeStr}</span>
            <span class="history-score">${item.score}đ (${correctCount}/${totalQuestions})</span>
          </div>
        </div>
      `;
    }).join('');
  }

  function openHistoryDetails(idx) {
    const item = userHistoryData[idx];
    if (!item) return;

    const titleStr = item.roomTitle || item.examTitle || ('Đề thi PIN: ' + item.pin);
    const maxScore = item.maxScore || (item.totalQuestions * 100) || item.score || 100;
    const accuracyPct = item.accuracyPct !== undefined ? item.accuracyPct : (item.ratioPct !== undefined ? item.ratioPct : (item.totalQuestions > 0 ? Math.round((item.correctCount / item.totalQuestions) * 100) : 0));
    const rank = item.rank || 1;
    const totalPlayers = item.totalPlayers || 1;

    document.getElementById('hist-modal-title').textContent = `Chi tiết bài làm: ${titleStr}`;
    document.getElementById('hist-modal-meta').innerHTML = `
      <span>Điểm: <strong>${item.score}/${maxScore}</strong></span> • 
      <span>Đúng: <strong>${item.correctCount}/${item.totalQuestions}</strong> câu (${accuracyPct}%)</span> • 
      <span>Xếp hạng: <strong>#${rank}/${totalPlayers}</strong></span>
    `;

    const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
    const detailsContainer = document.getElementById('hist-details-list');
    const details = item.details || item.answersDetail || [];

    if (!details || details.length === 0) {
      detailsContainer.innerHTML = '<div class="history-empty">Bài làm này không có dữ liệu câu hỏi chi tiết.</div>';
    } else {
      detailsContainer.innerHTML = details.map((q, qIdx) => {
        const isCorrect = !!q.isCorrect;
        const earned = Math.round(q.earned || q.scoreAwarded || 0);
        const userChoices = Array.isArray(q.userChoices) && q.userChoices.length > 0
          ? q.userChoices.map(Number)
          : (typeof q.userChoice === 'number' && q.userChoice >= 0 ? [q.userChoice] : []);
        const correctChoices = Array.isArray(q.correctChoices) && q.correctChoices.length > 0
          ? q.correctChoices.map(Number)
          : (typeof q.correctChoice === 'number' && q.correctChoice >= 0 ? [q.correctChoice] : []);
        const isMulti = Boolean(q.questionType === 'multiple' || correctChoices.length > 1);

        const badge = isCorrect 
          ? `<span class="detail-badge badge-corr">✓ Đúng (+${earned}đ)</span>`
          : (userChoices.length === 0
              ? `<span class="detail-badge badge-wrg">⏰ Hết giờ (0đ)</span>`
              : `<span class="detail-badge badge-wrg">✗ Sai (0đ)</span>`);

        const qTitle = q.questionText || q.text || `Câu ${qIdx + 1}`;
        const multiTag = isMulti ? ' <span style="display:inline-block;margin-left:6px;padding:1px 6px;font-size:0.72rem;font-weight:700;border-radius:6px;background:#EDE7F6;color:#5E35B1;">Nhiều đáp án</span>' : '';
        const choices = Array.isArray(q.choices) ? q.choices : [];

        let choicesHtml = '';
        if (choices.length > 0) {
          choicesHtml = choices.map((c, cIdx) => {
            const isUserPick = userChoices.includes(cIdx);
            const isCorrChoice = correctChoices.includes(cIdx);
            let pickClass = '';
            if (isUserPick && isCorrChoice) pickClass = 'user-pick is-correct';
            else if (isUserPick) pickClass = 'user-pick';
            else if (isCorrChoice) pickClass = 'is-correct';

            let icon = '';
            if (isUserPick && isCorrChoice) icon = ' (Lựa chọn của bạn ✓)';
            else if (isUserPick) icon = ' (Lựa chọn của bạn ✗)';
            else if (isCorrChoice) icon = ' (Đáp án đúng ✓)';

            return `<div class="detail-choice-row ${pickClass}">
              <strong>${letters[cIdx] || (cIdx+1)}.</strong> ${escapeHtml(c)} <span style="font-size:0.75rem; margin-left:auto;">${icon}</span>
            </div>`;
          }).join('');
        } else {
          const userChoiceText = userChoices.length > 0
            ? `Lựa chọn của bạn: Đáp án ${userChoices.map(i => letters[i] || (i + 1)).join(', ')}`
            : 'Không trả lời (Hết giờ)';
          choicesHtml = `<div class="detail-choice-row ${isCorrect ? 'is-correct' : 'user-pick'}">${userChoiceText}</div>`;
        }

        return `
          <div class="detail-q-card ${isCorrect ? 'q-correct' : 'q-wrong'}">
            <div class="detail-q-header">
              <span class="detail-q-title"><strong>Câu ${qIdx + 1}:</strong> ${escapeHtml(qTitle)}${multiTag}</span>
              ${badge}
            </div>
            <div class="detail-choices">
              ${choicesHtml}
            </div>
          </div>
        `;
      }).join('');
    }

    document.getElementById('history-modal').classList.add('show');
  }

  function closeHistoryDetails() {
    document.getElementById('history-modal').classList.remove('show');
  }

  /* ── Lịch sử 20 phòng thi đã tổ chức gần nhất của User trong Dashboard ── */
  let hostedRoomsData = [];
  let activeHostedRoomItem = null;

  async function loadHostedRoomsHistory() {
    try {
      const res = await fetch('/api/history/hosted', { credentials: 'same-origin' });
      if (res.ok) {
        const data = await res.json();
        hostedRoomsData = newestHistoryFirst(data.hostedRooms || data.rooms);
        renderHostedRoomsList(hostedRoomsData);
      }
    } catch (e) {
      console.warn('Lỗi tải lịch sử phòng tổ chức:', e);
    }
  }

  function renderHostedRoomsList(list) {
    const countEl = document.getElementById('hosted-count');
    const listEl = document.getElementById('hosted-list');
    if (!listEl) return;
    if (countEl) countEl.textContent = list ? list.length : 0;

    if (!list || list.length === 0) {
      listEl.innerHTML = '<div class="history-empty">Chưa có phòng thi nào</div>';
      return;
    }

    listEl.innerHTML = list.map((item, idx) => {
      const titleStr = item.roomTitle || ('Phòng thi PIN: ' + item.pin);
      const timeStr = item.formattedTime || new Date(item.finishedAt || item.createdAt).toLocaleDateString('vi-VN', {
        day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
      });
      const stats = item.stats || {};
      const candStr = (stats.totalCandidates != null ? stats.totalCandidates : 0) + ' thí sinh';
      const avgScoreStr = stats.avgScore != null ? ` • TB: ${stats.avgScore}đ` : '';

      return `
        <div class="history-item hosted-room-item" onclick="openHostedStatsModal(${idx})" title="Bấm để xem báo cáo thống kê: ${escapeHtml(titleStr)}">
          <div class="history-item-top">
            <span class="history-title-text" title="${escapeHtml(titleStr)}">${escapeHtml(titleStr)}</span>
            <span class="hosted-pin-pill">${item.pin}</span>
          </div>
          <div class="history-item-bottom">
            <span>${timeStr}</span>
            <span class="history-score">${candStr}${avgScoreStr}</span>
          </div>
        </div>
      `;
    }).join('');
  }

  function openHostedStatsModal(idx) {
    const item = hostedRoomsData[idx];
    if (!item) return;
    activeHostedRoomItem = item;

    if (window.AiWeaknessUI) {
      window.AiWeaknessUI.reset(
        document.getElementById('dash-ai-weakness-body'),
        document.getElementById('btn-dash-ai-weakness')
      );
    }

    const stats = item.stats || {};
    const titleStr = item.roomTitle || ('Phòng thi PIN: ' + item.pin);
    const titleEl = document.getElementById('d-modal-title');
    const metaEl = document.getElementById('d-modal-meta');
    if (titleEl) titleEl.textContent = `Báo Cáo Thống Kê: ${titleStr}`;
    if (metaEl) metaEl.textContent = `Mã PIN: ${item.pin} • Thời gian: ${item.formattedTime || new Date(item.finishedAt || item.createdAt).toLocaleString('vi-VN')}`;

    // 1. 3 Thẻ số liệu tổng quan
    const candEl = document.getElementById('d-stat-candidates');
    const avgEl = document.getElementById('d-stat-avg-score');
    const maxEl = document.getElementById('d-stat-max-score');
    if (candEl) candEl.textContent = `${stats.totalCandidates || 0} / ${stats.capacity || 40}`;
    if (avgEl) avgEl.textContent = String(stats.avgScore || 0);
    if (maxEl) maxEl.textContent = String(stats.maxScore || 0);

    // 2. Bảng 1: Thống kê tỷ lệ theo từng câu hỏi
    const qTbody = document.getElementById('d-questions-tbody');
    const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
    if (qTbody) {
      if (!stats.questionsStats || stats.questionsStats.length === 0) {
        qTbody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:12px; color:var(--gray-text);">Không có dữ liệu câu hỏi chi tiết</td></tr>';
      } else {
        qTbody.innerHTML = stats.questionsStats.map(q => {
          let ratioClass = 'ratio-low';
          if (q.ratioPct >= 70) ratioClass = 'ratio-high';
          else if (q.ratioPct >= 50) ratioClass = 'ratio-mid';

          return `
            <tr>
              <td><strong>Câu ${q.qIdx}:</strong> ${escapeHtml(q.text)}</td>
              <td><span class="correct-ans-tag" style="background:#e0f2fe; color:#0369a1; padding:2px 8px; border-radius:6px; font-weight:700;">${escapeHtml(q.correctText || ('Lựa chọn ' + (LETTERS[q.correctIndex] || (q.correctIndex + 1))))}</span></td>
              <td style="text-align: center; font-weight: 800;">${q.correctCount} / ${q.totalCount}</td>
              <td style="text-align: center;"><span class="ratio-pill ${ratioClass}" style="font-weight:800; padding:2px 8px; border-radius:10px;">${q.ratioPct}%</span></td>
            </tr>
          `;
        }).join('');
      }
    }

    // 3. Bảng 2: Ma trận kết quả chi tiết từng thí sinh
    const sortedCandidates = [...(stats.candidatesMatrix || [])].sort((a, b) => {
      return (b.ratioPct - a.ratioPct) || (b.score - a.score);
    });

    const numQuestions = (stats.questionsStats || []).length;
    const matrixTable = document.getElementById('d-matrix-table');
    if (matrixTable) {
      if (numQuestions > 4) {
        matrixTable.classList.add('has-horizontal-scroll');
      } else {
        matrixTable.classList.remove('has-horizontal-scroll');
      }
    }

    const theadTr = document.getElementById('d-matrix-thead-tr');
    if (theadTr) {
      const qHeaderCols = (stats.questionsStats || []).map(q => `<th class="matrix-q-col" style="text-align:center; min-width:60px;">Câu ${q.qIdx}</th>`).join('');
      theadTr.innerHTML = `
        <th class="sticky-col-player">Người chơi</th>
        ${qHeaderCols}
        <th class="sticky-col-score">Số điểm đạt được</th>
        <th class="sticky-col-ratio">Tỉ lệ (%)</th>
      `;
    }

    const matrixTbody = document.getElementById('d-matrix-tbody');
    if (matrixTbody) {
      if (sortedCandidates.length === 0) {
        matrixTbody.innerHTML = `<tr><td colspan="${numQuestions + 3}" style="text-align:center; padding:16px; color:var(--gray-text);">Chưa có thí sinh nào tham gia nộp bài</td></tr>`;
      } else {
        matrixTbody.innerHTML = sortedCandidates.map(cand => {
          const dotsCols = (cand.answersMap || []).map(isCorr => `
            <td class="matrix-q-col" style="text-align:center;">
              <span class="matrix-dot ${isCorr ? 'dot-correct' : 'dot-wrong'}" style="display:inline-block; font-size:1rem;" title="${isCorr ? 'Đúng' : 'Sai / Bỏ qua'}">
                ${isCorr ? '🟢' : '🔴'}
              </span>
            </td>
          `).join('');

          return `
            <tr>
              <td class="sticky-col-player">
                <div class="matrix-player-cell" style="display:flex; align-items:center; gap:8px;">
                  <img class="matrix-player-av" src="characters/${cand.av || '01'}.png" alt="" style="width:28px; height:28px; border-radius:50%;" />
                  <span style="font-weight:700;">${escapeHtml(cand.nick)}</span>
                </div>
              </td>
              ${dotsCols}
              <td class="sticky-col-score" style="font-weight:800; color:#0284c7;">
                <span class="matrix-score-val">${Math.round(cand.score || 0)} điểm</span>
              </td>
              <td class="sticky-col-ratio" style="font-weight:800; text-align:center;">
                <span class="matrix-ratio-val">${cand.ratioPct}%</span>
              </td>
            </tr>
          `;
        }).join('');
      }
    }

    const modal = document.getElementById('hosted-stats-modal');
    if (modal) modal.classList.add('show');
  }

  function closeHostedStatsModal() {
    activeHostedRoomItem = null;
    const modal = document.getElementById('hosted-stats-modal');
    if (modal) modal.classList.remove('show');
  }

  function handleAnalyzeDashboardWeakness() {
    if (!window.AiWeaknessUI || !activeHostedRoomItem) return;
    window.AiWeaknessUI.analyze({
      containerEl: document.getElementById('dash-ai-weakness-body'),
      btnEl: document.getElementById('btn-dash-ai-weakness'),
      sessionId: activeHostedRoomItem.id || '',
      pin: activeHostedRoomItem.pin || '',
      roomTitle: activeHostedRoomItem.roomTitle || ('Phòng thi PIN: ' + (activeHostedRoomItem.pin || '')),
      stats: activeHostedRoomItem.stats || null,
    });
  }

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  async function handleLogout(e) {
    if (e) e.preventDefault();
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
      if (!response.ok) throw new Error('Logout not confirmed');
    } catch (error) {
      let message = document.getElementById('logout-error');
      if (!message) {
        message = document.createElement('div');
        message.id = 'logout-error';
        message.className = 'error-msg show';
        message.setAttribute('role', 'alert');
        document.querySelector('.btn-logout').after(message);
      }
      message.textContent = 'Chưa thể đăng xuất. Vui lòng kiểm tra kết nối và thử lại.';
      return;
    }
    if (window.MQC_Auth) {
      window.MQC_Auth.clearToken(currentAuthUsername);
    }
    if (window.MQC_Storage && currentAuthUsername) {
      window.MQC_Storage.clearUser(currentAuthUsername);
    }
    window.location.href = 'index.html?needLogin=1';
  }

  function openSettingsModal() {
    document.getElementById('settings-modal').classList.add('show');
    document.getElementById('settings-msg').classList.remove('show');
    document.getElementById('settings-current-pass').value = '';
    document.getElementById('settings-name').value = '';
    document.getElementById('settings-new-pass').value = '';
    document.getElementById('settings-confirm-pass').value = '';
  }
  function closeSettingsModal() {
    document.getElementById('settings-modal').classList.remove('show');
  }

  async function handleSaveSettings() {
    const currentPassword = document.getElementById('settings-current-pass').value;
    const newDisplayName = document.getElementById('settings-name').value.trim();
    const newPassword = document.getElementById('settings-new-pass').value;
    const confirmNewPassword = document.getElementById('settings-confirm-pass').value;
    const msg = document.getElementById('settings-msg');
    msg.classList.remove('show', 'warning');

    if (newPassword && (newPassword.trim().length < 6 || newPassword.length > 128)) {
      msg.textContent = '❌ Mật khẩu mới phải dài 6-128 ký tự và không được chỉ gồm khoảng trắng.';
      msg.classList.add('show');
      return;
    }

    if (newPassword && newPassword !== confirmNewPassword) {
      msg.textContent = '❌ Xác nhận mật khẩu mới không khớp';
      msg.classList.add('show');
      return;
    }
    try {
      const res = await fetch('/api/auth/change-profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ currentPassword, newDisplayName, newPassword, confirmNewPassword }),
      });
      const data = await res.json();
      if (data.success) {
        document.getElementById('user-chip-label').textContent = data.displayName + ' (' + data.username + ')';
        closeSettingsModal();
      } else {
        msg.textContent = (res.status === 429 ? '⚠️ ' : '❌ ') + (data.message || 'Cập nhật thất bại');
        msg.classList.toggle('warning', res.status === 429);
        msg.classList.add('show');
      }
    } catch (err) {
      msg.textContent = '❌ Không thể kết nối tới máy chủ.';
      msg.classList.add('show');
    }
  }
