/**
 * 外出・帰宅受付 ― Google Apps Script
 *
 * 使い方
 *  1. 新しいGoogleスプレッドシートを作り、「拡張機能 → Apps Script」を開く
 *  2. 最初からある内容をすべて消して、このファイルの中身を貼り付けて保存
 *  3. 上の関数の選択欄で「setup」を選んで「実行」（初回は許可を求められます）
 *  4. スプレッドシートの「設定」シートで暗証番号を変更
 *  5. 「デプロイ → 新しいデプロイ → ウェブアプリ」
 *     実行するユーザー：自分 ／ アクセスできるユーザー：全員
 *  6. 表示された「ウェブアプリのURL」を、iPadの画面の「設定」に入力
 */

const TZ = 'Asia/Tokyo';
const SH = { members: '利用者', log: '記録', pair: '外出と帰宅', conf: '設定' };
const HEAD = {
  members: ['利用者ID', '番号', '氏名', '状態', '最終時刻', '行き先'],
  log: ['日時', '番号', '氏名', '区分', '行き先', '記録ID', '利用者ID', '端末'],
  pair: ['日付', '番号', '氏名', '外出', '帰宅', '外出時間（分）', '行き先', '外出の記録ID', '帰宅の記録ID', '利用者ID'],
};
const DEFAULT_DESTS = '散歩,通院,買い物,外食,帰省,家族と外出,その他';

/* ---------- 初期設定（最初に1回だけ実行） ---------- */
function setup() {
  const ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone(TZ);
  Object.keys(HEAD).forEach(function (k) {
    const sh = ss.getSheetByName(SH[k]) || ss.insertSheet(SH[k]);
    if (sh.getLastRow() === 0) {
      sh.getRange(1, 1, 1, HEAD[k].length).setValues([HEAD[k]]).setFontWeight('bold').setBackground('#d6e9ee');
      sh.setFrozenRows(1);
    }
  });
  sheet_('log').getRange('A:A').setNumberFormat('yyyy/mm/dd hh:mm:ss');
  sheet_('members').getRange('E:E').setNumberFormat('yyyy/mm/dd hh:mm');
  sheet_('pair').getRange('A:A').setNumberFormat('yyyy/mm/dd');
  sheet_('pair').getRange('D:E').setNumberFormat('m/d hh:mm');

  if (!ss.getSheetByName(SH.conf)) {
    const c = ss.insertSheet(SH.conf);
    c.getRange('B1').setNumberFormat('@');
    c.getRange('A1:B3').setValues([
      ['暗証番号', '1234'],
      ['長時間外出の目安（時間）', 4],
      ['行き先の候補（カンマ区切り）', DEFAULT_DESTS],
    ]);
    c.getRange('A1:A3').setFontWeight('bold');
    c.setColumnWidth(1, 220);
    c.setColumnWidth(2, 420);
    c.getRange('A5').setValue('※暗証番号は6けた以上をおすすめします。変更したら、iPadの「設定」でも同じ番号に変えてください。');
  }
  ['シート1', 'Sheet1'].forEach(function (n) {
    const s = ss.getSheetByName(n);
    if (s && ss.getSheets().length > 1 && s.getLastRow() === 0) ss.deleteSheet(s);
  });
}

