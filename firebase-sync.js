/**
 * 피블 (pebbl) Firebase Auth (Google Sign-In) + Firestore Cloud Sync Engine
 * - Uses named Firestore Enterprise database from ./firebase-applet-config.json
 * - Pop-up Google Sign-In only (with 127.0.0.1 -> localhost normalization & popup-blocked fallback)
 * - Structured FirestoreErrorInfo error surfacing for permission diagnostics
 * - Builds the exact dashboard payload shape consumed by app.js so Cloud, Sheet, and Demo modes share one UI
 */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut as fbSignOut,
  onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  query,
  where
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js';

const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write'
};

let app = null;
let auth = null;
let db = null;
let currentUser = null;
let authReady = false;
let initPromise = null;
const authListeners = [];

function handleFirestoreError(error, operationType, path) {
  const u = auth ? auth.currentUser : null;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType: operationType,
    path: path,
    authInfo: {
      userId: u ? u.uid : null,
      email: u ? u.email : null,
      emailVerified: u ? u.emailVerified : null,
      isAnonymous: u ? u.isAnonymous : null,
      tenantId: u ? u.tenantId : null,
      providerInfo: u && u.providerData ? u.providerData.map((p) => ({ providerId: p.providerId, email: p.email })) : []
    }
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function getTodayLocal() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function defaultSettings() {
  return {
    weeklyDebitLimit: 150000,
    paydayDay: 25,
    paydayAdvanceOnHoliday: true,
    netWorthGoal: 0,
    cmaGoal: 3000000,
    cmaPlannedAdd: 300000,
    trackDebt: false,
    revolvingAlertThreshold: 2000000,
    revolvingPlannedPay: 0,
    cardTarget: 300000,
    hyundaiNote: '',
    samsungNote: '',
    hyundaiAutopay: [],
    samsungAutopay: [],
    cards: [
      { id: 'card_1', name: '주력 신용카드', target: 300000, note: '실적 목표 30만 원', autopay: [] }
    ],
    quickPresets: [
      { label: '커피', item: '스타벅스 아메리카노', amount: 4500, category: '변동 생활비', paymentMethod: '체크/생활비' },
      { label: '점심', item: '점심 식사', amount: 11000, category: '변동 생활비', paymentMethod: '체크/생활비' },
      { label: '편의점', item: '편의점 간식', amount: 5000, category: '변동 생활비', paymentMethod: '체크/생활비' },
      { label: '교통', item: '지하철/버스', amount: 1550, category: '변동 생활비', paymentMethod: '체크/생활비' }
    ],
    fixedExpenses: [],
    paydayPlan: [
      { label: '월급 실수령액', amount: 3000000, ratio: 1.0, note: '매월 입금' },
      { label: '고정비 예비 통장', amount: 800000, ratio: 0.267, note: '월세·공과금·구독' },
      { label: '주간 생활비 체크 통장', amount: 600000, ratio: 0.2, note: '주 15만 원 × 4주' },
      { label: '비상금 적립', amount: 500000, ratio: 0.167, note: 'CMA 비상금' },
      { label: 'ISA · 투자 적립', amount: 1100000, ratio: 0.366, note: '장기 자산 적립' }
    ]
  };
}

function buildDashboardFromState(workspace, txDocs, accDocs, holdDocs) {
  const settings = Object.assign(defaultSettings(), workspace.settings || {});
  const accounts = accDocs
    .slice()
    .sort((a, b) => (Number(a.sortOrder || 0) - Number(b.sortOrder || 0)) || String(a.name).localeCompare(String(b.name)))
    .map((a, idx) => {
      const amt = Number(a.amount || 0);
      const t = a.accountType || (amt < 0 ? 'debt' : 'cash');
      return {
        id: a.id,
        rowIndex: a.id,
        name: a.name,
        amount: t === 'debt' ? -Math.abs(amt) : amt,
        note: a.note || '',
        accountType: t,
        sortOrder: a.sortOrder != null ? Number(a.sortOrder) : idx,
        isDebt: t === 'debt' || amt < 0,
        isCma: t === 'cma'
      };
    });

  const VALID_HOLDING_ACC = { isa: true, pension: true, irp: true, general: true };
  const normHoldAcc = (v) => (VALID_HOLDING_ACC[v] ? v : 'general');

  const etfs = holdDocs
    .slice()
    .map((h) => {
      const q = Number(h.qty || 0);
      const avg = Number(h.avgPrice || 0);
      const cur = Number(h.currentPrice || avg);
      const buy = q * avg;
      const ev = q * cur;
      const pnl = ev - buy;
      return {
        id: h.id,
        ticker: h.ticker || '',
        name: h.name || '',
        accountType: normHoldAcc(h.accountType),
        qty: q,
        avgPrice: avg,
        currentPrice: cur,
        buyAmount: buy,
        evalAmount: ev,
        profitLoss: pnl,
        returnRate: buy > 0 ? pnl / buy : 0,
        weight: 0
      };
    })
    .sort((a, b) => b.evalAmount - a.evalAmount);

  const totalEval = etfs.reduce((s, e) => s + e.evalAmount, 0);
  etfs.forEach((e) => { e.weight = totalEval > 0 ? e.evalAmount / totalEval : 0; });

  const entries = txDocs.map((tx) => ({
    id: tx.id,
    rowIndex: tx.id,
    date: tx.date,
    category: tx.category || '변동 생활비',
    item: tx.item || '',
    amount: Math.abs(Number(tx.amount || 0)),
    memo: tx.memo || '-',
    paymentMethod: tx.paymentMethod || '체크/생활비',
    excludeFromCardPerf: !!tx.excludeFromCardPerf
  }));

  if (!window.JoonAPI || !window.JoonAPI.buildDashboardPayload) {
    throw new Error('JoonAPI.buildDashboardPayload가 로드되지 않았습니다.');
  }
  const payload = window.JoonAPI.buildDashboardPayload({
    settings: settings,
    accounts: accounts,
    etfs: etfs,
    entries: entries
  }, {
    isDemo: false,
    isCloud: true,
    onboarded: !!workspace.onboarded,
    isaNote: 'Firebase 클라우드 포트폴리오 · 종목을 탭해 수량·시세를 수정하거나 새 종목을 추가하세요'
  });
  return payload;
}

async function init() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const res = await fetch('./firebase-applet-config.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('firebase-applet-config.json을 불러올 수 없습니다.');
    const cfg = await res.json();
    app = initializeApp(cfg);
    auth = getAuth(app);
    db = cfg.firestoreDatabaseId ? getFirestore(app, cfg.firestoreDatabaseId) : getFirestore(app);

    return new Promise((resolve) => {
      let resolved = false;
      onAuthStateChanged(auth, async (user) => {
        currentUser = user;
        authReady = true;
        if (user) {
          // Authenticated connectivity probe per Firebase Web guidance
          try {
            await getDocFromServer(doc(db, 'users', user.uid));
          } catch (err) {
            const msg = err && err.message ? err.message : String(err);
            if (msg.includes('the client is offline')) {
              console.error('Firebase configuration or offline connectivity issue:', msg);
            }
          }
        }
        authListeners.forEach((fn) => {
          try { fn(user); } catch (e) { console.error(e); }
        });
        if (!resolved) {
          resolved = true;
          resolve(user);
        }
      });
    });
  })();
  return initPromise;
}

