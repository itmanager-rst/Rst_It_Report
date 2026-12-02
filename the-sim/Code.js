/**
 * RST The SIM — Backend (Google Apps Script)
 * ------------------------------------------------------------
 * เชื่อมต่อกับ Google Sheet "rst_the_sim_db"
 *   - ชีต "data"      : ทะเบียนซิม
 *   - ชีต "กรอก คชจ"  : ประวัติค่าใช้จ่าย / เติมเงิน
 *
 * วิธี Deploy
 *   1) Extensions > Apps Script (จากในชีต) หรือสร้างโปรเจกต์ใหม่ แล้ววางไฟล์นี้
 *   2) รันฟังก์ชัน testSetup() หนึ่งครั้งเพื่ออนุญาตสิทธิ์ (Authorize)
 *   3) Deploy > New deployment > Web app
 *        Execute as: Me   |   Who has access: Anyone
 *   4) คัดลอก URL ที่ลงท้ายด้วย /exec ไปใส่ใน GAS_WEB_APP_URL ส่วนบนสุดของ index.html
 *
 * CORS: ฝั่งหน้าเว็บส่ง POST ด้วย Content-Type: text/plain;charset=utf-8
 *       (เป็น "simple request" จึงไม่เกิด preflight) และอ่านผลลัพธ์ JSON ได้ตามปกติ
 */

const CONFIG = {
  SPREADSHEET_ID: '1WHrZUO0j1Ok5XqsIOfnU4VmCOfskVT9bGMDT3IIUR0k',
  SIM_SHEET: 'data',
  EXP_SHEET: 'กรอก คชจ',
  TZ: 'Asia/Bangkok',
  EXPIRE_HEADER: 'วันหมดอายุ',
  STATUS_HEADER: 'สถานะ',
  DEFAULT_STATUS: 'ใช้งาน',
  DATE_FORMAT: 'dd/mm/yyyy',
  // ---- เกณฑ์สถานะซิม (บริษัทใช้ 2 แบบ: เติมเงินรายเดือน และ รายปี) ----
  MONTHLY_CYCLE_DAYS: 30,   // เติมเงิน: 1 รอบ = 30 วันนับจากวันเติมล่าสุด
  DUE_WINDOW_DAYS: 7,       // เติมเงิน: เตือนก่อนครบรอบกี่วัน
  RENEW_NOTICE_DAYS: 30,    // รายปี: เตือนก่อนครบปีกี่วัน (เตรียมซื้อซิมใหม่)
  RENEW_GRACE_DAYS: 30,     // รายปี: หลังครบปีแสดง "ต้องซื้อซิมใหม่" กี่วัน ก่อนเปลี่ยนเป็น "ไม่ได้ใช้งาน" (ตั้ง 0 = ตัดที่ 365 วันพอดี)
  INACTIVE_DAYS: 365,       // ไม่มีการเติมเงิน/ใช้งานเกินกี่วัน = ไม่ได้ใช้งาน
  MAX_BATCH: 500,
};

/** หัวคอลัมน์ในชีต data (รองรับหลายชื่อเผื่อมีการเปลี่ยนหัวตาราง) */
const SIM_FIELDS = {
  seq: ['ลำดับ'],
  phone: ['หมายเลข'],
  type: ['ประเภท'],
  network: ['เครือข่าย'],
  registrant: ['ผู้จดทะเบียน'],
  user: ['ผู้ใช้งาน'],
  usage: ['การใช้งาน'],
  branch: ['สาขา'],
  recorder: ['ผู้บันทึก'],
  note: ['หมายเหตุ'],
  startDate: ['เริ่มใช้', 'วันที่เริ่มใช้'],
  promotion: ['โปรโมชั่น', 'โปรโมชัน'],
  price: ['ราคา'],
  link: ['Link', 'ลิงก์', 'ลิ้งค์', 'หลักฐาน'],
  expireDate: ['วันหมดอายุ'],
  status: ['สถานะ'],
};

/** หัวคอลัมน์ในชีต กรอก คชจ */
const EXP_FIELDS = {
  seq: ['No.', 'No', 'ลำดับ'],
  phone: ['Phone Number', 'หมายเลข'],
  network: ['Network', 'เครือข่าย'],
  type: ['Type', 'ประเภท'],
  branch: ['Branch', 'สาขา'],
  user: ['User', 'ผู้ใช้งาน'],
  date: ['วันที่โอน', 'วันที่'],
  amount: ['จำนวนเงิน', 'Amount'],
};

const SIM_MARKERS = ['หมายเลข'];
const EXP_MARKERS = ['Phone Number', 'หมายเลข'];
const DATE_KEYS = ['startDate', 'expireDate'];

/** สถานะที่ระบบคำนวณให้ (ไม่ได้เขียนลงชีต) */
const LIFECYCLE_LABELS = {
  active: 'ใช้งานปกติ',
  due: 'ใกล้ถึงรอบเติมเงิน',
  overdue: 'เลยกำหนดเติมเงิน',
  renewSoon: 'ใกล้ครบปี',
  renew: 'ครบปี ต้องซื้อซิมใหม่',
  inactive: 'ไม่ได้ใช้งาน',
  unknown: 'ไม่มีข้อมูลการใช้',
  cancelled: 'ยกเลิกแล้ว',
};
const IN_USE_CODES = ['active', 'due', 'overdue', 'renewSoon', 'renew'];
const ALERT_CODES = ['overdue', 'due', 'renew', 'renewSoon'];

const TH_MONTH_MAP = {
  'มค': 1, 'มกราคม': 1, 'กพ': 2, 'กุมภาพันธ์': 2, 'มีค': 3, 'มีนาคม': 3,
  'เมย': 4, 'เมษายน': 4, 'พค': 5, 'พฤษภาคม': 5, 'มิย': 6, 'มิถุนายน': 6,
  'กค': 7, 'กรกฎาคม': 7, 'สค': 8, 'สิงหาคม': 8, 'กย': 9, 'กันยายน': 9,
  'ตค': 10, 'ตุลาคม': 10, 'พย': 11, 'พฤศจิกายน': 11, 'ธค': 12, 'ธันวาคม': 12,
};

