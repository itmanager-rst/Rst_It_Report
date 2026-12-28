/**
 * RST-FUEL : ระบบบันทึกขอเติมน้ำมันสาขา & สถิติการเดินรถ
 * Backend : Google Apps Script (Web App) + Google Sheets + Google Drive
 * Dev: tana.pittayatanadol
 *
 * CODE_VERSION: r11-2026-12-28-payment-type
 *
 * ─────────────────────────────────────────────────────────────
 * ① จุดที่ต้องตั้งค่า
 * ─────────────────────────────────────────────────────────────
 *  DRIVE_FOLDER_ID : ID ของโฟลเดอร์ Google Drive สำหรับเก็บรูปหลักฐาน
 *                    มาจาก URL https://drive.google.com/drive/folders/<<ID ตรงนี้>>
 *  SPREADSHEET_ID  : ID ของ Google Sheets
 *                    มาจาก URL https://docs.google.com/spreadsheets/d/<<ID ตรงนี้>>/edit
 *  APP_URL         : ลิงก์หน้าเว็บที่แนบในอีเมลแจ้งผู้อนุมัติ (เว้นว่าง = URL /exec ของ Web App นี้)
 *
 * ② ผู้ใช้เริ่มต้น (สร้างโดยฟังก์ชัน setup) : admin / admin1234  → เข้าระบบแล้วเปลี่ยนรหัสผ่านทันที
 */
const CODE_VERSION    = 'r11-2026-12-28-payment-type';
const DRIVE_FOLDER_ID = '1c7RLslcBuLPoX8zWNAeEth_b-2S1tZOD'; // โฟลเดอร์ Fuel_Request_Attachments
const SPREADSHEET_ID  = '1Q3teQzF3feMfi_1eFyDcEN0GmFf6gzK-LOKhgGJxa2s'; // ชีต RST-FUEL Database
const APP_URL         = 'https://itmanager-rst.github.io/Rst_It_Report/Fuel_Request_Attachments/index.html';
const NOTIFY_EMAIL    = true;   // ส่งอีเมลแจ้งผู้อนุมัติเมื่อมีคำขอใหม่

const SHEET_DATA   = 'FuelRequests';
const SHEET_CONFIG = 'Config';
const SHEET_USERS  = 'Users';
const TZ           = 'Asia/Bangkok';
const MAX_FILE_MB  = 8;
const SESSION_SECONDS = 6 * 60 * 60;   // อายุการล็อกอิน 6 ชั่วโมง (สูงสุดของ CacheService)

/* ─────────── สถานะคำขอ (flow) ───────────
 *  สาขาส่งคำขอ → [S_L1] ขั้นที่ 1 ตรวจสอบ+ระบุลิตร/ระดับน้ำมัน → [S_L2] ผู้อนุมัติสูงสุดเซ็น
 *  → [S_OK] สาขาเข้าเติมได้ → สาขาบันทึกลิตร/ยอดเงิน/บิล → [S_DONE]      (ปฏิเสธได้ทุกขั้น → [S_NO]) */
const S_L1   = 'รออนุมัติขั้นที่ 1';
const S_L2   = 'รออนุมัติขั้นสุดท้าย';
const S_OK   = 'อนุมัติแล้ว รอเติม';
const S_DONE = 'เติมแล้ว';
const S_NO   = 'ไม่อนุมัติ';
const S_CANCEL = 'ยกเลิก';
const LEGACY_STATUS = { 'รออนุมัติ': S_L1, 'อนุมัติ': S_OK };   // ข้อมูลจากเวอร์ชันก่อน

const FUEL_TYPES  = ['ดีเซล', 'แก๊สโซฮอล์'];               // แก้/เพิ่มได้ในชีต Config คอลัมน์หัว "FuelTypes"
const PAYMENT_TYPES = ['เครดิต', 'เงินสด'];   // เลือกตอนอนุมัติขั้นที่ 1 · ต้องตรงกับ CONFIG.PAYMENT_TYPES ใน index.html
const TANK_LEVELS = ['ขีดแดง', '1/4', '1/2', '3/4', 'เต็มถัง'];

/* ─────────── สิทธิ์ (RBAC) ─────────── */
const ROLES = ['admin', 'reviewer', 'approver', 'branch'];
const ROLE_LABEL = { admin: 'ผู้ดูแลระบบ', reviewer: 'ผู้อนุมัติขั้นที่ 1', approver: 'ผู้อนุมัติสูงสุด', branch: 'ผู้ใช้สาขา' };
const REVIEW_ROLES  = ['admin', 'reviewer'];   // อนุมัติขั้นที่ 1 (ระบุลิตร + ระดับน้ำมัน)
const APPROVE_ROLES = ['admin', 'approver'];   // อนุมัติขั้นสุดท้าย (เซ็นอนุมัติ)
const FILL_ROLES    = ['admin', 'branch', 'reviewer'];   // บันทึกผลการเติม (ผู้ดูแลอนุมัติ 1 บันทึกแทนสาขาได้)
const MEMBER_ROLES  = ['admin'];               // แก้ไข/ลบสมาชิก + เพิ่ม/แก้ไข/ลบสาขา
const MEMBER_ADD_ROLES = ['admin', 'reviewer', 'approver'];   // ดู/เพิ่มสมาชิก (ไม่ใช่ admin: เพิ่มได้เฉพาะ "ผู้ใช้สาขา" ในสาขาที่ตัวเองดูแล)
const WORK_ROLES    = ['admin', 'reviewer'];   // ถ่ายรูปส่งงานในเมนู ใบอนุมัติ (ส่งงาน)
const FILL_MAX_PHOTOS = 3;   // รูปเพิ่มเติมตอนบันทึกผลการเติม (นอกจากรูปบิล) · ต้องตรงกับ CONFIG.FILL_PHOTO_MAX ใน index.html

/** หัวตารางคำขอ (ลำดับต้องตรงกับ buildRow_ และ rowToObj_) */
const HEADERS = [
  'Timestamp',            // A  เวลาที่บันทึก
  'RefID',                // B  รหัสอ้างอิง FUEL-YYYYMMDD-####
  'RequestDate',          // C  วันที่ขอเติมน้ำมัน
  'Branch',               // D  สาขา
  'DriverName',           // E  ชื่อผู้ขับ
  'RecorderName',         // F  ชื่อผู้ลงข้อมูล
  'MileageBefore',        // G  เลขไมล์ก่อนเติม
  'LicensePlate',         // H  ทะเบียนรถ (หรือ "อื่นๆ")
  'LicensePlateOther',    // I  ทะเบียนรถอื่นๆ
  'GallonPurpose',        // J  กรณีนำแกลลอนไปเติม
  'MainDestination',      // K  จุดหมายหลัก
  'Destination1', 'Destination2', 'Destination3', 'Destination4',   // L–O
  'Destination5', 'Destination6', 'Destination7', 'Destination8',   // P–S
  'TotalDistanceKm',      // T  ระยะทางรวม (กม.)
  'MileagePhotoURL',      // U  ลิงก์รูปเลขไมล์
  'ReceiptPhotoURL',      // V  ลิงก์รูปบิล
  'Vehicle',              // W  ทะเบียนที่ใช้จริง
  'Status',               // X  รออนุมัติ / อนุมัติ / ไม่อนุมัติ
  'ApproverName',         // Y  ชื่อผู้อนุมัติ
  'ApprovedAt',           // Z  วันเวลาที่พิจารณา
  'ApprovalNote',         // AA หมายเหตุ / เหตุผล
  'SignatureURL',         // AB ลิงก์ลายเซ็นผู้อนุมัติสูงสุด
  'CreatedBy',            // AC username ผู้ส่งคำขอ
  'FuelType',             // AD ประเภทน้ำมัน
  'Origin',               // AE ต้นทาง
  'RequesterSignatureURL',// AF ลายเซ็นผู้ขอ
  'ReviewerName',         // AG ผู้อนุมัติขั้นที่ 1
  'ReviewedAt',           // AH วันเวลาอนุมัติขั้นที่ 1
  'ApprovedLiters',       // AI จำนวนลิตรที่อนุมัติให้เติม
  'TankLevel',            // AJ ระดับน้ำมันในถังก่อนเติม
  'ReviewerSignatureURL', // AK ลายเซ็นผู้อนุมัติขั้นที่ 1
  'ReviewNote',           // AL หมายเหตุขั้นที่ 1
  'FilledDate',           // AM วันที่เติมจริง
  'FilledLiters',         // AN ลิตรที่เติมจริง
  'FilledAmount',         // AO ยอดเงิน (บาท)
  'PricePerLiter',        // AP ราคาต่อลิตร (คำนวณ)
  'FilledBy',             // AQ username ผู้บันทึกผลการเติม
  'FilledAt',             // AR เวลาบันทึกผลการเติม
  'CancelledBy',          // AS ผู้ยกเลิกคำขอ
  'CancelledAt',          // AT เวลายกเลิก
  'CancelReason',         // AU เหตุผลที่ยกเลิก
  'TractorRefuel',        // AV ติ๊ก "เติมรถแทรกเตอร์" (TRUE / ว่าง)
  'TractorLiters',        // AW จำนวนลิตรที่ขอเติมรถแทรกเตอร์
  'FillPhotoURLs',        // AX รูปเพิ่มเติมตอนบันทึกผลการเติม (หลายลิงก์ คั่นด้วยขึ้นบรรทัดใหม่)
  'PaymentType'           // AY วิธีชำระเงิน (เครดิต / เงินสด) ระบุตอนอนุมัติขั้นที่ 1
];
const COL = {}; HEADERS.forEach((h, i) => COL[h] = i + 1);