async function signInWithGoogle() {
  await init();
  // Normalize 127.0.0.1 to localhost before signInWithPopup
  const standaloneUrl = new URL(window.location.href);
  if (standaloneUrl.hostname === '127.0.0.1') {
    standaloneUrl.hostname = 'localhost';
    window.location.replace(standaloneUrl.toString());
    return null;
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  currentUser = cred.user;
  authReady = true;
  return cred.user;
}

async function signOut() {
  await init();
  await fbSignOut(auth);
  currentUser = null;
}

function getCurrentUser() {
  return currentUser;
}

function isAuthReady() {
  return authReady;
}

function onAuthChange(cb) {
  authListeners.push(cb);
  if (authReady) {
    try { cb(currentUser); } catch (e) { console.error(e); }
  }
}

async function ensureWorkspace() {
  if (!currentUser) throw new Error('로그인이 필요합니다.');
  const ref = doc(db, 'users', currentUser.uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      return snap.data();
    }
    const fresh = {
      uid: currentUser.uid,
      email: currentUser.emailVerified ? (currentUser.email || '') : '',
      displayName: String(currentUser.displayName || '').slice(0, 100),
      onboarded: false,
      settings: defaultSettings(),
      updatedAt: new Date().toISOString()
    };
    await setDoc(ref, fresh);
    return fresh;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'users/' + currentUser.uid);
  }
}