/* ================================================================
 * Web App entry points
 * ================================================================ */

/**
 * GET ?action=all (ค่าเริ่มต้น) | sims | expenses | summary | ping
 */
function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    const action = String(p.action || 'all');
    if (action === 'ping') return ok_({ pong: true });

    ensureSimColumns();
    if (action === 'expenses') return ok_({ expenses: readExpenses_() });

    const sims = readSims_();
    const expenses = readExpenses_();
    attachLifecycle_(sims, expenses);
    if (action === 'sims') return ok_({ sims: sims });
    const summary = computeSummary_(sims, expenses);
    if (action === 'summary') return ok_({ summary: summary });
    return ok_({ sims: sims, expenses: expenses, summary: summary });
  } catch (err) {
    return fail_(err);
  }
}

/**
 * POST body (JSON string, Content-Type: text/plain;charset=utf-8)
 *   { action: 'addSim',          data: { phone, network, type, ... } }
 *   { action: 'updateSim',       data: { rowIndex, originalPhone, fields: { ... } } }
 *   { action: 'addExpense',      data: { phone, date: 'yyyy-MM-dd', amount, network?, type?, branch?, user? } }
 *   { action: 'addExpenseBatch', data: { date?, amount?, items: [{ phone, amount?, date? }] } }
 *   { action: 'replaceSim',      data: { oldRowIndex, oldPhone, sim: { ... }, recordExpense? } }
 *   { action: 'importSims',      data: { items: [{ phone, ... }], mode: 'skip' | 'update' } }
 *   { action: 'importExpenses',  data: { items: [{ phone, date, amount, ... }] } }
 *   { action: 'ensureColumns' }
 *   addSim / replaceSim รองรับ recordExpense: true เพื่อบันทึกค่าซื้อซิม (ราคา) ลงชีต กรอก คชจ ด้วย
 */
function doPost(e) {
  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return fail_(new Error('ข้อมูลที่ส่งมาไม่ใช่ JSON'));
  }

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
    ensureSimColumns();
    const data = body.data || {};
    let result;
    switch (body.action) {
      case 'addSim': result = addSimWithExpense_(data); break;
      case 'replaceSim': result = replaceSim_(data); break;
      case 'updateSim': result = updateSim_(data); break;
      case 'addExpense': result = addExpenses_([data]); break;
      case 'addExpenseBatch': result = addExpenseBatch_(data); break;
      case 'importSims': result = importSims_(data); break;
      case 'importExpenses': result = importExpenses_(data); break;
      case 'ensureColumns': result = ensureSimColumns(); break;
      default: throw new Error('ไม่รู้จักคำสั่ง: ' + body.action);
    }
    SpreadsheetApp.flush();
    return ok_(result);
  } catch (err) {
    return fail_(err);
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}

function ok_(data) {
  return json_({ ok: true, data: data, serverTime: new Date().toISOString() });
}