/** หัวตารางสมาชิก */
const USER_HEADERS = ['Username', 'FullName', 'Role', 'Branches', 'Email', 'Active', 'PasswordHash', 'Salt', 'MustChangePassword', 'CreatedAt', 'UpdatedAt', 'LastLogin'];
const UCOL = {}; USER_HEADERS.forEach((h, i) => UCOL[h] = i + 1);

/* ─────────── สาขา (ชีต "Branches" : BranchCode | BranchName) — admin เพิ่ม/แก้ไข/ลบได้ในเมนู สมาชิก ─────────── */
const SHEET_BRANCHES  = 'Branches';
const BRANCH_HEADERS  = ['BranchCode', 'BranchName', 'CreatedAt', 'UpdatedAt'];
const DEFAULT_BRANCH_LIST = [
  ['HQ', 'สำนักงานใหญ่'], ['BR01', 'ขุขันธุ์'], ['BR02', 'เบญจลักษ์'], ['BR03', 'ศรีสะเกษ'], ['BR04', 'ศรีเมืองใหม่'],
  ['BR05', 'ตระการพืชผล'], ['BR06', 'เดชอุดม'], ['BR07', 'ริมมูล'], ['BR08', 'แจ้งสนิท'], ['BR09', 'ออฟฟิศเชียงราก (โรบอท)'],
  ['BR10', 'อำนาจเจริญ'], ['BR11', 'กุฉินารายณ์']
];
/** ชื่อสาขาเดิม → ชื่อใหม่ (ระบบเปลี่ยนให้อัตโนมัติในคำขอ/สมาชิก/รูปส่งงาน ตอนสร้างชีต Branches ครั้งแรก) */
const BRANCH_RENAME = { 'สำนักงานใหญ่อุบลราชธานี': 'สำนักงานใหญ่', 'ขุขันธ์': 'ขุขันธุ์' };
const DEFAULT_BRANCHES = DEFAULT_BRANCH_LIST.map(b => b[1]);
const DEFAULT_PLATES = ['ผธ9412อบ', 'ผน1056อบ', 'ผบ4158อบ', 'ผบ122อบ', 'ผค7701อบ', 'ผพ2961อบ', 'ผบ5053อบ', 'ผบ2961อบ', 'ผบ2960อบ', 'ผน3524อบ', 'บว5797อบ', 'ผธ8867อบ', 'บธ5829อบ', '81-4331 (รถหกล้อ)', '82-7430 (รถหกล้อ)', '83-9399 (รถหกล้อ)', '84-3992 (รถหกล้อ)'];

/* ═════════════════════ ENTRY POINTS ═════════════════════ */

/**
 * GET (ไม่มี action)     → หน้าเว็บ RST-FUEL (ไฟล์ Index.html ในโปรเจกต์ Apps Script)
 * GET ?action=checkStatus → ตรวจเวอร์ชันโค้ดที่ deploy อยู่
 * ข้อมูลอื่นทั้งหมดต้องเรียกผ่าน POST พร้อม token
 */
function doGet(e) {
  const action = e && e.parameter && e.parameter.action;
  if (!action) {
    let page;
    try { page = HtmlService.createHtmlOutputFromFile('Index'); }
    catch (_) { page = HtmlService.createHtmlOutputFromFile('index'); }
    return page.setTitle('RST-FUEL | ระบบบันทึกขอเติมน้ำมันสาขา')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }
  if (action === 'checkStatus') return json_({ ok: true, data: { codeVersion: CODE_VERSION, time: new Date().toISOString() } });
  return json_({ ok: false, error: 'กรุณาเรียกผ่าน POST' });
}

/** POST body (Content-Type: text/plain): { action, token, ... } */
function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    return json_({ ok: true, data: route_(body) });
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err), code: err.code || '' });
  }
}

/** เรียกจากหน้าเว็บที่โฮสต์บน Apps Script ผ่าน google.script.run */
function apiPost(body) {
  try { return { ok: true, data: route_(body || {}) }; }
  catch (err) { return { ok: false, error: String(err.message || err), code: err.code || '' }; }
}

function route_(body) {
  const action = body.action;
  if (action === 'login') return login_(body.username, body.password);
  if (action === 'checkStatus') return { codeVersion: CODE_VERSION };

  const user = requireUser_(body.token);
  // ยังใช้รหัสผ่านชั่วคราว → ทำรายการใดๆ ไม่ได้จนกว่าจะตั้งรหัสใหม่
  if (user.mustChangePassword && ['logout', 'me', 'changePassword', 'all'].indexOf(action) < 0) {
    const e = new Error('กรุณาตั้งรหัสผ่านใหม่ก่อนใช้งาน'); e.code = 'MUST_CHANGE'; throw e;
  }
  switch (action) {
    case 'logout':         CacheService.getScriptCache().remove('sess_' + body.token); return { done: true };
    case 'me':             return publicUser_(user);
    case 'changePassword': return changePassword_(user, body.oldPassword, body.newPassword);
    case 'all': {
      const records = scopeRecords_(user, getRecords_());
      return { config: getConfig_(), records: records, stats: buildStats_(records), me: publicUser_(user) };
    }
    case 'signature':      return getSignature_(user, body.refId, body.kind);
    case 'create':         return handleCreate_(user, body);
    case 'review':         requireRole_(user, REVIEW_ROLES); return handleReview_(user, body);
    case 'decide':         requireRole_(user, APPROVE_ROLES); return handleDecide_(user, body);
    case 'fill':           requireRole_(user, FILL_ROLES); return handleFill_(user, body);
    case 'cancel':         return handleCancel_(user, body);
    case 'workPhotos':     return listWorkPhotos_(user);
    case 'workPhoto':      requireRole_(user, WORK_ROLES); return addWorkPhoto_(user, body);
    case 'workPhotoDelete':requireRole_(user, WORK_ROLES); return deleteWorkPhoto_(user, body);
    case 'listUsers':      requireRole_(user, MEMBER_ADD_ROLES); return listUsers_(user);
    case 'saveUser':       requireRole_(user, MEMBER_ADD_ROLES); return saveUser_(user, body.user || {});
    case 'deleteUser':     requireRole_(user, MEMBER_ROLES); return deleteUser_(user, body.username);
    case 'listBranches':   requireRole_(user, MEMBER_ROLES); return listBranches_();
    case 'saveBranch':     requireRole_(user, MEMBER_ROLES); return saveBranch_(body.branch || {});
    case 'deleteBranch':   requireRole_(user, MEMBER_ROLES); return deleteBranch_(body.code);
    default: throw new Error('Unknown action: ' + action);
  }
}

/* ═════════════════════ AUTH ═════════════════════ */

function authError_(msg) { const e = new Error(msg); e.code = 'AUTH'; return e; }

function hash_(password, salt) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + password, Utilities.Charset.UTF_8);
  return bytes.map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