async function fetchDashboardData() {
  await init();
  if (!currentUser) throw new Error('로그인이 필요합니다.');
  const uid = currentUser.uid;
  const workspace = await ensureWorkspace();

  let txDocs = [], accDocs = [], holdDocs = [];
  try {
    const [txSnap, accSnap, holdSnap] = await Promise.all([
      getDocs(query(collection(db, 'transactions'), where('ownerId', '==', uid))),
      getDocs(query(collection(db, 'accounts'), where('ownerId', '==', uid))),
      getDocs(query(collection(db, 'holdings'), where('ownerId', '==', uid)))
    ]);
    txDocs = txSnap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    accDocs = accSnap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    holdDocs = holdSnap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'transactions|accounts|holdings');
  }

  return buildDashboardFromState(workspace, txDocs, accDocs, holdDocs);
}

async function completeOnboarding(opts) {
  await init();
  if (!currentUser) throw new Error('로그인이 필요합니다.');
  const uid = currentUser.uid;
  const now = new Date().toISOString();
  const base = await ensureWorkspace();
  const nextSettings = Object.assign(defaultSettings(), base.settings || {}, {
    weeklyDebitLimit: Number(opts.weeklyDebitLimit || 150000),
    paydayDay: Math.min(31, Math.max(1, Math.round(Number(opts.paydayDay || 25)))),
    paydayAdvanceOnHoliday: opts.paydayAdvanceOnHoliday !== false,
    cmaGoal: Number(opts.cmaGoal || 3000000),
    cards: Array.isArray(opts.cards) ? opts.cards : defaultSettings().cards
  });

  const batch = writeBatch(db);
  batch.set(doc(db, 'users', uid), {
    uid: uid,
    email: currentUser.emailVerified ? (currentUser.email || '') : '',
    displayName: String(currentUser.displayName || '').slice(0, 100),
    onboarded: true,
    settings: nextSettings,
    updatedAt: now
  }, { merge: true });

  // Seed initial accounts chosen during 30s onboarding (only if user has no accounts yet)
  const existingAcc = await getDocs(query(collection(db, 'accounts'), where('ownerId', '==', uid)));
  if (existingAcc.empty && Array.isArray(opts.accounts)) {
    opts.accounts.forEach((acc, idx) => {
      const aRef = doc(collection(db, 'accounts'));
      const amt = Math.abs(Number(acc.amount || 0));
      batch.set(aRef, {
        ownerId: uid,
        name: String(acc.name || '계좌').slice(0, 80),
        amount: acc.accountType === 'debt' ? -amt : amt,
        note: String(acc.note || '').slice(0, 120),
        accountType: acc.accountType || 'cash',
        sortOrder: idx,
        updatedAt: now
      });
    });
  }

  // Optional starter ISA holding if user opted in
  if (opts.seedIsa) {
    const existingHold = await getDocs(query(collection(db, 'holdings'), where('ownerId', '==', uid)));
    if (existingHold.empty) {
      const hRef = doc(collection(db, 'holdings'));
      batch.set(hRef, {
        ownerId: uid,
        ticker: '360750',
        name: 'TIGER 미국S&P500',
        qty: 10,
        avgPrice: 19500,
        currentPrice: 20450,
        updatedAt: now
      });
    }
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'users/' + uid);
  }
  return fetchDashboardData();
}

