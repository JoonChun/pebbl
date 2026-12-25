/**
 * 피블 (pebbl) Smart Korean Parser
 * 1) parseNaturalLine(text, todayStr) -> 1줄 자연어 빠른 입력 ("어제 스타벅스 4.5천 카드")
 * 2) parseBulkSmsAndStatement(rawText, todayStr, existingItems) -> 문자·명세서 대량 복붙 자동 분석
 *    - 결제수단 자동 감지 (신용카드 / 체크카드 / 계좌이체 / 현금)
 *    - 수입(입금/급여/환급) & 저축(CMA/적금/상환) 자동 분류
 *    - 누적/잔액/한도/포인트 금액 오탐 차단
 *    - 취소·거절·환불 및 중복 내역 자동 감지 후 체크 해제
 */
(function (global) {
  'use strict';

  function pad2(n) { return String(n).padStart(2, '0'); }

  function addDaysStr(dateStr, delta) {
    const p = dateStr.split('-');
    const d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + delta);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function detectPaymentMethod(text) {
    const s = String(text || '').toLowerCase();
    if (/현대카드|현대/.test(s)) return '현대카드';
    if (/삼성카드|삼성/.test(s)) return '삼성카드';
    if (/신한카드/.test(s)) return '신한카드';
    if (/국민카드|kb카드/.test(s)) return 'KB국민카드';
    if (/우리카드/.test(s)) return '우리카드';
    if (/체크|생활비|토스뱅크|카카오뱅크|신한체크|국민체크|우리체크/.test(s)) return '체크/생활비';
    if (/신용카드|카드/.test(s)) return '신용카드 A';
    if (/현금/.test(s)) return '현금';
    if (/계좌이체|자동이체|오픈뱅킹|이체|입금|출금|송금/.test(s)) return '계좌이체';
    return '체크/생활비';
  }

  function detectCategoryAndType(text, paymentMethod) {
    const s = String(text || '').toLowerCase();

    // 소득/입금 판별
    if (/(급여|월급|상여|보너스|환급|배당|이자입금|캐시백|입금(?!.*출금))/.test(s) && !/(자동이체|결제|승인|출금)/.test(s)) {
      return { recordType: 'income', category: '소득' };
    }

    // 저축/상환 판별
    if (/(리볼빙|카드대금\s*상환|중도\s*상환|부채\s*상환|대출\s*상환)/.test(s)) {
      return { recordType: 'saving', category: '부채 상환' };
    }
    if (/(cma|비상금|적금|청약|저축|isa\s*이체|예금)/.test(s)) {
      return { recordType: 'saving', category: '비상금/저축' };
    }

    // 기부/헌금 판별
    if (/(기부|헌금|십일조|후원금?|성금)/.test(s)) {
      return { recordType: 'expense', category: '기부' };
    }

    // 고정비 카드/자동이체 매칭
    if (/(월세|관리비|전기세|가스비|수도세|인터넷|통신비|요금제|넷플릭스|유튜브\s*프리미엄|스포티파이|ott|구독|보험료)/.test(s)) {
      const pmLow = String(paymentMethod || '').toLowerCase();
      if (pmLow && pmLow.indexOf('카드') !== -1 && pmLow.indexOf('체크') === -1) {
        return { recordType: 'expense', category: '고정비(신용카드)' };
      }
      return { recordType: 'expense', category: '고정비(자동이체)' };
    }

    return { recordType: 'expense', category: '변동 생활비' };
  }

  /**
   * 한국어 금액 표현 파싱 ("1만2천", "4.5천", "3.2만", "12,500원", "8500")
   */
  function parseKoreanAmountToken(str) {
    const s = String(str || '').replace(/,/g, '').trim();
    // 예: 1만2천, 3만5천원, 2만500원
    let m = s.match(/^(\d+(?:\.\d+)?)\s*만(?:\s*(\d+(?:\.\d+)?)\s*천)?(?:\s*(\d+))?\s*원?$/);
    if (m) {
      let total = parseFloat(m[1]) * 10000;
      if (m[2]) total += parseFloat(m[2]) * 1000;
      if (m[3]) total += parseInt(m[3], 10);
      return Math.round(total);
    }
    // 예: 4.5천, 8천원
    m = s.match(/^(\d+(?:\.\d+)?)\s*천\s*원?$/);
    if (m) return Math.round(parseFloat(m[1]) * 1000);

    // 예: 12500원, 8500
    m = s.match(/^(\d{2,9})\s*원?$/);
    if (m) return parseInt(m[1], 10);

    return 0;
  }

  function extractDateFromText(text, todayStr) {
    const baseYear = Number((todayStr || '2026-12-22').slice(0, 4));
    const baseMonth = Number((todayStr || '2026-12-22').slice(5, 7));

    // YYYY-MM-DD / YYYY.MM.DD / YYYY/MM/DD / YYYY년 M월 D일
    let m = text.match(/(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*일?/);
    if (m) {
      return { date: m[1] + '-' + pad2(m[2]) + '-' + pad2(m[3]), matched: m[0] };
    }

    // M월 D일
    m = text.match(/(?:^|\s)(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
    if (m) {
      const mo = Number(m[1]), da = Number(m[2]);
      const yr = (mo > baseMonth + 1) ? baseYear - 1 : baseYear;
      return { date: yr + '-' + pad2(mo) + '-' + pad2(da), matched: m[0] };
    }

    // MM/DD or MM.DD (단, 시간 12:34와 구분)
    m = text.match(/(?:^|[\s(\[])(\d{1,2})[/.](\d{1,2})(?=[\s)\]]|$)/);
    if (m) {
      const mo = Number(m[1]), da = Number(m[2]);
      if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
        const yr = (mo > baseMonth + 1) ? baseYear - 1 : baseYear;
        return { date: yr + '-' + pad2(mo) + '-' + pad2(da), matched: m[0] };
      }
    }

    if (/그제|그저께/.test(text)) return { date: addDaysStr(todayStr, -2), matched: '그제' };
    if (/어제/.test(text)) return { date: addDaysStr(todayStr, -1), matched: '어제' };
    if (/오늘/.test(text)) return { date: todayStr, matched: '오늘' };

    return { date: todayStr, matched: '' };
  }

  /**
   * 1) 한 줄 자연어 빠른 입력 파서
   * 예: "어제 스타벅스 4.5천 카드" / "점심 식사 1만 체크" / "월급 300만"
   */
  function parseNaturalLine(input, todayStr) {
    const raw = String(input || '').trim();
    if (!raw) return null;

    const today = todayStr || new Date().toISOString().slice(0, 10);
    const dateRes = extractDateFromText(raw, today);
    let rest = raw;
    if (dateRes.matched) {
      rest = rest.replace(dateRes.matched, ' ');
    }

    // 결제수단 키워드 추출 및 항목명에서 제거
    let paymentMethod = '체크/생활비';
    const pmPatterns = [
      { re: /(?:현대카드|현대)/gi, pm: '현대카드' },
      { re: /(?:삼성카드|삼성)/gi, pm: '삼성카드' },
      { re: /(?:신한카드)/gi, pm: '신한카드' },
      { re: /(?:국민카드|kb카드)/gi, pm: 'KB국민카드' },
      { re: /(?:우리카드)/gi, pm: '우리카드' },
      { re: /(?:계좌이체|이체)/gi, pm: '계좌이체' },
      { re: /(?:현금)/gi, pm: '현금' },
      { re: /(?:체크카드|체크|생활비)/gi, pm: '체크/생활비' },
      { re: /(?:신용카드|카드)/gi, pm: '신용카드 A' }
    ];
    for (let i = 0; i < pmPatterns.length; i++) {
      if (pmPatterns[i].re.test(rest)) {
        paymentMethod = pmPatterns[i].pm;
        rest = rest.replace(pmPatterns[i].re, ' ');
        break;
      }
    }

    // 금액 추출 (한국어 단위 우선, 그다음 숫자)
    let amount = 0;
    const amtRegexes = [
      /(\d+(?:\.\d+)?\s*만(?:\s*\d+(?:\.\d+)?\s*천)?(?:\s*\d+)?\s*원?)/,
      /(\d+(?:\.\d+)?\s*천\s*원?)/,
      /(\d{1,3}(?:,\d{3})+\s*원?)/,
      /(?:^|\s)(\d{3,9}\s*원?)(?=\s|$)/
    ];
    for (let i = 0; i < amtRegexes.length; i++) {
      const m = rest.match(amtRegexes[i]);
      if (m) {
        const parsed = parseKoreanAmountToken(m[1]);
        if (parsed > 0) {
          amount = parsed;
          rest = rest.replace(m[0], ' ');
          break;
        }
      }
    }

    const item = rest.replace(/\s+/g, ' ').trim();
    const catInfo = detectCategoryAndType(raw, paymentMethod);
    if (catInfo.recordType === 'income' || catInfo.recordType === 'saving') {
      if (paymentMethod === '체크/생활비') paymentMethod = '계좌이체';
    }

    return {
      date: dateRes.date,
      item: item,
      amount: amount,
      category: catInfo.category,
      recordType: catInfo.recordType,
      paymentMethod: paymentMethod
    };
  }

  /**
   * 2) 은행·카드 문자 / 명세서 대량 복붙 파서
   */
  function splitSmsBlocks(rawText) {
    const normalized = String(rawText || '').replace(/\r\n/g, '\n').trim();
    if (!normalized) return [];

    // [Web발신]이 2회 이상 등장하면 블록 단위로 분리
    if ((normalized.match(/\[Web발신\]/gi) || []).length >= 2) {
      return normalized.split(/(?=\[Web발신\])/gi).map(function (s) { return s.trim(); }).filter(Boolean);
    }

    // 빈 줄로 구분된 멀티라인 SMS 블록 우선 분리
    if (/\n\s*\n/.test(normalized)) {
      const chunks = normalized.split(/\n\s*\n+/).map(function (s) { return s.trim(); }).filter(Boolean);
      const out = [];
      chunks.forEach(function (ch) {
        // 각 블록 안이 CSV/표 형태(여러 줄에 각각 금액 포함)면 줄 단위로 다시 분리
        const lines = ch.split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
        const amountLines = lines.filter(function (l) { return /\d{1,3}(?:,\d{3})+|\d{3,}\s*원/.test(l) && !/(누적|잔액|한도|포인트)/.test(l); });
        if (lines.length > 1 && amountLines.length === lines.length) {
          lines.forEach(function (l) { out.push(l); });
        } else {
          out.push(ch);
        }
      });
      return out;
    }

    // 단일 줄바꿈만 있는 경우: 각 줄에 금액이 있으면 줄별 1건, 아니면 전체를 1건으로 취급
    const lines = normalized.split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
    const linesWithAmt = lines.filter(function (l) { return /\d{1,3}(?:,\d{3})+|\d{3,}\s*원/.test(l) && !/(누적|잔액|한도|포인트)/.test(l); });
    if (lines.length > 1 && linesWithAmt.length <= 1) {
      return [normalized];
    }
    return lines;
  }

  function extractMainAmount(block) {
    // 누적/잔액/한도/포인트 뒤의 금액은 제거
    const cleaned = block
      .replace(/(?:누적|잔액|가능한도|이용한도|잔여한도|포인트|마일리지)\s*[:：]?\s*-?\d[\d,]*(?:\.\d+)?\s*(?:원|P|점)?/gi, ' ')
      .replace(/\d{1,2}:\d{2}(?::\d{2})?/g, ' ')
      .replace(/\d{4}[-./]\d{1,2}[-./]\d{1,2}/g, ' ')
      .replace(/\d{3,4}-\*{2,4}-\*{2,4}-\d{3,4}/g, ' ')
      .replace(/(?:카드|승인)\s*\d{4}\b/g, ' ');

    // 1순위: '원'이 붙은 금액
    const wonMatches = cleaned.match(/-?\d{1,3}(?:,\d{3})+\s*원|-?\d{3,8}\s*원/g);
    if (wonMatches && wonMatches.length) {
      const val = parseInt(wonMatches[0].replace(/[^\d]/g, ''), 10);
      if (val > 0) return { amount: val, raw: wonMatches[0] };
    }
    // 2순위: 콤마가 있는 숫자 (예: 12,500)
    const commaMatches = cleaned.match(/-?\d{1,3}(?:,\d{3})+/g);
    if (commaMatches && commaMatches.length) {
      const val = parseInt(commaMatches[0].replace(/[^\d]/g, ''), 10);
      if (val > 0) return { amount: val, raw: commaMatches[0] };
    }
    // 3순위: 탭/파이프/쉼표 CSV 컬럼의 순수 숫자
    const numMatches = cleaned.match(/(?:^|[\s,\t|])(\d{3,8})(?=[\s,\t|]|$)/);
    if (numMatches) {
      const val = parseInt(numMatches[1], 10);
      if (val > 0) return { amount: val, raw: numMatches[1] };
    }
    return { amount: 0, raw: '' };
  }

  function cleanMerchantName(block, matchedDate, matchedAmtRaw) {
    let s = String(block || '')
      .replace(/\[Web발신\]|\(광고\)|\[국제발신\]/gi, ' ')
      .replace(/(?:누적|잔액|가능한도|이용한도|포인트)\s*[:：]?\s*-?\d[\d,]*\s*(?:원|P)?/gi, ' ')
      .replace(/\d{1,2}:\d{2}(?::\d{2})?/g, ' ')
      .replace(/\d{4}[-./년]\s*\d{1,2}[-./월]\s*\d{1,2}일?/g, ' ')
      .replace(/(?:^|\s)\d{1,2}[/.]\d{1,2}(?=\s|$)/g, ' ')
      .replace(/\d{2,4}\*+\d{2,4}|\*{2,}/g, ' ')
      .replace(/(?:현대카드|삼성카드|신한카드|국민카드|KB국민|우리카드|하나카드|롯데카드|농협카드|NH농협|비씨카드|BC카드|카카오뱅크|토스뱅크|케이뱅크|기업은행|IBK|하나은행|우리은행|신한은행|국민은행)\s*\d*/gi, ' ')
      .replace(/(?:체크카드|신용카드|법인카드|승인취소|결제취소|승인거절|승인|결제|일시불|할부\d*개월|\d+개월|취소|거절|사용|출금|입금|자동이체|체크|본인|님)/gi, ' ')
      // 카드 소유자 이름 마스킹 패턴 (예: 홍*동, 김*수, 이길*)
      .replace(/[가-힣]\*[가-힣]?/g, ' ');

    if (matchedDate) s = s.replace(matchedDate, ' ');
    if (matchedAmtRaw) s = s.replace(matchedAmtRaw, ' ');

    // 남은 숫자-only 토큰 및 특수문자 정리
    s = s
      .replace(/(?:^|\s)-?\d[\d,]*(?:원)?(?=\s|$)/g, ' ')
      .replace(/[|,\t()\[\]]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    return s.slice(0, 36) || '가맹점 미상';
  }

  function parseBulkSmsAndStatement(rawText, todayStr, existingItems) {
    const today = todayStr || new Date().toISOString().slice(0, 10);
    const blocks = splitSmsBlocks(rawText);
    const existing = Array.isArray(existingItems) ? existingItems : [];
    const batchSeen = {};
    const results = [];

    blocks.forEach(function (block, idx) {
      const amtInfo = extractMainAmount(block);
      if (amtInfo.amount <= 0) return;

      const dateInfo = extractDateFromText(block, today);
      const paymentMethod = detectPaymentMethod(block);
      const item = cleanMerchantName(block, dateInfo.matched, amtInfo.raw);
      const catInfo = detectCategoryAndType(block + ' ' + item, paymentMethod);
      const finalPayment = (catInfo.recordType === 'income' || catInfo.recordType === 'saving') && paymentMethod === '체크/생활비'
        ? '계좌이체'
        : paymentMethod;

      const isCancel = /(취소|거절|한도\s*초과|잔액\s*부족|환불\s*완료)/.test(block);

      // 기존 시트 기록 & 현재 배치 내 중복 체크 (같은 날짜 + 같은 금액)
      const dupKey = dateInfo.date + '|' + amtInfo.amount;
      const isExistingDup = existing.some(function (ex) {
        return ex.date === dateInfo.date && Math.round(Math.abs(ex.amount)) === amtInfo.amount;
      });
      const isBatchDup = !!batchSeen[dupKey];
      batchSeen[dupKey] = true;

      let warning = '';
      if (isCancel) warning = '취소/거절 문자 (자동 제외)';
      else if (isExistingDup) warning = '시트에 동일 날짜·금액 존재';
      else if (isBatchDup) warning = '붙여넣기 내 중복 의심';

      results.push({
        id: 'sms_' + idx + '_' + Date.now(),
        checked: !isCancel && !isExistingDup && !isBatchDup,
        warning: warning,
        warningType: isCancel ? 'cancel' : (warning ? 'dup' : ''),
        date: dateInfo.date,
        item: item,
        amount: amtInfo.amount,
        category: catInfo.category,
        recordType: catInfo.recordType,
        paymentMethod: finalPayment,
        memo: '문자 자동입력'
      });
    });

    return results;
  }

  global.JoonParser = {
    parseNaturalLine: parseNaturalLine,
    parseBulkSmsAndStatement: parseBulkSmsAndStatement,
    detectPaymentMethod: detectPaymentMethod,
    detectCategoryAndType: detectCategoryAndType
  };
})(window);
