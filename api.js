/**
 * joonmoney v4 Transport Layer (GAS JSON API + native google.script.run + Interactive Demo Fallback)
 * - CORS Preflight 없는 text/plain POST로 Google Apps Script JSON API와 직접 통신
 * - URL #connect=<base64> 해시로 모든 기기에서 1탭 자동 연결 지원
 * - PIN 보안 + CSV 내보내기 포함
 */
(function (global) {
  'use strict';

  const API_URL_KEY = 'joonmoney_api_url_v4';
  const API_PIN_KEY = 'joonmoney_api_pin_v4';
  const DEMO_STATE_KEY = 'joonmoney_demo_state_v4';

  function getConfig() {
    let url = '';
    let pin = '';
    try {
      url = localStorage.getItem(API_URL_KEY) || '';
      pin = localStorage.getItem(API_PIN_KEY) || '';
    } catch (e) {}
    return { url: url.trim(), pin: pin.trim() };
  }

  function saveConfig(url, pin) {
    try {
      const cleanUrl = String(url || '').trim();
      const cleanPin = String(pin || '').trim();
      if (cleanUrl) localStorage.setItem(API_URL_KEY, cleanUrl);
      else localStorage.removeItem(API_URL_KEY);
      if (cleanPin) localStorage.setItem(API_PIN_KEY, cleanPin);
      else localStorage.removeItem(API_PIN_KEY);
    } catch (e) {}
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
        cmaGoal: 3000000,
        cmaPlannedAdd: 260000,
        paydayDay: 24,
        revolvingAlertThreshold: 2000000,
        revolvingPlannedPay: 1200000,
        cardTarget: 300000,
        hyundaiNote: '리볼빙 완납 전까지 신규 결제 중단 권장',
        samsungNote: '무이자 할부 75,400원 실적 제외',
        hyundaiAutopay: [
          { name: 'Google AI Pro', amount: 29000, keywords: ['google ai', 'ai pro', '구글 ai'] },
          { name: 'AIA 치아보험', amount: 26997, keywords: ['aia', '치아보험'] },
          { name: '톡클라우드', amount: 2200, keywords: ['톡클라우드', 'talkcloud'] }
        ],
        samsungAutopay: [
          { name: 'SKT 통신비', amount: 54940, keywords: ['skt', '통신비', '요금제'] },
          { name: 'T우주', amount: 18900, keywords: ['t우주', '티우주', '우주패스'] }
        ],
        fixedExpenses: [
          { id: 'fix_rent', name: '월세 + 관리비', amount: 520000, day: 10, category: '고정비(자동이체)', paymentMethod: '계좌이체' },
          { id: 'fix_google_ai', name: 'Google AI Pro', amount: 29000, day: 15, category: '고정비(현대카드 4318)', paymentMethod: '현대카드 4318' },
          { id: 'fix_aia', name: 'AIA 치아보험', amount: 26997, day: 15, category: '고정비(현대카드 4318)', paymentMethod: '현대카드 4318' },
          { id: 'fix_talkcloud', name: '톡클라우드', amount: 2200, day: 15, category: '고정비(현대카드 4318)', paymentMethod: '현대카드 4318' },
          { id: 'fix_skt', name: 'SKT 통신비', amount: 54940, day: 18, category: '고정비(삼성카드 3278)', paymentMethod: '삼성카드 3278' },
          { id: 'fix_tu', name: 'T우주', amount: 18900, day: 18, category: '고정비(삼성카드 3278)', paymentMethod: '삼성카드 3278' }
        ],
        quickPresets: [
          { label: '커피', item: '스타벅스 아메리카노', amount: 4500, category: '변동 생활비', paymentMethod: '체크/생활비' },
          { label: '점심', item: '점심 식사', amount: 10500, category: '변동 생활비', paymentMethod: '체크/생활비' },
          { label: '편의점', item: '편의점 간식', amount: 5200, category: '변동 생활비', paymentMethod: '체크/생활비' },
          { label: '교통', item: '지하철/버스', amount: 1550, category: '변동 생활비', paymentMethod: '우리은행 K-패스' },
          { label: 'CMA 저축', item: 'CMA 비상금 이체', amount: 260000, category: '비상금/저축', paymentMethod: '계좌이체' }
        ]
      },
      accounts: [
        { rowIndex: 14, name: 'CMA 비상금 (미래에셋)', amount: 2140000, note: '비상금 목표 300만 원', isDebt: false, isCma: true },
        { rowIndex: 15, name: '생활비 체크 통장', amount: 485000, note: '주간 15만 원 예산', isDebt: false, isCma: false },
        { rowIndex: 16, name: '고정비 예비 통장', amount: 620000, note: '카드/공과금 대기', isDebt: false, isCma: false },
        { rowIndex: 17, name: '주택청약종합저축', amount: 3400000, note: '월 10만 원 납입', isDebt: false, isCma: false },
        { rowIndex: 18, name: '현대카드 4318 리볼빙', amount: -2350000, note: '부채 · 최우선 상환', isDebt: true, isCma: false }
      ],
      etfs: [
        { name: 'TIGER 미국S&P500', ticker: '360750', qty: 185, avgPrice: 18200, buyAmount: 3367000, currentPrice: 20450, evalAmount: 3783250, profitLoss: 416250, returnRate: 0.1236, weight: 0.442 },
        { name: 'TIGER 미국나스닥100', ticker: '133690', qty: 22, avgPrice: 112500, buyAmount: 2475000, currentPrice: 126800, evalAmount: 2789600, profitLoss: 314600, returnRate: 0.1271, weight: 0.326 },
        { name: 'ACE 미국배당다우존스', ticker: '402970', qty: 105, avgPrice: 11900, buyAmount: 1249500, currentPrice: 12520, evalAmount: 1314600, profitLoss: 65100, returnRate: 0.0521, weight: 0.154 },
        { name: 'KODEX CD금리액티브(합성)', ticker: '459580', qty: 6, avgPrice: 105200, buyAmount: 631200, currentPrice: 111200, evalAmount: 667200, profitLoss: 36000, returnRate: 0.0570, weight: 0.078 }
      ],
      entries: [
        { rowIndex: 10, date: today, category: '변동 생활비', item: '점심 제육덮밥', amount: 11000, memo: '회사 근처', paymentMethod: '체크/생활비' },
        { rowIndex: 11, date: today, category: '변동 생활비', item: '스타벅스 아메리카노', amount: 4500, memo: '-', paymentMethod: '체크/생활비' },
        { rowIndex: 12, date: dayAgo(1), category: '변동 생활비', item: '마트 장보기', amount: 34800, memo: '주간 식재료', paymentMethod: '체크/생활비' },
        { rowIndex: 13, date: dayAgo(1), category: '변동 생활비', item: '지하철/버스', amount: 3100, memo: '출퇴근', paymentMethod: '우리은행 K-패스' },
        { rowIndex: 14, date: ym + '-18', category: '고정비(삼성카드 3278)', item: 'SKT 통신비', amount: 54940, memo: '자동납부', paymentMethod: '삼성카드 3278' },
        { rowIndex: 15, date: ym + '-17', category: '변동 생활비', item: '생필품 쿠팡', amount: 89000, memo: '세제/휴지', paymentMethod: '삼성카드 3278' },
        { rowIndex: 16, date: ym + '-15', category: '고정비(현대카드 4318)', item: 'Google AI Pro', amount: 29000, memo: '구독', paymentMethod: '현대카드 4318' },
        { rowIndex: 17, date: ym + '-12', category: '변동 생활비', item: '겨울 니트 구매', amount: 68000, memo: '무신사', paymentMethod: '삼성카드 3278' },
        { rowIndex: 18, date: ym + '-10', category: '고정비(자동이체)', item: '월세 + 관리비', amount: 520000, memo: '매월 10일', paymentMethod: '계좌이체' },
        { rowIndex: 19, date: ym + '-08', category: '비상금/저축', item: 'CMA 비상금 추가 저축', amount: 200000, memo: '여윳돈 이체', paymentMethod: '계좌이체' },
        { rowIndex: 20, date: ym + '-05', category: '소득', item: '부수입/환급금', amount: 185000, memo: 'K-패스 환급 포함', paymentMethod: '계좌이체' },
        { rowIndex: 21, date: m1 + '-24', category: '소득', item: '월급 실수령', amount: 3250000, memo: '-', paymentMethod: '계좌이체' },
        { rowIndex: 22, date: m1 + '-24', category: '부채 상환', item: '리볼빙 중도 상환', amount: 1200000, memo: '즉시결제', paymentMethod: '계좌이체' },
        { rowIndex: 23, date: m1 + '-18', category: '변동 생활비', item: '전월 식비·생활비', amount: 486000, memo: '-', paymentMethod: '체크/생활비' },
        { rowIndex: 24, date: m1 + '-10', category: '고정비(자동이체)', item: '월세 + 고정비', amount: 575000, memo: '-', paymentMethod: '계좌이체' },
        { rowIndex: 25, date: m2 + '-15', category: '변동 생활비', item: '생활비 합계', amount: 448000, memo: '-', paymentMethod: '체크/생활비' },
        { rowIndex: 26, date: m2 + '-10', category: '고정비(자동이체)', item: '월세 및 고정비', amount: 615000, memo: '-', paymentMethod: '계좌이체' },
        { rowIndex: 27, date: m3 + '-18', category: '변동 생활비', item: '명절/생활비', amount: 582000, memo: '-', paymentMethod: '체크/생활비' },
        { rowIndex: 28, date: m3 + '-10', category: '고정비(자동이체)', item: '월세 및 고정비', amount: 610000, memo: '-', paymentMethod: '계좌이체' },
        { rowIndex: 29, date: m4 + '-20', category: '변동 생활비', item: '휴가/생활비', amount: 515000, memo: '-', paymentMethod: '체크/생활비' },
        { rowIndex: 30, date: m4 + '-10', category: '고정비(자동이체)', item: '월세 및 고정비', amount: 605000, memo: '-', paymentMethod: '계좌이체' },
        { rowIndex: 31, date: m5 + '-19', category: '변동 생활비', item: '생활비', amount: 398000, memo: '-', paymentMethod: '체크/생활비' },
        { rowIndex: 32, date: m5 + '-10', category: '고정비(자동이체)', item: '월세 및 고정비', amount: 602000, memo: '-', paymentMethod: '계좌이체' }
      ]
    };
  }

  let demoState = (function () {
    try {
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

  function getPaydayLocal(todayStr, paydayDay) {
    const p = todayStr.split('-');
    const y = Number(p[0]), m = Number(p[1]), d = Number(p[2]);
    let ty = y, tm = m, td = Math.min(paydayDay, new Date(y, m, 0).getDate());
    if (d > td) {
      tm = m + 1;
      if (tm > 12) { tm = 1; ty++; }
      td = Math.min(paydayDay, new Date(ty, tm, 0).getDate());
    }
    const left = Math.round((new Date(ty, tm - 1, td).getTime() - new Date(y, m - 1, d).getTime()) / 86400000);
    return { nextDate: ty + '-' + String(tm).padStart(2, '0') + '-' + String(td).padStart(2, '0'), shortLabel: tm + '/' + td, daysLeft: left };
  }

  function buildDemoPayload() {
    const today = getTodayLocal();
    const curMonth = today.slice(0, 7);
    const prevMonth = shiftMonth(curMonth, -1);
    const s = demoState.settings;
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
    const hyundaiItems = [], samsungItems = [];
    const freqMap = {};

    const items = demoState.entries.map(function (e) {
      const rt = classifyType(e.category);
      return Object.assign({}, e, { month: e.date.slice(0, 7), recordType: rt, isIncome: rt === 'income', isSaving: rt === 'saving' });
    }).sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return b.rowIndex - a.rowIndex;
    });

    items.forEach(function (e) {
      if (!buckets[e.month]) buckets[e.month] = { month: e.month, expense: 0, income: 0, saving: 0, variable: 0, fixed: 0, count: 0 };
      const b = buckets[e.month];
      b.count++;
      const a = Math.abs(e.amount);
      if (e.recordType === 'income') b.income += a;
      else if (e.recordType === 'saving') b.saving += a;
      else {
        b.expense += a;
        if (e.category.indexOf('고정비') === 0) b.fixed += a;
        else b.variable += a;
      }

      const pt = classifyPay(e.paymentMethod, e.category);
      if (e.month === curMonth && e.recordType === 'expense') {
        if (pt.isHyundai) hyundaiItems.push(e);
        if (pt.isSamsung) samsungItems.push(e);
      }
      if (e.recordType === 'expense' && pt.isDebitOrCash && e.date >= weekRange.start && e.date <= weekRange.end) {
        weeklyDebitSpent += a;
        if (wdMap[e.date]) wdMap[e.date].amount += a;
      }
      if (e.recordType !== 'income') {
        if (!freqMap[e.item]) freqMap[e.item] = { item: e.item, count: 0, lastAmount: a, category: e.category, paymentMethod: e.paymentMethod };
        freqMap[e.item].count++;
        freqMap[e.item].lastAmount = a;
      }
    });

    function buildCard(key, title, due, list, base, note) {
      let logged = 0;
      list.forEach(function (i) { logged += Math.abs(i.amount); });
      const apItems = (base || []).map(function (b) {
        const matched = list.some(function (it) {
          const hay = (it.item + ' ' + it.memo + ' ' + it.category).toLowerCase();
          return (b.keywords || []).some(function (kw) { return kw && hay.indexOf(kw.toLowerCase()) !== -1; });
        });
        return { name: b.name, amount: b.amount, matched: matched };
      });
      let apTot = 0, apRem = 0, apMat = 0;
      apItems.forEach(function (x) { apTot += x.amount; if (x.matched) apMat += x.amount; else apRem += x.amount; });
      return { key: key, title: title, billingDay: due, target: s.cardTarget, logged: logged, autoPayTotal: apTot, autoPayMatchedTotal: apMat, autoPayRemaining: apRem, projectedTotal: logged + apRem, autoPayItems: apItems, note: note };
    }

    const isaEval = demoState.etfs.reduce(function (acc, x) { return acc + x.evalAmount; }, 0);
    const isaBuy = demoState.etfs.reduce(function (acc, x) { return acc + x.buyAmount; }, 0);
    const isaPnl = isaEval - isaBuy;
    const otherSub = demoState.accounts.reduce(function (acc, x) { return acc + x.amount; }, 0);
    const cmaItem = demoState.accounts.find(function (x) { return x.isCma; });
    const revItem = demoState.accounts.find(function (x) { return x.isDebt; });
    const pd = getPaydayLocal(today, s.paydayDay);
    const now = new Date();
    const hhmmss = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0') + ':00';

    return {
      version: 4,
      isDemo: true,
      pinRequired: false,
      updatedAt: today + ' ' + hhmmss,
      fromCache: false,
      today: today,
      paydayCountdown: pd,
      settings: JSON.parse(JSON.stringify(s)),
      weekRange: weekRange,
      weeklyDebitSpent: weeklyDebitSpent,
      weeklyDebitLimit: s.weeklyDebitLimit,
      cardPerformance: {
        hyundai: buildCard('hyundai', '현대카드 4318', '익월 12일', hyundaiItems, s.hyundaiAutopay, s.hyundaiNote),
        samsung: buildCard('samsung', '삼성카드 3278', '익월 13일', samsungItems, s.samsungAutopay, s.samsungNote)
      },
      isa: {
        etfs: demoState.etfs,
        summary: { totalQty: 318, totalBuy: isaBuy, totalEval: isaEval, totalProfitLoss: isaPnl, totalReturnRate: isaPnl / isaBuy, totalWeight: 1, note: '데모 모드 · [구글 시트 연결] 시 GOOGLEFINANCE 실시간 시세가 연동됩니다' }
      },
      accounts: JSON.parse(JSON.stringify(demoState.accounts)),
      totals: {
        otherSubtotal: otherSub,
        isaLinkedTotal: isaEval,
        netWorth: isaEval + otherSub,
        cmaBalance: cmaItem ? cmaItem.amount : 0,
        cmaPlannedAdd: s.cmaPlannedAdd,
        cmaGoal: s.cmaGoal,
        revolvingBalance: revItem ? Math.abs(revItem.amount) : 0,
        revolvingRaw: revItem ? revItem.amount : 0,
        revolvingAlertThreshold: s.revolvingAlertThreshold,
        revolvingPlannedPay: s.revolvingPlannedPay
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
      payday: {
        title: '월급날 분배 계획 (매월 ' + s.paydayDay + '일)',
        items: [
          { label: '월급 실수령액', amount: 3250000, ratio: 1.0, note: '매월 ' + s.paydayDay + '일 입금' },
          { label: '현대카드 리볼빙 즉시결제', amount: s.revolvingPlannedPay, ratio: s.revolvingPlannedPay / 3250000, note: '최우선 부채 축소' },
          { label: '고정비 예비 통장 (월세·카드)', amount: 950000, ratio: 950000 / 3250000, note: '월세 52만 + 카드 고정비' },
          { label: '주간 생활비 체크 통장', amount: s.weeklyDebitLimit * 4, ratio: (s.weeklyDebitLimit * 4) / 3250000, note: '주 ' + (s.weeklyDebitLimit / 10000) + '만 원 × 4주' },
          { label: 'CMA 비상금 적립', amount: s.cmaPlannedAdd, ratio: s.cmaPlannedAdd / 3250000, note: '목표 ' + (s.cmaGoal / 10000) + '만 원' },
          { label: '주택청약종합저축', amount: 100000, ratio: 100000 / 3250000, note: '자동이체' }
        ],
        normalTitle: '리볼빙 완납 후 평시 저축 모드',
        normalSavings: [
          { label: 'ISA 월 정액 적립', amount: 1000000, note: 'S&P500 · 나스닥100' },
          { label: 'CMA 비상금 유지/보충', amount: 300000, note: '목표 달성 후 ISA 전환' },
          { label: '현행 대비 월 투자 여력 차이', amount: 1200000, note: '리볼빙 완납 즉시 전환' }
        ]
      }
    };
  }

  function callDemo(action, args) {
    return new Promise(function (resolve) {
      setTimeout(function () {
        if (action === 'addExpense') {
          const [dateStr, cat, item, amt, memo, pm, syncAcc] = args;
          demoState.entries.push({ rowIndex: demoState.nextRow++, date: dateStr, category: cat, item: item, amount: Number(amt), memo: memo || '-', paymentMethod: pm });
          if (syncAcc) {
            const acc = demoState.accounts.find(function (a) { return a.rowIndex === Number(syncAcc); });
            if (acc) {
              const rt = classifyType(cat);
              if (acc.isDebt) acc.amount = Math.min(0, -Math.abs(acc.amount) + Math.abs(amt));
              else if (rt === 'income' || rt === 'saving') acc.amount += Math.abs(amt);
              else acc.amount -= Math.abs(amt);
            }
          }
          persistDemo();
        } else if (action === 'batchAddExpenses') {
          (args[0] || []).forEach(function (e) {
            if (!e || !e.item || Number(e.amount) <= 0) return;
            demoState.entries.push({ rowIndex: demoState.nextRow++, date: e.date, category: e.category, item: e.item, amount: Number(e.amount), memo: e.memo || '-', paymentMethod: e.paymentMethod || '체크/생활비' });
          });
          persistDemo();
        } else if (action === 'updateExpense') {
          const [rowIdx, dateStr, cat, item, amt, memo, pm] = args;
          const t = demoState.entries.find(function (e) { return e.rowIndex === Number(rowIdx); });
          if (t) { t.date = dateStr; t.category = cat; t.item = item; t.amount = Number(amt); t.memo = memo || '-'; t.paymentMethod = pm; }
          persistDemo();
        } else if (action === 'deleteExpense') {
          demoState.entries = demoState.entries.filter(function (e) { return e.rowIndex !== Number(args[0]); });
          persistDemo();
        } else if (action === 'updateAccountBalance') {
          const acc = demoState.accounts.find(function (a) { return a.rowIndex === Number(args[0]); });
          if (acc) acc.amount = acc.isDebt ? -Math.abs(Number(args[1])) : Number(args[1]);
          persistDemo();
        } else if (action === 'saveSettings') {
          demoState.settings = Object.assign({}, demoState.settings, args[0]);
          persistDemo();
        } else if (action === 'getOlderExpenses') {
          const ym = args[0];
          const all = buildDemoPayload().expenses.items;
          resolve({ cutoffDate: '2020-01-01', targetMonth: ym || null, items: all.filter(function (i) { return !ym || i.month === ym; }) });
          return;
        } else if (action === 'ingestNotification') {
          const p = (args && args[0]) || {};
          const combined = [p.title, p.text].filter(Boolean).join(' ').trim();
          const balMatch = combined.match(/(?:잔액|현재잔액|계좌잔액)\s*[:：]?\s*(\d{1,3}(?:,\d{3})+|\d{3,10})\s*원?/i);
          const exactBalance = balMatch ? parseInt(balMatch[1].replace(/[^\d]/g, ''), 10) : null;
          const parsedList = window.JoonParser
            ? window.JoonParser.parseBulkSmsAndStatement(combined, new Date().toISOString().slice(0, 10), [])
            : [];
          const first = parsedList[0];
          if (!first) {
            resolve({ saved: false, skipped: true, reason: '유효한 거래 금액을 찾지 못했습니다.' });
            return;
          }
          const lower = (String(p.app || '') + ' ' + combined).toLowerCase();
          const isCard = /현대|삼성|4318|3278/.test(lower);
          let matchedAcc = null;
          if (!isCard && p.autoSyncBalance !== false) {
            matchedAcc = demoState.accounts.find(function (a) {
              return !a.isDebt && (
                (/cma|비상금/.test(lower) && a.name.toLowerCase().indexOf('cma') !== -1) ||
                (/토스|생활비|체크|카카오|우리/.test(lower) && (a.name.indexOf('생활비') !== -1 || a.name.indexOf('체크') !== -1 || a.name.indexOf('입출금') !== -1))
              );
            }) || null;
          }
          resolve({
            saved: false,
            dryRun: true,
            parsed: {
              date: first.date,
              category: first.category,
              recordType: first.recordType,
              item: first.item,
              amount: first.amount,
              paymentMethod: first.paymentMethod,
              memo: p.app ? ('안드로이드 자동(' + p.app + ')') : '안드로이드 자동기록',
              accountSync: matchedAcc ? {
                rowIndex: matchedAcc.rowIndex,
                accountName: matchedAcc.name,
                mode: exactBalance !== null ? 'exact_balance' : 'delta',
                exactBalance: exactBalance
              } : null
            }
          });
          return;
        }
        resolve(buildDemoPayload());
      }, 120);
    });
  }

  function invoke(action, args) {
    const mode = getTransportMode();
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
    a.download = filename || 'chagok_export.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  global.JoonAPI = {
    getConfig: getConfig,
    saveConfig: saveConfig,
    checkHashAutoConnect: checkHashAutoConnect,
    buildShareConnectLink: buildShareConnectLink,
    getTransportMode: getTransportMode,
    callGasApi: callGasApi,
    invoke: invoke,
    exportCsv: exportCsv
  };
})(window);