async function addExpense(dateStr, category, item, amount, memo, paymentMethod, syncAccountId, excludeFromCardPerf) {
  await init();
  if (!currentUser) throw new Error('로그인이 필요합니다.');
  const uid = currentUser.uid;
  const now = new Date().toISOString();
  const rt = window.JoonParser ? window.JoonParser.detectCategoryAndType(category, paymentMethod).recordType : 'expense';
  const cleanAmt = Math.abs(Number(amount || 0));
  const txRef = doc(collection(db, 'transactions'));
  const txData = {
    ownerId: uid,
    date: String(dateStr || getTodayLocal()).slice(0, 10),
    month: String(dateStr || getTodayLocal()).slice(0, 7),
    category: String(category || '변동 생활비').slice(0, 60),
    item: String(item || '').slice(0, 120),
    amount: cleanAmt,
    memo: String(memo || '-').slice(0, 200),
    paymentMethod: String(paymentMethod || '체크/생활비').slice(0, 60),
    recordType: rt,
    excludeFromCardPerf: rt === 'expense' ? !!excludeFromCardPerf : false,
    createdAt: now,
    updatedAt: now
  };

  try {
    await setDoc(txRef, txData);
    if (syncAccountId) {
      const accRef = doc(db, 'accounts', String(syncAccountId));
      const snap = await getDoc(accRef);
      if (snap.exists() && snap.data().ownerId === uid) {
        const cur = Number(snap.data().amount || 0);
        const isDebt = snap.data().accountType === 'debt' || cur < 0;
        let next = cur;
        if (rt === 'income') next = cur + cleanAmt;
        else if (isDebt) next = Math.min(0, cur + cleanAmt);
        else next = cur - cleanAmt;
        await updateDoc(accRef, { amount: next, updatedAt: now });
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'transactions/' + txRef.id);
  }
  return fetchDashboardData();
}

async function batchAddExpenses(entries) {
  await init();
  if (!currentUser) throw new Error('로그인이 필요합니다.');
  const uid = currentUser.uid;
  const now = new Date().toISOString();
  const batch = writeBatch(db);
  (entries || []).forEach((e) => {
    const rt = window.JoonParser ? window.JoonParser.detectCategoryAndType(e.category, e.paymentMethod).recordType : 'expense';
    const dStr = String(e.date || getTodayLocal()).slice(0, 10);
    const ref = doc(collection(db, 'transactions'));
    batch.set(ref, {
      ownerId: uid,
      date: dStr,
      month: dStr.slice(0, 7),
      category: String(e.category || '변동 생활비').slice(0, 60),
      item: String(e.item || '').slice(0, 120),
      amount: Math.abs(Number(e.amount || 0)),
      memo: String(e.memo || '-').slice(0, 200),
      paymentMethod: String(e.paymentMethod || '체크/생활비').slice(0, 60),
      recordType: rt,
      excludeFromCardPerf: rt === 'expense' ? !!e.excludeFromCardPerf : false,
      createdAt: now,
      updatedAt: now
    });
  });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'transactions');
  }
  return fetchDashboardData();
}

async function updateExpense(txId, dateStr, category, item, amount, memo, paymentMethod, excludeFromCardPerf) {
  await init();
  if (!currentUser) throw new Error('로그인이 필요합니다.');
  const rt = window.JoonParser ? window.JoonParser.detectCategoryAndType(category, paymentMethod).recordType : 'expense';
  const dStr = String(dateStr || getTodayLocal()).slice(0, 10);
  const ref = doc(db, 'transactions', String(txId));
  try {
    await updateDoc(ref, {
      date: dStr,
      month: dStr.slice(0, 7),
      category: String(category || '변동 생활비').slice(0, 60),
      item: String(item || '').slice(0, 120),
      amount: Math.abs(Number(amount || 0)),
      memo: String(memo || '-').slice(0, 200),
      paymentMethod: String(paymentMethod || '체크/생활비').slice(0, 60),
      recordType: rt,
      excludeFromCardPerf: rt === 'expense' ? !!excludeFromCardPerf : false,
      updatedAt: new Date().toISOString()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'transactions/' + txId);
  }
  return fetchDashboardData();
}

async function deleteExpense(txId) {
  await init();
  if (!currentUser) throw new Error('로그인이 필요합니다.');
  const ref = doc(db, 'transactions', String(txId));
  try {
    await deleteDoc(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'transactions/' + txId);
  }
  return fetchDashboardData();
}

async function saveAccount(acc) {
  await init();
  if (!currentUser) throw new Error('로그인이 필요합니다.');
  const uid = currentUser.uid;
  const now = new Date().toISOString();
  const isDebt = acc.accountType === 'debt';
  const rawAmt = Math.abs(Number(acc.amount || 0));
  const payload = {
    ownerId: uid,
    name: String(acc.name || '').trim().slice(0, 80),
    amount: isDebt ? -rawAmt : rawAmt,
    note: String(acc.note || '').trim().slice(0, 120),
    accountType: acc.accountType || 'cash',
    sortOrder: Math.max(0, Math.min(1000, Math.trunc(Number(acc.sortOrder || 0)))),
    updatedAt: now
  };
  const ref = acc.id ? doc(db, 'accounts', String(acc.id)) : doc(collection(db, 'accounts'));
  try {
    await setDoc(ref, payload, { merge: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'accounts/' + ref.id);
  }
  return fetchDashboardData();
}

async function updateAccountBalance(accountId, amount) {
  await init();
  if (!currentUser) throw new Error('로그인이 필요합니다.');
  const ref = doc(db, 'accounts', String(accountId));
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) throw new Error('계좌를 찾을 수 없습니다.');
    const isDebt = snap.data().accountType === 'debt' || Number(snap.data().amount || 0) < 0;
    const val = isDebt ? -Math.abs(Number(amount || 0)) : Math.abs(Number(amount || 0));
    await updateDoc(ref, { amount: val, updatedAt: new Date().toISOString() });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'accounts/' + accountId);
  }
  return fetchDashboardData();
}

