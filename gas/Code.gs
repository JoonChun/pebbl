/**
 * joonmoney v4 - Google Sheets 기반 개인 자산·예산·ISA JSON API (Google Apps Script)
 *
 * 대상 스프레드시트: 내 ETF 실시간 시세 & 자산 트래커
 * Spreadsheet ID: 1DXfEIlzk2hSzhuLFxCIC71CeplWp9WOeRHvM7ztYyT4
 *
 * 배포 방법 (최초 1회만):
 * 1. Apps Script 편집기에 이 파일(Code.gs)만 붙여넣고 저장
 * 2. 배포 -> 새 배포 -> 유형: 웹 앱
 *    - 실행 주체: 나 (Me)
 *    - 액세스 권한: 모든 사용자 (Anyone)
 * 3. 생성된 웹 앱 URL(https://script.google.com/macros/s/.../exec)을
 *    GitHub Pages / Vercel 웹앱의 [연결 설정]에 붙여넣기 (이후 프론트엔드는 GitHub push만으로 자동 업데이트!)
 *
 * 보안:
 * - 웹앱 내 [연결·보안] 화면에서 개인 PIN을 설정하면 모든 읽기/쓰기 API 호출 시 서버에서 PIN을 검증합니다.
 */

const SPREADSHEET_ID = '1DXfEIlzk2hSzhuLFxCIC71CeplWp9WOeRHvM7ztYyT4';
const SHEET_ISA = 'ISA 실시간 시세';
const SHEET_EXPENSE = '월별 지출·변동 기록';
const SHEET_PAYDAY = '월급날 분배 요약';

const CACHE_KEY = 'joonmoney_dashboard_v4';
const CACHE_TTL_SEC = 180;
const SETTINGS_KEY = 'joonmoney_settings_v4';
const PIN_KEY = 'joonmoney_api_pin_v4';

const EXPENSE_START_ROW = 10;
const EXPENSE_FORMULA_MAX_ROW = 200;
const INITIAL_WINDOW_DAYS = 95; // 최근 약 3개월 기본 로드

/* ==========================================================================
 * 1. CORS-Safe JSON API Entrypoints (Vercel / GitHub Pages <-> GAS)
 * ========================================================================== */

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getSavedPin_() {
  try {
    return String(PropertiesService.getScriptProperties().getProperty(PIN_KEY) || '').trim();
  } catch (e) {
    return '';
  }
}

function assertPin_(providedPin) {
  const saved = getSavedPin_();
  if (!saved) return;
  const given = String(providedPin || '').trim();
  if (!given) {
    const err = new Error('PIN 입력이 필요합니다.');
    err.code = 'PIN_REQUIRED';
    throw err;
  }
  if (given !== saved) {
    const err = new Error('PIN이 일치하지 않습니다.');
    err.code = 'INVALID_PIN';
    throw err;
  }
}

/**
 * GET 요청 처리:
 * - ?action=health -> 연결/PIN 필요 여부 확인
 * - ?action=getDashboardData&pin=... -> 대시보드 조회
 * - 파라미터 없음 -> GAS 내 Index.html이 있으면 렌더링, 없으면 API 상태 JSON 반환
 */
function doGet(e) {
  const params = (e && e.parameter) ? e.parameter : {};
  const action = String(params.action || '').trim();

  if (action === 'health') {
    return jsonOut_({
      ok: true,
      app: 'joonmoney-api',
      version: 4,
      pinRequired: !!getSavedPin_()
    });
  }

  if (action === 'getDashboardData') {
    try {
      assertPin_(params.pin);
      const force = params.forceRefresh === '1' || params.forceRefresh === 'true';
      return jsonOut_({ ok: true, data: getDashboardData(force) });
    } catch (err) {
      return jsonOut_({ ok: false, code: err.code || 'ERROR', error: err.message || String(err) });
    }
  }

  // GAS 단독 호스팅 호환 (Index.html이 함께 있을 때)
  try {
    return HtmlService.createHtmlOutputFromFile('Index')
      .setTitle('joonmoney')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  } catch (noHtmlErr) {
    return jsonOut_({
      ok: true,
      app: 'joonmoney-api',
      version: 4,
      pinRequired: !!getSavedPin_(),
      message: 'joonmoney JSON API가 정상 실행 중입니다. 웹앱 연결 설정에 이 URL을 등록하세요.'
    });
  }
}

/**
 * POST 요청 처리
 * 1) 웹앱 JSON 요청 (Content-Type: text/plain;charset=utf-8): { action, args, pin? }
 * 2) 안드로이드 MacroDroid / Tasker 웹훅:
 *    - 권장: application/x-www-form-urlencoded (줄바꿈/따옴표 자동 인코딩)
 *      action=ingestNotification&pin=...&app={not_app_name}&title={not_title}&text={notification}&autoSyncBalance=true
 *    - JSON: {"action":"ingestNotification","pin":"...","app":"...","title":"...","text":"...","autoSyncBalance":true}
 */
function parsePostRequest_(e) {
  const params = (e && e.parameter) ? e.parameter : {};
  const raw = (e && e.postData && e.postData.contents) ? String(e.postData.contents) : '';
  const contentType = (e && e.postData && e.postData.type) ? String(e.postData.type).toLowerCase() : '';

  // 1) Form-urlencoded (MacroDroid / Tasker 파라미터 방식 — 따옴표·줄바꿈 안전)
  if (params.action && (!raw || contentType.indexOf('x-www-form-urlencoded') !== -1 || raw.trim().charAt(0) !== '{')) {
    return {
      action: String(params.action || '').trim(),
      pin: params.pin || '',
      args: [],
      webhook: {
        app: String(params.app || ''),
        title: String(params.title || ''),
        text: String(params.text || ''),
        autoSyncBalance: params.autoSyncBalance !== 'false' && params.autoSyncBalance !== '0',
        dryRun: params.dryRun === 'true' || params.dryRun === '1'
      }
    };
  }

  // 2) JSON Body (제어문자/줄바꿈이 그대로 들어온 경우를 대비한 1차 정제 포함)
  let req = {};
  if (raw.trim()) {
    try {
      req = JSON.parse(raw);
    } catch (firstErr) {
      // MacroDroid JSON 본문에 알림 줄바꿈이 그대로 들어간 경우 복구 시도
      const sanitized = raw.replace(/\r?\n/g, '\\n');
      req = JSON.parse(sanitized);
    }
  }

  const action = String(req.action || params.action || '').trim();
  const pin = req.pin != null ? req.pin : (params.pin || '');
  const args = Array.isArray(req.args) ? req.args : [];
  const webhook = {
    app: String(req.app != null ? req.app : (params.app || '')),
    title: String(req.title != null ? req.title : (params.title || '')),
    text: String(req.text != null ? req.text : (params.text || '')),
    autoSyncBalance: req.autoSyncBalance !== false && req.autoSyncBalance !== 'false' && req.autoSyncBalance !== '0',
    dryRun: req.dryRun === true || req.dryRun === 'true'
  };

  return { action: action, pin: pin, args: args, webhook: webhook };
}

