/**
 * ระบบโหวตประกวด RST GROUP : หลังบ้านบน Google Apps Script + Google Sheet
 *
 * ติดตั้ง: เปิด Google Sheet > ส่วนขยาย > Apps Script > วางไฟล์นี้ทั้งหมด
 *          > เลือกฟังก์ชัน install แล้วกด Run > Deploy เป็น Web app
 *
 * สิทธิ์: Execute as = Me, Who has access = Anyone
 * หน้าเว็บไม่ได้อ่านชีตโดยตรง ทุกคำขอผ่าน doPost ซึ่งตรวจบทบาทก่อนส่งข้อมูลกลับ
 * ชีตต้องตั้งเป็น "จำกัด" (Restricted) เสมอ เพราะคนที่เปิดชีตได้จะเห็นคะแนนทั้งหมด
 */
var CODE_VERSION = 'r5-2026-12-28-clear-scores';

var API_LEVEL = 4;

// บทบาท: judge = โหวตอย่างเดียว / admin = ดูผลและจัดการงาน (พี่น้ำ พี่อุ๋ย)
//        super = แอดมินระบบ เห็นและจัดการได้ทุกอย่าง รวมถึงออก PIN ให้ทุกคน
var MANAGE = ['admin', 'super'];
var SUPER_ROW = ['sysadmin', 'แอดมินระบบ', 'super', '', 0, '', ''];