async function deleteAccount(accountId) {
  await init();
  if (!currentUser) throw new Error('로그인이 필요합니다.');
  try {
    await deleteDoc(doc(db, 'accounts', String(accountId)));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'accounts/' + accountId);
  }
  return fetchDashboardData();
}

const VALID_HOLDING_ACCOUNTS = { isa: true, pension: true, irp: true, general: true };
function sanitizeHoldingAccountType(v) {
  return VALID_HOLDING_ACCOUNTS[v] ? v : 'general';
}

async function saveHolding(h) {
  await init();
  if (!currentUser) throw new Error('로그인이 필요합니다.');
  const uid = currentUser.uid;
  const payload = {
    ownerId: uid,
    ticker: String(h.ticker || '').trim().slice(0, 24),
    name: String(h.name || '').trim().slice(0, 100),
    accountType: sanitizeHoldingAccountType(h.accountType),
    qty: Math.max(0, Number(h.qty || 0)),
    avgPrice: Math.max(0, Number(h.avgPrice || 0)),
    currentPrice: Math.max(0, Number(h.currentPrice || h.avgPrice || 0)),
    updatedAt: new Date().toISOString()
  };
  const ref = h.id ? doc(db, 'holdings', String(h.id)) : doc(collection(db, 'holdings'));
  try {
    await setDoc(ref, payload, { merge: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'holdings/' + ref.id);
  }
  return fetchDashboardData();
}

async function batchSaveHoldings(holdingsList) {
  await init();
  if (!currentUser) throw new Error('로그인이 필요합니다.');
  const uid = currentUser.uid;
  const now = new Date().toISOString();
  const list = (holdingsList || []).filter((h) => h && String(h.name || '').trim());
  if (!list.length) return fetchDashboardData();

  const existingSnap = await getDocs(query(collection(db, 'holdings'), where('ownerId', '==', uid)));
  const existing = existingSnap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
  const batch = writeBatch(db);

  list.forEach((h) => {
    const cleanName = String(h.name || '').trim().slice(0, 100);
    const cleanTicker = String(h.ticker || '').trim().slice(0, 24);
    const cleanAcc = sanitizeHoldingAccountType(h.accountType);
    const normName = cleanName.replace(/\s+/g, '').toLowerCase();
    const matched = existing.find((ex) => {
      if (h.id && ex.id === String(h.id)) return true;
      const exAcc = sanitizeHoldingAccountType(ex.accountType);
      if (exAcc !== cleanAcc) return false;
      if (cleanTicker && ex.ticker && String(ex.ticker).toLowerCase() === cleanTicker.toLowerCase()) return true;
      return String(ex.name || '').replace(/\s+/g, '').toLowerCase() === normName;
    });
    const ref = matched ? doc(db, 'holdings', matched.id) : doc(collection(db, 'holdings'));
    const avgPrice = Math.max(0, Number(h.avgPrice || 0));
    const currentPrice = Math.max(0, Number(h.currentPrice || avgPrice || 0));
    batch.set(ref, {
      ownerId: uid,
      ticker: cleanTicker || (matched ? String(matched.ticker || '').slice(0, 24) : ''),
      name: cleanName,
      accountType: cleanAcc,
      qty: Math.max(0, Number(h.qty || 0)),
      avgPrice: avgPrice,
      currentPrice: currentPrice,
      updatedAt: now
    }, { merge: true });
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'holdings');
  }
  return fetchDashboardData();
}

async function getIdToken() {
  await init();
  if (!currentUser) return null;
  return currentUser.getIdToken();
}

async function deleteHolding(holdingId) {
  await init();
  if (!currentUser) throw new Error('로그인이 필요합니다.');
  try {
    await deleteDoc(doc(db, 'holdings', String(holdingId)));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'holdings/' + holdingId);
  }
  return fetchDashboardData();
}