function doPost(e) {
  try {
    const parsed = parsePostRequest_(e);
    const action = parsed.action;
    const args = parsed.args;
    const pin = parsed.pin;

    if (action === 'health') {
      return jsonOut_({
        ok: true,
        data: { app: 'chagok-api', version: 5, androidWebhook: true, pinRequired: !!getSavedPin_() }
      });
    }

    if (action === 'setPin') {
      const result = setPin(args[0], args[1]);
      return jsonOut_({ ok: true, data: result });
    }

    assertPin_(pin);

    let data;
    switch (action) {
      case 'getDashboardData':
        data = getDashboardData(!!args[0]);
        break;
      case 'addExpense':
        data = addExpense(args[0], args[1], args[2], args[3], args[4], args[5], args[6]);
        break;
      case 'batchAddExpenses':
        data = batchAddExpenses(args[0]);
        break;
      case 'updateExpense':
        data = updateExpense(args[0], args[1], args[2], args[3], args[4], args[5], args[6]);
        break;
      case 'deleteExpense':
        data = deleteExpense(args[0]);
        break;
      case 'updateAccountBalance':
        data = updateAccountBalance(args[0], args[1]);
        break;
      case 'saveSettings':
        data = saveSettings(args[0]);
        break;
      case 'getOlderExpenses':
        data = getOlderExpenses(args[0]);
        break;
      case 'ingestNotification':
        data = ingestNotification(args[0] || parsed.webhook);
        break;
      default:
        throw new Error('지원하지 않는 API 액션입니다: ' + action);
    }

    return jsonOut_({ ok: true, data: data });
  } catch (err) {
    return jsonOut_({
      ok: false,
      code: err.code || 'ERROR',
      error: err.message || String(err)
    });
  }
}

/**
 * API 개인 PIN 설정/변경/해제
 */
function setPin(currentPin, newPin) {
  const saved = getSavedPin_();
  if (saved && String(currentPin || '').trim() !== saved) {
    const err = new Error('현재 PIN이 일치하지 않습니다.');
    err.code = 'INVALID_PIN';
    throw err;
  }
  const cleanNew = String(newPin || '').trim();
  if (cleanNew && (cleanNew.length < 4 || cleanNew.length > 20)) {
    throw new Error('PIN은 4~20자리로 설정해 주세요.');
  }
  const props = PropertiesService.getScriptProperties();
  if (cleanNew) {
    props.setProperty(PIN_KEY, cleanNew);
  } else {
    props.deleteProperty(PIN_KEY);
  }
  invalidateCache_();
  return { pinRequired: !!cleanNew };
}

/* ==========================================================================
 * 2. Zero-Redeploy Dynamic Settings (PropertiesService)
 * ========================================================================== */

function getDefaultSettings_() {
  return {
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
      { name: '톡클라우드', amount: 2200, keywords: ['톡클라우드', 'talkcloud', 'kakao cloud'] }
    ],
    samsungAutopay: [
      { name: 'SKT 통신비', amount: 54940, keywords: ['skt', '통신비', '요금제', 't world'] },
      { name: 'T우주', amount: 18900, keywords: ['t우주', '티우주', '우주패스'] }
    ],
    fixedExpenses: [
      { id: 'fix_google_ai', name: 'Google AI Pro', amount: 29000, day: 15, category: '고정비(현대카드 4318)', paymentMethod: '현대카드 4318' },
      { id: 'fix_aia', name: 'AIA 치아보험', amount: 26997, day: 15, category: '고정비(현대카드 4318)', paymentMethod: '현대카드 4318' },
      { id: 'fix_talkcloud', name: '톡클라우드', amount: 2200, day: 15, category: '고정비(현대카드 4318)', paymentMethod: '현대카드 4318' },
      { id: 'fix_skt', name: 'SKT 통신비', amount: 54940, day: 18, category: '고정비(삼성카드 3278)', paymentMethod: '삼성카드 3278' },
      { id: 'fix_tu', name: 'T우주', amount: 18900, day: 18, category: '고정비(삼성카드 3278)', paymentMethod: '삼성카드 3278' }
    ],
    quickPresets: [
      { label: '커피', item: '커피', amount: 4500, category: '변동 생활비', paymentMethod: '체크/생활비' },
      { label: '점심', item: '점심 식사', amount: 10000, category: '변동 생활비', paymentMethod: '체크/생활비' },
      { label: '편의점', item: '편의점', amount: 5000, category: '변동 생활비', paymentMethod: '체크/생활비' },
      { label: '교통', item: '대중교통', amount: 1550, category: '변동 생활비', paymentMethod: '우리은행 K-패스' },
      { label: 'CMA 저축', item: 'CMA 비상금 이체', amount: 260000, category: '비상금/저축', paymentMethod: '계좌이체' }
    ]
  };
}

function getSettings_() {
  const defaults = getDefaultSettings_();
  try {
    const props = PropertiesService.getScriptProperties();
    const raw = props.getProperty(SETTINGS_KEY) || props.getProperty('joonmoney_settings_v3');
    if (!raw) return defaults;
    return sanitizeSettings_(JSON.parse(raw), defaults);
  } catch (e) {
    return defaults;
  }
}

function sanitizeAutopayList_(list, fallback) {
  if (!Array.isArray(list)) return fallback;
  const out = [];
  list.forEach(function (it) {
    if (!it || !String(it.name || '').trim()) return;
    const amt = Math.max(0, Math.round(toNum_(it.amount)));
    let kws = [];
    if (Array.isArray(it.keywords)) {
      kws = it.keywords.map(function (k) { return String(k || '').trim(); }).filter(Boolean);
    } else if (typeof it.keywords === 'string') {
      kws = it.keywords.split(',').map(function (k) { return k.trim(); }).filter(Boolean);
    }
    if (!kws.length) kws = [String(it.name).trim().toLowerCase()];
    out.push({ name: String(it.name).trim(), amount: amt, keywords: kws });
  });
  return out;
}

function sanitizeFixedExpenses_(list, fallback) {
  if (!Array.isArray(list)) return fallback;
  const out = [];
  list.forEach(function (f, i) {
    if (!f || !String(f.name || '').trim()) return;
    out.push({
      id: String(f.id || ('fix_' + i + '_' + Date.now())),
      name: String(f.name).trim().slice(0, 40),
      amount: Math.max(0, Math.round(toNum_(f.amount))),
      day: Math.max(1, Math.min(31, Math.round(toNum_(f.day || 1)))),
      category: String(f.category || '고정비(자동이체)').trim(),
      paymentMethod: String(f.paymentMethod || '계좌이체').trim()
    });
  });
  return out.sort(function (a, b) { return a.day - b.day; });
}

function sanitizePresetsList_(list, fallback) {
  if (!Array.isArray(list)) return fallback;
  const out = [];
  list.forEach(function (p) {
    if (!p || !String(p.item || p.label || '').trim()) return;
    out.push({
      label: String(p.label || p.item).trim().slice(0, 12),
      item: String(p.item || p.label).trim().slice(0, 40),
      amount: Math.max(0, Math.round(toNum_(p.amount))),
      category: String(p.category || '변동 생활비').trim(),
      paymentMethod: String(p.paymentMethod || '체크/생활비').trim()
    });
  });
  return out.length ? out.slice(0, 10) : fallback;
}

function sanitizeSettings_(input, defaults) {
  const s = input || {};
  return {
    weeklyDebitLimit: Math.max(10000, Math.round(toNum_(s.weeklyDebitLimit != null ? s.weeklyDebitLimit : defaults.weeklyDebitLimit))),
    cmaGoal: Math.max(100000, Math.round(toNum_(s.cmaGoal != null ? s.cmaGoal : defaults.cmaGoal))),
    cmaPlannedAdd: Math.max(0, Math.round(toNum_(s.cmaPlannedAdd != null ? s.cmaPlannedAdd : defaults.cmaPlannedAdd))),
    paydayDay: Math.max(1, Math.min(31, Math.round(toNum_(s.paydayDay || defaults.paydayDay)))),
    revolvingAlertThreshold: Math.max(0, Math.round(toNum_(s.revolvingAlertThreshold != null ? s.revolvingAlertThreshold : defaults.revolvingAlertThreshold))),
    revolvingPlannedPay: Math.max(0, Math.round(toNum_(s.revolvingPlannedPay != null ? s.revolvingPlannedPay : defaults.revolvingPlannedPay))),
    cardTarget: Math.max(10000, Math.round(toNum_(s.cardTarget != null ? s.cardTarget : defaults.cardTarget))),
    hyundaiNote: String(s.hyundaiNote != null ? s.hyundaiNote : defaults.hyundaiNote).trim(),
    samsungNote: String(s.samsungNote != null ? s.samsungNote : defaults.samsungNote).trim(),
    hyundaiAutopay: sanitizeAutopayList_(s.hyundaiAutopay, defaults.hyundaiAutopay),
    samsungAutopay: sanitizeAutopayList_(s.samsungAutopay, defaults.samsungAutopay),
    fixedExpenses: sanitizeFixedExpenses_(s.fixedExpenses, defaults.fixedExpenses),
    quickPresets: sanitizePresetsList_(s.quickPresets, defaults.quickPresets)
  };
}