var TABS = {
  Settings: ['key', 'value'],
  Members: ['id', 'name', 'role', 'pin_hash', 'fails', 'locked_until', 'confirmed_at'],
  Users: ['name', 'role_th', 'pin', 'id'],  // PIN ที่อ่านได้ แก้ PIN ในแท็บนี้แล้วใช้เข้าระบบได้ทันที
  Teams: ['id', 'name'],
  Criteria: ['name', 'max'],
  Scores: ['judge_id', 'team_id', 's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 'updated_at'],
  History: ['id', 'saved_at', 'saved_by', 'data1', 'data2', 'data3', 'data4', 'data5', 'data6', 'data7', 'data8'],
  Backup: ['id', 'saved_at', 'saved_by', 'data1', 'data2', 'data3', 'data4', 'data5', 'data6', 'data7', 'data8']  // คะแนนที่ถูกล้างด้วยปุ่มล้างคะแนน ไม่นับเป็นสถิติ
};
var USERS_HEAD = ['ชื่อ (แก้ในแอป)', 'สิทธิ์', 'PIN (แก้ตรงนี้ได้ ตัวเลข 6 หลัก)', 'id (ห้ามแก้)'];
var SEED = {
  Settings: [
    ['mode', 'demo'], ['round', 1],
    ['title', 'แบบฟอร์มให้คะแนนประกวด "อาชีพในฝัน"'],
    ['detail', 'งานปีใหม่ RST GROUP วันที่ 30 ธันวาคม 2569']
  ],
  Members: [
    ['judge1', 'ผู้บริหาร 1', 'judge', '', 0, '', ''],
    ['judge2', 'ผู้บริหาร 2', 'judge', '', 0, '', ''],
    ['judge3', 'ผู้บริหาร 3', 'judge', '', 0, '', ''],
    ['nam', 'พี่น้ำ', 'admin', '', 0, '', ''],
    ['oui', 'พี่อุ๋ย', 'admin', '', 0, '', ''],
    SUPER_ROW
  ],
  Teams: [
    [1, 'ทีมพอกะเทิน'], [2, 'ทีมตัวตึง พึ่งสิ่งศักดิ์สิทธิ์'], [3, 'ทีมวิ่งไม่ไหว ใจสั่งมา'],
    [4, 'ทีมไถนา ไม่ไถเงิน (สาขากุฉินารายณ์)'], [5, 'ทีมอาชีพที่มีเกียรติ แต่ไม่มีกิน'],
    [6, 'ทีมหมูเด้ง'], [7, 'ทีมคนดีศรีไทบ้าน']
  ],
  Criteria: [['ชื่อทีม', 10], ['ท่าประจำทีม', 10], ['พรีเซนอาชีพ', 10], ['การแต่งกาย', 10], ['ภาพรวมทีม', 10]],
  Users: [], Scores: [], History: [], Backup: []
};

// ==================== ติดตั้ง (รันจากหน้า Apps Script) ====================

/** รันครั้งแรกและทุกครั้งที่อัปเดตโค้ด: เติมเฉพาะแท็บ บัญชี และ PIN ที่ยังไม่มี ข้อมูลและ PIN เดิมไม่เปลี่ยน */
function install() {
  checkPrivate_();
  Object.keys(TABS).forEach(ensureTab_);
  secret_();
  var out = [];
  withLock_(function () {
    if (!read_('Members').some(function (m) { return m.role === 'super'; })) {
      var row = {};
      TABS.Members.forEach(function (h, i) { row[h] = SUPER_ROW[i]; });
      upsert_('Members', function () { return false; }, row);
    }
    var pins = pins_();
    read_('Members').forEach(function (m) {
      if (pins[m.id]) return;
      // PIN ที่ออกไปก่อนมีแท็บ Users คำนวณกลับได้ จึงใช้ PIN เดิมต่อ ไม่ต้องออกใหม่
      var salt = m.pin_hash && m.pin_hash.split('.')[1], pin = salt && pinFrom_(m.id, salt);
      if (pin && hash_(m.id, salt, pin) === m.pin_hash) pins[m.id] = pin;
      else { pins[m.id] = newPin_(m.id); out.push(m.name); }
    });
    writeUsers_(pins);
  });
  Logger.log('เรียบร้อย ดู PIN ของทุกคนได้ที่แท็บ Users ในชีต' + (out.length ? '\nออก PIN ใหม่ให้: ' + out.join(', ') : '\nทุกคนใช้ PIN เดิม'));
}

/**
 * รันครั้งเดียวกับชีตที่ติดตั้งไว้แล้ว: เปลี่ยนหัวข้อให้คะแนนเป็น 5 หัวข้อ เต็ม 50 ต่อกรรมการ (3 ท่าน = 150)
 * คะแนนที่ให้ไว้ด้วย 4 หัวข้อเดิมใช้ต่อไม่ได้ จึงถูกล้าง ถ้าเป็นคะแนนในงานจริงจะเก็บลงสถิติรายปีก่อน
 * โหมดงาน รายชื่อทีม สมาชิก และ PIN ไม่เปลี่ยน รันซ้ำได้ ไม่มีผลเพิ่ม
 */
function updateCriteria() {
  withLock_(function () {
    var c = settings_(), n = judges_().length, next = SEED.Criteria.map(function (r) { return { name: r[0], max: r[1] }; });
    var full = next.reduce(function (t, k) { return t + k.max; }, 0);
    var done = 'เต็ม ' + full + ' ต่อกรรมการ x ' + n + ' ท่าน = ' + full * n + ' คะแนนต่อทีม';
    if (JSON.stringify(c.criteria) === JSON.stringify(next)) { Logger.log('เป็น 5 หัวข้ออยู่แล้ว ไม่ได้เปลี่ยนอะไร: ' + done); return; }
    var had = read_('Scores').length, saved = c.mode === 'live' && had > 0;
    if (saved) saveHistory_({ id: 'updateCriteria' });
    clearScores_();
    write_('Criteria', next);
    set_({ round: c.round + 1 });
    Logger.log('เปลี่ยนแล้ว: ' + next.map(function (k) { return k.name; }).join(', ') + '\n' + done +
      '\nคะแนนเดิมที่ล้าง ' + had + ' รายการ' + (saved ? ' (เก็บไว้ในสถิติรายปีแล้ว)' : ''));
  });
}

/** ใช้เมื่อแอดมินลืม PIN: ออก PIN ใหม่ให้พี่น้ำ พี่อุ๋ย และแอดมินระบบ */
function resetAdminPins() {
  checkPrivate_();
  withLock_(function () {
    read_('Members').forEach(function (m) { if (m.role !== 'judge') newPin_(m.id); });
  });
  Logger.log('ออก PIN ใหม่แล้ว ดูได้ที่แท็บ Users');
}

// สร้างแท็บเมื่อยังไม่มี แท็บที่มีข้อมูลแล้วไม่ถูกแตะ
function ensureTab_(name) {
  var ss = SpreadsheetApp.getActive(), sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getLastRow() > 0) return;
  var head = TABS[name], rows = SEED[name];
  // คอลัมน์ข้อความเป็น Plain text เพื่อไม่ให้ชื่ออย่าง 1/2 กลายเป็นวันที่
  sh.getRange(1, head.indexOf('name') + 1 || 1, sh.getMaxRows(), 1).setNumberFormat('@');
  if (name === 'Settings') sh.getRange(1, 2, sh.getMaxRows(), 1).setNumberFormat('@');
  if (name === 'Users') sh.getRange(1, 3, sh.getMaxRows(), 1).setNumberFormat('@');
  sh.getRange(1, 1, 1, head.length).setValues([name === 'Users' ? USERS_HEAD : head]).setFontWeight('bold');
  if (rows.length) sh.getRange(2, 1, rows.length, head.length).setValues(rows);
  sh.setFrozenRows(1);
}

