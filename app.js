/**
 * 피블 (pebbl) Application Controller
 */
(function () {
  'use strict';

  const LOCAL_CACHE_KEY = 'joonmoney_cache_v4';
  const AUTOPAY_PREF_KEY = 'joonmoney_include_autopay_v4';
  const PAYDAY_CHECK_PREFIX = 'joonmoney_payday_checks_';
  const DONUT_COLORS = ['#385E58', '#3B5F7A', '#8F602B', '#4F7762', '#6B7280', '#27272A'];

  let appData = null;
  let loadedOlderMonths = {};
  let allOlderLoaded = false;
  let extraExpenses = [];

  let selectedMonth = '';
  let selectedCalendarDate = '';
  let activeSubView = 'list';
  let catFilter = 'ALL';
  let payFilter = 'ALL';
  let searchQuery = '';
  let highlightedEtfIdx = -1;
  let smsDraftItems = [];
  let toastTimer = null;
  let pendingConfirmCallback = null;
  let currentFinancialState = 'steady';
  let charModalDraft = null;

  let includeAutoPay = (function () {
    try {
      const v = localStorage.getItem(AUTOPAY_PREF_KEY);
      return v === null ? true : v === 'true';
    } catch (e) {
      return true;
    }
  })();

  /* ---------------- Utilities ---------------- */

  function fmtWon(n) { return Math.round(Number(n || 0)).toLocaleString('ko-KR') + '원'; }

  function fmtCompactWon(n) {
    const v = Math.round(Number(n || 0));
    if (Math.abs(v) >= 10000) {
      const man = v / 10000;
      return (man % 1 === 0 ? man.toFixed(0) : man.toFixed(1)) + '만';
    }
    return v.toLocaleString('ko-KR');
  }

  function fmtSignedWon(n) {
    const v = Math.round(Number(n || 0));
    return (v > 0 ? '+' : '') + v.toLocaleString('ko-KR') + '원';
  }

  function fmtPct(dec) {
    const v = Number(dec || 0) * 100;
    return (v > 0 ? '+' : '') + v.toFixed(2) + '%';
  }

  function parseDigits(str) {
    const num = parseInt(String(str || '').replace(/[^\d-]/g, ''), 10);
    return isFinite(num) ? num : 0;
  }

  function formatCommaInput(el) {
    const raw = String(el.value || '').replace(/[^\d]/g, '');
    el.value = raw ? Number(raw).toLocaleString('ko-KR') : '';
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function formatKoreanDateHeader(dateStr) {
    if (!dateStr || dateStr.length < 10) return '날짜 미상';
    const p = dateStr.split('-');
    const d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    const days = ['일', '월', '화', '수', '목', '금', '토'];
    return Number(p[1]) + '월 ' + Number(p[2]) + '일 (' + days[d.getDay()] + ')';
  }

  /* ---------------- Theme (System prefers-color-scheme) ---------------- */

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    if (window.PebblCharacter) {
      const vp = document.getElementById('characterViewport');
      if (vp) PebblCharacter.render(vp, currentFinancialState, { size: 128 });
      const modalPv = document.getElementById('charModalPreview');
      if (modalPv && charModalDraft) PebblCharacter.render(modalPv, 'steady', { size: 112, config: charModalDraft });
    }
  }

  function initTheme() {
    if (!window.matchMedia) {
      applyTheme('light');
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    applyTheme(mq.matches ? 'dark' : 'light');
    const onChange = function (e) { applyTheme(e.matches ? 'dark' : 'light'); };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }

  /* ---------------- UI Chrome Helpers ---------------- */

  function setSyncState(state, message) {
    const chip = document.getElementById('syncChip');
    const txt = document.getElementById('syncText');
    const btn = document.getElementById('refreshBtn');
    chip.classList.remove('syncing', 'error', 'demo');
    btn.classList.remove('spinning');
    if (state === 'syncing') { chip.classList.add('syncing'); btn.classList.add('spinning'); }
    else if (state === 'error') chip.classList.add('error');
    else if (state === 'demo') chip.classList.add('demo');
    txt.textContent = message;
  }

  function showToast(msg, isError) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.toggle('error', !!isError);
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }

  function syncBodyScrollLock() {
    const hasOpen = document.querySelector('.modal-backdrop.open, .dialog-backdrop.open');
    document.body.style.overflow = hasOpen ? 'hidden' : '';
  }

  function openModal(id) {
    document.getElementById(id).classList.add('open');
    syncBodyScrollLock();
  }

  function closeModal(id) {
    document.getElementById(id).classList.remove('open');
    syncBodyScrollLock();
  }

  function openConfirm(title, message, okLabel, onOk) {
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMessage').textContent = message;
    document.getElementById('confirmOkBtn').textContent = okLabel || '확인';
    pendingConfirmCallback = onOk;
    document.getElementById('confirmDialog').classList.add('open');
    syncBodyScrollLock();
  }

  function closeConfirm() {
    document.getElementById('confirmDialog').classList.remove('open');
    pendingConfirmCallback = null;
    syncBodyScrollLock();
  }

  function switchTab(tabName) {
    document.querySelectorAll('.tab-panel').forEach(function (p) {
      p.classList.toggle('active', p.id === 'tab-' + tabName);
    });
    document.querySelectorAll('.nav-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-tab') === tabName);
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function switchSubView(subName) {
    activeSubView = subName;
    document.querySelectorAll('#ledgerSubTabs .sub-tab-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-sub') === subName);
    });
    document.querySelectorAll('.sub-view').forEach(function (v) {
      v.classList.toggle('active', v.id === 'sub-' + subName);
    });
    if (appData) renderLedgerTab(appData);
  }

  function saveLocalCache(data) {
    if (data && data.isDemo) return;
    try { localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(data)); } catch (e) {}
  }

  function readLocalCache() {
    try {
      const raw = localStorage.getItem(LOCAL_CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function ensureSelectOption(sel, value) {
    if (!value) return;
    const exists = Array.prototype.some.call(sel.options, function (o) { return o.value === value; });
    if (!exists) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = value;
      sel.appendChild(opt);
    }
  }

  /* ---------------- Data Loading ---------------- */

  function updateConnectionBanner() {
    const mode = JoonAPI.getTransportMode();
    document.getElementById('connectBanner').style.display = mode === 'demo' ? 'flex' : 'none';
  }

  function loadData(forceRefresh) {
    updateConnectionBanner();
    const mode = JoonAPI.getTransportMode();
    setSyncState('syncing', mode === 'demo' ? '체험 로딩' : (forceRefresh ? '새로고침 중' : '동기화 중'));

    JoonAPI.invoke('getDashboardData', [!!forceRefresh]).then(function (data) {
      appData = data;
      extraExpenses = [];
      loadedOlderMonths = {};
      allOlderLoaded = false;
      if (!selectedMonth) selectedMonth = data.expenses.monthSummary.month;
      saveLocalCache(data);
      renderAll(data);
      const hhmm = (data.updatedAt || '').slice(11, 16);
      if (mode === 'demo') setSyncState('demo', '체험 모드');
      else setSyncState('idle', (data.fromCache ? '캐시 ' : '시트 ') + hhmm);
      if (forceRefresh) showToast('최신 데이터로 갱신되었습니다.');
    }).catch(function (err) {
      setSyncState('error', err.code === 'PIN_REQUIRED' || err.code === 'INVALID_PIN' ? 'PIN 필요' : '연결 오류');
      showToast(err.message || '불러오기 실패', true);
      if (err.code === 'PIN_REQUIRED' || err.code === 'INVALID_PIN') {
        openConnectModal();
      }
    });
  }

  /* ---------------- Render All ---------------- */

  function renderAll(data) {
    if (!selectedMonth && data.expenses && data.expenses.monthSummary) {
      selectedMonth = data.expenses.monthSummary.month;
    }
    document.getElementById('autopayToggle').checked = includeAutoPay;
    renderCompanionStage(data);
    renderHome(data);
    renderCardPerformance(data);
    renderLedgerTab(data);
    renderIsaTab(data);
    renderAssetsTab(data);
    populateSyncAccountsAndDatalist(data);
  }

  /* ---------------- Tab 1: Home ---------------- */

  function renderCompanionStage(data) {
    const rev = data.totals.revolvingBalance;
    const revThresh = data.totals.revolvingAlertThreshold || 2000000;
    const revPlan = data.totals.revolvingPlannedPay || 0;
    const wk = data.weeklyDebitSpent;
    const wkLimit = data.weeklyDebitLimit || 150000;
    const isOver = wk > wkLimit;
    const cd = data.paydayCountdown || { shortLabel: '-', daysLeft: 0 };

    const dot = document.getElementById('charStateDot');
    const tag = document.getElementById('companionTag');
    const head = document.getElementById('companionHeadline');
    const sub = document.getElementById('companionSub');
    const pill = document.getElementById('paydayDdayPill');
    const viewport = document.getElementById('characterViewport');

    pill.textContent = cd.daysLeft === 0 ? '오늘 월급날' : '월급 ' + cd.shortLabel + ' · D-' + cd.daysLeft;
    dot.classList.remove('happy', 'warn', 'danger');
    tag.classList.remove('happy', 'warn', 'danger');

    let stateKey = 'steady';
    let stateLabel = '안정 순항 중';

    if (rev === 0 && !isOver) {
      stateKey = 'happy';
      stateLabel = '부채 제로 순항';
      dot.classList.add('happy');
      tag.classList.add('happy');
      head.textContent = '리볼빙 완납! 평시 저축 모드예요';
      sub.textContent = '이번 주 체크카드 잔여 ' + fmtWon(wkLimit - wk);
    } else if (isOver) {
      stateKey = 'warn';
      stateLabel = '주간 한도 초과';
      dot.classList.add('warn');
      tag.classList.add('warn');
      head.textContent = '이번 주 체크카드가 ' + fmtWon(wk - wkLimit) + ' 넘었어요';
      sub.textContent = rev > 0
        ? '일요일까지 소비를 멈추면 ' + cd.shortLabel + ' 상환 계획을 지킬 수 있어요'
        : '일요일까지 소비 속도만 늦추면 회복할 수 있어요';
    } else if (rev > revThresh) {
      stateKey = 'danger';
      stateLabel = '집중 상환 중';
      dot.classList.add('danger');
      tag.classList.add('danger');
      head.textContent = '리볼빙 원금 ' + fmtCompactWon(rev) + '원 집중 방어 중';
      sub.textContent = revPlan > 0
        ? cd.shortLabel + ' ' + fmtCompactWon(revPlan) + ' 즉시결제 예정 · 주간 잔여 ' + fmtWon(wkLimit - wk)
        : '신규 신용결제를 줄이고 원금부터 낮춰봐요';
    } else {
      stateKey = 'steady';
      stateLabel = '안정 순항 중';
      head.textContent = '이번 주 체크카드 ' + fmtWon(wkLimit - wk) + ' 남았어요';
      sub.textContent = rev > 0
        ? '리볼빙 잔액 ' + fmtWon(rev) + ' · 꾸준히 줄어들고 있어요'
        : 'CMA 목표까지 ' + fmtWon(Math.max(0, (data.totals.cmaGoal || 3000000) - data.totals.cmaBalance)) + ' 남았어요';
    }

    currentFinancialState = stateKey;
    const charCfg = window.PebblCharacter ? PebblCharacter.getConfig() : null;
    tag.textContent = (charCfg && charCfg.name) ? (charCfg.name + ' · ' + stateLabel) : stateLabel;

    if (window.PebblCharacter && viewport) {
      PebblCharacter.render(viewport, stateKey, { size: 128, config: charCfg });
    }
  }

  function renderHome(data) {
    const t = data.totals;
    const ms = data.expenses.monthSummary;
    const pms = data.expenses.prevMonthSummary || { expense: 0 };

    document.getElementById('homeMonthBadge').textContent = String(ms.month || '').replace('-', '.');
    document.getElementById('homeNetWorth').textContent = fmtWon(t.netWorth);
    document.getElementById('homeIsaEval').textContent = fmtWon(t.isaLinkedTotal);
    document.getElementById('homeOtherSub').textContent = fmtWon(t.otherSubtotal);

    const pnl = data.isa.summary.totalProfitLoss;
    document.getElementById('homeIsaPnlInline').innerHTML =
      '<span>ISA 손익 <strong class="' + (pnl >= 0 ? 'pos' : 'neg') + '">' + fmtSignedWon(pnl) + ' (' + fmtPct(data.isa.summary.totalReturnRate) + ')</strong></span>';

    const posOther = (data.accounts || []).reduce(function (a, x) { return a + (x.amount > 0 ? x.amount : 0); }, 0);
    const absDebt = (data.accounts || []).reduce(function (a, x) { return a + (x.amount < 0 ? Math.abs(x.amount) : 0); }, 0);
    const isaAmt = Math.max(0, t.isaLinkedTotal);
    const sumAbs = isaAmt + posOther + absDebt || 1;

    document.getElementById('segIsa').style.width = ((isaAmt / sumAbs) * 100).toFixed(1) + '%';
    document.getElementById('segCash').style.width = ((posOther / sumAbs) * 100).toFixed(1) + '%';
    document.getElementById('segDebt').style.width = ((absDebt / sumAbs) * 100).toFixed(1) + '%';
    document.getElementById('assetLegend').innerHTML =
      '<span><i class="legend-dot seg-isa"></i>ISA ' + Math.round((isaAmt / sumAbs) * 100) + '%</span>' +
      '<span><i class="legend-dot seg-cash"></i>현금·CMA ' + Math.round((posOther / sumAbs) * 100) + '%</span>' +
      (absDebt > 0 ? '<span><i class="legend-dot seg-debt"></i>부채 ' + Math.round((absDebt / sumAbs) * 100) + '%</span>' : '');

    // Weekly Budget
    const wk = data.weeklyDebitSpent;
    const wkLimit = data.weeklyDebitLimit || 150000;
    const wkRemain = wkLimit - wk;
    const wkPct = Math.round((wk / wkLimit) * 100);
    const daysLeft = (data.weekRange && data.weekRange.daysLeftInclusive) || 1;

    const remainEl = document.getElementById('homeWeeklyRemain');
    remainEl.textContent = wkRemain >= 0 ? fmtWon(wkRemain) + ' 남음' : fmtWon(Math.abs(wkRemain)) + ' 초과';
    remainEl.className = 'weekly-remain num ' + (wkRemain < 0 ? 'neg' : wkPct >= 80 ? 'warn' : '');
    document.getElementById('homeWeeklyUsedMeta').textContent = fmtWon(wk) + ' / ' + fmtWon(wkLimit);
    document.getElementById('weekRangeBadge').textContent =
      data.weekRange.start.slice(5).replace('-', '.') + ' - ' + data.weekRange.end.slice(5).replace('-', '.');
    document.getElementById('weekPctLabel').textContent = wkPct + '%';

    const safePerDay = wkRemain > 0 ? Math.floor(wkRemain / daysLeft) : 0;
    document.getElementById('weekDailySafe').textContent = wkRemain > 0
      ? '하루 권장 ' + fmtWon(safePerDay)
      : '주간 한도 초과';

    const wkBar = document.getElementById('weekBar');
    wkBar.style.width = Math.min(100, Math.max(0, wkPct)) + '%';
    wkBar.className = 'prog-fill ' + (wk > wkLimit ? 'neg' : wk > wkLimit * 0.75 ? 'warn' : 'ink');

    const daysArr = (data.weekRange && data.weekRange.days) || [];
    const maxDay = Math.max.apply(null, [20000].concat(daysArr.map(function (d) { return d.amount; })));
    document.getElementById('weekDailyBars').innerHTML = daysArr.map(function (d) {
      const h = d.amount > 0 ? Math.max(20, Math.round((d.amount / maxDay) * 100)) : 10;
      const stickCls = d.amount > wkLimit * 0.35 ? 'over' : (d.isToday ? 'today' : (d.amount > 0 ? 'has-val' : ''));
      return '<div class="week-bar-col" title="' + esc(d.date + ': ' + fmtWon(d.amount)) + '"><div class="week-bar-stick ' + stickCls + '" style="height:' + h + '%"></div><span class="week-bar-day ' + (d.isToday ? 'today' : '') + '">' + esc(d.label) + '</span></div>';
    }).join('');

    // Unified Bankbook Rows: Month Expense, Savings, Revolving, CMA
    document.getElementById('homeMonthExp').textContent = fmtWon(ms.expense);
    document.getElementById('homeMonthExpSub').textContent = '변동 ' + fmtCompactWon(ms.variable) + ' · 고정 ' + fmtCompactWon(ms.fixed);

    const momDelta = document.getElementById('momDeltaBadge');
    if (pms.expense > 0) {
      const diffPct = Math.round(((ms.expense - pms.expense) / pms.expense) * 100);
      momDelta.textContent = '전월 대비 ' + (diffPct > 0 ? '+' : '') + diffPct + '%';
      momDelta.className = 'bank-row-delta num ' + (diffPct > 5 ? 'neg' : diffPct < -5 ? 'pos' : 'muted');
    } else {
      momDelta.textContent = '당월 기준';
      momDelta.className = 'bank-row-delta muted';
    }

    document.getElementById('homeMonthSave').textContent = fmtWon(ms.saving || 0);
    document.getElementById('homeMonthIncomeSub').textContent = '소득 ' + fmtWon(ms.income);

    const rev = t.revolvingBalance;
    const revPlan = t.revolvingPlannedPay || 0;
    const revEl = document.getElementById('homeRevolving');
    revEl.textContent = rev === 0 ? '0원' : '-' + fmtWon(rev);
    revEl.className = 'bank-row-val num ' + (rev === 0 ? 'pos' : 'neg');

    const revDelta = document.getElementById('revolvingMonthsBadge');
    if (rev === 0) {
      revDelta.textContent = '완납';
      revDelta.className = 'bank-row-delta pos';
      document.getElementById('homeRevolvingMeta').textContent = '부채 상환 완료';
    } else if (revPlan > 0) {
      revDelta.textContent = '완납까지 약 ' + Math.ceil(rev / revPlan) + '개월';
      revDelta.className = 'bank-row-delta muted num';
      document.getElementById('homeRevolvingMeta').textContent = (data.paydayCountdown ? data.paydayCountdown.shortLabel : '월급날') + ' -' + fmtCompactWon(revPlan) + ' 예정';
    } else {
      revDelta.textContent = '상환 진행 중';
      revDelta.className = 'bank-row-delta warn';
      document.getElementById('homeRevolvingMeta').textContent = '설정에서 월 상환액 입력';
    }

    const cma = t.cmaBalance;
    const cmaGoal = t.cmaGoal || 3000000;
    const cmaPct = Math.max(0, Math.min(100, (cma / cmaGoal) * 100));
    document.getElementById('homeCmaNow').textContent = fmtWon(cma);
    document.getElementById('cmaPctBadge').textContent = cmaPct.toFixed(1) + '% 달성';
    document.getElementById('cmaBar').style.width = cmaPct.toFixed(1) + '%';
    document.getElementById('homeCmaGoalMeta').textContent = '목표 ' + fmtCompactWon(cmaGoal) + (t.cmaPlannedAdd > 0 ? ' · +' + fmtCompactWon(t.cmaPlannedAdd) + ' 예정' : '');
  }

  function renderCardPerformance(data) {
    const cp = data && data.cardPerformance;
    const targetTitle = data && data.settings ? fmtCompactWon(data.settings.cardTarget) + '원' : '30만원';
    document.getElementById('cardPerfTitle').textContent = '카드 실적 · 목표 ' + targetTitle;
    const listEl = document.getElementById('homeCardPerfList');
    if (!cp) { listEl.innerHTML = '<div class="empty-state">새로고침하여 카드 실적을 불러와 주세요.</div>'; return; }

    listEl.innerHTML = [cp.hyundai, cp.samsung].map(function (card) {
      if (!card) return '';
      const target = card.target || 300000;
      const logged = Number(card.logged || 0);
      const remAuto = Number(card.autoPayRemaining || 0);
      const total = includeAutoPay ? logged + remAuto : logged;
      const pct = Math.max(0, Math.min(100, (total / target) * 100));
      const achieved = total >= target;
      const remText = achieved
        ? '<span class="card-perf-rem achieved">실적 달성</span>'
        : '<span class="card-perf-rem num">남은 ' + fmtWon(Math.max(0, target - total)) + '</span>';
      const barCls = achieved ? 'pos' : (card.key === 'hyundai' ? 'warn' : 'ink');
      const autoSummary = (card.autoPayItems || []).map(function (a) {
        const statusTxt = a.matched ? '반영' : (includeAutoPay ? '예정' : '제외');
        const cls = a.matched ? 'matched-item' : '';
        return '<span class="' + cls + '">' + esc(a.name) + ' ' + fmtCompactWon(a.amount) + '(' + statusTxt + ')</span>';
      }).join(' · ');

      return '<div class="card-perf-block">' +
        '<div class="card-perf-top">' +
          '<div><span class="card-perf-title">' + esc(card.title) + '</span><span class="card-perf-due">' + esc(card.billingDay) + '</span></div>' +
          '<div class="card-perf-amt num">' + fmtWon(total) + '<span class="card-perf-target">/ ' + fmtCompactWon(target) + '</span></div>' +
        '</div>' +
        '<div class="prog-track thin"><div class="prog-fill ' + barCls + '" style="width:' + pct.toFixed(1) + '%"></div></div>' +
        '<div class="card-perf-subrow">' +
          '<div class="autopay-inline">' + (autoSummary || ('기록 ' + fmtWon(logged))) + '</div>' +
          remText +
        '</div>' +
        (card.note ? '<div class="card-note">' + esc(card.note) + '</div>' : '') +
      '</div>';
    }).join('');
  }

  /* ---------------- Tab 2: Ledger (List, Calendar, Category, Fixed) ---------------- */

  function getAllLoadedExpenses() {
    const base = (appData && appData.expenses && appData.expenses.items) ? appData.expenses.items : [];
    if (!extraExpenses.length) return base;
    const seen = {}, merged = [];
    base.concat(extraExpenses).forEach(function (it) {
      if (!seen[it.rowIndex]) { seen[it.rowIndex] = true; merged.push(it); }
    });
    merged.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return b.rowIndex - a.rowIndex;
    });
    return merged;
  }

  function getSelectedMonthItems() {
    return getAllLoadedExpenses().filter(function (it) { return !selectedMonth || it.month === selectedMonth; });
  }

  function renderLedgerTab(data) {
    const months = data.expenses.availableMonths || [data.expenses.monthSummary.month];
    if (months.indexOf(selectedMonth) === -1) selectedMonth = months[0] || data.expenses.monthSummary.month;

    const idx = months.indexOf(selectedMonth);
    const parts = selectedMonth.split('-');
    document.getElementById('selectedMonthLabel').textContent = parts[0] + '년 ' + Number(parts[1]) + '월';
    document.getElementById('nextMonthBtn').disabled = idx <= 0;
    document.getElementById('prevMonthBtn').disabled = idx === -1 || idx >= months.length - 1;

    const monthItems = getSelectedMonthItems();
    let sumExp = 0, sumSave = 0, sumInc = 0;
    monthItems.forEach(function (it) {
      const a = Math.abs(it.amount);
      if (it.recordType === 'income' || it.isIncome) sumInc += a;
      else if (it.recordType === 'saving' || it.isSaving) sumSave += a;
      else sumExp += a;
    });
    document.getElementById('ledgerSumExp').textContent = fmtWon(sumExp);
    document.getElementById('ledgerSumSave').textContent = fmtWon(sumSave);
    document.getElementById('ledgerSumInc').textContent = fmtWon(sumInc);

    renderMonthlyTrendChart(data.expenses.monthlyTrend || []);
    renderFilteredLedger(monthItems);
    if (activeSubView === 'calendar') renderCalendarView(monthItems, data.today);
    if (activeSubView === 'category') renderCategoryView(monthItems);
    if (activeSubView === 'fixed') renderFixedView(data, monthItems);
  }

  function renderMonthlyTrendChart(trend) {
    const el = document.getElementById('monthlyTrendChart');
    if (!trend.length) { el.innerHTML = '<div class="empty-state">추이 데이터가 없습니다.</div>'; return; }
    const maxVal = Math.max.apply(null, [100000].concat(trend.map(function (t) { return t.expense; })));
    el.innerHTML = trend.map(function (t) {
      const h = t.expense > 0 ? Math.max(10, Math.round((t.expense / maxVal) * 100)) : 5;
      const isAct = t.month === selectedMonth;
      return '<button type="button" class="trend-col ' + (isAct ? 'active' : '') + '" data-month="' + esc(t.month) + '"><span class="trend-amt num">' + (t.expense > 0 ? fmtCompactWon(t.expense) : '0') + '</span><div class="trend-bar-wrap"><div class="trend-bar" style="height:' + h + '%"></div></div><span class="trend-mo">' + Number(t.month.slice(5, 7)) + '월</span></button>';
    }).join('');
  }

  function ensureMonthLoaded(ym) {
    if (!appData) return;
    const cutoffMonth = (appData.expenses.cutoffDate || '').slice(0, 7);
    if (allOlderLoaded || loadedOlderMonths[ym] || ym >= cutoffMonth) {
      renderLedgerTab(appData);
      return;
    }
    setSyncState('syncing', ym + ' 불러오는 중');
    JoonAPI.invoke('getOlderExpenses', [ym]).then(function (res) {
      extraExpenses = extraExpenses.concat((res && res.items) ? res.items : []);
      loadedOlderMonths[ym] = true;
      renderLedgerTab(appData);
      setSyncState('idle', ym + ' 로드 완료');
    }).catch(function (err) {
      setSyncState('error', '조회 실패');
      showToast('과거 내역 조회 실패: ' + (err.message || err), true);
    });
  }

  function buildTxRowHtml(it) {
    const isInc = it.recordType === 'income' || it.isIncome;
    const isSav = it.recordType === 'saving' || it.isSaving;
    const amtCls = isInc ? 'pos' : (isSav ? 'save' : '');
    const prefix = isInc ? '+' : (isSav ? '' : '-');
    const parts = [it.category, it.paymentMethod || ''];
    if (it.memo && it.memo !== '-') parts.push(it.memo);
    const metaLine = parts.filter(Boolean).map(esc).join(' · ');

    return '<div class="tx-row" data-edit-row="' + it.rowIndex + '"><div class="tx-main"><div class="tx-title">' + esc(it.item) + '</div><div class="tx-meta">' + metaLine + '</div></div><div class="tx-right"><div class="tx-amt num ' + amtCls + '">' + prefix + fmtWon(it.amount) + '</div><button type="button" class="tx-del-btn" data-del-row="' + it.rowIndex + '" aria-label="삭제"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path></svg></button></div></div>';
  }

  function renderFilteredLedger(monthItems) {
    const items = monthItems || getSelectedMonthItems();
    const q = searchQuery.trim().toLowerCase();

    const filtered = items.filter(function (it) {
      if (catFilter !== 'ALL') {
        if (catFilter === '고정비' && it.category.indexOf('고정비') !== 0) return false;
        else if (catFilter === '소득' && !(it.recordType === 'income' || it.isIncome)) return false;
        else if (catFilter === '저축' && !(it.recordType === 'saving' || it.isSaving)) return false;
        else if (catFilter === '변동 생활비' && it.category.indexOf('변동') === -1) return false;
      }
      if (payFilter !== 'ALL') {
        if ((it.paymentMethod || '').toLowerCase().indexOf(payFilter.toLowerCase()) === -1) return false;
      }
      if (q) {
        const hay = (it.item + ' ' + it.memo + ' ' + it.category + ' ' + it.paymentMethod).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });

    document.getElementById('ledgerCount').textContent = filtered.length + '건';
    const container = document.getElementById('ledgerList');
    if (!filtered.length) {
      container.innerHTML = '<div class="empty-state">조건에 맞는 내역이 없습니다.</div>';
      renderLoadOlderButton();
      return;
    }

    const groups = [], gMap = {};
    filtered.forEach(function (it) {
      const d = it.date || '미지정';
      if (!gMap[d]) { gMap[d] = { date: d, items: [], dayExp: 0 }; groups.push(gMap[d]); }
      gMap[d].items.push(it);
      if (!(it.recordType === 'income' || it.isIncome || it.recordType === 'saving' || it.isSaving)) {
        gMap[d].dayExp += Math.abs(it.amount);
      }
    });

    container.innerHTML = groups.map(function (g) {
      return '<div class="date-group"><div class="date-group-head"><span>' + esc(formatKoreanDateHeader(g.date)) + '</span><span class="num">' + (g.dayExp > 0 ? '-' + fmtWon(g.dayExp) : '') + '</span></div>' + g.items.map(buildTxRowHtml).join('') + '</div>';
    }).join('');

    renderLoadOlderButton();
  }

  function renderLoadOlderButton() {
    const wrap = document.getElementById('loadOlderWrap');
    if (!appData || !appData.expenses.hasOlderRecords || allOlderLoaded) { wrap.innerHTML = ''; return; }
    wrap.innerHTML = '<button type="button" class="btn-secondary" id="loadAllOlderBtn">전체 과거 기록 불러오기 (' + appData.expenses.olderRecordCount + '건)</button>';
  }

  /* ---- Sub-View 2: Calendar Heatmap & Zero-Spend Challenge ---- */

  function renderCalendarView(monthItems, todayStr) {
    const parts = selectedMonth.split('-');
    const y = Number(parts[0]), m = Number(parts[1]);
    const firstDow = new Date(y, m - 1, 1).getDay();
    const daysInMonth = new Date(y, m, 0).getDate();

    const daySpend = {};
    monthItems.forEach(function (it) {
      if (it.recordType === 'income' || it.isIncome || it.recordType === 'saving' || it.isSaving) return;
      daySpend[it.date] = (daySpend[it.date] || 0) + Math.abs(it.amount);
    });

    let zeroDays = 0;
    let html = '';
    for (let i = 0; i < firstDow; i++) {
      html += '<div class="cal-cell empty"></div>';
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const ds = y + '-' + String(m).padStart(2, '0') + '-' + String(day).padStart(2, '0');
      const amt = daySpend[ds] || 0;
      const isPastOrToday = !todayStr || ds <= todayStr;
      let cls = '';
      if (amt === 0 && isPastOrToday) { cls = 'zero-day'; zeroDays++; }
      else if (amt >= 80000) cls = 'high-day';
      else if (amt >= 30000) cls = 'med-day';
      if (ds === todayStr) cls += ' today';
      if (ds === selectedCalendarDate) cls += ' selected';

      const bottom = amt > 0
        ? '<span class="cal-day-amt num">-' + fmtCompactWon(amt) + '</span>'
        : (isPastOrToday ? '<span class="cal-zero-dot" aria-label="무지출"></span>' : '<span class="cal-day-amt"></span>');

      html += '<button type="button" class="cal-cell ' + cls + '" data-cal-date="' + ds + '"><span class="cal-day-num num">' + day + '</span>' + bottom + '</button>';
    }

    document.getElementById('calZeroSpendBadge').textContent = '무지출 ' + zeroDays + '일';
    document.getElementById('calGrid').innerHTML = html;

    if (selectedCalendarDate && selectedCalendarDate.slice(0, 7) === selectedMonth) {
      renderCalendarDayList(selectedCalendarDate, monthItems);
    } else {
      document.getElementById('calSelectedDayTitle').textContent = '날짜를 선택해 보세요';
      document.getElementById('calQuickAddDayBtn').style.display = 'none';
      document.getElementById('calSelectedDayList').innerHTML = '<div class="empty-state">달력에서 날짜를 누르면 해당 일의 내역이 표시됩니다.</div>';
    }
  }

  function renderCalendarDayList(dateStr, monthItems) {
    const dayItems = (monthItems || getSelectedMonthItems()).filter(function (it) { return it.date === dateStr; });
    document.getElementById('calSelectedDayTitle').textContent = formatKoreanDateHeader(dateStr) + ' (' + dayItems.length + '건)';
    document.getElementById('calQuickAddDayBtn').style.display = 'inline-block';
    document.getElementById('calSelectedDayList').innerHTML = dayItems.length
      ? dayItems.map(buildTxRowHtml).join('')
      : '<div class="empty-state">이 날은 지출 내역이 없습니다.</div>';
  }

  /* ---- Sub-View 3: Category Breakdown ---- */

  function renderCategoryView(monthItems) {
    const varMap = {}, fixMap = {};
    let varTotal = 0, fixTotal = 0;

    monthItems.forEach(function (it) {
      const a = Math.abs(it.amount);
      if (it.recordType === 'income' || it.isIncome) return;
      if (it.recordType === 'saving' || it.isSaving || it.category.indexOf('고정비') === 0) {
        const key = it.category || '고정비';
        fixMap[key] = (fixMap[key] || 0) + a;
        fixTotal += a;
      } else {
        const key = (it.paymentMethod || '기타 수단') + ' · ' + (it.category || '변동 생활비');
        varMap[key] = (varMap[key] || 0) + a;
        varTotal += a;
      }
    });

    document.getElementById('catVarTotal').textContent = fmtWon(varTotal);
    document.getElementById('catFixTotal').textContent = fmtWon(fixTotal);

    function renderBars(map, total, fillClass) {
      const rows = Object.keys(map).map(function (k) { return { name: k, amount: map[k] }; }).sort(function (a, b) { return b.amount - a.amount; });
      if (!rows.length) return '<div class="empty-state">이번 달 내역이 없습니다.</div>';
      return rows.map(function (r) {
        const pct = total > 0 ? Math.round((r.amount / total) * 100) : 0;
        return '<div class="cat-bar-row"><div class="cat-bar-top"><span class="cat-bar-name">' + esc(r.name) + '</span><span class="cat-bar-val num">' + fmtWon(r.amount) + ' <span style="color:var(--ink-muted);font-weight:500;font-size:11.5px;">' + pct + '%</span></span></div><div class="prog-track thin"><div class="prog-fill ' + fillClass + '" style="width:' + pct + '%"></div></div></div>';
      }).join('');
    }

    document.getElementById('catVarBars').innerHTML = renderBars(varMap, varTotal, '');
    document.getElementById('catFixBars').innerHTML = renderBars(fixMap, fixTotal, 'ink');
  }

  /* ---- Sub-View 4: Fixed Expenses 1-Tap & Bulk Apply ---- */

  function isFixedAppliedInMonth(fix, monthItems) {
    const cleanName = fix.name.toLowerCase();
    return monthItems.some(function (it) {
      return it.item.toLowerCase().indexOf(cleanName) !== -1 || (Math.round(Math.abs(it.amount)) === Math.round(fix.amount) && it.paymentMethod === fix.paymentMethod);
    });
  }

  function renderFixedView(data, monthItems) {
    const list = (data.settings && data.settings.fixedExpenses) ? data.settings.fixedExpenses : [];
    const total = list.reduce(function (s, f) { return s + Number(f.amount || 0); }, 0);
    const pending = list.filter(function (f) { return !isFixedAppliedInMonth(f, monthItems); });

    document.getElementById('fixedTotalMeta').textContent = '월 합계 ' + fmtWon(total) + ' · 미반영 ' + pending.length + '건 · 탭하여 수정';
    const bulkBtn = document.getElementById('bulkApplyFixedBtn');
    bulkBtn.style.display = pending.length ? 'inline-block' : 'none';
    bulkBtn.textContent = '미반영 ' + pending.length + '건 한 번에 반영';

    const el = document.getElementById('fixedExpenseList');
    if (!list.length) {
      el.innerHTML = '<div class="empty-state">등록된 고정지출이 없습니다. 아래에서 추가해 보세요.</div>';
      return;
    }

    el.innerHTML = list.map(function (f) {
      const done = isFixedAppliedInMonth(f, monthItems);
      return '<div class="fix-row" data-edit-fix="' + esc(f.id) + '"><div style="flex:1;min-width:0;"><div class="tx-title">' + esc(f.name) + '</div><div class="tx-meta num">매월 ' + f.day + '일 · ' + esc(f.paymentMethod) + '</div></div><div style="display:flex;align-items:center;gap:8px;flex-shrink:0;"><div class="tx-amt num">' + fmtWon(f.amount) + '</div><button type="button" class="fix-apply-btn ' + (done ? 'done' : '') + '" data-apply-fix="' + esc(f.id) + '" ' + (done ? 'disabled' : '') + '>' + (done ? '반영됨' : '반영') + '</button><button type="button" class="tx-del-btn" data-del-fix="' + esc(f.id) + '" aria-label="고정지출 삭제">×</button></div></div>';
    }).join('');
  }

  function makeDateForFixed(ym, day) {
    const p = ym.split('-');
    const maxDay = new Date(Number(p[0]), Number(p[1]), 0).getDate();
    return ym + '-' + String(Math.min(day, maxDay)).padStart(2, '0');
  }

  function applyFixedExpenses(fixList) {
    if (!fixList.length) return;
    const entries = fixList.map(function (f) {
      return {
        date: makeDateForFixed(selectedMonth, f.day),
        category: f.category,
        item: f.name,
        amount: f.amount,
        memo: '고정지출 반영',
        paymentMethod: f.paymentMethod
      };
    });

    setSyncState('syncing', '고정지출 반영 중');
    JoonAPI.invoke('batchAddExpenses', [entries]).then(function (data) {
      appData = data;
      saveLocalCache(data);
      renderAll(data);
      setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', '반영 완료');
      showToast('고정지출 ' + entries.length + '건이 ' + selectedMonth + '에 반영되었습니다.');
    }).catch(function (err) {
      setSyncState('error', '반영 실패');
      showToast('반영 실패: ' + (err.message || err), true);
    });
  }

  /* ---------------- Tab 3: ISA ---------------- */

  function renderIsaTab(data) {
    const s = data.isa.summary;
    const etfs = data.isa.etfs || [];
    document.getElementById('isaTotalEval').textContent = fmtWon(s.totalEval);
    document.getElementById('isaTotalBuy').textContent = fmtWon(s.totalBuy);
    const pnlEl = document.getElementById('isaTotalPnl');
    pnlEl.textContent = fmtSignedWon(s.totalProfitLoss);
    pnlEl.className = s.totalProfitLoss >= 0 ? 'pos' : 'neg';
    const rateEl = document.getElementById('isaTotalRate');
    rateEl.textContent = '(' + fmtPct(s.totalReturnRate) + ')';
    rateEl.className = s.totalReturnRate >= 0 ? 'pos' : 'neg';
    document.getElementById('isaQtyBadge').textContent = s.totalQty.toLocaleString('ko-KR') + '주';
    document.getElementById('isaNoteText').textContent = s.note || '';

    const r = 52, circ = 2 * Math.PI * r;
    let offset = 0;
    let circles = '<circle cx="70" cy="70" r="' + r + '" fill="none" stroke="var(--bg-recessed)" stroke-width="16"></circle>';
    let legend = '';
    etfs.forEach(function (etf, i) {
      const w = Math.max(0, Number(etf.weight || 0));
      const dash = w * circ;
      const col = DONUT_COLORS[i % DONUT_COLORS.length];
      const isHi = highlightedEtfIdx === i;
      circles += '<circle cx="70" cy="70" r="' + r + '" fill="none" stroke="' + col + '" stroke-width="' + (isHi ? 20 : 16) + '" stroke-dasharray="' + Math.max(0, dash - 1.5).toFixed(2) + ' ' + circ.toFixed(2) + '" stroke-dashoffset="' + (-offset).toFixed(2) + '" transform="rotate(-90 70 70)" data-etf-idx="' + i + '" style="cursor:pointer;"></circle>';
      offset += dash;
      legend += '<div class="donut-legend-row ' + (isHi ? 'active' : '') + '" data-etf-idx="' + i + '"><div style="display:flex;align-items:center;gap:7px;min-width:0;"><span class="legend-dot" style="background:' + col + ';flex-shrink:0;"></span><span style="font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(etf.name) + '</span></div><span class="num" style="font-weight:700;color:var(--ink-sub);">' + (w * 100).toFixed(1) + '%</span></div>';
    });
    document.getElementById('isaDonutSvg').innerHTML = circles;
    document.getElementById('isaDonutLegend').innerHTML = legend;
    if (highlightedEtfIdx >= 0 && etfs[highlightedEtfIdx]) {
      document.getElementById('donutCenterLabel').textContent = etfs[highlightedEtfIdx].ticker;
      document.getElementById('donutCenterVal').textContent = (etfs[highlightedEtfIdx].weight * 100).toFixed(1) + '%';
    } else {
      document.getElementById('donutCenterLabel').textContent = '보유 종목';
      document.getElementById('donutCenterVal').textContent = etfs.length + '종';
    }

    document.getElementById('etfCardList').innerHTML = etfs.map(function (etf, i) {
      const cls = etf.profitLoss >= 0 ? 'pos' : 'neg';
      const wPct = (etf.weight * 100).toFixed(1);
      const col = DONUT_COLORS[i % DONUT_COLORS.length];
      return '<div class="etf-row ' + (highlightedEtfIdx === i ? 'highlighted' : '') + '" data-etf-idx="' + i + '">' +
        '<div class="etf-row-left">' +
          '<div class="etf-name"><span class="legend-dot" style="background:' + col + ';"></span>' + esc(etf.name) + '</div>' +
          '<div class="etf-sub num">' + esc(etf.ticker) + ' · ' + etf.qty.toLocaleString('ko-KR') + '주 · 비중 ' + wPct + '%</div>' +
          '<div class="etf-prices num">현재 ' + fmtWon(etf.currentPrice) + ' · 평단 ' + fmtWon(etf.avgPrice) + '</div>' +
        '</div>' +
        '<div class="etf-row-right num">' +
          '<div class="etf-eval">' + fmtWon(etf.evalAmount) + '</div>' +
          '<div class="etf-pnl ' + cls + '">' + fmtSignedWon(etf.profitLoss) + ' (' + fmtPct(etf.returnRate) + ')</div>' +
          '<div class="etf-buy">매입 ' + fmtWon(etf.buyAmount) + '</div>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  /* ---------------- Tab 4: Assets & Payday ---------------- */

  function getPaydayChecks(monthKey) {
    try { return JSON.parse(localStorage.getItem(PAYDAY_CHECK_PREFIX + monthKey) || '{}'); } catch (e) { return {}; }
  }

  function renderAssetsTab(data) {
    const monthKey = data.expenses.monthSummary.month;
    const checks = getPaydayChecks(monthKey);
    const cd = data.paydayCountdown || { shortLabel: '-', daysLeft: 0 };

    document.getElementById('paydayTitle').textContent = data.payday.title;
    document.getElementById('paydayTabDday').textContent = cd.daysLeft === 0 ? '오늘 월급날' : '월급 ' + cd.shortLabel + ' · D-' + cd.daysLeft;

    let checkable = 0, checked = 0;
    document.getElementById('paydayList').innerHTML = (data.payday.items || []).map(function (it, idx) {
      const isSum = it.label.indexOf('실수령액') !== -1 || it.label.indexOf('합계') !== -1 || it.label.indexOf('잔액') !== -1;
      const isCk = !isSum && !!checks[idx];
      if (!isSum) { checkable++; if (isCk) checked++; }
      return '<div class="pay-row ' + (isCk ? 'checked' : '') + '">' + (isSum ? '<div style="flex:1;min-width:0;"><div class="pay-label accent">' + esc(it.label) + '</div>' + (it.note ? '<div class="pay-note">' + esc(it.note) + '</div>' : '') + '</div>' : '<label class="pay-check-wrap"><input type="checkbox" data-pay-idx="' + idx + '" ' + (isCk ? 'checked' : '') + '><div><div class="pay-label">' + esc(it.label) + '</div>' + (it.note ? '<div class="pay-note">' + esc(it.note) + '</div>' : '') + '</div></label>') + '<div class="pay-amt num">' + fmtWon(it.amount) + '<span class="pay-ratio">' + (it.ratio * 100).toFixed(1) + '%</span></div></div>';
    }).join('');

    document.getElementById('paydayChecklistMeta').textContent = checkable ? monthKey.replace('-', '.') + ' 이체 완료 ' + checked + ' / ' + checkable + '건' : '시트 연동 분배 계획';

    document.getElementById('normalTitle').textContent = data.payday.normalTitle;
    document.getElementById('normalSavingsList').innerHTML = (data.payday.normalSavings || []).map(function (it) {
      const cls = it.label.indexOf('차이') !== -1 ? (it.amount >= 0 ? 'pos' : 'neg') : '';
      return '<div class="pay-row"><div class="pay-label" style="font-weight:600;">' + esc(it.label) + '</div><div class="pay-amt num ' + cls + '">' + fmtWon(it.amount) + (it.note ? '<span class="pay-ratio">' + esc(it.note) + '</span>' : '') + '</div></div>';
    }).join('');

    const isaRowHtml = (data.isa && data.isa.summary) ? (function () {
      const s = data.isa.summary;
      const cnt = (data.isa.etfs || []).length;
      const pCls = (s.totalProfitLoss || 0) >= 0 ? 'pos' : 'neg';
      return '<div class="acc-row" data-open-isa="1"><div style="flex:1;min-width:0;"><div class="tx-title">ISA 투자 계좌</div><div class="pay-note num">보유 ' + cnt + '종 · <span class="' + pCls + '">' + fmtPct(s.totalReturnRate) + '</span> · 탭하여 포트폴리오</div></div><div style="display:flex;align-items:center;gap:8px;flex-shrink:0;"><div class="tx-amt num">' + fmtWon(s.totalEval) + '</div><span class="acc-chevron" aria-hidden="true">›</span></div></div>';
    })() : '';

    document.getElementById('accountEditList').innerHTML = isaRowHtml + (data.accounts || []).map(function (acc) {
      const cls = acc.isDebt ? 'neg' : (acc.isCma ? 'pos' : '');
      return '<div class="acc-row" data-acc-row="' + acc.rowIndex + '"><div style="flex:1;min-width:0;"><div class="tx-title">' + esc(acc.name) + '</div><div class="pay-note">' + esc(acc.note || '계좌') + '</div></div><div style="display:flex;align-items:center;gap:8px;flex-shrink:0;"><div class="tx-amt num ' + cls + '">' + fmtWon(acc.amount) + '</div><span class="acc-chevron" aria-hidden="true">›</span></div></div>';
    }).join('');
  }

  /* ---------------- Quick Entry & NL Parser ---------------- */

  function populateSyncAccountsAndDatalist(data) {
    const sel = document.getElementById('entrySyncAccount');
    const prev = sel.value;
    sel.innerHTML = '<option value="">반영 안 함 (기록만 저장)</option>' + (data.accounts || []).map(function (acc) {
      return '<option value="' + acc.rowIndex + '">' + esc(acc.name) + ' (' + fmtWon(acc.amount) + ')</option>';
    }).join('');
    sel.value = prev;

    document.getElementById('recentItemsDatalist').innerHTML = (data.expenses.frequentItems || []).map(function (fi) {
      return '<option value="' + esc(fi.item) + '"></option>';
    }).join('');
  }

  function renderPresetChips() {
    const row = document.getElementById('quickPresetRow');
    const presets = (appData && appData.settings && appData.settings.quickPresets) ? appData.settings.quickPresets : [];
    const freq = (appData && appData.expenses && appData.expenses.frequentItems) ? appData.expenses.frequentItems : [];
    const combined = presets.slice();
    freq.forEach(function (f) {
      if (!combined.some(function (p) { return p.item === f.item; }) && combined.length < 8) {
        combined.push({ label: f.item.slice(0, 8), item: f.item, amount: f.lastAmount, category: f.category, paymentMethod: f.paymentMethod });
      }
    });
    row.innerHTML = combined.map(function (p, i) {
      return '<button type="button" class="preset-chip" data-preset-idx="' + i + '">' + esc(p.label) + (p.amount > 0 ? ' <span class="num">' + fmtCompactWon(p.amount) + '</span>' : '') + '</button>';
    }).join('');
    row._presets = combined;
  }

  function setEntryTypeUI(type) {
    document.querySelectorAll('#entryTypeSeg .seg-btn').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-type') === type); });
    const cat = document.getElementById('entryCategory');
    const pay = document.getElementById('entryPayment');
    if (type === 'income') { cat.value = '소득'; pay.value = '계좌이체'; }
    else if (type === 'saving') { if (cat.value !== '비상금/저축' && cat.value !== '부채 상환') cat.value = '비상금/저축'; pay.value = '계좌이체'; }
    else { if (cat.value === '소득' || cat.value === '비상금/저축' || cat.value === '부채 상환') { cat.value = '변동 생활비'; pay.value = '체크/생활비'; } }
  }

  function openQuickAddModal(presetDate) {
    document.getElementById('entrySheetTitle').textContent = '빠른 기록';
    document.getElementById('entryRowIndex').value = '';
    document.getElementById('nlBoxWrap').style.display = 'block';
    document.getElementById('nlInput').value = '';
    document.getElementById('nlPreview').style.display = 'none';
    document.getElementById('entryAmount').value = '';
    document.getElementById('entryItem').value = '';
    document.getElementById('entryMemo').value = '';
    document.getElementById('entryCategory').value = '변동 생활비';
    document.getElementById('entryPayment').value = '체크/생활비';
    document.getElementById('entrySyncAccount').value = '';
    document.getElementById('syncAccountWrap').style.display = 'flex';
    document.getElementById('entryDeleteBtn').style.display = 'none';
    document.getElementById('entrySubmitBtn').textContent = '기록 저장';
    document.getElementById('entryDate').value = presetDate || (appData && appData.today) || new Date().toISOString().slice(0, 10);
    setEntryTypeUI('expense');
    renderPresetChips();
    openModal('entryModal');
  }

  function openEditEntryModal(rowIndex) {
    const entry = getAllLoadedExpenses().find(function (it) { return it.rowIndex === rowIndex; });
    if (!entry) return;
    document.getElementById('entrySheetTitle').textContent = '기록 수정';
    document.getElementById('entryRowIndex').value = String(entry.rowIndex);
    document.getElementById('nlBoxWrap').style.display = 'none';
    document.getElementById('entryAmount').value = Math.round(Math.abs(entry.amount)).toLocaleString('ko-KR');
    document.getElementById('entryItem').value = entry.item;
    document.getElementById('entryDate').value = entry.date;
    document.getElementById('entryMemo').value = entry.memo === '-' ? '' : entry.memo;
    ensureSelectOption(document.getElementById('entryCategory'), entry.category);
    document.getElementById('entryCategory').value = entry.category;
    ensureSelectOption(document.getElementById('entryPayment'), entry.paymentMethod || '체크/생활비');
    document.getElementById('entryPayment').value = entry.paymentMethod || '체크/생활비';
    const rt = entry.recordType || (entry.isIncome ? 'income' : (entry.isSaving ? 'saving' : 'expense'));
    document.querySelectorAll('#entryTypeSeg .seg-btn').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-type') === rt); });
    document.getElementById('syncAccountWrap').style.display = 'none';
    document.getElementById('entryDeleteBtn').style.display = 'block';
    document.getElementById('entrySubmitBtn').textContent = '수정 내용 저장';
    document.getElementById('quickPresetRow').innerHTML = '';
    openModal('entryModal');
  }

  function applyNaturalParsed(parsed) {
    if (!parsed) return;
    if (parsed.amount > 0) document.getElementById('entryAmount').value = parsed.amount.toLocaleString('ko-KR');
    if (parsed.item) document.getElementById('entryItem').value = parsed.item;
    if (parsed.date) document.getElementById('entryDate').value = parsed.date;
    ensureSelectOption(document.getElementById('entryCategory'), parsed.category);
    document.getElementById('entryCategory').value = parsed.category;
    ensureSelectOption(document.getElementById('entryPayment'), parsed.paymentMethod);
    document.getElementById('entryPayment').value = parsed.paymentMethod;
    document.querySelectorAll('#entryTypeSeg .seg-btn').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-type') === parsed.recordType); });
  }

  function handleEntrySubmit(e) {
    e.preventDefault();
    const rowIdxVal = document.getElementById('entryRowIndex').value;
    const dateStr = document.getElementById('entryDate').value;
    const category = document.getElementById('entryCategory').value;
    const item = document.getElementById('entryItem').value.trim();
    const amount = parseDigits(document.getElementById('entryAmount').value);
    const payment = document.getElementById('entryPayment').value;
    const memo = document.getElementById('entryMemo').value.trim();
    const syncAcc = document.getElementById('entrySyncAccount').value;

    if (!item || amount <= 0) { showToast('항목명과 0원 이상의 금액을 입력해 주세요.', true); return; }

    const isEdit = !!rowIdxVal;
    const snapshot = appData ? JSON.parse(JSON.stringify(appData)) : null;
    closeModal('entryModal');

    // Optimistic UI
    if (appData && appData.expenses && Array.isArray(appData.expenses.items)) {
      const rt = JoonParser.detectCategoryAndType(category, payment).recordType;
      if (isEdit) {
        const t = appData.expenses.items.find(function (it) { return it.rowIndex === Number(rowIdxVal); });
        if (t) Object.assign(t, { date: dateStr, month: dateStr.slice(0, 7), category: category, item: item, amount: amount, memo: memo || '-', paymentMethod: payment, recordType: rt, isIncome: rt === 'income', isSaving: rt === 'saving' });
      } else {
        appData.expenses.items.unshift({ rowIndex: -Date.now(), date: dateStr, month: dateStr.slice(0, 7), category: category, item: item, amount: amount, memo: memo || '-', paymentMethod: payment, recordType: rt, isIncome: rt === 'income', isSaving: rt === 'saving' });
        selectedMonth = dateStr.slice(0, 7);
      }
      renderAll(appData);
    }

    setSyncState('syncing', isEdit ? '수정 중' : '저장 중');
    const req = isEdit
      ? JoonAPI.invoke('updateExpense', [Number(rowIdxVal), dateStr, category, item, amount, memo, payment])
      : JoonAPI.invoke('addExpense', [dateStr, category, item, amount, memo, payment, syncAcc ? Number(syncAcc) : null]);

    req.then(function (data) {
      appData = data;
      extraExpenses = [];
      loadedOlderMonths = {};
      allOlderLoaded = false;
      selectedMonth = dateStr.slice(0, 7);
      saveLocalCache(data);
      renderAll(data);
      setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', JoonAPI.getTransportMode() === 'demo' ? '체험 모드' : '시트 ' + (data.updatedAt || '').slice(11, 16));
      showToast(isEdit ? '기록이 수정되었습니다.' : (syncAcc ? '기록과 계좌 잔액이 함께 저장되었습니다.' : '기록이 저장되었습니다.'));
    }).catch(function (err) {
      if (snapshot) { appData = snapshot; renderAll(snapshot); }
      setSyncState('error', '저장 실패');
      showToast('저장 실패: ' + (err.message || err), true);
    });
  }

  function requestDeleteExpense(rowIndex) {
    const entry = getAllLoadedExpenses().find(function (it) { return it.rowIndex === rowIndex; });
    const label = entry ? '"' + entry.item + '" (' + fmtWon(entry.amount) + ')' : '선택한 항목';
    openConfirm('기록 삭제', label + ' 항목을 삭제할까요? (시트 요약 수식은 안전하게 유지됩니다)', '삭제', function () {
      closeModal('entryModal');
      setSyncState('syncing', '삭제 중');
      JoonAPI.invoke('deleteExpense', [rowIndex]).then(function (data) {
        appData = data;
        saveLocalCache(data);
        renderAll(data);
        setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', JoonAPI.getTransportMode() === 'demo' ? '체험 모드' : '시트 ' + (data.updatedAt || '').slice(11, 16));
        showToast('항목이 삭제되었습니다.');
      }).catch(function (err) {
        setSyncState('error', '삭제 실패');
        showToast('삭제 실패: ' + (err.message || err), true);
      });
    });
  }

  /* ---------------- Bulk SMS & Statement Parser Modal ---------------- */

  function openSmsModal() {
    closeModal('entryModal');
    document.getElementById('smsStepInput').style.display = 'block';
    document.getElementById('smsStepReview').style.display = 'none';
    document.getElementById('smsRawTextarea').value = '';
    smsDraftItems = [];
    openModal('smsModal');
  }

  function renderSmsReview() {
    const checkedItems = smsDraftItems.filter(function (x) { return x.checked; });
    const total = checkedItems.reduce(function (s, x) { return s + Number(x.amount || 0); }, 0);
    document.getElementById('smsReviewSummary').textContent = checkedItems.length + '건 선택 · 합계 ' + fmtWon(total);
    document.getElementById('smsSaveAllBtn').disabled = !checkedItems.length;
    document.getElementById('smsSaveAllBtn').textContent = checkedItems.length + '건 한 번에 저장';

    const cats = ['변동 생활비', '고정비(현대카드 4318)', '고정비(삼성카드 3278)', '고정비(자동이체)', '비상금/저축', '부채 상환', '소득'];
    const pays = ['체크/생활비', '현대카드 4318', '삼성카드 3278', '우리은행 K-패스', '계좌이체', '현금'];

    document.getElementById('smsReviewList').innerHTML = smsDraftItems.map(function (it, i) {
      const warnHtml = it.warning ? '<span class="sms-warn-tag ' + (it.warningType === 'dup' ? 'dup' : '') + '">' + esc(it.warning) + '</span>' : '';
      return '<div class="sms-item-card ' + (it.checked ? '' : 'unchecked') + '" data-sms-idx="' + i + '"><div class="sms-item-top"><input type="checkbox" class="sms-chk" ' + (it.checked ? 'checked' : '') + '><span class="num" style="font-size:12px;font-weight:700;color:var(--ink-sub);">' + esc(it.date) + '</span>' + warnHtml + '</div><div class="sms-edit-grid"><input type="text" class="sms-item-name" value="' + esc(it.item) + '" placeholder="항목명"><input type="number" class="sms-item-amt num" value="' + it.amount + '" placeholder="금액"><select class="sms-item-cat">' + cats.map(function (c) { return '<option value="' + c + '" ' + (it.category === c ? 'selected' : '') + '>' + c + '</option>'; }).join('') + '</select><select class="sms-item-pay">' + pays.map(function (p) { return '<option value="' + p + '" ' + (it.paymentMethod === p ? 'selected' : '') + '>' + p + '</option>'; }).join('') + '</select></div></div>';
    }).join('');
  }

  /* ---------------- Account, Settings & Connect Modals ---------------- */

  function openAccountEditModal(rowIndex) {
    if (!appData) return;
    const acc = (appData.accounts || []).find(function (a) { return a.rowIndex === rowIndex; });
    if (!acc) return;
    document.getElementById('accountSheetTitle').textContent = acc.name;
    document.getElementById('accountSheetSub').textContent = (acc.note || '기타 계좌') + ' · 시트 C' + acc.rowIndex;
    document.getElementById('editAccRow').value = String(acc.rowIndex);
    document.getElementById('editAccAmount').value = Math.round(Math.abs(acc.amount)).toLocaleString('ko-KR');
    openModal('accountModal');
  }

  const SETTINGS_PAGE_TITLES = {
    menu: '설정',
    budget: '예산 · 월급날',
    goals: '저축 · 부채 목표',
    cards: '카드 실적 · 자동납부',
    presets: '빠른 기록 프리셋'
  };

  function formatShortMan(n) {
    const v = Number(n || 0);
    if (v >= 10000) {
      const m = v / 10000;
      return (Number.isInteger(m) ? m.toLocaleString('ko-KR') : m.toFixed(1)) + '만';
    }
    return Math.round(v).toLocaleString('ko-KR') + '원';
  }

  function buildAutopayRowHtml(item) {
    const kws = Array.isArray(item.keywords) ? item.keywords.join(', ') : (item.keywords || '');
    const amtVal = item.amount ? Math.round(Number(item.amount)).toLocaleString('ko-KR') : '';
    return '<div class="s-dyn-row">' +
      '<div class="s-dyn-top">' +
        '<input type="text" class="s-dyn-name ap-name" placeholder="항목명 (예: 통신비)" value="' + esc(item.name || '') + '">' +
        '<span class="s-dyn-amt-wrap"><input type="text" inputmode="numeric" class="s-dyn-amt num ap-amt" data-comma="1" placeholder="0" value="' + amtVal + '"><span class="s-unit">원</span></span>' +
        '<button type="button" class="s-dyn-del" data-remove-row="1" aria-label="항목 삭제">×</button>' +
      '</div>' +
      '<div class="s-dyn-sub-row">' +
        '<span class="s-dyn-sub-tag">키워드</span>' +
        '<input type="text" class="s-dyn-kw ap-kw" placeholder="자동 매칭 키워드 (쉼표로 구분)" value="' + esc(kws) + '">' +
      '</div>' +
    '</div>';
  }

  function buildPresetRowHtml(p) {
    const pays = ['체크/생활비', '현대카드 4318', '삼성카드 3278', '우리은행 K-패스', '계좌이체', '현금'];
    const amtVal = p.amount ? Math.round(Number(p.amount)).toLocaleString('ko-KR') : '';
    return '<div class="s-dyn-row">' +
      '<div class="s-dyn-top">' +
        '<input type="text" class="s-dyn-name pr-item" placeholder="항목명 (예: 커피)" value="' + esc(p.item || p.label || '') + '">' +
        '<span class="s-dyn-amt-wrap"><input type="text" inputmode="numeric" class="s-dyn-amt num pr-amt" data-comma="1" placeholder="0" value="' + amtVal + '"><span class="s-unit">원</span></span>' +
        '<button type="button" class="s-dyn-del" data-remove-row="1" aria-label="프리셋 삭제">×</button>' +
      '</div>' +
      '<div class="s-dyn-sub-row">' +
        '<span class="s-dyn-sub-tag">결제수단</span>' +
        '<select class="s-dyn-select pr-pay">' + pays.map(function (pm) { return '<option value="' + pm + '" ' + (p.paymentMethod === pm ? 'selected' : '') + '>' + pm + '</option>'; }).join('') + '</select>' +
      '</div>' +
    '</div>';
  }

  function syncWeeklyQuickChips() {
    const cur = parseDigits(document.getElementById('setWeeklyLimit').value);
    document.querySelectorAll('#weeklyQuickStrip .s-quick-chip').forEach(function (btn) {
      btn.classList.toggle('active', Number(btn.getAttribute('data-set-val')) === cur);
    });
  }

  function refreshSettingsMenuSummaries() {
    const w = parseDigits(document.getElementById('setWeeklyLimit').value) || 150000;
    const pd = Number(document.getElementById('setPaydayDay').value || 24);
    const cma = parseDigits(document.getElementById('setCmaGoal').value) || 3000000;
    const rev = parseDigits(document.getElementById('setRevThresh').value) || 2000000;
    const ct = parseDigits(document.getElementById('setCardTarget').value) || 300000;
    const autoCnt = document.querySelectorAll('#hyundaiAutoEditor .s-dyn-row, #samsungAutoEditor .s-dyn-row').length;
    const presetCnt = document.querySelectorAll('#presetEditor .s-dyn-row').length;

    const elBudget = document.getElementById('sMenuValBudget');
    if (elBudget) elBudget.textContent = '주 ' + formatShortMan(w) + ' · ' + pd + '일';
    const elGoals = document.getElementById('sMenuValGoals');
    if (elGoals) elGoals.textContent = 'CMA ' + formatShortMan(cma) + ' · ' + formatShortMan(rev);
    const elCards = document.getElementById('sMenuValCards');
    if (elCards) elCards.textContent = formatShortMan(ct) + ' · ' + autoCnt + '건';
    const elPresets = document.getElementById('sMenuValPresets');
    if (elPresets) elPresets.textContent = presetCnt + '개';

    const elChar = document.getElementById('sMenuValChar');
    if (elChar && window.PebblCharacter) {
      const cfg = PebblCharacter.getConfig();
      const preset = PebblCharacter.PRESETS.find(function (p) { return p.id === cfg.preset; });
      elChar.textContent = preset ? preset.name : '피블 3D';
    }
    const elSync = document.getElementById('sMenuValSync');
    if (elSync) {
      elSync.textContent = JoonAPI.getTransportMode() === 'demo' ? '체험 모드' : '연결됨';
    }
  }

  function showSettingsPage(pageId) {
    const target = SETTINGS_PAGE_TITLES[pageId] ? pageId : 'menu';
    document.querySelectorAll('#settingsModal .settings-page').forEach(function (el) {
      el.classList.toggle('active', el.id === 'settingsPage-' + target);
    });
    const titleEl = document.getElementById('settingsSheetTitle');
    if (titleEl) titleEl.textContent = SETTINGS_PAGE_TITLES[target];
    const backBtn = document.getElementById('settingsBackBtn');
    if (backBtn) backBtn.style.display = target === 'menu' ? 'none' : 'inline-flex';
    if (target === 'menu') refreshSettingsMenuSummaries();
    if (target === 'budget') syncWeeklyQuickChips();
    const sheet = document.querySelector('#settingsModal .sheet');
    if (sheet) sheet.scrollTop = 0;
  }

  function openSettingsModal() {
    if (!appData || !appData.settings) return;
    const s = appData.settings;
    document.getElementById('setWeeklyLimit').value = Math.round(Number(s.weeklyDebitLimit || 150000)).toLocaleString('ko-KR');
    document.getElementById('setPaydayDay').value = s.paydayDay;
    document.getElementById('setCmaGoal').value = Math.round(Number(s.cmaGoal || 3000000)).toLocaleString('ko-KR');
    document.getElementById('setCmaAdd').value = Math.round(Number(s.cmaPlannedAdd || 0)).toLocaleString('ko-KR');
    document.getElementById('setRevThresh').value = Math.round(Number(s.revolvingAlertThreshold || 2000000)).toLocaleString('ko-KR');
    document.getElementById('setRevPay').value = Math.round(Number(s.revolvingPlannedPay || 0)).toLocaleString('ko-KR');
    document.getElementById('setCardTarget').value = Math.round(Number(s.cardTarget || 300000)).toLocaleString('ko-KR');
    document.getElementById('setHyundaiNote').value = s.hyundaiNote || '';
    document.getElementById('setSamsungNote').value = s.samsungNote || '';
    document.getElementById('hyundaiAutoEditor').innerHTML = (s.hyundaiAutopay || []).map(buildAutopayRowHtml).join('');
    document.getElementById('samsungAutoEditor').innerHTML = (s.samsungAutopay || []).map(buildAutopayRowHtml).join('');
    document.getElementById('presetEditor').innerHTML = (s.quickPresets || []).map(buildPresetRowHtml).join('');
    showSettingsPage('menu');
    openModal('settingsModal');
  }

  function openConnectModal() {
    const cfg = JoonAPI.getConfig();
    document.getElementById('connectUrlInput').value = cfg.url || '';
    document.getElementById('connectPinInput').value = cfg.pin || '';
    document.getElementById('shareLinkWrap').style.display = cfg.url ? 'block' : 'none';
    openModal('connectModal');
  }

  /* ---------------- Personal Character Modal ---------------- */

  function refreshCharacterModalUi() {
    if (!window.PebblCharacter || !charModalDraft) return;
    const grid = document.getElementById('charPresetGrid');
    if (grid) {
      grid.innerHTML = PebblCharacter.PRESETS.map(function (p) {
        const active = charModalDraft.preset === p.id ? ' active' : '';
        return '<button type="button" class="char-preset-card' + active + '" data-char-preset="' + esc(p.id) + '">' +
          '<span class="char-preset-name">' + esc(p.name) + '</span>' +
          '<span class="char-preset-desc">' + esc(p.desc) + '</span>' +
        '</button>';
      }).join('');
    }
    const customPanel = document.getElementById('charCustomPanel');
    if (customPanel) customPanel.style.display = charModalDraft.preset === 'custom' ? 'block' : 'none';

    ['default', 'happy', 'steady', 'warn', 'danger'].forEach(function (k) {
      const st = document.getElementById('uploadStatus-' + k);
      if (!st) return;
      const has = !!(charModalDraft.customImages && charModalDraft.customImages[k]);
      st.textContent = has ? '등록됨' : '선택';
      st.classList.toggle('uploaded', has);
    });

    const previewEl = document.getElementById('charModalPreview');
    if (previewEl) {
      PebblCharacter.render(previewEl, 'steady', { size: 112, config: charModalDraft });
    }
  }

  function openCharacterModal() {
    if (!window.PebblCharacter) return;
    charModalDraft = JSON.parse(JSON.stringify(PebblCharacter.getConfig()));
    const nameInput = document.getElementById('charNameInput');
    const urlInput = document.getElementById('charModel3dUrl');
    if (nameInput) nameInput.value = charModalDraft.name || '';
    if (urlInput) urlInput.value = (charModalDraft.model3d && charModalDraft.model3d.url) || '';
    refreshCharacterModalUi();
    openModal('characterModal');
  }

  function resizeUploadedImage(file, maxSize, cb) {
    const reader = new FileReader();
    reader.onload = function (ev) {
      const img = new Image();
      img.onload = function () {
        const scale = Math.min(1, maxSize / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        try {
          cb(canvas.toDataURL('image/png'));
        } catch (err) {
          cb(ev.target.result);
        }
      };
      img.onerror = function () { showToast('이미지 파일을 읽을 수 없습니다.', true); };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  }

  /* ---------------- Event Wiring ---------------- */

  function bindEvents() {
    document.getElementById('brandHomeBtn').addEventListener('click', function () { switchTab('home'); });
    document.getElementById('refreshBtn').addEventListener('click', function () { loadData(true); });
    document.getElementById('openSettingsBtn').addEventListener('click', openSettingsModal);
    document.getElementById('syncChip').addEventListener('click', openConnectModal);
    document.getElementById('openConnectBannerBtn').addEventListener('click', openConnectModal);

    const openCharBtn = document.getElementById('openCharacterModalBtn');
    if (openCharBtn) openCharBtn.addEventListener('click', openCharacterModal);
    const charViewport = document.getElementById('characterViewport');
    if (charViewport) charViewport.addEventListener('click', openCharacterModal);

    const charPresetGrid = document.getElementById('charPresetGrid');
    if (charPresetGrid) {
      charPresetGrid.addEventListener('click', function (e) {
        const card = e.target.closest('[data-char-preset]');
        if (!card || !charModalDraft) return;
        charModalDraft.preset = card.getAttribute('data-char-preset');
        refreshCharacterModalUi();
      });
    }

    document.querySelectorAll('[data-char-upload]').forEach(function (input) {
      input.addEventListener('change', function (e) {
        const file = e.target.files && e.target.files[0];
        if (!file || !charModalDraft) return;
        const slot = input.getAttribute('data-char-upload');
        resizeUploadedImage(file, 320, function (dataUrl) {
          charModalDraft.customImages[slot] = dataUrl;
          charModalDraft.preset = 'custom';
          refreshCharacterModalUi();
          showToast('이미지를 미리보기에 반영했습니다.');
        });
        input.value = '';
      });
    });

    const clearCustomBtn = document.getElementById('clearCustomImagesBtn');
    if (clearCustomBtn) {
      clearCustomBtn.addEventListener('click', function () {
        if (!charModalDraft) return;
        charModalDraft.customImages = { default: '', happy: '', steady: '', warn: '', danger: '' };
        refreshCharacterModalUi();
        showToast('등록된 이미지를 초기화했습니다.');
      });
    }

    const charForm = document.getElementById('characterForm');
    if (charForm) {
      charForm.addEventListener('submit', function (e) {
        e.preventDefault();
        if (!window.PebblCharacter || !charModalDraft) return;
        const nameInput = document.getElementById('charNameInput');
        const urlInput = document.getElementById('charModel3dUrl');
        charModalDraft.name = nameInput ? nameInput.value.trim() : '';
        charModalDraft.model3d = charModalDraft.model3d || { url: '', clips: {} };
        charModalDraft.model3d.url = urlInput ? urlInput.value.trim() : '';
        PebblCharacter.saveConfig(charModalDraft);
        if (appData) renderCompanionStage(appData);
        closeModal('characterModal');
        showToast('캐릭터 설정을 저장했습니다.');
      });
    }

    document.getElementById('openQuickAddBtn').addEventListener('click', function () { openQuickAddModal(); });
    const homeQuickAddBtn = document.getElementById('homeQuickAddBtn');
    if (homeQuickAddBtn) homeQuickAddBtn.addEventListener('click', function () { openQuickAddModal(); });
    document.getElementById('homeSmsPasteBtn').addEventListener('click', openSmsModal);
    document.getElementById('ledgerSmsBtn').addEventListener('click', openSmsModal);
    document.getElementById('openSmsFromEntryBtn').addEventListener('click', openSmsModal);

    document.querySelectorAll('.nav-btn').forEach(function (btn) {
      btn.addEventListener('click', function () { switchTab(btn.getAttribute('data-tab')); });
    });

    document.getElementById('ledgerSubTabs').addEventListener('click', function (e) {
      const btn = e.target.closest('.sub-tab-btn');
      if (btn) switchSubView(btn.getAttribute('data-sub'));
    });

    document.getElementById('autopayToggle').addEventListener('change', function (e) {
      includeAutoPay = !!e.target.checked;
      try { localStorage.setItem(AUTOPAY_PREF_KEY, String(includeAutoPay)); } catch (err) {}
      if (appData) renderCardPerformance(appData);
    });

    // Month switcher & trend bars
    document.getElementById('prevMonthBtn').addEventListener('click', function () {
      if (!appData) return;
      const ms = appData.expenses.availableMonths || [];
      const i = ms.indexOf(selectedMonth);
      if (i >= 0 && i < ms.length - 1) { selectedMonth = ms[i + 1]; ensureMonthLoaded(selectedMonth); }
    });
    document.getElementById('nextMonthBtn').addEventListener('click', function () {
      if (!appData) return;
      const ms = appData.expenses.availableMonths || [];
      const i = ms.indexOf(selectedMonth);
      if (i > 0) { selectedMonth = ms[i - 1]; ensureMonthLoaded(selectedMonth); }
    });
    document.getElementById('monthlyTrendChart').addEventListener('click', function (e) {
      const btn = e.target.closest('.trend-col');
      if (btn) { selectedMonth = btn.getAttribute('data-month'); ensureMonthLoaded(selectedMonth); }
    });

    document.getElementById('ledgerSearch').addEventListener('input', function (e) {
      searchQuery = e.target.value || '';
      if (appData) renderFilteredLedger();
    });

    document.getElementById('catFilterRow').addEventListener('click', function (e) {
      const btn = e.target.closest('.chip-btn');
      if (!btn) return;
      catFilter = btn.getAttribute('data-cat');
      document.querySelectorAll('#catFilterRow .chip-btn').forEach(function (b) { b.classList.toggle('active', b === btn); });
      if (appData) renderFilteredLedger();
    });

    document.getElementById('payFilterRow').addEventListener('click', function (e) {
      const btn = e.target.closest('.chip-btn');
      if (!btn) return;
      payFilter = btn.getAttribute('data-pay');
      document.querySelectorAll('#payFilterRow .chip-btn').forEach(function (b) { b.classList.toggle('active', b === btn); });
      if (appData) renderFilteredLedger();
    });

    document.getElementById('exportCsvBtn').addEventListener('click', function () {
      const items = getSelectedMonthItems();
      if (!items.length) { showToast('내보낼 내역이 없습니다.', true); return; }
      JoonAPI.exportCsv(items, 'pebbl_' + selectedMonth + '.csv');
      showToast(selectedMonth + ' CSV 파일을 다운로드했습니다.');
    });

    // Ledger & Calendar list edit/delete delegation
    function handleTxListClick(e) {
      const del = e.target.closest('[data-del-row]');
      if (del) { e.stopPropagation(); requestDeleteExpense(Number(del.getAttribute('data-del-row'))); return; }
      const row = e.target.closest('[data-edit-row]');
      if (row) openEditEntryModal(Number(row.getAttribute('data-edit-row')));
    }
    document.getElementById('ledgerList').addEventListener('click', handleTxListClick);
    document.getElementById('calSelectedDayList').addEventListener('click', handleTxListClick);

    document.getElementById('calGrid').addEventListener('click', function (e) {
      const cell = e.target.closest('[data-cal-date]');
      if (!cell || !appData) return;
      selectedCalendarDate = cell.getAttribute('data-cal-date');
      renderCalendarView(getSelectedMonthItems(), appData.today);
    });
    document.getElementById('calQuickAddDayBtn').addEventListener('click', function () {
      openQuickAddModal(selectedCalendarDate);
    });

    // Fixed expenses actions (apply, edit, delete)
    function openFixedEditModal(fixId) {
      if (!appData) return;
      const list = (appData.settings && appData.settings.fixedExpenses) ? appData.settings.fixedExpenses : [];
      const found = list.find(function (f) { return f.id === fixId; });
      if (!found) return;
      document.getElementById('editFixId').value = found.id;
      document.getElementById('editFixName').value = found.name || '';
      document.getElementById('editFixAmount').value = Math.round(Number(found.amount || 0)).toLocaleString('ko-KR');
      document.getElementById('editFixDay').value = found.day || 15;
      ensureSelectOption(document.getElementById('editFixCategory'), found.category || '고정비(자동이체)');
      document.getElementById('editFixCategory').value = found.category || '고정비(자동이체)';
      ensureSelectOption(document.getElementById('editFixPayment'), found.paymentMethod || '계좌이체');
      document.getElementById('editFixPayment').value = found.paymentMethod || '계좌이체';
      openModal('fixedEditModal');
    }

    function deleteFixedExpenseById(fixId) {
      if (!appData) return;
      const list = (appData.settings && appData.settings.fixedExpenses) ? appData.settings.fixedExpenses : [];
      const found = list.find(function (f) { return f.id === fixId; });
      const label = found ? '"' + found.name + '" (' + fmtWon(found.amount) + ')' : '선택한 고정지출';
      openConfirm('고정지출 삭제', label + ' 항목을 월 고정지출 목록에서 삭제할까요?', '삭제', function () {
        closeModal('fixedEditModal');
        const nextList = list.filter(function (f) { return f.id !== fixId; });
        const nextSettings = Object.assign({}, appData.settings, { fixedExpenses: nextList });
        setSyncState('syncing', '고정지출 삭제 중');
        JoonAPI.invoke('saveSettings', [nextSettings]).then(function (data) {
          appData = data; saveLocalCache(data); renderAll(data);
          setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', '저장 완료');
          showToast('고정지출 항목이 삭제되었습니다.');
        }).catch(function (err) { setSyncState('error', '삭제 실패'); showToast(err.message || '삭제 실패', true); });
      });
    }

    document.getElementById('fixedExpenseList').addEventListener('click', function (e) {
      if (!appData) return;
      const list = (appData.settings && appData.settings.fixedExpenses) ? appData.settings.fixedExpenses : [];
      const applyBtn = e.target.closest('[data-apply-fix]');
      if (applyBtn) {
        e.stopPropagation();
        const found = list.find(function (f) { return f.id === applyBtn.getAttribute('data-apply-fix'); });
        if (found) applyFixedExpenses([found]);
        return;
      }
      const delBtn = e.target.closest('[data-del-fix]');
      if (delBtn) {
        e.stopPropagation();
        deleteFixedExpenseById(delBtn.getAttribute('data-del-fix'));
        return;
      }
      const editRow = e.target.closest('[data-edit-fix]');
      if (editRow) {
        openFixedEditModal(editRow.getAttribute('data-edit-fix'));
      }
    });

    const editFixAmt = document.getElementById('editFixAmount');
    editFixAmt.addEventListener('input', function () { formatCommaInput(editFixAmt); });
    document.getElementById('editFixDeleteBtn').addEventListener('click', function () {
      const id = document.getElementById('editFixId').value;
      if (id) deleteFixedExpenseById(id);
    });
    document.getElementById('fixedEditForm').addEventListener('submit', function (e) {
      e.preventDefault();
      if (!appData) return;
      const id = document.getElementById('editFixId').value;
      const name = document.getElementById('editFixName').value.trim();
      const amount = parseDigits(document.getElementById('editFixAmount').value);
      const day = Math.min(31, Math.max(1, Number(document.getElementById('editFixDay').value || 15)));
      const category = document.getElementById('editFixCategory').value;
      const paymentMethod = document.getElementById('editFixPayment').value;
      if (!name || amount <= 0) {
        showToast('항목명과 0원 이상의 금액을 입력해 주세요.', true);
        return;
      }
      const cur = (appData.settings && appData.settings.fixedExpenses) ? appData.settings.fixedExpenses.slice() : [];
      const nextList = cur.map(function (f) {
        return f.id === id ? { id: f.id, name: name, amount: amount, day: day, category: category, paymentMethod: paymentMethod } : f;
      });
      const nextSettings = Object.assign({}, appData.settings, { fixedExpenses: nextList });
      closeModal('fixedEditModal');
      setSyncState('syncing', '고정지출 수정 중');
      JoonAPI.invoke('saveSettings', [nextSettings]).then(function (data) {
        appData = data; saveLocalCache(data); renderAll(data);
        setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', '저장 완료');
        showToast('고정지출이 수정되었습니다.');
      }).catch(function (err) { setSyncState('error', '수정 실패'); showToast(err.message || '수정 실패', true); });
    });

    document.getElementById('bulkApplyFixedBtn').addEventListener('click', function () {
      if (!appData) return;
      const list = (appData.settings && appData.settings.fixedExpenses) ? appData.settings.fixedExpenses : [];
      const pending = list.filter(function (f) { return !isFixedAppliedInMonth(f, getSelectedMonthItems()); });
      applyFixedExpenses(pending);
    });

    document.getElementById('addFixedForm').addEventListener('submit', function (e) {
      e.preventDefault();
      if (!appData) return;
      const name = document.getElementById('fixName').value.trim();
      const amount = Number(document.getElementById('fixAmount').value || 0);
      const day = Math.min(31, Math.max(1, Number(document.getElementById('fixDay').value || 15)));
      const category = document.getElementById('fixCategory').value;
      const paymentMethod = document.getElementById('fixPayment').value;
      if (!name || amount <= 0) return;

      const cur = (appData.settings && appData.settings.fixedExpenses) ? appData.settings.fixedExpenses.slice() : [];
      cur.push({ id: 'fix_' + Date.now(), name: name, amount: amount, day: day, category: category, paymentMethod: paymentMethod });
      const nextSettings = Object.assign({}, appData.settings, { fixedExpenses: cur });
      setSyncState('syncing', '고정지출 저장 중');
      JoonAPI.invoke('saveSettings', [nextSettings]).then(function (data) {
        appData = data; saveLocalCache(data); renderAll(data);
        document.getElementById('fixName').value = '';
        document.getElementById('fixAmount').value = '';
        setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', '저장 완료');
        showToast('고정지출이 등록되었습니다.');
      }).catch(function (err) { showToast(err.message || '저장 실패', true); });
    });

    // NL 1-line quick parser
    const nlInput = document.getElementById('nlInput');
    const nlPreview = document.getElementById('nlPreview');
    nlInput.addEventListener('input', function () {
      const parsed = JoonParser.parseNaturalLine(nlInput.value, appData && appData.today);
      if (parsed && (parsed.amount > 0 || parsed.item)) {
        nlPreview.style.display = 'block';
        nlPreview.textContent = '인식됨: ' + parsed.date.slice(5) + ' · ' + (parsed.item || '항목') + ' · ' + (parsed.amount > 0 ? fmtWon(parsed.amount) : '금액 미정') + ' · ' + parsed.paymentMethod;
      } else {
        nlPreview.style.display = 'none';
      }
    });
    document.getElementById('nlApplyBtn').addEventListener('click', function () {
      const parsed = JoonParser.parseNaturalLine(nlInput.value, appData && appData.today);
      if (!parsed) return;
      applyNaturalParsed(parsed);
      showToast('한 줄 입력이 폼에 반영되었습니다.');
    });
    nlInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        const parsed = JoonParser.parseNaturalLine(nlInput.value, appData && appData.today);
        if (parsed) { applyNaturalParsed(parsed); showToast('한 줄 입력이 반영되었습니다.'); }
      }
    });

    // SMS Bulk Parser events
    document.getElementById('smsSampleBtn').addEventListener('click', function () {
      const md = ((appData && appData.today) || '2026-12-22').slice(5).replace('-', '/');
      document.getElementById('smsRawTextarea').value =
        '[Web발신]\n삼성카드3278 승인 천*준\n14,800원 일시불\n' + md + ' 12:25 샐러디 강남점\n누적 287,640원\n\n' +
        '[Web발신]\n체크카드 출금\n4,500원\n' + md + ' 13:10 메가MGC커피\n잔액 480,500원\n\n' +
        '[Web발신]\n현대카드4318 승인취소\n29,000원 일시불\n' + md + ' 테스트가맹점';
    });

    document.getElementById('smsParseBtn').addEventListener('click', function () {
      const raw = document.getElementById('smsRawTextarea').value.trim();
      if (!raw) { showToast('문자나 명세서 내용을 붙여넣어 주세요.', true); return; }
      smsDraftItems = JoonParser.parseBulkSmsAndStatement(raw, appData && appData.today, getAllLoadedExpenses());
      if (!smsDraftItems.length) { showToast('금액이 포함된 결제 내역을 찾지 못했습니다.', true); return; }
      document.getElementById('smsStepInput').style.display = 'none';
      document.getElementById('smsStepReview').style.display = 'block';
      renderSmsReview();
    });

    document.getElementById('smsBackBtn').addEventListener('click', function () {
      document.getElementById('smsStepReview').style.display = 'none';
      document.getElementById('smsStepInput').style.display = 'block';
    });

    document.getElementById('smsReviewList').addEventListener('input', function (e) {
      const card = e.target.closest('[data-sms-idx]');
      if (!card) return;
      const it = smsDraftItems[Number(card.getAttribute('data-sms-idx'))];
      if (!it) return;
      it.checked = card.querySelector('.sms-chk').checked;
      it.item = card.querySelector('.sms-item-name').value.trim();
      it.amount = Number(card.querySelector('.sms-item-amt').value || 0);
      it.category = card.querySelector('.sms-item-cat').value;
      it.paymentMethod = card.querySelector('.sms-item-pay').value;
      card.classList.toggle('unchecked', !it.checked);
      const checkedItems = smsDraftItems.filter(function (x) { return x.checked; });
      const total = checkedItems.reduce(function (s, x) { return s + Number(x.amount || 0); }, 0);
      document.getElementById('smsReviewSummary').textContent = checkedItems.length + '건 선택 · 합계 ' + fmtWon(total);
      document.getElementById('smsSaveAllBtn').disabled = !checkedItems.length;
      document.getElementById('smsSaveAllBtn').textContent = checkedItems.length + '건 한 번에 저장';
    });

    document.getElementById('smsSaveAllBtn').addEventListener('click', function () {
      const selected = smsDraftItems.filter(function (x) { return x.checked && x.item && x.amount > 0; });
      if (!selected.length) return;
      closeModal('smsModal');
      setSyncState('syncing', selected.length + '건 저장 중');
      JoonAPI.invoke('batchAddExpenses', [selected]).then(function (data) {
        appData = data;
        saveLocalCache(data);
        renderAll(data);
        setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', JoonAPI.getTransportMode() === 'demo' ? '체험 모드' : '시트 ' + (data.updatedAt || '').slice(11, 16));
        showToast(selected.length + '건이 시트에 한 번에 저장되었습니다.');
      }).catch(function (err) {
        setSyncState('error', '일괄 저장 실패');
        showToast('저장 실패: ' + (err.message || err), true);
      });
    });

    // Entry modal form
    document.getElementById('entryTypeSeg').addEventListener('click', function (e) {
      const btn = e.target.closest('.seg-btn');
      if (btn) setEntryTypeUI(btn.getAttribute('data-type'));
    });

    document.getElementById('entryCategory').addEventListener('change', function (e) {
      const val = e.target.value;
      const pay = document.getElementById('entryPayment');
      if (val.indexOf('현대') !== -1) pay.value = '현대카드 4318';
      else if (val.indexOf('삼성') !== -1) pay.value = '삼성카드 3278';
      else if (val.indexOf('자동이체') !== -1 || val === '비상금/저축' || val === '부채 상환' || val === '소득') pay.value = '계좌이체';
    });

    document.getElementById('quickPresetRow').addEventListener('click', function (e) {
      const chip = e.target.closest('[data-preset-idx]');
      if (!chip) return;
      const p = (document.getElementById('quickPresetRow')._presets || [])[Number(chip.getAttribute('data-preset-idx'))];
      if (!p) return;
      document.getElementById('entryItem').value = p.item;
      if (p.amount > 0) document.getElementById('entryAmount').value = Math.round(p.amount).toLocaleString('ko-KR');
      ensureSelectOption(document.getElementById('entryCategory'), p.category);
      document.getElementById('entryCategory').value = p.category;
      ensureSelectOption(document.getElementById('entryPayment'), p.paymentMethod);
      document.getElementById('entryPayment').value = p.paymentMethod;
      const rt = JoonParser.detectCategoryAndType(p.category, p.paymentMethod).recordType;
      document.querySelectorAll('#entryTypeSeg .seg-btn').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-type') === rt); });
    });

    const amtInput = document.getElementById('entryAmount');
    amtInput.addEventListener('input', function () { formatCommaInput(amtInput); });
    document.getElementById('quickAmtRow').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-add]');
      if (!btn) return;
      const add = btn.getAttribute('data-add');
      amtInput.value = add === 'CLEAR' ? '' : (parseDigits(amtInput.value) + Number(add)).toLocaleString('ko-KR');
      amtInput.focus();
    });
    document.getElementById('entryForm').addEventListener('submit', handleEntrySubmit);
    document.getElementById('entryDeleteBtn').addEventListener('click', function () {
      const r = Number(document.getElementById('entryRowIndex').value);
      if (r) requestDeleteExpense(r);
    });

    // ISA Donut, Payday Checklist, Account Modal
    function handleEtfSelect(e) {
      const t = e.target.closest('[data-etf-idx]');
      if (!t || !appData) return;
      const idx = Number(t.getAttribute('data-etf-idx'));
      highlightedEtfIdx = highlightedEtfIdx === idx ? -1 : idx;
      renderIsaTab(appData);
    }
    document.getElementById('isaDonutSvg').addEventListener('click', handleEtfSelect);
    document.getElementById('isaDonutLegend').addEventListener('click', handleEtfSelect);
    document.getElementById('etfCardList').addEventListener('click', handleEtfSelect);

    document.getElementById('paydayList').addEventListener('change', function (e) {
      const cb = e.target.closest('[data-pay-idx]');
      if (!cb || !appData) return;
      const mk = appData.expenses.monthSummary.month;
      const checks = getPaydayChecks(mk);
      checks[cb.getAttribute('data-pay-idx')] = cb.checked;
      try { localStorage.setItem(PAYDAY_CHECK_PREFIX + mk, JSON.stringify(checks)); } catch (err) {}
      renderAssetsTab(appData);
    });

    document.getElementById('accountEditList').addEventListener('click', function (e) {
      if (e.target.closest('[data-open-isa]')) {
        switchTab('isa');
        return;
      }
      const r = e.target.closest('[data-acc-row]');
      if (r) openAccountEditModal(Number(r.getAttribute('data-acc-row')));
    });

    const accAmt = document.getElementById('editAccAmount');
    accAmt.addEventListener('input', function () { formatCommaInput(accAmt); });
    document.getElementById('accDeltaRow').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-delta]');
      if (btn) accAmt.value = Math.max(0, parseDigits(accAmt.value) + Number(btn.getAttribute('data-delta'))).toLocaleString('ko-KR');
    });
    document.getElementById('accountEditForm').addEventListener('submit', function (e) {
      e.preventDefault();
      const row = Number(document.getElementById('editAccRow').value);
      const val = parseDigits(accAmt.value);
      closeModal('accountModal');
      setSyncState('syncing', '잔액 수정 중');
      JoonAPI.invoke('updateAccountBalance', [row, val]).then(function (data) {
        appData = data; saveLocalCache(data); renderAll(data);
        setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', '반영 완료');
        showToast('계좌 잔액이 반영되었습니다.');
      }).catch(function (err) { setSyncState('error', '수정 실패'); showToast(err.message || '수정 실패', true); });
    });

    // Settings Modal (Multi-Page Editorial Hub)
    document.getElementById('settingsModal').addEventListener('click', function (e) {
      const nav = e.target.closest('[data-settings-nav]');
      if (nav) {
        showSettingsPage(nav.getAttribute('data-settings-nav'));
        return;
      }
    });
    document.getElementById('settingsBackBtn').addEventListener('click', function () {
      showSettingsPage('menu');
    });
    document.getElementById('settingsOpenCharBtn').addEventListener('click', function () {
      closeModal('settingsModal');
      openCharacterModal();
    });
    document.getElementById('settingsOpenConnectBtn').addEventListener('click', function () {
      closeModal('settingsModal');
      openConnectModal();
    });
    document.getElementById('settingsCardTabs').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-scard]');
      if (!btn) return;
      const card = btn.getAttribute('data-scard');
      document.querySelectorAll('#settingsCardTabs .sub-tab-btn').forEach(function (b) {
        b.classList.toggle('active', b === btn);
      });
      document.querySelectorAll('#settingsPage-cards .s-card-pane').forEach(function (p) {
        p.classList.toggle('active', p.id === 'sCardPane-' + card);
      });
    });
    document.getElementById('weeklyQuickStrip').addEventListener('click', function (e) {
      const chip = e.target.closest('[data-set-target]');
      if (!chip) return;
      const target = document.getElementById(chip.getAttribute('data-set-target'));
      if (target) {
        target.value = Number(chip.getAttribute('data-set-val')).toLocaleString('ko-KR');
        syncWeeklyQuickChips();
      }
    });
    document.getElementById('settingsForm').addEventListener('input', function (e) {
      if (e.target.matches('[data-comma="1"]')) {
        formatCommaInput(e.target);
        if (e.target.id === 'setWeeklyLimit') syncWeeklyQuickChips();
      }
    });
    document.getElementById('addHyundaiAutoBtn').addEventListener('click', function () {
      const el = document.getElementById('hyundaiAutoEditor');
      el.insertAdjacentHTML('beforeend', buildAutopayRowHtml({}));
      const last = el.querySelector('.s-dyn-row:last-child .ap-name');
      if (last) last.focus();
    });
    document.getElementById('addSamsungAutoBtn').addEventListener('click', function () {
      const el = document.getElementById('samsungAutoEditor');
      el.insertAdjacentHTML('beforeend', buildAutopayRowHtml({}));
      const last = el.querySelector('.s-dyn-row:last-child .ap-name');
      if (last) last.focus();
    });
    document.getElementById('addPresetBtn').addEventListener('click', function () {
      const el = document.getElementById('presetEditor');
      el.insertAdjacentHTML('beforeend', buildPresetRowHtml({}));
      const last = el.querySelector('.s-dyn-row:last-child .pr-item');
      if (last) last.focus();
    });
    document.getElementById('settingsForm').addEventListener('click', function (e) {
      const d = e.target.closest('[data-remove-row]');
      if (d) d.closest('.s-dyn-row').remove();
    });
    document.getElementById('settingsForm').addEventListener('submit', function (e) {
      e.preventDefault();
      function collectAuto(id) {
        return Array.from(document.querySelectorAll('#' + id + ' .s-dyn-row')).map(function (r) {
          const name = r.querySelector('.ap-name').value.trim();
          const amt = parseDigits(r.querySelector('.ap-amt').value);
          const kw = r.querySelector('.ap-kw').value.trim();
          return name ? { name: name, amount: amt, keywords: kw ? kw.split(',').map(function (k) { return k.trim(); }).filter(Boolean) : [name.toLowerCase()] } : null;
        }).filter(Boolean);
      }
      const presets = Array.from(document.querySelectorAll('#presetEditor .s-dyn-row')).map(function (r) {
        const item = r.querySelector('.pr-item').value.trim();
        const amt = parseDigits(r.querySelector('.pr-amt').value);
        const pay = r.querySelector('.pr-pay').value;
        if (!item) return null;
        const isSav = /저축|CMA|비상금/.test(item);
        return { label: item.slice(0, 8), item: item, amount: amt, category: isSav ? '비상금/저축' : '변동 생활비', paymentMethod: pay };
      }).filter(Boolean);

      const pd = Math.min(31, Math.max(1, Number(document.getElementById('setPaydayDay').value || 24)));
      const payload = Object.assign({}, appData.settings, {
        weeklyDebitLimit: parseDigits(document.getElementById('setWeeklyLimit').value) || 150000,
        paydayDay: pd,
        cmaGoal: parseDigits(document.getElementById('setCmaGoal').value) || 3000000,
        cmaPlannedAdd: parseDigits(document.getElementById('setCmaAdd').value),
        revolvingAlertThreshold: parseDigits(document.getElementById('setRevThresh').value) || 2000000,
        revolvingPlannedPay: parseDigits(document.getElementById('setRevPay').value),
        cardTarget: parseDigits(document.getElementById('setCardTarget').value) || 300000,
        hyundaiNote: document.getElementById('setHyundaiNote').value.trim(),
        samsungNote: document.getElementById('setSamsungNote').value.trim(),
        hyundaiAutopay: collectAuto('hyundaiAutoEditor'),
        samsungAutopay: collectAuto('samsungAutoEditor'),
        quickPresets: presets
      });
      closeModal('settingsModal');
      setSyncState('syncing', '설정 저장 중');
      JoonAPI.invoke('saveSettings', [payload]).then(function (data) {
        appData = data; saveLocalCache(data); renderAll(data);
        setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', '설정 반영');
        showToast('규칙과 예산 설정이 저장되었습니다.');
      }).catch(function (err) { setSyncState('error', '저장 실패'); showToast(err.message || '설정 저장 실패', true); });
    });

    // Connect / Multi-device Share / PIN Modal
    document.getElementById('connectForm').addEventListener('submit', function (e) {
      e.preventDefault();
      const url = document.getElementById('connectUrlInput').value.trim();
      const pin = document.getElementById('connectPinInput').value.trim();
      if (!/^https:\/\/script\.google\.com\/macros\/s\//.test(url)) {
        showToast('올바른 Google Apps Script /exec 주소를 입력해 주세요.', true);
        return;
      }
      const btn = document.getElementById('connectTestBtn');
      btn.disabled = true;
      btn.textContent = '연결 확인 중...';
      JoonAPI.callGasApi('getDashboardData', [true], url, pin).then(function (data) {
        JoonAPI.saveConfig(url, pin);
        appData = data;
        saveLocalCache(data);
        closeModal('connectModal');
        updateConnectionBanner();
        renderAll(data);
        setSyncState('idle', '시트 ' + (data.updatedAt || '').slice(11, 16));
        showToast('내 구글 스프레드시트와 연결되었습니다!');
      }).catch(function (err) {
        showToast('연결 실패: ' + (err.message || err), true);
      }).finally(function () {
        btn.disabled = false;
        btn.textContent = '연결 테스트 및 저장';
      });
    });

    document.getElementById('copyShareLinkBtn').addEventListener('click', function () {
      const link = JoonAPI.buildShareConnectLink();
      if (!link) return;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(link).then(function () { showToast('다른 기기 연결 링크가 복사되었습니다!'); });
      } else {
        prompt('아래 링크를 복사해 다른 기기에서 여세요:', link);
      }
    });

    document.getElementById('pinForm').addEventListener('submit', function (e) {
      e.preventDefault();
      const cur = document.getElementById('pinCurrentInput').value.trim();
      const next = document.getElementById('pinNewInput').value.trim();
      JoonAPI.callGasApi('setPin', [cur, next]).then(function () {
        const cfg = JoonAPI.getConfig();
        JoonAPI.saveConfig(cfg.url, next);
        document.getElementById('connectPinInput').value = next;
        document.getElementById('pinCurrentInput').value = '';
        document.getElementById('pinNewInput').value = '';
        showToast(next ? '개인 PIN이 설정되었습니다.' : 'PIN 잠금이 해제되었습니다.');
      }).catch(function (err) { showToast(err.message || 'PIN 변경 실패', true); });
    });

    document.getElementById('disconnectBtn').addEventListener('click', function () {
      JoonAPI.saveConfig('', '');
      try { localStorage.removeItem(LOCAL_CACHE_KEY); } catch (e) {}
      closeModal('connectModal');
      loadData(false);
      showToast('연결이 해제되어 체험 모드로 전환되었습니다.');
    });

    // Global modal & dialog closers
    document.querySelectorAll('[data-close-modal]').forEach(function (btn) {
      btn.addEventListener('click', function () { closeModal(btn.getAttribute('data-close-modal')); });
    });
    document.querySelectorAll('.modal-backdrop').forEach(function (bg) {
      bg.addEventListener('click', function (e) { if (e.target === bg) { bg.classList.remove('open'); syncBodyScrollLock(); } });
    });
    document.getElementById('confirmCancelBtn').addEventListener('click', closeConfirm);
    document.getElementById('confirmOkBtn').addEventListener('click', function () {
      const cb = pendingConfirmCallback;
      closeConfirm();
      if (cb) cb();
    });
    document.getElementById('confirmDialog').addEventListener('click', function (e) { if (e.target === this) closeConfirm(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop.open').forEach(function (m) { m.classList.remove('open'); });
        closeConfirm();
      }
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    initTheme();
    const autoConnected = JoonAPI.checkHashAutoConnect();
    bindEvents();
    updateConnectionBanner();

    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
    }

    if (autoConnected) {
      showToast('다른 기기 연결 링크를 인식했습니다. 시트를 불러오는 중...');
    }

    const cached = readLocalCache();
    if (cached && cached.version === 4 && JoonAPI.getTransportMode() !== 'demo') {
      appData = cached;
      renderAll(cached);
      setSyncState('syncing', '시트 동기화 중');
    }
    loadData(false);
  });
})();