function saveSettings(newSettings) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const clean = sanitizeSettings_(newSettings, getDefaultSettings_());
    PropertiesService.getScriptProperties().setProperty(SETTINGS_KEY, JSON.stringify(clean));
    invalidateCache_();
    return getDashboardData(true);
  } finally {
    lock.releaseLock();
  }
}

/* ==========================================================================
 * 3. Sheet Helpers & Classification
 * ========================================================================== */

function getSpreadsheet_() {
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  return SpreadsheetApp.openById(SPREADSHEET_ID);
}

function invalidateCache_() {
  try { CacheService.getScriptCache().remove(CACHE_KEY); } catch (e) {}
}

function toNum_(val) {
  if (typeof val === 'number' && isFinite(val)) return val;
  if (typeof val === 'string') {
    const cleaned = val.replace(/[,\s₩원%]/g, '');
    const parsed = parseFloat(cleaned);
    return isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function formatDate_(val, tz) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    return Utilities.formatDate(val, tz, 'yyyy-MM-dd');
  }
  if (typeof val === 'string' && val.trim()) {
    const m = val.trim().match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
    if (m) return m[1] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[3]).padStart(2, '0');
    return val.trim().slice(0, 10);
  }
  return '';
}

function addDays_(dateStr, deltaDays) {
  const p = dateStr.split('-');
  const d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + deltaDays);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function shiftMonth_(yyyyMm, deltaMonths) {
  const p = yyyyMm.split('-');
  const d = new Date(Number(p[0]), Number(p[1]) - 1 + deltaMonths, 1);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

function cell_(grid, row, col) {
  const r = grid[row - 1];
  return r && col - 1 < r.length ? r[col - 1] : '';
}

function getPaydayCountdown_(todayStr, paydayDay) {
  const p = todayStr.split('-');
  const y = Number(p[0]), m = Number(p[1]), d = Number(p[2]);
  const lastThis = new Date(y, m, 0).getDate();
  const targetThis = Math.min(paydayDay, lastThis);

  let ty = y, tm = m, td = targetThis;
  if (d > targetThis) {
    tm = m + 1;
    if (tm > 12) { tm = 1; ty = y + 1; }
    td = Math.min(paydayDay, new Date(ty, tm, 0).getDate());
  }
  const daysLeft = Math.round((new Date(ty, tm - 1, td).getTime() - new Date(y, m - 1, d).getTime()) / 86400000);
  return {
    nextDate: ty + '-' + String(tm).padStart(2, '0') + '-' + String(td).padStart(2, '0'),
    shortLabel: tm + '/' + td,
    daysLeft: daysLeft
  };
}

function classifyRecordType_(category) {
  const cat = String(category || '').trim();
  if (cat.indexOf('소득') !== -1 || cat.indexOf('수입') !== -1 || cat.indexOf('급여') !== -1 || cat.indexOf('환급') !== -1) {
    return 'income';
  }
  if (cat.indexOf('저축') !== -1 || cat.indexOf('비상금') !== -1 || cat.indexOf('상환') !== -1 || cat.indexOf('투자') !== -1) {
    return 'saving';
  }
  return 'expense';
}

function classifyPayment_(paymentMethod, category) {
  const pm = String(paymentMethod || '').toLowerCase().trim();
  const cat = String(category || '').toLowerCase().trim();
  const source = pm || cat;
  const isHyundai = source.indexOf('현대') !== -1;
  const isSamsung = source.indexOf('삼성') !== -1;
  const isKpass = source.indexOf('k-패스') !== -1 || source.indexOf('k패스') !== -1 || source.indexOf('우리') !== -1;
  const isDebitOrCash = !isHyundai && !isSamsung && !isKpass &&
    (source.indexOf('체크') !== -1 || source.indexOf('생활비') !== -1 || source.indexOf('현금') !== -1);
  return { isHyundai: isHyundai, isSamsung: isSamsung, isKpass: isKpass, isDebitOrCash: isDebitOrCash };
}

function buildCardPerformance_(key, title, billingDay, loggedItems, baseList, targetAmount, extraNote) {
  let loggedSum = 0;
  loggedItems.forEach(function (it) { loggedSum += Math.abs(it.amount); });

  const autoPayItems = (baseList || []).map(function (b) {
    const matched = loggedItems.some(function (it) {
      const hay = (it.item + ' ' + it.memo + ' ' + it.category).toLowerCase();
      return (b.keywords || []).some(function (kw) {
        const cleanKw = String(kw || '').toLowerCase().trim();
        return cleanKw && hay.indexOf(cleanKw) !== -1;
      });
    });
    return { name: b.name, amount: b.amount, matched: matched };
  });

  let autoPayTotal = 0, autoPayRemaining = 0, matchedTotal = 0;
  autoPayItems.forEach(function (a) {
    autoPayTotal += a.amount;
    if (a.matched) matchedTotal += a.amount;
    else autoPayRemaining += a.amount;
  });

  return {
    key: key,
    title: title,
    billingDay: billingDay,
    target: targetAmount || 300000,
    logged: loggedSum,
    autoPayTotal: autoPayTotal,
    autoPayMatchedTotal: matchedTotal,
    autoPayRemaining: autoPayRemaining,
    projectedTotal: loggedSum + autoPayRemaining,
    autoPayItems: autoPayItems,
    note: extraNote || ''
  };
}

function getWeekRange_(dateStr) {
  const p = dateStr.split('-');
  const d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  const day = d.getDay();
  const diffToMon = day === 0 ? -6 : 1 - day;
  const mon = new Date(d.getFullYear(), d.getMonth(), d.getDate() + diffToMon);
  const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);

  function fmt(dt) {
    return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
  }

  const dayNames = ['월', '화', '수', '목', '금', '토', '일'];
  const days = [];
  for (let i = 0; i < 7; i++) {
    const dt = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i);
    days.push({ date: fmt(dt), label: dayNames[i], amount: 0, isToday: fmt(dt) === dateStr });
  }
  const todayIdx = day === 0 ? 6 : day - 1;
  return { start: fmt(mon), end: fmt(sun), daysLeftInclusive: 7 - todayIdx, days: days };
}

function readAllExpenseRows_(expSheet, tz) {
  const lastRow = Math.max(expSheet.getLastRow(), EXPENSE_START_ROW);
  const colsCount = Math.max(expSheet.getLastColumn(), 7);
  const grid = expSheet.getRange(1, 1, lastRow, colsCount).getValues();

  const sheetSummary = {
    total: toNum_(cell_(grid, 5, 3)),
    variable: toNum_(cell_(grid, 6, 3)),
    fixed: toNum_(cell_(grid, 7, 3))
  };

  const entries = [];
  for (let r = EXPENSE_START_ROW; r <= lastRow; r++) {
    const cDate = cell_(grid, r, 2);
    const cCat = cell_(grid, r, 3);
    const cItem = cell_(grid, r, 4);
    const cAmt = cell_(grid, r, 5);
    const cMemo = cell_(grid, r, 6);
    const cPay = cell_(grid, r, 7);

    const hasData = (cDate !== '' && cDate !== null) ||
      (cCat !== '' && cCat !== null) ||
      (cItem !== '' && cItem !== null) ||
      (cAmt !== '' && cAmt !== null) ||
      (cMemo !== '' && cMemo !== null) ||
      (cPay !== '' && cPay !== null);
    if (!hasData) continue;

    const dateStr = formatDate_(cDate, tz);
    const category = String(cCat || '').trim();
    const recordType = classifyRecordType_(category);

    entries.push({
      rowIndex: r,
      date: dateStr,
      month: dateStr ? dateStr.slice(0, 7) : '',
      category: category,
      item: String(cItem || '').trim(),
      amount: toNum_(cAmt),
      memo: String(cMemo || '-').trim() || '-',
      paymentMethod: String(cPay || '').trim(),
      recordType: recordType,
      isIncome: recordType === 'income',
      isSaving: recordType === 'saving'
    });
  }

  return { sheetSummary: sheetSummary, entries: entries, lastRow: lastRow };
}