/** กดล้างคะแนนผิด: รันฟังก์ชันนี้เพื่อนำคะแนนชุดล่าสุดที่ล้างกลับมา ใช้ได้เมื่อยังไม่มีคะแนนใหม่ */
function restoreLastClear() {
  withLock_(function () {
    ensureTab_('Backup');
    var b = read_('Backup').pop(), c = settings_();
    if (!b) throw new Error('ยังไม่มีคะแนนที่สำรองไว้');
    if (read_('Scores').length) throw new Error('มีคะแนนใหม่อยู่แล้ว จึงไม่นำชุดเก่ามาทับ');
    var d = saved_(b), max = function (l) { return l.map(function (k) { return k.max; }).join(); };
    if (max(d.criteria) !== max(c.criteria)) throw new Error('หัวข้อให้คะแนนเปลี่ยนไปแล้ว นำคะแนนชุดเก่ากลับมาไม่ได้');
    write_('Scores', d.scores.map(function (x) {
      var row = { judge_id: x.judge, team_id: x.team, updated_at: new Date() };
      x.scores.forEach(function (v, i) { row['s' + (i + 1)] = v; });
      return row;
    }));
    var ok = d.judges.filter(function (j) { return j.confirmed; }).map(function (j) { return j.id; });
    write_('Members', read_('Members').map(function (m) { if (ok.indexOf(m.id) >= 0) m.confirmed_at = new Date(); return m; }));
    set_({ round: c.round + 1 });
    Logger.log('นำคะแนนกลับมาแล้ว ' + d.scores.length + ' รายการ');
  });
}

function isPublic_() {
  var a = DriveApp.getFileById(SpreadsheetApp.getActive().getId()).getSharingAccess();
  return a === DriveApp.Access.ANYONE || a === DriveApp.Access.ANYONE_WITH_LINK;
}
function checkPrivate_() {
  if (isPublic_()) throw new Error('หยุดไว้ก่อน: ใครมีลิงก์ก็เปิดชีตนี้ได้ ให้กดแชร์ของโฟลเดอร์และชีต เปลี่ยนเป็น "จำกัด" (Restricted) แล้วรันใหม่');
}

// ==================== รับคำขอจากหน้าเว็บ ====================

function doGet() { return json_({ ok: true, app: 'dreamjob-vote', version: CODE_VERSION }); }