function login_(username, password) {
  username = str_(username, 50).toLowerCase(); password = String(password || '');
  if (!username || !password) throw new Error('กรุณากรอกชื่อผู้ใช้และรหัสผ่าน');
  const cache = CacheService.getScriptCache();
  const failKey = 'loginfail_' + Utilities.base64EncodeWebSafe(username);
  const fails = Number(cache.get(failKey) || 0);
  if (fails >= 5) throw new Error('เข้าสู่ระบบผิดหลายครั้ง กรุณารอ 15 นาที');

  const found = findUser_(username);
  if (!found || found.user.active !== true || hash_(password, found.raw[UCOL.Salt - 1]) !== found.raw[UCOL.PasswordHash - 1]) {
    cache.put(failKey, String(fails + 1), 900);
    throw new Error('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
  }
  cache.remove(failKey);
  const token = Utilities.getUuid() + Utilities.getUuid().slice(0, 8);
  cache.put('sess_' + token, username, SESSION_SECONDS);
  try { usersSheet_().getRange(found.row, UCOL.LastLogin).setValue(new Date()); } catch (_) {}
  return { token: token, user: publicUser_(found.user) };
}

function requireUser_(token) {
  if (!token) throw authError_('กรุณาเข้าสู่ระบบ');
  const cache = CacheService.getScriptCache();
  const username = cache.get('sess_' + token);
  if (!username) throw authError_('หมดเวลาการใช้งาน กรุณาเข้าสู่ระบบใหม่');
  const found = findUser_(username);
  if (!found || found.user.active !== true) { cache.remove('sess_' + token); throw authError_('บัญชีถูกปิดการใช้งาน'); }
  cache.put('sess_' + token, username, SESSION_SECONDS); // ต่ออายุ session
  return found.user;
}

function requireRole_(user, roles) {
  if (roles.indexOf(user.role) < 0) throw new Error('คุณไม่มีสิทธิ์ใช้งานส่วนนี้');
}

/** สาขาที่ผู้ใช้เห็น/จัดการได้ (null = ทุกสาขา) */
function userBranches_(user) {
  if (user.role === 'admin') return null;
  return user.branches.length ? user.branches : (user.role === 'approver' || user.role === 'reviewer' ? null : []);
}
function canBranch_(user, branch) { const b = userBranches_(user); return !b || b.indexOf(branch) >= 0; }

function changePassword_(user, oldPw, newPw) {
  const found = findUser_(user.username);
  if (hash_(String(oldPw || ''), found.raw[UCOL.Salt - 1]) !== found.raw[UCOL.PasswordHash - 1]) throw new Error('รหัสผ่านเดิมไม่ถูกต้อง');
  checkPasswordPolicy_(newPw);
  if (String(newPw) === String(oldPw)) throw new Error('รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสผ่านเดิม');
  const salt = Utilities.getUuid();
  const sh = usersSheet_();
  sh.getRange(found.row, UCOL.PasswordHash, 1, 3).setValues([[hash_(String(newPw), salt), salt, false]]);
  sh.getRange(found.row, UCOL.UpdatedAt).setValue(new Date());
  return { done: true };
}

function checkPasswordPolicy_(pw) {
  pw = String(pw || '');
  if (pw.length < 6) throw new Error('รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร');
}

/* ═════════════════════ USERS (สมาชิก) ═════════════════════ */

function usersSheet_() {
  const ss = getSS_();
  let sh = ss.getSheetByName(SHEET_USERS);
  if (!sh) {
    sh = ss.insertSheet(SHEET_USERS);
    sh.getRange(1, 1, 1, USER_HEADERS.length).setValues([USER_HEADERS])
      .setFontWeight('bold').setBackground('#171717').setFontColor('#ffffff');
    sh.setFrozenRows(1);
    sh.getRange('A:A').setNumberFormat('@');
  }
  return sh;
}

function rowToUser_(r) {
  return {
    username: String(r[UCOL.Username - 1]).trim().toLowerCase(),
    fullName: String(r[UCOL.FullName - 1] || ''),
    role: ROLES.indexOf(String(r[UCOL.Role - 1])) >= 0 ? String(r[UCOL.Role - 1]) : 'branch',
    branches: String(r[UCOL.Branches - 1] || '').split(',').map(s => s.trim()).filter(Boolean),
    email: String(r[UCOL.Email - 1] || ''),
    active: r[UCOL.Active - 1] === true || String(r[UCOL.Active - 1]).toUpperCase() === 'TRUE',
    mustChangePassword: r[UCOL.MustChangePassword - 1] === true || String(r[UCOL.MustChangePassword - 1]).toUpperCase() === 'TRUE',
    createdAt: fmtTs_(r[UCOL.CreatedAt - 1]),
    updatedAt: fmtTs_(r[UCOL.UpdatedAt - 1]),
    lastLogin: fmtTs_(r[UCOL.LastLogin - 1])
  };
}

function publicUser_(u) {
  return { username: u.username, fullName: u.fullName, role: u.role, roleLabel: ROLE_LABEL[u.role],
           branches: u.branches, email: u.email, mustChangePassword: u.mustChangePassword };
}

function allUsers_() {
  const sh = usersSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, USER_HEADERS.length).getValues()
    .map((r, i) => ({ row: i + 2, raw: r, user: rowToUser_(r) }))
    .filter(x => x.user.username);
}

function findUser_(username) {
  username = String(username || '').trim().toLowerCase();
  return allUsers_().find(x => x.user.username === username) || null;
}

/** admin เห็นทุกคน · ผู้อนุมัติที่ดูแลบางสาขา เห็นเฉพาะตัวเอง + สมาชิกที่อยู่ในสาขาที่ตัวเองดูแล */
function listUsers_(viewer) {
  const scope = viewer ? userBranches_(viewer) : null;
  return allUsers_().filter(x => !scope || x.user.username === viewer.username ||
      x.user.branches.some(b => scope.indexOf(b) >= 0)).map(x => {
    const u = x.user;
    return { username: u.username, fullName: u.fullName, role: u.role, branches: u.branches, email: u.email,
             active: u.active, mustChangePassword: u.mustChangePassword, createdAt: u.createdAt, lastLogin: u.lastLogin };
  });
}

/** เพิ่ม (isNew=true) หรือแก้ไขสมาชิก */
function saveUser_(admin, u) {
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const username = str_(u.username, 50).toLowerCase();
    if (!/^[a-z0-9._-]{3,30}$/.test(username)) throw new Error('ชื่อผู้ใช้ต้องเป็น a-z, 0-9, . _ - ยาว 3–30 ตัว');
    const role = ROLES.indexOf(u.role) >= 0 ? u.role : '';
    if (!role) throw new Error('กรุณาเลือกบทบาท');
    const fullName = str_(u.fullName, 100);
    if (!fullName) throw new Error('กรุณากรอกชื่อ-นามสกุล');
    const validBranches = getConfig_().branches;
    const branches = (Array.isArray(u.branches) ? u.branches : []).map(b => str_(b, 100)).filter(b => validBranches.indexOf(b) >= 0);
    if (role === 'branch' && !branches.length) throw new Error('ผู้ใช้สาขาต้องเลือกอย่างน้อย 1 สาขา');
    const email = str_(u.email, 120);
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('รูปแบบอีเมลไม่ถูกต้อง');
    const active = u.active !== false;

    // ผู้อนุมัติ (ไม่ใช่ admin): เพิ่มได้เฉพาะ "ผู้ใช้สาขา" ในสาขาที่ตัวเองดูแล (กันการสร้างบัญชีผู้อนุมัติมาเซ็นแทนอีกขั้น)
    if (admin.role !== 'admin') {
      if (!u.isNew) throw new Error('แก้ไขสมาชิกได้เฉพาะผู้ดูแลระบบ');
      if (role !== 'branch') throw new Error('คุณเพิ่มได้เฉพาะ "ผู้ใช้สาขา" — บทบาทอื่นให้ผู้ดูแลระบบเป็นผู้เพิ่ม');
      const scope = userBranches_(admin);
      if (scope) {
        if (!branches.length) throw new Error('กรุณาเลือกสาขาที่คุณดูแลอย่างน้อย 1 สาขา');
        const bad = branches.filter(b => scope.indexOf(b) < 0);
        if (bad.length) throw new Error('คุณไม่มีสิทธิ์ในสาขา ' + bad.join(', '));
      }
    }

    const sh = usersSheet_();
    const found = findUser_(username);
    const now = new Date();

    if (u.isNew) {
      if (found) throw new Error('มีชื่อผู้ใช้ "' + username + '" อยู่แล้ว');
      checkPasswordPolicy_(u.password);
      const salt = Utilities.getUuid();
      sh.appendRow([username, fullName, role, branches.join(', '), email, active, hash_(String(u.password), salt), salt, true, now, now, '']);
    } else {
      if (!found) throw new Error('ไม่พบผู้ใช้ ' + username);
      if (username === admin.username && (role !== 'admin' || !active)) throw new Error('ไม่สามารถลดสิทธิ์หรือปิดบัญชีของตัวเองได้');
      if (found.user.role === 'admin' && (role !== 'admin' || !active)) ensureAnotherAdmin_(username);
      sh.getRange(found.row, UCOL.FullName, 1, 5).setValues([[fullName, role, branches.join(', '), email, active]]);
      sh.getRange(found.row, UCOL.UpdatedAt).setValue(now);
      if (u.password) {
        checkPasswordPolicy_(u.password);
        const salt = Utilities.getUuid();
        sh.getRange(found.row, UCOL.PasswordHash, 1, 3).setValues([[hash_(String(u.password), salt), salt, true]]);
      }
    }
    return listUsers_(admin);
  } finally { lock.releaseLock(); }
}

function deleteUser_(admin, username) {
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    username = String(username || '').toLowerCase();
    if (username === admin.username) throw new Error('ไม่สามารถลบบัญชีของตัวเองได้');
    const found = findUser_(username);
    if (!found) throw new Error('ไม่พบผู้ใช้ ' + username);
    if (found.user.role === 'admin') ensureAnotherAdmin_(username);
    usersSheet_().deleteRow(found.row);
    return listUsers_(admin);
  } finally { lock.releaseLock(); }
}

function ensureAnotherAdmin_(exceptUsername) {
  const others = allUsers_().filter(x => x.user.role === 'admin' && x.user.active && x.user.username !== exceptUsername);
  if (!others.length) throw new Error('ต้องมีผู้ดูแลระบบที่ใช้งานได้อย่างน้อย 1 คน');
}

/* ═════════════════════ SETUP (รันใน Editor) ═════════════════════ */