/* ==========================================================================
 * 4. Core Read / Write Actions
 * ========================================================================== */

function getDashboardData(forceRefresh) {
  const cache = CacheService.getScriptCache();
  if (!forceRefresh) {
    try {
      const cached = cache.get(CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        parsed.fromCache = true;
        return parsed;
      }
    } catch (e) {}
  }

  const settings = getSettings_();
  const ss = getSpreadsheet_();
  const tz = ss.getSpreadsheetTimeZone() || 'Asia/Seoul';
  const now = new Date();
  const todayStr = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  const currentMonthPrefix = todayStr.slice(0, 7);
  const prevMonthPrefix = shiftMonth_(currentMonthPrefix, -1);

  // 1) ISA 실시간 시세
  const isaSheet = ss.getSheetByName(SHEET_ISA);
  if (!isaSheet) throw new Error('시트를 찾을 수 없습니다: ' + SHEET_ISA);
  const isaGrid = isaSheet.getRange(1, 1, Math.max(isaSheet.getLastRow(), 23), Math.max(isaSheet.getLastColumn(), 11)).getValues();

  const etfNote = String(cell_(isaGrid, 3, 2) || '');
  const etfs = [];
  for (let r = 6; r <= 9; r++) {
    const name = cell_(isaGrid, r, 2);
    if (name === '' || name === null) continue;
    etfs.push({
      name: String(name),
      ticker: String(cell_(isaGrid, r, 3)),
      qty: toNum_(cell_(isaGrid, r, 4)),
      avgPrice: toNum_(cell_(isaGrid, r, 5)),
      buyAmount: toNum_(cell_(isaGrid, r, 6)),
      currentPrice: toNum_(cell_(isaGrid, r, 7)),
      evalAmount: toNum_(cell_(isaGrid, r, 8)),
      profitLoss: toNum_(cell_(isaGrid, r, 9)),
      returnRate: toNum_(cell_(isaGrid, r, 10)),
      weight: toNum_(cell_(isaGrid, r, 11))
    });
  }

  const isaSummary = {
    totalQty: toNum_(cell_(isaGrid, 10, 4)),
    totalBuy: toNum_(cell_(isaGrid, 10, 6)),
    totalEval: toNum_(cell_(isaGrid, 10, 8)),
    totalProfitLoss: toNum_(cell_(isaGrid, 10, 9)),
    totalReturnRate: toNum_(cell_(isaGrid, 10, 10)),
    totalWeight: toNum_(cell_(isaGrid, 10, 11)),
    note: etfNote
  };

  const accounts = [];
  for (let r = 14; r <= 20; r++) {
    const label = String(cell_(isaGrid, r, 2) || '').trim();
    if (!label) continue;
    const amount = toNum_(cell_(isaGrid, r, 3));
    const note = String(cell_(isaGrid, r, 4) || '');
    const isDebt = note.indexOf('부채') !== -1 || label.indexOf('리볼빙') !== -1 || amount < 0;
    accounts.push({
      rowIndex: r,
      name: label,
      amount: amount,
      note: note,
      isDebt: isDebt,
      isCma: label.indexOf('CMA') !== -1
    });
  }

  const otherSubtotal = toNum_(cell_(isaGrid, 21, 3));
  const isaLinkedTotal = toNum_(cell_(isaGrid, 22, 3));
  const netWorth = toNum_(cell_(isaGrid, 23, 3));
  const cmaItem = accounts.find(function (a) { return a.isCma; });
  const revolvingItem = accounts.find(function (a) { return a.isDebt; });

  // 2) 월별 지출·변동 기록
  const expSheet = ss.getSheetByName(SHEET_EXPENSE);
  if (!expSheet) throw new Error('시트를 찾을 수 없습니다: ' + SHEET_EXPENSE);
  const expData = readAllExpenseRows_(expSheet, tz);

  const weekRange = getWeekRange_(todayStr);
  const cutoffDateStr = addDays_(todayStr, -(INITIAL_WINDOW_DAYS - 1));

  const monthBuckets = {};
  const trendMonths = [];
  const availableMonthsMap = {};
  availableMonthsMap[currentMonthPrefix] = true;
  for (let i = 5; i >= 0; i--) {
    const ym = shiftMonth_(currentMonthPrefix, -i);
    trendMonths.push(ym);
    availableMonthsMap[ym] = true;
    monthBuckets[ym] = { month: ym, expense: 0, income: 0, saving: 0, variable: 0, fixed: 0, count: 0 };
  }

  const recentExpenses = [];
  let olderRecordCount = 0;
  const hyundaiMonthItems = [];
  const samsungMonthItems = [];
  let weeklyDebitSpent = 0;

  const weekDayMap = {};
  weekRange.days.forEach(function (d) { weekDayMap[d.date] = d; });
  const itemFreqMap = {};

  expData.entries.forEach(function (entry) {
    if (entry.month) availableMonthsMap[entry.month] = true;

    if (!entry.date || entry.date >= cutoffDateStr || entry.month === currentMonthPrefix) {
      recentExpenses.push(entry);
    } else {
      olderRecordCount += 1;
    }

    const absAmt = Math.abs(entry.amount);
    const payType = classifyPayment_(entry.paymentMethod, entry.category);

    if (entry.month) {
      if (!monthBuckets[entry.month]) {
        monthBuckets[entry.month] = { month: entry.month, expense: 0, income: 0, saving: 0, variable: 0, fixed: 0, count: 0 };
      }
      const b = monthBuckets[entry.month];
      b.count += 1;
      if (entry.recordType === 'income') {
        b.income += absAmt;
      } else if (entry.recordType === 'saving') {
        b.saving += absAmt;
      } else {
        b.expense += absAmt;
        if (entry.category.indexOf('고정비') === 0) b.fixed += absAmt;
        else b.variable += absAmt;
      }
    }

    if (entry.month === currentMonthPrefix && entry.recordType === 'expense') {
      if (payType.isHyundai) hyundaiMonthItems.push(entry);
      if (payType.isSamsung) samsungMonthItems.push(entry);
    }

    if (entry.recordType === 'expense' && payType.isDebitOrCash && entry.date >= weekRange.start && entry.date <= weekRange.end) {
      weeklyDebitSpent += absAmt;
      if (weekDayMap[entry.date]) weekDayMap[entry.date].amount += absAmt;
    }

    if (entry.item && entry.recordType !== 'income') {
      if (!itemFreqMap[entry.item]) {
        itemFreqMap[entry.item] = {
          item: entry.item,
          count: 0,
          lastAmount: absAmt,
          category: entry.category || '변동 생활비',
          paymentMethod: entry.paymentMethod || '체크/생활비'
        };
      }
      itemFreqMap[entry.item].count += 1;
      itemFreqMap[entry.item].lastAmount = absAmt;
      if (entry.category) itemFreqMap[entry.item].category = entry.category;
      if (entry.paymentMethod) itemFreqMap[entry.item].paymentMethod = entry.paymentMethod;
    }
  });

  recentExpenses.sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return b.rowIndex - a.rowIndex;
  });

  const curMonthStats = monthBuckets[currentMonthPrefix];
  const prevMonthStats = monthBuckets[prevMonthPrefix] || { month: prevMonthPrefix, expense: 0, income: 0, saving: 0, variable: 0, fixed: 0, count: 0 };

  const cardPerformance = {
    hyundai: buildCardPerformance_('hyundai', '현대카드 4318', '익월 12일', hyundaiMonthItems, settings.hyundaiAutopay, settings.cardTarget, settings.hyundaiNote),
    samsung: buildCardPerformance_('samsung', '삼성카드 3278', '익월 13일', samsungMonthItems, settings.samsungAutopay, settings.cardTarget, settings.samsungNote)
  };

  // 3) 월급날 분배 요약
  const paySheet = ss.getSheetByName(SHEET_PAYDAY);
  if (!paySheet) throw new Error('시트를 찾을 수 없습니다: ' + SHEET_PAYDAY);
  const payGrid = paySheet.getRange(1, 1, Math.max(paySheet.getLastRow(), 19), Math.max(paySheet.getLastColumn(), 5)).getValues();

  const payTitle = String(cell_(payGrid, 4, 2) || '월급날 분배 계획');
  const paydayItems = [];
  for (let r = 6; r <= 13; r++) {
    const label = cell_(payGrid, r, 2);
    if (label === '' || label === null) continue;
    paydayItems.push({
      label: String(label),
      amount: toNum_(cell_(payGrid, r, 3)),
      ratio: toNum_(cell_(payGrid, r, 4)),
      note: String(cell_(payGrid, r, 5) || '')
    });
  }

  const normalTitle = String(cell_(payGrid, 15, 2) || '평시 저축 모드 참고');
  const normalSavings = [];
  for (let r = 17; r <= 19; r++) {
    const label = cell_(payGrid, r, 2);
    if (label === '' || label === null) continue;
    normalSavings.push({
      label: String(label),
      amount: toNum_(cell_(payGrid, r, 3)),
      note: String(cell_(payGrid, r, 4) || '')
    });
  }

  const payload = {
    version: 4,
    pinRequired: !!getSavedPin_(),
    updatedAt: Utilities.formatDate(now, tz, 'yyyy-MM-dd HH:mm:ss'),
    fromCache: false,
    today: todayStr,
    paydayCountdown: getPaydayCountdown_(todayStr, settings.paydayDay),
    settings: settings,
    weekRange: weekRange,
    weeklyDebitSpent: weeklyDebitSpent,
    weeklyDebitLimit: settings.weeklyDebitLimit,
    cardPerformance: cardPerformance,
    isa: { etfs: etfs, summary: isaSummary },
    accounts: accounts,
    totals: {
      otherSubtotal: otherSubtotal,
      isaLinkedTotal: isaLinkedTotal,
      netWorth: netWorth,
      cmaBalance: cmaItem ? cmaItem.amount : 0,
      cmaPlannedAdd: settings.cmaPlannedAdd,
      cmaGoal: settings.cmaGoal,
      revolvingBalance: revolvingItem ? Math.abs(revolvingItem.amount) : 0,
      revolvingRaw: revolvingItem ? revolvingItem.amount : 0,
      revolvingAlertThreshold: settings.revolvingAlertThreshold,
      revolvingPlannedPay: settings.revolvingPlannedPay
    },
    expenses: {
      sheetSummary: expData.sheetSummary,
      monthSummary: {
        month: currentMonthPrefix,
        expense: curMonthStats.expense,
        income: curMonthStats.income,
        saving: curMonthStats.saving,
        variable: curMonthStats.variable,
        fixed: curMonthStats.fixed,
        net: curMonthStats.income - curMonthStats.expense - curMonthStats.saving,
        count: curMonthStats.count
      },
      prevMonthSummary: prevMonthStats,
      monthlyTrend: trendMonths.map(function (ym) { return monthBuckets[ym]; }),
      availableMonths: Object.keys(availableMonthsMap).sort(function (a, b) { return a < b ? 1 : -1; }),
      frequentItems: Object.keys(itemFreqMap).map(function (k) { return itemFreqMap[k]; }).sort(function (a, b) { return b.count - a.count; }).slice(0, 6),
      windowDays: INITIAL_WINDOW_DAYS,
      cutoffDate: cutoffDateStr,
      hasOlderRecords: olderRecordCount > 0,
      olderRecordCount: olderRecordCount,
      totalRecordCount: expData.entries.length,
      items: recentExpenses
    },
    payday: {
      title: payTitle,
      items: paydayItems,
      normalTitle: normalTitle,
      normalSavings: normalSavings
    }
  };

  try {
    const json = JSON.stringify(payload);
    if (json.length < 95000) cache.put(CACHE_KEY, json, CACHE_TTL_SEC);
  } catch (e) {}

  return payload;
}

