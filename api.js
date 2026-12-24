/**
 * 피블 (pebbl) Transport Layer (GAS JSON API + native google.script.run + Interactive Demo Fallback)
 * - CORS Preflight 없는 text/plain POST로 Google Apps Script JSON API와 직접 통신
 * - URL #connect=<base64> 해시로 모든 기기에서 1탭 자동 연결 지원
 * - PIN 보안 + CSV 내보내기 포함
 */
(function (global) {
  'use strict';

  const API_URL_KEY = 'pebbl_api_url_v1';
  const API_PIN_KEY = 'pebbl_api_pin_v1';
  const DEMO_STATE_KEY = 'pebbl_demo_state_v3';
  const MODE_PREF_KEY = 'pebbl_mode_pref_v1';
  const LEGACY_URL_KEYS = ['chagok_api_url_v1', 'joonmoney_api_url_v4'];
  const LEGACY_PIN_KEYS = ['chagok_api_pin_v1', 'joonmoney_api_pin_v4'];

  function getConfig() {
    let url = '';
    let pin = '';
    try {
      url = localStorage.getItem(API_URL_KEY) || localStorage.getItem(LEGACY_URL_KEYS[0]) || localStorage.getItem(LEGACY_URL_KEYS[1]) || '';
      pin = localStorage.getItem(API_PIN_KEY) || localStorage.getItem(LEGACY_PIN_KEYS[0]) || localStorage.getItem(LEGACY_PIN_KEYS[1]) || '';
    } catch (e) {}
    return { url: url.trim(), pin: pin.trim() };
  }

  function saveConfig(url, pin) {
    try {
      const cleanUrl = String(url || '').trim();
      const cleanPin = String(pin || '').trim();
      if (cleanUrl) {
        localStorage.setItem(API_URL_KEY, cleanUrl);
        localStorage.setItem(MODE_PREF_KEY, 'sheet');
      } else {
        localStorage.removeItem(API_URL_KEY);
        LEGACY_URL_KEYS.forEach(function (k) { localStorage.removeItem(k); });
        localStorage.removeItem(MODE_PREF_KEY);
      }
      if (cleanPin) localStorage.setItem(API_PIN_KEY, cleanPin);
      else {
        localStorage.removeItem(API_PIN_KEY);
        LEGACY_PIN_KEYS.forEach(function (k) { localStorage.removeItem(k); });
      }
    } catch (e) {}
  }

  function setPreferredMode(pref) {
    try {
      if (pref) localStorage.setItem(MODE_PREF_KEY, pref);
      else localStorage.removeItem(MODE_PREF_KEY);
    } catch (e) {}
  }

  function getPreferredMode() {
    try { return localStorage.getItem(MODE_PREF_KEY) || 'auto'; } catch (e) { return 'auto'; }
  }

  function checkHashAutoConnect() {
    try {
      const hash = window.location.hash || '';
      if (hash.indexOf('#connect=') === 0) {
        const encoded = decodeURIComponent(hash.slice(9));
        const decodedUrl = atob(encoded);
        if (/^https:\/\/script\.google\.com\/macros\/s\//.test(decodedUrl)) {
          const cur = getConfig();
          saveConfig(decodedUrl, cur.pin);
          history.replaceState(null, '', window.location.pathname + window.location.search);
          return decodedUrl;
        }
      }
    } catch (e) {}
    return null;
  }

  function buildShareConnectLink() {
    const cfg = getConfig();
    if (!cfg.url) return '';
    const base = window.location.origin + window.location.pathname;
    return base + '#connect=' + encodeURIComponent(btoa(cfg.url));
  }

  function getTransportMode() {
    if (typeof google !== 'undefined' && google.script && google.script.run) return 'gas_native';
    const pref = getPreferredMode();
    const hasFbUser = !!(global.PebblFirebase && global.PebblFirebase.getCurrentUser && global.PebblFirebase.getCurrentUser());
    if (pref === 'sheet' && getConfig().url) return 'gas_api';
    if (hasFbUser) return 'firebase';
    if (getConfig().url) return 'gas_api';
    return 'demo';
  }

  async function callGasApi(action, args, overrideUrl, overridePin) {
    const cfg = getConfig();
    const url = overrideUrl != null ? String(overrideUrl).trim() : cfg.url;
    const pin = overridePin != null ? String(overridePin).trim() : cfg.pin;
    if (!url) throw new Error('구글 Apps Script 웹 앱 URL이 설정되지 않았습니다.');

    const res = await fetch(url, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: action, args: args || [], pin: pin })
    });

    if (!res.ok) {
      throw new Error('서버 응답 오류 (HTTP ' + res.status + ')');
    }

    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch (e) {
      throw new Error('Apps Script 응답이 JSON 형식이 아닙니다. 웹 앱 배포 권한을 [모든 사용자]로 설정했는지 확인해 주세요.');
    }

    if (!json.ok) {
      const err = new Error(json.error || '요청 처리에 실패했습니다.');
      err.code = json.code || 'ERROR';
      throw err;
    }
    return json.data;
  }

  /* ---------------- Interactive Local Demo Engine ---------------- */

  function getTodayLocal() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function shiftMonth(ym, delta) {
    const p = ym.split('-');
    const d = new Date(Number(p[0]), Number(p[1]) - 1 + delta, 1);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  function makeDefaultDemoState() {
    const today = getTodayLocal();
    const ym = today.slice(0, 7);
    const m1 = shiftMonth(ym, -1);
    const m2 = shiftMonth(ym, -2);
    const m3 = shiftMonth(ym, -3);
    const m4 = shiftMonth(ym, -4);
    const m5 = shiftMonth(ym, -5);

    const dObj = new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)));
    function dayAgo(n) {
      const dt = new Date(dObj.getFullYear(), dObj.getMonth(), dObj.getDate() - n);
      return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
    }

    return {
      nextRow: 50,
      settings: {
        weeklyDebitLimit: 150000,
        netWorthGoal: 30000000,
        cmaGoal: 3000000,
        cmaPlannedAdd: 200000,
        paydayDay: 25,
        paydayAdvanceOnHoliday: true,
        trackDebt: false,
        revolvingAlertThreshold: 2000000,
        revolvingPlannedPay: 0,
        cardTarget: 300000,
        hyundaiNote: '',
        samsungNote: '',
        hyundaiAutopay: [],
        samsungAutopay: [],
        cards: [
          {
            id: 'card_a',
            name: '신용카드 A',
            billingDay: '익월 15일',
            target: 300000,
            note: '',
            excludeKeywords: ['택시', '관리비'],
            autopay: [
              { name: '통신비', amount: 45000, keywords: ['통신비', '휴대폰'] },
              { name: '음악 구독', amount: 11000, keywords: ['음악', '구독'] }
            ]
          },
          {
            id: 'card_b',
            name: '신용카드 B',
            billingDay: '익월 20일',
            target: 300000,
            note: '',
            excludeKeywords: ['택시', '세금'],
            autopay: [
              { name: 'OTT 구독', amount: 13500, keywords: ['ott', '넷플릭스'] }
            ]
          }
        ],
        fixedExpenses: [
          { id: 'fix_rent', name: '월세·관리비', amount: 500000, day: 10, category: '고정비(자동이체)', paymentMethod: '계좌이체' },
          { id: 'fix_tel', name: '통신비', amount: 45000, day: 15, category: '고정비(신용카드)', paymentMethod: '신용카드 A' },
          { id: 'fix_music', name: '음악 구독', amount: 11000, day: 15, category: '고정비(신용카드)', paymentMethod: '신용카드 A' },
          { id: 'fix_ott', name: 'OTT 구독', amount: 13500, day: 20, category: '고정비(신용카드)', paymentMethod: '신용카드 B' }
        ],
        quickPresets: [
          { label: '커피', item: '아메리카노', amount: 4500, category: '변동 생활비', paymentMethod: '체크/생활비' },
          { label: '점심', item: '점심 식사', amount: 10000, category: '변동 생활비', paymentMethod: '체크/생활비' },
          { label: '편의점', item: '편의점 간식', amount: 4800, category: '변동 생활비', paymentMethod: '체크/생활비' },
          { label: '교통', item: '지하철·버스', amount: 1550, category: '변동 생활비', paymentMethod: '체크/생활비' },
          { label: '비상금', item: '비상금 적립', amount: 200000, category: '비상금/저축', paymentMethod: '계좌이체' }
        ]
      },
      accounts: [
        { rowIndex: 14, name: '비상금 CMA', amount: 1800000, note: '비상금 목표 300만 원', accountType: 'cma', isDebt: false, isCma: true },
        { rowIndex: 15, name: '생활비 체크 통장', amount: 650000, note: '주간 15만 원 예산', accountType: 'cash', isDebt: false, isCma: false },
        { rowIndex: 16, name: '고정비 예비 통장', amount: 800000, note: '월세·공과금 대기', accountType: 'cash', isDebt: false, isCma: false },
        { rowIndex: 17, name: '적금 통장', amount: 2400000, note: '매월 20만 원 납입', accountType: 'saving', isDebt: false, isCma: false }
      ],
      etfs: [
        { id: 'etf_1', name: 'S&P500 ETF', ticker: '360750', accountType: 'isa', qty: 50, avgPrice: 19000, buyAmount: 950000, currentPrice: 20500, evalAmount: 1025000, profitLoss: 75000, returnRate: 75000 / 950000, weight: 0.374 },
        { id: 'etf_2', name: '나스닥100 ETF', ticker: '133690', accountType: 'pension', qty: 10, avgPrice: 115000, buyAmount: 1150000, currentPrice: 122000, evalAmount: 1220000, profitLoss: 70000, returnRate: 70000 / 1150000, weight: 0.445 },
        { id: 'etf_3', name: '미국배당 ETF', ticker: '402970', accountType: 'general', qty: 40, avgPrice: 12000, buyAmount: 480000, currentPrice: 12400, evalAmount: 496000, profitLoss: 16000, returnRate: 16000 / 480000, weight: 0.181 }
      ],
      entries: [
        { rowIndex: 10, date: today, category: '변동 생활비', item: '점심 식사', amount: 10000, memo: '식당', paymentMethod: '체크/생활비' },
        { rowIndex: 11, date: today, category: '변동 생활비', item: '아메리카노', amount: 4500, memo: '-', paymentMethod: '체크/생활비' },
        { rowIndex: 12, date: dayAgo(1), category: '변동 생활비', item: '마트 장보기', amount: 32000, memo: '식재료', paymentMethod: '체크/생활비' },
        { rowIndex: 13, date: dayAgo(1), category: '변동 생활비', item: '지하철·버스', amount: 3100, memo: '출퇴근', paymentMethod: '체크/생활비' },
        { rowIndex: 14, date: ym + '-15', category: '고정비(신용카드)', item: '통신비', amount: 45000, memo: '자동납부', paymentMethod: '신용카드 A' },
        { rowIndex: 15, date: ym + '-14', category: '변동 생활비', item: '생필품 구매', amount: 58000, memo: '생활용품', paymentMethod: '신용카드 A' },
        { rowIndex: 16, date: ym + '-12', category: '고정비(신용카드)', item: 'OTT 구독', amount: 13500, memo: '월간 구독', paymentMethod: '신용카드 B' },
        { rowIndex: 17, date: ym + '-11', category: '변동 생활비', item: '의류 쇼핑', amount: 65000, memo: '계절 의류', paymentMethod: '신용카드 B' },
        { rowIndex: 18, date: ym + '-10', category: '고정비(자동이체)', item: '월세·관리비', amount: 500000, memo: '매월 10일', paymentMethod: '계좌이체' },
        { rowIndex: 19, date: ym + '-08', category: '비상금/저축', item: '비상금 적립', amount: 200000, memo: 'CMA 이체', paymentMethod: '계좌이체' },
        { rowIndex: 20, date: ym + '-05', category: '소득', item: '부수입·환급', amount: 120000, memo: '-', paymentMethod: '계좌이체' },
        { rowIndex: 21, date: m1 + '-25', category: '소득', item: '월급', amount: 3000000, memo: '-', paymentMethod: '계좌이체' },
        { rowIndex: 23, date: m1 + '-18', category: '변동 생활비', item: '전월 생활비', amount: 460000, memo: '-', paymentMethod: '체크/생활비' },
        { rowIndex: 24, date: m1 + '-10', category: '고정비(자동이체)', item: '월세·고정비', amount: 560000, memo: '-', paymentMethod: '계좌이체' },
        { rowIndex: 25, date: m2 + '-15', category: '변동 생활비', item: '생활비 합계', amount: 440000, memo: '-', paymentMethod: '체크/생활비' },
        { rowIndex: 26, date: m2 + '-10', category: '고정비(자동이체)', item: '월세·고정비', amount: 560000, memo: '-', paymentMethod: '계좌이체' },
        { rowIndex: 27, date: m3 + '-18', category: '변동 생활비', item: '생활비 합계', amount: 510000, memo: '-', paymentMethod: '체크/생활비' },
        { rowIndex: 28, date: m3 + '-10', category: '고정비(자동이체)', item: '월세·고정비', amount: 560000, memo: '-', paymentMethod: '계좌이체' },
        { rowIndex: 29, date: m4 + '-20', category: '변동 생활비', item: '생활비 합계', amount: 480000, memo: '-', paymentMethod: '체크/생활비' },
        { rowIndex: 30, date: m4 + '-10', category: '고정비(자동이체)', item: '월세·고정비', amount: 560000, memo: '-', paymentMethod: '계좌이체' },
        { rowIndex: 31, date: m5 + '-19', category: '변동 생활비', item: '생활비 합계', amount: 430000, memo: '-', paymentMethod: '체크/생활비' },
        { rowIndex: 32, date: m5 + '-10', category: '고정비(자동이체)', item: '월세·고정비', amount: 560000, memo: '-', paymentMethod: '계좌이체' }
      ]
    };
  }

  let demoState = (function () {
    try {
      localStorage.removeItem('pebbl_demo_state_v1');
      localStorage.removeItem('pebbl_demo_state_v2');
      const raw = localStorage.getItem(DEMO_STATE_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) {}
    return makeDefaultDemoState();
  })();

  function persistDemo() {
    try { localStorage.setItem(DEMO_STATE_KEY, JSON.stringify(demoState)); } catch (e) {}
  }

  function classifyType(cat) {
    const c = String(cat || '');
    if (c.indexOf('소득') !== -1 || c.indexOf('수입') !== -1 || c.indexOf('급여') !== -1) return 'income';
    if (c.indexOf('저축') !== -1 || c.indexOf('비상금') !== -1 || c.indexOf('상환') !== -1 || c.indexOf('투자') !== -1) return 'saving';
    return 'expense';
  }

  function classifyPay(pm, cat) {
    const s = (String(pm || '').trim() || String(cat || '').trim()).toLowerCase();
    const isHyundai = s.indexOf('현대') !== -1;
    const isSamsung = s.indexOf('삼성') !== -1;
    const isKpass = s.indexOf('k-패스') !== -1 || s.indexOf('k패스') !== -1 || s.indexOf('우리') !== -1;
    const isDebitOrCash = !isHyundai && !isSamsung && !isKpass && (s.indexOf('체크') !== -1 || s.indexOf('생활비') !== -1 || s.indexOf('현금') !== -1);
    return { isHyundai: isHyundai, isSamsung: isSamsung, isKpass: isKpass, isDebitOrCash: isDebitOrCash };
  }

  function getWeekRangeLocal(dateStr) {
    const p = dateStr.split('-');
    const d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    const day = d.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    const mon = new Date(d.getFullYear(), d.getMonth(), d.getDate() + diff);
    const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
    function fmt(dt) { return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0'); }
    const names = ['월', '화', '수', '목', '금', '토', '일'];
    const days = [];
    for (let i = 0; i < 7; i++) {
      const dt = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i);
      days.push({ date: fmt(dt), label: names[i], amount: 0, isToday: fmt(dt) === dateStr });
    }
    return { start: fmt(mon), end: fmt(sun), daysLeftInclusive: 7 - (day === 0 ? 6 : day - 1), days: days };
  }

  const KR_FIXED_HOLIDAYS = {
    '01-01': true, '03-01': true, '05-05': true, '06-06': true,
    '08-15': true, '10-03': true, '10-09': true, '12-25': true
  };
  const KR_EXTRA_HOLIDAYS = {
    // 2025
    '2025-01-27': true, '2025-01-28': true, '2025-01-29': true, '2025-01-30': true,
    '2025-03-03': true, '2025-05-06': true, '2025-10-05': true, '2025-10-06': true,
    '2025-10-07': true, '2025-10-08': true,
    // 2026
    '2026-02-16': true, '2026-02-17': true, '2026-02-18': true, '2026-03-02': true,
    '2026-05-24': true, '2026-05-25': true, '2026-06-03': true, '2026-08-17': true,
    '2026-09-24': true, '2026-09-25': true, '2026-09-26': true, '2026-10-05': true,
    // 2027
    '2027-02-06': true, '2027-02-07': true, '2027-02-08': true, '2027-02-09': true,
    '2027-05-13': true, '2027-08-16': true, '2027-09-14': true, '2027-09-15': true,
    '2027-09-16': true, '2027-10-04': true, '2027-10-11': true, '2027-12-27': true,
    // 2028
    '2028-01-26': true, '2028-01-27': true, '2028-01-28': true, '2028-04-12': true,
    '2028-05-02': true, '2028-10-02': true, '2028-10-04': true, '2028-10-05': true
  };

  function isKrHolidayOrWeekend(dt) {
    const dow = dt.getDay();
    if (dow === 0 || dow === 6) return true;
    const mmdd = String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
    const ymd = dt.getFullYear() + '-' + mmdd;
    return !!(KR_FIXED_HOLIDAYS[mmdd] || KR_EXTRA_HOLIDAYS[ymd]);
  }

  function resolveMonthlyPayday(year, month1Based, paydayDay, advanceOnHoliday) {
    const clampedDay = Math.min(paydayDay, new Date(year, month1Based, 0).getDate());
    let dt = new Date(year, month1Based - 1, clampedDay);
    let adjusted = false;
    if (advanceOnHoliday) {
      let guard = 0;
      while (isKrHolidayOrWeekend(dt) && guard < 10) {
        dt = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - 1);
        adjusted = true;
        guard++;
      }
    }
    return { date: dt, isAdjusted: adjusted, originalDay: clampedDay };
  }

  function getPaydayLocal(todayStr, paydayDay, advanceOnHoliday) {
    const p = todayStr.split('-');
    const y = Number(p[0]), m = Number(p[1]), d = Number(p[2]);
    const todayDate = new Date(y, m - 1, d);
    let resolved = resolveMonthlyPayday(y, m, paydayDay, !!advanceOnHoliday);
    if (todayDate.getTime() > resolved.date.getTime()) {
      const ny = m === 12 ? y + 1 : y;
      const nm = m === 12 ? 1 : m + 1;
      resolved = resolveMonthlyPayday(ny, nm, paydayDay, !!advanceOnHoliday);
    }
    const dt = resolved.date;
    const ty = dt.getFullYear(), tm = dt.getMonth() + 1, td = dt.getDate();
    const left = Math.round((dt.getTime() - todayDate.getTime()) / 86400000);
    return {
      nextDate: ty + '-' + String(tm).padStart(2, '0') + '-' + String(td).padStart(2, '0'),
      shortLabel: tm + '/' + td,
      daysLeft: left,
      isAdjusted: resolved.isAdjusted,
      originalDay: resolved.originalDay
    };
  }

  function buildDashboardPayload(rawState, opts) {
    const o = opts || {};
    const today = getTodayLocal();
    const curMonth = today.slice(0, 7);
    const prevMonth = shiftMonth(curMonth, -1);
    const s = rawState.settings || {};
    const rawAccounts = Array.isArray(rawState.accounts) ? rawState.accounts : [];
    const rawEtfs = Array.isArray(rawState.etfs) ? rawState.etfs : [];
    const rawEntries = Array.isArray(rawState.entries) ? rawState.entries : [];

    const trendMonths = [];
    const buckets = {};
    for (let i = 5; i >= 0; i--) {
      const ym = shiftMonth(curMonth, -i);
      trendMonths.push(ym);
      buckets[ym] = { month: ym, expense: 0, income: 0, saving: 0, variable: 0, fixed: 0, count: 0 };
    }

    const weekRange = getWeekRangeLocal(today);
    const wdMap = {};
    weekRange.days.forEach(function (d) { wdMap[d.date] = d; });

    let weeklyDebitSpent = 0;
    const freqMap = {};

    const items = rawEntries.map(function (e) {
      const rt = e.recordType || classifyType(e.category);
      const dStr = String(e.date || today).slice(0, 10);
      return Object.assign({}, e, {
        date: dStr,
        month: dStr.slice(0, 7),
        recordType: rt,
        isIncome: rt === 'income',
        isSaving: rt === 'saving',
        excludeFromCardPerf: rt === 'expense' && !!e.excludeFromCardPerf,
        cardPerfExcluded: rt === 'expense' && !!e.excludeFromCardPerf
      });
    }).sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return String(b.rowIndex || '').localeCompare(String(a.rowIndex || ''));
    });

    const curMonthExpenses = [];
    items.forEach(function (e) {
      if (!buckets[e.month]) buckets[e.month] = { month: e.month, expense: 0, income: 0, saving: 0, variable: 0, fixed: 0, count: 0 };
      const b = buckets[e.month];
      b.count++;
      const a = Math.abs(Number(e.amount || 0));
      if (e.recordType === 'income') b.income += a;
      else if (e.recordType === 'saving') b.saving += a;
      else {
        b.expense += a;
        if (String(e.category || '').indexOf('고정비') === 0) b.fixed += a;
        else b.variable += a;
      }

      if (e.month === curMonth && e.recordType === 'expense') {
        curMonthExpenses.push(e);
      }

      const pt = classifyPay(e.paymentMethod, e.category);
      if (e.recordType === 'expense' && pt.isDebitOrCash && e.date >= weekRange.start && e.date <= weekRange.end) {
        weeklyDebitSpent += a;
        if (wdMap[e.date]) wdMap[e.date].amount += a;
      }
      if (e.recordType !== 'income' && e.item) {
        if (!freqMap[e.item]) freqMap[e.item] = { item: e.item, count: 0, lastAmount: a, category: e.category, paymentMethod: e.paymentMethod };
        freqMap[e.item].count++;
        freqMap[e.item].lastAmount = a;
      }
    });

    function normalizeExcludeKeywords(raw) {
      if (Array.isArray(raw)) {
        return raw.map(function (k) { return String(k || '').trim(); }).filter(Boolean);
      }
      if (typeof raw === 'string' && raw.trim()) {
        return raw.split(',').map(function (k) { return k.trim(); }).filter(Boolean);
      }
      return [];
    }

    function matchesExcludeKeywords(it, kwList) {
      if (!kwList || !kwList.length) return false;
      const hay = (String(it.item || '') + ' ' + String(it.memo || '') + ' ' + String(it.category || '')).toLowerCase();
      return kwList.some(function (kw) {
        const clean = String(kw || '').trim().toLowerCase();
        return clean && hay.indexOf(clean) !== -1;
      });
    }

    function buildCard(key, title, due, targetAmt, list, base, note, excludeKeywords) {
      const exKw = normalizeExcludeKeywords(excludeKeywords);
      const includedList = [];
      let logged = 0;
      let excludedTotal = 0;
      let excludedCount = 0;
      list.forEach(function (i) {
        const amt = Math.abs(Number(i.amount || 0));
        if (i.excludeFromCardPerf || matchesExcludeKeywords(i, exKw)) {
          excludedTotal += amt;
          excludedCount++;
          i.cardPerfExcluded = true;
        } else {
          logged += amt;
          includedList.push(i);
        }
      });
      const apItems = (base || []).map(function (b) {
        const matched = includedList.some(function (it) {
          const hay = (it.item + ' ' + it.memo + ' ' + it.category).toLowerCase();
          return (b.keywords || []).some(function (kw) { return kw && hay.indexOf(kw.toLowerCase()) !== -1; });
        });
        return { name: b.name, amount: Number(b.amount || 0), matched: matched };
      });
      let apTot = 0, apRem = 0, apMat = 0;
      apItems.forEach(function (x) { apTot += x.amount; if (x.matched) apMat += x.amount; else apRem += x.amount; });
      return { key: key, title: title, billingDay: due || '', target: Number(targetAmt || s.cardTarget || 300000), logged: logged, excludedTotal: excludedTotal, excludedCount: excludedCount, excludeKeywords: exKw, autoPayTotal: apTot, autoPayMatchedTotal: apMat, autoPayRemaining: apRem, projectedTotal: logged + apRem, autoPayItems: apItems, note: note || '' };
    }

    // Dynamic custom cards (falls back to generic sample cards only when settings.cards is undefined)
    const cardConfigs = Array.isArray(s.cards) ? s.cards : [
      { id: 'card_a', name: '신용카드 A', billingDay: '익월 15일', target: s.cardTarget || 300000, note: s.hyundaiNote || '', autopay: s.hyundaiAutopay || [], excludeKeywords: [] },
      { id: 'card_b', name: '신용카드 B', billingDay: '익월 20일', target: s.cardTarget || 300000, note: s.samsungNote || '', autopay: s.samsungAutopay || [], excludeKeywords: [] }
    ];
    const shortKeyCounts = {};
    cardConfigs.forEach(function (cc) {
      const sk = String(cc.name || '').trim().toLowerCase().split(/\s+/)[0];
      if (sk) shortKeyCounts[sk] = (shortKeyCounts[sk] || 0) + 1;
    });
    const cardList = cardConfigs.map(function (cc) {
      const nameLow = String(cc.name || '').trim().toLowerCase();
      const shortKey = nameLow.split(/\s+/)[0];
      const useShortKey = shortKey.length >= 2 && shortKeyCounts[shortKey] === 1 && shortKey !== '신용카드' && shortKey !== '카드';
      const matchedList = curMonthExpenses.filter(function (e) {
        const payLow = String(e.paymentMethod || '').toLowerCase();
        const catLow = String(e.category || '').toLowerCase();
        const hay = payLow + ' ' + catLow;
        return (nameLow && hay.indexOf(nameLow) !== -1) || (useShortKey && hay.indexOf(shortKey) !== -1);
      });
      return buildCard(cc.id || cc.name, cc.name, cc.billingDay || '', cc.target || s.cardTarget || 300000, matchedList, cc.autopay || [], cc.note || '', cc.excludeKeywords || []);
    });

    const isaEval = rawEtfs.reduce(function (acc, x) { return acc + Number(x.evalAmount || 0); }, 0);
    const isaBuy = rawEtfs.reduce(function (acc, x) { return acc + Number(x.buyAmount || 0); }, 0);
    const isaQty = rawEtfs.reduce(function (acc, x) { return acc + Number(x.qty || 0); }, 0);
    const isaPnl = isaEval - isaBuy;
    const validHoldAcc = { isa: true, pension: true, irp: true, general: true };
    const normalizedEtfs = rawEtfs.map(function (x, idx) {
      return Object.assign({}, x, {
        id: x.id || ('etf_' + (idx + 1)),
        accountType: validHoldAcc[x.accountType] ? x.accountType : 'general',
        weight: isaEval > 0 ? Number(x.evalAmount || 0) / isaEval : 0
      });
    });

    const otherSub = rawAccounts.reduce(function (acc, x) { return acc + Number(x.amount || 0); }, 0);
    const cmaBalance = rawAccounts.filter(function (x) { return x.isCma || x.accountType === 'cma'; }).reduce(function (sum, x) { return sum + Number(x.amount || 0); }, 0);
    const revRaw = rawAccounts.filter(function (x) { return x.isDebt || x.accountType === 'debt' || Number(x.amount || 0) < 0; }).reduce(function (sum, x) { return sum + Number(x.amount || 0); }, 0);
    const pd = getPaydayLocal(today, Number(s.paydayDay || 25), s.paydayAdvanceOnHoliday !== false);
    const now = new Date();
    const hhmmss = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0') + ':00';

    const paydayItems = (Array.isArray(s.paydayPlan) && s.paydayPlan.length) ? s.paydayPlan : [
      { label: '월급 실수령액', amount: 3000000, ratio: 1.0, note: '매월 ' + Number(s.paydayDay || 25) + '일 입금' },
      { label: '고정비 예비 통장 (월세·카드)', amount: 800000, ratio: 800000 / 3000000, note: '고정지출 대기' },
      { label: '주간 생활비 체크 통장', amount: Number(s.weeklyDebitLimit || 150000) * 4, ratio: (Number(s.weeklyDebitLimit || 150000) * 4) / 3000000, note: '주 ' + (Number(s.weeklyDebitLimit || 150000) / 10000) + '만 원 × 4주' },
      { label: 'CMA 비상금 적립', amount: Number(s.cmaPlannedAdd || 0), ratio: Number(s.cmaPlannedAdd || 0) / 3000000, note: '목표 ' + (Number(s.cmaGoal || 3000000) / 10000) + '만 원' }
    ];

    return {
      version: 5,
      isDemo: !!o.isDemo,
      isCloud: !!o.isCloud,
      onboarded: o.onboarded !== undefined ? !!o.onboarded : true,
      pinRequired: false,
      updatedAt: today + ' ' + hhmmss,
      fromCache: false,
      today: today,
      paydayCountdown: pd,
      settings: JSON.parse(JSON.stringify(s)),
      weekRange: weekRange,
      weeklyDebitSpent: weeklyDebitSpent,
      weeklyDebitLimit: Number(s.weeklyDebitLimit || 150000),
      cardPerformance: {
        list: cardList,
        hyundai: cardList[0] || buildCard('c0', '신용카드', '', 300000, [], [], ''),
        samsung: cardList[1] || null
      },
      isa: {
        etfs: normalizedEtfs,
        summary: {
          totalQty: isaQty,
          totalBuy: isaBuy,
          totalEval: isaEval,
          totalProfitLoss: isaPnl,
          totalReturnRate: isaBuy > 0 ? isaPnl / isaBuy : 0,
          totalWeight: normalizedEtfs.length ? 1 : 0,
          note: o.isaNote || '데모 모드 · Google 로그인으로 나만의 클라우드 가계부를 바로 시작해 보세요'
        }
      },
      accounts: JSON.parse(JSON.stringify(rawAccounts)),
      totals: {
        otherSubtotal: otherSub,
        isaLinkedTotal: isaEval,
        netWorth: isaEval + otherSub,
        netWorthGoal: Math.max(0, Number(s.netWorthGoal || 0)),
        cmaBalance: cmaBalance,
        cmaPlannedAdd: Number(s.cmaPlannedAdd || 0),
        cmaGoal: Number(s.cmaGoal || 3000000),
        revolvingBalance: Math.abs(revRaw),
        revolvingRaw: revRaw,
        revolvingAlertThreshold: Number(s.revolvingAlertThreshold || 2000000),
        revolvingPlannedPay: Number(s.revolvingPlannedPay || 0)
      },
      expenses: {
        sheetSummary: { total: buckets[curMonth].expense, variable: buckets[curMonth].variable, fixed: buckets[curMonth].fixed },
        monthSummary: Object.assign({ net: buckets[curMonth].income - buckets[curMonth].expense - buckets[curMonth].saving }, buckets[curMonth]),
        prevMonthSummary: buckets[prevMonth] || { month: prevMonth, expense: 0, income: 0, saving: 0, variable: 0, fixed: 0, count: 0 },
        monthlyTrend: trendMonths.map(function (ym) { return buckets[ym]; }),
        availableMonths: Object.keys(buckets).sort(function (a, b) { return a < b ? 1 : -1; }),
        frequentItems: Object.keys(freqMap).map(function (k) { return freqMap[k]; }).sort(function (a, b) { return b.count - a.count; }).slice(0, 6),
        windowDays: 95,
        cutoffDate: '2020-01-01',
        hasOlderRecords: false,
        olderRecordCount: 0,
        totalRecordCount: items.length,
        items: items
      },
      payday: (function () {
        const nwGoal = Math.max(0, Number(s.netWorthGoal || 0));
        const nwNow = isaEval + otherSub;
        const normalList = [];
        if (nwGoal > 0) {
          const nwPct = Math.max(0, Math.min(100, (nwNow / nwGoal) * 100));
          const nwRem = Math.max(0, nwGoal - nwNow);
          const remText = nwRem >= 10000
            ? (Math.round(nwRem / 10000).toLocaleString('ko-KR') + '만 원 남음')
            : (Math.round(nwRem).toLocaleString('ko-KR') + '원 남음');
          normalList.push({
            label: '총 순자산 목표',
            amount: nwGoal,
            note: nwNow >= nwGoal ? '100% 목표 달성' : (nwPct.toFixed(1) + '% 달성 · ' + remText)
          });
        }
        normalList.push(
          { label: 'CMA 비상금 목표', amount: Number(s.cmaGoal || 3000000), note: '현재 ' + Math.round(cmaBalance / 10000) + '만 원 달성' },
          { label: '월 비상금 적립 목표', amount: Number(s.cmaPlannedAdd || 0), note: '매월 ' + Number(s.paydayDay || 25) + '일' }
        );
        return {
          title: '월급날 분배 계획 (매월 ' + Number(s.paydayDay || 25) + '일' + (s.paydayAdvanceOnHoliday !== false ? ' · 휴일 앞당김' : '') + ')',
          items: paydayItems,
          normalTitle: '목표 저축 플랜',
          normalSavings: normalList
        };
      })()
    };
  }

  function buildDemoPayload() {
    return buildDashboardPayload(demoState, { isDemo: true, isCloud: false, onboarded: true });
  }

  function callDemo(action, args) {
    return new Promise(function (resolve) {
      setTimeout(function () {
        if (action === 'addExpense') {
          const [dateStr, cat, item, amt, memo, pm, syncAcc, excludePerf] = args;
          const rt = classifyType(cat);
          demoState.entries.push({ rowIndex: demoState.nextRow++, date: dateStr, category: cat, item: item, amount: Number(amt), memo: memo || '-', paymentMethod: pm, excludeFromCardPerf: rt === 'expense' && !!excludePerf });
          if (syncAcc) {
            const acc = demoState.accounts.find(function (a) { return String(a.rowIndex) === String(syncAcc); });
            if (acc) {
              if (acc.isDebt) acc.amount = Math.min(0, -Math.abs(acc.amount) + Math.abs(amt));
              else if (rt === 'income' || rt === 'saving') acc.amount += Math.abs(amt);
              else acc.amount -= Math.abs(amt);
            }
          }
          persistDemo();
        } else if (action === 'batchAddExpenses') {
          (args[0] || []).forEach(function (e) {
            if (!e || !e.item || Number(e.amount) <= 0) return;
            const rt = classifyType(e.category);
            demoState.entries.push({ rowIndex: demoState.nextRow++, date: e.date, category: e.category, item: e.item, amount: Number(e.amount), memo: e.memo || '-', paymentMethod: e.paymentMethod || '체크/생활비', excludeFromCardPerf: rt === 'expense' && !!e.excludeFromCardPerf });
          });
          persistDemo();
        } else if (action === 'updateExpense') {
          const [rowIdx, dateStr, cat, item, amt, memo, pm, excludePerf] = args;
          const rt = classifyType(cat);
          const t = demoState.entries.find(function (e) { return String(e.rowIndex) === String(rowIdx); });
          if (t) {
            t.date = dateStr; t.category = cat; t.item = item; t.amount = Number(amt); t.memo = memo || '-'; t.paymentMethod = pm;
            if (excludePerf !== undefined) t.excludeFromCardPerf = rt === 'expense' && !!excludePerf;
            else if (rt !== 'expense') t.excludeFromCardPerf = false;
          }
          persistDemo();
        } else if (action === 'deleteExpense') {
          demoState.entries = demoState.entries.filter(function (e) { return String(e.rowIndex) !== String(args[0]); });
          persistDemo();
        } else if (action === 'updateAccountBalance') {
          const acc = demoState.accounts.find(function (a) { return String(a.rowIndex) === String(args[0]); });
          if (acc) acc.amount = acc.isDebt ? -Math.abs(Number(args[1])) : Number(args[1]);
          persistDemo();
        } else if (action === 'saveAccount') {
          const a = args[0] || {};
          const isDebt = a.accountType === 'debt';
          const amt = isDebt ? -Math.abs(Number(a.amount || 0)) : Math.abs(Number(a.amount || 0));
          const existing = a.id ? demoState.accounts.find(function (x) { return String(x.rowIndex) === String(a.id); }) : null;
          if (existing) {
            existing.name = a.name; existing.amount = amt; existing.note = a.note || ''; existing.accountType = a.accountType || 'cash'; existing.isDebt = isDebt; existing.isCma = a.accountType === 'cma';
          } else {
            demoState.accounts.push({ rowIndex: demoState.nextRow++, name: a.name, amount: amt, note: a.note || '', accountType: a.accountType || 'cash', isDebt: isDebt, isCma: a.accountType === 'cma' });
          }
          persistDemo();
        } else if (action === 'deleteAccount') {
          demoState.accounts = demoState.accounts.filter(function (x) { return String(x.rowIndex) !== String(args[0]); });
          persistDemo();
        } else if (action === 'saveHolding') {
          const h = args[0] || {};
          const validAcc = { isa: true, pension: true, irp: true, general: true };
          const accType = validAcc[h.accountType] ? h.accountType : 'general';
          const qty = Math.max(0, Number(h.qty || 0));
          const avg = Math.max(0, Number(h.avgPrice || 0));
          const cur = Math.max(0, Number(h.currentPrice || avg));
          const buy = qty * avg, ev = qty * cur, pnl = ev - buy;
          const obj = { id: h.id || ('etf_' + Date.now()), ticker: h.ticker || '', name: h.name || '', accountType: accType, qty: qty, avgPrice: avg, currentPrice: cur, buyAmount: buy, evalAmount: ev, profitLoss: pnl, returnRate: buy > 0 ? pnl / buy : 0, weight: 0 };
          const idx = demoState.etfs.findIndex(function (x) {
            if (h.id && x.id === h.id) return true;
            const xAcc = validAcc[x.accountType] ? x.accountType : 'general';
            return !h.id && xAcc === accType && h.ticker && x.ticker === h.ticker;
          });
          if (idx >= 0) demoState.etfs[idx] = obj;
          else demoState.etfs.push(obj);
          persistDemo();
        } else if (action === 'batchSaveHoldings') {
          const validAcc = { isa: true, pension: true, irp: true, general: true };
          (args[0] || []).forEach(function (h, i) {
            if (!h || !h.name) return;
            const accType = validAcc[h.accountType] ? h.accountType : 'general';
            const qty = Math.max(0, Number(h.qty || 0));
            const avg = Math.max(0, Number(h.avgPrice || 0));
            const cur = Math.max(0, Number(h.currentPrice || avg));
            const buy = qty * avg, ev = qty * cur, pnl = ev - buy;
            const normName = String(h.name).replace(/\s+/g, '').toLowerCase();
            const idx = demoState.etfs.findIndex(function (x) {
              if (h.id && x.id === h.id) return true;
              const xAcc = validAcc[x.accountType] ? x.accountType : 'general';
              if (xAcc !== accType) return false;
              return (h.ticker && x.ticker && String(x.ticker).toLowerCase() === String(h.ticker).toLowerCase()) ||
                (String(x.name || '').replace(/\s+/g, '').toLowerCase() === normName);
            });
            const obj = { id: (idx >= 0 ? demoState.etfs[idx].id : (h.id || ('etf_' + Date.now() + '_' + i))), ticker: h.ticker || (idx >= 0 ? demoState.etfs[idx].ticker : ''), name: h.name, accountType: accType, qty: qty, avgPrice: avg, currentPrice: cur, buyAmount: buy, evalAmount: ev, profitLoss: pnl, returnRate: buy > 0 ? pnl / buy : 0, weight: 0 };
            if (idx >= 0) demoState.etfs[idx] = obj;
            else demoState.etfs.push(obj);
          });
          persistDemo();
        } else if (action === 'updateHoldingPrices') {
          (args[0] || []).forEach(function (u) {
            if (!u || !u.id || !(Number(u.currentPrice) > 0)) return;
            const found = demoState.etfs.find(function (x) { return String(x.id) === String(u.id); });
            if (!found) return;
            found.currentPrice = Math.max(0, Number(u.currentPrice));
            if (u.ticker && !found.ticker) found.ticker = String(u.ticker).trim().slice(0, 24);
            found.evalAmount = found.qty * found.currentPrice;
            found.profitLoss = found.evalAmount - found.buyAmount;
            found.returnRate = found.buyAmount > 0 ? found.profitLoss / found.buyAmount : 0;
          });
          persistDemo();
        } else if (action === 'deleteHolding') {
          demoState.etfs = demoState.etfs.filter(function (x, i) { return String(x.id || i) !== String(args[0]); });
          persistDemo();
        } else if (action === 'saveSettings') {
          demoState.settings = Object.assign({}, demoState.settings, args[0]);
          persistDemo();
        } else if (action === 'completeOnboarding') {
          const opts = args[0] || {};
          demoState.settings = Object.assign({}, demoState.settings, {
            weeklyDebitLimit: Number(opts.weeklyDebitLimit || 150000),
            paydayDay: Math.min(31, Math.max(1, Number(opts.paydayDay || 25))),
            paydayAdvanceOnHoliday: opts.paydayAdvanceOnHoliday !== false,
            cards: Array.isArray(opts.cards) ? opts.cards : []
          });
          if (Array.isArray(opts.accounts) && opts.accounts.length) {
            demoState.accounts = opts.accounts.map(function (a) {
              const isDebt = a.accountType === 'debt';
              const amt = isDebt ? -Math.abs(Number(a.amount || 0)) : Math.abs(Number(a.amount || 0));
              return { rowIndex: demoState.nextRow++, name: a.name, amount: amt, note: a.note || '', accountType: a.accountType || 'cash', isDebt: isDebt, isCma: a.accountType === 'cma' };
            });
          }
          if (!opts.seedIsa) {
            demoState.etfs = [];
          } else if (!demoState.etfs.length) {
            demoState.etfs = [{ id: 'etf_seed_1', name: 'TIGER 미국S&P500', ticker: '360750', qty: 10, avgPrice: 19500, buyAmount: 195000, currentPrice: 20450, evalAmount: 204500, profitLoss: 9500, returnRate: 9500 / 195000, weight: 1 }];
          }
          persistDemo();
        } else if (action === 'getOlderExpenses') {
          const ym = args[0];
          const all = buildDemoPayload().expenses.items;
          resolve({ cutoffDate: '2020-01-01', targetMonth: ym || null, items: all.filter(function (i) { return !ym || i.month === ym; }) });
          return;
        }
        resolve(buildDemoPayload());
      }, 100);
    });
  }

  function invoke(action, args) {
    const mode = getTransportMode();
    if (mode === 'firebase' && global.PebblFirebase) {
      return global.PebblFirebase.invoke(action, args);
    }
    if (mode === 'gas_native') {
      return new Promise(function (resolve, reject) {
        const runner = google.script.run.withSuccessHandler(resolve).withFailureHandler(reject);
        runner[action].apply(runner, args || []);
      });
    }
    if (mode === 'gas_api') {
      return callGasApi(action, args);
    }
    return callDemo(action, args);
  }

  function exportCsv(items, filename) {
    const header = ['날짜', '구분', '항목', '금액', '결제수단', '메모'];
    const lines = [header.join(',')];
    (items || []).forEach(function (it) {
      const cols = [it.date, it.category, it.item, Math.round(it.amount), it.paymentMethod, it.memo === '-' ? '' : it.memo].map(function (v) {
        return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
      });
      lines.push(cols.join(','));
    });
    const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'pebbl_export.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  global.JoonAPI = {
    getConfig: getConfig,
    saveConfig: saveConfig,
    setPreferredMode: setPreferredMode,
    getPreferredMode: getPreferredMode,
    checkHashAutoConnect: checkHashAutoConnect,
    buildShareConnectLink: buildShareConnectLink,
    buildDashboardPayload: buildDashboardPayload,
    getTransportMode: getTransportMode,
    callGasApi: callGasApi,
    invoke: invoke,
    exportCsv: exportCsv
  };
})(window);