/** รันครั้งแรก และทุกครั้งหลังอัปเดตโค้ด: สร้าง/อัปเกรดชีต, สร้าง admin เริ่มต้น, ขอสิทธิ์ Drive/อีเมล */
function setup() {
  const ss = getSS_();
  getDataSheet_();

  let cfg = ss.getSheetByName(SHEET_CONFIG);
  if (!cfg) {
    cfg = ss.insertSheet(SHEET_CONFIG);
    cfg.getRange(1, 1, 1, 2).setValues([['Branches', 'LicensePlates']]).setFontWeight('bold');
    const n = Math.max(DEFAULT_BRANCHES.length, DEFAULT_PLATES.length);
    const rows = [];
    for (let i = 0; i < n; i++) rows.push([DEFAULT_BRANCHES[i] || '', DEFAULT_PLATES[i] || '']);
    cfg.getRange(2, 1, n, 2).setValues(rows);
    cfg.setFrozenRows(1);
  }

  const head = cfg.getRange(1, 1, 1, Math.max(1, cfg.getLastColumn())).getDisplayValues()[0];
  if (head.indexOf('FuelTypes') < 0) {
    const c = cfg.getLastColumn() + 1;
    cfg.getRange(1, c).setValue('FuelTypes').setFontWeight('bold');
    cfg.getRange(2, c, FUEL_TYPES.length, 1).setValues(FUEL_TYPES.map(f => [f]));
  }

  usersSheet_();
  branchesSheet_();
  if (!allUsers_().some(x => x.user.role === 'admin')) {
    const salt = Utilities.getUuid(), now = new Date();
    usersSheet_().appendRow(['admin', 'ผู้ดูแลระบบ', 'admin', '', '', true, hash_('admin1234', salt), salt, true, now, now, '']);
    Logger.log('สร้างผู้ใช้ admin / admin1234 แล้ว — เข้าระบบแล้วเปลี่ยนรหัสผ่านทันที');
  }
  DriveApp.getFolderById(DRIVE_FOLDER_ID).getName();   // ขอสิทธิ์ Drive
  if (NOTIFY_EMAIL) MailApp.getRemainingDailyQuota();   // ขอสิทธิ์ส่งอีเมล
  workSheet_();
  fixTankLevels_();
  const dataHead = getDataSheet_().getRange(1, 1, 1, HEADERS.length).getDisplayValues()[0];
  const wrong = HEADERS.map((h, i) => dataHead[i] === h ? '' : colLetter_(i + 1) + ' ควรเป็น "' + h + '" แต่พบ "' + dataHead[i] + '"').filter(Boolean);
  if (wrong.length) Logger.log('⚠️ หัวตาราง FuelRequests ไม่ตรงกับโค้ด กรุณาตรวจสอบ:\n' + wrong.join('\n'));
  Logger.log('Setup เรียบร้อย (' + CODE_VERSION + '): ' + ss.getUrl());
}

/* ═════════════════════ REQUESTS ═════════════════════ */

function handleCreate_(user, body) {
  const p = validate_(body.payload || {});
  if (!canBranch_(user, p.branch)) throw new Error('คุณไม่มีสิทธิ์ส่งคำขอของสาขา ' + p.branch);
  const files = body.files || {};
  if (!files.mileage) throw new Error('กรุณาแนบรูปเข็มไมล์');
  const sig = parseSignature_(body.signature);
  if (!sig) throw new Error('กรุณาลงชื่อผู้ขอ (เซ็นชื่อ)');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  // รหัสกันส่งซ้ำจากหน้าเว็บ: เน็ตหลุดหลังบันทึกแล้วกดส่งอีกครั้ง → คืนเลขที่เดิม ไม่สร้างแถวใหม่
  const cache = CacheService.getScriptCache();
  const reqId = str_(body.requestId, 60);
  const dupKey = reqId ? 'req_' + user.username + '_' + reqId : '';
  let row, refId;
  try {
    const dup = dupKey ? cache.get(dupKey) : null;
    if (dup) return { refId: dup, status: S_L1, duplicate: true };
    const sheet = getDataSheet_();
    refId = nextRefId_(sheet);
    const mileageUrl = saveFile_(files.mileage, refId + '_mileage', p.requestDate);
    const receiptUrl = files.receipt ? saveFile_(files.receipt, refId + '_receipt', p.requestDate) : '';
    const sigUrl = saveFile_(sig, refId + '_sig_requester', p.requestDate);
    row = buildRow_(refId, p, mileageUrl, receiptUrl, user.username, sigUrl);
    sheet.appendRow(row);
    SpreadsheetApp.flush();
    if (dupKey) { try { cache.put(dupKey, refId, SESSION_SECONDS); } catch (_) {} }
  } finally {
    lock.releaseLock();
  }
  const r = rowToObj_(row);
  notify_(usersFor_(['reviewer'], r.branch), r, 'คำขอเติมน้ำมันใหม่ รออนุมัติขั้นที่ 1', 'เปิดหน้าอนุมัติ', '#approve');
  return { refId: refId, status: S_L1 };
}

/** โหลดแถวคำขอ + ตรวจสถานะ/สาขา (ใช้ภายใต้ lock) */
function loadRequest_(sh, user, refId, expectStatus) {
  const rowNo = findRowByRef_(sh, refId);
  if (!rowNo) throw new Error('ไม่พบรายการ ' + refId);
  const cur = sh.getRange(rowNo, 1, 1, HEADERS.length).getValues()[0];
  const rec = rowToObj_(cur);
  if (rec.status !== expectStatus) throw new Error('รายการนี้อยู่ในสถานะ "' + rec.status + '" แล้ว');
  if (!canBranch_(user, rec.branch)) throw new Error('คุณไม่มีสิทธิ์ในสาขา ' + rec.branch);
  return { rowNo: rowNo, rec: rec };
}

function parseSignature_(dataUrl) {
  const m = String(dataUrl || '').match(/^data:(image\/png|image\/jpeg);base64,(.+)$/);
  return m ? { name: 'sig.png', mimeType: m[1], data: m[2] } : null;
}

function setCols_(sh, rowNo, obj) {
  Object.keys(obj).forEach(k => sh.getRange(rowNo, COL[k]).setValue(obj[k]));
}

/** ขั้นที่ 1: ตรวจสอบ + ระบุจำนวนลิตรที่ให้เติม + ระดับน้ำมันในถัง */
function handleReview_(user, body) {
  const refId = str_(body.refId, 40);
  const approve = body.decision === 'approve';
  const note = str_(body.note, 500);
  const liters = Number(body.liters);
  const tank = str_(body.tankLevel, 20);
  const pay = str_(body.paymentType, 20);
  if (!approve && !note) throw new Error('กรุณาระบุเหตุผลที่ไม่อนุมัติ');
  if (approve && !(liters > 0 && liters <= 2000)) throw new Error('กรุณาระบุจำนวนลิตรที่อนุมัติให้เติม');
  if (approve && TANK_LEVELS.indexOf(tank) < 0) throw new Error('กรุณาเลือกระดับน้ำมันในถัง');
  if (approve && PAYMENT_TYPES.indexOf(pay) < 0) throw new Error('กรุณาเลือกวิธีชำระเงิน (เครดิต / เงินสด)');
  const sig = parseSignature_(body.signature);
  if (approve && !sig) throw new Error('กรุณาเซ็นชื่อก่อนอนุมัติ');

  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  let rec;
  try {
    const sh = getDataSheet_();
    const x = loadRequest_(sh, user, refId, S_L1); rec = x.rec;
    sh.getRange(x.rowNo, COL.TankLevel).setNumberFormat('@');   // กัน Sheets แปลง "1/4" เป็นวันที่
    const sigUrl = sig ? saveFile_(sig, refId + '_sig_reviewer', rec.requestDate) : '';
    const name = user.fullName || user.username, now = new Date();
    setCols_(sh, x.rowNo, {
      Status: approve ? S_L2 : S_NO, ReviewerName: name, ReviewedAt: now, ReviewNote: note, ReviewerSignatureURL: sigUrl,
      ApprovedLiters: approve ? liters : '', TankLevel: approve ? tank : '', PaymentType: approve ? pay : ''
    });
    SpreadsheetApp.flush();
    Object.assign(rec, { status: approve ? S_L2 : S_NO, reviewerName: name, reviewedAt: fmtTs_(now), reviewNote: note,
      approvedLiters: approve ? liters : 0, tankLevel: approve ? tank : '', paymentType: approve ? pay : '', hasReviewerSignature: !!sigUrl });
  } finally { lock.releaseLock(); }

  if (approve) notify_(usersFor_(['approver'], rec.branch), rec, 'รออนุมัติขั้นสุดท้าย (ผ่านขั้นที่ 1 แล้ว · ' + rec.approvedLiters + ' ลิตร)', 'เปิดหน้าอนุมัติ', '#approve');
  else notify_(requesterEmails_(rec), rec, 'คำขอไม่ได้รับอนุมัติ (ขั้นที่ 1): ' + note, 'ดูรายละเอียด', '#track');
  return rec;
}