function fail_(err) {
  console.error(err && err.stack ? err.stack : err);
  return json_({ ok: false, error: (err && err.message) || String(err) });
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ================================================================
 * Spreadsheet helpers
 * ================================================================ */

let SS_CACHE_ = null;

function ss_() {
  if (SS_CACHE_) return SS_CACHE_;
  if (CONFIG.SPREADSHEET_ID) {
    try {
      SS_CACHE_ = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
      return SS_CACHE_;
    } catch (err) {
      console.warn('openById failed, falling back to active spreadsheet: ' + err);
    }
  }
  SS_CACHE_ = SpreadsheetApp.getActiveSpreadsheet();
  if (!SS_CACHE_) throw new Error('เปิด Google Sheet ไม่ได้ ตรวจสอบ SPREADSHEET_ID และสิทธิ์การเข้าถึง');
  return SS_CACHE_;
}

function sheet_(name) {
  const sh = ss_().getSheetByName(name);
  if (!sh) throw new Error('ไม่พบชีต "' + name + '"');
  return sh;
}

function norm_(s) {
  return String(s == null ? '' : s).trim().toLowerCase();
}

/** หาแถวหัวตาราง (สแกน 15 แถวแรก) เพราะชีตจริงมีแถวว่างอยู่ด้านบน */
function readHeader_(sh, markers) {
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const scanRows = Math.min(Math.max(sh.getLastRow(), 1), 15);
  const grid = sh.getRange(1, 1, scanRows, lastCol).getDisplayValues();
  const wanted = markers.map(norm_);
  for (let r = 0; r < grid.length; r++) {
    const row = grid[r].map(function (v) { return String(v).trim(); });
    if (row.some(function (v) { return wanted.indexOf(norm_(v)) !== -1; })) {
      return { row: r + 1, headers: row, lastCol: lastCol };
    }
  }
  throw new Error('ไม่พบแถวหัวตารางในชีต "' + sh.getName() + '"');
}

function colMap_(headers, fields) {
  const normed = headers.map(norm_);
  const map = {};
  Object.keys(fields).forEach(function (key) {
    map[key] = 0;
    const cands = fields[key];
    for (let i = 0; i < cands.length; i++) {
      const idx = normed.indexOf(norm_(cands[i]));
      if (idx !== -1) { map[key] = idx + 1; break; }
    }
  });
  return map;
}

function meta_(name, fields, markers) {
  const sh = sheet_(name);
  const h = readHeader_(sh, markers);
  return { sh: sh, headerRow: h.row, lastCol: h.lastCol, headers: h.headers, col: colMap_(h.headers, fields) };
}

/**
 * เพิ่มคอลัมน์ "วันหมดอายุ" และ "สถานะ" ต่อท้ายชีต data หากยังไม่มี
 * ไม่ย้าย/ไม่แทรกคอลัมน์เดิม จึงไม่กระทบข้อมูลที่มีอยู่
 */
function ensureSimColumns() {
  const sh = sheet_(CONFIG.SIM_SHEET);
  const h = readHeader_(sh, SIM_MARKERS);
  const normed = h.headers.map(norm_);
  const needed = [CONFIG.EXPIRE_HEADER, CONFIG.STATUS_HEADER].filter(function (n) {
    return normed.indexOf(norm_(n)) === -1;
  });
  if (!needed.length) return { added: [], headerRow: h.row };

  let lastHeader = 0;
  h.headers.forEach(function (v, i) { if (v) lastHeader = i + 1; });
  // ใช้คอลัมน์ถัดจากคอลัมน์สุดท้ายที่มีข้อมูล เพื่อไม่ให้เขียนทับข้อมูลใดๆ
  let col = Math.max(lastHeader, sh.getLastColumn());
  const lastRow = Math.max(sh.getLastRow(), h.row);

  needed.forEach(function (name) {
    col += 1;
    if (col > sh.getMaxColumns()) sh.insertColumnAfter(sh.getMaxColumns());
    const cell = sh.getRange(h.row, col);
    if (col > 1) {
      sh.getRange(h.row, col - 1).copyTo(cell, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    }
    cell.setValue(name);
    if (name === CONFIG.EXPIRE_HEADER && lastRow > h.row) {
      sh.getRange(h.row + 1, col, lastRow - h.row, 1).setNumberFormat(CONFIG.DATE_FORMAT);
    }
  });
  SpreadsheetApp.flush();
  return { added: needed, headerRow: h.row };
}

/* ================================================================
 * Value normalisers
 * ================================================================ */

function digits_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number') v = v.toFixed(0);
  return String(v).replace(/\D/g, '');
}

/** เติม 0 นำหน้าเบอร์ที่ถูกเก็บเป็นตัวเลข (9 หลักมือถือ / 8 หลักเบอร์บ้าน) */
function formatPhone_(v) {
  let d = digits_(v);
  if (!d) return '';
  if ((d.length === 9 || d.length === 8) && d.charAt(0) !== '0') d = '0' + d;
  return d;
}

function phoneKey_(v) {
  return digits_(v).replace(/^0+/, '');
}

function text_(v) {
  if (v === true) return 'TRUE';      // เครือข่าย TRUE อาจถูกแปลงเป็น boolean
  if (v === false) return 'FALSE';
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return Utilities.formatDate(v, CONFIG.TZ, 'dd/MM/yyyy');
  return String(v).trim();
}

function num_(v) {
  if (typeof v === 'number') return isFinite(v) ? v : '';
  const s = String(v == null ? '' : v).replace(/,/g, '').trim();
  if (!s) return '';
  const n = parseFloat(s);
  return isNaN(n) ? '' : n;
}

function pad2_(n) { return (n < 10 ? '0' : '') + n; }

function isoFromParts_(y, m, d) {
  if (!(y > 1900 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return '';
  const dt = new Date(y, m - 1, d);
  if (dt.getMonth() !== m - 1) return '';
  return y + '-' + pad2_(m) + '-' + pad2_(d);
}

function fixYear_(y) {
  if (y < 100) return y >= 60 ? y + 2500 - 543 : 2000 + y; // 67 = พ.ศ.2567, 24 = ค.ศ.2024
  if (y > 2400) return y - 543;                             // ปี พ.ศ. 4 หลัก
  return y;
}

/** แปลงค่าวันที่ทุกรูปแบบในชีต (Date, 07/พ.ย./67, 29 พ.ย. 24, 9/1/2025, 2025-01-09) เป็น yyyy-MM-dd */
function toIso_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (v instanceof Date) return isNaN(v.getTime()) ? '' : Utilities.formatDate(v, CONFIG.TZ, 'yyyy-MM-dd');
  if (typeof v === 'number') {
    if (v > 20000 && v < 80000) { // Sheets serial date
      return Utilities.formatDate(new Date(Date.UTC(1899, 11, 30) + v * 86400000), 'UTC', 'yyyy-MM-dd');
    }
    return '';
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return isoFromParts_(fixYear_(+m[1]), +m[2], +m[3]);

  const noDots = s.replace(/\./g, '');
  m = noDots.match(/^(\d{1,2})[\s\/-]*([\u0E00-\u0E7F]+)[\s\/-]*(\d{2,4})$/);
  if (m && TH_MONTH_MAP[m[2]]) return isoFromParts_(fixYear_(+m[3]), TH_MONTH_MAP[m[2]], +m[1]);

  m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
  if (m) return isoFromParts_(fixYear_(+m[3]), +m[2], +m[1]); // วัน/เดือน/ปี
  return '';
}

function isoToDate_(iso) {
  const s = toIso_(iso);
  if (!s) return '';
  const p = s.split('-').map(Number);
  return new Date(p[0], p[1] - 1, p[2]);
}

function todayIso_() {
  return Utilities.formatDate(new Date(), CONFIG.TZ, 'yyyy-MM-dd');
}

function daysBetween_(fromIso, toIso) {
  const a = fromIso.split('-').map(Number);
  const b = toIso.split('-').map(Number);
  return Math.round((Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2])) / 86400000);
}

function addDaysIso_(iso, n) {
  const p = iso.split('-').map(Number);
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n));
  return Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd');
}

function normalizeNetwork_(v) {
  const s = text_(v);
  if (!s) return 'ไม่ระบุ';
  const u = s.toUpperCase().replace(/\s+/g, '');
  if (u.indexOf('CAT') !== -1 || u === 'NT' || u.indexOf('(NT)') !== -1) return 'NT (CAT)';
  if (u.indexOf('TRUE') === 0) return 'TRUE';
  if (u.indexOf('DTAC') !== -1) return 'DTAC';
  if (u.indexOf('AIS') !== -1) return 'AIS';
  return s;
}