function findEmptyExpenseRows_(sheet, neededCount) {
  const scanMax = Math.max(sheet.getLastRow() + neededCount, EXPENSE_FORMULA_MAX_ROW);
  const checkValues = sheet.getRange(EXPENSE_START_ROW, 2, scanMax - EXPENSE_START_ROW + 1, 6).getValues();
  const rows = [];
  for (let i = 0; i < checkValues.length && rows.length < neededCount; i++) {
    const row = checkValues[i];
    if (row.every(function (v) { return v === '' || v === null; })) {
      rows.push(EXPENSE_START_ROW + i);
    }
  }
  let extraRow = scanMax + 1;
  while (rows.length < neededCount) {
    rows.push(extraRow++);
  }
  return rows;
}

function parseCleanDateObj_(dateStr, tz) {
  const cleanDate = (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr).trim()))
    ? String(dateStr).trim()
    : Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const p = cleanDate.split('-');
  return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
}

function addExpense(dateStr, category, item, amount, memo, paymentMethod, syncAccountRow) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = getSpreadsheet_();
    const sheet = ss.getSheetByName(SHEET_EXPENSE);
    if (!sheet) throw new Error('시트를 찾을 수 없습니다: ' + SHEET_EXPENSE);

    const numAmount = Math.round(toNum_(amount));
    if (!item || String(item).trim() === '') throw new Error('항목명을 입력해 주세요.');
    if (numAmount <= 0) throw new Error('금액은 0원보다 크게 입력해 주세요.');

    const tz = ss.getSpreadsheetTimeZone() || 'Asia/Seoul';
    const targetRow = findEmptyExpenseRows_(sheet, 1)[0];
    const cleanCategory = String(category || '변동 생활비').trim();
    const cleanItem = String(item).trim();
    const cleanMemo = String(memo || '').trim() || '-';
    const cleanPayment = String(paymentMethod || '체크/생활비').trim();
    const dateObj = parseCleanDateObj_(dateStr, tz);

    sheet.getRange(targetRow, 2, 1, 6).setValues([[dateObj, cleanCategory, cleanItem, numAmount, cleanMemo, cleanPayment]]);
    sheet.getRange(targetRow, 2).setNumberFormat('yyyy-MM-dd');
    sheet.getRange(targetRow, 5).setNumberFormat('#,##0');

    const accRow = Number(syncAccountRow);
    if (Number.isInteger(accRow) && accRow >= 14 && accRow <= 20) {
      applyAccountSyncDelta_(ss, accRow, cleanCategory, numAmount);
    }

    SpreadsheetApp.flush();
    invalidateCache_();
    return getDashboardData(true);
  } finally {
    lock.releaseLock();
  }
}

/**
 * 다건 일괄 저장 (문자·명세서 복붙 / 고정지출 한 번에 반영용)
 */
