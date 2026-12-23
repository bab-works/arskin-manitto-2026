/**
 * 아르스킨 연말 회식 마니또 — Google Apps Script 백엔드
 *
 * 설치 / 업데이트 방법:
 * 1. Google 스프레드시트 → 확장 프로그램 → Apps Script
 * 2. 이 코드 전체를 Code.gs에 붙여넣고 저장
 * 3. 처음이면 [배포] → [새 배포] → 유형: [웹 앱] (실행: 나 / 액세스: 모든 사용자)
 *    이미 배포했다면 [배포] → [배포 관리] → 연필(수정) → 버전: [새 버전] → [배포]
 *    (「새 배포」를 누르면 URL이 바뀌어 index.html의 API_URL도 바꿔야 해요)
 * 4. 관리자 PIN은 config 시트의 adminPin 값이에요. 앞자리가 0이 아닌 4자리 숫자로 정해 주세요.
 */

const SHEET_RESPONSES = 'responses';
const SHEET_CONFIG = 'config';
const DRIVE_FOLDER_NAME = '아르스킨_마니또_파파라치';
const API_VERSION = '2026-12-23c';
const STATE_CACHE_KEY = 'state_v2';

const MEMBERS = [
  '홍현석', '박선희', '전성환', '양욱정', '차가영',
  '장혜린', '문다솜', '이미영', '정지은', '백윤정', '유희지'
];

const RESPONSE_HEADERS = [
  'name',
  'favFood',
  'favDrink',
  'guessMyManitto',
  'gotLetter',
  'gotNotesCount',
  'pickedManitto',
  'targetDrink',
  'targetFood',
  'acrostic',
  'photoUrl',
  'gaveLetter',
  'bonus98',        // 자동 판정: 내가 뽑은 사람이 나를 예상 마니또로 적지 않았으면 'O'
  'bonus99',        // 자동 판정: 내가 적은 예상 마니또가 실제로 나를 뽑은 사람이면 'O'
  'baseScore',      // 6~10번 미션 점수
  'noteScore',      // 11번 받은 칭찬 쪽지 점수 (장당 1점)
  'totalScore',     // 총점
  'updatedAt'
];

// 공개 전에는 다른 참가자에게 내려주지 않는 필드 (짝·정답이 드러나는 값)
const SECRET_FIELDS = ['pickedManitto', 'guessMyManitto', 'targetDrink', 'targetFood', 'acrostic', 'photoUrl'];

let REQ_FULL_ = false; // 이번 요청이 관리자(PIN 일치) 요청인지

/* ===================== 진입점 ===================== */