/** บริษัทใช้ 2 แบบ: รายปี และ เติมเงิน (รอบ 30 วัน) — ค่าอื่นในชีตเดิมถือเป็นรอบรายเดือน */
function normalizeType_(v) {
  const s = text_(v);
  return s.indexOf('รายปี') !== -1 ? 'รายปี' : 'เติมเงิน';
}

function isCancelled_(status) {
  return /ยกเลิก|ระงับ|เลิกใช้|ปิดเบอร์|ปิดซิม/.test(String(status || ''));
}

function addYearsIso_(iso, n) {
  const p = iso.split('-').map(Number);
  const d = new Date(Date.UTC(p[0] + n, p[1] - 1, p[2]));
  return Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd');
}

/**
 * คำนวณสถานะการใช้งานของซิม
 *   เติมเงิน : รอบถัดไป = วันเติมล่าสุด + 30 วัน, เลยรอบเกิน (365-30) วัน = ไม่ได้ใช้งาน
 *   รายปี    : ครบปี = วันหมดอายุที่กรอก หรือ วันเริ่มใช้ + 1 ปี, ครบปีแล้วต้องซื้อซิมใหม่เบอร์ใหม่
 */
function computeLifecycle_(s, lastPayIso, today) {
  const yearly = normalizeType_(s.type) === 'รายปี';
  const start = s.startDate || '';
  const lastPay = lastPayIso || '';
  const lastActivity = [lastPay, start].filter(function (x) { return !!x; }).sort().pop() || '';
  let due = '';
  if (yearly) {
    const anchor = start || lastPay;
    due = s.expireDate || (anchor ? addYearsIso_(anchor, 1) : '');
  } else {
    due = lastPay ? addDaysIso_(lastPay, CONFIG.MONTHLY_CYCLE_DAYS)
      : (s.expireDate || (start ? addDaysIso_(start, CONFIG.MONTHLY_CYCLE_DAYS) : ''));
  }
  const d = due ? daysBetween_(today, due) : null;
  let code;
  if (isCancelled_(s.status)) code = 'cancelled';
  else if (d === null) code = 'unknown';
  else if (yearly) {
    code = d < -CONFIG.RENEW_GRACE_DAYS ? 'inactive' : d < 0 ? 'renew' : d <= CONFIG.RENEW_NOTICE_DAYS ? 'renewSoon' : 'active';
  } else {
    code = d < -(CONFIG.INACTIVE_DAYS - CONFIG.MONTHLY_CYCLE_DAYS) ? 'inactive' : d < 0 ? 'overdue' : d <= CONFIG.DUE_WINDOW_DAYS ? 'due' : 'active';
  }
  return {
    code: code, label: LIFECYCLE_LABELS[code], yearly: yearly,
    dueDate: due, daysToDue: d, lastActivity: lastActivity, lastPayment: lastPay,
  };
}

function lastPaymentMap_(expenses) {
  const map = {};
  expenses.forEach(function (e) {
    if (!e.date) return;
    const k = phoneKey_(e.phone);
    if (!map[k] || e.date > map[k].date) map[k] = { date: e.date, amount: Number(e.amount) || 0 };
  });
  return map;
}

function attachLifecycle_(sims, expenses) {
  const today = todayIso_();
  const lastPay = lastPaymentMap_(expenses);
  sims.forEach(function (s) {
    const lp = lastPay[phoneKey_(s.phone)];
    s.lifecycle = computeLifecycle_(s, lp ? lp.date : '', today);
  });
  return sims;
}

/* ================================================================
 * Readers
 * ================================================================ */

function readSims_() {
  const m = meta_(CONFIG.SIM_SHEET, SIM_FIELDS, SIM_MARKERS);
  const lastRow = m.sh.getLastRow();
  if (lastRow <= m.headerRow) return [];
  const values = m.sh.getRange(m.headerRow + 1, 1, lastRow - m.headerRow, m.lastCol).getValues();
  const out = [];
  values.forEach(function (r, i) {
    const get = function (k) { return m.col[k] ? r[m.col[k] - 1] : ''; };
    const phone = formatPhone_(get('phone'));
    if (!phone) return;
    const link = text_(get('link'));
    const note = text_(get('note'));
    const rawStatus = text_(get('status'));
    let status = rawStatus;
    if (!status) status = /ยกเลิก/.test(link + ' ' + note) ? 'ยกเลิก' : CONFIG.DEFAULT_STATUS;
    out.push({
      rowIndex: m.headerRow + 1 + i,
      seq: text_(get('seq')),
      phone: phone,
      type: text_(get('type')),
      network: text_(get('network')),
      registrant: text_(get('registrant')),
      user: text_(get('user')),
      usage: text_(get('usage')),
      branch: text_(get('branch')),
      recorder: text_(get('recorder')),
      note: note,
      startDate: toIso_(get('startDate')),
      startDateText: text_(get('startDate')),
      promotion: text_(get('promotion')),
      price: num_(get('price')),
      link: link,
      expireDate: toIso_(get('expireDate')),
      status: status,
      statusInferred: !rawStatus,
    });
  });
  return out;
}

function readExpenses_() {
  const m = meta_(CONFIG.EXP_SHEET, EXP_FIELDS, EXP_MARKERS);
  const lastRow = m.sh.getLastRow();
  if (lastRow <= m.headerRow) return [];
  const values = m.sh.getRange(m.headerRow + 1, 1, lastRow - m.headerRow, m.lastCol).getValues();
  const out = [];
  values.forEach(function (r, i) {
    const get = function (k) { return m.col[k] ? r[m.col[k] - 1] : ''; };
    const phone = formatPhone_(get('phone'));
    const amount = num_(get('amount'));
    if (!phone && amount === '') return;
    out.push({
      rowIndex: m.headerRow + 1 + i,
      seq: text_(get('seq')),
      phone: phone,
      network: text_(get('network')),
      type: text_(get('type')),
      branch: text_(get('branch')),
      user: text_(get('user')),
      date: toIso_(get('date')),
      dateText: text_(get('date')),
      amount: amount === '' ? 0 : amount,
    });
  });
  return out;
}