/** ขั้นสุดท้าย: ผู้อนุมัติสูงสุดเซ็นอนุมัติ → สาขาเข้าเติมได้ */
function handleDecide_(user, body) {
  const refId = str_(body.refId, 40);
  const approve = body.decision === 'approve';
  const note = str_(body.note, 500);
  if (!approve && !note) throw new Error('กรุณาระบุเหตุผลที่ไม่อนุมัติ');
  const sig = parseSignature_(body.signature);
  if (approve && !sig) throw new Error('กรุณาเซ็นชื่อก่อนอนุมัติ');

  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  let rec;
  try {
    const sh = getDataSheet_();
    const x = loadRequest_(sh, user, refId, S_L2); rec = x.rec;
    const sigUrl = sig ? saveFile_(sig, refId + '_sig_approver', rec.requestDate) : '';
    const name = user.fullName || user.username, now = new Date();
    setCols_(sh, x.rowNo, { Status: approve ? S_OK : S_NO, ApproverName: name, ApprovedAt: now, ApprovalNote: note, SignatureURL: sigUrl });
    SpreadsheetApp.flush();
    Object.assign(rec, { status: approve ? S_OK : S_NO, approverName: name, approvedAt: fmtTs_(now), approvalNote: note, hasSignature: !!sigUrl });
  } finally { lock.releaseLock(); }

  notify_(requesterEmails_(rec), rec, approve ? 'อนุมัติแล้ว — สาขาเข้าเติมน้ำมันได้ไม่เกิน ' + rec.approvedLiters + ' ลิตร' : 'คำขอไม่ได้รับอนุมัติ: ' + note, 'เปิดใบอนุมัติ', '#track');
  if (approve) notify_(usersFor_(['reviewer'], rec.branch), rec, 'ผู้อนุมัติสูงสุดเซ็นแล้ว — กรุณาถ่ายรูปส่งงาน', 'เปิดเมนูส่งงาน', '#approved');
  return rec;
}

/** สาขาบันทึกผลการเติมจริง: วันที่ ลิตร ยอดเงิน รูปบิล */
function handleFill_(user, body) {
  const refId = str_(body.refId, 40);
  const date = str_(body.filledDate, 10);
  const liters = Math.round(Number(body.liters) * 100) / 100;
  const amount = Math.round(Number(body.amount) * 100) / 100;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('กรุณาระบุวันที่เติม');
  if (date > Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd')) throw new Error('วันที่เติมต้องไม่เกินวันนี้');
  if (!(liters > 0)) throw new Error('กรุณาระบุจำนวนลิตรที่เติม');
  if (!(amount > 0)) throw new Error('กรุณาระบุยอดเงิน (บาท)');

  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  let rec;
  try {
    const sh = getDataSheet_();
    const x = loadRequest_(sh, user, refId, S_OK); rec = x.rec;
    // เร็วสุด = วันที่ส่งคำขอ หรือวันที่เข้าเติมที่ระบุในคำขอ (แล้วแต่วันไหนมาก่อน)
    const minDate = [rec.requestDate, rec.timestamp.slice(0, 10)].filter(Boolean).sort()[0];
    if (minDate && date < minDate) throw new Error('วันที่เติมต้องไม่ก่อนวันที่ขอ (' + minDate + ')');
    if (rec.approvedLiters && liters > rec.approvedLiters + 0.5) throw new Error('เติมเกินจำนวนที่อนุมัติ (' + rec.approvedLiters + ' ลิตร)');
    if (!body.receipt && !rec.receiptPhotoUrl) throw new Error('กรุณาแนบรูปบิลน้ำมัน');
    const receiptUrl = body.receipt ? saveFile_(body.receipt, refId + '_receipt', rec.requestDate) : rec.receiptPhotoUrl;
    const ppl = Math.round(amount / liters * 100) / 100;
    const photos = (Array.isArray(body.photos) ? body.photos : []).filter(f => f && f.data).slice(0, FILL_MAX_PHOTOS);
    const photoUrls = photos.map((f, i) => saveFile_(f, refId + '_fill_' + (i + 1), rec.requestDate));
    setCols_(sh, x.rowNo, { Status: S_DONE, FilledDate: date, FilledLiters: liters, FilledAmount: amount, PricePerLiter: ppl,
      ReceiptPhotoURL: receiptUrl, FilledBy: user.username, FilledAt: new Date(), FillPhotoURLs: photoUrls.join('\n') });
    SpreadsheetApp.flush();
    Object.assign(rec, { status: S_DONE, filledDate: date, filledLiters: liters, filledAmount: amount, pricePerLiter: ppl, receiptPhotoUrl: receiptUrl,
      filledBy: user.username, fillPhotoUrls: photoUrls });
  } finally { lock.releaseLock(); }
  return rec;
}

/** ยกเลิกคำขอ: ผู้ส่ง/ผู้ใช้สาขา เฉพาะตอนรออนุมัติขั้นที่ 1 · admin ยกเลิกได้จนก่อนเติม */
function handleCancel_(user, body) {
  const refId = str_(body.refId, 40);
  const reason = str_(body.reason, 500);
  if (!reason) throw new Error('กรุณาระบุเหตุผลที่ยกเลิก');

  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  let rec, prevStatus;
  try {
    const sh = getDataSheet_();
    const rowNo = findRowByRef_(sh, refId);
    if (!rowNo) throw new Error('ไม่พบรายการ ' + refId);
    rec = rowToObj_(sh.getRange(rowNo, 1, 1, HEADERS.length).getValues()[0]);
    prevStatus = rec.status;
    if (!canBranch_(user, rec.branch)) throw new Error('คุณไม่มีสิทธิ์ในสาขา ' + rec.branch);
    const ok = user.role === 'admin'
      ? [S_L1, S_L2, S_OK].indexOf(rec.status) >= 0
      : rec.status === S_L1 && (rec.createdBy === user.username || user.role === 'branch');
    if (!ok) throw new Error('ยกเลิกรายการนี้ไม่ได้ (สถานะ "' + rec.status + '")');
    const name = user.fullName || user.username, now = new Date();
    setCols_(sh, rowNo, { Status: S_CANCEL, CancelledBy: name, CancelledAt: now, CancelReason: reason });
    SpreadsheetApp.flush();
    Object.assign(rec, { status: S_CANCEL, cancelledBy: name, cancelledAt: fmtTs_(now), cancelReason: reason });
  } finally { lock.releaseLock(); }

  if (prevStatus !== S_L1) notify_(requesterEmails_(rec), rec, 'คำขอถูกยกเลิก (ใบอนุมัติเดิมใช้ไม่ได้): ' + reason, 'ดูรายละเอียด', '#track');
  return rec;
}

/* ─────────── อีเมลแจ้งเตือน ─────────── */
/** ผู้ใช้ที่ active + มีอีเมล + บทบาทตรง + ดูแลสาขานั้น (ถ้าไม่มีเลย ส่งหา admin แทน) */
function usersFor_(roles, branch) {
  const all = allUsers_().map(x => x.user).filter(u => u.active && u.email && canBranch_(u, branch));
  let to = all.filter(u => roles.indexOf(u.role) >= 0);
  if (!to.length) to = all.filter(u => u.role === 'admin');
  return to.map(u => u.email);
}
function requesterEmails_(r) {
  return allUsers_().map(x => x.user)
    .filter(u => u.active && u.email && (u.username === r.createdBy || (u.role === 'branch' && u.branches.indexOf(r.branch) >= 0)))
    .map(u => u.email);
}

function notify_(to, r, headline, buttonLabel, hash) {
  if (!NOTIFY_EMAIL || !to || !to.length) return;
  try {
    to = to.filter((v, i, a) => a.indexOf(v) === i);
    const url = (APP_URL || ScriptApp.getService().getUrl() || '') + (hash || '');
    const row = (k, v) => '<tr><td style="padding:6px 12px;color:#666;white-space:nowrap">' + k + '</td><td style="padding:6px 12px"><b>' + esc_(v || '-') + '</b></td></tr>';
    const html =
      '<div style="font-family:Tahoma,sans-serif;max-width:560px;border:1px solid #eee;border-radius:12px;overflow:hidden">' +
      '<div style="background:#171717;color:#fff;padding:14px 18px;border-bottom:4px solid #e60012"><b>RST-FUEL</b> · ' + esc_(headline) + '</div>' +
      '<table style="font-size:14px;margin:8px 6px">' +
      row('รหัสอ้างอิง', r.refId) + row('สถานะ', r.status) + row('วันที่เข้าเติม', r.requestDate) + row('สาขา', r.branch) +
      row('ทะเบียนรถ', r.vehicle) + row('ประเภทน้ำมัน', r.fuelType) + row('เลขไมล์ก่อนเติม', String(r.mileageBefore)) +
      row('ต้นทาง → ปลายทาง', [r.origin].concat(r.destinations).filter(Boolean).join(' → ')) +
      row('ระยะทางรวม', r.totalDistanceKm ? r.totalDistanceKm + ' กม.' : '') +
      (r.tractorRefuel ? row('เติมรถแทรกเตอร์', r.tractorLiters + ' ลิตร') : '') +
      (r.approvedLiters ? row('ลิตรที่อนุมัติ', r.approvedLiters + ' ลิตร') + row('ระดับน้ำมันในถัง', r.tankLevel) : '') +
      (r.paymentType ? row('วิธีชำระเงิน', r.paymentType) : '') +
      row('ผู้ขอ', r.recorderName) +
      '</table>' +
      (url.indexOf('http') === 0 ? '<div style="padding:8px 18px 20px"><a href="' + url + '" style="background:#e60012;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;display:inline-block">' + esc_(buttonLabel) + '</a></div>' : '') +
      '<div style="padding:10px 18px;font-size:11px;color:#999;border-top:1px solid #eee">อีเมลนี้ส่งอัตโนมัติจากระบบ RST-FUEL · Dev: tana.pittayatanadol</div></div>';
    MailApp.sendEmail({ to: to.join(','), subject: '[RST-FUEL] ' + headline + ' · ' + r.refId + ' · ' + r.branch, htmlBody: html, name: 'RST-FUEL' });
  } catch (err) {
    console.warn('notify_ failed: ' + err);
  }
}

function scopeRecords_(user, records) {
  const b = userBranches_(user);
  return b ? records.filter(r => b.indexOf(r.branch) >= 0) : records;
}

function findRowByRef_(sh, refId) {
  const last = sh.getLastRow();
  if (last < 2) return 0;
  const ids = sh.getRange(2, COL.RefID, last - 1, 1).getDisplayValues();
  for (let i = ids.length - 1; i >= 0; i--) if (ids[i][0] === refId) return i + 2;
  return 0;
}

/** ส่งรูปลายเซ็นเป็น data URL (kind: requester / reviewer / approver) อ่านด้วยสิทธิ์เจ้าของสคริปต์ */
function getSignature_(user, refId, kind) {
  const colName = { requester: 'RequesterSignatureURL', reviewer: 'ReviewerSignatureURL', approver: 'SignatureURL' }[kind || 'approver'];
  if (!colName) return '';
  const sh = getDataSheet_();
  const rowNo = findRowByRef_(sh, str_(refId, 40));
  if (!rowNo) return '';
  if (!canBranch_(user, String(sh.getRange(rowNo, COL.Branch).getValue()))) return '';
  const url = String(sh.getRange(rowNo, COL[colName]).getValue() || '');
  const id = (url.match(/[-\w]{25,}/) || [])[0];
  if (!id) return '';
  const blob = DriveApp.getFileById(id).getBlob();
  return 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes());
}