/* ---------- 入口 ---------- */
function doGet() {
  return out_({ ok: true, app: 'gaishutsu', version: 1 });
}

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (_) { return out_({ ok: false, error: 'bad_request' }); }

  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('pinFails') || 0);
  if (fails >= 10) return out_({ ok: false, error: 'locked' });

  let conf;
  try { conf = conf_(); } catch (_) { return out_({ ok: false, error: 'setup' }); }
  if (!conf.pin || String(req.pin || '').trim() !== conf.pin) {
    cache.put('pinFails', String(fails + 1), 600);
    return out_({ ok: false, error: 'pin' });
  }

  const fn = ACTIONS[req.action];
  if (!fn) return out_({ ok: false, error: 'unknown_action' });

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    const result = fn(req, conf);
    return out_(Object.assign({ ok: true }, result));
  } catch (err) {
    return out_({ ok: false, error: 'server', message: String(err && err.message || err) });
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

const ACTIONS = {
  state: state_,
  record: record_,
  undo: undo_,
  setDest: setDest_,
  addMembers: addMembers_,
  renameMember: renameMember_,
  deleteMember: deleteMember_,
  logs: logs_,
};

/* ---------- 処理 ---------- */
function state_(req, conf) {
  const since = Number(req.since) || (Date.now() - 86400000);
  return {
    members: readMembers_().rows.map(publicMember_),
    today: readLogsTail_(1500).filter(function (l) { return l.at >= since; }).map(publicLog_),
    settings: { longHours: conf.longHours, dests: conf.dests },
    sheetUrl: SpreadsheetApp.getActive().getUrl(),
    serverTime: Date.now(),
  };
}

function record_(req, conf) {
  const events = (req.events || []).slice(0, 50).sort(function (a, b) { return a.at - b.at; });
  const ms = readMembers_();
  const byId = {};
  ms.rows.forEach(function (m) { byId[m.id] = m; });
  const logSh = sheet_('log');
  const pairSh = sheet_('pair');
  const seen = {};
  readLogsTail_(2000).forEach(function (l) { seen[l.id] = true; });

  const results = events.map(function (ev) {
    if (!ev || !ev.id || (ev.type !== 'out' && ev.type !== 'in')) return { id: ev && ev.id, status: 'invalid' };
    if (seen[ev.id]) return { id: ev.id, status: 'dup' };
    const m = byId[String(ev.memberId)];
    if (!m) return { id: ev.id, status: 'unknown' };

    const at = new Date(Number(ev.at) || Date.now());
    const dest = ev.type === 'out' ? clean_(ev.dest) : '';
    logSh.appendRow([at, m.no, m.name, ev.type === 'out' ? '外出' : '帰宅', dest, String(ev.id), m.id, clean_(ev.device)]);
    seen[ev.id] = true;

    if (at.getTime() >= m.since) {
      m.status = ev.type; m.since = at.getTime(); m.dest = dest;
      ms.sh.getRange(m.row, 4, 1, 3).setValues([[ev.type === 'out' ? '外出中' : '在室', at, dest]]);
    }
    if (ev.type === 'out') {
      pairSh.appendRow([dateText_(at), m.no, m.name, at, '', '', dest, String(ev.id), '', m.id]);
    } else {
      closePair_(pairSh, m, at, String(ev.id));
    }
    return { id: ev.id, status: 'ok' };
  });
  return Object.assign({ results: results }, state_(req, conf));
}

function undo_(req, conf) {
  const logSh = sheet_('log');
  const logs = readLogsTail_(4000);
  const target = logs.filter(function (l) { return l.id === String(req.id); })[0];
  if (!target) return Object.assign({ undone: false }, state_(req, conf));

  logSh.deleteRow(target.row);

  const pairSh = sheet_('pair');
  const pt = tail_(pairSh, 10, 2000);
  for (let i = pt.values.length - 1; i >= 0; i--) {
    const r = pt.values[i];
    if (target.type === 'out' && String(r[7]) === target.id) {
      if (r[4] instanceof Date) {
        pairSh.getRange(pt.start + i, 4).setValue('');   // 外出
        pairSh.getRange(pt.start + i, 6).setValue('');   // 外出時間
        pairSh.getRange(pt.start + i, 7, 1, 2).setValues([['', '']]);   // 行き先・外出の記録ID
      } else pairSh.deleteRow(pt.start + i);
      break;
    }
    if (target.type === 'in' && String(r[8]) === target.id) {
      if (r[3] instanceof Date) {
        pairSh.getRange(pt.start + i, 5, 1, 2).setValues([['', '']]);   // 帰宅・外出時間
        pairSh.getRange(pt.start + i, 9).setValue('');                  // 帰宅の記録ID
      } else pairSh.deleteRow(pt.start + i);
      break;
    }
  }

  // 利用者の状態を、残っている最後の記録に合わせて戻す
  const ms = readMembers_();
  const m = ms.rows.filter(function (x) { return x.id === target.memberId; })[0];
  if (m) {
    const rest = readLogsTail_(4000).filter(function (l) { return l.memberId === m.id; });
    const lastLog = rest.sort(function (a, b) { return b.at - a.at; })[0];
    ms.sh.getRange(m.row, 4, 1, 3).setValues([
      lastLog ? [lastLog.type === 'out' ? '外出中' : '在室', new Date(lastLog.at), lastLog.type === 'out' ? lastLog.dest : '']
              : ['在室', '', ''],
    ]);
  }
  return Object.assign({ undone: true }, state_(req, conf));
}

function setDest_(req, conf) {
  const dest = clean_(req.dest);
  const logs = readLogsTail_(2000);
  const target = logs.filter(function (l) { return l.id === String(req.id); })[0];
  if (!target || target.type !== 'out') return { updated: false };
  sheet_('log').getRange(target.row, 5).setValue(dest);

  const pairSh = sheet_('pair');
  const pt = tail_(pairSh, 10, 2000);
  for (let i = pt.values.length - 1; i >= 0; i--) {
    if (String(pt.values[i][7]) === target.id) { pairSh.getRange(pt.start + i, 7).setValue(dest); break; }
  }
  const ms = readMembers_();
  const m = ms.rows.filter(function (x) { return x.id === target.memberId; })[0];
  if (m && m.status === 'out' && m.since === target.at) ms.sh.getRange(m.row, 6).setValue(dest);
  return { updated: true };
}

function addMembers_(req, conf) {
  const names = (req.names || []).map(clean_).filter(String).slice(0, 200);
  if (!names.length) return state_(req, conf);
  const ms = readMembers_();
  let no = ms.rows.reduce(function (mx, m) { return Math.max(mx, m.no || 0); }, 0);
  const rows = names.map(function (name) {
    no += 1;
    return ['M' + Utilities.getUuid().replace(/-/g, '').slice(0, 10), no, name, '在室', '', ''];
  });
  ms.sh.getRange(ms.sh.getLastRow() + 1, 1, rows.length, 6).setValues(rows);
  return state_(req, conf);
}

function renameMember_(req, conf) {
  const name = clean_(req.name);
  const ms = readMembers_();
  const m = ms.rows.filter(function (x) { return x.id === String(req.memberId); })[0];
  if (m && name) ms.sh.getRange(m.row, 3).setValue(name);
  return state_(req, conf);
}

function deleteMember_(req, conf) {
  const ms = readMembers_();
  const m = ms.rows.filter(function (x) { return x.id === String(req.memberId); })[0];
  if (m) ms.sh.deleteRow(m.row);   // 過去の記録は残します
  return state_(req, conf);
}

function logs_(req) {
  const from = Number(req.from), to = Number(req.to);
  const logs = readLogsAll_().filter(function (l) { return l.at >= from && l.at < to; }).map(publicLog_);
  const pairSh = sheet_('pair');
  const n = pairSh.getLastRow() - 1;
  const pairs = n < 1 ? [] : pairSh.getRange(2, 1, n, 10).getValues().map(function (r) {
    return {
      no: Number(r[1]) || '', name: String(r[2]),
      out: r[3] instanceof Date ? r[3].getTime() : null,
      back: r[4] instanceof Date ? r[4].getTime() : null,
      minutes: r[5] === '' ? '' : Number(r[5]),
      dest: String(r[6] || ''),
    };
  }).filter(function (p) {
    const t = p.out || p.back;
    return t && t >= from && t < to;
  });
  return { logs: logs, pairs: pairs };
}

/* ---------- 補助 ---------- */
function closePair_(pairSh, m, at, evId) {
  const pt = tail_(pairSh, 10, 2000);
  for (let i = pt.values.length - 1; i >= 0; i--) {
    const r = pt.values[i];
    if (String(r[9]) === m.id && !(r[4] instanceof Date) && r[3] instanceof Date && r[3].getTime() <= at.getTime()) {
      const minutes = Math.round((at.getTime() - r[3].getTime()) / 60000);
      pairSh.getRange(pt.start + i, 5, 1, 2).setValues([[at, minutes]]);
      pairSh.getRange(pt.start + i, 9).setValue(evId);
      return;
    }
  }
  pairSh.appendRow([dateText_(at), m.no, m.name, '', at, '', '', '', evId, m.id]);
}

function conf_() {
  const c = SpreadsheetApp.getActive().getSheetByName(SH.conf);
  if (!c || !SpreadsheetApp.getActive().getSheetByName(SH.members)) throw new Error('setup');
  const v = c.getRange('A1:B3').getValues();
  return {
    pin: String(v[0][1]).trim(),
    longHours: Number(v[1][1]) || 4,
    dests: String(v[2][1] || DEFAULT_DESTS).split(/[,、，]/).map(function (s) { return s.trim(); }).filter(String),
  };
}

function sheet_(k) {
  const sh = SpreadsheetApp.getActive().getSheetByName(SH[k]);
  if (!sh) throw new Error('setup');
  return sh;
}

function tail_(sh, cols, max) {
  const last = sh.getLastRow();
  if (last < 2) return { start: 2, values: [] };
  const start = Math.max(2, last - max + 1);
  return { start: start, values: sh.getRange(start, 1, last - start + 1, cols).getValues() };
}

function readMembers_() {
  const sh = sheet_('members');
  const n = sh.getLastRow() - 1;
  if (n < 1) return { sh: sh, rows: [] };
  const rows = sh.getRange(2, 1, n, 6).getValues().map(function (r, i) {
    return {
      row: i + 2, id: String(r[0]), no: Number(r[1]) || 0, name: String(r[2]),
      status: r[3] === '外出中' ? 'out' : 'in',
      since: r[4] instanceof Date ? r[4].getTime() : 0,
      dest: String(r[5] || ''),
    };
  }).filter(function (m) { return m.id; });
  return { sh: sh, rows: rows };
}

function parseLogs_(values, start) {
  return values.map(function (r, i) {
    return {
      row: start + i, at: r[0] instanceof Date ? r[0].getTime() : 0, no: Number(r[1]) || '', name: String(r[2]),
      type: r[3] === '外出' ? 'out' : 'in', dest: String(r[4] || ''), id: String(r[5]), memberId: String(r[6]),
    };
  }).filter(function (l) { return l.at; });
}
function readLogsTail_(max) { const t = tail_(sheet_('log'), 8, max); return parseLogs_(t.values, t.start); }
function readLogsAll_() { const sh = sheet_('log'); const n = sh.getLastRow() - 1; return n < 1 ? [] : parseLogs_(sh.getRange(2, 1, n, 8).getValues(), 2); }

function publicMember_(m) { return { id: m.id, no: m.no, name: m.name, status: m.status, since: m.since, dest: m.dest }; }
function publicLog_(l) { return { id: l.id, memberId: l.memberId, no: l.no, name: l.name, type: l.type, at: l.at, dest: l.dest }; }

function clean_(s) { return String(s == null ? '' : s).trim().slice(0, 60).replace(/^[=+\-@]+/, ''); }
function dateText_(d) { return Utilities.formatDate(d, TZ, 'yyyy/MM/dd'); }
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