function doPost(e) {
  try {
    var q = JSON.parse(e.postData.contents), a = q.args || {};
    if (!Object.prototype.hasOwnProperty.call(API, q.fn)) throw new Error('FORBIDDEN');
    return json_({ ok: true, data: API[q.fn](a) });
  } catch (err) {
    var m = String(err && err.message);
    if (!/^[A-Z_]{3,20}$/.test(m)) { console.error(err && err.stack || m); m = 'SERVER'; }
    return json_({ ok: false, error: m });
  }
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

var API = {
  people: function () {
    var c = settings_();
    return { api: API_LEVEL, mode: c.mode, title: c.title, detail: c.detail,
      users: read_('Members').map(function (m) { return { id: m.id, name: m.name, role: m.role }; }) };
  },

  login: function (a) {
    var r = checkPin_(a.p_user, a.p_pin);
    if (r !== 'OK') return { ok: false, error: r };
    var m = member_(a.p_user);
    return { ok: true, token: makeToken_(m), id: m.id, role: m.role, name: m.name };
  },
  logout: function () { return { ok: true }; },

  // ---------- กรรมการ: เห็นเฉพาะคะแนนของตัวเอง ----------
  vote_state: function (a) { return voteState_(need_(a, 'judge')); },

  vote_save: function (a) {
    return withLock_(function () {
      var u = need_(a, 'judge'), c = settings_(), s = a.p_scores;
      if (c.round !== a.p_round) throw new Error('ROUND');
      if (u.confirmed_at) throw new Error('CONFIRMED');
      if (!Array.isArray(s) || s.length !== c.criteria.length) throw new Error(Array.isArray(s) ? 'CRITERIA' : 'SCORE');
      s.forEach(function (v, i) {
        if (typeof v !== 'number' || !(v >= 0 && v <= c.criteria[i].max) || Math.abs(v * 10 - Math.round(v * 10)) > 1e-6) throw new Error('SCORE');
      });
      if (!read_('Teams').some(function (t) { return t.id === a.p_team; })) throw new Error('TEAM');
      var row = { judge_id: u.id, team_id: a.p_team, updated_at: new Date() };
      s.forEach(function (v, i) { row['s' + (i + 1)] = Math.round(v * 10) / 10; });
      upsert_('Scores', function (x) { return x.judge_id === u.id && x.team_id === a.p_team; }, row);
      return voteState_(u);
    });
  },

  vote_confirm: function (a) {
    return withLock_(function () {
      var u = need_(a, 'judge');
      if (settings_().round !== a.p_round) throw new Error('ROUND');
      if (voteState_(u).teams.some(function (t) { return !full_(t.scores); })) throw new Error('INCOMPLETE');
      if (!u.confirmed_at) patchMember_(u.id, { confirmed_at: new Date() });
      return voteState_(member_(u.id));
    });
  },

  // ---------- แอดมิน: พี่น้ำและพี่อุ๋ย ----------
  results: function (a) { return results_(need_(a, MANAGE)); },

  admin_reset: function (a) {
    var u = need_(a, MANAGE);
    if (a.p_mode !== 'demo' && a.p_mode !== 'live') throw new Error('MODE');
    if (a.p_mode === 'live' && isPublic_()) throw new Error('PUBLIC_SHEET');
    var r = checkPin_(u.id, a.p_pin);
    if (r !== 'OK') return { ok: false, error: r };
    return withLock_(function () {
      var c = settings_(), scores = read_('Scores');
      // งานจริงที่มีคะแนน ต้องเก็บผลลง History ก่อนล้างเสมอ
      if (c.mode === 'live' && scores.length) saveHistory_(u);
      clearScores_();
      set_({ mode: a.p_mode, round: c.round + 1 });
      return { ok: true };
    });
  },

  // ล้างคะแนนและการยืนยันผลเพื่อเริ่มใหม่ โหมดงาน ทีม หัวข้อ สมาชิก และ PIN ไม่เปลี่ยน
  // สำรองไว้ในแท็บ Backup ก่อน ไม่เก็บลงสถิติรายปี
  admin_clear: function (a) {
    var u = need_(a, MANAGE), r = checkPin_(u.id, a.p_pin);
    if (r !== 'OK') return { ok: false, error: r };
    return withLock_(function () {
      var n = read_('Scores').length;
      if (n) { ensureTab_('Backup'); saveTo_('Backup', u); }
      clearScores_();
      set_({ round: settings_().round + 1 });
      return { ok: true, cleared: n };
    });
  },

  // เตรียมงานปีถัดไป: เก็บผลงานจริงลงสถิติ ล้างคะแนน แล้วใส่ข้อความของปีใหม่
  admin_new_event: function (a) {
    var u = need_(a, MANAGE), title = name_(a.p_title, 150), detail = a.p_detail ? name_(a.p_detail, 150) : '', year = year_(a.p_year);
    var r = checkPin_(u.id, a.p_pin);
    if (r !== 'OK') return { ok: false, error: r };
    return withLock_(function () {
      var c = settings_(), saved = c.mode === 'live' && read_('Scores').length > 0, next = c.next_team || 1;
      if (saved) saveHistory_(u);
      clearScores_();
      if (a.p_clear_teams) {
        read_('Teams').forEach(function (t) { next = Math.max(next, t.id + 1); });
        write_('Teams', [{ id: next, name: 'ทีมที่ 1' }, { id: next + 1, name: 'ทีมที่ 2' }]);
        next += 2;
      }
      if (a.p_clear_judges) {
        var n = 0;
        write_('Members', read_('Members').map(function (m) {
          if (m.role === 'judge') { m.name = 'กรรมการ ' + (++n); m.pin_hash = ''; m.fails = 0; m.locked_until = ''; }
          return m;
        }));
        var keep = pins_();
        judges_().forEach(function (j) { delete keep[j.id]; });
        writeUsers_(keep);
      }
      set_({ mode: 'demo', round: c.round + 1, title: title, detail: detail, year: year, next_team: next });
      return { ok: true, saved: saved };
    });
  },

  admin_history: function (a) {
    need_(a, MANAGE);
    return read_('History').map(function (h) {
      return { id: h.id, saved_at: new Date(h.saved_at).toISOString(), data: saved_(h) };
    }).reverse();
  },

  history_delete: function (a) {
    var u = need_(a, MANAGE), r = checkPin_(u.id, a.p_pin);
    if (r !== 'OK') return { ok: false, error: r };
    return withLock_(function () {
      write_('History', read_('History').filter(function (h) { return h.id !== a.p_id; }));
      return { ok: true };
    });
  },

  admin_fill_demo: function (a) {
    return withLock_(function () {
      var u = need_(a, MANAGE), c = settings_(), rows = [];
      if (c.mode !== 'demo') throw new Error('LIVE');
      judges_().forEach(function (j) {
        read_('Teams').forEach(function (t) {
          var row = { judge_id: j.id, team_id: t.id, updated_at: new Date() };
          c.criteria.forEach(function (k, i) { row['s' + (i + 1)] = Math.round(k.max * (1 + Math.random())) / 2; });
          rows.push(row);
        });
      });
      write_('Scores', rows);
      return results_(u);
    });
  },

  admin_unlock: function (a) {
    return withLock_(function () {
      var u = need_(a, MANAGE);
      judge_(a.p_judge);
      patchMember_(a.p_judge, { confirmed_at: '' });
      return results_(u);
    });
  },

  // {title, detail, criteria:[{name,max,from}], teams:[{id,name}]} ทีมใหม่ไม่มี id หัวข้อใหม่ไม่มี from (ลำดับเดิม)
  // เพิ่มทีมหรือต่อท้ายหัวข้อ: ทำได้ทุกโหมด คะแนนเดิมอยู่ครบ แต่กรรมการต้องให้คะแนนส่วนที่เพิ่มแล้วยืนยันใหม่
  // ลบ หรือเปลี่ยนคะแนนเต็มของหัวข้อเดิม: ทำได้เฉพาะโหมดทดลอง และล้างคะแนนทดลอง
  admin_setup: function (a) {
    return withLock_(function () {
      var u = need_(a, MANAGE), c = settings_(), p = a.p_config || {}, old = read_('Teams');
      if (!Array.isArray(p.criteria) || !Array.isArray(p.teams)) throw new Error('COUNT');
      if (!p.criteria.length || p.criteria.length > 10 || !p.teams.length || p.teams.length > 40) throw new Error('COUNT');
      var year = p.year == null ? c.year : year_(p.year), title = name_(p.title, 150), detail = p.detail ? name_(p.detail, 150) : '';
      var crit = p.criteria.map(function (x) {
        if (!(Math.floor(x.max) === x.max && x.max >= 1 && x.max <= 100)) throw new Error('MAX');
        return { name: name_(x.name, 80), max: x.max };
      });
      var known = old.map(function (t) { return t.id; }), next = c.next_team || 1;
      known.forEach(function (id) { next = Math.max(next, id + 1); });
      var seen = {}, teams = p.teams.map(function (t) {
        var id = known.indexOf(t.id) >= 0 && !seen[t.id] ? t.id : next++;
        seen[id] = true;
        return { id: id, name: name_(t.name, 80) };
      });
      var tracked = p.criteria.some(function (x) { return x.from != null; });
      var changed = c.criteria.some(function (k, i) {
        return !crit[i] || crit[i].max !== k.max || (tracked && p.criteria[i].from !== i);
      }) || known.some(function (id) { return !seen[id]; });
      var added = crit.length > c.criteria.length || teams.length > old.length;
      if (changed && c.mode === 'live') throw new Error('LIVE');
      if (changed) clearScores_();
      else if (added) unconfirm_();
      write_('Teams', teams);
      write_('Criteria', crit);
      set_({ title: title, detail: detail, year: year, round: c.round + (changed ? 1 : 0), next_team: next });
      return results_(u);
    });
  },

  // ---------- สมาชิก ----------
  // เพิ่มได้เฉพาะกรรมการ บัญชีผู้ดูผลเพิ่มจากหน้าเว็บไม่ได้ เพื่อให้มีเฉพาะพี่น้ำกับพี่อุ๋ยที่ดูผลได้
  member_save: function (a) {
    return withLock_(function () {
      var u = need_(a, MANAGE), n = name_(a.p_name, 80);
      if (a.p_id) {
        if (!member_(a.p_id)) throw new Error('MEMBER');
        patchMember_(a.p_id, { name: n });
        writeUsers_(pins_());
      } else {
        if (settings_().mode === 'live') throw new Error('LIVE');
        if (judges_().length >= 15) throw new Error('COUNT');
        var all = read_('Members'), at = all.map(function (m) { return m.role; }).lastIndexOf('judge') + 1;
        all.splice(at, 0, { id: 'judge-' + Utilities.getUuid().slice(0, 8), name: n, role: 'judge', fails: 0 });
        write_('Members', all);
        writeUsers_(pins_());
      }
      return results_(member_(u.id));
    });
  },

  member_delete: function (a) {
    return withLock_(function () {
      var u = need_(a, MANAGE);
      if (settings_().mode === 'live') throw new Error('LIVE');
      judge_(a.p_id);
      if (judges_().length < 2) throw new Error('COUNT');
      write_('Members', read_('Members').filter(function (m) { return m.id !== a.p_id; }));
      write_('Scores', read_('Scores').filter(function (s) { return s.judge_id !== a.p_id; }));
      writeUsers_(pins_());
      return results_(u);
    });
  },

  // ออก PIN ใหม่ PIN เดิมและการเข้าสู่ระบบเดิมของคนนั้นใช้ไม่ได้ทันที
  member_pin: function (a) {
    var u = need_(a, MANAGE), r = checkPin_(u.id, a.p_pin);
    if (r !== 'OK') return { ok: false, error: r };
    return withLock_(function () {
      var m = member_(a.p_id);
      if (!m) throw new Error('MEMBER');
      // พี่น้ำและพี่อุ๋ยเปลี่ยน PIN ของกรรมการและของตัวเองได้ ส่วนแอดมินระบบเปลี่ยนได้ทุกคน
      if (m.role !== 'judge' && m.id !== u.id && u.role !== 'super') throw new Error('PIN_OWN');
      var pin = newPin_(m.id);
      return { ok: true, pin: pin, token: m.id === u.id ? makeToken_(member_(u.id)) : null };
    });
  }
};

// ==================== ข้อมูล ====================

function voteState_(u) {
  var c = settings_(), mine = read_('Scores').filter(function (s) { return s.judge_id === u.id; });
  return { name: u.name, mode: c.mode, round: c.round, title: c.title, detail: c.detail, criteria: c.criteria,
    confirmed: !!u.confirmed_at,
    teams: read_('Teams').map(function (t) {
      var s = mine.filter(function (x) { return x.team_id === t.id; })[0];
      return { id: t.id, name: t.name, scores: s ? vals_(s, c.criteria) : null };
    }) };
}
function results_(u) {
  var c = settings_(), all = read_('Members'), teams = read_('Teams');
  var js = all.filter(function (m) { return m.role === 'judge'; });
  var scores = read_('Scores').filter(function (s) {
    return js.some(function (j) { return j.id === s.judge_id; }) && teams.some(function (t) { return t.id === s.team_id; });
  });
  var progress = {};
  js.forEach(function (j) { progress[j.id] = scores.filter(function (s) { return s.judge_id === j.id && full_(vals_(s, c.criteria)); }).length; });
  return { api: API_LEVEL, name: u.name, mode: c.mode, round: c.round, year: c.year, title: c.title, detail: c.detail, criteria: c.criteria,
    progress: progress,
    judges: js.map(function (j) { return { id: j.id, name: j.name, confirmed: !!j.confirmed_at }; }),
    members: all.map(function (m) { return { id: m.id, name: m.name, role: m.role, has_pin: !!m.pin_hash }; }),
    teams: teams.map(function (t) { return { id: t.id, name: t.name }; }),
    scores: scores.map(function (s) { return { judge: s.judge_id, team: s.team_id, scores: vals_(s, c.criteria) }; }) };
}
// หัวข้อที่เพิ่มทีหลังและยังไม่ได้ให้คะแนนเป็น null ไม่ใช่ 0
function vals_(s, crit) {
  return crit.map(function (k, i) { var v = s['s' + (i + 1)]; return v === '' || v == null ? null : Number(v) || 0; });
}
function full_(vals) { return !!vals && vals.every(function (v) { return v !== null; }); }
function unconfirm_() { write_('Members', read_('Members').map(function (m) { m.confirmed_at = ''; return m; })); }
function clearScores_() {
  write_('Scores', []);
  unconfirm_();
}
function saved_(row) {
  var text = '';
  for (var i = 1; i <= 8; i++) text += row['data' + i] || '';
  return JSON.parse(text);
}
function saveHistory_(u) { saveTo_('History', u); }
function saveTo_(tab, u) {
  var d = results_(u);
  ['api', 'name', 'members', 'progress'].forEach(function (k) { delete d[k]; });
  var text = JSON.stringify(d), rows = read_(tab);
  var row = { id: rows.reduce(function (n, h) { return Math.max(n, h.id); }, 0) + 1, saved_at: new Date(), saved_by: u.id };
  // หนึ่งเซลล์เก็บได้ไม่เกิน 50,000 ตัวอักษร จึงแบ่งเป็นหลายคอลัมน์
  if (text.length > 8 * 45000) throw new Error('COUNT');
  for (var i = 0; i * 45000 < text.length; i++) row['data' + (i + 1)] = text.substr(i * 45000, 45000);
  upsert_(tab, function () { return false; }, row);
}
function settings_() {
  var c = {};
  read_('Settings').forEach(function (r) { c[r.key] = r.value; });
  var y = Number(c.year) || Number((String(c.detail).match(/25\d\d/) || [])[0]) || new Date().getFullYear() + 543;
  return { year: y, mode: c.mode === 'live' ? 'live' : 'demo', round: Number(c.round) || 1, next_team: Number(c.next_team) || 0,
    title: String(c.title || ''), detail: String(c.detail || ''),
    criteria: read_('Criteria').map(function (k) { return { name: k.name, max: Number(k.max) }; }) };
}
function year_(v) { if (!(Math.floor(v) === v && v >= 2500 && v <= 2700)) throw new Error('YEAR'); return v; }
function set_(o) {
  Object.keys(o).forEach(function (k) { upsert_('Settings', function (r) { return r.key === k; }, { key: k, value: o[k] }); });
}
function member_(id) { return read_('Members').filter(function (m) { return m.id === id; })[0] || null; }
function judges_() { return read_('Members').filter(function (m) { return m.role === 'judge'; }); }
function judge_(id) { var m = member_(id); if (!m || m.role !== 'judge') throw new Error('MEMBER'); return m; }
function patchMember_(id, o) {
  var m = member_(id);
  Object.keys(o).forEach(function (k) { m[k] = o[k]; });
  upsert_('Members', function (x) { return x.id === id; }, m);
}
// ตัด = + ' ที่ขึ้นต้น เพื่อไม่ให้ชื่อกลายเป็นสูตรในชีต
function name_(v, max) {
  var s = String(v == null ? '' : v).replace(/^[=+'\s]+/, '').trim();
  if (!s || s.length > max) throw new Error('NAME');
  return s;
}

// ---------- อ่านและเขียนแท็บ (แถวแรกเป็นหัวตาราง) ----------
function sheet_(tab) {
  var sh = SpreadsheetApp.getActive().getSheetByName(tab);
  if (!sh) throw new Error('SETUP');
  return sh;
}
function read_(tab) {
  var sh = sheet_(tab), head = TABS[tab], n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, head.length).getValues().map(function (r) {
    var o = {};
    head.forEach(function (h, i) { o[h] = h === 'name' || h === 'role' || (tab === 'Members' && h === 'id') ? String(r[i]).trim() : r[i]; });
    return o;
  }).filter(function (o) { return o[head[0]] !== '' && !(tab === 'Members' && !o.name); });
}
function row_(tab, o) { return TABS[tab].map(function (h) { return o[h] == null ? '' : o[h]; }); }
function write_(tab, rows) {
  var sh = sheet_(tab), w = TABS[tab].length, n = sh.getLastRow() - 1;
  if (rows.length) sh.getRange(2, 1, rows.length, w).setValues(rows.map(function (o) { return row_(tab, o); }));
  if (n > rows.length) sh.getRange(2 + rows.length, 1, n - rows.length, w).clearContent();
}
function upsert_(tab, match, o) {
  var sh = sheet_(tab), head = TABS[tab], n = sh.getLastRow() - 1, at = -1;
  if (n > 0) {
    sh.getRange(2, 1, n, head.length).getValues().some(function (r, i) {
      var x = {};
      head.forEach(function (h, k) { x[h] = r[k]; });
      if (match(x)) { at = i; return true; }
      return false;
    });
  }
  sh.getRange(at < 0 ? Math.max(n, 0) + 2 : at + 2, 1, 1, head.length).setValues([row_(tab, o)]);
}
function withLock_(f) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('BUSY');
  try { var out = f(); SpreadsheetApp.flush(); return out; } finally { lock.releaseLock(); }
}

// ==================== PIN และการเข้าสู่ระบบ ====================

function secret_() {
  var p = PropertiesService.getScriptProperties(), s = p.getProperty('SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); p.setProperty('SECRET', s); }
  return s;
}
function hmac_(text) {
  return Utilities.computeHmacSha256Signature(text, secret_(), Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}
function hash_(id, salt, pin) { return 'h.' + salt + '.' + hmac_('pin|' + id + '|' + salt + '|' + pin); }

function pinFrom_(id, salt) { return ('000000' + parseInt(hmac_('newpin|' + salt + '|' + id).slice(0, 12), 16) % 1000000).slice(-6); }
function newPin_(id) {
  var salt = Utilities.getUuid().replace(/-/g, '').slice(0, 12), pin = pinFrom_(id, salt), pins = pins_();
  patchMember_(id, { pin_hash: hash_(id, salt, pin), fails: 0, locked_until: '' });
  pins[id] = pin;
  writeUsers_(pins);
  return pin;
}
// แท็บ Users: {id: PIN} เฉพาะค่าที่เป็นตัวเลข 6 หลัก
function pins_() {
  var o = {};
  if (!SpreadsheetApp.getActive().getSheetByName('Users')) return o;
  read_('Users').forEach(function (r) {
    var p = typeof r.pin === 'number' ? ('000000' + r.pin).slice(-6) : String(r.pin).trim();
    if (/^\d{6}$/.test(p)) o[r.id] = p;
  });
  return o;
}
function writeUsers_(pins) {
  if (!SpreadsheetApp.getActive().getSheetByName('Users')) return;
  write_('Users', read_('Members').map(function (m) {
    return { name: m.name, role_th: { judge: 'กรรมการ', admin: 'ผู้ดูผลคะแนน', super: 'แอดมินระบบ' }[m.role] || m.role, pin: pins[m.id] || '', id: m.id };
  }));
}
// ผิดครบ 5 ครั้งพักบัญชี 2 นาที
function checkPin_(id, pin) {
  return withLock_(function () {
    var m = member_(id);
    if (!m) return 'BAD_PIN';
    // ถ้ามีคนแก้ PIN ในแท็บ Users ให้ยึดค่าในแท็บ และ PIN เดิมใช้ไม่ได้ทันที
    var typed = pins_()[id], salt = m.pin_hash && m.pin_hash.split('.')[1];
    if (typed && (!salt || hash_(id, salt, typed) !== m.pin_hash)) {
      patchMember_(id, { pin_hash: hash_(id, Utilities.getUuid().replace(/-/g, '').slice(0, 12), typed) });
      m = member_(id);
    }
    if (!m.pin_hash) return 'BAD_PIN';
    if (Number(m.locked_until) > Date.now()) return 'LOCKED';
    if (m.pin_hash === hash_(id, m.pin_hash.split('.')[1], String(pin))) {
      if (m.fails || m.locked_until) patchMember_(id, { fails: 0, locked_until: '' });
      return 'OK';
    }
    var lock = Number(m.fails) + 1 >= 5;
    patchMember_(id, lock ? { fails: 0, locked_until: Date.now() + 120000 } : { fails: Number(m.fails) + 1 });
    return lock ? 'LOCKED' : 'BAD_PIN';
  });
}
// token อายุ 7 วัน ผูกกับ PIN ปัจจุบัน เปลี่ยน PIN แล้ว token เดิมใช้ไม่ได้
function sign_(m, exp) { return hmac_('token|' + m.id + '|' + m.role + '|' + exp + '|' + m.pin_hash); }
function makeToken_(m) { var exp = Date.now() + 7 * 864e5; return m.id + '|' + exp + '|' + sign_(m, exp); }
function need_(a, role) {
  var p = String(a.p_token || '').split('|'), m = p.length === 3 && Number(p[1]) > Date.now() ? member_(p[0]) : null;
  if (!m || !m.pin_hash || sign_(m, p[1]) !== p[2]) throw new Error('SESSION');
  if ([].concat(role).indexOf(m.role) < 0) throw new Error('FORBIDDEN');
  return m;
}