/* ═════════════════════ HELPERS ═════════════════════ */

function getSS_() {
  return SPREADSHEET_ID ? SpreadsheetApp.openById(SPREADSHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();
}

function getDataSheet_() {
  const ss = getSS_();
  let sh = ss.getSheetByName(SHEET_DATA);
  if (!sh) sh = ss.insertSheet(SHEET_DATA);
  if (sh.getMaxColumns() < HEADERS.length) sh.insertColumnsAfter(sh.getMaxColumns(), HEADERS.length - sh.getMaxColumns());
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS])
      .setFontWeight('bold').setBackground('#1e3a8a').setFontColor('#ffffff');
    sh.setFrozenRows(1);
    sh.getRange('C:C').setNumberFormat('yyyy-mm-dd');
    sh.getRange('B:B').setNumberFormat('@');
  } else if (sh.getLastColumn() < HEADERS.length) {
    const from = sh.getLastColumn() + 1;   // อัปเกรดชีตเดิม: เติมหัวคอลัมน์ใหม่
    sh.getRange(1, from, 1, HEADERS.length - from + 1).setValues([HEADERS.slice(from - 1)])
      .setFontWeight('bold').setBackground('#1e3a8a').setFontColor('#ffffff');
  }
  return sh;
}

function getConfig_() {
  const branchList = getBranchList_();
  const sh = getSS_().getSheetByName(SHEET_CONFIG);
  const base = { branches: branchList.map(b => b.name), branchList: branchList, plates: DEFAULT_PLATES, fuelTypes: FUEL_TYPES, tankLevels: TANK_LEVELS };
  if (!sh || sh.getLastRow() < 2) return base;
  const all = sh.getRange(1, 1, sh.getLastRow(), Math.max(2, sh.getLastColumn())).getDisplayValues();
  const head = all[0].map(h => String(h).trim());
  const col = (name, fallbackIdx) => { const i = head.indexOf(name); return i >= 0 ? i : fallbackIdx; };
  const list = (i) => i < 0 ? [] : all.slice(1).map(r => String(r[i] || '').trim()).filter(Boolean);
  const plates = list(col('LicensePlates', 1)), fuels = list(col('FuelTypes', -1));
  return { branches: base.branches, branchList: branchList, plates: plates.length ? plates : DEFAULT_PLATES,
           fuelTypes: fuels.length ? fuels : FUEL_TYPES, tankLevels: TANK_LEVELS };
}

function str_(v, max) { return String(v == null ? '' : v).trim().slice(0, max || 200); }
function fmtTs_(v) { return v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd HH:mm') : String(v || ''); }
function esc_(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function validate_(raw) {
  const p = {
    requestDate:      str_(raw.requestDate, 10),
    branch:           str_(raw.branch, 100),
    driverName:       str_(raw.driverName, 100),
    recorderName:     str_(raw.recorderName, 100),
    mileageBefore:    Number(raw.mileageBefore),
    licensePlate:     str_(raw.licensePlate, 50),
    licensePlateOther:str_(raw.licensePlateOther, 50),
    gallonPurpose:    str_(raw.gallonPurpose, 300),
    mainDestination:  str_(raw.mainDestination, 300),
    fuelType:         str_(raw.fuelType, 50),
    origin:           str_(raw.origin, 300),
    destinations:     (Array.isArray(raw.destinations) ? raw.destinations : []).slice(0, 8).map(d => str_(d, 300)),
    totalDistanceKm:  raw.totalDistanceKm === '' || raw.totalDistanceKm == null ? '' : Number(raw.totalDistanceKm),
    tractorRefuel:    raw.tractorRefuel === true || raw.tractorRefuel === 'true',
    tractorLiters:    Math.round(Number(raw.tractorLiters) * 100) / 100
  };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.requestDate)) throw new Error('วันที่ไม่ถูกต้อง');
  if (!p.branch)       throw new Error('กรุณาเลือกสาขา');
  if (!p.driverName)   throw new Error('กรุณากรอกชื่อผู้ขับ');
  if (!p.recorderName) throw new Error('กรุณากรอกชื่อผู้ลงข้อมูล');
  if (!isFinite(p.mileageBefore) || p.mileageBefore < 0) throw new Error('เลขไมล์ไม่ถูกต้อง');
  if (!p.licensePlate) throw new Error('กรุณาเลือกทะเบียนรถ');
  if (p.licensePlate === 'อื่นๆ' && !p.licensePlateOther) throw new Error('กรุณากรอกทะเบียนรถอื่นๆ');
  if (getConfig_().fuelTypes.indexOf(p.fuelType) < 0) throw new Error('กรุณาเลือกประเภทน้ำมัน');
  if (!p.origin) throw new Error('กรุณาระบุต้นทาง');
  if (!p.destinations.some(Boolean)) throw new Error('กรุณาระบุปลายทางอย่างน้อย 1 จุด');
  if (p.totalDistanceKm === '' || !isFinite(p.totalDistanceKm) || p.totalDistanceKm < 0) throw new Error('กรุณาระบุระยะทางรวม (กม.)');
  if (p.tractorRefuel && !(p.tractorLiters > 0 && p.tractorLiters <= 2000)) throw new Error('กรุณาระบุจำนวนลิตรที่เติมรถแทรกเตอร์');
  if (!p.tractorRefuel) p.tractorLiters = '';
  while (p.destinations.length < 8) p.destinations.push('');
  return p;
}

function buildRow_(refId, p, mileageUrl, receiptUrl, createdBy, requesterSigUrl) {
  const vehicle = p.licensePlate === 'อื่นๆ' ? p.licensePlateOther : p.licensePlate;
  const row = [
    new Date(), refId, p.requestDate, p.branch, p.driverName, p.recorderName,
    p.mileageBefore, p.licensePlate, p.licensePlateOther, p.gallonPurpose, p.mainDestination
  ].concat(p.destinations, [p.totalDistanceKm, mileageUrl, receiptUrl, vehicle, S_L1, '', '', '', '', createdBy || '',
    p.fuelType, p.origin, requesterSigUrl || '']);
  while (row.length < HEADERS.length) row.push('');
  row[COL.TractorRefuel - 1] = p.tractorRefuel ? true : '';
  row[COL.TractorLiters - 1] = p.tractorRefuel ? p.tractorLiters : '';
  return row;
}

/** FUEL-YYYYMMDD-#### (นับต่อเนื่องตามวันที่บันทึก) */
function nextRefId_(sheet) {
  const today = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd');
  const prefix = 'FUEL-' + today + '-';
  let max = 0;
  const last = sheet.getLastRow();
  if (last > 1) {
    const start = Math.max(2, last - 500);
    sheet.getRange(start, 2, last - start + 1, 1).getDisplayValues().forEach(r => {
      if (r[0].indexOf(prefix) === 0) max = Math.max(max, parseInt(r[0].slice(prefix.length), 10) || 0);
    });
  }
  return prefix + ('000' + (max + 1)).slice(-4);
}

/** บันทึกไฟล์ลงโฟลเดอร์ย่อยรายเดือน (yyyy-MM) แล้วคืนลิงก์ */
function saveFile_(f, baseName, requestDate) {
  if (!f || !f.data) return '';
  const mime = String(f.mimeType || '');
  if (!/^image\/|^application\/pdf$/.test(mime)) throw new Error('รองรับเฉพาะไฟล์รูปภาพหรือ PDF');
  const bytes = Utilities.base64Decode(f.data);
  if (bytes.length > MAX_FILE_MB * 1024 * 1024) throw new Error('ไฟล์ใหญ่เกิน ' + MAX_FILE_MB + ' MB');
  const ext = (String(f.name || '').match(/\.[a-z0-9]{2,5}$/i) || [mime === 'application/pdf' ? '.pdf' : '.jpg'])[0];
  const folder = monthFolder_(requestDate.slice(0, 7));
  const file = folder.createFile(Utilities.newBlob(bytes, mime, baseName + ext));
  try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); }
  catch (_) { try { file.setSharing(DriveApp.Access.DOMAIN_WITH_LINK, DriveApp.Permission.VIEW); } catch (__) {} }
  return file.getUrl();
}