function doGet(e) {
  try {
    const cache = CacheService.getScriptCache();
    const hit = cache.get(STATE_CACHE_KEY);
    if (hit) return textJson_(hit);
    ensureSetup_();
    REQ_FULL_ = false;
    const json = JSON.stringify(Object.assign({ ok: true }, buildState_()));
    cache.put(STATE_CACHE_KEY, json, 2); // 2초 캐시: 11명 × 2.5초 폴링 부하를 줄임
    return textJson_(json);
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  let body = {};
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (_) {}

  // 관리자 폴링: 잠금 없이 전체 state
  if (body.action === 'admin_state') {
    try {
      ensureSetup_();
      assertAdmin_(body.pin);
      REQ_FULL_ = true;
      return jsonResponse_(Object.assign({ ok: true }, buildState_()));
    } catch (err) {
      return jsonResponse_({ ok: false, error: String(err) });
    }
  }

  // 임시 수정 권한을 받은 사람만 본인 원본을 받아 감 (수정 폼 채우기용)
  if (body.action === 'my_record') {
    try {
      ensureSetup_();
      const name = String(body.name || '').trim();
      if ((getConfig_().tempEditUsers || []).indexOf(name) === -1) throw new Error('수정 권한이 없습니다.');
      return jsonResponse_({ ok: true, record: readResponses_().find(r => r.name === name) || null });
    } catch (err) {
      return jsonResponse_({ ok: false, error: String(err) });
    }
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return jsonResponse_({ ok: false, error: '요청이 몰렸어요. 잠시 후 다시 시도해 주세요.' });
  try {
    ensureSetup_();
    REQ_FULL_ = !!body.pin && isAdminPin_(body.pin);
    const action = body.action;

    if (action === 'submit') return jsonResponse_(handleSubmit_(body));
    if (action === 'request_edit') return jsonResponse_(handleRequestEdit_(body));
    if (action === 'admin_verify') return jsonResponse_({ ok: isAdminPin_(body.pin) });

    if (action === 'claim_bonus') {
      // 98·99는 이제 서버가 자동 판정해요. 예전 화면에서 온 요청은 무시.
      return jsonResponse_(Object.assign({ ok: true }, buildState_()));
    }

    assertAdmin_(body.pin);

    if (action === 'admin_toggle_reveal') return jsonResponse_(handleToggleReveal_(body.name, !!body.revealed));
    if (action === 'admin_toggle_edit') return jsonResponse_(handleToggleEdit_(body.name, !!body.allowed));
    if (action === 'admin_reveal_all') {
      setConfigValue_('revealed', body.revealed ? MEMBERS.slice() : []);
      recalcAllScores_();
      return jsonResponse_(Object.assign({ ok: true }, buildState_()));
    }
    if (action === 'admin_set_stage') return jsonResponse_(handleSetStage_(body));
    if (action === 'admin_reset_live') return jsonResponse_(handleResetLive_());
    if (action === 'admin_change_pin') {
      const newPin = String(body.newPin || '').trim();
      if (!/^[1-9]\d{3}$/.test(newPin)) throw new Error('PIN은 앞자리가 0이 아닌 4자리 숫자여야 합니다.');
      setConfigValue_('adminPin', newPin);
      return jsonResponse_({ ok: true });
    }

    return jsonResponse_({ ok: false, error: 'Unknown action: ' + action });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err) });
  } finally {
    CacheService.getScriptCache().remove(STATE_CACHE_KEY);
    lock.releaseLock();
  }
}

/* ===================== 액션 ===================== */

function handleSubmit_(body) {
  const name = String(body.name || '').trim();
  const inList = n => MEMBERS.indexOf(n) !== -1;
  if (!inList(name)) throw new Error('명단에 없는 이름입니다.');

  const cfg = getConfig_();
  const rows = readResponses_();
  const existing = rows.find(r => r.name === name);
  const canTempEdit = (cfg.tempEditUsers || []).indexOf(name) !== -1;

  if (existing && !canTempEdit) {
    throw new Error('이미 제출 완료된 이름입니다. 수정이 필요하면 전성환님께 임시 수정 권한을 요청해 주세요.');
  }

  const picked = String(body.pickedManitto || '').trim();
  // 예상(추측) 마니또는 한 번 제출하면 수정 권한이 있어도 바꿀 수 없음
  const guess = String((existing && existing.guessMyManitto) || body.guessMyManitto || '').trim();
  if (picked && !inList(picked)) throw new Error('담당 마니또 이름을 다시 선택해 주세요.');
  if (picked === name) throw new Error('본인은 담당 마니또로 고를 수 없어요.');
  if (guess && !inList(guess)) throw new Error('예상 마니또 이름을 다시 선택해 주세요.');

  let photoUrl = existing ? existing.photoUrl : '';
  if (body.photoBase64) {
    photoUrl = savePhotoToDrive_(name, body.photoBase64, body.photoMime || 'image/jpeg');
  } else if (body.clearPhoto) {
    photoUrl = '';
  }

  // 수정 화면이 가려진 값을 비워서 보낸 경우 기존 값을 지킴
  const keep = (field, incoming) => (existing && !String(incoming || '').trim()) ? existing[field] : incoming;
  let acrostic = typeof body.acrostic === 'string' ? body.acrostic : JSON.stringify(body.acrostic || []);
  if (existing && !hasAcrosticContent_(acrostic)) acrostic = existing.acrostic;

  const record = {
    name: name,
    favFood: safeCell_(body.favFood),
    favDrink: safeCell_(body.favDrink),
    guessMyManitto: keep('guessMyManitto', guess),
    gotLetter: body.gotLetter === 'O' ? 'O' : (body.gotLetter === 'X' ? 'X' : ''),
    gotNotesCount: Math.min(30, Math.max(0, parseInt(body.gotNotesCount, 10) || 0)),
    pickedManitto: keep('pickedManitto', picked),
    targetDrink: keep('targetDrink', safeCell_(body.targetDrink)),
    targetFood: keep('targetFood', safeCell_(body.targetFood)),
    acrostic: acrostic,
    photoUrl: photoUrl,
    gaveLetter: body.gaveLetter === 'O' ? 'O' : (body.gaveLetter === 'X' ? 'X' : ''),
    bonus98: existing ? existing.bonus98 : '',
    bonus99: existing ? existing.bonus99 : '',
    baseScore: 0,
    noteScore: 0,
    totalScore: 0,
    updatedAt: new Date().toISOString()
  };

  upsertResponse_(record);
  if (canTempEdit) {
    setConfigValue_('tempEditUsers', (cfg.tempEditUsers || []).filter(n => n !== name));
  }
  recalcAllScores_();

  return Object.assign({ ok: true }, buildState_());
}