function batchAddExpenses(entries) {
  if (!Array.isArray(entries) || !entries.length) {
    throw new Error('저장할 항목이 없습니다.');
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = getSpreadsheet_();
    const sheet = ss.getSheetByName(SHEET_EXPENSE);
    if (!sheet) throw new Error('시트를 찾을 수 없습니다: ' + SHEET_EXPENSE);
    const tz = ss.getSpreadsheetTimeZone() || 'Asia/Seoul';

    const valid = entries.filter(function (e) {
      return e && String(e.item || '').trim() && Math.round(toNum_(e.amount)) > 0;
    });
    if (!valid.length) throw new Error('유효한 항목이 없습니다.');

    const targetRows = findEmptyExpenseRows_(sheet, valid.length);
    valid.forEach(function (e, idx) {
      const r = targetRows[idx];
      const dateObj = parseCleanDateObj_(e.date, tz);
      const cleanCategory = String(e.category || '변동 생활비').trim();
      const cleanItem = String(e.item).trim();
      const numAmount = Math.round(toNum_(e.amount));
      const cleanMemo = String(e.memo || '').trim() || '-';
      const cleanPayment = String(e.paymentMethod || '체크/생활비').trim();
      sheet.getRange(r, 2, 1, 6).setValues([[dateObj, cleanCategory, cleanItem, numAmount, cleanMemo, cleanPayment]]);
      sheet.getRange(r, 2).setNumberFormat('yyyy-MM-dd');
      sheet.getRange(r, 5).setNumberFormat('#,##0');
    });

    SpreadsheetApp.flush();
    invalidateCache_();
    return getDashboardData(true);
  } finally {
    lock.releaseLock();
  }
}

function applyAccountSyncDelta_(ss, accRow, category, amount) {
  const isaSheet = ss.getSheetByName(SHEET_ISA);
  if (!isaSheet) return;
  const meta = isaSheet.getRange(accRow, 2, 1, 3).getValues()[0];
  const label = String(meta[0] || '');
  const currentVal = toNum_(meta[1]);
  const note = String(meta[2] || '');
  const isDebt = note.indexOf('부채') !== -1 || label.indexOf('리볼빙') !== -1 || currentVal < 0;
  const recType = classifyRecordType_(category);

  let nextVal = currentVal;
  if (isDebt) nextVal = Math.min(0, -Math.abs(currentVal) + Math.abs(amount));
  else if (recType === 'income' || recType === 'saving') nextVal = currentVal + Math.abs(amount);
  else nextVal = currentVal - Math.abs(amount);

  const cell = isaSheet.getRange(accRow, 3);
  cell.setValue(Math.round(nextVal));
  cell.setNumberFormat('#,##0');
}

function updateExpense(rowIndex, dateStr, category, item, amount, memo, paymentMethod) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const row = Number(rowIndex);
    if (!Number.isInteger(row) || row < EXPENSE_START_ROW) throw new Error('수정할 수 없는 행 번호입니다.');
    const ss = getSpreadsheet_();
    const sheet = ss.getSheetByName(SHEET_EXPENSE);
    if (!sheet) throw new Error('시트를 찾을 수 없습니다: ' + SHEET_EXPENSE);

    const numAmount = Math.round(toNum_(amount));
    if (!item || String(item).trim() === '') throw new Error('항목명을 입력해 주세요.');
    if (numAmount <= 0) throw new Error('금액은 0원보다 크게 입력해 주세요.');

    const tz = ss.getSpreadsheetTimeZone() || 'Asia/Seoul';
    const dateObj = parseCleanDateObj_(dateStr, tz);
    sheet.getRange(row, 2, 1, 6).setValues([[
      dateObj,
      String(category || '변동 생활비').trim(),
      String(item).trim(),
      numAmount,
      String(memo || '').trim() || '-',
      String(paymentMethod || '체크/생활비').trim()
    ]]);
    sheet.getRange(row, 2).setNumberFormat('yyyy-MM-dd');
    sheet.getRange(row, 5).setNumberFormat('#,##0');

    SpreadsheetApp.flush();
    invalidateCache_();
    return getDashboardData(true);
  } finally {
    lock.releaseLock();
  }
}

function deleteExpense(rowIndex) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const row = Number(rowIndex);
    if (!Number.isInteger(row) || row < EXPENSE_START_ROW) throw new Error('삭제할 수 없는 행 번호입니다.');
    const ss = getSpreadsheet_();
    const sheet = ss.getSheetByName(SHEET_EXPENSE);
    if (!sheet) throw new Error('시트를 찾을 수 없습니다: ' + SHEET_EXPENSE);
    if (row > sheet.getLastRow()) throw new Error('이미 삭제되었거나 존재하지 않는 행입니다.');

    sheet.getRange(row, 2, 1, 6).clearContent();
    SpreadsheetApp.flush();
    invalidateCache_();
    return getDashboardData(true);
  } finally {
    lock.releaseLock();
  }
}

function updateAccountBalance(rowIndex, newAmount) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const row = Number(rowIndex);
    if (!Number.isInteger(row) || row < 14 || row > 20) throw new Error('수정 가능한 계좌 행(14~20행)이 아닙니다.');
    const ss = getSpreadsheet_();
    const sheet = ss.getSheetByName(SHEET_ISA);
    if (!sheet) throw new Error('시트를 찾을 수 없습니다: ' + SHEET_ISA);

    const parsed = Math.round(toNum_(newAmount));
    const meta = sheet.getRange(row, 2, 1, 3).getValues()[0];
    const label = String(meta[0] || '');
    const note = String(meta[2] || '');
    const isDebt = note.indexOf('부채') !== -1 || label.indexOf('리볼빙') !== -1;

    const cell = sheet.getRange(row, 3);
    cell.setValue(isDebt ? -Math.abs(parsed) : parsed);
    cell.setNumberFormat('#,##0');

    SpreadsheetApp.flush();
    invalidateCache_();
    return getDashboardData(true);
  } finally {
    lock.releaseLock();
  }
}

function getOlderExpenses(targetMonth) {
  const ss = getSpreadsheet_();
  const tz = ss.getSpreadsheetTimeZone() || 'Asia/Seoul';
  const todayStr = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const cutoffDateStr = addDays_(todayStr, -(INITIAL_WINDOW_DAYS - 1));

  const expSheet = ss.getSheetByName(SHEET_EXPENSE);
  if (!expSheet) throw new Error('시트를 찾을 수 없습니다: ' + SHEET_EXPENSE);
  const expData = readAllExpenseRows_(expSheet, tz);

  const items = expData.entries.filter(function (it) {
    if (targetMonth) return it.month === targetMonth;
    return it.date && it.date < cutoffDateStr;
  }).sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return b.rowIndex - a.rowIndex;
  });

  return { cutoffDate: cutoffDateStr, targetMonth: targetMonth || null, items: items };
}

/* ==========================================================================
 * 5. Android Push / SMS Automatic Ingestion Webhook (MacroDroid / Tasker)
 * ========================================================================== */

function extractNotifBalance_(text) {
  const m = String(text || '').match(/(?:잔액|현재잔액|계좌잔액|거래후잔액)\s*[:：]?\s*(\d{1,3}(?:,\d{3})+|\d{3,10})\s*원?/i);
  if (!m) return null;
  const val = parseInt(m[1].replace(/[^\d]/g, ''), 10);
  return isFinite(val) ? val : null;
}