/* ================================================================
 * Summary for dashboard
 * ================================================================ */

function computeSummary_(sims, expenses) {
  const today = todayIso_();
  const thisYear = today.slice(0, 4);
  const thisMonth = today.slice(0, 7);
  if (sims.length && !sims[0].lifecycle) attachLifecycle_(sims, expenses);
  const simMap = {};
  sims.forEach(function (s) {
    const k = phoneKey_(s.phone);
    if (!simMap[k] || simMap[k].lifecycle.code === 'cancelled') simMap[k] = s;
  });

  const add = function (obj, key, val) { obj[key] = Math.round(((obj[key] || 0) + val) * 100) / 100; };
  const byMonth = {}, byYear = {}, byNetwork = {}, byBranch = {}, byUsage = {};
  let total = 0, yearTotal = 0, monthTotal = 0;

  expenses.forEach(function (e) {
    const amt = Number(e.amount) || 0;
    const sim = simMap[phoneKey_(e.phone)];
    total += amt;
    if (e.date) {
      add(byMonth, e.date.slice(0, 7), amt);
      add(byYear, e.date.slice(0, 4), amt);
      if (e.date.slice(0, 4) === thisYear) yearTotal += amt;
      if (e.date.slice(0, 7) === thisMonth) monthTotal += amt;
    }
    add(byNetwork, normalizeNetwork_(e.network || (sim && sim.network)), amt);
    add(byBranch, e.branch || (sim && sim.branch) || 'ไม่ระบุ', amt);
    add(byUsage, (sim && sim.usage) || 'ไม่ระบุ', amt);
  });

  const simByLifecycle = {}, simByNetwork = {}, simByUsage = {}, simByBranch = {}, simByType = {};
  const inc = function (obj, key) { obj[key] = (obj[key] || 0) + 1; };
  const alerts = [];
  let inUse = 0;

  sims.forEach(function (s) {
    const lc = s.lifecycle;
    inc(simByLifecycle, lc.code);
    if (IN_USE_CODES.indexOf(lc.code) === -1) return;
    inUse += 1;
    inc(simByNetwork, normalizeNetwork_(s.network));
    inc(simByUsage, s.usage || 'ไม่ระบุ');
    inc(simByBranch, s.branch || 'ไม่ระบุ');
    inc(simByType, normalizeType_(s.type));
    if (ALERT_CODES.indexOf(lc.code) !== -1) {
      alerts.push({ kind: lc.code, label: lc.label, phone: s.phone, rowIndex: s.rowIndex, dueDate: lc.dueDate, days: lc.daysToDue });
    }
  });
  alerts.sort(function (a, b) { return a.days - b.days; });

  return {
    today: today,
    rules: {
      monthlyCycleDays: CONFIG.MONTHLY_CYCLE_DAYS, dueWindowDays: CONFIG.DUE_WINDOW_DAYS,
      renewNoticeDays: CONFIG.RENEW_NOTICE_DAYS, renewGraceDays: CONFIG.RENEW_GRACE_DAYS, inactiveDays: CONFIG.INACTIVE_DAYS,
    },
    totals: {
      sims: sims.length,
      inUseSims: inUse,
      expenseAll: Math.round(total * 100) / 100,
      expenseThisYear: Math.round(yearTotal * 100) / 100,
      expenseThisMonth: Math.round(monthTotal * 100) / 100,
      alerts: alerts.length,
    },
    expenseByMonth: byMonth,
    expenseByYear: byYear,
    expenseByNetwork: byNetwork,
    expenseByBranch: byBranch,
    expenseByUsage: byUsage,
    simByLifecycle: simByLifecycle,
    simByNetwork: simByNetwork,
    simByUsage: simByUsage,
    simByBranch: simByBranch,
    simByType: simByType,
    alerts: alerts,
  };
}

/* ================================================================
 * Writers
 * ================================================================ */

function toCell_(key, v) {
  if (key === 'phone') return formatPhone_(v);
  if (DATE_KEYS.indexOf(key) !== -1) return v ? isoToDate_(v) : '';
  if (key === 'price') {
    const n = num_(v);
    return n === '' ? '' : n;
  }
  return v === null || v === undefined ? '' : String(v).trim();
}

