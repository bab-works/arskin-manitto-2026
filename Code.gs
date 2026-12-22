/**
 * 아르스킨 연말 회식 마니또 — Google Apps Script 백엔드
 *
 * 설치 방법:
 * 1. 새 Google 스프레드시트 생성 → 확장 프로그램 → Apps Script
 * 2. 이 코드 전체를 Code.gs에 붙여넣고 저장
 * 3. 우측 상단 [배포] → [새 배포] → 유형: [웹 앱]
 *    - 실행할 사용자: 나
 *    - 액세스 권한: 모든 사용자
 * 4. 배포 후 나온 웹 앱 URL을 index.html 상단 API_URL에 붙여넣기
 */

const SHEET_RESPONSES = 'responses';
const SHEET_CONFIG = 'config';
const DRIVE_FOLDER_NAME = '아르스킨_마니또_파파라치';
const DEFAULT_ADMIN_PIN = '1218';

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
  'bonus98',        // '', 'O', 'X'
  'bonus99',        // '', 'O', 'X'
  'baseScore',      // 6~10번 자동 점수
  'noteScore',      // 11번 받은 칭찬 쪽지 점수 (장당 1점)
  'totalScore',     // 총점
  'updatedAt'
];

function doGet(e) {
  try {
    ensureSetup_();
    const state = buildState_();
    return jsonResponse_({ ok: true, ...state });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    ensureSetup_();
    const body = JSON.parse(e.postData.contents || '{}');
    const action = body.action;

    if (action === 'submit') {
      return jsonResponse_(handleSubmit_(body));
    }
    if (action === 'claim_bonus') {
      return jsonResponse_(handleClaimBonus_(body));
    }
    if (action === 'request_edit') {
      return jsonResponse_(handleRequestEdit_(body));
    }
    if (action === 'admin_verify') {
      const cfg = getConfig_();
      const ok = String(body.pin || '') === String(cfg.adminPin || DEFAULT_ADMIN_PIN);
      return jsonResponse_({ ok });
    }
    if (action === 'admin_toggle_reveal') {
      assertAdmin_(body.pin);
      return jsonResponse_(handleToggleReveal_(body.name, !!body.revealed));
    }
    if (action === 'admin_toggle_edit') {
      assertAdmin_(body.pin);
      return jsonResponse_(handleToggleEdit_(body.name, !!body.allowed));
    }
    if (action === 'admin_reveal_all') {
      assertAdmin_(body.pin);
      setConfigValue_('revealed', body.revealed ? MEMBERS.slice() : []);
      recalcAllScores_();
      return jsonResponse_({ ok: true, ...buildState_() });
    }
    if (action === 'admin_set_stage') {
      assertAdmin_(body.pin);
      const stage = body.stage === 'teaser' ? 'teaser' : (body.stage === 'reveal' ? 'reveal' : '');
      const name = String(body.name || '').trim();
      if (!stage || !name) {
        setConfigValue_('liveStage', null);
      } else {
        const live = { name: name, stage: stage, seq: Date.now() };
        setConfigValue_('liveStage', live);
        if (stage === 'reveal') {
          const cfg = getConfig_();
          const set = new Set(cfg.revealed || []);
          set.add(name);
          setConfigValue_('revealed', Array.from(set));
          recalcAllScores_();
        }
      }
      return jsonResponse_({ ok: true, ...buildState_() });
    }
    if (action === 'admin_reset_bonus') {
      assertAdmin_(body.pin);
      return jsonResponse_(handleResetBonus_(body.name));
    }
    if (action === 'admin_change_pin') {
      assertAdmin_(body.pin);
      const newPin = String(body.newPin || '').trim();
      if (newPin.length < 4) throw new Error('PIN은 4자리 이상이어야 합니다.');
      setConfigValue_('adminPin', newPin);
      return jsonResponse_({ ok: true });
    }

    return jsonResponse_({ ok: false, error: 'Unknown action: ' + action });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function handleSubmit_(body) {
  const name = String(body.name || '').trim();
  if (!name) throw new Error('이름을 입력해 주세요.');

  const cfg = getConfig_();
  const rows = readResponses_();
  const existing = rows.find(r => r.name === name);
  const canTempEdit = (cfg.tempEditUsers || []).indexOf(name) !== -1;

  if (existing && !canTempEdit) {
    throw new Error('이미 제출 완료된 이름입니다. 수정이 필요하면 전성환님께 임시 수정 권한을 요청해 주세요.');
  }

  let photoUrl = existing ? existing.photoUrl : '';
  if (body.photoBase64) {
    photoUrl = savePhotoToDrive_(name, body.photoBase64, body.photoMime || 'image/jpeg');
  } else if (body.clearPhoto) {
    photoUrl = '';
  }

  const record = {
    name: name,
    favFood: String(body.favFood || '').trim(),
    favDrink: String(body.favDrink || '').trim(),
    guessMyManitto: String(body.guessMyManitto || '').trim(),
    gotLetter: body.gotLetter === 'O' ? 'O' : (body.gotLetter === 'X' ? 'X' : ''),
    gotNotesCount: Math.max(0, parseInt(body.gotNotesCount, 10) || 0),
    pickedManitto: String(body.pickedManitto || '').trim(),
    targetDrink: String(body.targetDrink || '').trim(),
    targetFood: String(body.targetFood || '').trim(),
    acrostic: typeof body.acrostic === 'string' ? body.acrostic : JSON.stringify(body.acrostic || []),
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
  recalcAllScores_();

  return { ok: true, ...buildState_() };
}

function handleClaimBonus_(body) {
  const name = String(body.name || '').trim();
  const field = body.field === 'bonus98' ? 'bonus98' : (body.field === 'bonus99' ? 'bonus99' : '');
  const value = body.value === 'O' ? 'O' : (body.value === 'X' ? 'X' : '');
  if (!name || !field || !value) throw new Error('잘못된 요청입니다.');

  const cfg = getConfig_();
  if ((cfg.revealed || []).indexOf(name) === -1) {
    throw new Error('아직 매칭이 공개되지 않았습니다.');
  }

  const rows = readResponses_();
  const existing = rows.find(r => r.name === name);
  if (!existing) throw new Error('설문 응답을 먼저 제출해 주세요.');
  if (existing[field]) {
    throw new Error('이미 선택 완료된 항목이라 변경할 수 없습니다.');
  }

  existing[field] = value;
  existing.updatedAt = new Date().toISOString();
  upsertResponse_(existing);
  recalcAllScores_();

  return { ok: true, ...buildState_() };
}

function handleToggleReveal_(name, revealed) {
  const cfg = getConfig_();
  const set = new Set(cfg.revealed || []);
  if (revealed) set.add(name);
  else set.delete(name);
  setConfigValue_('revealed', Array.from(set));
  recalcAllScores_();
  return { ok: true, ...buildState_() };
}

function handleRequestEdit_(body) {
  const name = String(body.name || '').trim();
  const reason = String(body.reason || '').trim().slice(0, 120);
  if (!name) throw new Error('이름을 확인해 주세요.');

  const cfg = getConfig_();
  const reqs = Array.isArray(cfg.editRequests) ? cfg.editRequests.filter(x => x.name !== name) : [];
  reqs.push({ name: name, reason: reason, at: new Date().toISOString() });
  setConfigValue_('editRequests', reqs);

  return { ok: true, ...buildState_() };
}

function handleToggleEdit_(name, allowed) {
  const cfg = getConfig_();
  const set = new Set(cfg.tempEditUsers || []);
  if (allowed) {
    set.add(name);
    // 승인 시 대기 중이던 수정 요청 제거
    const reqs = (cfg.editRequests || []).filter(x => x.name !== name);
    setConfigValue_('editRequests', reqs);
  } else {
    set.delete(name);
  }
  setConfigValue_('tempEditUsers', Array.from(set));
  return { ok: true, ...buildState_() };
}

function handleResetBonus_(name) {
  const rows = readResponses_();
  const existing = rows.find(r => r.name === name);
  if (!existing) throw new Error('응답이 없습니다.');
  existing.bonus98 = '';
  existing.bonus99 = '';
  existing.updatedAt = new Date().toISOString();
  upsertResponse_(existing);
  recalcAllScores_();
  return { ok: true, ...buildState_() };
}

function normText_(s) {
  return String(s || '').toLowerCase().replace(/[\s,·/()\-]+/g, '');
}

function isAnswerMatch_(guessRaw, ownerRaw) {
  const gNorm = normText_(guessRaw);
  if (!gNorm) return false;
  const oFull = normText_(ownerRaw);
  if (!oFull) return true; // 상대가 아직 미제출이면 입력 자체 인정
  if (gNorm === oFull) return true;
  const gTokens = String(guessRaw || '').split(/[,/]/).map(normText_).filter(Boolean);
  const oTokens = String(ownerRaw || '').split(/[,/]/).map(normText_).filter(Boolean);
  return gTokens.some(gt => oTokens.some(ot => gt === ot));
}

function recalcAllScores_() {
  const cfg = getConfig_();
  const revealedSet = new Set(cfg.revealed || []);
  const rows = readResponses_();
  const byName = {};
  rows.forEach(r => { byName[r.name] = r; });

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RESPONSES);
  const data = sheet.getDataRange().getValues();

  for (let i = 1; i < data.length; i++) {
    const r = rowToObj_(data[i]);
    const targetRec = (r.pickedManitto && byName[r.pickedManitto]) ? byName[r.pickedManitto] : null;
    let base = 0;
    if (r.targetDrink && (!targetRec || !targetRec.favDrink || isAnswerMatch_(r.targetDrink, targetRec.favDrink))) base += 2.5;
    if (r.targetFood && (!targetRec || !targetRec.favFood || isAnswerMatch_(r.targetFood, targetRec.favFood))) base += 2.5;
    if (hasAcrosticContent_(r.acrostic)) base += 5;
    if (r.photoUrl) base += 10;
    if (r.gaveLetter === 'O') base += 10;

    // 11번 데일리 칭찬 쪽지: 공개된 후, 내가 뽑은 마니또(상대방)가 '5번 칭찬 쪽지 몇 장 받았나요?'에 적은 숫자(장당 1점)
    let noteScore = 0;
    if (revealedSet.has(r.name) && r.pickedManitto && byName[r.pickedManitto]) {
      noteScore = Number(byName[r.pickedManitto].gotNotesCount) || 0;
    }

    let bonus = 0;
    if (r.bonus98 === 'O') bonus += 40;
    if (r.bonus99 === 'O') bonus += 30;

    r.baseScore = base;
    r.noteScore = noteScore;
    r.totalScore = base + noteScore + bonus;

    sheet.getRange(i + 1, 15, 1, 3).setValues([[r.baseScore, r.noteScore, r.totalScore]]);
  }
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

function savePhotoToDrive_(name, base64Data, mimeType) {
  const folders = DriveApp.getFoldersByName(DRIVE_FOLDER_NAME);
  const folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(DRIVE_FOLDER_NAME);
  const cleanB64 = base64Data.indexOf(',') !== -1 ? base64Data.split(',')[1] : base64Data;
  const blob = Utilities.newBlob(Utilities.base64Decode(cleanB64), mimeType, name + '_' + Date.now() + '.jpg');
  const file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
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
    cfgSheet.getRange(1, 1, 6, 2).setValues([
      ['key', 'value'],
      ['revealed', '[]'],
      ['tempEditUsers', '[]'],
      ['editRequests', '[]'],
      ['liveStage', 'null'],
      ['adminPin', DEFAULT_ADMIN_PIN]
    ]);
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
  RESPONSE_HEADERS.forEach((h, idx) => {
    obj[h] = row[idx];
  });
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
  const cfg = { revealed: [], tempEditUsers: [], editRequests: [], liveStage: null, adminPin: DEFAULT_ADMIN_PIN };
  for (let i = 1; i < data.length; i++) {
    const k = data[i][0];
    const v = data[i][1];
    if (k === 'revealed' || k === 'tempEditUsers' || k === 'editRequests') {
      try { cfg[k] = JSON.parse(v || '[]'); } catch (e) { cfg[k] = []; }
    } else if (k === 'liveStage') {
      try { cfg.liveStage = v ? JSON.parse(v) : null; } catch (e) { cfg.liveStage = null; }
    } else if (k === 'adminPin') {
      cfg.adminPin = String(v || DEFAULT_ADMIN_PIN);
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

function assertAdmin_(pin) {
  const cfg = getConfig_();
  if (String(pin || '') !== String(cfg.adminPin || DEFAULT_ADMIN_PIN)) {
    throw new Error('관리자 PIN이 일치하지 않습니다.');
  }
}

function buildState_() {
  const cfg = getConfig_();
  const responses = readResponses_();
  return {
    members: MEMBERS,
    revealed: cfg.revealed || [],
    tempEditUsers: cfg.tempEditUsers || [],
    editRequests: cfg.editRequests || [],
    liveStage: cfg.liveStage || null,
    responses: responses,
    serverTime: new Date().toISOString()
  };
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