function extractNotifAmount_(text) {
  const cleaned = String(text || '')
    .replace(/(?:누적|잔액|현재잔액|계좌잔액|거래후잔액|가능한도|이용한도|잔여한도|포인트|마일리지|캐시백예정)\s*[:：]?\s*-?\d[\d,]*(?:\.\d+)?\s*(?:원|P|점)?/gi, ' ')
    .replace(/\d{1,2}:\d{2}(?::\d{2})?/g, ' ')
    .replace(/\d{4}[-./]\d{1,2}[-./]\d{1,2}/g, ' ')
    .replace(/\d{3,4}-\*{2,4}-\*{2,4}-\d{3,4}/g, ' ')
    .replace(/\b(?:4318|3278)\b/g, ' ');

  let m = cleaned.match(/-?\d{1,3}(?:,\d{3})+\s*원|-?\d{3,9}\s*원/);
  if (m) {
    const val = parseInt(m[0].replace(/[^\d]/g, ''), 10);
    if (val > 0) return { amount: val, raw: m[0] };
  }
  m = cleaned.match(/-?\d{1,3}(?:,\d{3})+/);
  if (m) {
    const val = parseInt(m[0].replace(/[^\d]/g, ''), 10);
    if (val > 0) return { amount: val, raw: m[0] };
  }
  return { amount: 0, raw: '' };
}

function extractNotifDate_(text, todayStr) {
  const s = String(text || '');
  const baseYear = Number(todayStr.slice(0, 4));
  const baseMonth = Number(todayStr.slice(5, 7));

  let m = s.match(/(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*일?/);
  if (m) {
    return { date: m[1] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[3]).padStart(2, '0'), matched: m[0] };
  }
  m = s.match(/(?:^|[\s(\[])(\d{1,2})[/.](\d{1,2})(?=[\s)\]]|$)/);
  if (m) {
    const mo = Number(m[1]), da = Number(m[2]);
    if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
      const yr = (mo > baseMonth + 1) ? baseYear - 1 : baseYear;
      return { date: yr + '-' + String(mo).padStart(2, '0') + '-' + String(da).padStart(2, '0'), matched: m[0] };
    }
  }
  return { date: todayStr, matched: '' };
}

function detectNotifPayment_(combined, appName) {
  const s = (String(appName || '') + ' ' + String(combined || '')).toLowerCase();
  if (/현대|hyundai|4318/.test(s)) return '현대카드 4318';
  if (/삼성카드|삼성\s*3278|samsungcard|3278/.test(s)) return '삼성카드 3278';
  if (/k-?패스|케이패스|우리카드/.test(s)) return '우리은행 K-패스';
  if (/체크|생활비|토스뱅크|카카오뱅크|케이뱅크|신한체크|국민체크|우리체크/.test(s)) return '체크/생활비';
  if (/자동이체|계좌이체|오픈뱅킹|이체|입금|출금|송금|우리은행|우리won|신한sol|kb스타|농협|하나은행|기업은행|cma/.test(s)) {
    return /체크/.test(s) ? '체크/생활비' : '계좌이체';
  }
  return '체크/생활비';
}

function detectNotifCategory_(combined, paymentMethod, settings) {
  const s = String(combined || '').toLowerCase();

  if (/(리볼빙|카드대금|즉시결제|중도\s*상환|부채\s*상환|대출\s*상환)/.test(s)) {
    return { recordType: 'saving', category: '부채 상환' };
  }
  if (/(cma|비상금|적금|청약|저축|isa\s*이체|예금)/.test(s)) {
    return { recordType: 'saving', category: '비상금/저축' };
  }
  if (/(급여|월급|상여|보너스|환급|배당|이자입금|캐시백|입금(?!.*출금))/.test(s) && !/(자동이체|결제|승인|출금)/.test(s)) {
    return { recordType: 'income', category: '소득' };
  }

  // 사용자 설정의 카드 자동납부 키워드 동적 매칭
  const hyundaiAuto = (settings && settings.hyundaiAutopay) || [];
  if (hyundaiAuto.some(function (a) { return (a.keywords || []).some(function (kw) { return kw && s.indexOf(String(kw).toLowerCase()) !== -1; }); })) {
    return { recordType: 'expense', category: '고정비(현대카드 4318)' };
  }
  const samsungAuto = (settings && settings.samsungAutopay) || [];
  if (samsungAuto.some(function (a) { return (a.keywords || []).some(function (kw) { return kw && s.indexOf(String(kw).toLowerCase()) !== -1; }); })) {
    return { recordType: 'expense', category: '고정비(삼성카드 3278)' };
  }

  if (/(월세|관리비|전기세|가스비|수도세|인터넷|넷플릭스|유튜브\s*프리미엄|스포티파이|보험료)/.test(s)) {
    if (paymentMethod === '현대카드 4318') return { recordType: 'expense', category: '고정비(현대카드 4318)' };
    if (paymentMethod === '삼성카드 3278') return { recordType: 'expense', category: '고정비(삼성카드 3278)' };
    return { recordType: 'expense', category: '고정비(자동이체)' };
  }
  return { recordType: 'expense', category: '변동 생활비' };
}