function monthFolder_(yyyyMM) {
  const root = DriveApp.getFolderById(DRIVE_FOLDER_ID);
  const it = root.getFoldersByName(yyyyMM);
  return it.hasNext() ? it.next() : root.createFolder(yyyyMM);
}

function getRecords_() {
  const sh = getDataSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  const vals = sh.getRange(2, 1, last - 1, HEADERS.length).getValues();
  return vals.filter(r => r[1]).map(rowToObj_).reverse();
}

function rowToObj_(r) {
  const fmtDate = v => v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : String(v || '');
  return {
    timestamp: fmtTs_(r[0]),
    refId: String(r[1]),
    requestDate: fmtDate(r[2]),
    branch: String(r[3]),
    driverName: String(r[4]),
    recorderName: String(r[5]),
    mileageBefore: Number(r[6]) || 0,
    licensePlate: String(r[7]),
    licensePlateOther: String(r[8]),
    gallonPurpose: String(r[9]),
    mainDestination: String(r[10]),
    destinations: r.slice(11, 19).map(String).filter(Boolean),
    totalDistanceKm: Number(r[19]) || 0,
    mileagePhotoUrl: String(r[20]),
    receiptPhotoUrl: String(r[21]),
    vehicle: String(r[22] || (r[7] === 'อื่นๆ' ? r[8] : r[7])),
    status: normStatus_(r[23]),
    approverName: String(r[24] || ''),
    approvedAt: fmtTs_(r[25]),
    approvalNote: String(r[26] || ''),
    hasSignature: !!r[27],
    createdBy: String(r[28] || ''),
    fuelType: String(r[29] || ''),
    origin: String(r[30] || ''),
    hasRequesterSignature: !!r[31],
    reviewerName: String(r[32] || ''),
    reviewedAt: fmtTs_(r[33]),
    approvedLiters: Number(r[34]) || 0,
    tankLevel: tankText_(r[35]),
    hasReviewerSignature: !!r[36],
    reviewNote: String(r[37] || ''),
    filledDate: fmtDate(r[38]),
    filledLiters: Number(r[39]) || 0,
    filledAmount: Number(r[40]) || 0,
    pricePerLiter: Number(r[41]) || 0,
    filledBy: String(r[42] || ''),
    filledAt: fmtTs_(r[43]),
    cancelledBy: String(r[44] || ''),
    cancelledAt: fmtTs_(r[45]),
    cancelReason: String(r[46] || ''),
    tractorRefuel: r[47] === true || String(r[47]).toUpperCase() === 'TRUE',
    tractorLiters: Number(r[48]) || 0,
    fillPhotoUrls: String(r[49] || '').split(/\s+/).filter(Boolean),
    paymentType: String(r[50] || '')
  };
}

function normStatus_(v) {
  const s = String(v || '').trim();
  if (!s) return S_L1;
  return LEGACY_STATUS[s] || s;
}

function buildStats_(records) {
  const byBranch = {}, byVehicle = {}, byMonth = {};
  let totalKm = 0, gallon = 0, pending = 0, liters = 0, amount = 0;
  records.forEach(x => {
    if (x.status === S_CANCEL) return;   // คำขอที่ยกเลิกไม่นับในสถิติ
    if (x.status === S_L1 || x.status === S_L2) pending++;
    liters += x.filledLiters; amount += x.filledAmount;
    totalKm += x.totalDistanceKm;
    if (x.gallonPurpose) gallon++;
    const b = byBranch[x.branch] || (byBranch[x.branch] = { count: 0, km: 0 });
    b.count++; b.km += x.totalDistanceKm;
    const v = byVehicle[x.vehicle] || (byVehicle[x.vehicle] = { count: 0, km: 0 });
    v.count++; v.km += x.totalDistanceKm;
    const m = x.requestDate.slice(0, 7);
    const mm = byMonth[m] || (byMonth[m] = { count: 0, km: 0 });
    mm.count++; mm.km += x.totalDistanceKm;
  });
  let topBranch = '', topCount = 0;
  Object.keys(byBranch).forEach(k => { if (byBranch[k].count > topCount) { topCount = byBranch[k].count; topBranch = k; } });
  return { totalRequests: records.length, totalDistanceKm: Math.round(totalKm * 10) / 10, topBranch: topBranch,
           topBranchCount: topCount, gallonCount: gallon, pendingCount: pending,
           totalLiters: Math.round(liters * 100) / 100, totalAmount: Math.round(amount * 100) / 100, byBranch: byBranch, byVehicle: byVehicle, byMonth: byMonth };
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function colLetter_(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }

/* ═════════════════════ รูปส่งงาน (ผู้ดูแลอนุมัติ 1) ═════════════════════
 * ผู้ดูแล (อนุมัติ 1) ถ่ายรูปแนบกับใบอนุมัติที่ผู้อนุมัติสูงสุดเซ็นแล้ว (เมนู "ใบอนุมัติ (ส่งงาน)")
 * เก็บในชีตแยก "WorkPhotos" (สร้างอัตโนมัติ) · รูปอยู่ในโฟลเดอร์รายเดือน ชื่อ <RefID>_work_<เวลา>.jpg */
const SHEET_WORK      = 'WorkPhotos';
const WORK_HEADERS    = ['Timestamp', 'RefID', 'Branch', 'PhotoURL', 'UploadedBy', 'UploaderName'];
const WORK_MAX_PHOTOS = 5;   // ต้องตรงกับ CONFIG.WORK_PHOTO_MAX ใน index.html

function workSheet_() {
  const ss = getSS_();
  let sh = ss.getSheetByName(SHEET_WORK);
  if (!sh) {
    sh = ss.insertSheet(SHEET_WORK);
    sh.getRange(1, 1, 1, WORK_HEADERS.length).setValues([WORK_HEADERS])
      .setFontWeight('bold').setBackground('#171717').setFontColor('#ffffff');
    sh.setFrozenRows(1);
    sh.getRange('B:B').setNumberFormat('@');
  }
  return sh;
}

function workRows_() {
  const sh = workSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, WORK_HEADERS.length).getValues().map((r, i) => ({
    row: i + 2, refId: String(r[1]), branch: String(r[2]), url: String(r[3]),
    by: String(r[4]), name: String(r[5]), at: fmtTs_(r[0])
  })).filter(x => x.refId && x.url);
}

function workPublic_(x) { return { url: x.url, by: x.by, name: x.name, at: x.at }; }

/** { refId: [{url, by, name, at}] } เฉพาะสาขาที่ผู้ใช้มีสิทธิ์ */
function listWorkPhotos_(user) {
  const out = {};
  workRows_().forEach(x => {
    if (!canBranch_(user, x.branch)) return;
    (out[x.refId] = out[x.refId] || []).push(workPublic_(x));
  });
  return out;
}

function addWorkPhoto_(user, body) {
  const refId = str_(body.refId, 40);
  const photo = body.photo;
  if (!photo || !photo.data) throw new Error('กรุณาถ่ายรูปส่งงาน');
  if (!/^image\//.test(String(photo.mimeType || ''))) throw new Error('รองรับเฉพาะไฟล์รูปภาพ');

  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const sh = getDataSheet_();
    const rowNo = findRowByRef_(sh, refId);
    if (!rowNo) throw new Error('ไม่พบรายการ ' + refId);
    const rec = rowToObj_(sh.getRange(rowNo, 1, 1, HEADERS.length).getValues()[0]);
    if (!canBranch_(user, rec.branch)) throw new Error('คุณไม่มีสิทธิ์ในสาขา ' + rec.branch);
    if ([S_OK, S_DONE].indexOf(rec.status) < 0) throw new Error('ส่งรูปได้เฉพาะรายการที่ผู้อนุมัติสูงสุดอนุมัติแล้ว (สถานะปัจจุบัน: ' + rec.status + ')');
    if (workRows_().filter(x => x.refId === refId).length >= WORK_MAX_PHOTOS) throw new Error('ส่งรูปได้สูงสุด ' + WORK_MAX_PHOTOS + ' รูปต่อใบ');

    const stamp = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss');
    const url = saveFile_(photo, refId + '_work_' + stamp, rec.requestDate);
    workSheet_().appendRow([new Date(), refId, rec.branch, url, user.username, user.fullName || user.username]);
    SpreadsheetApp.flush();
    return { refId: refId, photos: workRows_().filter(x => x.refId === refId).map(workPublic_) };
  } finally { lock.releaseLock(); }
}

/** ลบรูป (ผู้ถ่ายเอง หรือ admin) — ไฟล์ใน Drive ย้ายไปถังขยะ */
function deleteWorkPhoto_(user, body) {
  const refId = str_(body.refId, 40), url = String(body.url || '');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const x = workRows_().find(w => w.refId === refId && w.url === url);
    if (!x) throw new Error('ไม่พบรูป');
    if (!canBranch_(user, x.branch)) throw new Error('คุณไม่มีสิทธิ์ในสาขา ' + x.branch);
    if (user.role !== 'admin' && x.by !== user.username) throw new Error('ลบได้เฉพาะรูปที่ตัวเองถ่าย');
    workSheet_().deleteRow(x.row);
    const id = (url.match(/[-\w]{25,}/) || [])[0];
    if (id) { try { DriveApp.getFileById(id).setTrashed(true); } catch (_) {} }
    SpreadsheetApp.flush();
    return { refId: refId, photos: workRows_().filter(w => w.refId === refId).map(workPublic_) };
  } finally { lock.releaseLock(); }
}