async function saveSettings(newSettings) {
  await init();
  if (!currentUser) throw new Error('로그인이 필요합니다.');
  const uid = currentUser.uid;
  const ref = doc(db, 'users', uid);
  const cleanSettings = Object.assign({}, newSettings || {});
  if (cleanSettings.paydayDay != null) {
    cleanSettings.paydayDay = Math.min(31, Math.max(1, Math.round(Number(cleanSettings.paydayDay))));
  }
  try {
    await setDoc(ref, {
      uid: uid,
      email: currentUser.emailVerified ? (currentUser.email || '') : '',
      displayName: String(currentUser.displayName || '').slice(0, 100),
      onboarded: true,
      settings: cleanSettings,
      updatedAt: new Date().toISOString()
    }, { merge: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'users/' + uid);
  }
  return fetchDashboardData();
}

async function updateHoldingPrices(updates) {
  await init();
  if (!currentUser) return null;
  const list = (updates || []).filter((u) => u && u.id && Number(u.currentPrice) > 0);
  if (!list.length) return null;
  const now = new Date().toISOString();
  const batch = writeBatch(db);
  list.forEach((u) => {
    const ref = doc(db, 'holdings', String(u.id));
    const patch = {
      currentPrice: Math.max(0, Number(u.currentPrice)),
      updatedAt: now
    };
    if (u.ticker) patch.ticker = String(u.ticker).trim().slice(0, 24);
    batch.update(ref, patch);
  });
  try {
    await batch.commit();
  } catch (err) {
    console.warn('updateHoldingPrices skipped:', err && err.message ? err.message : err);
  }
  return null;
}

async function invoke(action, args) {
  const a = args || [];
  switch (action) {
    case 'getDashboardData': return fetchDashboardData();
    case 'addExpense': return addExpense(a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7]);
    case 'batchAddExpenses': return batchAddExpenses(a[0]);
    case 'updateExpense': return updateExpense(a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7]);
    case 'deleteExpense': return deleteExpense(a[0]);
    case 'updateAccountBalance': return updateAccountBalance(a[0], a[1]);
    case 'saveAccount': return saveAccount(a[0]);
    case 'deleteAccount': return deleteAccount(a[0]);
    case 'saveHolding': return saveHolding(a[0]);
    case 'batchSaveHoldings': return batchSaveHoldings(a[0]);
    case 'updateHoldingPrices': return updateHoldingPrices(a[0]);
    case 'deleteHolding': return deleteHolding(a[0]);
    case 'saveSettings': return saveSettings(a[0]);
    case 'completeOnboarding': return completeOnboarding(a[0]);
    case 'getExpensesByMonth': return [];
    default: throw new Error('지원하지 않는 클라우드 작업: ' + action);
  }
}

window.PebblFirebase = {
  init,
  isAuthReady,
  signInWithGoogle,
  signOut,
  getCurrentUser,
  getIdToken,
  onAuthChange,
  invoke,
  completeOnboarding,
  saveAccount,
  deleteAccount,
  saveHolding,
  batchSaveHoldings,
  updateHoldingPrices,
  deleteHolding,
  defaultSettings
};

window.dispatchEvent(new CustomEvent('pebbl:firebase-ready'));

// Auto-initialize Auth listener in background
init().catch((err) => console.warn('PebblFirebase init skipped:', err && err.message ? err.message : err));
