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
  let isaScanDraftItems = [];
  let toastTimer = null;
  let pendingConfirmCallback = null;
  let currentFinancialState = 'steady';
  let charModalDraft = null;
  let firebaseAuthAttached = false;
  let onboardingPromptedThisSession = false;
  let loadRequestId = 0;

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
    if (Math.abs(v) >= 100000000) {
      const eok = v / 100000000;
      return (Number.isInteger(eok) ? eok.toLocaleString('ko-KR') : Number(eok.toFixed(2)).toLocaleString('ko-KR')) + '억';
    }
    if (Math.abs(v) >= 10000) {
      const man = v / 10000;
      return (man % 1 === 0 ? Math.round(man).toLocaleString('ko-KR') : Number(man.toFixed(1)).toLocaleString('ko-KR')) + '만';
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

  /* ---------------- Theme (System / Light / Dark) ---------------- */

  const THEME_PREF_KEY = 'pebbl_theme';
  const themeMediaQuery = (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)')) || null;

  function getStoredThemePref() {
    try {
      const v = localStorage.getItem(THEME_PREF_KEY);
      if (v === 'light' || v === 'dark') return v;
    } catch (e) {}
    return 'system';
  }

  function resolveEffectiveTheme(pref) {
    if (pref === 'dark' || pref === 'light') return pref;
    return (themeMediaQuery && themeMediaQuery.matches) ? 'dark' : 'light';
  }

  function syncThemeControlUI() {
    const pref = getStoredThemePref();
    const sysDark = !!(themeMediaQuery && themeMediaQuery.matches);
    const subEl = document.getElementById('themeCurrentSub');
    if (subEl) {
      if (pref === 'system') subEl.textContent = '기기 설정 따름 (현재 ' + (sysDark ? '다크' : '라이트') + ')';
      else if (pref === 'dark') subEl.textContent = '항상 다크 모드로 표시';
      else subEl.textContent = '항상 라이트 모드로 표시';
    }
    document.querySelectorAll('#themeSegControl [data-theme-pref]').forEach(function (btn) {
      const isAct = btn.getAttribute('data-theme-pref') === pref;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
    });
  }

  function applyTheme(pref) {
    const normalized = (pref === 'light' || pref === 'dark') ? pref : 'system';
    const effective = resolveEffectiveTheme(normalized);
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.content = normalized === 'system' ? 'light dark' : normalized;
    document.documentElement.setAttribute('data-theme', effective);
    const tc = document.querySelector('meta[name="theme-color"]');
    if (tc) tc.content = effective === 'dark' ? '#111315' : '#F5F4F0';
    syncThemeControlUI();
    if (window.PebblCharacter && appData) {
      const growth = PebblCharacter.computeGrowth(appData);
      const vp = document.getElementById('characterViewport');
      if (vp) PebblCharacter.render(vp, currentFinancialState, { size: 128, level: growth.level });
      const roomDlg = document.getElementById('characterRoomDialog');
      if (roomDlg && roomDlg.open && charModalDraft) refreshCharacterRoomUi();
    }
  }

  function setThemePreference(pref) {
    const normalized = (pref === 'light' || pref === 'dark') ? pref : 'system';
    try {
      if (normalized === 'system') localStorage.removeItem(THEME_PREF_KEY);
      else localStorage.setItem(THEME_PREF_KEY, normalized);
    } catch (e) {}
    applyTheme(normalized);
  }

  function dismissBootLoader() {
    const el = document.getElementById('bootLoader');
    if (!el || el.classList.contains('hidden')) return;
    el.classList.add('hidden');
    el.setAttribute('aria-hidden', 'true');
  }

  function initTheme() {
    applyTheme(getStoredThemePref());
    if (themeMediaQuery) {
      const onMediaChange = function () {
        if (getStoredThemePref() === 'system') applyTheme('system');
        else syncThemeControlUI();
      };
      if (typeof themeMediaQuery.addEventListener === 'function') themeMediaQuery.addEventListener('change', onMediaChange);
      else if (typeof themeMediaQuery.addListener === 'function') themeMediaQuery.addListener(onMediaChange);
    }
    window.addEventListener('storage', function (e) {
      if (e.key === THEME_PREF_KEY) applyTheme(getStoredThemePref());
    });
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
    const roomDlg = document.getElementById('characterRoomDialog');
    const el = (roomDlg && roomDlg.open && document.getElementById('roomToast')) || document.getElementById('toast');
    el.textContent = msg;
    el.classList.toggle('error', !!isError);
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, isError ? 3400 : 2600);
  }

  function syncBodyScrollLock() {
    // Scroll containment is handled via CSS overscroll-behavior on backdrops/sheets
    // without toggling overflow on html/body (prevents double scrollbars and layout shifts).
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

  let activeTab = 'home';

  function switchTab(tabName) {
    activeTab = tabName || 'home';
    document.querySelectorAll('.tab-panel').forEach(function (p) {
      p.classList.toggle('active', p.id === 'tab-' + tabName);
    });
    document.querySelectorAll('.nav-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-tab') === tabName);
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if ((activeTab === 'home' || activeTab === 'isa' || activeTab === 'assets') && (Date.now() - lastQuoteFetchAt >= 8000)) {
      fetchLiveQuotes({ manual: false });
    }
  }

  function syncLedgerSearchVisibility() {
    const box = document.querySelector('#tab-ledger .search-box');
    if (box) box.style.display = activeSubView === 'list' ? '' : 'none';
  }

  function switchSubView(subName) {
    activeSubView = subName;
    document.querySelectorAll('#ledgerSubTabs .sub-tab-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-sub') === subName);
    });
    document.querySelectorAll('.sub-view').forEach(function (v) {
      v.classList.toggle('active', v.id === 'sub-' + subName);
    });
    syncLedgerSearchVisibility();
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

  /* ---------------- Cloud & Dynamic Mode Helpers ---------------- */

  function isEditableCustomMode() {
    const mode = JoonAPI.getTransportMode();
    return mode === 'firebase' || mode === 'demo';
  }

  function coerceRowId(val) {
    const mode = JoonAPI.getTransportMode();
    const s = String(val == null ? '' : val);
    if ((mode === 'gas_api' || mode === 'gas_native') && /^\d+$/.test(s)) return Number(s);
    return s;
  }

  function syncLabelFromData(data) {
    const mode = JoonAPI.getTransportMode();
    const hhmm = (data && data.updatedAt) ? String(data.updatedAt).slice(11, 16) : '';
    if (mode === 'demo') return '체험 모드';
    if (mode === 'firebase') return hhmm ? ('클라우드 ' + hhmm) : '클라우드 동기화';
    return (data && data.fromCache ? '캐시 ' : '시트 ') + hhmm;
  }

  function getConfiguredCardNames(data) {
    const s = data && data.settings ? data.settings : null;
    if (s && Array.isArray(s.cards)) {
      return s.cards.map(function (c) { return String(c && c.name ? c.name : '').trim(); }).filter(Boolean);
    }
    return ['신용카드 A', '신용카드 B'];
  }

  function resolveConfiguredPaymentMethod(parsedPm, data) {
    const raw = String(parsedPm || '').trim();
    if (!raw) return '체크/생활비';
    const cardNames = getConfiguredCardNames(data || appData);
    if (!cardNames.length) return raw;

    const rawLow = raw.toLowerCase();
    // Exact match with a configured card
    for (let i = 0; i < cardNames.length; i++) {
      if (cardNames[i].toLowerCase() === rawLow) return cardNames[i];
    }
    // Generic "신용카드 A" returned by parser when user only wrote "카드" / "신용카드"
    if (raw === '신용카드 A' && cardNames.indexOf('신용카드 A') === -1) {
      return cardNames[0];
    }
    // Partial / brand prefix match (e.g., "삼성카드" <-> "삼성 iD 카드" or "현대카드" <-> "현대 M")
    const brandToken = rawLow.replace(/카드$/g, '').trim();
    if (brandToken.length >= 2 && brandToken !== '신용' && brandToken !== '체크') {
      const matched = cardNames.filter(function (nm) {
        const nl = nm.toLowerCase();
        return nl.indexOf(brandToken) !== -1 || rawLow.indexOf(nl.replace(/카드$/g, '').trim()) !== -1;
      });
      if (matched.length === 1) return matched[0];
    }
    return raw;
  }

  function isPaymentMatchedToConfiguredCard(pm, data) {
    const raw = String(pm || '').trim().toLowerCase();
    if (!raw) return false;
    const cardNames = getConfiguredCardNames(data || appData);
    const shortCounts = {};
    cardNames.forEach(function (nm) {
      const sk = nm.toLowerCase().split(/\s+/)[0];
      if (sk) shortCounts[sk] = (shortCounts[sk] || 0) + 1;
    });
    return cardNames.some(function (nm) {
      const nl = nm.toLowerCase();
      const sk = nl.split(/\s+/)[0];
      const useShort = sk.length >= 2 && shortCounts[sk] === 1 && sk !== '신용카드' && sk !== '카드';
      return raw.indexOf(nl) !== -1 || (useShort && raw.indexOf(sk) !== -1);
    });
  }

  function getDynamicPaymentMethods(data) {
    const methods = ['체크/생활비'];
    const cardNames = getConfiguredCardNames(data);
    cardNames.forEach(function (nm) {
      if (nm && methods.indexOf(nm) === -1) methods.push(nm);
    });
    ['계좌이체', '현금'].forEach(function (m) {
      if (methods.indexOf(m) === -1) methods.push(m);
    });
    // Include any payment methods actually recorded in loaded transactions (e.g., NL/SMS detected cards)
    const txItems = (data && data.expenses && Array.isArray(data.expenses.items) ? data.expenses.items : []).concat(extraExpenses || []);
    txItems.forEach(function (it) {
      const pm = String(it && it.paymentMethod ? it.paymentMethod : '').trim();
      if (pm && methods.indexOf(pm) === -1) methods.push(pm);
    });
    return methods;
  }

  function syncDynamicPaymentUI(data) {
    const methods = getDynamicPaymentMethods(data);
    ['entryPayment', 'fixPayment', 'editFixPayment'].forEach(function (selId) {
      const sel = document.getElementById(selId);
      if (!sel) return;
      const prev = sel.value;
      sel.innerHTML = methods.map(function (m) {
        return '<option value="' + esc(m) + '">' + esc(m) + '</option>';
      }).join('');
      if (prev) {
        ensureSelectOption(sel, prev);
        sel.value = prev;
      }
    });

    const payRow = document.getElementById('payFilterRow');
    if (payRow) {
      const chips = [{ val: 'ALL', label: '결제수단 전체' }];
      methods.forEach(function (m) {
        const key = m === '체크/생활비' ? '체크' : m;
        const label = m === '체크/생활비' ? '체크카드' : (m.length > 10 ? m.slice(0, 10) : m);
        chips.push({ val: key, label: label });
      });
      if (!chips.some(function (c) { return c.val === payFilter; })) payFilter = 'ALL';
      payRow.innerHTML = chips.map(function (c) {
        return '<button type="button" class="chip-btn ' + (payFilter === c.val ? 'active' : '') + '" data-pay="' + esc(c.val) + '">' + esc(c.label) + '</button>';
      }).join('');
    }
  }

  function refreshCloudAccountUI() {
    const mode = JoonAPI.getTransportMode();
    const banner = document.getElementById('connectBanner');
    if (banner) banner.style.display = mode === 'demo' ? 'flex' : 'none';

    const fbUser = (window.PebblFirebase && window.PebblFirebase.getCurrentUser) ? window.PebblFirebase.getCurrentUser() : null;
    const outBox = document.getElementById('cloudSignedOutBox');
    const inBox = document.getElementById('cloudSignedInBox');
    if (outBox && inBox) {
      outBox.style.display = fbUser ? 'none' : 'block';
      inBox.style.display = fbUser ? 'block' : 'none';
      if (fbUser) {
        const nameEl = document.getElementById('cloudUserName');
        const emailEl = document.getElementById('cloudUserEmail');
        const badgeEl = document.getElementById('cloudModeBadge');
        const switchBtn = document.getElementById('switchToCloudModeBtn');
        if (nameEl) nameEl.textContent = fbUser.displayName || '피블 사용자';
        if (emailEl) emailEl.textContent = fbUser.email || '';
        if (badgeEl) badgeEl.textContent = mode === 'firebase' ? '클라우드 동기화 중' : '시트 모드 사용 중';
        if (switchBtn) switchBtn.style.display = mode === 'firebase' ? 'none' : 'block';
      }
    }

    const elSync = document.getElementById('sMenuValSync');
    if (elSync) {
      elSync.textContent = mode === 'firebase' ? 'Google 클라우드' : (mode === 'demo' ? '체험 모드' : '시트 연결됨');
    }
  }

  /* ---------------- Data Loading ---------------- */

  function updateConnectionBanner() {
    refreshCloudAccountUI();
  }

  function loadData(forceRefresh) {
    updateConnectionBanner();
    const mode = JoonAPI.getTransportMode();
    const reqId = ++loadRequestId;
    setSyncState('syncing', mode === 'demo' ? '체험 로딩' : (forceRefresh ? '새로고침 중' : (mode === 'firebase' ? '클라우드 동기화 중' : '동기화 중')));

    JoonAPI.invoke('getDashboardData', [!!forceRefresh]).then(function (data) {
      if (reqId !== loadRequestId) return;
      appData = data;
      extraExpenses = [];
      loadedOlderMonths = {};
      allOlderLoaded = false;
      if (!selectedMonth) selectedMonth = data.expenses.monthSummary.month;
      saveLocalCache(data);
      renderAll(data);
      dismissBootLoader();
      setSyncState(mode === 'demo' ? 'demo' : 'idle', syncLabelFromData(data));
      if (forceRefresh) showToast('최신 데이터로 갱신되었습니다.');

      if (mode === 'firebase' && data && data.onboarded === false && !onboardingPromptedThisSession) {
        onboardingPromptedThisSession = true;
        openOnboardingModal();
      }
      ensureLiveQuoteLoop();
      setTimeout(function () {
        fetchLiveQuotes({ manual: false, forcePersist: !!forceRefresh });
      }, 350);
    }).catch(function (err) {
      if (reqId !== loadRequestId) return;
      dismissBootLoader();
      setSyncState('error', err.code === 'PIN_REQUIRED' || err.code === 'INVALID_PIN' ? 'PIN 필요' : '연결 오류');
      showToast(err.message || '불러오기 실패', true);
      if (err.code === 'PIN_REQUIRED' || err.code === 'INVALID_PIN') {
        openConnectModal();
      }
    });
  }

  /* ---------------- Live 10-Second Stock/ETF Quotes ---------------- */
  const LIVE_QUOTE_INTERVAL_MS = 10000;
  const QUOTE_PERSIST_COOLDOWN_MS = 180000;
  let liveQuoteTimer = null;
  let liveQuoteInFlight = false;
  let lastQuoteFetchAt = 0;
  let lastQuotePersistAt = 0;

  function formatHhMmSs(dt) {
    const d = dt || new Date();
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0');
  }

  function setLiveQuoteUI(state, labelText) {
    const btn = document.getElementById('refreshQuotesBtn');
    const dot = document.getElementById('liveQuoteDot');
    const txt = document.getElementById('liveQuoteStatus');
    if (btn) btn.classList.toggle('loading', state === 'loading');
    if (dot) dot.classList.toggle('active', state === 'live');
    if (txt && labelText) txt.textContent = labelText;
  }

  function applyLiveQuotesToAppData(quotesMap) {
    if (!appData || !appData.isa || !Array.isArray(appData.isa.etfs) || !quotesMap) return { changedCount: 0, updates: [] };
    const etfs = appData.isa.etfs;
    const updates = [];
    let changedCount = 0;

    etfs.forEach(function (etf) {
      const q = quotesMap[String(etf.id)] || (etf.ticker ? quotesMap[String(etf.ticker)] : null);
      if (!q || !(Number(q.price) > 0)) return;
      const nextPrice = Math.round(Number(q.price));
      const resolvedTicker = (!etf.ticker && q.resolvedTicker) ? String(q.resolvedTicker).trim() : '';
      const priceChanged = Math.round(Number(etf.currentPrice || 0)) !== nextPrice;
      if (priceChanged || resolvedTicker) {
        etf.currentPrice = nextPrice;
        if (resolvedTicker) etf.ticker = resolvedTicker;
        const qty = Number(etf.qty || 0);
        const buy = Number(etf.buyAmount != null ? etf.buyAmount : (qty * Number(etf.avgPrice || 0)));
        const ev = qty * nextPrice;
        const pnl = ev - buy;
        etf.buyAmount = buy;
        etf.evalAmount = ev;
        etf.profitLoss = pnl;
        etf.returnRate = buy > 0 ? pnl / buy : 0;
        changedCount++;
        updates.push({
          id: etf.id,
          currentPrice: nextPrice,
          ticker: resolvedTicker || undefined
        });
      }
    });

    if (changedCount > 0) {
      const totalEval = etfs.reduce(function (acc, x) { return acc + Number(x.evalAmount || 0); }, 0);
      const totalBuy = etfs.reduce(function (acc, x) { return acc + Number(x.buyAmount || 0); }, 0);
      const totalPnl = totalEval - totalBuy;
      etfs.forEach(function (x) { x.weight = totalEval > 0 ? Number(x.evalAmount || 0) / totalEval : 0; });

      appData.isa.summary.totalBuy = totalBuy;
      appData.isa.summary.totalEval = totalEval;
      appData.isa.summary.totalProfitLoss = totalPnl;
      appData.isa.summary.totalReturnRate = totalBuy > 0 ? totalPnl / totalBuy : 0;

      if (appData.totals) {
        appData.totals.isaLinkedTotal = totalEval;
        appData.totals.netWorth = totalEval + Number(appData.totals.otherSubtotal || 0);
      }

      if (appData.payday && Array.isArray(appData.payday.normalSavings)) {
        const nwRow = appData.payday.normalSavings.find(function (r) { return r && r.label === '총 순자산 목표'; });
        const nwGoal = appData.totals ? Number(appData.totals.netWorthGoal || 0) : 0;
        if (nwRow && nwGoal > 0) {
          const nwNow = appData.totals.netWorth;
          const nwPct = Math.max(0, Math.min(100, (nwNow / nwGoal) * 100));
          const nwRem = Math.max(0, nwGoal - nwNow);
          const remText = nwRem >= 10000
            ? (Math.round(nwRem / 10000).toLocaleString('ko-KR') + '만 원 남음')
            : (Math.round(nwRem).toLocaleString('ko-KR') + '원 남음');
          nwRow.note = nwNow >= nwGoal ? '100% 목표 달성' : (nwPct.toFixed(1) + '% 달성 · ' + remText);
        }
      }

      saveLocalCache(appData);
      renderHome(appData);
      renderIsaTab(appData);
      renderAssetsTab(appData);
    }

    return { changedCount: changedCount, updates: updates };
  }

  function shouldAutoPollQuotes() {
    if (document.visibilityState !== 'visible') return false;
    if (JoonAPI.getTransportMode() === 'demo') return false;
    if (!appData || !appData.isa || !Array.isArray(appData.isa.etfs) || !appData.isa.etfs.length) return false;
    if (document.querySelector('.modal-backdrop.open')) return false;
    if (activeTab !== 'home' && activeTab !== 'isa' && activeTab !== 'assets') return false;
    if (!isEditableCustomMode()) return false;
    return true;
  }

  function fetchLiveQuotes(opts) {
    const o = opts || {};
    const manual = !!o.manual;
    const forcePersist = !!o.forcePersist || manual;
    if (liveQuoteInFlight) return Promise.resolve(null);
    if (!appData || !appData.isa || !Array.isArray(appData.isa.etfs) || !appData.isa.etfs.length) return Promise.resolve(null);
    if (JoonAPI.getTransportMode() === 'demo') {
      if (manual) {
        setLiveQuoteUI('idle', '시세 갱신');
        showToast('체험 모드에서는 예시 시세가 표시됩니다. Google 로그인 후 실시간 시세를 갱신할 수 있어요.');
      }
      return Promise.resolve(null);
    }
    if (!isEditableCustomMode()) return Promise.resolve(null);
    if (!manual && !shouldAutoPollQuotes()) return Promise.resolve(null);

    const reqItems = appData.isa.etfs.map(function (e) {
      return { id: String(e.id), ticker: String(e.ticker || ''), name: String(e.name || '') };
    }).filter(function (x) { return x.ticker || x.name; });
    if (!reqItems.length) return Promise.resolve(null);

    liveQuoteInFlight = true;
    lastQuoteFetchAt = Date.now();
    if (manual) setLiveQuoteUI('loading', '갱신 중...');

    return fetch('/api/quote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: reqItems })
    }).then(function (resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return resp.json();
    }).then(function (data) {
      if (!data || !data.ok || !data.quotes) return null;
      const res = applyLiveQuotesToAppData(data.quotes);
      const matchedTotal = Object.keys(data.quotes).length;
      setLiveQuoteUI('live', '실시간 ' + formatHhMmSs(new Date()));

      const now = Date.now();
      if (res.updates.length > 0 && (forcePersist || (now - lastQuotePersistAt >= QUOTE_PERSIST_COOLDOWN_MS))) {
        lastQuotePersistAt = now;
        JoonAPI.invoke('updateHoldingPrices', [res.updates]).catch(function () {});
      }

      if (manual) {
        if (matchedTotal === 0) {
          showToast('시세를 조회할 수 있는 종목을 찾지 못했습니다. 종목코드를 확인해 주세요.', true);
        } else if (res.changedCount > 0) {
          const fxTxt = data.fxRate ? (' · 환율 ' + Math.round(data.fxRate).toLocaleString('ko-KR') + '원') : '';
          showToast(res.changedCount + '개 종목 시세가 반영되었습니다' + fxTxt);
        } else {
          showToast('이미 최신 시세입니다 (' + matchedTotal + '종 확인)');
        }
      }
      return res;
    }).catch(function () {
      if (manual) {
        setLiveQuoteUI('idle', '시세 갱신');
        if (JoonAPI.getTransportMode() === 'demo') {
          showToast('체험 모드에서는 예시 시세가 표시됩니다. Google 로그인 후 실시간 시세를 갱신할 수 있어요.');
        } else {
          showToast('실시간 시세를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.', true);
        }
      }
      return null;
    }).finally(function () {
      liveQuoteInFlight = false;
    });
  }

  function ensureLiveQuoteLoop() {
    if (liveQuoteTimer) return;
    liveQuoteTimer = setInterval(function () {
      if (shouldAutoPollQuotes()) {
        fetchLiveQuotes({ manual: false });
      }
    }, LIVE_QUOTE_INTERVAL_MS);
  }

  /* ---------------- Render All ---------------- */

  function renderAll(data) {
    if (!selectedMonth && data.expenses && data.expenses.monthSummary) {
      selectedMonth = data.expenses.monthSummary.month;
    }
    document.getElementById('autopayToggle').checked = includeAutoPay;
    syncDynamicPaymentUI(data);
    renderCompanionStage(data);
    renderHome(data);
    renderCardPerformance(data);
    renderLedgerTab(data);
    renderIsaTab(data);
    renderAssetsTab(data);
    populateSyncAccountsAndDatalist(data);
    refreshCloudAccountUI();
  }

  /* ---------------- Tab 1: Home ---------------- */

  function isDebtTrackingActive(data) {
    if (!data) return false;
    const rev = (data.totals && Number(data.totals.revolvingBalance || 0)) || 0;
    if (rev > 0) return true;
    return !!(data.settings && data.settings.trackDebt);
  }

  function renderCompanionStage(data) {
    const rev = data.totals.revolvingBalance;
    const revThresh = data.totals.revolvingAlertThreshold || 2000000;
    const revPlan = data.totals.revolvingPlannedPay || 0;
    const trackDebt = isDebtTrackingActive(data);
    const debtAccounts = (data.accounts || []).filter(function (a) {
      return a.isDebt || a.accountType === 'debt' || Number(a.amount || 0) < 0;
    });
    const debtLabel = debtAccounts.length === 1 ? debtAccounts[0].name : '부채 잔액';
    const wk = data.weeklyDebitSpent;
    const wkLimit = data.weeklyDebitLimit || 150000;
    const wkRemain = wkLimit - wk;
    const isOver = wk > wkLimit;
    const daysLeft = (data.weekRange && data.weekRange.daysLeftInclusive) || 1;
    const safePerDay = wkRemain > 0 ? Math.floor(wkRemain / daysLeft) : 0;
    const cmaNow = data.totals.cmaBalance || 0;
    const cmaGoal = data.totals.cmaGoal || 3000000;
    const cd = data.paydayCountdown || { shortLabel: '-', daysLeft: 0 };

    const dot = document.getElementById('charStateDot');
    const tag = document.getElementById('companionTag');
    const head = document.getElementById('companionHeadline');
    const sub = document.getElementById('companionSub');
    const pill = document.getElementById('paydayDdayPill');
    const viewport = document.getElementById('characterViewport');

    pill.textContent = cd.daysLeft === 0
      ? '오늘 월급날'
      : ('월급 ' + cd.shortLabel + (cd.isAdjusted ? '(앞당김)' : '') + ' · D-' + cd.daysLeft);
    pill.title = cd.isAdjusted ? ('원래 매월 ' + cd.originalDay + '일 · 휴일 앞당김 적용') : '';
    dot.classList.remove('happy', 'warn', 'danger');
    tag.classList.remove('happy', 'warn', 'danger');

    let stateKey = 'steady';
    let stateLabel = '예산 보통';

    if (isOver) {
      stateKey = 'warn';
      stateLabel = '예산 초과';
      dot.classList.add('warn');
      tag.classList.add('warn');
      head.textContent = '이번 주 생활비가 ' + fmtWon(wk - wkLimit) + ' 넘었어요';
      sub.textContent = (trackDebt && rev > 0)
        ? '일요일까지 소비를 멈추면 ' + cd.shortLabel + ' 상환 계획을 지킬 수 있어요'
        : '일요일까지 소비 속도만 늦추면 회복할 수 있어요';
    } else if (trackDebt && rev > revThresh) {
      stateKey = 'danger';
      stateLabel = '상환 필요';
      dot.classList.add('danger');
      tag.classList.add('danger');
      head.textContent = debtLabel + ' ' + fmtCompactWon(rev) + '원 상환 필요';
      sub.textContent = revPlan > 0
        ? cd.shortLabel + ' ' + fmtCompactWon(revPlan) + ' 상환 예정 · 주간 잔여 ' + fmtWon(wkRemain)
        : '신규 할부·신용결제를 줄이고 원금부터 낮춰봐요';
    } else if (trackDebt && rev > 0) {
      stateKey = 'steady';
      stateLabel = '예산 보통';
      head.textContent = '이번 주 생활비 ' + fmtWon(wkRemain) + ' 남았어요';
      sub.textContent = debtLabel + ' ' + fmtWon(rev) + ' · 꾸준히 줄어들고 있어요';
    } else if (trackDebt && rev === 0 && revPlan > 0) {
      stateKey = 'happy';
      stateLabel = '부채 완납';
      dot.classList.add('happy');
      tag.classList.add('happy');
      head.textContent = '부채 완납! 저축에 집중할 수 있어요';
      sub.textContent = '이번 주 생활비 잔여 ' + fmtWon(wkRemain);
    } else {
      const wkRatio = wkLimit > 0 ? wk / wkLimit : 0;
      if (wkRatio <= 0.5) {
        stateKey = 'happy';
        stateLabel = '예산 여유';
        dot.classList.add('happy');
        tag.classList.add('happy');
        head.textContent = wk === 0
          ? '이번 주 아직 지출이 없어요'
          : '이번 주 생활비 ' + fmtWon(wkRemain) + ' 남았어요';
      } else {
        stateKey = 'steady';
        stateLabel = '예산 보통';
        head.textContent = '이번 주 생활비 ' + fmtWon(wkRemain) + ' 남았어요';
      }
      sub.textContent = cmaNow < cmaGoal
        ? '하루 권장 ' + fmtWon(safePerDay) + ' · 비상금 목표까지 ' + fmtCompactWon(cmaGoal - cmaNow) + '원'
        : '비상금 목표 달성 · 하루 권장 ' + fmtWon(safePerDay);
    }

    currentFinancialState = stateKey;
    const charCfg = window.PebblCharacter ? PebblCharacter.getConfig() : null;
    const growth = window.PebblCharacter ? PebblCharacter.computeGrowth(data) : { level: 1 };
    tag.textContent = (charCfg && charCfg.name) ? (charCfg.name + ' · ' + stateLabel) : stateLabel;

    if (window.PebblCharacter && viewport) {
      PebblCharacter.render(viewport, stateKey, { size: 128, config: charCfg, level: growth.level });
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
      '<span>종목 손익 <strong class="' + (pnl >= 0 ? 'pos' : 'neg') + '">' + fmtSignedWon(pnl) + ' (' + fmtPct(data.isa.summary.totalReturnRate) + ')</strong></span>';

    const posOther = (data.accounts || []).reduce(function (a, x) { return a + (x.amount > 0 ? x.amount : 0); }, 0);
    const absDebt = (data.accounts || []).reduce(function (a, x) { return a + (x.amount < 0 ? Math.abs(x.amount) : 0); }, 0);
    const isaAmt = Math.max(0, t.isaLinkedTotal);
    const sumAbs = isaAmt + posOther + absDebt || 1;

    document.getElementById('segIsa').style.width = ((isaAmt / sumAbs) * 100).toFixed(1) + '%';
    document.getElementById('segCash').style.width = ((posOther / sumAbs) * 100).toFixed(1) + '%';
    document.getElementById('segDebt').style.width = ((absDebt / sumAbs) * 100).toFixed(1) + '%';
    document.getElementById('assetLegend').innerHTML =
      '<span><i class="legend-dot seg-isa"></i>보유종목 ' + Math.round((isaAmt / sumAbs) * 100) + '%</span>' +
      '<span><i class="legend-dot seg-cash"></i>현금·CMA ' + Math.round((posOther / sumAbs) * 100) + '%</span>' +
      (absDebt > 0 ? '<span><i class="legend-dot seg-debt"></i>부채 ' + Math.round((absDebt / sumAbs) * 100) + '%</span>' : '');

    const nwGoalWrap = document.getElementById('homeNetWorthGoalWrap');
    const nwGoal = Math.max(0, Number(t.netWorthGoal || (data.settings && data.settings.netWorthGoal) || 0));
    if (nwGoalWrap) {
      if (nwGoal > 0) {
        const nwPct = Math.max(0, Math.min(100, (t.netWorth / nwGoal) * 100));
        const nwRem = Math.max(0, nwGoal - t.netWorth);
        nwGoalWrap.style.display = 'block';
        document.getElementById('homeNetWorthGoalTarget').textContent = fmtCompactWon(nwGoal) + '원';
        document.getElementById('homeNetWorthGoalMeta').textContent = t.netWorth >= nwGoal
          ? '100% 달성'
          : (nwPct.toFixed(1) + '% · ' + fmtCompactWon(nwRem) + '원 남음');
        document.getElementById('homeNetWorthGoalBar').style.width = nwPct.toFixed(1) + '%';
      } else {
        nwGoalWrap.style.display = 'none';
      }
    }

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

    // Unified Bankbook Rows: Month Expense, Savings, Optional Debt, CMA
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

    const trackDebt = isDebtTrackingActive(data);
    const debtAccounts = (data.accounts || []).filter(function (a) {
      return a.isDebt || a.accountType === 'debt' || Number(a.amount || 0) < 0;
    });
    const rev = t.revolvingBalance;
    const revPlan = t.revolvingPlannedPay || 0;
    const debtRow = document.getElementById('homeDebtRow');
    const debtTitleEl = document.getElementById('homeDebtTitle');
    if (debtRow) {
      debtRow.style.display = trackDebt ? 'flex' : 'none';
    }
    if (debtTitleEl) {
      debtTitleEl.textContent = debtAccounts.length === 1 ? debtAccounts[0].name : '부채 잔액';
    }

    const revEl = document.getElementById('homeRevolving');
    revEl.textContent = rev === 0 ? '0원' : '-' + fmtWon(rev);
    revEl.className = 'bank-row-val num ' + (rev === 0 ? 'pos' : 'neg');

    const revDelta = document.getElementById('revolvingMonthsBadge');
    if (rev === 0) {
      revDelta.textContent = '부채 없음';
      revDelta.className = 'bank-row-delta pos';
      document.getElementById('homeRevolvingMeta').textContent = '남은 상환 잔액 없음';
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

    const cards = Array.isArray(cp.list) ? cp.list : [cp.hyundai, cp.samsung].filter(Boolean);
    if (!cards.length) {
      listEl.innerHTML = '<div class="empty-state">등록된 신용카드가 없습니다. 설정에서 카드를 추가해 보세요.</div>';
      return;
    }

    listEl.innerHTML = cards.map(function (card, idx) {
      if (!card) return '';
      const target = card.target || 300000;
      const logged = Number(card.logged || 0);
      const remAuto = Number(card.autoPayRemaining || 0);
      const total = includeAutoPay ? logged + remAuto : logged;
      const pct = target > 0 ? Math.max(0, Math.min(100, (total / target) * 100)) : 0;
      const achieved = target > 0 && total >= target;
      const remText = achieved
        ? '<span class="card-perf-rem achieved">실적 달성</span>'
        : '<span class="card-perf-rem num">남은 ' + fmtWon(Math.max(0, target - total)) + '</span>';
      const barCls = achieved ? 'pos' : (idx === 0 ? 'warn' : 'ink');
      const autoSummary = (card.autoPayItems || []).map(function (a) {
        const statusTxt = a.matched ? '반영' : (includeAutoPay ? '예정' : '제외');
        const cls = a.matched ? 'matched-item' : '';
        return '<span class="' + cls + '">' + esc(a.name) + ' ' + fmtCompactWon(a.amount) + '(' + statusTxt + ')</span>';
      }).join(' · ');

      const exclLine = card.excludedTotal > 0
        ? '<div class="card-perf-excl num">실적 제외 ' + fmtWon(card.excludedTotal) + (card.excludedCount > 0 ? ' (' + card.excludedCount + '건)' : '') + '</div>'
        : '';

      return '<div class="card-perf-block">' +
        '<div class="card-perf-top">' +
          '<div><span class="card-perf-title">' + esc(card.title) + '</span>' + (card.billingDay ? '<span class="card-perf-due">' + esc(card.billingDay) + '</span>' : '') + '</div>' +
          '<div class="card-perf-amt num">' + fmtWon(total) + '<span class="card-perf-target">/ ' + fmtCompactWon(target) + '</span></div>' +
        '</div>' +
        '<div class="prog-track thin"><div class="prog-fill ' + barCls + '" style="width:' + pct.toFixed(1) + '%"></div></div>' +
        '<div class="card-perf-subrow">' +
          '<div class="autopay-inline">' + (autoSummary || ('기록 ' + fmtWon(logged))) + '</div>' +
          remText +
        '</div>' +
        exclLine +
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
      const k = String(it.rowIndex);
      if (!seen[k]) { seen[k] = true; merged.push(it); }
    });
    merged.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return String(b.rowIndex || '').localeCompare(String(a.rowIndex || ''));
    });
    return merged;
  }

  const MIN_LEDGER_MONTH = '2026-06';
  let monthPickerYear = 2026;
  let pendingCalSlideDir = '';

  function getLedgerMonthBounds(data) {
    const todayYm = (data && data.today && /^\d{4}-\d{2}/.test(data.today))
      ? data.today.slice(0, 7)
      : new Date().toISOString().slice(0, 7);
    const avail = (data && data.expenses && Array.isArray(data.expenses.availableMonths)) ? data.expenses.availableMonths : [];
    const availMax = avail.length ? avail[0] : todayYm;
    const maxYm = availMax > todayYm ? availMax : todayYm;
    return { minYm: MIN_LEDGER_MONTH, maxYm: maxYm, todayYm: todayYm };
  }

  function shiftYearMonth(ym, deltaMonths) {
    const parts = String(ym || MIN_LEDGER_MONTH).split('-');
    const d = new Date(Number(parts[0] || 2026), Number(parts[1] || 1) - 1 + Number(deltaMonths || 0), 1);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  function navigateToLedgerMonth(targetYm, opts) {
    if (!appData || !targetYm) return false;
    const o = opts || {};
    const bounds = getLedgerMonthBounds(appData);
    if (targetYm < bounds.minYm) {
      if (o.notifyBounds) showToast('2026년 6월부터 조회할 수 있습니다.');
      return false;
    }
    if (targetYm > bounds.maxYm) {
      if (o.notifyBounds) showToast('가장 최신 달입니다.');
      return false;
    }
    selectedMonth = targetYm;
    if (o.scopeFirstDay) {
      selectedCalendarDate = targetYm + '-01';
    }
    if (o.slideDir) {
      pendingCalSlideDir = o.slideDir;
    }
    ensureMonthLoaded(selectedMonth);
    return true;
  }

  function closeMonthPicker() {
    const dlg = document.getElementById('monthPickerDialog');
    if (!dlg) return;
    if (typeof dlg.close === 'function' && dlg.open) dlg.close();
    else dlg.removeAttribute('open');
  }

  function renderMonthPicker() {
    if (!appData) return;
    const bounds = getLedgerMonthBounds(appData);
    const minY = Number(bounds.minYm.slice(0, 4));
    const maxY = Number(bounds.maxYm.slice(0, 4));
    monthPickerYear = Math.min(maxY, Math.max(minY, monthPickerYear));

    const titleEl = document.getElementById('monthPickerTitle');
    const prevYBtn = document.getElementById('mpPrevYearBtn');
    const nextYBtn = document.getElementById('mpNextYearBtn');
    if (titleEl) titleEl.textContent = monthPickerYear + '년';
    if (prevYBtn) prevYBtn.disabled = monthPickerYear <= minY;
    if (nextYBtn) nextYBtn.disabled = monthPickerYear >= maxY;

    const availSet = new Set((appData.expenses && appData.expenses.availableMonths) || []);
    const grid = document.getElementById('monthPickerGrid');
    if (!grid) return;

    let html = '';
    for (let m = 1; m <= 12; m++) {
      const ym = monthPickerYear + '-' + String(m).padStart(2, '0');
      const disabled = ym < bounds.minYm || ym > bounds.maxYm;
      const active = ym === selectedMonth;
      const hasData = availSet.has(ym);
      html += '<button type="button" class="mp-month-btn' + (active ? ' active' : '') + '" data-mp-ym="' + ym + '"' + (disabled ? ' disabled' : '') + '>' +
        '<span class="num">' + m + '월</span>' +
        (hasData && !disabled ? '<span class="mp-dot" aria-hidden="true"></span>' : '') +
      '</button>';
    }
    grid.innerHTML = html;
  }

  function openMonthPicker() {
    if (!appData) return;
    const curYm = selectedMonth || getLedgerMonthBounds(appData).todayYm;
    monthPickerYear = Number(curYm.slice(0, 4)) || 2026;
    renderMonthPicker();
    const dlg = document.getElementById('monthPickerDialog');
    if (!dlg) return;
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute('open', '');
    }
  }

  function getSelectedMonthItems() {
    return getAllLoadedExpenses().filter(function (it) { return !selectedMonth || it.month === selectedMonth; });
  }

  function renderLedgerTab(data) {
    const bounds = getLedgerMonthBounds(data);
    if (!selectedMonth) selectedMonth = bounds.todayYm;
    if (selectedMonth < bounds.minYm) selectedMonth = bounds.minYm;
    if (selectedMonth > bounds.maxYm) selectedMonth = bounds.maxYm;

    const parts = selectedMonth.split('-');
    document.getElementById('selectedMonthLabel').textContent = parts[0] + '년 ' + Number(parts[1]) + '월';
    document.getElementById('nextMonthBtn').disabled = selectedMonth >= bounds.maxYm;
    document.getElementById('prevMonthBtn').disabled = selectedMonth <= bounds.minYm;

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

    syncLedgerSearchVisibility();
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
    const exclBadge = (!isInc && !isSav && (it.cardPerfExcluded || it.excludeFromCardPerf))
      ? '<span class="tx-excl-tag">실적 제외</span>'
      : '';
    const rid = esc(String(it.rowIndex));

    return '<div class="tx-row" data-edit-row="' + rid + '"><div class="tx-main"><div class="tx-title">' + esc(it.item) + exclBadge + '</div><div class="tx-meta">' + metaLine + '</div></div><div class="tx-right"><div class="tx-amt num ' + amtCls + '">' + prefix + fmtWon(it.amount) + '</div><button type="button" class="tx-del-btn" data-del-row="' + rid + '" aria-label="삭제"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path></svg></button></div></div>';
  }

  function renderFilteredLedger(monthItems) {
    const items = monthItems || getSelectedMonthItems();
    const q = searchQuery.trim().toLowerCase();

    const filtered = items.filter(function (it) {
      if (catFilter !== 'ALL') {
        if (catFilter === '고정비' && it.category.indexOf('고정비') !== 0) return false;
        else if (catFilter === '기부' && it.category.indexOf('기부') === -1) return false;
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
    const calGridEl = document.getElementById('calGrid');
    calGridEl.innerHTML = html;
    if (pendingCalSlideDir) {
      const slideCls = pendingCalSlideDir === 'next' ? 'cal-slide-next' : 'cal-slide-prev';
      pendingCalSlideDir = '';
      calGridEl.classList.remove('cal-slide-next', 'cal-slide-prev');
      void calGridEl.offsetWidth;
      calGridEl.classList.add(slideCls);
    }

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
      if (it.recordType === 'saving' || it.isSaving || it.category.indexOf('고정비') === 0 || it.category.indexOf('기부') === 0) {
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

    document.getElementById('fixedTotalMeta').textContent = '월 합계 ' + fmtWon(total) + ' · 미반영 ' + pending.length + '건';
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
      setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', syncLabelFromData(data));
      showToast('고정지출 ' + entries.length + '건이 ' + selectedMonth + '에 반영되었습니다.');
    }).catch(function (err) {
      setSyncState('error', '반영 실패');
      showToast('반영 실패: ' + (err.message || err), true);
    });
  }

  /* ---------------- Tab 3: Holdings (ISA / 연금저축 / IRP / 일반) ---------------- */

  const HOLDING_ACC_LABELS = {
    isa: 'ISA',
    pension: '연금저축',
    irp: 'IRP',
    general: '일반'
  };
  let holdingAccountFilter = 'ALL';

  function holdingAccountLabel(accType) {
    return HOLDING_ACC_LABELS[accType] || '일반';
  }

  function renderIsaTab(data) {
    const sAll = data.isa.summary;
    const allEtfs = (data.isa.etfs || []).map(function (e) {
      return Object.assign({}, e, { accountType: HOLDING_ACC_LABELS[e.accountType] ? e.accountType : 'general' });
    });
    const editable = isEditableCustomMode();
    const addHoldBtn = document.getElementById('openAddHoldingBtn');
    const scanHoldBtn = document.getElementById('openIsaScanBtn');
    if (addHoldBtn) addHoldBtn.style.display = editable ? 'inline-block' : 'none';
    if (scanHoldBtn) scanHoldBtn.style.display = editable ? 'inline-block' : 'none';

    const filterRow = document.getElementById('holdingAccountFilterRow');
    if (filterRow) {
      const counts = { ALL: allEtfs.length, isa: 0, pension: 0, irp: 0, general: 0 };
      allEtfs.forEach(function (e) { counts[e.accountType] = (counts[e.accountType] || 0) + 1; });
      filterRow.querySelectorAll('[data-hold-acc]').forEach(function (btn) {
        const key = btn.getAttribute('data-hold-acc');
        btn.classList.toggle('active', key === holdingAccountFilter);
        const baseLabel = key === 'ALL' ? '전체' : holdingAccountLabel(key);
        btn.textContent = counts[key] > 0 ? (baseLabel + ' ' + counts[key]) : baseLabel;
      });
    }

    const filteredRaw = holdingAccountFilter === 'ALL'
      ? allEtfs
      : allEtfs.filter(function (e) { return e.accountType === holdingAccountFilter; });

    const totalEval = filteredRaw.reduce(function (acc, x) { return acc + Number(x.evalAmount || 0); }, 0);
    const totalBuy = filteredRaw.reduce(function (acc, x) { return acc + Number(x.buyAmount || 0); }, 0);
    const totalQty = filteredRaw.reduce(function (acc, x) { return acc + Number(x.qty || 0); }, 0);
    const totalPnl = totalEval - totalBuy;
    const totalRate = totalBuy > 0 ? totalPnl / totalBuy : 0;

    const etfs = filteredRaw.map(function (e) {
      return Object.assign({}, e, {
        weight: totalEval > 0 ? Number(e.evalAmount || 0) / totalEval : 0
      });
    });
    if (highlightedEtfIdx >= etfs.length) highlightedEtfIdx = -1;

    document.getElementById('isaTotalEval').textContent = fmtWon(totalEval);
    document.getElementById('isaTotalBuy').textContent = fmtWon(totalBuy);
    const pnlEl = document.getElementById('isaTotalPnl');
    pnlEl.textContent = fmtSignedWon(totalPnl);
    pnlEl.className = totalPnl >= 0 ? 'pos' : 'neg';
    const rateEl = document.getElementById('isaTotalRate');
    rateEl.textContent = '(' + fmtPct(totalRate) + ')';
    rateEl.className = totalRate >= 0 ? 'pos' : 'neg';
    document.getElementById('isaQtyBadge').textContent = totalQty.toLocaleString('ko-KR') + '주';
    document.getElementById('isaNoteText').textContent = sAll.note || '';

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
    document.getElementById('isaDonutLegend').innerHTML = legend || '<div class="tile-meta">해당 계좌에 등록된 종목이 없습니다.</div>';
    if (highlightedEtfIdx >= 0 && etfs[highlightedEtfIdx]) {
      document.getElementById('donutCenterLabel').textContent = etfs[highlightedEtfIdx].ticker || '비중';
      document.getElementById('donutCenterVal').textContent = (etfs[highlightedEtfIdx].weight * 100).toFixed(1) + '%';
    } else {
      document.getElementById('donutCenterLabel').textContent = holdingAccountFilter === 'ALL' ? '보유 종목' : holdingAccountLabel(holdingAccountFilter);
      document.getElementById('donutCenterVal').textContent = etfs.length + '종';
    }

    if (!etfs.length) {
      const emptyMsg = holdingAccountFilter === 'ALL'
        ? '보유 중인 종목이 없습니다. [스크린샷 스캔] 또는 [+ 종목 추가]로 포트폴리오를 채워 보세요.'
        : (holdingAccountLabel(holdingAccountFilter) + ' 계좌에 등록된 종목이 없습니다. [+ 종목 추가]로 추가해 보세요.');
      document.getElementById('etfCardList').innerHTML = '<div class="empty-state">' + esc(emptyMsg) + '</div>';
      return;
    }

    document.getElementById('etfCardList').innerHTML = etfs.map(function (etf, i) {
      const cls = etf.profitLoss >= 0 ? 'pos' : 'neg';
      const wPct = (etf.weight * 100).toFixed(1);
      const col = DONUT_COLORS[i % DONUT_COLORS.length];
      const holdId = esc(String(etf.id || ('etf_' + (i + 1))));
      const accCls = 'acc-' + etf.accountType;
      const accBadge = '<span class="etf-acc-pill ' + accCls + '">' + esc(holdingAccountLabel(etf.accountType)) + '</span>';
      return '<div class="etf-row ' + (highlightedEtfIdx === i ? 'highlighted' : '') + '" data-etf-idx="' + i + '">' +
        '<div class="etf-row-left">' +
          '<div class="etf-name"><span class="legend-dot" style="background:' + col + ';"></span>' + esc(etf.name) + '</div>' +
          '<div class="etf-sub num">' + accBadge + (etf.ticker ? esc(etf.ticker) + ' · ' : '') + etf.qty.toLocaleString('ko-KR') + '주 · 비중 ' + wPct + '%</div>' +
          '<div class="etf-prices num">현재 ' + fmtWon(etf.currentPrice) + ' · 평단 ' + fmtWon(etf.avgPrice) + '</div>' +
        '</div>' +
        '<div class="etf-row-right num">' +
          '<div class="etf-eval">' + fmtWon(etf.evalAmount) + '</div>' +
          '<div class="etf-pnl ' + cls + '">' + fmtSignedWon(etf.profitLoss) + ' (' + fmtPct(etf.returnRate) + ')</div>' +
          '<div class="etf-buy">매입 ' + fmtWon(etf.buyAmount) + (editable ? ' <button type="button" class="etf-edit-btn" data-edit-holding="' + holdId + '">수정</button>' : '') + '</div>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  /* ---------------- Tab 4: Assets & Payday ---------------- */

  function getPaydayChecks(monthKey) {
    try { return JSON.parse(localStorage.getItem(PAYDAY_CHECK_PREFIX + monthKey) || '{}'); } catch (e) { return {}; }
  }

  function renderAssetsTab(data) {
    const editable = isEditableCustomMode();
    const addAccBtn = document.getElementById('openAddAccountBtn');
    if (addAccBtn) addAccBtn.style.display = editable ? 'inline-block' : 'none';

    const totals = data.totals || {};
    const accCount = (data.accounts || []).length + ((data.isa && data.isa.summary) ? 1 : 0);
    const summaryMetaEl = document.getElementById('assetsSummaryMeta');
    if (summaryMetaEl) {
      summaryMetaEl.textContent = '총 순자산 ' + fmtWon(totals.netWorth || 0) + ' · 계좌 ' + accCount + '개';
    }

    const normalTitleEl = document.getElementById('normalTitle');
    if (normalTitleEl && data.payday) normalTitleEl.textContent = data.payday.normalTitle || '목표 저축 플랜';
    const normalListEl = document.getElementById('normalSavingsList');
    if (normalListEl && data.payday) {
      normalListEl.innerHTML = (data.payday.normalSavings || []).map(function (it) {
        const cls = it.label.indexOf('차이') !== -1 ? (it.amount >= 0 ? 'pos' : 'neg') : '';
        return '<div class="pay-row"><div class="pay-label" style="font-weight:600;">' + esc(it.label) + '</div><div class="pay-amt num ' + cls + '">' + fmtWon(it.amount) + (it.note ? '<span class="pay-ratio">' + esc(it.note) + '</span>' : '') + '</div></div>';
      }).join('');
    }

    const isaRowHtml = (data.isa && data.isa.summary) ? (function () {
      const s = data.isa.summary;
      const list = data.isa.etfs || [];
      const cnt = list.length;
      const pCls = (s.totalProfitLoss || 0) >= 0 ? 'pos' : 'neg';
      const byAcc = {};
      list.forEach(function (x) {
        const k = HOLDING_ACC_LABELS[x.accountType] ? x.accountType : 'general';
        byAcc[k] = (byAcc[k] || 0) + 1;
      });
      const accSummary = ['isa', 'pension', 'irp', 'general']
        .filter(function (k) { return byAcc[k] > 0; })
        .map(function (k) { return holdingAccountLabel(k) + ' ' + byAcc[k]; })
        .join(' · ');
      const countText = accSummary || ('보유 ' + cnt + '종');
      return '<div class="acc-row" data-open-isa="1"><div style="flex:1;min-width:0;"><div class="tx-title">보유 종목 계좌</div><div class="pay-note num">' + esc(countText) + ' · <span class="' + pCls + '">' + fmtPct(s.totalReturnRate) + '</span></div></div><div style="display:flex;align-items:center;gap:8px;flex-shrink:0;"><div class="tx-amt num">' + fmtWon(s.totalEval) + '</div><span class="acc-chevron" aria-hidden="true">›</span></div></div>';
    })() : '';

    const accRowsHtml = (data.accounts || []).map(function (acc) {
      const cls = acc.isDebt ? 'neg' : (acc.isCma ? 'pos' : '');
      return '<div class="acc-row" data-acc-row="' + esc(String(acc.rowIndex)) + '"><div style="flex:1;min-width:0;"><div class="tx-title">' + esc(acc.name) + '</div><div class="pay-note">' + esc(acc.note || '계좌') + '</div></div><div style="display:flex;align-items:center;gap:8px;flex-shrink:0;"><div class="tx-amt num ' + cls + '">' + fmtWon(acc.amount) + '</div><span class="acc-chevron" aria-hidden="true">›</span></div></div>';
    }).join('');

    document.getElementById('accountEditList').innerHTML = isaRowHtml + (accRowsHtml || '<div class="empty-state">등록된 계좌가 없습니다. 상단 [+ 계좌 추가]로 계좌를 만들어 보세요.</div>');

    const debtNoteEl = document.getElementById('assetsDebtNote');
    if (debtNoteEl) {
      const showDebt = (data.settings && data.settings.trackDebt === true) ||
        (data.accounts || []).some(function (a) { return a.isDebt || Number(a.amount || 0) < 0; });
      debtNoteEl.style.display = showDebt ? 'block' : 'none';
    }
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

  function renderPresetChips(entryType) {
    const row = document.getElementById('quickPresetRow');
    const wrap = document.getElementById('quickPresetWrap');
    if (!row) return;
    const isEdit = !!(document.getElementById('entryRowIndex') && document.getElementById('entryRowIndex').value);
    if (isEdit) {
      row.innerHTML = '';
      row._presets = [];
      if (wrap) wrap.style.display = 'none';
      return;
    }
    const activeSeg = document.querySelector('#entryTypeSeg .seg-btn.active');
    const targetType = entryType || (activeSeg && activeSeg.getAttribute('data-type')) || 'expense';

    function inferType(cat, pm) {
      if (window.JoonParser && typeof JoonParser.detectCategoryAndType === 'function') {
        return JoonParser.detectCategoryAndType(cat || '', pm || '').recordType;
      }
      if (cat === '소득') return 'income';
      if (cat === '비상금/저축' || cat === '부채 상환') return 'saving';
      return 'expense';
    }

    const presets = (appData && appData.settings && appData.settings.quickPresets) ? appData.settings.quickPresets : [];
    const freq = (appData && appData.expenses && appData.expenses.frequentItems) ? appData.expenses.frequentItems : [];
    const combined = [];

    presets.forEach(function (p) {
      if (inferType(p.category, p.paymentMethod) === targetType) {
        combined.push(p);
      }
    });
    freq.forEach(function (f) {
      const lbl = String(f.item || '').trim().slice(0, 8);
      const isDup = combined.some(function (p) {
        return p.item === f.item || p.label === lbl || p.label === f.item;
      });
      if (inferType(f.category, f.paymentMethod) === targetType && !isDup && combined.length < 8) {
        combined.push({ label: lbl, item: f.item, amount: f.lastAmount, category: f.category, paymentMethod: f.paymentMethod });
      }
    });

    if (targetType === 'saving' && combined.length < 3) {
      const defaults = [
        { label: '비상금 적립', item: 'CMA 비상금 적립', amount: 100000, category: '비상금/저축', paymentMethod: '계좌이체' },
        { label: '적금 이체', item: '정기 적금', amount: 200000, category: '비상금/저축', paymentMethod: '계좌이체' }
      ];
      if (appData && isDebtTrackingActive(appData)) {
        defaults.push({ label: '부채 상환', item: '부채 상환', amount: 100000, category: '부채 상환', paymentMethod: '계좌이체' });
      }
      defaults.forEach(function (d) {
        if (!combined.some(function (p) { return p.item === d.item || p.label === d.label; })) combined.push(d);
      });
    } else if (targetType === 'income' && combined.length < 3) {
      [
        { label: '월급', item: '월급', amount: 0, category: '소득', paymentMethod: '계좌이체' },
        { label: '부수입', item: '부수입', amount: 0, category: '소득', paymentMethod: '계좌이체' },
        { label: '환급·캐시백', item: '환급/캐시백', amount: 0, category: '소득', paymentMethod: '계좌이체' }
      ].forEach(function (d) {
        if (!combined.some(function (p) { return p.item === d.item || p.label === d.label; })) combined.push(d);
      });
    }

    if (wrap) wrap.style.display = combined.length ? 'block' : 'none';
    row.innerHTML = combined.map(function (p, i) {
      return '<button type="button" class="preset-chip" data-preset-idx="' + i + '">' + esc(p.label) + (p.amount > 0 ? ' <span class="num">' + fmtCompactWon(p.amount) + '</span>' : '') + '</button>';
    }).join('');
    row._presets = combined;
  }

  function findMatchedCardExcludeKeyword(paymentMethod, category, item, memo) {
    const cards = (appData && appData.settings && Array.isArray(appData.settings.cards)) ? appData.settings.cards : [];
    if (!cards.length) return '';
    const payHay = (String(paymentMethod || '') + ' ' + String(category || '')).toLowerCase();
    const textHay = (String(item || '') + ' ' + String(memo || '') + ' ' + String(category || '')).toLowerCase();
    const skCounts = {};
    cards.forEach(function (c) {
      const sk = String(c && c.name ? c.name : '').trim().toLowerCase().split(/\s+/)[0];
      if (sk) skCounts[sk] = (skCounts[sk] || 0) + 1;
    });
    for (let i = 0; i < cards.length; i++) {
      const cc = cards[i];
      const nameLow = String(cc.name || '').trim().toLowerCase();
      if (!nameLow) continue;
      const shortKey = nameLow.split(/\s+/)[0];
      const useShort = shortKey.length >= 2 && skCounts[shortKey] === 1 && shortKey !== '신용카드' && shortKey !== '카드';
      const cardMatch = payHay.indexOf(nameLow) !== -1 || (useShort && payHay.indexOf(shortKey) !== -1);
      if (!cardMatch) continue;
      const kws = Array.isArray(cc.excludeKeywords) ? cc.excludeKeywords : [];
      for (let j = 0; j < kws.length; j++) {
        const clean = String(kws[j] || '').trim();
        if (clean && textHay.indexOf(clean.toLowerCase()) !== -1) return clean;
      }
    }
    return '';
  }

  function syncEntryCardMatchHint() {
    const box = document.getElementById('entryCardMatchHint');
    if (!box) return;
    const cat = (document.getElementById('entryCategory') || {}).value || '';
    const pay = (document.getElementById('entryPayment') || {}).value || '';
    const rt = window.JoonParser ? JoonParser.detectCategoryAndType(cat, pay).recordType : 'expense';
    const payLow = pay.toLowerCase();
    const looksLikeCreditCard = rt === 'expense' && payLow.indexOf('카드') !== -1 && payLow.indexOf('체크') === -1;

    if (!looksLikeCreditCard || isPaymentMatchedToConfiguredCard(pay, appData)) {
      box.style.display = 'none';
      box.innerHTML = '';
      return;
    }

    const configured = getConfiguredCardNames(appData);
    const firstCard = configured[0] || '';
    const switchBtnHtml = firstCard
      ? '<button type="button" class="entry-hint-btn" data-switch-pay="' + esc(firstCard) + '">' + esc(firstCard) + '로 변경</button>'
      : '';
    box.style.display = 'flex';
    box.innerHTML =
      '<span class="entry-hint-text">내 카드 목록에 없는 <strong>' + esc(pay) + '</strong>라 카드 실적에 합산되지 않아요.</span>' +
      '<div class="entry-hint-actions">' +
        switchBtnHtml +
        '<button type="button" class="entry-hint-link" data-open-card-settings="1">카드 설정 →</button>' +
      '</div>';
  }

  function syncEntryExcludePerfUI() {
    const wrap = document.getElementById('entryExcludeCardPerfWrap');
    const cb = document.getElementById('entryExcludeCardPerf');
    const hint = document.getElementById('entryExcludeCardPerfHint');
    if (!wrap || !cb) return;
    const cat = (document.getElementById('entryCategory') || {}).value || '';
    const pay = (document.getElementById('entryPayment') || {}).value || '';
    const item = (document.getElementById('entryItem') || {}).value || '';
    const memo = (document.getElementById('entryMemo') || {}).value || '';
    const rt = window.JoonParser ? JoonParser.detectCategoryAndType(cat, pay).recordType : 'expense';
    const isExpense = rt === 'expense';
    wrap.style.display = isExpense ? 'flex' : 'none';
    syncEntryCardMatchHint();
    if (!isExpense) {
      cb.checked = false;
      return;
    }
    if (hint) {
      const matchedKw = findMatchedCardExcludeKeyword(pay, cat, item, memo);
      if (matchedKw && !cb.checked) {
        hint.textContent = '제외 키워드("' + matchedKw + '")에 해당해 카드 실적에서 자동 제외됩니다';
        hint.classList.add('matched');
      } else {
        hint.textContent = '택시·상품권·관리비 등 전월실적 제외 결제';
        hint.classList.remove('matched');
      }
    }
  }

  function setEntryTypeUI(type) {
    document.querySelectorAll('#entryTypeSeg .seg-btn').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-type') === type); });
    const cat = document.getElementById('entryCategory');
    const pay = document.getElementById('entryPayment');
    if (type === 'income') { cat.value = '소득'; pay.value = '계좌이체'; }
    else if (type === 'saving') { if (cat.value !== '비상금/저축' && cat.value !== '부채 상환') cat.value = '비상금/저축'; pay.value = '계좌이체'; }
    else { if (cat.value === '소득' || cat.value === '비상금/저축' || cat.value === '부채 상환') { cat.value = '변동 생활비'; pay.value = '체크/생활비'; } }
    renderPresetChips(type);
    syncEntryExcludePerfUI();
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
    const exclCb = document.getElementById('entryExcludeCardPerf');
    if (exclCb) exclCb.checked = false;
    document.getElementById('syncAccountWrap').style.display = 'flex';
    document.getElementById('entryDeleteBtn').style.display = 'none';
    document.getElementById('entrySubmitBtn').textContent = '기록 저장';
    document.getElementById('entryDate').value = presetDate || (appData && appData.today) || new Date().toISOString().slice(0, 10);
    setEntryTypeUI('expense');
    const scroller = document.querySelector('#entryModal .sheet-scroll');
    if (scroller) scroller.scrollTop = 0;
    openModal('entryModal');
  }

  function openEditEntryModal(rowIndex) {
    const entry = getAllLoadedExpenses().find(function (it) { return String(it.rowIndex) === String(rowIndex); });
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
    const exclCb = document.getElementById('entryExcludeCardPerf');
    if (exclCb) exclCb.checked = rt === 'expense' && !!entry.excludeFromCardPerf;
    syncEntryExcludePerfUI();
    document.getElementById('syncAccountWrap').style.display = 'none';
    document.getElementById('entryDeleteBtn').style.display = 'block';
    document.getElementById('entrySubmitBtn').textContent = '수정 내용 저장';
    renderPresetChips(rt);
    const scroller = document.querySelector('#entryModal .sheet-scroll');
    if (scroller) scroller.scrollTop = 0;
    openModal('entryModal');
  }

  function applyNaturalParsed(parsed) {
    if (!parsed) return;
    const resolvedPm = resolveConfiguredPaymentMethod(parsed.paymentMethod, appData);
    if (parsed.amount > 0) document.getElementById('entryAmount').value = parsed.amount.toLocaleString('ko-KR');
    if (parsed.item) document.getElementById('entryItem').value = parsed.item;
    if (parsed.date) document.getElementById('entryDate').value = parsed.date;
    ensureSelectOption(document.getElementById('entryCategory'), parsed.category);
    document.getElementById('entryCategory').value = parsed.category;
    ensureSelectOption(document.getElementById('entryPayment'), resolvedPm);
    document.getElementById('entryPayment').value = resolvedPm;
    document.querySelectorAll('#entryTypeSeg .seg-btn').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-type') === parsed.recordType); });
    renderPresetChips(parsed.recordType);
    syncEntryExcludePerfUI();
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
    const rt = JoonParser.detectCategoryAndType(category, payment).recordType;
    const exclCb = document.getElementById('entryExcludeCardPerf');
    const excludeFromCardPerf = rt === 'expense' && !!(exclCb && exclCb.checked);

    if (!item || amount <= 0) { showToast('항목명과 0원 이상의 금액을 입력해 주세요.', true); return; }

    const isEdit = !!rowIdxVal;
    const snapshot = appData ? JSON.parse(JSON.stringify(appData)) : null;
    closeModal('entryModal');

    // Optimistic UI
    if (appData && appData.expenses && Array.isArray(appData.expenses.items)) {
      if (isEdit) {
        const t = appData.expenses.items.find(function (it) { return String(it.rowIndex) === String(rowIdxVal); });
        if (t) Object.assign(t, { date: dateStr, month: dateStr.slice(0, 7), category: category, item: item, amount: amount, memo: memo || '-', paymentMethod: payment, recordType: rt, isIncome: rt === 'income', isSaving: rt === 'saving', excludeFromCardPerf: excludeFromCardPerf, cardPerfExcluded: excludeFromCardPerf });
      } else {
        appData.expenses.items.unshift({ rowIndex: 'tmp_' + Date.now(), date: dateStr, month: dateStr.slice(0, 7), category: category, item: item, amount: amount, memo: memo || '-', paymentMethod: payment, recordType: rt, isIncome: rt === 'income', isSaving: rt === 'saving', excludeFromCardPerf: excludeFromCardPerf, cardPerfExcluded: excludeFromCardPerf });
        selectedMonth = dateStr.slice(0, 7);
      }
      renderAll(appData);
    }

    setSyncState('syncing', isEdit ? '수정 중' : '저장 중');
    const req = isEdit
      ? JoonAPI.invoke('updateExpense', [coerceRowId(rowIdxVal), dateStr, category, item, amount, memo, payment, excludeFromCardPerf])
      : JoonAPI.invoke('addExpense', [dateStr, category, item, amount, memo, payment, syncAcc ? coerceRowId(syncAcc) : null, excludeFromCardPerf]);

    req.then(function (data) {
      appData = data;
      extraExpenses = [];
      loadedOlderMonths = {};
      allOlderLoaded = false;
      selectedMonth = dateStr.slice(0, 7);
      saveLocalCache(data);
      renderAll(data);
      setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', syncLabelFromData(data));
      showToast(isEdit ? '기록이 수정되었습니다.' : (syncAcc ? '기록과 계좌 잔액이 함께 저장되었습니다.' : '기록이 저장되었습니다.'));
    }).catch(function (err) {
      if (snapshot) { appData = snapshot; renderAll(snapshot); }
      setSyncState('error', '저장 실패');
      showToast('저장 실패: ' + (err.message || err), true);
    });
  }

  function requestDeleteExpense(rowIndex) {
    const entry = getAllLoadedExpenses().find(function (it) { return String(it.rowIndex) === String(rowIndex); });
    const label = entry ? '"' + entry.item + '" (' + fmtWon(entry.amount) + ')' : '선택한 항목';
    openConfirm('기록 삭제', label + ' 항목을 삭제할까요?', '삭제', function () {
      closeModal('entryModal');
      setSyncState('syncing', '삭제 중');
      JoonAPI.invoke('deleteExpense', [coerceRowId(rowIndex)]).then(function (data) {
        appData = data;
        saveLocalCache(data);
        renderAll(data);
        setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', syncLabelFromData(data));
        showToast('항목이 삭제되었습니다.');
      }).catch(function (err) {
        setSyncState('error', '삭제 실패');
        showToast('삭제 실패: ' + (err.message || err), true);
      });
    });
  }

  /* ---------------- AI Screenshot Scan Helpers & Modals ---------------- */

  function prepareImageForScan(file, maxDim) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function (ev) {
        const img = new Image();
        img.onload = function () {
          const limit = maxDim || 1280;
          const scale = Math.min(1, limit / Math.max(img.width || 1, img.height || 1));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          try {
            const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
            resolve({ imageBase64: dataUrl.split(',')[1] || '', mimeType: 'image/jpeg' });
          } catch (err) {
            const raw = String(ev.target.result || '');
            resolve({ imageBase64: raw.split(',')[1] || '', mimeType: file.type || 'image/jpeg' });
          }
        };
        img.onerror = function () { reject(new Error('이미지 파일을 읽을 수 없습니다.')); };
        img.src = ev.target.result;
      };
      reader.onerror = function () { reject(new Error('파일을 열 수 없습니다.')); };
      reader.readAsDataURL(file);
    });
  }

  async function callScanImageApi(mode, file) {
    const hasFb = !!(window.PebblFirebase && window.PebblFirebase.getIdToken);
    const token = hasFb ? await window.PebblFirebase.getIdToken() : null;
    if (!token) {
      const err = new Error('Google 로그인 후 AI 스크린샷 스캔을 사용할 수 있습니다.');
      err.code = 'AUTH_REQUIRED';
      throw err;
    }
    const imgPayload = await prepareImageForScan(file, 1280);
    const resp = await fetch('/api/scan-image', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token
      },
      body: JSON.stringify({
        mode: mode,
        imageBase64: imgPayload.imageBase64,
        mimeType: imgPayload.mimeType,
        today: (appData && appData.today) || new Date().toISOString().slice(0, 10),
        paymentMethods: getDynamicPaymentMethods(appData)
      })
    });
    const text = await resp.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) {}
    if (!resp.ok || !json || !json.ok) {
      const msg = (json && json.error) || ('AI 스캔 요청 실패 (HTTP ' + resp.status + ')');
      const err = new Error(msg);
      err.code = (json && json.code) || 'SCAN_ERROR';
      throw err;
    }
    return json;
  }

  function openSmsModal() {
    closeModal('entryModal');
    document.getElementById('smsStepInput').style.display = 'block';
    document.getElementById('smsStepReview').style.display = 'none';
    document.getElementById('smsRawTextarea').value = '';
    const loadingEl = document.getElementById('receiptScanLoading');
    if (loadingEl) loadingEl.classList.remove('show');
    smsDraftItems = [];
    openModal('smsModal');
  }

  function openIsaScanModal() {
    document.getElementById('isaScanStepUpload').style.display = 'block';
    document.getElementById('isaScanStepReview').style.display = 'none';
    const loadingEl = document.getElementById('isaScanLoading');
    if (loadingEl) loadingEl.classList.remove('show');
    isaScanDraftItems = [];
    openModal('isaScanModal');
  }

  function renderIsaScanReview() {
    const checked = isaScanDraftItems.filter(function (x) { return x.checked; });
    const updCnt = checked.filter(function (x) { return x.isUpdate; }).length;
    const newCnt = checked.length - updCnt;
    document.getElementById('isaScanReviewSummary').textContent = checked.length + '종 선택 · 업데이트 ' + updCnt + ' / 신규 ' + newCnt;
    const saveBtn = document.getElementById('isaScanSaveAllBtn');
    saveBtn.disabled = !checked.length;
    saveBtn.textContent = checked.length + '종 한 번에 반영';

    const accOpts = [
      { v: 'isa', l: 'ISA' },
      { v: 'pension', l: '연금저축' },
      { v: 'irp', l: 'IRP' },
      { v: 'general', l: '일반 주식' }
    ];

    document.getElementById('isaScanReviewList').innerHTML = isaScanDraftItems.map(function (it, i) {
      const badge = it.isUpdate
        ? '<span class="scan-badge update">기존 업데이트</span>'
        : '<span class="scan-badge">신규 추가</span>';
      const curAcc = HOLDING_ACC_LABELS[it.accountType] ? it.accountType : 'general';
      const accSelHtml = '<select class="isa-scan-acc-sel" aria-label="계좌 구분">' + accOpts.map(function (o) {
        return '<option value="' + o.v + '" ' + (curAcc === o.v ? 'selected' : '') + '>' + o.l + '</option>';
      }).join('') + '</select>';
      return '<div class="sms-item-card ' + (it.checked ? '' : 'unchecked') + '" data-isa-scan-idx="' + i + '">' +
        '<div class="sms-item-top">' +
          '<input type="checkbox" class="isa-scan-chk" ' + (it.checked ? 'checked' : '') + '>' +
          badge +
          accSelHtml +
        '</div>' +
        '<div class="sms-edit-grid">' +
          '<input type="text" class="isa-scan-name" value="' + esc(it.name) + '" placeholder="종목명">' +
          '<input type="text" class="isa-scan-ticker num" value="' + esc(it.ticker || '') + '" placeholder="종목코드(선택)">' +
        '</div>' +
        '<div class="isa-scan-grid">' +
          '<label>수량(주)<input type="number" step="any" class="isa-scan-qty num" value="' + it.qty + '"></label>' +
          '<label>평균매입가<input type="number" class="isa-scan-avg num" value="' + Math.round(it.avgPrice || 0) + '"></label>' +
          '<label>현재가<input type="number" class="isa-scan-cur num" value="' + Math.round(it.currentPrice || 0) + '"></label>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function renderSmsReview() {
    const checkedItems = smsDraftItems.filter(function (x) { return x.checked; });
    const total = checkedItems.reduce(function (s, x) { return s + Number(x.amount || 0); }, 0);
    document.getElementById('smsReviewSummary').textContent = checkedItems.length + '건 선택 · 합계 ' + fmtWon(total);
    document.getElementById('smsSaveAllBtn').disabled = !checkedItems.length;
    document.getElementById('smsSaveAllBtn').textContent = checkedItems.length + '건 한 번에 저장';

    const cats = ['변동 생활비', '고정비(신용카드)', '고정비(자동이체)', '기부', '비상금/저축', '부채 상환', '소득'];
    const pays = getDynamicPaymentMethods(appData);

    document.getElementById('smsReviewList').innerHTML = smsDraftItems.map(function (it, i) {
      const warnHtml = it.warning ? '<span class="sms-warn-tag ' + (it.warningType === 'dup' ? 'dup' : '') + '">' + esc(it.warning) + '</span>' : '';
      const catOpts = cats.indexOf(it.category) === -1 && it.category ? cats.concat([it.category]) : cats;
      const payOpts = pays.indexOf(it.paymentMethod) === -1 && it.paymentMethod ? pays.concat([it.paymentMethod]) : pays;
      return '<div class="sms-item-card ' + (it.checked ? '' : 'unchecked') + '" data-sms-idx="' + i + '"><div class="sms-item-top"><input type="checkbox" class="sms-chk" ' + (it.checked ? 'checked' : '') + '><span class="num" style="font-size:12px;font-weight:700;color:var(--ink-sub);">' + esc(it.date) + '</span>' + warnHtml + '</div><div class="sms-edit-grid"><input type="text" class="sms-item-name" value="' + esc(it.item) + '" placeholder="항목명"><input type="number" class="sms-item-amt num" value="' + it.amount + '" placeholder="금액"><select class="sms-item-cat">' + catOpts.map(function (c) { return '<option value="' + esc(c) + '" ' + (it.category === c ? 'selected' : '') + '>' + esc(c) + '</option>'; }).join('') + '</select><select class="sms-item-pay">' + payOpts.map(function (p) { return '<option value="' + esc(p) + '" ' + (it.paymentMethod === p ? 'selected' : '') + '>' + esc(p) + '</option>'; }).join('') + '</select></div></div>';
    }).join('');
  }

  /* ---------------- Account, Holding, Onboarding, Settings & Connect Modals ---------------- */

  function openAccountCreateModal() {
    document.getElementById('accountSheetTitle').textContent = '새 계좌 추가';
    document.getElementById('accountSheetSub').textContent = '예금·CMA·생활비 통장이나 부채 계좌를 추가할 수 있어요.';
    document.getElementById('editAccRow').value = '';
    document.getElementById('accountMetaGroup').style.display = 'block';
    document.getElementById('editAccName').value = '';
    document.getElementById('editAccType').value = 'cash';
    document.getElementById('editAccNote').value = '';
    document.getElementById('editAccAmount').value = '0';
    document.getElementById('accountDeleteBtn').style.display = 'none';
    openModal('accountModal');
  }

  function openAccountEditModal(rowIndex) {
    if (!appData) return;
    const acc = (appData.accounts || []).find(function (a) { return String(a.rowIndex) === String(rowIndex); });
    if (!acc) return;
    const editable = isEditableCustomMode();
    document.getElementById('accountSheetTitle').textContent = editable ? '계좌 수정' : acc.name;
    document.getElementById('accountSheetSub').textContent = editable
      ? (acc.note || '계좌 이름, 유형, 잔액을 자유롭게 수정하세요.')
      : ((acc.note || '기타 계좌') + ' · 시트 C' + acc.rowIndex);
    document.getElementById('editAccRow').value = String(acc.rowIndex);
    document.getElementById('editAccAmount').value = Math.round(Math.abs(acc.amount)).toLocaleString('ko-KR');
    document.getElementById('accountMetaGroup').style.display = editable ? 'block' : 'none';
    document.getElementById('accountDeleteBtn').style.display = editable ? 'block' : 'none';
    if (editable) {
      document.getElementById('editAccName').value = acc.name || '';
      const inferredType = acc.accountType || (acc.isDebt ? 'debt' : (acc.isCma ? 'cma' : 'cash'));
      document.getElementById('editAccType').value = inferredType;
      document.getElementById('editAccNote').value = acc.note || '';
    }
    openModal('accountModal');
  }

  function openHoldingModal(holdingId) {
    const etfs = (appData && appData.isa && appData.isa.etfs) ? appData.isa.etfs : [];
    const found = holdingId ? etfs.find(function (x) { return String(x.id) === String(holdingId); }) : null;
    document.getElementById('holdingSheetTitle').textContent = found ? '종목 수정' : '종목 추가';
    document.getElementById('editHoldingId').value = found ? String(found.id) : '';
    const accEl = document.getElementById('editHoldingAccount');
    if (accEl) {
      const defAcc = holdingAccountFilter !== 'ALL' ? holdingAccountFilter : 'isa';
      accEl.value = found ? (HOLDING_ACC_LABELS[found.accountType] ? found.accountType : 'general') : defAcc;
    }
    document.getElementById('editHoldingName').value = found ? (found.name || '') : '';
    document.getElementById('editHoldingTicker').value = found ? (found.ticker || '') : '';
    document.getElementById('editHoldingQty').value = found ? String(found.qty || 0) : '';
    document.getElementById('editHoldingAvg').value = found ? Math.round(Number(found.avgPrice || 0)).toLocaleString('ko-KR') : '';
    document.getElementById('editHoldingCur').value = found ? Math.round(Number(found.currentPrice || 0)).toLocaleString('ko-KR') : '';
    document.getElementById('holdingDeleteBtn').style.display = found ? 'block' : 'none';
    openModal('holdingModal');
  }

  function openOnboardingModal() {
    const s = (appData && appData.settings) ? appData.settings : {};
    const wk = Number(s.weeklyDebitLimit || 150000);
    document.getElementById('onbWeeklyLimit').value = Math.round(wk).toLocaleString('ko-KR');
    document.querySelectorAll('#onbWeeklyChips .s-quick-chip').forEach(function (b) {
      b.classList.toggle('active', Number(b.getAttribute('data-onb-val')) === wk);
    });
    document.getElementById('onbPaydayDay').value = s.paydayDay || 25;
    const onbAdv = document.getElementById('onbPaydayAdvance');
    if (onbAdv) onbAdv.checked = s.paydayAdvanceOnHoliday !== false;
    const firstCard = (Array.isArray(s.cards) && s.cards[0]) ? s.cards[0].name : '주력 신용카드';
    document.getElementById('onbCardName').value = firstCard;
    openModal('onboardingModal');
  }

  function startGoogleSignIn(triggerBtn) {
    if (!window.PebblFirebase) {
      showToast('클라우드 인증 모듈이 아직 준비되지 않았습니다. 잠시 후 다시 시도해 주세요.', true);
      return;
    }
    const fallbackBox = document.getElementById('popupFallbackBox');
    const fallbackLink = document.getElementById('popupFallbackLink');
    if (fallbackBox) fallbackBox.classList.remove('show');

    const prevText = triggerBtn ? triggerBtn.textContent : '';
    if (triggerBtn) triggerBtn.disabled = true;

    window.PebblFirebase.signInWithGoogle().then(function (user) {
      if (!user) return;
      JoonAPI.setPreferredMode('firebase');
      try { localStorage.removeItem(LOCAL_CACHE_KEY); } catch (e) {}
      closeModal('connectModal');
      refreshCloudAccountUI();
      showToast((user.displayName || 'Google') + ' 계정으로 로그인되었습니다.');
      loadData(true);
    }).catch(function (err) {
      const code = err && err.code ? err.code : '';
      if (code === 'auth/popup-blocked' || code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request' || code === 'auth/operation-not-supported-in-this-environment') {
        if (fallbackLink) {
          const u = new URL(window.location.href);
          if (u.hostname === '127.0.0.1') u.hostname = 'localhost';
          fallbackLink.href = u.toString();
        }
        if (fallbackBox) fallbackBox.classList.add('show');
        openConnectModal();
        showToast('팝업이 차단되었거나 닫혔습니다. 새 브라우저 창 링크로 로그인해 주세요.', true);
      } else {
        showToast('Google 로그인 실패: ' + (err && err.message ? err.message : err), true);
      }
    }).finally(function () {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        if (prevText && triggerBtn.id === 'bannerGoogleLoginBtn') triggerBtn.textContent = prevText;
      }
    });
  }

  const SETTINGS_PAGE_TITLES = {
    menu: '설정',
    budget: '예산 · 월급날',
    goals: '저축 · 부채 목표',
    cards: '카드 실적 · 제외 규칙',
    presets: '빠른 기록 프리셋',
    guide: '피블 사용 가이드'
  };

  function formatShortMan(n) {
    const v = Number(n || 0);
    if (v >= 100000000) {
      const eok = v / 100000000;
      return (Number.isInteger(eok) ? eok.toLocaleString('ko-KR') : Number(eok.toFixed(2)).toLocaleString('ko-KR')) + '억';
    }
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

  function buildCustomCardRowHtml(card) {
    const c = card || {};
    const cid = c.id || ('card_' + Date.now() + '_' + Math.floor(Math.random() * 1000));
    const targetVal = c.target ? Math.round(Number(c.target)).toLocaleString('ko-KR') : '300,000';
    const exclKws = Array.isArray(c.excludeKeywords) ? c.excludeKeywords.join(', ') : String(c.excludeKeywords || '');
    return '<div class="custom-card-item" data-card-id="' + esc(cid) + '">' +
      '<div class="s-dyn-top">' +
        '<input type="text" class="s-dyn-name cc-name" placeholder="카드명 (예: 현대카드, 토스뱅크)" value="' + esc(c.name || '') + '">' +
        '<span class="s-dyn-amt-wrap"><input type="text" inputmode="numeric" class="s-dyn-amt num cc-target" data-comma="1" placeholder="300,000" value="' + targetVal + '"><span class="s-unit">원</span></span>' +
        '<button type="button" class="s-dyn-del" data-remove-row="1" aria-label="카드 삭제">×</button>' +
      '</div>' +
      '<div class="s-dyn-sub-row">' +
        '<span class="s-dyn-sub-tag">실적 제외</span>' +
        '<input type="text" class="s-dyn-kw cc-excl-kw" placeholder="제외 키워드 (예: 택시, 대중교통, 관리비, 세금)" value="' + esc(exclKws) + '">' +
      '</div>' +
      '<div class="s-dyn-sub-row">' +
        '<span class="s-dyn-sub-tag">메모</span>' +
        '<input type="text" class="s-dyn-kw cc-note" placeholder="안내 문구 (예: 실적 30만 · 매월 12일 결제)" value="' + esc(c.note || '') + '">' +
      '</div>' +
    '</div>';
  }

  function buildPresetRowHtml(p) {
    const pays = getDynamicPaymentMethods(appData);
    const payOpts = (p.paymentMethod && pays.indexOf(p.paymentMethod) === -1) ? pays.concat([p.paymentMethod]) : pays;
    const amtVal = p.amount ? Math.round(Number(p.amount)).toLocaleString('ko-KR') : '';
    return '<div class="s-dyn-row">' +
      '<div class="s-dyn-top">' +
        '<input type="text" class="s-dyn-name pr-item" placeholder="항목명 (예: 커피)" value="' + esc(p.item || p.label || '') + '">' +
        '<span class="s-dyn-amt-wrap"><input type="text" inputmode="numeric" class="s-dyn-amt num pr-amt" data-comma="1" placeholder="0" value="' + amtVal + '"><span class="s-unit">원</span></span>' +
        '<button type="button" class="s-dyn-del" data-remove-row="1" aria-label="프리셋 삭제">×</button>' +
      '</div>' +
      '<div class="s-dyn-sub-row">' +
        '<span class="s-dyn-sub-tag">결제수단</span>' +
        '<select class="s-dyn-select pr-pay">' + payOpts.map(function (pm) { return '<option value="' + esc(pm) + '" ' + (p.paymentMethod === pm ? 'selected' : '') + '>' + esc(pm) + '</option>'; }).join('') + '</select>' +
      '</div>' +
    '</div>';
  }

  function syncWeeklyQuickChips() {
    const cur = parseDigits(document.getElementById('setWeeklyLimit').value);
    document.querySelectorAll('#weeklyQuickStrip .s-quick-chip').forEach(function (btn) {
      btn.classList.toggle('active', Number(btn.getAttribute('data-set-val')) === cur);
    });
  }

  function syncNetWorthGoalQuickChips() {
    const el = document.getElementById('setNetWorthGoal');
    const cur = el ? parseDigits(el.value) : 0;
    document.querySelectorAll('#netWorthGoalQuickStrip .s-quick-chip').forEach(function (btn) {
      btn.classList.toggle('active', Number(btn.getAttribute('data-set-val')) === cur);
    });
  }

  function refreshSettingsMenuSummaries() {
    const w = parseDigits(document.getElementById('setWeeklyLimit').value) || 150000;
    const pd = Number(document.getElementById('setPaydayDay').value || 25);
    const nwGoalEl = document.getElementById('setNetWorthGoal');
    const nwGoal = nwGoalEl ? parseDigits(nwGoalEl.value) : 0;
    const cma = parseDigits(document.getElementById('setCmaGoal').value) || 3000000;
    const rev = parseDigits(document.getElementById('setRevThresh').value) || 2000000;
    const ct = parseDigits(document.getElementById('setCardTarget').value) || 300000;
    const autoCnt = document.querySelectorAll('#hyundaiAutoEditor .s-dyn-row, #samsungAutoEditor .s-dyn-row').length;
    const customCardCnt = document.querySelectorAll('#customCardsEditor .custom-card-item').length;
    const presetCnt = document.querySelectorAll('#presetEditor .s-dyn-row').length;

    const elBudget = document.getElementById('sMenuValBudget');
    if (elBudget) elBudget.textContent = '주 ' + formatShortMan(w) + ' · ' + pd + '일';
    const elGoals = document.getElementById('sMenuValGoals');
    if (elGoals) {
      const trackDebtEl = document.getElementById('setTrackDebt');
      const trackOn = trackDebtEl ? !!trackDebtEl.checked : isDebtTrackingActive(appData);
      const parts = [];
      if (nwGoal > 0) parts.push('순자산 ' + formatShortMan(nwGoal));
      parts.push('비상금 ' + formatShortMan(cma));
      if (trackOn && parts.length < 2) parts.push('부채 ON');
      elGoals.textContent = parts.join(' · ');
    }
    const elCards = document.getElementById('sMenuValCards');
    if (elCards) {
      elCards.textContent = isEditableCustomMode()
        ? (customCardCnt + '장 · ' + formatShortMan(ct))
        : (formatShortMan(ct) + ' · ' + autoCnt + '건');
    }
    const elPresets = document.getElementById('sMenuValPresets');
    if (elPresets) elPresets.textContent = presetCnt + '개';

    const elChar = document.getElementById('sMenuValChar');
    if (elChar && window.PebblCharacter) {
      const cfg = PebblCharacter.getConfig();
      const presetList = typeof PebblCharacter.getPresets === 'function' ? PebblCharacter.getPresets() : PebblCharacter.PRESETS;
      const preset = presetList.find(function (p) { return p.id === cfg.preset; });
      elChar.textContent = preset ? preset.name : '피블';
    }
    syncThemeControlUI();
    refreshCloudAccountUI();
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
    if (target === 'goals') syncNetWorthGoalQuickChips();
    const sheet = document.querySelector('#settingsModal .sheet');
    if (sheet) sheet.scrollTop = 0;
  }

  function syncDebtGoalFieldsUI() {
    const cb = document.getElementById('setTrackDebt');
    const wrap = document.getElementById('debtGoalFields');
    if (cb && wrap) wrap.style.display = cb.checked ? 'block' : 'none';
  }

  function openSettingsModal(initialPage) {
    if (!appData || !appData.settings) return;
    const s = appData.settings;
    document.getElementById('setWeeklyLimit').value = Math.round(Number(s.weeklyDebitLimit || 150000)).toLocaleString('ko-KR');
    document.getElementById('setPaydayDay').value = s.paydayDay;
    const paydayAdvCb = document.getElementById('setPaydayAdvance');
    if (paydayAdvCb) paydayAdvCb.checked = s.paydayAdvanceOnHoliday !== false;
    const nwGoalEl = document.getElementById('setNetWorthGoal');
    if (nwGoalEl) {
      const nwVal = Math.max(0, Math.round(Number(s.netWorthGoal || 0)));
      nwGoalEl.value = nwVal > 0 ? nwVal.toLocaleString('ko-KR') : '';
    }
    syncNetWorthGoalQuickChips();
    document.getElementById('setCmaGoal').value = Math.round(Number(s.cmaGoal || 3000000)).toLocaleString('ko-KR');
    document.getElementById('setCmaAdd').value = Math.round(Number(s.cmaPlannedAdd || 0)).toLocaleString('ko-KR');
    const trackCb = document.getElementById('setTrackDebt');
    if (trackCb) trackCb.checked = isDebtTrackingActive(appData);
    syncDebtGoalFieldsUI();
    document.getElementById('setRevThresh').value = Math.round(Number(s.revolvingAlertThreshold || 2000000)).toLocaleString('ko-KR');
    document.getElementById('setRevPay').value = Math.round(Number(s.revolvingPlannedPay || 0)).toLocaleString('ko-KR');
    document.getElementById('setCardTarget').value = Math.round(Number(s.cardTarget || 300000)).toLocaleString('ko-KR');
    document.getElementById('setHyundaiNote').value = s.hyundaiNote || '';
    document.getElementById('setSamsungNote').value = s.samsungNote || '';
    document.getElementById('hyundaiAutoEditor').innerHTML = (s.hyundaiAutopay || []).map(buildAutopayRowHtml).join('');
    document.getElementById('samsungAutoEditor').innerHTML = (s.samsungAutopay || []).map(buildAutopayRowHtml).join('');
    document.getElementById('presetEditor').innerHTML = (s.quickPresets || []).map(buildPresetRowHtml).join('');

    const editable = isEditableCustomMode();
    const customCardsSection = document.getElementById('customCardsSection');
    const legacyCardTabsWrap = document.getElementById('legacyCardTabsWrap');
    if (customCardsSection && legacyCardTabsWrap) {
      customCardsSection.style.display = editable ? 'block' : 'none';
      legacyCardTabsWrap.style.display = editable ? 'none' : 'block';
      if (editable) {
        const cardsArr = Array.isArray(s.cards) ? s.cards : [
          { id: 'card_a', name: '신용카드 A', target: s.cardTarget || 300000, note: s.hyundaiNote || '', autopay: s.hyundaiAutopay || [] },
          { id: 'card_b', name: '신용카드 B', target: s.cardTarget || 300000, note: s.samsungNote || '', autopay: s.samsungAutopay || [] }
        ];
        document.getElementById('customCardsEditor').innerHTML = cardsArr.length
          ? cardsArr.map(buildCustomCardRowHtml).join('')
          : '<div class="s-empty-note">등록된 카드가 없습니다. [+ 카드 추가]를 눌러보세요.</div>';
      }
    }

    showSettingsPage(typeof initialPage === 'string' && SETTINGS_PAGE_TITLES[initialPage] ? initialPage : 'menu');
    openModal('settingsModal');
  }

  function openConnectModal() {
    const cfg = JoonAPI.getConfig();
    document.getElementById('connectUrlInput').value = cfg.url || '';
    document.getElementById('connectPinInput').value = cfg.pin || '';
    document.getElementById('shareLinkWrap').style.display = cfg.url ? 'block' : 'none';
    const sheetDetails = document.getElementById('sheetConnectDetails');
    if (sheetDetails && JoonAPI.getTransportMode() === 'gas_api') sheetDetails.open = true;
    const fallbackLink = document.getElementById('popupFallbackLink');
    if (fallbackLink) {
      const u = new URL(window.location.href);
      if (u.hostname === '127.0.0.1') u.hostname = 'localhost';
      fallbackLink.href = u.toString();
    }
    refreshCloudAccountUI();
    openModal('connectModal');
  }

  /* ---------------- Character Room & Studio Workspace ---------------- */

  let activeRoomTab = 'room';
  let studioLocalGlbUrl = '';
  let previewEvolutionLevel = null;
  let studioPreviewState = 'steady';
  let aiCharStyle = 'ceramic';
  let aiCharMode = 'quad';
  let aiCharGenerating = false;
  let aiCharCutoutEnabled = true;
  let aiCharLastSheet = null;
  let aiCharCopyTimer = null;

  function revokeStudioLocalGlb() {
    if (studioLocalGlbUrl) {
      try { URL.revokeObjectURL(studioLocalGlbUrl); } catch (e) {}
      studioLocalGlbUrl = '';
    }
  }

  function buildGeminiFreePrompt(style, mode) {
    let styleDesc = '따뜻하고 미니멀한 무광 도자기·세라믹 3D 디자이너 토이 피규어(부드러운 자연광, 매트 질감)';
    if (style === 'plush') {
      styleDesc = '보송보송한 한국식 수제 솜인형·양모펠트 봉제 인형(부드러운 극세사 밍키 원단 질감, 섬세한 자수 눈과 분홍 실 볼터치, 통통하고 말랑한 솜 팔다리, 미니 니트 옷 질감, 머리 위 금속 키링 고리·끈 없이 바닥에 서는 인형)';
    } else if (style === 'voxel') {
      styleDesc = '귀엽고 미니멀한 3D 복셀(모서리가 살짝 둥근 입체 큐브) 피규어(부드러운 무광 세라믹 조명)';
    }

    const header = [
      '첨부한 사진 속 주인공(반려견·고양이·사람·인형 등)의 가장 알아보기 쉬운 특징(털 색과 무늬, 귀 모양, 또는 헤어스타일·안경·옷 색감과 분위기)을 그대로 살려서, 전신 치비(2~3등신) ' + styleDesc + '로 만들어 주세요.',
      '',
      '[필수 이미지 규칙]',
      '- 비율: 1:1 정사각형',
      '- 배경: 완전히 균일한 단색 연하늘 회색(#D6E4F0) 배경만 사용',
      '- 절대 금지: 바닥 그림자, 그라데이션, 비네팅, 배경 소품, 칸 나누는 선(그리드선), 테두리, 글자·숫자·라벨은 일절 넣지 마세요.'
    ];

    if (mode === 'single') {
      return header.concat([
        '',
        '[구도]',
        '정면을 바라보는 전신 피규어 1개를 화면 정중앙에 배치하고(전체 높이의 약 68%), 사방에 넉넉한 단색(#D6E4F0) 여백을 두세요. 따뜻하고 기분 좋은 미소로 편안하게 앉아 있거나 서 있는 자세로 그려주세요.'
      ]).join('\n');
    }

    return header.concat([
      '',
      '[2×2 표정 시트 구성]',
      '보이지 않는 2×2 격자의 각 칸 정중앙에 완전히 동일한 주인공 피규어 4개를 배치하고, 캐릭터 사방에 넉넉한 단색(#D6E4F0) 여백을 두세요(서로 겹치거나 가장자리에 닿지 않게):',
      '1. 왼쪽 위 (예산 여유): 환하게 웃으며 반짝이는 눈, 작은 앞발(또는 두 손)을 신나게 들고 머리 위에 작은 세이지 그린 새싹 잎 장식',
      '2. 오른쪽 위 (예산 보통): 편안하고 온화한 미소로 차분하게 앉아 있거나 서 있는 기본 자세',
      '3. 왼쪽 아래 (예산 초과): 귀엽게 눈썹을 살짝 찡그리고 걱정스러운 표정으로 두 앞발(또는 두 손)을 모으거나 볼에 댄 자세',
      '4. 오른쪽 아래 (상환 필요): 결연하고 귀여운 집중 표정으로 차분한 청록색 머리띠를 두른 절약 의지 자세'
    ]).join('\n');
  }

  function syncGeminiPromptUi() {
    const previewEl = document.getElementById('aiCharPromptPreview');
    if (previewEl) previewEl.value = buildGeminiFreePrompt(aiCharStyle, aiCharMode);

    const titleEl = document.getElementById('aiCharUploadTitle');
    const subEl = document.getElementById('aiCharUploadSub');
    if (titleEl) {
      titleEl.textContent = aiCharMode === 'quad'
        ? '완성된 2×2 시트 이미지 올리기'
        : '완성된 캐릭터 이미지 올리기';
    }
    if (subEl) {
      subEl.textContent = aiCharMode === 'quad'
        ? '올리면 자동으로 4가지 표정으로 자르고 배경을 투명화해요'
        : '배경을 자동으로 투명하게 정리해 스테이지에 올려요';
    }

    const toggleBtn = document.getElementById('aiCharToggleCutoutBtn');
    if (toggleBtn) {
      toggleBtn.style.display = aiCharLastSheet ? 'inline-flex' : 'none';
      toggleBtn.textContent = aiCharCutoutEnabled ? '배경 투명화: 켜짐' : '배경 투명화: 원본 유지';
    }
  }

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (e) {}
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return !!ok;
    } catch (e) {
      return false;
    }
  }

  function readFileAsDataUrl(file) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(new Error('이미지 파일을 읽지 못했습니다.')); };
      reader.readAsDataURL(file);
    });
  }

  function encodeTransparentCanvas(canvas) {
    try {
      const webp = canvas.toDataURL('image/webp', 0.88);
      if (webp && webp.indexOf('data:image/webp') === 0) return webp;
    } catch (e) {}
    return canvas.toDataURL('image/png');
  }

  function prepareCutoutCell(img, sx, sy, sw, sh, opts) {
    const options = opts || {};
    const skipCutout = !!options.skipCutout;
    const clearBottomRightCorner = !!options.clearBottomRightCorner;

    const rawW = Math.max(1, Math.round(sw));
    const rawH = Math.max(1, Math.round(sh));

    if (skipCutout) {
      return { skipCutout: true, rawW: rawW, rawH: rawH, sx: sx, sy: sy, sw: sw, sh: sh };
    }

    // Cap working canvas at 440px per side so even 2048px+ sheets process instantaneously on mobile
    const maxWork = 440;
    const workScale = Math.min(1, maxWork / Math.max(rawW, rawH));
    const cw = Math.max(1, Math.round(rawW * workScale));
    const ch = Math.max(1, Math.round(rawH * workScale));

    const tmp = document.createElement('canvas');
    tmp.width = cw;
    tmp.height = ch;
    const tctx = tmp.getContext('2d', { willReadFrequently: true });
    tctx.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);

    const imgData = tctx.getImageData(0, 0, cw, ch);
    const d = imgData.data;

    // Sample corner patches (exclude bottom-right corner if Gemini sparkle watermark may sit there)
    const rs = [], gs = [], bs = [], alphas = [];
    const patches = [
      [0, 0],
      [Math.max(0, cw - 5), 0],
      [0, Math.max(0, ch - 5)]
    ];
    if (!clearBottomRightCorner) {
      patches.push([Math.max(0, cw - 5), Math.max(0, ch - 5)]);
    }
    patches.forEach(function (pt) {
      for (let py = pt[1]; py < Math.min(ch, pt[1] + 5); py++) {
        for (let px = pt[0]; px < Math.min(cw, pt[0] + 5); px++) {
          const idx = (py * cw + px) * 4;
          rs.push(d[idx]);
          gs.push(d[idx + 1]);
          bs.push(d[idx + 2]);
          alphas.push(d[idx + 3]);
        }
      }
    });
    const med = function (arr, fallback) {
      const s = arr.slice().sort(function (a, b) { return a - b; });
      return s.length ? s[Math.floor(s.length / 2)] : fallback;
    };
    const bgR = med(rs, 224), bgG = med(gs, 232), bgB = med(bs, 240);
    const medAlpha = med(alphas, 255);

    // Mask out tiny bottom-right corner watermark (e.g. consumer Gemini star) before flood-fill/bbox
    if (clearBottomRightCorner) {
      const wmX0 = Math.floor(cw * 0.84);
      const wmY0 = Math.floor(ch * 0.84);
      for (let y = wmY0; y < ch; y++) {
        for (let x = wmX0; x < cw; x++) {
          const idx = (y * cw + x) * 4;
          if (medAlpha < 40) {
            d[idx + 3] = 0;
          } else {
            d[idx] = bgR;
            d[idx + 1] = bgG;
            d[idx + 2] = bgB;
            d[idx + 3] = 255;
          }
        }
      }
    }

    const totalPx = cw * ch;
    let fgCount = 0;
    let minX = cw, minY = ch, maxX = -1, maxY = -1;

    if (medAlpha < 40) {
      // Image already has a transparent background: preserve alpha and just compute tight foreground bbox
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          const idx = (y * cw + x) * 4;
          if (d[idx + 3] > 28) {
            fgCount++;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
    } else {
      const visited = new Uint8Array(totalPx);
      const isBg = new Uint8Array(totalPx);
      const queue = new Int32Array(totalPx);
      let qHead = 0, qTail = 0;

      function bgDist(idx) {
        const dr = d[idx] - bgR;
        const dg = d[idx + 1] - bgG;
        const db = d[idx + 2] - bgB;
        return Math.sqrt(dr * dr + dg * dg + db * db);
      }

      const bgBR = bgB - bgR;
      const bgBG = bgB - bgG;
      const bgHasTint = Math.max(Math.abs(bgB - bgR), Math.abs(bgB - bgG), Math.abs(bgR - bgG)) >= 10;

      function chromaDiff(idx) {
        const dr = d[idx], dg = d[idx + 1], db = d[idx + 2];
        return Math.max(Math.abs((db - dr) - bgBR), Math.abs((db - dg) - bgBG));
      }

      function trySeed(x, y) {
        const p = y * cw + x;
        if (visited[p]) return;
        const pIdx = p * 4;
        if (bgDist(pIdx) <= 38 && (!bgHasTint || chromaDiff(pIdx) <= 16)) {
          visited[p] = 1;
          isBg[p] = 1;
          queue[qTail++] = p;
        }
      }

      for (let x = 0; x < cw; x++) { trySeed(x, 0); trySeed(x, ch - 1); }
      for (let y = 1; y < ch - 1; y++) { trySeed(0, y); trySeed(cw - 1, y); }

      const HARD_TOL = 32;
      const STEP_TOL = 15;
      const floorY0 = Math.floor(ch * 0.80);
      while (qHead < qTail) {
        const p = queue[qHead++];
        const x = p % cw;
        const y = (p - x) / cw;
        const pIdx = p * 4;
        const pr = d[pIdx], pg = d[pIdx + 1], pb = d[pIdx + 2];

        const neighbors = [
          x > 0 ? p - 1 : -1,
          x + 1 < cw ? p + 1 : -1,
          y > 0 ? p - cw : -1,
          y + 1 < ch ? p + cw : -1
        ];
        for (let ni = 0; ni < 4; ni++) {
          const np = neighbors[ni];
          if (np < 0 || visited[np]) continue;
          const nIdx = np * 4;
          const distBg = bgDist(nIdx);
          const nr = d[nIdx], ng = d[nIdx + 1], nb = d[nIdx + 2];
          const drStep = nr - pr, dgStep = ng - pg, dbStep = nb - pb;
          const distStep = Math.sqrt(drStep * drStep + dgStep * dgStep + dbStep * dbStep);
          const chromaOk = !bgHasTint || chromaDiff(nIdx) <= 16;
          let isBackground = chromaOk && (distBg <= HARD_TOL || (distBg <= 46 && distStep <= STEP_TOL));

          // In the floor zone (bottom 20%), also clean up faint cast shadows that preserve background tint
          if (!isBackground) {
            const ny = (np - (np % cw)) / cw;
            if (ny >= floorY0 && distBg <= 86 && distStep <= 22) {
              const sR = bgR - nr, sG = bgG - ng, sB = bgB - nb;
              if (sR >= -8 && sG >= -8 && sB >= -8) {
                const spread = Math.max(Math.abs(sR - sG), Math.abs(sG - sB), Math.abs(sR - sB));
                if (spread <= 18) isBackground = true;
              }
            }
          }

          if (isBackground) {
            visited[np] = 1;
            isBg[np] = 1;
            queue[qTail++] = np;
          }
        }
      }

      // Apply transparency to background + soft 1px feathering on boundary pixels
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          const p = y * cw + x;
          const idx = p * 4;
          if (isBg[p]) {
            d[idx + 3] = 0;
            continue;
          }
          const adjBg =
            (x > 0 && isBg[p - 1]) ||
            (x + 1 < cw && isBg[p + 1]) ||
            (y > 0 && isBg[p - cw]) ||
            (y + 1 < ch && isBg[p + cw]);
          if (adjBg) {
            const dist = bgDist(idx);
            if (dist < 62) {
              const ratio = Math.max(0, Math.min(1, (dist - 24) / 38));
              d[idx + 3] = Math.round(d[idx + 3] * ratio);
            }
          }
          if (d[idx + 3] > 28) {
            fgCount++;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
    }

    const fallback = fgCount < totalPx * 0.03 || maxX <= minX || maxY <= minY;
    if (!fallback) tctx.putImageData(imgData, 0, 0);
    return {
      skipCutout: false,
      fallback: fallback,
      tmp: tmp,
      sx: sx, sy: sy, sw: sw, sh: sh,
      minX: minX, minY: minY,
      bw: fallback ? cw : (maxX - minX + 1),
      bh: fallback ? ch : (maxY - minY + 1)
    };
  }

  function renderNormalizedCell(cellData, img, outSize, sharedScale) {
    const out = document.createElement('canvas');
    out.width = outSize;
    out.height = outSize;
    const octx = out.getContext('2d');

    if (cellData.skipCutout) {
      const padRaw = Math.round(outSize * 0.04);
      const maxDimRaw = outSize - padRaw * 2;
      const scaleRaw = Math.min(maxDimRaw / cellData.rawW, maxDimRaw / cellData.rawH);
      const dwRaw = Math.max(1, Math.round(cellData.rawW * scaleRaw));
      const dhRaw = Math.max(1, Math.round(cellData.rawH * scaleRaw));
      octx.drawImage(
        img, cellData.sx, cellData.sy, cellData.sw, cellData.sh,
        Math.round((outSize - dwRaw) / 2),
        Math.round((outSize - dhRaw) / 2),
        dwRaw, dhRaw
      );
      return encodeTransparentCanvas(out);
    }

    if (cellData.fallback) {
      octx.drawImage(img, cellData.sx, cellData.sy, cellData.sw, cellData.sh, 0, 0, outSize, outSize);
      return encodeTransparentCanvas(out);
    }

    const pad = Math.round(outSize * 0.06);
    const maxDim = outSize - pad * 2;
    const scale = sharedScale || Math.min(maxDim / cellData.bw, maxDim / cellData.bh);
    const dw = Math.max(1, Math.round(cellData.bw * scale));
    const dh = Math.max(1, Math.round(cellData.bh * scale));
    const dx = Math.round((outSize - dw) / 2);
    const dy = Math.round(outSize - pad - dh);
    octx.drawImage(cellData.tmp, cellData.minX, cellData.minY, cellData.bw, cellData.bh, dx, dy, dw, dh);
    return encodeTransparentCanvas(out);
  }

  function processGeneratedCharacterSheet(imageDataOrBase64, mimeType, mode, opts) {
    const options = opts || {};
    const skipCutout = !!options.skipCutout;
    return new Promise(function (resolve, reject) {
      const img = new Image();
      img.onload = function () {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) {
          reject(new Error('이미지를 읽을 수 없습니다.'));
          return;
        }
        const OUT_SIZE = 340;
        if (mode === 'single') {
          const cell = prepareCutoutCell(img, 0, 0, w, h, {
            skipCutout: skipCutout,
            clearBottomRightCorner: !skipCutout
          });
          const cut = renderNormalizedCell(cell, img, OUT_SIZE, null);
          resolve({ default: cut, happy: '', steady: '', warn: '', danger: '' });
          return;
        }
        const halfW = w / 2;
        const halfH = h / 2;
        // Trim 3.5% along the inner seam so any accidental center grid line is skipped cleanly
        const insetX = Math.round(halfW * 0.035);
        const insetY = Math.round(halfH * 0.035);
        const cells = {
          happy: prepareCutoutCell(img, 0, 0, halfW - insetX, halfH - insetY, {
            skipCutout: skipCutout
          }),
          steady: prepareCutoutCell(img, halfW + insetX, 0, halfW - insetX, halfH - insetY, {
            skipCutout: skipCutout
          }),
          warn: prepareCutoutCell(img, 0, halfH + insetY, halfW - insetX, halfH - insetY, {
            skipCutout: skipCutout
          }),
          danger: prepareCutoutCell(img, halfW + insetX, halfH + insetY, halfW - insetX, halfH - insetY, {
            skipCutout: skipCutout,
            clearBottomRightCorner: !skipCutout
          })
        };

        // Compute one shared scale across all 4 valid cells so body height & eye line stay identical across moods
        let sharedScale = null;
        if (!skipCutout) {
          const valid = [cells.happy, cells.steady, cells.warn, cells.danger].filter(function (c) { return !c.fallback; });
          if (valid.length) {
            const maxBw = Math.max.apply(null, valid.map(function (c) { return c.bw; }));
            const maxBh = Math.max.apply(null, valid.map(function (c) { return c.bh; }));
            const pad = Math.round(OUT_SIZE * 0.06);
            const maxDim = OUT_SIZE - pad * 2;
            sharedScale = Math.min(maxDim / maxBw, maxDim / maxBh);
          }
        }

        const happy = renderNormalizedCell(cells.happy, img, OUT_SIZE, sharedScale);
        const steady = renderNormalizedCell(cells.steady, img, OUT_SIZE, sharedScale);
        const warn = renderNormalizedCell(cells.warn, img, OUT_SIZE, sharedScale);
        const danger = renderNormalizedCell(cells.danger, img, OUT_SIZE, sharedScale);
        resolve({
          default: steady,
          happy: happy,
          steady: steady,
          warn: warn,
          danger: danger
        });
      };
      img.onerror = function () { reject(new Error('캐릭터 이미지를 불러오지 못했습니다.')); };
      const src = String(imageDataOrBase64 || '');
      img.src = src.indexOf('data:') === 0
        ? src
        : ('data:' + (mimeType || 'image/png') + ';base64,' + src);
    });
  }

  function applyUploadedCharacterSheet(dataUrl, mode, silentToast) {
    if (!charModalDraft || !dataUrl) return Promise.resolve();
    const loadBox = document.getElementById('aiCharLoading');
    const loadText = document.getElementById('aiCharLoadingText');
    if (loadText) {
      loadText.textContent = mode === 'quad'
        ? (aiCharCutoutEnabled ? '4가지 표정으로 자르고 배경을 투명하게 정리하는 중...' : '4가지 표정으로 깔끔하게 자르는 중...')
        : (aiCharCutoutEnabled ? '배경을 투명하게 정리하고 스테이지에 올리는 중...' : '스테이지에 맞게 정리하는 중...');
    }
    if (loadBox) loadBox.classList.add('show');
    aiCharGenerating = true;

    return processGeneratedCharacterSheet(dataUrl, '', mode, { skipCutout: !aiCharCutoutEnabled }).then(function (imgs) {
      charModalDraft.preset = 'custom';
      charModalDraft.customImages = imgs;
      charModalDraft.stageImages = { lv1: '', lv2: '', lv3: '', lv4: '' };
      charModalDraft.model3d = charModalDraft.model3d || { url: '', clips: {} };
      charModalDraft.model3d.url = '';
      const urlInput = document.getElementById('charModel3dUrl');
      if (urlInput) urlInput.value = '';
      revokeStudioLocalGlb();
      if (!silentToast) {
        studioPreviewState = mode === 'quad' ? 'happy' : 'steady';
      }
      PebblCharacter.saveConfig(charModalDraft);
      refreshCharacterRoomUi();
      if (appData) renderCompanionStage(appData);
      if (!silentToast) {
        showToast(mode === 'quad'
          ? '4가지 표정으로 자르고 배경을 정리했어요! 아래 표정을 눌러 확인해 보세요.'
          : '나만의 캐릭터를 스테이지에 올렸어요!');
      }
    }).catch(function (err) {
      showToast(err && err.message ? err.message : '이미지 처리에 실패했습니다.', true);
    }).finally(function () {
      aiCharGenerating = false;
      if (loadBox) loadBox.classList.remove('show');
    });
  }

  function renderAiMoodPreviewStrip() {
    const wrap = document.getElementById('aiCharMoodPreviewWrap');
    const grid = document.getElementById('aiCharMoodGrid');
    if (!wrap || !grid || !charModalDraft) return;
    const imgs = charModalDraft.customImages || {};
    const moods = [
      { key: 'happy', label: '예산 여유' },
      { key: 'steady', label: '예산 보통' },
      { key: 'warn', label: '예산 초과' },
      { key: 'danger', label: '상환 필요' }
    ];
    const hasAnyMood = moods.some(function (m) { return !!imgs[m.key]; });
    const hasAnyImg = hasAnyMood || !!imgs.default;
    if (!hasAnyImg) {
      wrap.style.display = 'none';
      grid.innerHTML = '';
      return;
    }
    wrap.style.display = 'block';
    if (!hasAnyMood) {
      // Single-image upload: still show toggle button header if aiCharLastSheet is active
      grid.innerHTML = '';
      return;
    }
    grid.innerHTML = moods.map(function (m) {
      const src = imgs[m.key] || imgs.default || '';
      const active = studioPreviewState === m.key ? ' active' : '';
      return '<button type="button" class="ai-mood-card' + active + '" data-ai-mood-preview="' + m.key + '">' +
        (src ? '<img src="' + esc(src) + '" alt="' + esc(m.label) + '">' : '') +
        '<span>' + esc(m.label) + '</span>' +
      '</button>';
    }).join('');
  }

  function renderEvoGridInto(containerId, growth) {
    const gridEl = document.getElementById(containerId);
    if (!gridEl || !window.PebblCharacter || !charModalDraft) return;
    const activeLv = previewEvolutionLevel || growth.level;
    gridEl.innerHTML = PebblCharacter.LEVEL_META.map(function (lm) {
      const isCurrent = lm.level === growth.level;
      const isPreviewing = previewEvolutionLevel === lm.level;
      const isSelected = activeLv === lm.level;
      const badgeHtml = isPreviewing
        ? '<span class="evo-badge preview">미리보기</span>'
        : (isCurrent ? '<span class="evo-badge">현재</span>' : '');
      return '<button type="button" class="evo-card' + (isSelected ? ' active' : '') + '" data-evo-lv="' + lm.level + '">' +
        '<div class="evo-card-top">' +
          '<span class="evo-lv num">Lv.' + lm.level + '</span>' +
          badgeHtml +
        '</div>' +
        '<div class="evo-stage" data-evo-stage="' + lm.level + '"></div>' +
        '<span class="evo-title">' + esc(lm.title) + '</span>' +
      '</button>';
    }).join('');

    gridEl.querySelectorAll('[data-evo-stage]').forEach(function (stageBox) {
      const lv = Number(stageBox.getAttribute('data-evo-stage') || 1);
      PebblCharacter.render(stageBox, 'steady', {
        size: 68,
        config: charModalDraft,
        level: lv,
        applyStage: false,
        forceEvolutionSlot: true
      });
    });
  }

  function switchRoomTab(tabKey) {
    activeRoomTab = tabKey === 'studio' ? 'studio' : 'room';
    const roomBtn = document.getElementById('roomTabBtn');
    const studioBtn = document.getElementById('studioTabBtn');
    const roomPanel = document.getElementById('roomPanelRoom');
    const studioPanel = document.getElementById('roomPanelStudio');
    if (roomBtn) roomBtn.setAttribute('aria-selected', activeRoomTab === 'room' ? 'true' : 'false');
    if (studioBtn) studioBtn.setAttribute('aria-selected', activeRoomTab === 'studio' ? 'true' : 'false');
    if (roomPanel) roomPanel.hidden = activeRoomTab !== 'room';
    if (studioPanel) studioPanel.hidden = activeRoomTab !== 'studio';
    const scroller = document.querySelector('#characterRoomDialog .room-scroll');
    if (scroller) scroller.scrollTop = 0;
    refreshCharacterRoomUi();
  }

  function syncStudioSlidersFromDraft() {
    if (!charModalDraft) return;
    const st = charModalDraft.stage || { scale: 1, offsetY: 0, shadowOpacity: 1 };
    const scalePct = Math.round((st.scale || 1) * 100);
    const offsetY = Math.round(st.offsetY || 0);
    const shadowPct = Math.round((st.shadowOpacity !== undefined ? st.shadowOpacity : 1) * 100);

    const rScale = document.getElementById('studioScaleRange');
    const rOffset = document.getElementById('studioOffsetYRange');
    const rShadow = document.getElementById('studioShadowRange');
    if (rScale) rScale.value = String(scalePct);
    if (rOffset) rOffset.value = String(offsetY);
    if (rShadow) rShadow.value = String(shadowPct);

    const vScale = document.getElementById('studioScaleVal');
    const vOffset = document.getElementById('studioOffsetYVal');
    const vShadow = document.getElementById('studioShadowVal');
    if (vScale) vScale.textContent = scalePct + '%';
    if (vOffset) vOffset.textContent = (offsetY > 0 ? '+' : '') + offsetY + 'px';
    if (vShadow) vShadow.textContent = shadowPct + '%';
  }

  function refreshCharacterRoomUi() {
    if (!window.PebblCharacter || !charModalDraft) return;
    const growth = PebblCharacter.computeGrowth(appData);
    const roomCfg = charModalDraft.room || { theme: 'studio', props: ['rug', 'lamp', 'plant'], note: '' };
    const stageState = activeRoomTab === 'studio' ? (studioPreviewState || 'steady') : currentFinancialState;
    const stateMeta = (PebblCharacter.STATE_META && PebblCharacter.STATE_META[stageState]) || { label: '예산 보통' };
    const shownLevel = previewEvolutionLevel || growth.level;
    const shownMeta = (PebblCharacter.LEVEL_META && PebblCharacter.LEVEL_META[shownLevel - 1]) || { title: growth.title };

    // 1. Live Diorama Stage
    const stageEl = document.getElementById('roomStage');
    if (stageEl) {
      PebblCharacter.renderRoomStage(stageEl, stageState, growth, {
        size: 136,
        config: charModalDraft,
        previewLevel: shownLevel,
        previewModelUrl: studioLocalGlbUrl
      });
    }

    const hudLv = document.getElementById('roomHudLevel');
    const hudSt = document.getElementById('roomHudState');
    if (hudLv) {
      hudLv.textContent = 'Lv.' + shownLevel + ' · ' + shownMeta.title + (previewEvolutionLevel && previewEvolutionLevel !== growth.level ? ' (미리보기)' : '');
    }
    if (hudSt) hudSt.textContent = (charModalDraft.name ? (charModalDraft.name + ' · ') : '') + stateMeta.label;

    // 2. Room Tab: Growth Card, Evolution Grid, Theme Picker, Prop Picker
    const gTitle = document.getElementById('roomGrowthTitle');
    const gPct = document.getElementById('roomGrowthPct');
    const gFill = document.getElementById('roomGrowthFill');
    const gHint = document.getElementById('roomGrowthHint');
    if (gTitle) gTitle.textContent = 'Lv.' + growth.level + ' · ' + growth.title;
    if (gPct) gPct.textContent = growth.level >= 4 ? 'MAX' : (growth.progressPct + '%');
    if (gFill) gFill.style.width = growth.progressPct + '%';
    if (gHint) gHint.textContent = growth.nextHint;

    const stRec = document.getElementById('roomStatRecords');
    const stWk = document.getElementById('roomStatWeeks');
    const stGoal = document.getElementById('roomStatGoal');
    if (stRec) stRec.textContent = growth.totalRecords + '건';
    if (stWk) stWk.textContent = growth.budgetWeeks + '주';
    if (stGoal) stGoal.textContent = growth.goalPct + '%';

    renderEvoGridInto('roomEvoGrid', growth);
    renderEvoGridInto('studioEvoGrid', growth);

    const themeGrid = document.getElementById('roomThemeGrid');
    if (themeGrid && Array.isArray(PebblCharacter.ROOM_THEMES)) {
      themeGrid.innerHTML = PebblCharacter.ROOM_THEMES.map(function (t) {
        const locked = growth.level < t.minLevel;
        const active = !locked && roomCfg.theme === t.id;
        return '<button type="button" class="room-theme-btn' + (active ? ' active' : '') + (locked ? ' locked' : '') + '" data-room-theme-pick="' + esc(t.id) + '" data-min-level="' + t.minLevel + '">' +
          '<span class="room-swatch" style="background:' + esc(t.swatch) + ';"></span>' +
          '<span style="min-width:0;">' +
            '<span class="room-theme-name">' + esc(t.name) + '</span>' +
            '<span class="room-theme-meta">' + (locked ? ('Lv.' + t.minLevel + ' 해금') : esc(t.desc)) + '</span>' +
          '</span>' +
        '</button>';
      }).join('');
    }

    const propGrid = document.getElementById('roomPropGrid');
    if (propGrid && Array.isArray(PebblCharacter.ROOM_PROPS)) {
      const enabledProps = Array.isArray(roomCfg.props) ? roomCfg.props : [];
      propGrid.innerHTML = PebblCharacter.ROOM_PROPS.map(function (p) {
        const locked = growth.level < p.minLevel;
        const active = !locked && enabledProps.indexOf(p.id) !== -1;
        return '<button type="button" class="room-prop-chip' + (active ? ' active' : '') + (locked ? ' locked' : '') + '" data-room-prop="' + esc(p.id) + '" data-min-level="' + p.minLevel + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
          '<span>' + esc(p.name) + '</span>' +
          (locked ? '<span class="room-prop-lock">Lv.' + p.minLevel + '</span>' : '') +
        '</button>';
      }).join('');
    }

    // 3. Studio Tab: Presets (includes owner-only PebBot 3D only for owner), Sliders, Custom Images & Evolution Slots
    const grid = document.getElementById('charPresetGrid');
    if (grid) {
      const presetList = typeof PebblCharacter.getPresets === 'function' ? PebblCharacter.getPresets() : PebblCharacter.PRESETS;
      grid.innerHTML = presetList.map(function (p) {
        const active = charModalDraft.preset === p.id ? ' active' : '';
        const badge = p.ownerOnly ? '<span class="owner-badge">전용</span>' : '';
        return '<button type="button" class="char-preset-card' + active + '" data-char-preset="' + esc(p.id) + '">' +
          '<span class="char-preset-name">' + esc(p.name) + badge + '</span>' +
          '<span class="char-preset-desc">' + esc(p.desc) + '</span>' +
        '</button>';
      }).join('');
    }
    const customPanel = document.getElementById('charCustomPanel');
    if (customPanel) customPanel.style.display = charModalDraft.preset === 'custom' ? 'block' : 'none';

    renderAiMoodPreviewStrip();
    syncGeminiPromptUi();

    ['default', 'happy', 'steady', 'warn', 'danger'].forEach(function (k) {
      const st = document.getElementById('uploadStatus-' + k);
      if (!st) return;
      const has = !!(charModalDraft.customImages && charModalDraft.customImages[k]);
      st.textContent = has ? '등록됨' : '선택';
      st.classList.toggle('uploaded', has);
    });

    ['lv1', 'lv2', 'lv3', 'lv4'].forEach(function (k) {
      const st = document.getElementById('uploadStage-' + k);
      if (!st) return;
      const has = !!(charModalDraft.stageImages && charModalDraft.stageImages[k]);
      st.textContent = has ? '등록됨' : '선택';
      st.classList.toggle('uploaded', has);
    });

    syncStudioSlidersFromDraft();
  }

  function closeCharacterRoom() {
    previewEvolutionLevel = null;
    studioPreviewState = 'steady';
    aiCharLastSheet = null;
    const dlg = document.getElementById('characterRoomDialog');
    if (dlg) {
      if (typeof dlg.close === 'function' && dlg.open) dlg.close();
      else dlg.removeAttribute('open');
    }
    revokeStudioLocalGlb();
    if (appData) renderCompanionStage(appData);
  }

  function openCharacterModal(initialTab) {
    if (!window.PebblCharacter) return;
    previewEvolutionLevel = null;
    studioPreviewState = currentFinancialState || 'steady';
    aiCharLastSheet = null;
    aiCharCutoutEnabled = true;
    charModalDraft = JSON.parse(JSON.stringify(PebblCharacter.getConfig()));
    revokeStudioLocalGlb();

    const nameInput = document.getElementById('charNameInput');
    const urlInput = document.getElementById('charModel3dUrl');
    const noteInput = document.getElementById('roomNoteInput');
    const glbName = document.getElementById('studioGlbFileName');
    const aiLoading = document.getElementById('aiCharLoading');
    if (nameInput) nameInput.value = charModalDraft.name || '';
    if (urlInput) urlInput.value = (charModalDraft.model3d && charModalDraft.model3d.url) || '';
    if (noteInput) noteInput.value = (charModalDraft.room && charModalDraft.room.note) || '';
    if (glbName) glbName.textContent = '3D 모델 파일(.glb)을 올려 360° 미리보기';
    if (aiLoading) aiLoading.classList.remove('show');

    const clips = (charModalDraft.model3d && charModalDraft.model3d.clips) || {};
    const cH = document.getElementById('clipHappy');
    const cS = document.getElementById('clipSteady');
    const cW = document.getElementById('clipWarn');
    const cD = document.getElementById('clipDanger');
    if (cH) cH.value = clips.happy || '';
    if (cS) cS.value = clips.steady || '';
    if (cW) cW.value = clips.warn || '';
    if (cD) cD.value = clips.danger || '';

    const dlg = document.getElementById('characterRoomDialog');
    if (dlg) {
      if (typeof dlg.showModal === 'function') {
        if (!dlg.open) dlg.showModal();
      } else {
        dlg.setAttribute('open', '');
      }
    }
    switchRoomTab(initialTab === 'studio' ? 'studio' : 'room');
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
    const bannerGoogleBtn = document.getElementById('bannerGoogleLoginBtn');
    if (bannerGoogleBtn) {
      bannerGoogleBtn.addEventListener('click', function () { startGoogleSignIn(bannerGoogleBtn); });
    }

    const openCharBtn = document.getElementById('openCharacterModalBtn');
    if (openCharBtn) openCharBtn.addEventListener('click', function () { openCharacterModal('room'); });
    const charViewport = document.getElementById('characterViewport');
    if (charViewport) charViewport.addEventListener('click', function () { openCharacterModal('room'); });

    const closeRoomBtn = document.getElementById('closeRoomBtn');
    if (closeRoomBtn) closeRoomBtn.addEventListener('click', closeCharacterRoom);
    const roomDialog = document.getElementById('characterRoomDialog');
    if (roomDialog) {
      roomDialog.addEventListener('close', function () {
        revokeStudioLocalGlb();
        if (appData) renderCompanionStage(appData);
      });
    }

    document.querySelectorAll('[data-room-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        switchRoomTab(btn.getAttribute('data-room-tab'));
      });
      btn.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          const next = btn.getAttribute('data-room-tab') === 'room' ? 'studio' : 'room';
          switchRoomTab(next);
          const targetBtn = document.querySelector('[data-room-tab="' + next + '"]');
          if (targetBtn) targetBtn.focus();
        }
      });
    });

    const roomThemeGrid = document.getElementById('roomThemeGrid');
    if (roomThemeGrid) {
      roomThemeGrid.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-room-theme-pick]');
        if (!btn || !charModalDraft) return;
        const minLv = Number(btn.getAttribute('data-min-level') || 1);
        const growth = PebblCharacter.computeGrowth(appData);
        if (growth.level < minLv) {
          showToast('Lv.' + minLv + ' 달성 시 열리는 방 분위기예요.', true);
          return;
        }
        charModalDraft.room = charModalDraft.room || { theme: 'studio', props: [], note: '' };
        charModalDraft.room.theme = btn.getAttribute('data-room-theme-pick');
        PebblCharacter.saveConfig(charModalDraft);
        refreshCharacterRoomUi();
      });
    }

    const roomPropGrid = document.getElementById('roomPropGrid');
    if (roomPropGrid) {
      roomPropGrid.addEventListener('click', function (e) {
        const chip = e.target.closest('[data-room-prop]');
        if (!chip || !charModalDraft) return;
        const minLv = Number(chip.getAttribute('data-min-level') || 1);
        const growth = PebblCharacter.computeGrowth(appData);
        if (growth.level < minLv) {
          showToast('Lv.' + minLv + ' 달성 시 열리는 소품이에요.', true);
          return;
        }
        const pid = chip.getAttribute('data-room-prop');
        charModalDraft.room = charModalDraft.room || { theme: 'studio', props: [], note: '' };
        const props = Array.isArray(charModalDraft.room.props) ? charModalDraft.room.props.slice() : [];
        const idx = props.indexOf(pid);
        if (idx >= 0) props.splice(idx, 1);
        else props.push(pid);
        charModalDraft.room.props = props;
        PebblCharacter.saveConfig(charModalDraft);
        refreshCharacterRoomUi();
      });
    }

    const roomNoteInput = document.getElementById('roomNoteInput');
    if (roomNoteInput) {
      roomNoteInput.addEventListener('input', function () {
        if (!charModalDraft) return;
        charModalDraft.room = charModalDraft.room || { theme: 'studio', props: [], note: '' };
        charModalDraft.room.note = roomNoteInput.value.trim().slice(0, 28);
        PebblCharacter.saveConfig(charModalDraft);
        refreshCharacterRoomUi();
      });
    }

    ['roomEvoGrid', 'studioEvoGrid'].forEach(function (gridId) {
      const evoEl = document.getElementById(gridId);
      if (!evoEl) return;
      evoEl.addEventListener('click', function (e) {
        const card = e.target.closest('[data-evo-lv]');
        if (!card || !charModalDraft) return;
        const lv = Number(card.getAttribute('data-evo-lv') || 1);
        const actual = PebblCharacter.computeGrowth(appData).level;
        previewEvolutionLevel = (previewEvolutionLevel === lv) ? null : (lv === actual ? null : lv);
        refreshCharacterRoomUi();
      });
    });

    const charPresetGrid = document.getElementById('charPresetGrid');
    if (charPresetGrid) {
      charPresetGrid.addEventListener('click', function (e) {
        const card = e.target.closest('[data-char-preset]');
        if (!card || !charModalDraft) return;
        const nextPreset = card.getAttribute('data-char-preset');
        charModalDraft.preset = nextPreset;
        refreshCharacterRoomUi();
        if (nextPreset === 'custom') {
          const cp = document.getElementById('charCustomPanel');
          if (cp && typeof cp.scrollIntoView === 'function') {
            setTimeout(function () { cp.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 60);
          }
        }
      });
    }

    const aiStyleChips = document.getElementById('aiCharStyleChips');
    if (aiStyleChips) {
      aiStyleChips.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-ai-style]');
        if (!btn) return;
        aiCharStyle = btn.getAttribute('data-ai-style') || 'ceramic';
        aiStyleChips.querySelectorAll('[data-ai-style]').forEach(function (b) {
          const isAct = b === btn;
          b.classList.toggle('active', isAct);
          b.setAttribute('aria-pressed', isAct ? 'true' : 'false');
        });
        syncGeminiPromptUi();
      });
    }

    const aiModeChips = document.getElementById('aiCharModeChips');
    if (aiModeChips) {
      aiModeChips.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-ai-mode]');
        if (!btn) return;
        aiCharMode = btn.getAttribute('data-ai-mode') || 'quad';
        aiModeChips.querySelectorAll('[data-ai-mode]').forEach(function (b) {
          const isAct = b === btn;
          b.classList.toggle('active', isAct);
          b.setAttribute('aria-pressed', isAct ? 'true' : 'false');
        });
        syncGeminiPromptUi();
      });
    }

    const aiCopyPromptBtn = document.getElementById('aiCharCopyPromptBtn');
    if (aiCopyPromptBtn) {
      aiCopyPromptBtn.addEventListener('click', function () {
        const promptText = buildGeminiFreePrompt(aiCharStyle, aiCharMode);
        copyTextToClipboard(promptText).then(function (ok) {
          if (ok) {
            aiCopyPromptBtn.classList.add('copied');
            aiCopyPromptBtn.textContent = '복사 완료 ✓';
            clearTimeout(aiCharCopyTimer);
            aiCharCopyTimer = setTimeout(function () {
              aiCopyPromptBtn.classList.remove('copied');
              aiCopyPromptBtn.textContent = '프롬프트 복사';
            }, 2200);
            showToast('프롬프트를 복사했어요! 제미나이에 사진과 함께 붙여넣어 주세요.');
          } else {
            const details = aiCopyPromptBtn.closest('.ai-guide-step') && aiCopyPromptBtn.closest('.ai-guide-step').querySelector('.ai-prompt-details');
            if (details) details.open = true;
            showToast('자동 복사가 차단되어 프롬프트를 펼쳤어요. 직접 복사해 주세요.', true);
          }
        });
      });
    }

    const aiMoodGrid = document.getElementById('aiCharMoodGrid');
    if (aiMoodGrid) {
      aiMoodGrid.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-ai-mood-preview]');
        if (!btn) return;
        studioPreviewState = btn.getAttribute('data-ai-mood-preview') || 'steady';
        refreshCharacterRoomUi();
      });
    }

    const aiToggleCutoutBtn = document.getElementById('aiCharToggleCutoutBtn');
    if (aiToggleCutoutBtn) {
      aiToggleCutoutBtn.addEventListener('click', function () {
        if (!aiCharLastSheet || aiCharGenerating) return;
        aiCharCutoutEnabled = !aiCharCutoutEnabled;
        syncGeminiPromptUi();
        applyUploadedCharacterSheet(aiCharLastSheet.dataUrl, aiCharLastSheet.mode, true).then(function () {
          showToast(aiCharCutoutEnabled ? '배경 자동 투명화를 켰어요.' : '배경 투명화를 끄고 원본으로 표시했어요.');
        });
      });
    }

    const aiSheetInput = document.getElementById('aiCharSheetInput');
    if (aiSheetInput) {
      aiSheetInput.addEventListener('change', function (e) {
        const file = e.target.files && e.target.files[0];
        aiSheetInput.value = '';
        if (!file || !charModalDraft || aiCharGenerating) return;

        const targetMode = aiCharMode;
        readFileAsDataUrl(file).then(function (dataUrl) {
          aiCharLastSheet = { dataUrl: dataUrl, mode: targetMode };
          aiCharCutoutEnabled = true;
          return applyUploadedCharacterSheet(dataUrl, targetMode, false);
        }).catch(function (err) {
          showToast(err && err.message ? err.message : '이미지 파일 처리에 실패했습니다.', true);
        });
      });
    }

    const bindSlider = function (elId, key, transformFn) {
      const el = document.getElementById(elId);
      if (!el) return;
      el.addEventListener('input', function () {
        if (!charModalDraft) return;
        charModalDraft.stage = charModalDraft.stage || { scale: 1, offsetY: 0, shadowOpacity: 1 };
        charModalDraft.stage[key] = transformFn(Number(el.value));
        refreshCharacterRoomUi();
      });
    };
    bindSlider('studioScaleRange', 'scale', function (v) { return v / 100; });
    bindSlider('studioOffsetYRange', 'offsetY', function (v) { return v; });
    bindSlider('studioShadowRange', 'shadowOpacity', function (v) { return v / 100; });

    const resetSlidersBtn = document.getElementById('resetStageSlidersBtn');
    if (resetSlidersBtn) {
      resetSlidersBtn.addEventListener('click', function () {
        if (!charModalDraft) return;
        charModalDraft.stage = { scale: 1, offsetY: 0, shadowOpacity: 1 };
        refreshCharacterRoomUi();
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
          refreshCharacterRoomUi();
          showToast('이미지를 작업실 스테이지에 반영했습니다.');
        });
        input.value = '';
      });
    });

    document.querySelectorAll('[data-stage-upload]').forEach(function (input) {
      input.addEventListener('change', function (e) {
        const file = e.target.files && e.target.files[0];
        if (!file || !charModalDraft) return;
        const slot = input.getAttribute('data-stage-upload');
        resizeUploadedImage(file, 320, function (dataUrl) {
          charModalDraft.stageImages = charModalDraft.stageImages || { lv1: '', lv2: '', lv3: '', lv4: '' };
          charModalDraft.stageImages[slot] = dataUrl;
          charModalDraft.preset = 'custom';
          refreshCharacterRoomUi();
          showToast(slot.toUpperCase() + ' 진화 슬롯에 등록했습니다.');
        });
        input.value = '';
      });
    });

    const glbFileInput = document.getElementById('studioGlbFileInput');
    if (glbFileInput) {
      glbFileInput.addEventListener('change', function (e) {
        const file = e.target.files && e.target.files[0];
        if (!file || !charModalDraft) return;
        revokeStudioLocalGlb();
        studioLocalGlbUrl = URL.createObjectURL(file);
        charModalDraft.preset = 'custom';
        const glbName = document.getElementById('studioGlbFileName');
        if (glbName) glbName.textContent = '테스트 중: ' + file.name + ' (드래그해 360° 회전)';
        refreshCharacterRoomUi();
        showToast('로컬 3D 모델을 스테이지에 올렸습니다.');
        glbFileInput.value = '';
      });
    }

    const clearCustomBtn = document.getElementById('clearCustomImagesBtn');
    if (clearCustomBtn) {
      clearCustomBtn.addEventListener('click', function () {
        if (!charModalDraft) return;
        aiCharLastSheet = null;
        charModalDraft.customImages = { default: '', happy: '', steady: '', warn: '', danger: '' };
        charModalDraft.stageImages = { lv1: '', lv2: '', lv3: '', lv4: '' };
        revokeStudioLocalGlb();
        refreshCharacterRoomUi();
        showToast('등록된 이미지를 초기화했습니다.');
      });
    }

    const resetAllBtn = document.getElementById('resetCharacterAllBtn');
    if (resetAllBtn) {
      let resetArmed = false;
      let resetArmTimer = null;
      resetAllBtn.addEventListener('click', function () {
        if (!resetArmed) {
          resetArmed = true;
          resetAllBtn.textContent = '한번 더 클릭';
          showToast('한 번 더 누르면 캐릭터와 방 설정이 초기화됩니다.');
          clearTimeout(resetArmTimer);
          resetArmTimer = setTimeout(function () {
            resetArmed = false;
            resetAllBtn.textContent = '초기화';
          }, 3000);
          return;
        }
        clearTimeout(resetArmTimer);
        resetArmed = false;
        resetAllBtn.textContent = '초기화';
        revokeStudioLocalGlb();
        charModalDraft = JSON.parse(JSON.stringify(PebblCharacter.resetConfig()));
        const nameInput = document.getElementById('charNameInput');
        const urlInput = document.getElementById('charModel3dUrl');
        const noteInput = document.getElementById('roomNoteInput');
        if (nameInput) nameInput.value = '';
        if (urlInput) urlInput.value = '';
        if (noteInput) noteInput.value = '';
        refreshCharacterRoomUi();
        if (appData) renderCompanionStage(appData);
        showToast('기본 캐릭터 설정으로 되돌렸습니다.');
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
        charModalDraft.model3d.clips = {
          happy: (document.getElementById('clipHappy') && document.getElementById('clipHappy').value.trim()) || 'cheer',
          steady: (document.getElementById('clipSteady') && document.getElementById('clipSteady').value.trim()) || 'idle',
          warn: (document.getElementById('clipWarn') && document.getElementById('clipWarn').value.trim()) || 'alert',
          danger: (document.getElementById('clipDanger') && document.getElementById('clipDanger').value.trim()) || 'focus'
        };
        PebblCharacter.saveConfig(charModalDraft);
        closeCharacterRoom();
        showToast('작업실 설정이 저장되었습니다.');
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

    // Month switcher, Year-Month picker & trend bars (continuous from 2026-06 onward)
    document.getElementById('prevMonthBtn').addEventListener('click', function () {
      if (!appData) return;
      navigateToLedgerMonth(shiftYearMonth(selectedMonth, -1), {
        scopeFirstDay: activeSubView === 'calendar',
        slideDir: activeSubView === 'calendar' ? 'prev' : '',
        notifyBounds: true
      });
    });
    document.getElementById('nextMonthBtn').addEventListener('click', function () {
      if (!appData) return;
      navigateToLedgerMonth(shiftYearMonth(selectedMonth, 1), {
        scopeFirstDay: activeSubView === 'calendar',
        slideDir: activeSubView === 'calendar' ? 'next' : '',
        notifyBounds: true
      });
    });
    const selectedMonthBtn = document.getElementById('selectedMonthBtn');
    if (selectedMonthBtn) {
      selectedMonthBtn.addEventListener('click', openMonthPicker);
    }
    const mpPrevYearBtn = document.getElementById('mpPrevYearBtn');
    if (mpPrevYearBtn) {
      mpPrevYearBtn.addEventListener('click', function () { monthPickerYear -= 1; renderMonthPicker(); });
    }
    const mpNextYearBtn = document.getElementById('mpNextYearBtn');
    if (mpNextYearBtn) {
      mpNextYearBtn.addEventListener('click', function () { monthPickerYear += 1; renderMonthPicker(); });
    }
    const mpGrid = document.getElementById('monthPickerGrid');
    if (mpGrid) {
      mpGrid.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-mp-ym]');
        if (!btn || btn.disabled) return;
        const ym = btn.getAttribute('data-mp-ym');
        closeMonthPicker();
        navigateToLedgerMonth(ym, { scopeFirstDay: activeSubView === 'calendar' });
      });
    }
    const mpTodayBtn = document.getElementById('mpTodayBtn');
    if (mpTodayBtn) {
      mpTodayBtn.addEventListener('click', function () {
        if (!appData) return;
        const todayYm = getLedgerMonthBounds(appData).todayYm;
        closeMonthPicker();
        navigateToLedgerMonth(todayYm, { scopeFirstDay: activeSubView === 'calendar' });
      });
    }
    const mpCloseBtn = document.getElementById('mpCloseBtn');
    if (mpCloseBtn) mpCloseBtn.addEventListener('click', closeMonthPicker);
    const mpDialog = document.getElementById('monthPickerDialog');
    if (mpDialog && !('closedBy' in HTMLDialogElement.prototype)) {
      let mpOutside = false;
      const isOutside = function (e) {
        const r = mpDialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      mpDialog.addEventListener('pointerdown', function (e) { mpOutside = isOutside(e); });
      mpDialog.addEventListener('pointerup', function (e) { if (mpOutside && isOutside(e)) closeMonthPicker(); });
    }

    document.getElementById('monthlyTrendChart').addEventListener('click', function (e) {
      const btn = e.target.closest('.trend-col');
      if (btn) navigateToLedgerMonth(btn.getAttribute('data-month'), { scopeFirstDay: activeSubView === 'calendar' });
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

    // Ledger & Calendar list edit/delete delegation (string-safe for Firestore & Sheet IDs)
    function handleTxListClick(e) {
      const del = e.target.closest('[data-del-row]');
      if (del) { e.stopPropagation(); requestDeleteExpense(del.getAttribute('data-del-row')); return; }
      const row = e.target.closest('[data-edit-row]');
      if (row) openEditEntryModal(row.getAttribute('data-edit-row'));
    }
    document.getElementById('ledgerList').addEventListener('click', handleTxListClick);
    document.getElementById('calSelectedDayList').addEventListener('click', handleTxListClick);

    document.getElementById('calGrid').addEventListener('click', function (e) {
      const cell = e.target.closest('[data-cal-date]');
      if (!cell || !appData) return;
      selectedCalendarDate = cell.getAttribute('data-cal-date');
      renderCalendarView(getSelectedMonthItems(), appData.today);
    });

    // Horizontal swipe on Calendar switches month and scopes directly to the 1st day
    const calSwipeArea = document.getElementById('calSwipeArea');
    if (calSwipeArea) {
      let swipeStartX = 0;
      let swipeStartY = 0;
      let swipeActive = false;

      function handleCalSwipeEnd(endX, endY) {
        if (!swipeActive || !appData) return;
        swipeActive = false;
        const dx = endX - swipeStartX;
        const dy = endY - swipeStartY;
        if (Math.abs(dx) < 48 || Math.abs(dx) <= Math.abs(dy) * 1.35) return;
        if (dx < 0) {
          // Swipe Left -> Next Month (scoped to 1일)
          navigateToLedgerMonth(shiftYearMonth(selectedMonth, 1), {
            scopeFirstDay: true,
            slideDir: 'next',
            notifyBounds: true
          });
        } else {
          // Swipe Right -> Previous Month (scoped to 1일)
          navigateToLedgerMonth(shiftYearMonth(selectedMonth, -1), {
            scopeFirstDay: true,
            slideDir: 'prev',
            notifyBounds: true
          });
        }
      }

      calSwipeArea.addEventListener('touchstart', function (e) {
        if (!e.touches || e.touches.length !== 1) return;
        swipeStartX = e.touches[0].clientX;
        swipeStartY = e.touches[0].clientY;
        swipeActive = true;
      }, { passive: true });

      calSwipeArea.addEventListener('touchend', function (e) {
        if (!swipeActive || !e.changedTouches || !e.changedTouches.length) return;
        handleCalSwipeEnd(e.changedTouches[0].clientX, e.changedTouches[0].clientY);
      }, { passive: true });

      calSwipeArea.addEventListener('touchcancel', function () { swipeActive = false; }, { passive: true });

      // Pointer drag fallback for desktop / mouse testing
      calSwipeArea.addEventListener('pointerdown', function (e) {
        if (e.pointerType === 'touch' || e.button !== 0) return;
        swipeStartX = e.clientX;
        swipeStartY = e.clientY;
        swipeActive = true;
      });
      calSwipeArea.addEventListener('pointerup', function (e) {
        if (e.pointerType === 'touch') return;
        handleCalSwipeEnd(e.clientX, e.clientY);
      });
    }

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
          setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', syncLabelFromData(data));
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
        setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', syncLabelFromData(data));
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
        setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', syncLabelFromData(data));
        showToast('고정지출이 등록되었습니다.');
      }).catch(function (err) { showToast(err.message || '저장 실패', true); });
    });

    // NL 1-line quick parser
    const nlInput = document.getElementById('nlInput');
    const nlPreview = document.getElementById('nlPreview');
    nlInput.addEventListener('input', function () {
      const parsed = JoonParser.parseNaturalLine(nlInput.value, appData && appData.today);
      if (parsed && (parsed.amount > 0 || parsed.item)) {
        const resolvedPm = resolveConfiguredPaymentMethod(parsed.paymentMethod, appData);
        nlPreview.style.display = 'block';
        nlPreview.textContent = '인식됨: ' + parsed.date.slice(5) + ' · ' + (parsed.item || '항목') + ' · ' + (parsed.amount > 0 ? fmtWon(parsed.amount) : '금액 미정') + ' · ' + resolvedPm;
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

    // AI Receipt Screenshot Scan (feeds into #smsStepReview)
    const receiptPhotoInput = document.getElementById('receiptPhotoInput');
    if (receiptPhotoInput) {
      receiptPhotoInput.addEventListener('change', function (e) {
        const file = e.target.files && e.target.files[0];
        receiptPhotoInput.value = '';
        if (!file) return;
        const loadBox = document.getElementById('receiptScanLoading');
        if (loadBox) loadBox.classList.add('show');
        callScanImageApi('receipt', file).then(function (res) {
          const rawItems = Array.isArray(res.items) ? res.items : [];
          if (!rawItems.length) {
            showToast('이미지에서 결제 내역을 찾지 못했습니다. 더 선명한 캡처로 시도해 주세요.', true);
            return;
          }
          const existing = getAllLoadedExpenses();
          smsDraftItems = rawItems.map(function (it) {
            const isDup = existing.some(function (ex) {
              return ex.date === it.date && Math.round(Math.abs(ex.amount)) === Math.round(Math.abs(it.amount));
            });
            let warning = '';
            let warningType = '';
            let checked = true;
            if (it.isCancel) { warning = '취소'; warningType = 'cancel'; checked = false; }
            else if (isDup) { warning = '중복 의심'; warningType = 'dup'; checked = false; }
            return {
              checked: checked,
              date: it.date,
              item: it.item,
              amount: it.amount,
              category: it.category || '변동 생활비',
              paymentMethod: resolveConfiguredPaymentMethod(it.paymentMethod || '체크/생활비', appData),
              memo: it.memo || 'AI 캡처 스캔',
              warning: warning,
              warningType: warningType
            };
          });
          document.getElementById('smsStepInput').style.display = 'none';
          document.getElementById('smsStepReview').style.display = 'block';
          renderSmsReview();
          showToast(smsDraftItems.length + '건의 내역을 AI가 인식했습니다!');
        }).catch(function (err) {
          showToast(err && err.message ? err.message : '이미지 분석 실패', true);
          if (err && err.code === 'AUTH_REQUIRED') {
            closeModal('smsModal');
            openConnectModal();
          }
        }).finally(function () {
          if (loadBox) loadBox.classList.remove('show');
        });
      });
    }

    // AI ISA Portfolio Screenshot Scan Modal events
    const openIsaScanBtn = document.getElementById('openIsaScanBtn');
    if (openIsaScanBtn) {
      openIsaScanBtn.addEventListener('click', openIsaScanModal);
    }
    const isaPhotoInput = document.getElementById('isaPhotoInput');
    if (isaPhotoInput) {
      isaPhotoInput.addEventListener('change', function (e) {
        const file = e.target.files && e.target.files[0];
        isaPhotoInput.value = '';
        if (!file) return;
        const loadBox = document.getElementById('isaScanLoading');
        if (loadBox) loadBox.classList.add('show');
        callScanImageApi('isa', file).then(function (res) {
          const rawHoldings = Array.isArray(res.holdings) ? res.holdings : [];
          if (!rawHoldings.length) {
            showToast('이미지에서 보유 종목을 찾지 못했습니다. 종목명·수량·단가가 보이게 캡처해 주세요.', true);
            return;
          }
          const existing = (appData && appData.isa && appData.isa.etfs) ? appData.isa.etfs : [];
          const defaultScanAcc = holdingAccountFilter !== 'ALL' ? holdingAccountFilter : 'isa';
          const batchAccEl = document.getElementById('isaScanBatchAccount');
          if (batchAccEl) batchAccEl.value = defaultScanAcc;
          isaScanDraftItems = rawHoldings.map(function (h) {
            const normName = String(h.name || '').replace(/\s+/g, '').toLowerCase();
            const matched = existing.find(function (ex) {
              const exAcc = HOLDING_ACC_LABELS[ex.accountType] ? ex.accountType : 'general';
              if (exAcc !== defaultScanAcc) return false;
              if (h.ticker && ex.ticker && String(ex.ticker).toLowerCase() === String(h.ticker).toLowerCase()) return true;
              return String(ex.name || '').replace(/\s+/g, '').toLowerCase() === normName;
            });
            return {
              checked: true,
              id: matched ? matched.id : undefined,
              isUpdate: !!matched,
              accountType: defaultScanAcc,
              name: h.name,
              ticker: h.ticker || (matched ? matched.ticker : ''),
              qty: h.qty,
              avgPrice: h.avgPrice,
              currentPrice: h.currentPrice
            };
          });
          document.getElementById('isaScanStepUpload').style.display = 'none';
          document.getElementById('isaScanStepReview').style.display = 'block';
          renderIsaScanReview();
          showToast(isaScanDraftItems.length + '종의 보유 종목을 인식했습니다!');
        }).catch(function (err) {
          showToast(err && err.message ? err.message : '보유 종목 이미지 분석 실패', true);
          if (err && err.code === 'AUTH_REQUIRED') {
            closeModal('isaScanModal');
            openConnectModal();
          }
        }).finally(function () {
          if (loadBox) loadBox.classList.remove('show');
        });
      });
    }
    const isaScanBackBtn = document.getElementById('isaScanBackBtn');
    if (isaScanBackBtn) {
      isaScanBackBtn.addEventListener('click', function () {
        document.getElementById('isaScanStepReview').style.display = 'none';
        document.getElementById('isaScanStepUpload').style.display = 'block';
      });
    }
    const isaScanBatchAccount = document.getElementById('isaScanBatchAccount');
    if (isaScanBatchAccount) {
      isaScanBatchAccount.addEventListener('change', function () {
        const nextAcc = isaScanBatchAccount.value;
        const existing = (appData && appData.isa && appData.isa.etfs) ? appData.isa.etfs : [];
        isaScanDraftItems.forEach(function (it) {
          it.accountType = nextAcc;
          const normName = String(it.name || '').replace(/\s+/g, '').toLowerCase();
          const matched = existing.find(function (ex) {
            const exAcc = HOLDING_ACC_LABELS[ex.accountType] ? ex.accountType : 'general';
            if (exAcc !== nextAcc) return false;
            if (it.ticker && ex.ticker && String(ex.ticker).toLowerCase() === String(it.ticker).toLowerCase()) return true;
            return String(ex.name || '').replace(/\s+/g, '').toLowerCase() === normName;
          });
          it.id = matched ? matched.id : undefined;
          it.isUpdate = !!matched;
        });
        renderIsaScanReview();
      });
    }
    const isaScanReviewList = document.getElementById('isaScanReviewList');
    if (isaScanReviewList) {
      function syncIsaScanCard(e) {
        const card = e.target.closest('[data-isa-scan-idx]');
        if (!card) return;
        const it = isaScanDraftItems[Number(card.getAttribute('data-isa-scan-idx'))];
        if (!it) return;
        it.checked = card.querySelector('.isa-scan-chk').checked;
        const accSel = card.querySelector('.isa-scan-acc-sel');
        if (accSel) it.accountType = accSel.value;
        it.name = card.querySelector('.isa-scan-name').value.trim();
        it.ticker = card.querySelector('.isa-scan-ticker').value.trim();
        it.qty = Number(card.querySelector('.isa-scan-qty').value || 0);
        it.avgPrice = Number(card.querySelector('.isa-scan-avg').value || 0);
        it.currentPrice = Number(card.querySelector('.isa-scan-cur').value || 0);
        card.classList.toggle('unchecked', !it.checked);
        const checked = isaScanDraftItems.filter(function (x) { return x.checked; });
        const updCnt = checked.filter(function (x) { return x.isUpdate; }).length;
        document.getElementById('isaScanReviewSummary').textContent = checked.length + '종 선택 · 업데이트 ' + updCnt + ' / 신규 ' + (checked.length - updCnt);
        const saveBtn = document.getElementById('isaScanSaveAllBtn');
        saveBtn.disabled = !checked.length;
        saveBtn.textContent = checked.length + '종 한 번에 반영';
      }
      isaScanReviewList.addEventListener('input', syncIsaScanCard);
      isaScanReviewList.addEventListener('change', syncIsaScanCard);
    }
    const isaScanSaveAllBtn = document.getElementById('isaScanSaveAllBtn');
    if (isaScanSaveAllBtn) {
      isaScanSaveAllBtn.addEventListener('click', function () {
        const selected = isaScanDraftItems.filter(function (x) { return x.checked && x.name && x.qty >= 0; });
        if (!selected.length) return;
        closeModal('isaScanModal');
        setSyncState('syncing', selected.length + '종 반영 중');
        JoonAPI.invoke('batchSaveHoldings', [selected]).then(function (data) {
          highlightedEtfIdx = -1;
          appData = data;
          saveLocalCache(data);
          renderAll(data);
          setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', syncLabelFromData(data));
          showToast(selected.length + '종의 포트폴리오가 한 번에 반영되었습니다!');
        }).catch(function (err) {
          setSyncState('error', '반영 실패');
          showToast('포트폴리오 반영 실패: ' + (err.message || err), true);
        });
      });
    }

    // SMS Bulk Parser events
    document.getElementById('smsSampleBtn').addEventListener('click', function () {
      const md = ((appData && appData.today) || '2026-12-22').slice(5).replace('-', '/');
      document.getElementById('smsRawTextarea').value =
        '[Web발신]\n신용카드 승인 홍*동\n14,800원 일시불\n' + md + ' 12:25 샐러디 강남점\n누적 287,640원\n\n' +
        '[Web발신]\n체크카드 출금\n4,500원\n' + md + ' 13:10 메가MGC커피\n잔액 480,500원\n\n' +
        '[Web발신]\n신용카드 승인취소\n29,000원 일시불\n' + md + ' 테스트가맹점';
    });

    document.getElementById('smsParseBtn').addEventListener('click', function () {
      const raw = document.getElementById('smsRawTextarea').value.trim();
      if (!raw) { showToast('문자나 명세서 내용을 붙여넣어 주세요.', true); return; }
      smsDraftItems = JoonParser.parseBulkSmsAndStatement(raw, appData && appData.today, getAllLoadedExpenses()).map(function (it) {
        return Object.assign({}, it, { paymentMethod: resolveConfiguredPaymentMethod(it.paymentMethod, appData) });
      });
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
        setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', syncLabelFromData(data));
        showToast(selected.length + '건이 한 번에 저장되었습니다.');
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

    const entryCardMatchHint = document.getElementById('entryCardMatchHint');
    if (entryCardMatchHint) {
      entryCardMatchHint.addEventListener('click', function (e) {
        const sw = e.target.closest('[data-switch-pay]');
        if (sw) {
          const targetPm = sw.getAttribute('data-switch-pay');
          const paySel = document.getElementById('entryPayment');
          if (paySel && targetPm) {
            ensureSelectOption(paySel, targetPm);
            paySel.value = targetPm;
            syncEntryExcludePerfUI();
          }
          return;
        }
        const openCards = e.target.closest('[data-open-card-settings]');
        if (openCards) {
          closeModal('entryModal');
          openSettingsModal('cards');
        }
      });
    }

    const themeSegControl = document.getElementById('themeSegControl');
    if (themeSegControl) {
      themeSegControl.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-theme-pref]');
        if (!btn) return;
        setThemePreference(btn.getAttribute('data-theme-pref'));
      });
    }

    const settingsGoFixedBtn = document.getElementById('settingsGoFixedBtn');
    if (settingsGoFixedBtn) {
      settingsGoFixedBtn.addEventListener('click', function () {
        closeModal('settingsModal');
        switchTab('ledger');
        switchSubView('fixed');
      });
    }

    document.getElementById('entryCategory').addEventListener('change', function (e) {
      const val = e.target.value;
      const pay = document.getElementById('entryPayment');
      if (val === '고정비(신용카드)') {
        const cards = (appData && appData.settings && Array.isArray(appData.settings.cards)) ? appData.settings.cards : [];
        const firstCard = cards.length && cards[0].name ? cards[0].name : '신용카드 A';
        ensureSelectOption(pay, firstCard);
        pay.value = firstCard;
      } else if (val.indexOf('자동이체') !== -1 || val === '비상금/저축' || val === '부채 상환' || val === '소득') pay.value = '계좌이체';
      syncEntryExcludePerfUI();
    });
    ['entryPayment', 'entryExcludeCardPerf'].forEach(function (id) {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', syncEntryExcludePerfUI);
    });
    ['entryItem', 'entryMemo'].forEach(function (id) {
      const el = document.getElementById(id);
      if (el) el.addEventListener('input', syncEntryExcludePerfUI);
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
      syncEntryExcludePerfUI();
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
      const r = document.getElementById('entryRowIndex').value;
      if (r) requestDeleteExpense(r);
    });

    // ISA Donut, Holdings CRUD, Payday Checklist, Account Modal
    function handleEtfSelect(e) {
      const editBtn = e.target.closest('[data-edit-holding]');
      if (editBtn) {
        e.stopPropagation();
        openHoldingModal(editBtn.getAttribute('data-edit-holding'));
        return;
      }
      const t = e.target.closest('[data-etf-idx]');
      if (!t || !appData) return;
      const idx = Number(t.getAttribute('data-etf-idx'));
      highlightedEtfIdx = highlightedEtfIdx === idx ? -1 : idx;
      renderIsaTab(appData);
    }
    document.getElementById('isaDonutSvg').addEventListener('click', handleEtfSelect);
    document.getElementById('isaDonutLegend').addEventListener('click', handleEtfSelect);
    document.getElementById('etfCardList').addEventListener('click', handleEtfSelect);

    const holdAccFilterRow = document.getElementById('holdingAccountFilterRow');
    if (holdAccFilterRow) {
      holdAccFilterRow.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-hold-acc]');
        if (!btn || !appData) return;
        holdingAccountFilter = btn.getAttribute('data-hold-acc') || 'ALL';
        highlightedEtfIdx = -1;
        renderIsaTab(appData);
      });
    }
    const refreshQuotesBtn = document.getElementById('refreshQuotesBtn');
    if (refreshQuotesBtn) {
      refreshQuotesBtn.addEventListener('click', function () {
        fetchLiveQuotes({ manual: true, forcePersist: true });
      });
    }
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && shouldAutoPollQuotes()) {
        fetchLiveQuotes({ manual: false });
      }
    });

    const openAddHoldingBtn = document.getElementById('openAddHoldingBtn');
    if (openAddHoldingBtn) {
      openAddHoldingBtn.addEventListener('click', function () { openHoldingModal(null); });
    }
    const holdAvgEl = document.getElementById('editHoldingAvg');
    const holdCurEl = document.getElementById('editHoldingCur');
    if (holdAvgEl) holdAvgEl.addEventListener('input', function () { formatCommaInput(holdAvgEl); });
    if (holdCurEl) holdCurEl.addEventListener('input', function () { formatCommaInput(holdCurEl); });

    const holdingForm = document.getElementById('holdingForm');
    if (holdingForm) {
      holdingForm.addEventListener('submit', function (e) {
        e.preventDefault();
        const id = document.getElementById('editHoldingId').value;
        const accEl = document.getElementById('editHoldingAccount');
        const accountType = (accEl && HOLDING_ACC_LABELS[accEl.value]) ? accEl.value : 'general';
        const name = document.getElementById('editHoldingName').value.trim();
        const ticker = document.getElementById('editHoldingTicker').value.trim();
        const qty = Number(document.getElementById('editHoldingQty').value || 0);
        const avgPrice = parseDigits(document.getElementById('editHoldingAvg').value);
        const currentPrice = parseDigits(document.getElementById('editHoldingCur').value) || avgPrice;
        if (!name || qty < 0) {
          showToast('종목명을 입력해 주세요.', true);
          return;
        }
        closeModal('holdingModal');
        setSyncState('syncing', '종목 저장 중');
        JoonAPI.invoke('saveHolding', [{ id: id || undefined, accountType: accountType, name: name, ticker: ticker, qty: qty, avgPrice: avgPrice, currentPrice: currentPrice }]).then(function (data) {
          appData = data; saveLocalCache(data); renderAll(data);
          setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', syncLabelFromData(data));
          showToast(id ? '종목 정보가 수정되었습니다.' : '새 종목이 포트폴리오에 추가되었습니다.');
        }).catch(function (err) { setSyncState('error', '저장 실패'); showToast(err.message || '종목 저장 실패', true); });
      });
    }

    const holdingDelBtn = document.getElementById('holdingDeleteBtn');
    if (holdingDelBtn) {
      holdingDelBtn.addEventListener('click', function () {
        const id = document.getElementById('editHoldingId').value;
        const nm = document.getElementById('editHoldingName').value.trim() || '이 종목';
        if (!id) return;
        openConfirm('종목 삭제', '"' + nm + '" 종목을 포트폴리오에서 삭제할까요?', '삭제', function () {
          closeModal('holdingModal');
          setSyncState('syncing', '종목 삭제 중');
          JoonAPI.invoke('deleteHolding', [id]).then(function (data) {
            highlightedEtfIdx = -1;
            appData = data; saveLocalCache(data); renderAll(data);
            setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', syncLabelFromData(data));
            showToast('종목이 삭제되었습니다.');
          }).catch(function (err) { setSyncState('error', '삭제 실패'); showToast(err.message || '종목 삭제 실패', true); });
        });
      });
    }

    const openGoalsFromAssetsBtn = document.getElementById('openGoalsFromAssetsBtn');
    if (openGoalsFromAssetsBtn) {
      openGoalsFromAssetsBtn.addEventListener('click', function () {
        openSettingsModal();
        showSettingsPage('goals');
      });
    }

    const openAddAccountBtn = document.getElementById('openAddAccountBtn');
    if (openAddAccountBtn) {
      openAddAccountBtn.addEventListener('click', openAccountCreateModal);
    }

    document.getElementById('accountEditList').addEventListener('click', function (e) {
      if (e.target.closest('[data-open-isa]')) {
        switchTab('isa');
        return;
      }
      const r = e.target.closest('[data-acc-row]');
      if (r) openAccountEditModal(r.getAttribute('data-acc-row'));
    });

    const accAmt = document.getElementById('editAccAmount');
    accAmt.addEventListener('input', function () { formatCommaInput(accAmt); });
    document.getElementById('accDeltaRow').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-delta]');
      if (btn) accAmt.value = Math.max(0, parseDigits(accAmt.value) + Number(btn.getAttribute('data-delta'))).toLocaleString('ko-KR');
    });
    document.getElementById('accountEditForm').addEventListener('submit', function (e) {
      e.preventDefault();
      const rowVal = document.getElementById('editAccRow').value;
      const val = parseDigits(accAmt.value);
      if (isEditableCustomMode()) {
        const name = document.getElementById('editAccName').value.trim();
        const accountType = document.getElementById('editAccType').value;
        const note = document.getElementById('editAccNote').value.trim();
        if (!name) { showToast('계좌명을 입력해 주세요.', true); return; }
        closeModal('accountModal');
        setSyncState('syncing', '계좌 저장 중');
        JoonAPI.invoke('saveAccount', [{ id: rowVal || undefined, name: name, accountType: accountType, note: note, amount: val }]).then(function (data) {
          appData = data; saveLocalCache(data); renderAll(data);
          setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', syncLabelFromData(data));
          showToast(rowVal ? '계좌 정보가 수정되었습니다.' : '새 계좌가 추가되었습니다.');
        }).catch(function (err) { setSyncState('error', '저장 실패'); showToast(err.message || '계좌 저장 실패', true); });
        return;
      }
      closeModal('accountModal');
      setSyncState('syncing', '잔액 수정 중');
      JoonAPI.invoke('updateAccountBalance', [coerceRowId(rowVal), val]).then(function (data) {
        appData = data; saveLocalCache(data); renderAll(data);
        setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', syncLabelFromData(data));
        showToast('계좌 잔액이 반영되었습니다.');
      }).catch(function (err) { setSyncState('error', '수정 실패'); showToast(err.message || '수정 실패', true); });
    });

    const accDeleteBtn = document.getElementById('accountDeleteBtn');
    if (accDeleteBtn) {
      accDeleteBtn.addEventListener('click', function () {
        const rowVal = document.getElementById('editAccRow').value;
        const nm = document.getElementById('editAccName').value.trim() || '이 계좌';
        if (!rowVal) return;
        openConfirm('계좌 삭제', '"' + nm + '" 계좌를 삭제할까요?', '삭제', function () {
          closeModal('accountModal');
          setSyncState('syncing', '계좌 삭제 중');
          JoonAPI.invoke('deleteAccount', [coerceRowId(rowVal)]).then(function (data) {
            appData = data; saveLocalCache(data); renderAll(data);
            setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', syncLabelFromData(data));
            showToast('계좌가 삭제되었습니다.');
          }).catch(function (err) { setSyncState('error', '삭제 실패'); showToast(err.message || '계좌 삭제 실패', true); });
        });
      });
    }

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
    const nwQuickStrip = document.getElementById('netWorthGoalQuickStrip');
    if (nwQuickStrip) {
      nwQuickStrip.addEventListener('click', function (e) {
        const chip = e.target.closest('[data-set-target]');
        if (!chip) return;
        const target = document.getElementById(chip.getAttribute('data-set-target'));
        if (target) {
          target.value = Number(chip.getAttribute('data-set-val')).toLocaleString('ko-KR');
          syncNetWorthGoalQuickChips();
        }
      });
    }
    document.getElementById('settingsForm').addEventListener('input', function (e) {
      if (e.target.matches('[data-comma="1"]')) {
        formatCommaInput(e.target);
        if (e.target.id === 'setWeeklyLimit') syncWeeklyQuickChips();
        if (e.target.id === 'setNetWorthGoal') syncNetWorthGoalQuickChips();
      }
    });
    const setTrackDebtEl = document.getElementById('setTrackDebt');
    if (setTrackDebtEl) {
      setTrackDebtEl.addEventListener('change', syncDebtGoalFieldsUI);
    }
    const addCustomCardBtn = document.getElementById('addCustomCardBtn');
    if (addCustomCardBtn) {
      addCustomCardBtn.addEventListener('click', function () {
        const el = document.getElementById('customCardsEditor');
        if (!el) return;
        const emptyNote = el.querySelector('.s-empty-note');
        if (emptyNote) emptyNote.remove();
        el.insertAdjacentHTML('beforeend', buildCustomCardRowHtml({ target: parseDigits(document.getElementById('setCardTarget').value) || 300000 }));
        const last = el.querySelector('.custom-card-item:last-child .cc-name');
        if (last) last.focus();
      });
    }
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
      if (d) {
        const row = d.closest('.s-dyn-row, .custom-card-item');
        if (row) row.remove();
      }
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
        const isDon = /기부|헌금|십일조|후원|성금/.test(item);
        return { label: item.slice(0, 8), item: item, amount: amt, category: isSav ? '비상금/저축' : (isDon ? '기부' : '변동 생활비'), paymentMethod: pay };
      }).filter(Boolean);

      const pd = Math.min(31, Math.max(1, Number(document.getElementById('setPaydayDay').value || 25)));
      const paydayAdvChecked = !!(document.getElementById('setPaydayAdvance') && document.getElementById('setPaydayAdvance').checked);
      const defaultCardTarget = parseDigits(document.getElementById('setCardTarget').value) || 300000;
      const trackDebtChecked = !!(document.getElementById('setTrackDebt') && document.getElementById('setTrackDebt').checked);
      const nwGoalEl = document.getElementById('setNetWorthGoal');
      const netWorthGoalVal = nwGoalEl ? Math.min(100000000000, Math.max(0, parseDigits(nwGoalEl.value))) : 0;
      const payload = Object.assign({}, appData.settings, {
        weeklyDebitLimit: parseDigits(document.getElementById('setWeeklyLimit').value) || 150000,
        paydayDay: pd,
        paydayAdvanceOnHoliday: paydayAdvChecked,
        netWorthGoal: netWorthGoalVal,
        cmaGoal: parseDigits(document.getElementById('setCmaGoal').value) || 3000000,
        cmaPlannedAdd: parseDigits(document.getElementById('setCmaAdd').value),
        trackDebt: trackDebtChecked,
        revolvingAlertThreshold: parseDigits(document.getElementById('setRevThresh').value) || 2000000,
        revolvingPlannedPay: parseDigits(document.getElementById('setRevPay').value),
        cardTarget: defaultCardTarget,
        hyundaiNote: document.getElementById('setHyundaiNote').value.trim(),
        samsungNote: document.getElementById('setSamsungNote').value.trim(),
        hyundaiAutopay: collectAuto('hyundaiAutoEditor'),
        samsungAutopay: collectAuto('samsungAutoEditor'),
        quickPresets: presets
      });

      if (isEditableCustomMode()) {
        const s0 = appData.settings || {};
        const prevCards = Array.isArray(s0.cards) ? s0.cards : [
          { id: 'card_a', billingDay: '익월 15일', autopay: s0.hyundaiAutopay || [] },
          { id: 'card_b', billingDay: '익월 20일', autopay: s0.samsungAutopay || [] }
        ];
        const customCards = Array.from(document.querySelectorAll('#customCardsEditor .custom-card-item')).map(function (row) {
          const cid = row.getAttribute('data-card-id') || ('card_' + Date.now());
          const name = row.querySelector('.cc-name').value.trim();
          const target = parseDigits(row.querySelector('.cc-target').value) || defaultCardTarget;
          const note = row.querySelector('.cc-note').value.trim();
          const exclRaw = (row.querySelector('.cc-excl-kw') ? row.querySelector('.cc-excl-kw').value : '').trim();
          const excludeKeywords = exclRaw
            ? exclRaw.split(',').map(function (k) { return k.trim().slice(0, 30); }).filter(Boolean).slice(0, 20)
            : [];
          if (!name) return null;
          const prev = prevCards.find(function (pc) { return pc.id === cid; });
          return {
            id: cid,
            name: name.slice(0, 40),
            target: target,
            note: note.slice(0, 80),
            excludeKeywords: excludeKeywords,
            billingDay: (prev && prev.billingDay) || '',
            autopay: (prev && Array.isArray(prev.autopay)) ? prev.autopay : []
          };
        }).filter(Boolean);
        payload.cards = customCards;
      }

      closeModal('settingsModal');
      setSyncState('syncing', '설정 저장 중');
      JoonAPI.invoke('saveSettings', [payload]).then(function (data) {
        appData = data; saveLocalCache(data); renderAll(data);
        setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', syncLabelFromData(data));
        showToast('규칙과 예산 설정이 저장되었습니다.');
      }).catch(function (err) { setSyncState('error', '저장 실패'); showToast(err.message || '설정 저장 실패', true); });
    });

    // Firebase Google Sign-In, Cloud Account & 30s Onboarding Controls
    const googleSignInBtn = document.getElementById('googleSignInBtn');
    if (googleSignInBtn) {
      googleSignInBtn.addEventListener('click', function () { startGoogleSignIn(googleSignInBtn); });
    }
    const googleSignOutBtn = document.getElementById('googleSignOutBtn');
    if (googleSignOutBtn) {
      googleSignOutBtn.addEventListener('click', function () {
        if (!window.PebblFirebase) return;
        window.PebblFirebase.signOut().then(function () {
          onboardingPromptedThisSession = false;
          try { localStorage.removeItem(LOCAL_CACHE_KEY); } catch (err) {}
          closeModal('connectModal');
          refreshCloudAccountUI();
          loadData(false);
          showToast('Google 계정에서 로그아웃되었습니다.');
        }).catch(function (err) {
          showToast('로그아웃 실패: ' + (err.message || err), true);
        });
      });
    }
    const switchToCloudBtn = document.getElementById('switchToCloudModeBtn');
    if (switchToCloudBtn) {
      switchToCloudBtn.addEventListener('click', function () {
        JoonAPI.setPreferredMode('firebase');
        closeModal('connectModal');
        refreshCloudAccountUI();
        loadData(true);
        showToast('Google 클라우드 동기화 모드로 전환했습니다.');
      });
    }
    const reopenOnbBtn = document.getElementById('reopenOnboardingBtn');
    if (reopenOnbBtn) {
      reopenOnbBtn.addEventListener('click', function () {
        closeModal('connectModal');
        openOnboardingModal();
      });
    }

    // 30-Second First-Login Onboarding Modal Events
    const onbWeeklyLimitEl = document.getElementById('onbWeeklyLimit');
    if (onbWeeklyLimitEl) {
      onbWeeklyLimitEl.addEventListener('input', function () {
        formatCommaInput(onbWeeklyLimitEl);
        const cur = parseDigits(onbWeeklyLimitEl.value);
        document.querySelectorAll('#onbWeeklyChips .s-quick-chip').forEach(function (b) {
          b.classList.toggle('active', Number(b.getAttribute('data-onb-val')) === cur);
        });
      });
    }
    const onbWeeklyChips = document.getElementById('onbWeeklyChips');
    if (onbWeeklyChips) {
      onbWeeklyChips.addEventListener('click', function (e) {
        const chip = e.target.closest('[data-onb-val]');
        if (!chip || !onbWeeklyLimitEl) return;
        const val = Number(chip.getAttribute('data-onb-val'));
        onbWeeklyLimitEl.value = val.toLocaleString('ko-KR');
        document.querySelectorAll('#onbWeeklyChips .s-quick-chip').forEach(function (b) {
          b.classList.toggle('active', b === chip);
        });
      });
    }
    const onbAccChips = document.getElementById('onbAccountChips');
    if (onbAccChips) {
      onbAccChips.addEventListener('click', function (e) {
        const chip = e.target.closest('.onb-chip');
        if (chip) chip.classList.toggle('active');
      });
    }
    const onboardingForm = document.getElementById('onboardingForm');
    if (onboardingForm) {
      onboardingForm.addEventListener('submit', function (e) {
        e.preventDefault();
        const weeklyDebitLimit = parseDigits(document.getElementById('onbWeeklyLimit').value) || 150000;
        const paydayDay = Math.min(31, Math.max(1, Number(document.getElementById('onbPaydayDay').value || 25)));
        const paydayAdvanceOnHoliday = !!(document.getElementById('onbPaydayAdvance') && document.getElementById('onbPaydayAdvance').checked);
        const cardName = document.getElementById('onbCardName').value.trim();
        const seedIsa = !!document.getElementById('onbSeedIsa').checked;

        const accPresets = {
          cash: { name: '생활비 체크 통장', accountType: 'cash', amount: 0, note: '주간 생활비 관리' },
          cma: { name: 'CMA 비상금', accountType: 'cma', amount: 0, note: '비상금 목표 300만 원' },
          fixed: { name: '고정비 예비 통장', accountType: 'cash', amount: 0, note: '월세·공과금·카드 대기' },
          saving: { name: '주택청약·적금', accountType: 'saving', amount: 0, note: '정기 저축' },
          debt: { name: '부채·할부 관리', accountType: 'debt', amount: 0, note: '상환 진행 중' }
        };
        const selectedAccounts = Array.from(document.querySelectorAll('#onbAccountChips .onb-chip.active')).map(function (c) {
          return accPresets[c.getAttribute('data-onb-acc')];
        }).filter(Boolean);
        const cards = cardName ? [{ id: 'card_1', name: cardName.slice(0, 40), target: 300000, note: '월 실적 목표 30만 원', autopay: [] }] : [];

        const submitBtn = document.getElementById('onbSubmitBtn');
        if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = '설정 저장 중...'; }
        setSyncState('syncing', '초기 설정 저장 중');
        JoonAPI.invoke('completeOnboarding', [{
          weeklyDebitLimit: weeklyDebitLimit,
          paydayDay: paydayDay,
          paydayAdvanceOnHoliday: paydayAdvanceOnHoliday,
          cards: cards,
          accounts: selectedAccounts,
          seedIsa: seedIsa
        }]).then(function (data) {
          appData = data;
          saveLocalCache(data);
          closeModal('onboardingModal');
          renderAll(data);
          setSyncState(JoonAPI.getTransportMode() === 'demo' ? 'demo' : 'idle', syncLabelFromData(data));
          showToast('피블 시작 설정이 완료되었습니다!');
        }).catch(function (err) {
          setSyncState('error', '설정 실패');
          showToast('초기 설정 저장 실패: ' + (err.message || err), true);
        }).finally(function () {
          if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = '내 피블 시작하기'; }
        });
      });
    }

    // Connect / Multi-device Share / PIN Modal (Optional Google Sheet Mode)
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
        btn.textContent = '시트 연결 테스트 및 저장';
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
      const nextMode = JoonAPI.getTransportMode();
      showToast(nextMode === 'firebase' ? '시트 연결이 해제되어 클라우드 모드로 전환되었습니다.' : '시트 연결이 해제되어 체험 모드로 전환되었습니다.');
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

  let domReady = false;
  let initialLoadStarted = false;

  function triggerInitialLoad() {
    if (!domReady || initialLoadStarted) return;
    initialLoadStarted = true;
    loadData(false);
  }

  function attachFirebaseAuthListener() {
    if (firebaseAuthAttached || !window.PebblFirebase || !window.PebblFirebase.onAuthChange) return;
    firebaseAuthAttached = true;
    window.PebblFirebase.onAuthChange(function (user) {
      if (window.PebblCharacter && typeof PebblCharacter.syncAuthUser === 'function') {
        PebblCharacter.syncAuthUser(user);
      }
      if (!domReady) return;
      refreshCloudAccountUI();
      if (!initialLoadStarted) {
        triggerInitialLoad();
        return;
      }
      if (user && JoonAPI.getTransportMode() === 'firebase') {
        if (!appData || !appData.isCloud) {
          loadData(false);
        } else {
          renderCompanionStage(appData);
        }
      }
    });
  }

  window.addEventListener('pebbl:firebase-ready', attachFirebaseAuthListener);

  document.addEventListener('DOMContentLoaded', function () {
    domReady = true;
    initTheme();
    const autoConnected = JoonAPI.checkHashAutoConnect();
    bindEvents();
    attachFirebaseAuthListener();
    updateConnectionBanner();

    // Safety failsafe so translucent boot overlay can never hang on offline/stalled networks
    setTimeout(dismissBootLoader, 5000);

    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
    }

    if (autoConnected) {
      showToast('다른 기기 연결 링크를 인식했습니다. 시트를 불러오는 중...');
    }

    const pref = JoonAPI.getPreferredMode ? JoonAPI.getPreferredMode() : 'auto';
    const cached = readLocalCache();
    if (cached && cached.version >= 4) {
      const cacheMatchesPref = (pref === 'firebase' && cached.isCloud) || (pref === 'sheet' && !cached.isCloud && !cached.isDemo);
      if (cacheMatchesPref) {
        appData = cached;
        renderAll(cached);
        setSyncState('syncing', cached.isCloud ? '클라우드 동기화 중' : '시트 동기화 중');
      }
    }

    // If explicitly connected to Google Sheet via hash/pref (or GAS native), load immediately
    if (autoConnected || pref === 'sheet' || (typeof google !== 'undefined' && google.script && google.script.run)) {
      triggerInitialLoad();
      return;
    }

    // Otherwise wait for Firebase Auth session restoration first (with 3s safety fallback)
    // so refreshing a logged-in Cloud session never races with stale Sheet or Demo data
    if (window.PebblFirebase && window.PebblFirebase.isAuthReady && window.PebblFirebase.isAuthReady()) {
      triggerInitialLoad();
    } else {
      setSyncState('syncing', '계정 확인 중');
      setTimeout(triggerInitialLoad, 3000);
    }
  });
})();