/** ระดับน้ำมัน: ถ้า Sheets แปลง "1/4" "1/2" "3/4" เป็นวันที่ไปแล้ว แปลงกลับเป็นข้อความ */
function tankText_(v) {
  if (!(v instanceof Date)) return String(v || '');
  const a = Utilities.formatDate(v, TZ, 'd/M'), b = Utilities.formatDate(v, TZ, 'M/d');
  return TANK_LEVELS.indexOf(a) >= 0 ? a : TANK_LEVELS.indexOf(b) >= 0 ? b : a;
}

/** ซ่อมข้อมูลเดิมในคอลัมน์ TankLevel ให้เป็นข้อความ และตั้งทั้งคอลัมน์เป็น Plain text (รันผ่าน setup) */
function fixTankLevels_() {
  const sh = getDataSheet_();
  const last = sh.getLastRow();
  sh.getRange(1, COL.TankLevel, sh.getMaxRows(), 1).setNumberFormat('@');
  if (last < 2) return;
  const rng = sh.getRange(2, COL.TankLevel, last - 1, 1);
  const vals = rng.getValues();
  let n = 0;
  const out = vals.map(r => { if (r[0] instanceof Date) { n++; return [tankText_(r[0])]; } return [r[0]]; });
  if (n) { rng.setValues(out); Logger.log('ซ่อมระดับน้ำมันในถังที่ถูกแปลงเป็นวันที่ ' + n + ' แถว'); }
}
/* ═════════════════════ สาขา (Branches) ═════════════════════ */

/** ชีต Branches — ถ้ายังไม่มี: สร้าง + ใส่สาขาเริ่มต้น + เปลี่ยนชื่อสาขาเดิมในข้อมูลเก่าให้ตรง (BRANCH_RENAME) */
function branchesSheet_() {
  const ss = getSS_();
  let sh = ss.getSheetByName(SHEET_BRANCHES);
  if (sh) return sh;
  const lock = LockService.getScriptLock();
  const mine = !lock.hasLock();          // เรียกจากฟังก์ชันที่ถือ lock อยู่แล้ว → ไม่ล็อก/ปลดซ้ำ
  if (mine) lock.waitLock(20000);
  try {
    sh = ss.getSheetByName(SHEET_BRANCHES);
    if (sh) return sh;
    sh = ss.insertSheet(SHEET_BRANCHES);
    sh.getRange(1, 1, 1, BRANCH_HEADERS.length).setValues([BRANCH_HEADERS])
      .setFontWeight('bold').setBackground('#171717').setFontColor('#ffffff');
    sh.setFrozenRows(1);
    sh.getRange('A:B').setNumberFormat('@');
    const now = new Date();
    sh.getRange(2, 1, DEFAULT_BRANCH_LIST.length, 4).setValues(DEFAULT_BRANCH_LIST.map(b => [b[0], b[1], now, now]));
    Object.keys(BRANCH_RENAME).forEach(oldName => renameBranchEverywhere_(oldName, BRANCH_RENAME[oldName]));
    SpreadsheetApp.flush();
    return sh;
  } finally { if (mine) lock.releaseLock(); }
}

function branchRows_() {
  const sh = branchesSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, BRANCH_HEADERS.length).getValues()
    .map((r, i) => ({ row: i + 2, code: String(r[0]).trim(), name: String(r[1]).trim(), updatedAt: fmtTs_(r[3]) }))
    .filter(b => b.name);
}

/** [{code, name}] ตามลำดับในชีต */
function getBranchList_() {
  const list = branchRows_().map(b => ({ code: b.code, name: b.name }));
  return list.length ? list : DEFAULT_BRANCH_LIST.map(b => ({ code: b[0], name: b[1] }));
}

/** รายการสาขา + จำนวนสมาชิก/คำขอที่ใช้สาขานั้น (หน้า admin) */
function listBranches_() {
  const users = allUsers_().map(x => x.user);
  const counts = {};
  const sh = getDataSheet_(), last = sh.getLastRow();
  if (last > 1) sh.getRange(2, COL.Branch, last - 1, 1).getDisplayValues().forEach(r => { counts[r[0]] = (counts[r[0]] || 0) + 1; });
  return branchRows_().map(b => ({ code: b.code, name: b.name, updatedAt: b.updatedAt,
    users: users.filter(u => u.branches.indexOf(b.name) >= 0).length, records: counts[b.name] || 0 }));
}

/** เพิ่ม (isNew) / แก้ไขสาขา — แก้ชื่อแล้วระบบเปลี่ยนชื่อในคำขอเดิม สมาชิก และรูปส่งงานให้ด้วย */
function saveBranch_(b) {
  const code = str_(b.code, 20).toUpperCase();
  const name = str_(b.name, 100).replace(/\s+/g, ' ');
  if (!/^[A-Z0-9_-]{1,20}$/.test(code)) throw new Error('รหัสสาขาใช้ได้เฉพาะ A-Z, 0-9, _ - (ไม่เกิน 20 ตัว)');
  if (!name) throw new Error('กรุณากรอกชื่อสาขา');
  if (/[,|]/.test(name)) throw new Error('ชื่อสาขาห้ามมีเครื่องหมาย , หรือ |');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const sh = branchesSheet_(), rows = branchRows_(), now = new Date();
    const orig = b.isNew ? null : rows.find(x => x.code === str_(b.originalCode, 20).toUpperCase());
    if (!b.isNew && !orig) throw new Error('ไม่พบสาขา ' + b.originalCode);
    if (rows.some(x => x !== orig && x.code === code)) throw new Error('มีรหัสสาขา ' + code + ' อยู่แล้ว');
    if (rows.some(x => x !== orig && x.name === name)) throw new Error('มีสาขาชื่อ "' + name + '" อยู่แล้ว');
    if (b.isNew) {
      sh.appendRow([code, name, now, now]);
    } else {
      sh.getRange(orig.row, 1, 1, 2).setValues([[code, name]]);
      sh.getRange(orig.row, 4).setValue(now);
      if (orig.name !== name) renameBranchEverywhere_(orig.name, name);
    }
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  return listBranches_();
}

/** ลบสาขา — ต้องไม่มีสมาชิกผูกกับสาขานั้น และไม่มีคำขอที่ยังไม่จบ (คำขอเดิมยังเก็บชื่อสาขาไว้ในประวัติ) */
function deleteBranch_(code) {
  code = str_(code, 20).toUpperCase();
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const rows = branchRows_();
    const b = rows.find(x => x.code === code);
    if (!b) throw new Error('ไม่พบสาขา ' + code);
    if (rows.length <= 1) throw new Error('ต้องมีอย่างน้อย 1 สาขา');
    const used = allUsers_().map(x => x.user).filter(u => u.branches.indexOf(b.name) >= 0).map(u => u.username);
    if (used.length) throw new Error('ยังมีสมาชิกในสาขา ' + b.name + ' (' + used.join(', ') + ') — แก้ไขสาขาของสมาชิกก่อนลบ');
    const open = getRecords_().filter(r => r.branch === b.name && [S_L1, S_L2, S_OK].indexOf(r.status) >= 0);
    if (open.length) throw new Error('สาขา ' + b.name + ' ยังมีคำขอที่ยังไม่จบ ' + open.length + ' รายการ (' + open.slice(0, 3).map(r => r.refId).join(', ') + (open.length > 3 ? ', ...' : '') + ') — ดำเนินการหรือยกเลิกก่อนลบ');
    branchesSheet_().deleteRow(b.row);
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  return listBranches_();
}

/** เปลี่ยนชื่อสาขาในชีต FuelRequests (Branch), Users (Branches) และ WorkPhotos (Branch) */
function renameBranchEverywhere_(oldName, newName) {
  if (!oldName || oldName === newName) return;
  const swapCol = (sh, col) => {
    const last = sh.getLastRow();
    if (last < 2) return;
    const rng = sh.getRange(2, col, last - 1, 1), vals = rng.getValues();
    let n = 0;
    const out = vals.map(r => { if (String(r[0]).trim() === oldName) { n++; return [newName]; } return [r[0]]; });
    if (n) rng.setValues(out);
  };
  swapCol(getDataSheet_(), COL.Branch);
  swapCol(workSheet_(), 3);
  const us = usersSheet_(), last = us.getLastRow();
  if (last > 1) {
    const rng = us.getRange(2, UCOL.Branches, last - 1, 1), vals = rng.getValues();
    let n = 0;
    const out = vals.map(r => {
      const list = String(r[0] || '').split(',').map(x => x.trim()).filter(Boolean);
      if (list.indexOf(oldName) < 0) return [r[0]];
      n++;
      return [list.map(x => x === oldName ? newName : x).filter((v, i, a) => a.indexOf(v) === i).join(', ')];
    });
    if (n) rng.setValues(out);
  }
}