function addSim_(d) {
  const m = meta_(CONFIG.SIM_SHEET, SIM_FIELDS, SIM_MARKERS);
  if (!m.col.phone) throw new Error('ไม่พบคอลัมน์ "หมายเลข" ในชีต data');
  const phone = formatPhone_(d.phone);
  if (digits_(phone).length < 8) throw new Error('หมายเลขไม่ถูกต้อง (ต้องมีอย่างน้อย 8 หลัก)');

  const existing = readSims_();
  const key = phoneKey_(phone);
  const dup = existing.filter(function (s) { return phoneKey_(s.phone) === key && s.status !== 'ยกเลิก'; });
  if (dup.length && !d.allowDuplicate) throw new Error('หมายเลข ' + phone + ' มีอยู่ในทะเบียนแล้ว (แถว ' + dup[0].rowIndex + ')');

  const maxSeq = existing.reduce(function (mx, s) { return Math.max(mx, parseInt(s.seq, 10) || 0); }, 0);
  const sh = m.sh;
  const row = Math.max(sh.getLastRow(), m.headerRow) + 1;
  if (row > sh.getMaxRows()) sh.insertRowAfter(sh.getMaxRows());
  if (row - 1 > m.headerRow) {
    sh.getRange(row - 1, 1, 1, m.lastCol)
      .copyTo(sh.getRange(row, 1, 1, m.lastCol), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  }

  const rec = Object.assign({}, d, { seq: maxSeq + 1, phone: phone });
  if (!rec.status) rec.status = CONFIG.DEFAULT_STATUS;
  const vals = [];
  for (let i = 0; i < m.lastCol; i++) vals.push('');
  Object.keys(SIM_FIELDS).forEach(function (k) {
    if (m.col[k] && Object.prototype.hasOwnProperty.call(rec, k)) vals[m.col[k] - 1] = toCell_(k, rec[k]);
  });
  if (m.col.seq) vals[m.col.seq - 1] = maxSeq + 1;

  sh.getRange(row, m.col.phone).setNumberFormat('@'); // เก็บเลข 0 นำหน้า
  DATE_KEYS.forEach(function (k) { if (m.col[k]) sh.getRange(row, m.col[k]).setNumberFormat(CONFIG.DATE_FORMAT); });
  sh.getRange(row, 1, 1, m.lastCol).setValues([vals]);
  return { rowIndex: row, phone: phone, seq: maxSeq + 1 };
}

function updateSim_(d) {
  const m = meta_(CONFIG.SIM_SHEET, SIM_FIELDS, SIM_MARKERS);
  const row = parseInt(d.rowIndex, 10);
  if (!(row > m.headerRow) || row > m.sh.getLastRow()) throw new Error('ไม่พบแถวที่ต้องการแก้ไข');
  const current = m.sh.getRange(row, m.col.phone).getValue();
  if (phoneKey_(current) !== phoneKey_(d.originalPhone)) {
    throw new Error('ข้อมูลในแถวนี้ถูกแก้ไขจากที่อื่น กรุณาโหลดข้อมูลใหม่ก่อนบันทึก');
  }
  const fields = d.fields || {};
  if (Object.prototype.hasOwnProperty.call(fields, 'phone')) {
    const p = formatPhone_(fields.phone);
    if (digits_(p).length < 8) throw new Error('หมายเลขไม่ถูกต้อง');
    const clash = readSims_().filter(function (s) {
      return s.rowIndex !== row && phoneKey_(s.phone) === phoneKey_(p) && s.status !== 'ยกเลิก';
    });
    if (clash.length) throw new Error('หมายเลข ' + p + ' ซ้ำกับแถว ' + clash[0].rowIndex);
  }

  const updated = [];
  Object.keys(fields).forEach(function (k) {
    if (!SIM_FIELDS[k] || !m.col[k] || k === 'seq') return;
    const cell = m.sh.getRange(row, m.col[k]);
    if (k === 'phone') cell.setNumberFormat('@');
    if (DATE_KEYS.indexOf(k) !== -1 && fields[k]) cell.setNumberFormat(CONFIG.DATE_FORMAT);
    cell.setValue(toCell_(k, fields[k]));
    updated.push(k);
  });
  return { rowIndex: row, updated: updated };
}

/** เพิ่มซิม และ (ถ้าเลือก) บันทึกค่าซื้อซิมเป็นค่าใช้จ่าย */
function addSimWithExpense_(d) {
  const res = addSim_(d);
  const price = num_(d.price);
  if (d.recordExpense && price !== '' && price > 0) {
    res.expense = addExpenses_([{ phone: res.phone, amount: price, date: d.startDate || todayIso_() }]);
  }
  return res;
}

/**
 * ซิมรายปีครบรอบ: ซื้อซิมใหม่ (เบอร์ใหม่) แทนเบอร์เดิม
 *   1) ตรวจว่าแถวเดิมยังเป็นเบอร์เดิม  2) เพิ่มซิมใหม่  3) เปลี่ยนเบอร์เดิมเป็น "ยกเลิก" พร้อมหมายเหตุ
 */
function replaceSim_(d) {
  const m = meta_(CONFIG.SIM_SHEET, SIM_FIELDS, SIM_MARKERS);
  const oldRow = parseInt(d.oldRowIndex, 10);
  if (!(oldRow > m.headerRow) || oldRow > m.sh.getLastRow()) throw new Error('ไม่พบแถวของเบอร์เดิม');
  const oldPhone = m.sh.getRange(oldRow, m.col.phone).getValue();
  if (phoneKey_(oldPhone) !== phoneKey_(d.oldPhone)) {
    throw new Error('ข้อมูลเบอร์เดิมถูกแก้ไขจากที่อื่น กรุณาโหลดข้อมูลใหม่');
  }
  const sim = Object.assign({}, d.sim || {});
  if (!sim.note) sim.note = 'แทนเบอร์เดิม ' + formatPhone_(oldPhone);
  const added = addSimWithExpense_(Object.assign(sim, { recordExpense: !!d.recordExpense }));

  const stampTxt = Utilities.formatDate(new Date(), CONFIG.TZ, 'dd/MM/yyyy');
  if (m.col.status) m.sh.getRange(oldRow, m.col.status).setValue('ยกเลิก');
  if (m.col.note) {
    const cell = m.sh.getRange(oldRow, m.col.note);
    const prev = text_(cell.getValue());
    const line = 'เปลี่ยนเป็นเบอร์ใหม่ ' + added.phone + ' (' + stampTxt + ')';
    cell.setValue(prev ? prev + ' | ' + line : line);
  }
  return { oldRowIndex: oldRow, newSim: added };
}

function addExpenseBatch_(d) {
  const items = (d.items && d.items.length)
    ? d.items
    : (d.phones || []).map(function (p) { return { phone: p }; });
  if (items.length > CONFIG.MAX_BATCH) throw new Error('บันทึกได้ครั้งละไม่เกิน ' + CONFIG.MAX_BATCH + ' รายการ');
  return addExpenses_(items.map(function (it) {
    return Object.assign({}, it, {
      date: it.date || d.date,
      amount: (it.amount === undefined || it.amount === '' || it.amount === null) ? d.amount : it.amount,
    });
  }));
}

function addExpenses_(items) {
  if (!items || !items.length) throw new Error('ไม่มีรายการให้บันทึก');
  const m = meta_(CONFIG.EXP_SHEET, EXP_FIELDS, EXP_MARKERS);
  const sh = m.sh;
  const simMap = {};
  readSims_().forEach(function (s) {
    const k = phoneKey_(s.phone);
    if (!simMap[k] || simMap[k].status === 'ยกเลิก') simMap[k] = s;
  });

  const errors = [];
  const rows = items.map(function (it, i) {
    const phone = formatPhone_(it.phone);
    const amount = num_(it.amount);
    const iso = toIso_(it.date);
    const label = 'รายการที่ ' + (i + 1) + (phone ? ' (' + phone + ')' : '');
    if (!phone) errors.push(label + ': ไม่มีหมายเลข');
    if (amount === '' || !(amount > 0)) errors.push(label + ': จำนวนเงินต้องมากกว่า 0');
    if (!iso) errors.push(label + ': วันที่ไม่ถูกต้อง');
    const sim = simMap[phoneKey_(phone)] || {};
    return {
      phone: phone,
      network: it.network || sim.network || '',
      type: it.type || sim.type || '',
      branch: it.branch || sim.branch || '',
      user: it.user || sim.user || '',
      date: iso,
      amount: amount,
    };
  });
  if (errors.length) throw new Error(errors.slice(0, 5).join('\n') + (errors.length > 5 ? '\n…' : ''));

  const lastRow = sh.getLastRow();
  let maxSeq = 0;
  if (m.col.seq && lastRow > m.headerRow) {
    sh.getRange(m.headerRow + 1, m.col.seq, lastRow - m.headerRow, 1).getValues().forEach(function (r) {
      const n = parseInt(r[0], 10);
      if (n > maxSeq) maxSeq = n;
    });
  }

  const start = Math.max(lastRow, m.headerRow) + 1;
  const n = rows.length;
  const missing = start + n - 1 - sh.getMaxRows();
  if (missing > 0) sh.insertRowsAfter(sh.getMaxRows(), missing);

  if (lastRow > m.headerRow) {
    sh.getRange(lastRow, 1, 1, m.lastCol)
      .copyTo(sh.getRange(start, 1, n, m.lastCol), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  }
  if (m.col.phone) sh.getRange(start, m.col.phone, n, 1).setNumberFormat('@');
  if (m.col.date) {
    const fmt = lastRow > m.headerRow ? sh.getRange(lastRow, m.col.date).getNumberFormat() : '';
    if (!fmt || fmt === '@' || /general/i.test(fmt)) {
      sh.getRange(start, m.col.date, n, 1).setNumberFormat(CONFIG.DATE_FORMAT);
    }
  }

  const values = rows.map(function (r, i) {
    const v = [];
    for (let c = 0; c < m.lastCol; c++) v.push('');
    const put = function (k, val) { if (m.col[k]) v[m.col[k] - 1] = val; };
    put('seq', maxSeq + 1 + i);
    put('phone', r.phone);
    put('network', r.network);
    put('type', r.type);
    put('branch', r.branch);
    put('user', r.user);
    put('date', isoToDate_(r.date));
    put('amount', r.amount);
    return v;
  });
  sh.getRange(start, 1, n, m.lastCol).setValues(values);
  return { added: n, firstRow: start, items: rows };
}

/* ================================================================
 * Import from Excel (bulk)
 * ================================================================ */

/**
 * นำเข้าทะเบียนซิมหลายแถวในครั้งเดียว
 *   mode 'skip'   : เบอร์ที่มีในทะเบียนแล้ว ข้ามไป (ค่าเริ่มต้น)
 *   mode 'update' : เบอร์ที่มีแล้ว อัปเดตเฉพาะช่องที่ไฟล์มีค่า
 *   เบอร์ใหม่ต่อท้ายชีตด้วย setValues ครั้งเดียว และไม่บังคับใส่สถานะ (ปล่อยให้ระบบคำนวณ)
 */
function importSims_(d) {
  const items = d.items || [];
  if (!items.length) throw new Error('ไม่มีรายการให้นำเข้า');
  if (items.length > CONFIG.MAX_BATCH) throw new Error('นำเข้าได้ครั้งละไม่เกิน ' + CONFIG.MAX_BATCH + ' แถว');
  const mode = d.mode === 'update' ? 'update' : 'skip';
  const m = meta_(CONFIG.SIM_SHEET, SIM_FIELDS, SIM_MARKERS);
  if (!m.col.phone) throw new Error('ไม่พบคอลัมน์ "หมายเลข" ในชีต data');
  const sh = m.sh;

  const existing = readSims_();
  const byKey = {};
  existing.forEach(function (s) {
    const k = phoneKey_(s.phone);
    if (!byKey[k] || isCancelled_(byKey[k].status)) byKey[k] = s;
  });
  let maxSeq = existing.reduce(function (mx, s) { return Math.max(mx, parseInt(s.seq, 10) || 0); }, 0);

  const seen = {};
  const toAdd = [];
  const updates = [];
  const skipped = [];
  items.forEach(function (it) {
    const phone = formatPhone_(it.phone);
    if (digits_(phone).length < 8) { skipped.push({ phone: phone, reason: 'หมายเลขไม่ถูกต้อง' }); return; }
    const k = phoneKey_(phone);
    if (seen[k]) { skipped.push({ phone: phone, reason: 'ซ้ำในไฟล์' }); return; }
    seen[k] = true;
    const rec = Object.assign({}, it, { phone: phone });
    if (byKey[k]) {
      if (mode === 'update') updates.push({ row: byKey[k].rowIndex, rec: rec });
      else skipped.push({ phone: phone, reason: 'มีในทะเบียนแล้ว' });
      return;
    }
    toAdd.push(rec);
  });

  // อัปเดตแถวเดิม: อ่านทั้งแถว รวมค่าใหม่ แล้วเขียนกลับทีเดียวต่อแถว
  updates.forEach(function (u) {
    const range = sh.getRange(u.row, 1, 1, m.lastCol);
    const vals = range.getValues()[0];
    Object.keys(SIM_FIELDS).forEach(function (k) {
      if (k === 'seq' || k === 'phone' || !m.col[k]) return;
      const v = u.rec[k];
      if (v === undefined || v === null || v === '') return;
      vals[m.col[k] - 1] = toCell_(k, v);
    });
    DATE_KEYS.forEach(function (k) { if (m.col[k] && u.rec[k]) sh.getRange(u.row, m.col[k]).setNumberFormat(CONFIG.DATE_FORMAT); });
    range.setValues([vals]);
  });

  let firstRow = null;
  if (toAdd.length) {
    const lastRow = sh.getLastRow();
    const start = Math.max(lastRow, m.headerRow) + 1;
    const n = toAdd.length;
    const missing = start + n - 1 - sh.getMaxRows();
    if (missing > 0) sh.insertRowsAfter(sh.getMaxRows(), missing);
    if (lastRow > m.headerRow) {
      sh.getRange(lastRow, 1, 1, m.lastCol)
        .copyTo(sh.getRange(start, 1, n, m.lastCol), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    }
    sh.getRange(start, m.col.phone, n, 1).setNumberFormat('@');
    DATE_KEYS.forEach(function (k) { if (m.col[k]) sh.getRange(start, m.col[k], n, 1).setNumberFormat(CONFIG.DATE_FORMAT); });
    const values = toAdd.map(function (rec) {
      const v = [];
      for (let c = 0; c < m.lastCol; c++) v.push('');
      Object.keys(SIM_FIELDS).forEach(function (k) {
        if (k !== 'seq' && m.col[k] && rec[k] !== undefined && rec[k] !== null) v[m.col[k] - 1] = toCell_(k, rec[k]);
      });
      maxSeq += 1;
      if (m.col.seq) v[m.col.seq - 1] = maxSeq;
      return v;
    });
    sh.getRange(start, 1, n, m.lastCol).setValues(values);
    firstRow = start;
  }
  return { added: toAdd.length, updated: updates.length, skipped: skipped, firstRow: firstRow };
}

/** นำเข้าค่าใช้จ่าย ข้ามรายการที่ซ้ำกับในชีต (เบอร์ + วันที่ + จำนวนเงิน ตรงกัน) */
function importExpenses_(d) {
  const items = d.items || [];
  if (!items.length) throw new Error('ไม่มีรายการให้นำเข้า');
  if (items.length > CONFIG.MAX_BATCH) throw new Error('นำเข้าได้ครั้งละไม่เกิน ' + CONFIG.MAX_BATCH + ' แถว');
  const keyOf = function (phone, iso, amount) {
    return phoneKey_(phone) + '|' + iso + '|' + Math.round((Number(amount) || 0) * 100);
  };
  const seen = {};
  if (d.skipDuplicates !== false) {
    readExpenses_().forEach(function (e) { if (e.date) seen[keyOf(e.phone, e.date, e.amount)] = true; });
  }
  const toAdd = [];
  const skipped = [];
  items.forEach(function (it) {
    const phone = formatPhone_(it.phone);
    const iso = toIso_(it.date);
    const amount = num_(it.amount);
    if (!phone || !iso || amount === '' || !(amount > 0)) {
      skipped.push({ phone: phone, reason: 'ข้อมูลไม่ครบ (เบอร์ วันที่ หรือจำนวนเงิน)' });
      return;
    }
    const k = keyOf(phone, iso, amount);
    if (d.skipDuplicates !== false && seen[k]) { skipped.push({ phone: phone, reason: 'มีรายการนี้แล้ว' }); return; }
    seen[k] = true;
    toAdd.push(Object.assign({}, it, { phone: phone, date: iso, amount: amount }));
  });
  const res = toAdd.length ? addExpenses_(toAdd) : { added: 0 };
  return { added: res.added, skipped: skipped, firstRow: res.firstRow || null };
}

/* ================================================================
 * Utilities run from the Apps Script editor / sheet menu
 * ================================================================ */

function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('RST The SIM')
      .addItem('เพิ่มคอลัมน์ วันหมดอายุ / สถานะ', 'menuEnsureColumns')
      .addItem('ตรวจสอบการเชื่อมต่อ', 'menuTest')
      .addToUi();
  } catch (ignore) {}
}

function menuEnsureColumns() {
  const r = ensureSimColumns();
  SpreadsheetApp.getUi().alert(r.added.length
    ? 'เพิ่มคอลัมน์: ' + r.added.join(', ')
    : 'มีคอลัมน์ วันหมดอายุ และ สถานะ อยู่แล้ว');
}

function menuTest() {
  const s = testSetup();
  SpreadsheetApp.getUi().alert('ซิม ' + s.sims + ' เบอร์ | รายการค่าใช้จ่าย ' + s.expenses + ' รายการ');
}

/** รันครั้งแรกจาก editor เพื่อ Authorize และตรวจสอบการอ่านข้อมูล */
function testSetup() {
  const cols = ensureSimColumns();
  const sims = readSims_();
  const expenses = readExpenses_();
  const result = { addedColumns: cols.added, sims: sims.length, expenses: expenses.length };
  console.log(JSON.stringify(result));
  console.log('ตัวอย่างซิม: ' + JSON.stringify(sims[0]));
  console.log('ตัวอย่างค่าใช้จ่าย: ' + JSON.stringify(expenses[0]));
  return result;
}