function handleToggleReveal_(name, revealed) {
  const cfg = getConfig_();
  const set = new Set(cfg.revealed || []);
  if (revealed) set.add(name);
  else set.delete(name);
  setConfigValue_('revealed', Array.from(set));
  recalcAllScores_();
  return Object.assign({ ok: true }, buildState_());
}

function handleRequestEdit_(body) {
  const name = String(body.name || '').trim();
  if (MEMBERS.indexOf(name) === -1) throw new Error('이름을 확인해 주세요.');
  const reason = String(body.reason || '').trim().slice(0, 120);

  const cfg = getConfig_();
  const reqs = Array.isArray(cfg.editRequests) ? cfg.editRequests.filter(x => x.name !== name) : [];
  reqs.push({ name: name, reason: reason, at: new Date().toISOString() });
  setConfigValue_('editRequests', reqs);

  return Object.assign({ ok: true }, buildState_());
}

function handleToggleEdit_(name, allowed) {
  const cfg = getConfig_();
  const set = new Set(cfg.tempEditUsers || []);
  if (allowed) {
    set.add(name);
    setConfigValue_('editRequests', (cfg.editRequests || []).filter(x => x.name !== name));
  } else {
    set.delete(name);
  }
  setConfigValue_('tempEditUsers', Array.from(set));
  return Object.assign({ ok: true }, buildState_());
}

// stage: start(행사 시작) / teaser(운) / reveal(공개) / final(최종 결과) / ''(라이브 닫기)
function handleSetStage_(body) {
  const stage = ['start', 'teaser', 'reveal', 'final'].indexOf(body.stage) !== -1 ? body.stage : '';
  let name = String(body.name || '').trim();
  if (stage === 'start' || stage === 'final') name = 'ALL';

  if (!stage || !name) {
    setConfigValue_('liveStage', null);
    return Object.assign({ ok: true }, buildState_());
  }
  if ((stage === 'teaser' || stage === 'reveal') && MEMBERS.indexOf(name) === -1) {
    throw new Error('명단에 없는 이름입니다.');
  }

  if (stage === 'start') setConfigValue_('eventStarted', true);
  if (stage === 'final') setConfigValue_('finalShown', true);
  if (stage === 'reveal') {
    const set = new Set(getConfig_().revealed || []);
    set.add(name);
    setConfigValue_('revealed', Array.from(set));
    recalcAllScores_();
  }
  // 공개·점수를 먼저 확정하고, 폰들이 보는 신호(liveStage)는 마지막에 씀
  SpreadsheetApp.flush();
  setConfigValue_('liveStage', { name: name, stage: stage, seq: Date.now() });
  return Object.assign({ ok: true }, buildState_());
}