function cleanNotifMerchant_(text, matchedDate, matchedAmtRaw) {
  let s = String(text || '')
    .replace(/\[Web발신\]|\(광고\)|\[국제발신\]/gi, ' ')
    .replace(/(?:누적|잔액|현재잔액|계좌잔액|거래후잔액|가능한도|이용한도|포인트)\s*[:：]?\s*-?\d[\d,]*\s*(?:원|P)?/gi, ' ')
    .replace(/\d{1,2}:\d{2}(?::\d{2})?/g, ' ')
    .replace(/\d{4}[-./년]\s*\d{1,2}[-./월]\s*\d{1,2}일?/g, ' ')
    .replace(/(?:^|\s)\d{1,2}[/.]\d{1,2}(?=\s|$)/g, ' ')
    .replace(/\d{2,4}\*+\d{2,4}|\*{2,}/g, ' ')
    .replace(/(?:현대카드|삼성카드|신한카드|국민카드|KB국민|우리카드|하나카드|롯데카드|농협카드|NH농협|비씨카드|BC카드|카카오뱅크|토스뱅크|케이뱅크|기업은행|IBK|하나은행|우리은행|우리WON뱅킹|신한은행|신한SOL|국민은행|삼성페이|삼성월렛|네이버페이|카카오페이)\s*\d*/gi, ' ')
    .replace(/\b(?:4318|3278)\b/g, ' ')
    .replace(/(?:체크카드|신용카드|법인카드|승인알림|결제알림|입출금알림|알림|승인|결제|일시불|할부\d*개월|\d+개월|사용|출금|입금|자동이체|체크|본인|님|완료|안내)/gi, ' ')
    .replace(/[가-힣]\*[가-힣]?/g, ' ');

  if (matchedDate) s = s.replace(matchedDate, ' ');
  if (matchedAmtRaw) s = s.replace(matchedAmtRaw, ' ');

  s = s
    .replace(/(?:^|\s)-?\d[\d,]*(?:원)?(?=\s|$)/g, ' ')
    .replace(/[|,\t()\[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return s.slice(0, 36) || '알림 자동기록';
}

function matchAccountRowForNotification_(ss, combinedText, paymentMethod, category) {
  const isaSheet = ss.getSheetByName(SHEET_ISA);
  if (!isaSheet) return null;
  const rows = isaSheet.getRange(14, 2, 7, 3).getValues(); // B14:D20
  const accounts = [];
  for (let i = 0; i < rows.length; i++) {
    const name = String(rows[i][0] || '').trim();
    if (!name) continue;
    const val = toNum_(rows[i][1]);
    const note = String(rows[i][2] || '');
    const isDebt = note.indexOf('부채') !== -1 || name.indexOf('리볼빙') !== -1 || val < 0;
    accounts.push({ rowIndex: 14 + i, name: name, lower: name.toLowerCase(), isDebt: isDebt });
  }
  if (!accounts.length) return null;

  const s = String(combinedText || '').toLowerCase();
  const recType = classifyRecordType_(category);

  // 1) 리볼빙 / 부채 상환 -> 부채 계좌 매칭
  if (category.indexOf('상환') !== -1 || /리볼빙/.test(s)) {
    const debtAcc = accounts.find(function (a) { return a.isDebt; });
    if (debtAcc) return debtAcc;
  }

  // 2) 신용카드 일반 결제는 현금 계좌 잔액에서 차감하지 않음
  const pmClass = classifyPayment_(paymentMethod, category);
  if (pmClass.isHyundai || pmClass.isSamsung) return null;

  // 3) CMA / 비상금 키워드 우선 매칭
  if (/cma|비상금/.test(s)) {
    const cmaAcc = accounts.find(function (a) { return !a.isDebt && (a.lower.indexOf('cma') !== -1 || a.lower.indexOf('비상금') !== -1); });
    if (cmaAcc) return cmaAcc;
  }

  // 4) 알림 텍스트에 은행명/계좌명 토큰이 직접 등장하는 계좌 매칭
  const bankHints = ['우리', '토스', '카카오', '신한', '국민', '농협', '하나', '케이뱅크', '기업', '생활비', '체크', '급여', '입출금'];
  for (let h = 0; h < bankHints.length; h++) {
    const hint = bankHints[h];
    if (s.indexOf(hint) !== -1) {
      const matched = accounts.find(function (a) { return !a.isDebt && a.lower.indexOf(hint) !== -1; });
      if (matched) return matched;
    }
  }

  // 5) 체크/생활비 지출이면 생활비/체크 계좌 자동 매칭
  if (pmClass.isDebitOrCash && recType === 'expense') {
    const livingAcc = accounts.find(function (a) {
      return !a.isDebt && (a.lower.indexOf('생활비') !== -1 || a.lower.indexOf('체크') !== -1 || a.lower.indexOf('입출금') !== -1);
    });
    if (livingAcc) return livingAcc;
  }

  return null;
}

/**
 * 안드로이드 MacroDroid / Tasker 알림 자동 기록 엔드포인트
 * payload: { app, title, text, autoSyncBalance?: boolean, dryRun?: boolean }
 */
function ingestNotification(payload) {
  const p = payload || {};
  const appName = String(p.app || '').trim();
  const title = String(p.title || '').trim();
  const text = String(p.text || '').trim();
  const autoSyncBalance = p.autoSyncBalance !== false;
  const dryRun = !!p.dryRun;

  const combined = [title, text].filter(Boolean).join(' ').trim();
  if (!combined) {
    return { saved: false, skipped: true, reason: '알림 내용이 비어 있습니다.' };
  }

  // 1) 광고/인증/오류/취소 알림 필터링
  if (/(인증번호|본인인증|otp|로그인\s*알림|비밀번호|보안코드|\(광고\)|이벤트|쿠폰|출석체크|혜택\s*안내|청구서\s*도착|결제\s*예정\s*금액|납부\s*예정)/.test(combined)) {
    return { saved: false, skipped: true, reason: '비거래 알림(광고·인증·안내) 자동 제외' };
  }
  if (/(승인\s*취소|결제\s*취소|승인\s*거절|결제\s*거절|잔액\s*부족|한도\s*초과|환불\s*완료)/.test(combined)) {
    return { saved: false, skipped: true, reason: '취소·거절 알림(안전상 자동 제외)' };
  }

  // 2) 거래 금액 및 잔액 추출
  const amtInfo = extractNotifAmount_(combined);
  if (amtInfo.amount <= 0) {
    return { saved: false, skipped: true, reason: '유효한 거래 금액을 찾지 못했습니다.' };
  }
  const explicitBalance = extractNotifBalance_(combined);

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = getSpreadsheet_();
    const tz = ss.getSpreadsheetTimeZone() || 'Asia/Seoul';
    const todayStr = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
    const settings = getSettings_();

    const dateInfo = extractNotifDate_(combined, todayStr);
    const paymentMethod = detectNotifPayment_(combined, appName);
    const item = cleanNotifMerchant_(combined, dateInfo.matched, amtInfo.raw);
    const catInfo = detectNotifCategory_(appName + ' ' + combined + ' ' + item, paymentMethod, settings);
    const finalPayment = (catInfo.recordType === 'income' || catInfo.recordType === 'saving') && paymentMethod === '체크/생활비'
      ? '계좌이체'
      : paymentMethod;
    const memo = appName ? ('안드로이드 자동(' + appName.slice(0, 14) + ')') : '안드로이드 자동기록';

    const matchedAccount = autoSyncBalance
      ? matchAccountRowForNotification_(ss, appName + ' ' + combined, finalPayment, catInfo.category)
      : null;

    const previewRecord = {
      date: dateInfo.date,
      category: catInfo.category,
      recordType: catInfo.recordType,
      item: item,
      amount: amtInfo.amount,
      paymentMethod: finalPayment,
      memo: memo,
      accountSync: matchedAccount ? {
        rowIndex: matchedAccount.rowIndex,
        accountName: matchedAccount.name,
        mode: (explicitBalance !== null && !matchedAccount.isDebt) ? 'exact_balance' : 'delta',
        exactBalance: (explicitBalance !== null && !matchedAccount.isDebt) ? explicitBalance : null
      } : null
    };

    if (dryRun) {
      return { saved: false, dryRun: true, parsed: previewRecord };
    }

    // 3) 중복 알림 차단 (문자 + 카드 앱 푸시 동시 수신 방지: 10분 캐시 + 시트 당일 검사)
    const cache = CacheService.getScriptCache();
    const dedupeKey = 'notif_dup_' + dateInfo.date + '_' + amtInfo.amount + '_' + finalPayment.slice(0, 4);
    if (cache.get(dedupeKey)) {
      return { saved: false, skipped: true, reason: '중복 알림 자동 차단 (최근 10분 내 동일 결제)', parsed: previewRecord };
    }

    const expSheet = ss.getSheetByName(SHEET_EXPENSE);
    if (!expSheet) throw new Error('시트를 찾을 수 없습니다: ' + SHEET_EXPENSE);
    const expData = readAllExpenseRows_(expSheet, tz);
    const isSheetDup = expData.entries.some(function (ex) {
      return ex.date === dateInfo.date &&
        Math.round(Math.abs(ex.amount)) === amtInfo.amount &&
        (ex.paymentMethod === finalPayment || ex.item === item);
    });
    if (isSheetDup) {
      return { saved: false, skipped: true, reason: '시트에 동일 날짜·금액 기록이 이미 존재함', parsed: previewRecord };
    }

    // 4) 거래 기록 저장
    const targetRow = findEmptyExpenseRows_(expSheet, 1)[0];
    const dateObj = parseCleanDateObj_(dateInfo.date, tz);
    expSheet.getRange(targetRow, 2, 1, 6).setValues([[dateObj, catInfo.category, item, amtInfo.amount, memo, finalPayment]]);
    expSheet.getRange(targetRow, 2).setNumberFormat('yyyy-MM-dd');
    expSheet.getRange(targetRow, 5).setNumberFormat('#,##0');

    // 5) 계좌 잔액 자동 반영 (알림에 '잔액'이 있으면 정확한 잔액으로 덮어쓰기, 없으면 증감 반영)
    if (matchedAccount) {
      const isaSheet = ss.getSheetByName(SHEET_ISA);
      if (isaSheet) {
        if (explicitBalance !== null && !matchedAccount.isDebt) {
          const cell = isaSheet.getRange(matchedAccount.rowIndex, 3);
          cell.setValue(Math.round(explicitBalance));
          cell.setNumberFormat('#,##0');
        } else {
          applyAccountSyncDelta_(ss, matchedAccount.rowIndex, catInfo.category, amtInfo.amount);
        }
      }
    }

    cache.put(dedupeKey, '1', 600);
    SpreadsheetApp.flush();
    invalidateCache_();

    return {
      saved: true,
      rowIndex: targetRow,
      parsed: previewRecord
    };
  } finally {
    lock.releaseLock();
  }
}