// 리허설 후 원상복구: 공개·라이브·시작·최종 상태를 처음으로 (응답은 그대로)
function handleResetLive_() {
  setConfigValue_('revealed', []);
  setConfigValue_('liveStage', null);
  setConfigValue_('eventStarted', false);
  setConfigValue_('finalShown', false);
  recalcAllScores_();
  return Object.assign({ ok: true }, buildState_());
}

/* ===================== 채점 ===================== */

function normText_(s) {
  return String(s == null ? '' : s)
    .normalize('NFC')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .toLowerCase()
    .replace(/[\s,·・/()\-.~!?'"]+/g, '');
}

const SPLIT_RE_ = /\s*(?:[,\/·・|&+、，;]|\s및\s|\s그리고\s)\s*/;
const PREFIX_RE_ = /^(아이스|핫|ice|hot|카페)+/;

function tokens_(raw) {
  return String(raw == null ? '' : raw).normalize('NFC').split(SPLIT_RE_).map(normText_).filter(Boolean);
}

// 정답 토큰 o와 답변 토큰 g가 같은 메뉴인지
function tokenMatch_(g, o) {
  if (g === o) return true;
  const gc = g.replace(PREFIX_RE_, ''), oc = o.replace(PREFIX_RE_, '');
  if (gc && gc === oc) return true;                                                     // 아이스/핫/카페 차이만
  if (o.length >= 2 && g.indexOf(o) !== -1 && g.length <= o.length * 2.5) return true;  // 답변이 더 구체적 (소곱창 ⊃ 곱창)
  if (g.length >= 3 && o.indexOf(g) !== -1 && g.length / o.length >= 0.6) return true;  // 답변이 조금 짧음 (사케동 ⊂ 연어사케동)
  return false;
}

// 정답(ownerRaw)이 비어 있으면(상대 미제출) 맞힌 것으로 보지 않아요.
function isAnswerMatch_(guessRaw, ownerRaw) {
  const g = tokens_(guessRaw), o = tokens_(ownerRaw);
  if (!g.length || !o.length) return false;
  if (normText_(guessRaw) === normText_(ownerRaw)) return true;
  if (g.length > Math.max(2, o.length)) return false; // 여러 개 찍기 방지
  return g.some(a => o.some(b => tokenMatch_(a, b)));
}

// config.judgeOverrides = {"이름": {"food":"O"|"X", "drink":"O"|"X"}} 로 판정을 덮어쓸 수 있어요.
function judgeItem_(r, target, kind, overrides) {
  const ov = overrides && overrides[r.name] && overrides[r.name][kind];
  if (ov === 'O') return true;
  if (ov === 'X') return false;
  const guess = kind === 'food' ? r.targetFood : r.targetDrink;
  const answer = target ? (kind === 'food' ? target.favFood : target.favDrink) : '';
  return isAnswerMatch_(guess, answer);
}

function recalcAllScores_() {
  const cfg = getConfig_();
  const revealedSet = new Set(cfg.revealed || []);
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RESPONSES);
  const data = sheet.getDataRange().getValues();
  if (data.length < 2) return;

  const rows = data.slice(1).map(rowToObj_);
  const byName = {};
  rows.forEach(r => { if (r.name) byName[r.name] = r; });

  const out = rows.map(r => {
    if (!r.name) return [r.bonus98, r.bonus99, r.baseScore, r.noteScore, r.totalScore];
    const t = (r.pickedManitto && byName[r.pickedManitto]) ? byName[r.pickedManitto] : null;
    let base = 0;
    if (judgeItem_(r, t, 'drink', cfg.judgeOverrides)) base += 2.5;
    if (judgeItem_(r, t, 'food', cfg.judgeOverrides)) base += 2.5;
    if (hasAcrosticContent_(r.acrostic)) base += 5;
    if (r.photoUrl) base += 10;
    if (r.gaveLetter === 'O') base += 10;

    let note = 0, bonus = 0, b98 = '', b99 = '';
    if (revealedSet.has(r.name)) {
      note = t ? (Number(t.gotNotesCount) || 0) : 0;
      const santa = rows.find(x => x.name && x.pickedManitto === r.name);
      b99 = (santa && r.guessMyManitto === santa.name) ? 'O' : 'X';
      b98 = (t && t.guessMyManitto !== r.name) ? 'O' : 'X';
      if (b98 === 'O') bonus += 40;
      if (b99 === 'O') bonus += 30;
    }
    return [b98, b99, base, note, base + note + bonus];
  });

  // 13~17열(bonus98, bonus99, baseScore, noteScore, totalScore)을 한 번에 기록
  sheet.getRange(2, 13, out.length, 5).setValues(out);
}

function hasAcrosticContent_(acrosticRaw) {
  try {
    const arr = typeof acrosticRaw === 'string' ? JSON.parse(acrosticRaw) : acrosticRaw;
    if (Array.isArray(arr)) {
      return arr.some(line => String((line && line.text) || '').trim().length > 0);
    }
  } catch (e) {}
  return String(acrosticRaw || '').trim().length > 0;
}

/* ===================== state ===================== */

function buildState_() {
  const cfg = getConfig_();
  const all = readResponses_();
  const rev = new Set(cfg.revealed || []);
  const byName = {};
  all.forEach(r => { byName[r.name] = r; });

  const responses = all.map(r => {
    const o = Object.assign({}, r);
    const t = r.pickedManitto ? byName[r.pickedManitto] : null;
    if (rev.has(r.name) || REQ_FULL_) {
      const santa = all.find(x => x.pickedManitto === r.name);
      o.trueSanta = santa ? santa.name : '';
      o.foodOk = judgeItem_(r, t, 'food', cfg.judgeOverrides);
      o.drinkOk = judgeItem_(r, t, 'drink', cfg.judgeOverrides);
      o.targetFavFood = t ? t.favFood : '';
      o.targetFavDrink = t ? t.favDrink : '';
    }
    if (!REQ_FULL_ && !rev.has(r.name)) {
      SECRET_FIELDS.forEach(k => delete o[k]);
    }
    if (!REQ_FULL_ && !cfg.finalShown) {
      // 최종 공개 전에는 점수를 내려주지 않아요 (점수판 숨김)
      delete o.baseScore; delete o.noteScore; delete o.totalScore;
      delete o.bonus98; // 98(들킴 여부)은 상대의 지목 결과를 미리 알려 주므로 시상 때 공개
    }
    return o;
  });

  return {
    apiVersion: API_VERSION,
    members: MEMBERS,
    revealed: cfg.revealed || [],
    tempEditUsers: cfg.tempEditUsers || [],
    editRequests: cfg.editRequests || [],
    liveStage: cfg.liveStage || null,
    eventStarted: !!cfg.eventStarted,
    finalShown: !!cfg.finalShown,
    responses: responses,
    serverTime: new Date().toISOString()
  };
}

/* ===================== 시트 헬퍼 ===================== */

function savePhotoToDrive_(name, base64Data, mimeType) {
  const folders = DriveApp.getFoldersByName(DRIVE_FOLDER_NAME);
  const folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(DRIVE_FOLDER_NAME);
  const cleanB64 = base64Data.indexOf(',') !== -1 ? base64Data.split(',')[1] : base64Data;
  const blob = Utilities.newBlob(Utilities.base64Decode(cleanB64), mimeType, name + '_' + Date.now() + '.jpg');
  const file = folder.createFile(blob);
  try {
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (e) {
    // 회사 계정 정책으로 링크 공유가 막혀 있어도 제출은 계속 진행
  }
  return 'https://drive.google.com/thumbnail?id=' + file.getId() + '&sz=w1000';
}

function ensureSetup_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let resSheet = ss.getSheetByName(SHEET_RESPONSES);
  if (!resSheet) {
    resSheet = ss.insertSheet(SHEET_RESPONSES);
    resSheet.getRange(1, 1, 1, RESPONSE_HEADERS.length).setValues([RESPONSE_HEADERS]);
    resSheet.setFrozenRows(1);
  }
  let cfgSheet = ss.getSheetByName(SHEET_CONFIG);
  if (!cfgSheet) {
    cfgSheet = ss.insertSheet(SHEET_CONFIG);
    cfgSheet.getRange(1, 1, 2, 2).setValues([['key', 'value'], ['revealed', '[]']]);
    cfgSheet.setFrozenRows(1);
  }
}

function readResponses_() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RESPONSES);
  const data = sheet.getDataRange().getValues();
  const list = [];
  for (let i = 1; i < data.length; i++) {
    if (!data[i][0]) continue;
    list.push(rowToObj_(data[i]));
  }
  return list;
}

function rowToObj_(row) {
  const obj = {};
  RESPONSE_HEADERS.forEach((h, idx) => { obj[h] = row[idx]; });
  return obj;
}

function upsertResponse_(record) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RESPONSES);
  const data = sheet.getDataRange().getValues();
  const rowVals = RESPONSE_HEADERS.map(h => record[h]);
  for (let i = 1; i < data.length; i++) {
    if (data[i][0] === record.name) {
      sheet.getRange(i + 1, 1, 1, RESPONSE_HEADERS.length).setValues([rowVals]);
      return;
    }
  }
  sheet.appendRow(rowVals);
}

function getConfig_() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CONFIG);
  const data = sheet.getDataRange().getValues();
  const cfg = {
    revealed: [], tempEditUsers: [], editRequests: [], liveStage: null,
    adminPin: '', eventStarted: false, finalShown: false, judgeOverrides: {}
  };
  for (let i = 1; i < data.length; i++) {
    const k = data[i][0];
    const v = data[i][1];
    if (k === 'revealed' || k === 'tempEditUsers' || k === 'editRequests') {
      try { cfg[k] = JSON.parse(v || '[]'); } catch (e) { cfg[k] = []; }
    } else if (k === 'liveStage') {
      try { cfg.liveStage = v ? JSON.parse(v) : null; } catch (e) { cfg.liveStage = null; }
    } else if (k === 'judgeOverrides') {
      try { cfg.judgeOverrides = v ? JSON.parse(v) : {}; } catch (e) { cfg.judgeOverrides = {}; }
    } else if (k === 'eventStarted' || k === 'finalShown') {
      cfg[k] = String(v).toLowerCase() === 'true';
    } else if (k === 'adminPin') {
      cfg.adminPin = String(v == null ? '' : v).trim();
    }
  }
  return cfg;
}

function setConfigValue_(key, value) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CONFIG);
  const data = sheet.getDataRange().getValues();
  const stored = (typeof value === 'string') ? value : JSON.stringify(value);
  for (let i = 1; i < data.length; i++) {
    if (data[i][0] === key) {
      sheet.getRange(i + 1, 2).setValue(stored);
      return;
    }
  }
  sheet.appendRow([key, stored]);
}

function isAdminPin_(pin) {
  const cfgPin = getConfig_().adminPin;
  return !!cfgPin && String(pin || '').trim() === cfgPin;
}

function assertAdmin_(pin) {
  if (!isAdminPin_(pin)) throw new Error('관리자 PIN이 일치하지 않습니다.');
}

// 시트가 =, +, -, @ 로 시작하는 값을 수식으로 해석하지 않게
function safeCell_(s) {
  const v = String(s == null ? '' : s).trim();
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}

function jsonResponse_(obj) {
  return textJson_(JSON.stringify(obj));
}

function textJson_(json) {
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}
