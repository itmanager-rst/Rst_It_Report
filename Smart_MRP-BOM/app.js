/* =============================================================================================
   SMART MRP & BOM สูตรการผลิต — SCRIPT MAP
   Single file by design (portable — open directly or serve as one index.html on GitHub Pages),
   organized into clearly-bannered sections below so any one feature area can be found/changed
   without reading the whole file. Search for the exact banner text to jump to a section.

     DATA MODEL                    — storage key, seed defaults, migrateState(), selective reset
     GOOGLE SHEET SYNC             — Apps Script Web App push/pull, ECOUNT export row-builders
     RBAC                          — ROLES map, canEdit()
     UTILS                         — formatting (fmtNum/fmtTHB/fmtDateThai/esc), el(), CSV/XLSX helpers
     SVG CHART HELPERS             — inline bar/line/donut chart builders (no external chart lib)
     RENDER: ROUTER                — render()/NAV — dispatches ui.view to the matching VIEW section
     VIEW: OVERVIEW                — dashboard KPIs
     VIEW: BOM                     — formulas/recipes, create/edit-formula modal, Excel import
     VIEW: PRODUCTION COST         — per-product cost breakdown
     VIEW: MRP                     — material requirement calc + multi-SKU "แผนผลิต" production plans
     VIEW: PURCHASE REQUESTS       — PR draft cart → issue → approve, Excel export
     VIEW: WORK ORDERS             — WO list/detail, sub-WO-step material issue, print docs
     VIEW: KANBAN                  — per-step-row shop-floor board
     VIEW: SHOP FLOOR DAILY LOG    — daily production/defect entry
     VIEW: STOCK                   — raw-material warehouse, purchase requests, min-order-qty
     VIEW: PURCHASE PRICE STATUS   — สถานะการซื้อ, purchase-history import/pricing
     VIEW: WIP                     — work-in-progress warehouse, material↔WIP moves
     VIEW: FINISHED GOODS          — FG stock
     VIEW: AI & LINE NOTIFY        — AI insights panel, LINE Notify webhook
     VIEW: SETTINGS                — all configuration tabs (steps, categories, roles, operators, ...)
     WIRING                        — boot sequence, top-level event delegation
   ============================================================================================= */
/* ======================= DATA MODEL ======================= */
const STORAGE_KEY = 'agriforgeMrp_state_v2';
const DEFAULT_STEPS = ['ตัด','กลึง','เจียร์','เลื่อย','เชื่อม','ทำสี','ประกอบ','QC'];
const DEFAULT_CATEGORIES = ['ชุดผาน (Disc Implements)','ใบมีดดันดิน (Blades)','เครื่องเจาะ (Boring)','อุปกรณ์เสริมอื่นๆ'];
const DEFAULT_MATERIAL_CATEGORIES = ['เหล็ก & โลหะแผ่น','ไฮดรอลิก','ชิ้นส่วนสำเร็จรูป','สี & เคมีภัณฑ์','ฮาร์ดแวร์ & น็อต'];
const DEFAULT_DEPARTMENTS = ['ฝ่ายผลิต (Production)','ฝ่ายจัดซื้อ (Purchasing)','คลังสินค้า (Warehouse)','ฝ่ายขาย (Sales)','ควบคุมคุณภาพ (QC)'];
// Round K: no more seeded example names — operators are added by the user themselves at
// ตั้งค่า > ผู้ปฏิบัติงาน, so a fresh system doesn't ship with placeholder staff on the roster.
const DEFAULT_OPERATORS = [];
const DEFAULT_PROJECTS = [];
const DEFAULT_LOCATIONS = [];
// The system's "today" — computed fresh every time the page loads/refreshes, instead of a fixed
// value, so every date shown or stamped by the app (WO/PR dates, daily-log entries, sales, sub-WO
// issue timestamps, etc.) always reflects the real current date.
function nowDateStr(){ try{ return new Date(Date.now()+7*36e5).toISOString().slice(0,10); /* เวลาไทย ไม่เช่นนั้นก่อน 7 โมงเช้าจะได้วันเมื่อวาน */ }catch(e){ return '2026-08-23'; } }
let TODAY = nowDateStr();

/* ======================= RBAC =======================
   Round K: per-role module permissions became USER-CONFIGURABLE (ตั้งค่า > กำหนดสิทธิ์) instead of
   fixed in code, but roles themselves were still a fixed hardcoded list with a plain edit/no-edit
   toggle per module.
   Round M: roles are now ALSO user-manageable (add a new role, rename any role's label, delete a
   CUSTOM role) via ตั้งค่า > กำหนดสิทธิ์, and each role×module cell is a 3-level access setting
   instead of a checkbox: 'edit' (ดู+แก้ไข), 'view' (ดูอย่างเดียว), 'none' (ซ่อนโมดูลนี้ทั้งหมด — ไม่
   แสดงในเมนูด้านซ้าย, redirect ออกทันทีถ้ากำลังเปิดอยู่ — see ensureViewAccessible()).
   ROLES below is now only the BUILT-IN SEED DATA: each built-in role's Thai label + its
   ORIGINAL/DEFAULT edit-module list, used just once to seed state.roles/state.rolePermissions on a
   fresh system, and as a defensive fallback if either is ever missing. All live role/permission data
   the app actually reads lives on state.roles (array of {id,label,builtin}) and
   state.rolePermissions (roleId -> {moduleId: 'edit'|'view'|'none'}). Built-in roles can be renamed
   but never deleted (a handful of narrower checks elsewhere in the app, e.g. the "จำนวนสั่งซื้อขั้นต่ำ"
   field on the Stock page, key off the RAW ROLE ID 'purchasing'/'admin' directly rather than through
   canEdit() — deleting those ids out from under that code would silently strand the feature with no
   way to reach it again). Declared with const so it must load before seedData() runs at boot; nothing
   here depends on anything declared later in the file. */
const ROLES = {
  admin:      {label:'ผู้ดูแลระบบ',      edits:['bom','cost','mrp','pr','wo','shopfloor','stock','wip','fg','overview','ai','settings','kanban','purchaseStatus']},
  manager:    {label:'ผู้จัดการโรงงาน',  edits:['bom','cost','mrp','pr','wo','shopfloor','stock','wip','fg','overview','ai','settings','kanban','purchaseStatus']},
  supervisor: {label:'หัวหน้ากะ',        edits:['wo','shopfloor','kanban']},
  warehouse:  {label:'เจ้าหน้าที่คลัง',   edits:['stock','pr','purchaseStatus']},
  production: {label:'ฝ่ายผลิต',         edits:['shopfloor','kanban']},
  sales:      {label:'ฝ่ายขาย',          edits:['overview']},
  // Same page-level access as เจ้าหน้าที่คลัง (warehouse) — the extra privilege this role has (editing
  // a material's จำนวนสั่งซื้อขั้นต่ำ) is gated separately by ui.role==='purchasing' directly at the
  // stock page, not through canEdit(), since it's narrower than the general 'stock' edit permission.
  purchasing: {label:'ฝ่ายจัดซื้อ',       edits:['stock','pr','purchaseStatus']},
};
const PERMISSION_MODULES = [
  {id:'overview', label:'ภาพรวม & กำไร'}, {id:'bom', label:'สูตรการผลิต (BOM)'}, {id:'cost', label:'ต้นทุนการผลิต'},
  {id:'mrp', label:'วางแผนผลิต (MRP)'}, {id:'plan', label:'แผนวัตถุดิบ & สั่งซื้อ'}, {id:'pr', label:'ใบขอซื้อ (PR)'}, {id:'wo', label:'ใบสั่งผลิต (WO)'},
  {id:'shopfloor', label:'บันทึกผลผลิตรายวัน'}, {id:'kanban', label:'ติดตามหน้างาน (Kanban)'}, {id:'stock', label:'คลังวัตถุดิบ'},
  {id:'purchaseStatus', label:'สถานะการซื้อ'}, {id:'wip', label:'คลังสินค้าระหว่างทำ'}, {id:'fg', label:'สินค้าสำเร็จรูป'},
  {id:'ai', label:'AI & LINE Notify'}, {id:'settings', label:'ตั้งค่า'},
];
const PERMISSION_LEVELS = ['edit','view','none'];
// Default built-in roles list, {id,label,builtin:true} — the live/editable copy is state.roles.
const DEFAULT_ROLES = Object.keys(ROLES).map(function(r){ return {id:r, label:ROLES[r].label, builtin:true}; });
function defaultRolePermissionsFor(roleId){
  const builtin = ROLES[roleId];
  const obj = {};
  PERMISSION_MODULES.forEach(function(m){ obj[m.id] = (builtin && builtin.edits.indexOf(m.id)!==-1) ? 'edit' : 'view'; });
  return obj;
}
function defaultRolePermissions(){
  const acc = {};
  DEFAULT_ROLES.forEach(function(r){ acc[r.id] = defaultRolePermissionsFor(r.id); });
  return acc;
}
// 'edit' | 'view' | 'none' — falls back sanely if state.roles/state.rolePermissions is ever missing
// an entry for the current role (shouldn't happen once migrateState has run, but defensive).
function roleModulePerm(role, mod){
  const perms = state.rolePermissions && state.rolePermissions[role];
  if(perms && typeof perms==='object' && !Array.isArray(perms) && PERMISSION_LEVELS.indexOf(perms[mod])!==-1) return perms[mod];
  return 'view';
}
function canEdit(mod){ return roleModulePerm(ui.role, mod)==='edit'; }
// A module set to 'none' for the current role is fully hidden — no sidebar entry, and any direct
// navigation to it gets redirected away (see ensureViewAccessible(), called every render()).
function canView(mod){ return roleModulePerm(ui.role, mod)!=='none'; }

function seedData(){
  return {
    materials:[
      {id:'MAT-101', name:'เหล็กแผ่นรีดร้อน SS400 หนา 6มม.', category:'เหล็ก & โลหะแผ่น', unit:'กก.', unitCost:32, stock:2400, min:1500, safety:800, supplier:'บจ.สยามเหล็กแผ่น',
        bulk:{bulkUnit:'แผ่น (1.22×2.44 ม.)', bulkCost:4200, yieldQty:140.2, yieldUnit:'กก.', wastePct:6}},
      {id:'MAT-102', name:'เหล็กท่อไร้ตะเข็บ (Seamless Pipe) 2"', category:'เหล็ก & โลหะแผ่น', unit:'กก.', unitCost:45, stock:850, min:600, safety:300, supplier:'บจ.ไทยท่อเหล็ก',
        bulk:{bulkUnit:'เส้น (6 เมตร)', bulkCost:1440, yieldQty:32, yieldUnit:'กก.', wastePct:2}},
      {id:'MAT-103', name:'ใบผานโบรอน 24 นิ้ว (Boron Steel Disc 24")', category:'ชิ้นส่วนสำเร็จรูป', unit:'แผ่น', unitCost:980, stock:42, min:30, safety:15, supplier:'บจ.อิมพอร์ตสตีล'},
      {id:'MAT-104', name:'ใบผานโบรอน 26 นิ้ว (Boron Steel Disc 26")', category:'ชิ้นส่วนสำเร็จรูป', unit:'แผ่น', unitCost:1150, stock:18, min:20, safety:10, supplier:'บจ.อิมพอร์ตสตีล'},
      {id:'MAT-105', name:'กระบอกสูบไฮดรอลิก 3"x8"', category:'ไฮดรอลิก', unit:'ชุด', unitCost:3200, stock:14, min:12, safety:6, supplier:'บจ.ไฮดรอลิกไทย'},
      {id:'MAT-106', name:'สายไฮดรอลิกแรงดันสูง', category:'ไฮดรอลิก', unit:'เมตร', unitCost:165, stock:320, min:250, safety:120, supplier:'บจ.ไฮดรอลิกไทย'},
      {id:'MAT-107', name:'ตลับลูกปืนเสื้อคู่ (Double Pillow Block Bearing)', category:'ชิ้นส่วนสำเร็จรูป', unit:'ตัว', unitCost:420, stock:38, min:40, safety:20, supplier:'บจ.แบริ่งเซ็นเตอร์'},
      {id:'MAT-108', name:'สีพ่นอุตสาหกรรมอีพ็อกซี่', category:'สี & เคมีภัณฑ์', unit:'ลิตร', unitCost:285, stock:60, min:50, safety:25, supplier:'บจ.สีอุตสาหกรรมไทย'},
      {id:'MAT-109', name:'โบลท์ยึดโครงสร้างเกรด 10.9 (M16)', category:'ฮาร์ดแวร์ & น็อต', unit:'ตัว', unitCost:18, stock:3200, min:2000, safety:1000, supplier:'บจ.น็อตอุตสาหกรรม'},
    ],
    products:[
      {id:'TI-101', name:'ชุดผานพรวน 6 จาน 24 นิ้ว (Disc Harrow)', category:'ชุดผาน (Disc Implements)', active:true, unit:'ชุด', price:19590, markupPct:35, scrapPct:4, laborWeld:450, laborAssemble:380, overhead:650, stock:6,
        bom:[
          {materialId:'MAT-101', qty:45, steps:['ตัด','เจียร์','เชื่อม']},
          {materialId:'MAT-102', qty:18, steps:['ตัด','เชื่อม']},
          {materialId:'MAT-103', qty:6, steps:['กลึง','ประกอบ']},
          {materialId:'MAT-107', qty:6, steps:['ประกอบ']},
          {materialId:'MAT-108', qty:3.5, steps:['ทำสี']},
          {materialId:'MAT-109', qty:48, steps:['ประกอบ']},
        ]},
      {id:'TI-102', name:'ชุดใบมีดดันดินหน้าแทรกเตอร์ 50-70 HP (Front Dozer Blade)', category:'ใบมีดดันดิน (Blades)', active:true, unit:'ชุด', price:19320, markupPct:35, scrapPct:5, laborWeld:620, laborAssemble:420, overhead:800, stock:3,
        bom:[
          {materialId:'MAT-101', qty:68, steps:['ตัด','เจียร์','เชื่อม']},
          {materialId:'MAT-102', qty:12, steps:['ตัด','เชื่อม']},
          {materialId:'MAT-105', qty:2, steps:['ประกอบ']},
          {materialId:'MAT-106', qty:4, steps:['ประกอบ']},
          {materialId:'MAT-108', qty:5, steps:['ทำสี']},
          {materialId:'MAT-109', qty:36, steps:['ประกอบ']},
        ]},
      {id:'TI-103', name:'ชุดผานบุกเบิก 3 จาน 26 นิ้ว', category:'ชุดผาน (Disc Implements)', active:true, unit:'ชุด', price:12850, markupPct:35, scrapPct:4, laborWeld:400, laborAssemble:300, overhead:550, stock:8,
        bom:[
          {materialId:'MAT-101', qty:38, steps:['ตัด','เจียร์','เชื่อม']},
          {materialId:'MAT-102', qty:15, steps:['ตัด','เชื่อม']},
          {materialId:'MAT-104', qty:3, steps:['กลึง','ประกอบ']},
          {materialId:'MAT-107', qty:3, steps:['ประกอบ']},
          {materialId:'MAT-108', qty:2.8, steps:['ทำสี']},
          {materialId:'MAT-109', qty:30, steps:['ประกอบ']},
        ]},
      {id:'TI-104', name:'เครื่องเจาะหลุมดินติดท้ายแทรกเตอร์ (PTO Post Hole Digger)', category:'เครื่องเจาะ (Boring)', active:true, unit:'เครื่อง', price:5450, markupPct:35, scrapPct:3.5, laborWeld:350, laborAssemble:280, overhead:480, stock:5,
        bom:[
          {materialId:'MAT-101', qty:22, steps:['ตัด','เจียร์','เชื่อม']},
          {materialId:'MAT-102', qty:9, steps:['เลื่อย','กลึง','เชื่อม']},
          {materialId:'MAT-107', qty:2, steps:['ประกอบ']},
          {materialId:'MAT-108', qty:1.8, steps:['ทำสี']},
          {materialId:'MAT-109', qty:20, steps:['ประกอบ']},
        ]},
    ],
    workOrders:[
      {id:'WO-2026-0020', productId:'TI-103', targetQty:15, lotNo:'LOT-2026-08-018', status:'เสร็จสิ้น', started:true, created:'2026-08-14', due:'2026-08-19'},
      {id:'WO-2026-0021', productId:'TI-101', targetQty:20, lotNo:'LOT-2026-08-021', status:'กำลังผลิต', started:true, created:'2026-08-19', due:'2026-08-27'},
      {id:'WO-2026-0022', productId:'TI-102', targetQty:10, lotNo:'LOT-2026-08-022', status:'รอเริ่มผลิต', started:false, created:'2026-08-22', due:'2026-08-30'},
    ],
    dailyLogs:(function(){
      const out=[]; let id=1;
      const rows=[
        ['2026-08-19','WO-2026-0021','ตัด',20,0],['2026-08-19','WO-2026-0021','เจียร์',14,1],
        ['2026-08-20','WO-2026-0021','ตัด',0,0],['2026-08-20','WO-2026-0021','เจียร์',6,0],['2026-08-20','WO-2026-0021','เชื่อม',10,0],
        ['2026-08-21','WO-2026-0021','เชื่อม',8,1],['2026-08-21','WO-2026-0021','กลึง',12,0],
        ['2026-08-22','WO-2026-0021','เชื่อม',2,0],['2026-08-22','WO-2026-0021','กลึง',5,0],['2026-08-22','WO-2026-0021','ทำสี',9,0],
        ['2026-08-14','WO-2026-0020','ตัด',15,0],['2026-08-15','WO-2026-0020','เจียร์',15,0],['2026-08-15','WO-2026-0020','เชื่อม',15,0],
        ['2026-08-16','WO-2026-0020','กลึง',15,0],['2026-08-17','WO-2026-0020','ทำสี',15,0],['2026-08-17','WO-2026-0020','ประกอบ',15,1],
        ['2026-08-18','WO-2026-0020','QC',15,0],
      ];
      rows.forEach(function(r){ out.push({id:'LOG-'+String(id++).padStart(4,'0'), date:r[0], woId:r[1], step:r[2], qty:r[3], defect:r[4]}); });
      return out;
    })(),
    purchaseRequests:[
      {id:'PR-2026-0031', items:[{materialId:'MAT-104', qty:60}], requestedDate:'2026-08-18', status:'อนุมัติแล้ว', approvedDate:'2026-08-19'},
      {id:'PR-2026-0032', items:[{materialId:'MAT-107', qty:120},{materialId:'MAT-108', qty:40}], requestedDate:'2026-08-21', status:'รออนุมัติ', approvedDate:null},
    ],
    stockLog:[
      {date:'2026-08-19', materialId:'MAT-101', type:'OUT', qty:936, ref:'WO-2026-0021'},
      {date:'2026-08-05', materialId:'MAT-105', type:'IN', qty:10, ref:'PO-2026-0071'},
    ],
    sales:[
      {id:'SO-0011', date:'2026-08-09', productId:'TI-101', qty:2},
      {id:'SO-0012', date:'2026-08-12', productId:'TI-103', qty:3},
      {id:'SO-0013', date:'2026-08-15', productId:'TI-104', qty:2},
      {id:'SO-0014', date:'2026-08-18', productId:'TI-101', qty:1},
      {id:'SO-0015', date:'2026-08-20', productId:'TI-102', qty:1},
      {id:'SO-0016', date:'2026-08-22', productId:'TI-103', qty:2},
    ],
    webhookUrl:'',
    categories: DEFAULT_CATEGORIES.slice(),
    materialCategories: DEFAULT_MATERIAL_CATEGORIES.slice(),
    departments: DEFAULT_DEPARTMENTS.slice(),
    productionSteps: DEFAULT_STEPS.slice(),
    operators: DEFAULT_OPERATORS.slice(),
    projects: DEFAULT_PROJECTS.slice(),
    locations: DEFAULT_LOCATIONS.slice(),
    // Round M: editable list of roles (ตั้งค่า > กำหนดสิทธิ์) — seeded from the built-in ROLES above,
    // but users can add their own roles from here on, so this (not ROLES) is the source of truth.
    roles: DEFAULT_ROLES.map(function(r){ return Object.assign({}, r); }),
    // Editable copy of each role's per-module access level ('edit'/'view'/'none') — seeded from
    // ROLES' built-in defaults above so a fresh system behaves exactly as before until someone changes it.
    rolePermissions: defaultRolePermissions(),
    nextRoleSeq: 1,
    purchasePriceHistory: [],
    productionPlans: [],
    stepLaborRates: {},
    nextWoSeq:23, nextPrSeq:33, nextSoSeq:17, nextLogSeq: 18, nextPlanSeq: 1,
    /* Remembered header-level defaults for the "ออกใบขอซื้อ -> บันทึกเข้า ECOUNT" form — prefilled
       each time so the PR officer doesn't retype company-standard values every issue. */
    prEcountDefaults: { pic:'', location:'RST ASIA', txnType:'ใบขอซื้อวัตถุดิบ', currency:'THB', exchangeRate:1, project:'', purpose:'เบิกใช้ในการผลิต', department: DEFAULT_DEPARTMENTS[0]||'' },
  };
}

let state = loadState();
function loadState(){
  try{ const raw = localStorage.getItem(STORAGE_KEY); if(raw) return migrateState(JSON.parse(raw)); }catch(e){}
  return seedData();
}
/* Backfills any fields missing from an older cached state (from a previous version of this
   app) so newer code that expects them never crashes on load. Every revision that adds a new
   top-level or per-item field to the data model should get a line here. */
function migrateState(s){
  if(!s || typeof s!=='object') return seedData();
  const d = seedData();
  ['materials','products','workOrders','dailyLogs','stockLog','sales'].forEach(function(k){
    if(!Array.isArray(s[k])) s[k] = d[k];
  });
  if(!Array.isArray(s.categories) || !s.categories.length) s.categories = d.categories.slice();
  if(!Array.isArray(s.materialCategories) || !s.materialCategories.length) s.materialCategories = d.materialCategories.slice();
  if(!Array.isArray(s.departments) || !s.departments.length) s.departments = d.departments.slice();
  if(!Array.isArray(s.productionSteps) || !s.productionSteps.length) s.productionSteps = d.productionSteps.slice();
  if(!Array.isArray(s.projects)) s.projects = d.projects.slice();
  if(!Array.isArray(s.locations)) s.locations = d.locations.slice();
  s.locations.forEach(function(loc){
    if(typeof loc.code!=='string') loc.code = '';
    if(typeof loc.name!=='string') loc.name = '';
    if(typeof loc.type!=='string') loc.type = '';
  });
  // Round M: state.roles is now the live/editable roles list (id/label/builtin) — backfill it from
  // the built-in defaults if this is an older cached state that predates it.
  if(!Array.isArray(s.roles) || !s.roles.length) s.roles = d.roles.slice().map(function(r){ return Object.assign({}, r); });
  else s.roles.forEach(function(r){
    if(typeof r.id!=='string' || !r.id) r.id = 'role_'+Math.random().toString(36).slice(2,8);
    if(typeof r.label!=='string' || !r.label) r.label = r.id;
    r.builtin = !!r.builtin;
  });
  if(typeof s.nextRoleSeq!=='number') s.nextRoleSeq = 1;
  if(!s.rolePermissions || typeof s.rolePermissions!=='object') s.rolePermissions = defaultRolePermissions();
  else {
    // Round K stored this as a plain array of edit-module-ids; Round M reshapes it into a per-module
    // 'edit'/'view'/'none' object. Anything that was in the old edit array becomes 'edit'; anything
    // NOT in it becomes 'view' (not 'none') so upgrading never silently hides a module someone could
    // already see before this change — only an explicit new choice can hide a module now.
    Object.keys(s.rolePermissions).forEach(function(r){
      const val = s.rolePermissions[r];
      if(Array.isArray(val)){
        const obj = {};
        PERMISSION_MODULES.forEach(function(m){ obj[m.id] = val.indexOf(m.id)!==-1 ? 'edit' : 'view'; });
        s.rolePermissions[r] = obj;
      } else if(val && typeof val==='object'){
        PERMISSION_MODULES.forEach(function(m){ if(PERMISSION_LEVELS.indexOf(val[m.id])===-1) val[m.id] = 'view'; });
      } else {
        s.rolePermissions[r] = defaultRolePermissionsFor(r);
      }
    });
  }
  // Every role in state.roles must have a permissions entry (a role added since the last save, or one
  // whose entry never made it through a partial sync, otherwise falls through to roleModulePerm()'s
  // own 'view' default anyway — this just keeps the settings-page matrix showing real saved values).
  s.roles.forEach(function(r){ if(!s.rolePermissions[r.id]) s.rolePermissions[r.id] = defaultRolePermissionsFor(r.id); });
  if(!Array.isArray(s.purchasePriceHistory)) s.purchasePriceHistory = [];
  if(typeof s.webhookUrl!=='string') s.webhookUrl = '';
  if(!s.prEcountDefaults || typeof s.prEcountDefaults!=='object') s.prEcountDefaults = d.prEcountDefaults;
  else ['pic','location','txnType','currency','exchangeRate','project','purpose','department'].forEach(function(k){ if(s.prEcountDefaults[k]===undefined) s.prEcountDefaults[k] = d.prEcountDefaults[k]; });
  if(typeof s.nextWoSeq!=='number') s.nextWoSeq = d.nextWoSeq;
  if(typeof s.nextPrSeq!=='number') s.nextPrSeq = d.nextPrSeq;
  if(typeof s.nextSoSeq!=='number') s.nextSoSeq = d.nextSoSeq;
  if(typeof s.nextLogSeq!=='number') s.nextLogSeq = d.nextLogSeq;
  if(typeof s.nextPlanSeq!=='number') s.nextPlanSeq = d.nextPlanSeq;
  if(!Array.isArray(s.productionPlans)) s.productionPlans = [];
  s.productionPlans.forEach(function(pl){
    (pl.lines||[]).forEach(function(ln){
      if(typeof ln.salesOrderNo!=='string') ln.salesOrderNo = '';
      if(typeof ln.deliveryDate!=='string') ln.deliveryDate = '';
    });
  });
  if(!s.stepLaborRates || typeof s.stepLaborRates!=='object') s.stepLaborRates = {};
  s.productionSteps.forEach(function(step){ if(typeof s.stepLaborRates[step]!=='number') s.stepLaborRates[step] = 0; });

  s.materials.forEach(function(m){
    if(typeof m.category!=='string' || !m.category) m.category = s.materialCategories[0]||'อื่นๆ';
    if(typeof m.min!=='number') m.min = 0;
    if(typeof m.safety!=='number') m.safety = 0;
    if(typeof m.stock!=='number') m.stock = 0;
    if(typeof m.unitCost!=='number') m.unitCost = 0;
    if(typeof m.supplier!=='string') m.supplier = '';
    if(typeof m.minOrderQty!=='number') m.minOrderQty = 0;
    // หน่วยแปลงราคาซื้อ→หน่วยใช้งาน (เช่น ซื้อเป็นราคา/กก. แต่ใช้ในสูตรเป็น/ชิ้น, หรือซื้อเป็น/ม้วน
    // แต่ใช้เป็น/เมตร) — purchaseUnit ว่าง = ราคาที่กรอก/นำเข้าอยู่ในหน่วยเดียวกับ m.unit อยู่แล้ว (ค่า
    // เริ่มต้น ไม่กระทบวัตถุดิบเดิม); purchaseToUsageRatio คือ "1 purchaseUnit เท่ากับกี่ m.unit"
    // ค่าเริ่มต้น 1 = no-op เสมอสำหรับวัตถุดิบที่ไม่ได้ตั้งค่านี้ไว้
    if(typeof m.purchaseUnit!=='string') m.purchaseUnit = '';
    if(typeof m.purchaseToUsageRatio!=='number' || !(m.purchaseToUsageRatio>0)) m.purchaseToUsageRatio = 1;
    // ราคาต้นทุนจริงที่ผู้ดูแลระบบ (admin) กำหนดทับค่าที่คำนวณได้ (บาทต่อ m.unit) — null = ไม่ override
    if(typeof m.costOverride!=='number' || isNaN(m.costOverride) || m.costOverride<0) m.costOverride = null;
  });
  s.products.forEach(function(p){
    if(typeof p.category!=='string' || !p.category) p.category = s.categories[0]||'อื่นๆ';
    if(!Array.isArray(p.bom)) p.bom = [];
    p.bom.forEach(function(c){ if(!Array.isArray(c.steps)) c.steps = []; });
    if(typeof p.active!=='boolean') p.active = true;
    if(typeof p.stock!=='number') p.stock = 0;
    // สินค้าสำเร็จรูป (!wipItem) เปิดใช้ "ใช้เป็นวัตถุดิบในสูตรอื่นได้" ได้จากหน้าสินค้าสำเร็จรูป — ไม่กระทบ
    // WIP items ที่ได้รับสิทธิ์นี้อยู่แล้วโดยอัตโนมัติผ่าน wipItem flag (ดู materialOptionGroupsHtml)
    if(typeof p.usableAsMaterial!=='boolean') p.usableAsMaterial = false;
    if(!p.laborByStep || typeof p.laborByStep!=='object'){
      // migrate the old fixed laborWeld/laborAssemble split into per-step labor (hours × rate/ชม.)
      // hours:1 preserves the old flat baht figure exactly as the rate, so stdCost is unchanged
      // until the user edits the hours/rate fields themselves.
      p.laborByStep = {};
      s.productionSteps.forEach(function(step){ p.laborByStep[step] = {hours:0, rate:0}; });
      if('เชื่อม' in p.laborByStep) p.laborByStep['เชื่อม'] = {hours:1, rate:p.laborWeld||0};
      if('ประกอบ' in p.laborByStep) p.laborByStep['ประกอบ'] = {hours:1, rate:p.laborAssemble||0};
    }
  });
  s.workOrders.forEach(function(w){
    if(!w.matDates || typeof w.matDates!=='object') w.matDates = {};
  });
  if(!Array.isArray(s.purchaseRequests)) s.purchaseRequests = [];
  s.purchaseRequests = s.purchaseRequests.map(function(r){
    if(!Array.isArray(r.items)) r = { id:r.id, items: r.materialId? [{materialId:r.materialId, qty:r.qty||0}] : [], requestedDate:r.requestedDate, status:r.status, approvedDate:r.approvedDate||null };
    if(typeof r.neededDate==='undefined') r.neededDate = null;
    return r;
  });
  if(!Array.isArray(s.operators)) s.operators = d.operators.slice();
  s.workOrders.forEach(function(w){
    if(!w.subWoNotes || typeof w.subWoNotes!=='object') w.subWoNotes = {};
    if(!w.subWoOperator || typeof w.subWoOperator!=='object') w.subWoOperator = {};
    if(typeof w.deliveredToFG!=='boolean') w.deliveredToFG = false;
    if(typeof w.kanbanStage!=='string') w.kanbanStage = null;
  });
  return s;
}
function persistLocal(){ try{ localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }catch(e){} }
// "Dirty" = this browser has a local edit that has not yet been confirmed pushed to the shared
// Google Sheet (e.g. the tab was closed before the debounced auto-push in scheduleAutoSync() had
// a chance to fire). Stored under its own localStorage key — deliberately NOT part of `state` —
// so it survives a reload and is never itself sent to/merged from the Sheet. See the boot
// sequence below for how this prevents an automatic pull-on-load from silently overwriting an
// edit that never made it to the Sheet.
const DIRTY_KEY = 'agriforgeMrp_dirty_v1';
function isDirty(){ try{ return localStorage.getItem(DIRTY_KEY)==='1'; }catch(e){ return false; } }
function markDirty(v){ try{ localStorage.setItem(DIRTY_KEY, v? '1':'0'); }catch(e){} }
function saveState(){ persistLocal(); markDirty(true); scheduleAutoSync(); }
function resetData(){
  state = seedData();
  // Quiet save — persist locally only, do NOT auto-push. Resetting to demo data should never
  // silently overwrite the real shared data already on the Google Sheet.
  persistLocal(); markDirty(false); setSyncBase(null);
  ui.view='overview'; render(); toast('รีเซ็ตข้อมูลตัวอย่างเรียบร้อยแล้ว','good');
}
/* Selectable data categories for the "ล้างข้อมูล" (clear data) feature — each entry knows how to
   count its own records and how to clear itself + reset any sequence numbers tied to it. Master/
   config data (categories, departments, production steps, operators, Google Sheet/ECOUNT settings
   — everything under "หน้าตั้งค่า") deliberately has NO entry here and is never touched by this
   feature, no matter which boxes are checked. */
const RESET_DATA_CATEGORIES = [
  {key:'products', label:'สินค้า/สูตรการผลิต', count:function(){ return state.products.length; }, clear:function(){ state.products = []; }},
  {key:'materials', label:'วัตถุดิบ', count:function(){ return state.materials.length; }, clear:function(){ state.materials = []; }},
  {key:'workOrders', label:'ใบสั่งผลิต (WO)', count:function(){ return state.workOrders.length; }, clear:function(){ state.workOrders = []; state.nextWoSeq = 1; }},
  {key:'dailyLogs', label:'บันทึกผลผลิตรายวัน', count:function(){ return state.dailyLogs.length; }, clear:function(){ state.dailyLogs = []; state.nextLogSeq = 1; }},
  {key:'stockLog', label:'ประวัติเข้า-ออกคลัง', count:function(){ return state.stockLog.length; }, clear:function(){ state.stockLog = []; }},
  {key:'purchaseRequests', label:'ใบขอซื้อ (PR)', count:function(){ return state.purchaseRequests.length; }, clear:function(){ state.purchaseRequests = []; state.nextPrSeq = 1; }},
  {key:'sales', label:'คำสั่งขาย (SO)', count:function(){ return state.sales.length; }, clear:function(){ state.sales = []; state.nextSoSeq = 1; }},
  {key:'purchasePriceHistory', label:'ประวัติราคาซื้อ (สถานะการซื้อ)', count:function(){ return state.purchasePriceHistory.length; }, clear:function(){ state.purchasePriceHistory = []; }},
  {key:'productionPlans', label:'แผนผลิต', count:function(){ return state.productionPlans.length; }, clear:function(){ state.productionPlans = []; state.nextPlanSeq = 1; }},
];
/* Clears only the CHECKED transactional/business-data categories (selectedKeys) to prepare the
   system for real production use. Master/config data under "หน้าตั้งค่า" (categories, departments,
   production steps, operators, Google Sheet/ECOUNT connection settings) is NEVER cleared by this
   button, regardless of selection — there is simply no checkbox for it. Also persists the cleared
   state LOCALLY ONLY (no auto-push) so an empty local state is never silently pushed over real
   data already on the connected Google Sheet — the user must explicitly re-sync afterward. */
function clearAllBusinessData(selectedKeys){
  const keys = selectedKeys && selectedKeys.length ? selectedKeys : RESET_DATA_CATEGORIES.map(function(c){ return c.key; });
  const cleared = [];
  RESET_DATA_CATEGORIES.forEach(function(c){
    if(keys.indexOf(c.key)!==-1){ c.clear(); cleared.push(c.label); }
  });
  // Quiet save — persist locally only, do NOT auto-push. The system always syncs automatically,
  // but a local data-clear must never silently wipe the real shared data on the Google Sheet.
  persistLocal(); markDirty(false);
  ui.view = 'settings'; ui.settingsTab = 'resetData';
  render();
  toast('ล้างข้อมูลเรียบร้อยแล้ว ('+cleared.join(', ')+') — ระบบจะไม่ส่งข้อมูลที่ล้างแล้วขึ้น Google Sheet ให้อัตโนมัติ กรุณาตรวจสอบข้อมูลบน Sheet ก่อน แล้วกด "ส่งข้อมูลขึ้น Sheet" เองถ้าต้องการให้ตรงกัน', 'good');
}

/* ======================= GOOGLE SHEET SYNC (Apps Script Web App) =======================
 * ระบบนี้เก็บข้อมูลหลักไว้ใน localStorage ของเบราว์เซอร์เสมอ (ทำงานได้แม้ไม่ได้ต่อเน็ต)
 * และซิงค์ขึ้น/ลง Google Sheet ผ่าน Apps Script Web App เมื่อผู้ใช้ตั้งค่า URL ไว้ที่
 * หน้า "ตั้งค่า > การเชื่อมต่อ" — ตัว URL เดียวกันนี้ยังใช้เป็นช่องทาง proxy ไปยัง ECOUNT API ด้วย
 * (credential ของ ECOUNT เก็บฝั่ง Apps Script เท่านั้น ไม่เก็บในไฟล์ HTML นี้ เพราะไฟล์นี้จะถูก
 * publish เป็นเว็บสาธารณะบน GitHub Pages)
 */
const CONFIG_KEY = 'agriforgeMrp_config_v1';
// Round L: the Apps Script Web App URL is no longer something each user pastes in for themselves at
// ตั้งค่า > การเชื่อมต่อ — it's the SAME shared backend for everyone using this file, so it's now a
// fixed constant baked directly into index.html instead of a per-browser Settings field. When the
// backend logic (apps-script/Code.gs) changes, redeploy it as a NEW VERSION of the SAME EXISTING
// deployment (Apps Script editor: Deploy > Manage deployments > ✏️ Edit > Version: "New version" >
// Deploy) — NOT a brand-new deployment, which would generate a different URL. That keeps this exact
// URL working, so everyone already using this file automatically gets the updated backend with
// nothing to reconfigure.
const SHEET_API_URL = 'https://script.google.com/macros/s/AKfycbyN4BAPIa4xleM0cf0W_-Zv8ASHXbFoSz1YyCNcHNHIImyJ-8tH8znuGRZL9dEt3SdXxQ/exec';
function loadConfig(){
  // sheetApiUrl is always forced to the constant above, regardless of what (if anything) is sitting
  // in localStorage from before this change. `autoSync` is kept only so an old persisted config
  // object doesn't error out on load — it no longer controls anything (Round Y follow-up: both
  // push and pull now always run automatically, see scheduleAutoSync()/boot sequence).
  try{ const raw = localStorage.getItem(CONFIG_KEY); if(raw) return Object.assign({autoSync:false}, JSON.parse(raw), {sheetApiUrl:SHEET_API_URL}); }catch(e){}
  return { sheetApiUrl:SHEET_API_URL, autoSync:false };
}
function saveConfig(){ try{ localStorage.setItem(CONFIG_KEY, JSON.stringify(config)); }catch(e){} }
let config = loadConfig();
let syncState = { status:'idle', lastSyncAt:null, lastError:'' }; // idle | syncing | ok | error
let syncPushTimer = null;
function apiConfigured(){ return !!(config.sheetApiUrl && config.sheetApiUrl.trim()); }
// Round Y follow-up: auto-push now always runs (debounced) whenever the Sheet is configured — no
// longer gated behind a per-browser "autoSync" opt-in. With boot always auto-PULLING (see below),
// leaving push as opt-in meant most browsers (autoSync defaults to off, and few people ever find
// the Settings toggle) never actually sent their edits to the Sheet — so the very next reload's
// automatic pull would silently overwrite those local edits with the older Sheet data. Making
// both directions automatic by default is what "the data matches no matter which device opens it"
// actually requires. `clearAllBusinessData()` and `resetData()` intentionally bypass this (persist
// locally only) so a local reset/clear is never auto-pushed over real shared data.
function scheduleAutoSync(){
  if(!apiConfigured()) return;
  if(syncPushTimer) clearTimeout(syncPushTimer);
  syncPushTimer = setTimeout(function(){ syncPush(true); }, 1500);
}
function renderSyncTag(){
  const tag = document.getElementById('syncStatusTag');
  if(!tag) return;
  tag.classList.remove('ok','syncing','error');
  if(!apiConfigured()){ tag.textContent = '⚪ ยังไม่เชื่อมต่อ Google Sheet'; return; }
  if(syncState.status==='syncing'){ tag.classList.add('syncing'); tag.textContent = '🔄 กำลังซิงค์...'; return; }
  if(syncState.status==='error'){ tag.classList.add('error'); tag.textContent = '⚠ ซิงค์ผิดพลาด (คลิกดูรายละเอียด)'; return; }
  if(syncState.status!=='ok' || !syncState.lastSyncAt){ tag.textContent = '🟡 ตั้งค่าแล้ว ยังไม่เคยซิงค์'; return; }
  const t = new Date(syncState.lastSyncAt).toLocaleTimeString('th-TH',{hour:'2-digit',minute:'2-digit'});
  tag.classList.add('ok');
  tag.textContent = '🟢 เชื่อมต่อ Google Sheet • ล่าสุด '+t;
}
/* ======================= รวมข้อมูลเมื่อหลายเครื่องแก้พร้อมกัน =======================
 * เก็บข้อมูลชุดล่าสุดที่ตรงกับ Google Sheet ไว้เป็นฐาน (base) พร้อมรหัส rev ตอนบันทึก ถ้า backend ตอบว่ามีข้อมูลใหม่กว่า
 * จะเทียบสามทาง: สิ่งที่เครื่องนี้แก้จากฐาน ใส่ลงบนข้อมูลล่าสุด แล้วส่งใหม่ ช่องเดียวกันที่แก้ทั้งสองเครื่องใช้ค่าของเครื่องที่บันทึกทีหลัง */
const BASE_KEY = 'agriforgeMrp_base_v1';
let syncBase = null, syncSent = null, syncPushing = null;
try{ syncBase = JSON.parse(localStorage.getItem(BASE_KEY)); }catch(e){}
function setSyncBase(rev, json){
  syncBase = rev? { rev:rev, json:json } : null;
  try{ if(syncBase) localStorage.setItem(BASE_KEY, JSON.stringify(syncBase)); else localStorage.removeItem(BASE_KEY); }
  catch(e){ try{ localStorage.removeItem(BASE_KEY); }catch(e2){} }
}
function syncJson(){ return JSON.stringify(state, function(k, v){ return k==='hubInfo'? undefined : v; }); }
// ข้อมูลตัวอย่างที่ติดมากับหน้าเว็บ ห้ามส่งขึ้นไปปนกับข้อมูลจริง
function isDemoState(s){ return s.materials.some(function(m){ return m.id==='MAT-101'; }) && s.products.some(function(p){ return p.id==='TI-101'; }); }
function sameJson(a, b){ return a===b || JSON.stringify(a)===JSON.stringify(b); }
function sameRecord(a, b){
  return !!a && !!b && Object.keys(a).every(function(k){ const x=a[k], y=b[k]; if(Array.isArray(x) && Array.isArray(y)) return sameJson(x, y); return !(k in b) || (x && typeof x==='object') || (y && typeof y==='object') || String(x===null||x===undefined? '' : x)===String(y===null||y===undefined? '' : y); });
}
function hasIds(list){ return Array.isArray(list) && list.length>0 && list.every(function(x){ return x && typeof x==='object' && x.id!==undefined; }); }
function byId(list){ const o = {}; (list||[]).forEach(function(x){ o[x.id] = x; }); return o; }
function mergeValue(base, mine, theirs, key){
  if(mine===undefined && base===undefined) return theirs;
  if(sameJson(base, mine)) return theirs===undefined? mine : theirs;
  if(theirs===undefined || sameJson(base, theirs)) return mine;
  if(/^next.*Seq$/.test(key)) return Math.max(mine||0, theirs||0);
  if(key==='stock' && typeof base==='number' && typeof mine==='number' && typeof theirs==='number') return theirs+(mine-base);
  if(Array.isArray(theirs) && Array.isArray(mine)){
    if(hasIds(theirs) || hasIds(mine)){
      const b = byId(base), m = byId(mine), t = byId(theirs);
      return theirs.filter(function(x){ return m[x.id] || !b[x.id]; }).map(function(x){ return m[x.id]? mergeValue(b[x.id], m[x.id], x, '') : x; })
        .concat(mine.filter(function(x){ return !t[x.id] && !(b[x.id] && sameJson(b[x.id], x)); }));
    }
    if(key==='bom' || key==='items' || key==='lines') return mine;
    // รายการไม่มีรหัส เช่น ประวัติเข้าออกคลัง: เพิ่มเฉพาะแถวที่เครื่องนี้เพิ่ม ตัดเฉพาะแถวที่เครื่องนี้ลบ
    const count = {};
    (base||theirs).forEach(function(x){ const k = JSON.stringify(x); count[k] = (count[k]||0)-1; });
    mine.forEach(function(x){ const k = JSON.stringify(x); count[k] = (count[k]||0)+1; });
    if(!base) Object.keys(count).forEach(function(k){ count[k] = Math.max(0, count[k]); }); // ไม่รู้ฐาน จึงไม่ตัดของใครออก
    const kept = theirs.filter(function(x){ const k = JSON.stringify(x); if(count[k]<0){ count[k]++; return false; } return true; });
    return kept.concat(mine.filter(function(x){ const k = JSON.stringify(x); if(count[k]>0){ count[k]--; return typeof x!=='string' || kept.indexOf(x)<0; } return false; }));
  }
  if(theirs && mine && typeof theirs==='object' && typeof mine==='object' && !Array.isArray(theirs) && !Array.isArray(mine)){
    const out = {};
    Object.keys(Object.assign({}, theirs, mine)).forEach(function(k){
      const v = mergeValue((base||{})[k], mine[k], theirs[k], k);
      if(v!==undefined) out[k] = v;
    });
    return out;
  }
  return mine;
}
const SEQ_OF = { workOrders:'nextWoSeq', purchaseRequests:'nextPrSeq', productionPlans:'nextPlanSeq', sales:'nextSoSeq', dailyLogs:'nextLogSeq' };
function mergeState(base, mine, theirs, sent){
  base = base || {};
  const renamed = [];
  Object.keys(SEQ_OF).forEach(function(k){
    const t = byId(theirs[k]), s = byId(sent && sent[k]);
    // บันทึกรอบก่อนถึง Google Sheet แล้วแต่คำตอบหาย เอกสารของเราเองจึงไม่ใช่เลขชนกัน
    const ours = (sent && sent[k] || []).filter(function(x){ return sameRecord(x, t[x.id]); });
    if(ours.length) base[k] = (base[k]||[]).filter(function(x){ return !s[x.id] || !sameRecord(s[x.id], t[x.id]); }).concat(ours);
    const b = byId(base[k]), m = byId(mine[k]);
    Object.keys(m).forEach(function(id){
      if(b[id] || !t[id] || sameRecord(m[id], t[id])) return;
      const num = /^(.*?)(\d+)$/.exec(id);
      if(!num) return;
      let n = 0;
      Object.keys(t).concat(Object.keys(m)).forEach(function(x){ if(x.indexOf(num[1])===0 && /^\d+$/.test(x.slice(num[1].length))) n = Math.max(n, parseInt(x.slice(num[1].length),10)); });
      const next = num[1]+String(n+1).padStart(num[2].length,'0');
      // สองเครื่องออกเลขเดียวกัน: เลขของเครื่องนี้เลื่อนไป พร้อมทุกแถวที่อ้างถึง
      const at = new RegExp(id.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?!\\d)','g');
      const baseLogs = {}; (base.stockLog||[]).concat(base.dailyLogs||[]).forEach(function(x){ baseLogs[JSON.stringify(x)] = 1; });
      const swap = function(x){ return JSON.parse(JSON.stringify(x).replace(at, next)); };
      mine[k] = mine[k].map(function(x){ return x.id===id? swap(x) : x; });
      ['stockLog','dailyLogs'].forEach(function(l){ if(l!==k) mine[l] = (mine[l]||[]).map(function(x){ return baseLogs[JSON.stringify(x)]? x : swap(x); }); });
      m[next] = 1; mine[SEQ_OF[k]] = Math.max(mine[SEQ_OF[k]]||0, n+2);
      renamed.push([id, next]);
    });
  });
  return { state: mergeValue(base, mine, theirs, ''), renamed: renamed };
}
function adoptMerged(remote){
  const mine = JSON.parse(syncJson()), hubInfo = remote.hubInfo;
  const theirs = Object.assign({}, remote); delete theirs.hubInfo;
  const m = mergeState(syncBase && JSON.parse(syncBase.json), mine, theirs, syncSent && JSON.parse(syncSent));
  state = migrateState(m.state); state.hubInfo = hubInfo;
  m.renamed.forEach(function(r){ if(mrpPlanDraft && mrpPlanDraft.id===r[0]) mrpPlanDraft.id = r[1]; if(ui.woDetailId===r[0]) ui.woDetailId = r[1]; if(ui.prDetailId===r[0]) ui.prDetailId = r[1]; });
  persistLocal(); render();
  toast('มีคนอื่นบันทึกไปก่อนหน้า รวมข้อมูลของทั้งสองเครื่องให้แล้ว'+(m.renamed.length? ' เลขที่ซ้ำเปลี่ยนเป็น '+m.renamed.map(function(r){ return r[0]+' เป็น '+r[1]; }).join(', ') : ''),'warning');
}
// กลับมาเปิดแท็บเดิม: ดึงของใหม่ให้เอง ถ้าไม่มีอะไรค้างแก้และไม่ได้กำลังกรอกอยู่
function refreshWhenBack(){
  if(document.visibilityState!=='visible' || !apiConfigured()) return;
  TODAY = nowDateStr();
  const a = document.activeElement;
  if(isDirty() || syncPushing || syncState.status==='syncing' || Date.now()-(syncState.lastSyncAt||0)<180000) return;
  if(document.getElementById('modalOverlay') || (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return;
  syncPull(true);
}
document.addEventListener('visibilitychange', refreshWhenBack);
function syncPull(silent){
  if(!apiConfigured()) return Promise.resolve();
  const wasDirty = isDirty();
  syncState.status='syncing'; renderSyncTag();
  return fetch(config.sheetApiUrl+'?action=getState')
    .then(function(r){ return r.json(); })
    .then(function(res){
      if(!res.ok) throw new Error(res.message||'ดึงข้อมูลไม่สำเร็จ');
      if(!res.state || !res.state.materials || !res.state.materials.length){
        syncState.status='ok'; syncState.lastSyncAt=Date.now(); syncState.lastError=''; renderSyncTag();
        if(!silent) toast('Google Sheet ยังไม่มีข้อมูล — กด "ส่งข้อมูลขึ้น Sheet" เพื่อสร้างฐานข้อมูลเริ่มต้นจากข้อมูลปัจจุบันก่อน','warning');
        return;
      }
      // The Google Sheet backend (Apps Script) can lag behind the app — a field this app now
      // tracks (e.g. purchasePriceHistory/productionPlans) may not exist in the backend's schema
      // yet, so its getState() response simply omits that key entirely. Blindly replacing `state`
      // with that response would let migrateState() back-fill the missing key with an EMPTY
      // default, silently WIPING locally-imported data every time a pull happens (including the
      // automatic pull on every page load when autoSync is on) — this is exactly what was making
      // ประวัติราคาซื้อ (สถานะการซื้อ) disappear on refresh. Fix: for any key the response doesn't
      // include at all, keep the current local value instead of letting it get reset to empty.
      if(!wasDirty && isDirty() && syncBase && res.rev){ // มีการแก้ระหว่างรอคำตอบ อย่าทับ
        adoptMerged(res.state); setSyncBase(res.rev, JSON.stringify(Object.assign({}, res.state, {hubInfo:undefined}))); syncState.status='ok'; syncState.lastSyncAt=Date.now(); renderSyncTag(); scheduleAutoSync();
        return;
      }
      const incoming = res.state;
      const merged = Object.assign({}, incoming);
      // แผนผลิตที่เคยอยู่แค่ในเครื่องนี้ (ก่อนมีชีต ExtraState) ให้ยกขึ้นไปเก็บรวมกันในครั้งแรก
      const localPlans = res.rev && !syncBase && !isDemoState(state) && state.productionPlans.length? JSON.parse(syncJson()) : null;
      setSyncBase(res.rev, JSON.stringify(Object.assign({}, incoming, {hubInfo:undefined}))); syncSent = null;
      if(localPlans){
        const m = mergeState(null, { productionPlans:localPlans.productionPlans, nextPlanSeq:localPlans.nextPlanSeq }, { productionPlans:incoming.productionPlans||[], nextPlanSeq:incoming.nextPlanSeq||1 }).state;
        Object.assign(merged, m);
      }
      Object.keys(state).forEach(function(key){
        if(!(key in incoming)) merged[key] = state[key];
      });
      state = migrateState(merged);
      persistLocal(); markDirty(false);
      if(localPlans && !sameJson(state.productionPlans, incoming.productionPlans||[])) saveState();
      syncState.status='ok'; syncState.lastSyncAt=Date.now(); syncState.lastError='';
      render();
      if(!silent) toast('ดึงข้อมูลจาก Google Sheet เรียบร้อย','good');
    })
    .catch(function(err){
      syncState.status='error'; syncState.lastError=String(err); renderSyncTag();
      if(!silent) toast('ดึงข้อมูลจาก Google Sheet ไม่สำเร็จ: '+err,'critical');
    });
}
function syncPush(silent){
  if(!apiConfigured()) return Promise.resolve();
  // ทีละครั้ง ไม่เช่นนั้นการบันทึกที่ช้ากว่าจะไปถึงทีหลังด้วยข้อมูลเก่า
  if(syncPushing) return syncPushing.then(function(){ return isDirty() && syncState.status!=='error'? syncPush(silent) : undefined; });
  syncPushing = syncPushOnce(silent, 3).then(function(){ syncPushing = null; });
  return syncPushing;
}
function syncPushOnce(silent, tries){
  syncState.status='syncing'; renderSyncTag();
  const json = syncJson();
  return fetch(config.sheetApiUrl, { method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'}, body: '{"action":"saveState","baseRev":'+JSON.stringify(syncBase? syncBase.rev : '')+',"state":'+json+'}' })
    .then(function(r){ return r.json(); })
    .then(function(res){
      if(res.conflict){
        if(isDemoState(state)){ markDirty(false); setSyncBase(null); toast('ข้อมูลในเครื่องเป็นข้อมูลตัวอย่าง จึงดึงข้อมูลจริงจาก Google Sheet มาแทน','warning'); return syncPull(true); }
        if(!(tries>0)) throw new Error(res.message);
        adoptMerged(res.state); setSyncBase(res.rev, JSON.stringify(Object.assign({}, res.state, {hubInfo:undefined}))); syncSent = null;
        return syncPushOnce(silent, tries-1);
      }
      if(!res.ok) throw new Error(res.message||'บันทึกข้อมูลไม่สำเร็จ');
      syncState.status='ok'; syncState.lastSyncAt=Date.now(); syncState.lastError='';
      setSyncBase(res.rev, json); syncSent = null;
      if(syncJson()===json) markDirty(false); // แก้เพิ่มระหว่างส่ง ให้รอบถัดไปส่งต่อ
      renderSyncTag();
      if(!silent) toast('ส่งข้อมูลขึ้น Google Sheet เรียบร้อย','good');
    })
    .catch(function(err){
      syncSent = json;
      syncState.status='error'; syncState.lastError=String(err); renderSyncTag();
      if(!silent) toast('ส่งข้อมูลขึ้น Google Sheet ไม่สำเร็จ: '+err,'critical');
    });
}
function ecountTestConnection(){
  if(!apiConfigured()) return Promise.reject(new Error('ยังไม่ได้ตั้งค่า Google Sheet Web App URL'));
  return fetch(config.sheetApiUrl, { method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'}, body: JSON.stringify({action:'ecountTest'}) })
    .then(function(r){ return r.json(); });
}
/* Header row for the "template ใบขอซื้อ.xlsx" ECOUNT import format — exact column order/labels as given
   by the user (incl. the trailing space on "ชื่อสินค้า " — preserved verbatim to match the real template). */
const ECOUNT_PR_HEADERS = ['วันที่','เปลี่ยนลำดับ','PIC','สถานที่','ประเภทธุรกรรม','เลขที่ใบขอซื้อ','สกุลเงิน','อัตราแลกเปลี่ยน','วันที่ต้องการ','โครงการ','วัตถุประสงค์ที่ขอ','แผนกที่ขอซื้อ','รหัสสินค้า','ชื่อสินค้า ','จำนวนขอซื้อ','ราคาต่อหน่วย','จำนวนเงินก่อนภาษีสกุลเงินต่างประเทศ','จำนวนเงิน','ภาษี','หมายเหตุ','ราคา (รวมภาษี)','ชื่อลูกค้า/ผู้ขาย','รหัสลูกค้า/ผู้ขาย'];
/* Builds one ECOUNT-template row per PR line item. meta carries the header-level fields captured in the
   "ยืนยันออกใบขอซื้อ" confirm form (pic/location/txnType/currency/exchangeRate/project/purpose/department/note). */
function ecountPrRows(pr, meta){
  meta = meta || {};
  return pr.items.map(function(it, i){
    const mat = materialById(it.materialId);
    const unitPrice = mat? effectiveUnitCost(mat) : 0;
    const amount = unitPrice * (it.qty||0);
    return [
      pr.requestedDate||'', i+1, meta.pic||'', meta.location||'', meta.txnType||'', pr.id,
      meta.currency||'THB', meta.exchangeRate||1, pr.neededDate||'', meta.project||'', meta.purpose||'',
      meta.department||'', mat? mat.id:it.materialId, mat? mat.name:'', it.qty||0,
      unitPrice.toFixed(2), amount.toFixed(2), amount.toFixed(2), '', meta.note||'', amount.toFixed(2),
      mat? (mat.supplier||'') : '', '',
    ];
  });
}

const NAV = [
  {id:'overview', ic:'◈', label:'ภาพรวม & กำไร'},
  {id:'bom', ic:'🧱', label:'สูตรการผลิต (BOM)'},
  {id:'cost', ic:'💰', label:'ต้นทุนการผลิต'},
  {id:'mrp', ic:'∑', label:'วางแผนผลิต (MRP)'},
  {id:'plan', ic:'🧭', label:'แผนวัตถุดิบ & สั่งซื้อ'},
  {id:'pr', ic:'🧾', label:'ใบขอซื้อ (PR)'},
  {id:'wo', ic:'📋', label:'ใบสั่งผลิต (WO)'},
  {id:'shopfloor', ic:'▤', label:'บันทึกผลผลิตรายวัน'},
  {id:'kanban', ic:'🗂', label:'ติดตามหน้างาน (Kanban)'},
  {id:'stock', ic:'📦', label:'คลังวัตถุดิบ'},
  {id:'purchaseStatus', ic:'💹', label:'สถานะการซื้อ'},
  {id:'wip', ic:'⏳', label:'คลังสินค้าระหว่างทำ'},
  {id:'fg', ic:'🏷', label:'สินค้าสำเร็จรูป'},
  {id:'ai', ic:'✦', label:'AI & LINE Notify'},
  {id:'settings', ic:'⚙', label:'ตั้งค่า'},
];

let ui = { role:'manager', view:'overview', shopTab:'today', prFilter:'', prSelected:{}, prDraft:[], prDraftChecked:{}, settingsTab:'categories', stockFilter:'all', prDetailId:null, prTab:'draft', prDraftCatFilter:'', prProject:'', costExpanded:{}, woDetailId:null, subWoStep:null, prNeededDate:'', wipExpanded:{}, kanbanView:'board', hideInactiveFormulas:false, costCatFilter:'', bomExpanded:{}, selectedPendingMats:{}, purchaseHistExpanded:{}, mrpTab:'quick', stockSelected:{}, stockCatFilter:'', stockSearch:'' };

/* ======================= UTILS ======================= */
function fmtTHB(n){ n=Number(n)||0; return n.toLocaleString('th-TH',{minimumFractionDigits:2, maximumFractionDigits:2}); }
function fmtNum(n,d){ d=d===undefined?0:d; return Number(n||0).toLocaleString('th-TH',{minimumFractionDigits:d, maximumFractionDigits:d}); }
function fmtDateThai(iso){ try{ const d=new Date(iso+'T00:00:00'); return d.toLocaleDateString('th-TH',{day:'2-digit',month:'short',year:'numeric'}); }catch(e){ return iso; } }
function esc(s){ return String(s).replace(/[&<>"']/g, function(c){ return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]; }); }
function el(html){ const t=document.createElement('template'); t.innerHTML=html.trim(); return t.content.firstElementChild; }
function materialById(id){ return state.materials.find(function(m){ return m.id===id; }); }
function normalizeMatName_(s){ return String(s||'').toLowerCase().replace(/[\s()"'\-\.]/g,''); }
function findSimilarMaterials(name){
  const n = normalizeMatName_(name);
  if(!n) return [];
  return state.materials.filter(function(m){
    const mn = normalizeMatName_(m.name);
    return mn.indexOf(n)!==-1 || n.indexOf(mn)!==-1;
  });
}
function nextMaterialId(){
  let max = 100;
  state.materials.forEach(function(m){ const mm = /^MAT-(\d+)$/.exec(m.id); if(mm) max = Math.max(max, parseInt(mm[1],10)); });
  return 'MAT-'+(max+1);
}
function productById(id){ return state.products.find(function(p){ return p.id===id; }); }
function woById(id){ return state.workOrders.find(function(w){ return w.id===id; }); }
function prById(id){ return state.purchaseRequests.find(function(r){ return r.id===id; }); }
function addToPrDraft(materialId, qty){
  const existing = ui.prDraft.find(function(d){ return d.materialId===materialId; });
  if(existing) existing.qty += qty;
  else ui.prDraft.push({materialId:materialId, qty:qty});
}
function materialHasPendingPr(materialId){
  if(ui.prDraft.some(function(d){ return d.materialId===materialId; })) return true;
  return state.purchaseRequests.some(function(r){
    return (r.status==='รออนุมัติ' || r.status==='อนุมัติแล้ว') && r.items.some(function(it){ return it.materialId===materialId; });
  });
}

function activeSteps(product){
  const set=[];
  product.bom.forEach(function(c){ (c.steps||[]).forEach(function(s){ if(set.indexOf(s)===-1) set.push(s); }); });
  if(set.indexOf('QC')===-1) set.push('QC'); // QC is the universal final gating step for every product
  return state.productionSteps.filter(function(s){ return set.indexOf(s)!==-1; });
}
// Steps for a SPECIFIC work order = the product's formula-defined steps (activeSteps) plus any
// extra steps manually added just to this WO (w.extraSteps) — e.g. an ad-hoc step not part of the
// standard formula. Extra steps are always appended after the formula's own steps so they never
// shift which step counts as the "last step" for finishedQtyOfWO/completion logic — see there,
// which deliberately keeps using activeSteps(p) directly, not this function.
function woActiveSteps(w){
  const p = productById(w.productId);
  const base = activeSteps(p);
  const extra = (w.extraSteps||[]).filter(function(s){ return base.indexOf(s)===-1; });
  return base.concat(extra);
}
function purchaseHistoryForMaterial(materialId){
  return state.purchasePriceHistory.filter(function(h){ return h.materialId===materialId; }).slice().sort(function(a,b){ return a.date<b.date? 1 : (a.date>b.date? -1 : 0); });
}
// Highest recorded purchase price for a material from the "สถานะการซื้อ" import history — a
// deliberately conservative choice (per business rule) so standard cost never understates what the
// next purchase might actually cost. Returns null when no history has been imported for this code.
function maxPurchasePrice(materialId){
  const hist = state.purchasePriceHistory.filter(function(h){ return h.materialId===materialId; });
  if(!hist.length) return null;
  return hist.reduce(function(m,h){ return Math.max(m, h.price||0); }, 0);
}
// Cost per PURCHASE unit — i.e. whatever unit the manually-entered price / imported purchase-price
// history is actually denominated in (m.purchaseUnit when set, otherwise assumed same as m.unit).
// Does NOT yet account for a purchase-unit ≠ usage-unit mismatch — see effectiveUnitCost() below.
function rawPurchaseUnitCost(mat){
  // Some materials are purchased as large bulk sheets/lengths and cut down per BOM line —
  // their real per-usage-unit cost is derived from the bulk purchase economics, not a flat rate.
  // Bulk yield economics always win (different unit basis entirely) — purchase-price history below
  // only ever substitutes for the plain manually-entered unitCost.
  if(mat.bulk && mat.bulk.yieldQty){
    const usable = mat.bulk.yieldQty * (1-((mat.bulk.wastePct||0)/100));
    return usable>0? mat.bulk.bulkCost/usable : mat.unitCost;
  }
  const maxHist = maxPurchasePrice(mat.id);
  return maxHist!==null? maxHist : mat.unitCost;
}
// Cost per USAGE unit (m.unit — the unit BOM lines/MRP/PR/Cost all consume) — every cost function in
// this app expects effectiveUnitCost(mat) to already be "บาทต่อ m.unit", so the purchase→usage unit
// conversion (e.g. ซื้อเป็นราคา/กก. แต่ใช้ในสูตรเป็น/ชิ้น) happens here, once, in one place — everything
// downstream (productMaterialCostAfterScrap/MRP/PR/Cost page/Stock page) is untouched and automatically
// correct. m.purchaseToUsageRatio = "1 purchaseUnit เท่ากับกี่ m.unit" (เช่น 1 กก. = 2 ชิ้น -> ratio 2,
// หรือ 1 ม้วน = 50 เมตร -> ratio 50) — ค่าเริ่มต้น 1 จึงเป็น no-op เสมอสำหรับวัตถุดิบที่ไม่ได้ตั้งค่าไว้.
// ค่าที่ระบบคำนวณได้ (ไม่รวม admin override ด้านล่าง) — ถ้ารหัสวัตถุดิบนี้มี "สินค้า" (state.products) ที่มี id
// ตรงกัน และสินค้านั้นเปิด "ใช้เป็นวัตถุดิบในสูตรอื่นได้" ไว้ (p.usableAsMaterial===true — ปัจจุบันเปิดได้จาก
// หน้าสินค้าสำเร็จรูปเท่านั้น) ต้นทุนต่อหน่วยจะดึงจาก stdCost() ของสูตรการผลิตของตัวเองแบบสด (ไม่ต้อง
// กรอก/อัปเดตราคาเองอีกต่อไป) — ไม่งั้นย้อนกลับไปใช้ราคาซื้อ (bulk/ประวัติ/unitCost) ÷ อัตราแปลงเหมือนเดิม
// (รวมถึง "BOM ย่อย"/WIP items ที่มีมาแต่เดิม ก่อนมี usableAsMaterial — จงใจไม่เปลี่ยนพฤติกรรมของรายการเหล่านั้น
// ให้ยังคงใช้ราคา/หน่วยที่กรอกเอง (มือ) เหมือนเดิมทุกประการ ไม่ทำให้ต้นทุนที่คำนวณไว้แล้วเปลี่ยนไปโดยไม่ได้ตั้งใจ)
// _visiting (internal, optional): Set ของรหัสสินค้าที่กำลังไล่คำนวณอยู่ในสายเดียวกัน กันไม่ให้สูตรที่อ้างอิง
// กันเองเป็นวงกลม (A ใช้ B ใช้ A ...) วนซ้ำไม่รู้จบ — เจอวงกลมแล้วจะตัดกลับไปใช้ค่าซื้อดิบแทนเพื่อไม่ให้ค้าง
function computedUnitCost(mat, _visiting){
  const backingProduct = productById(mat.id);
  if(backingProduct && backingProduct.usableAsMaterial){
    const visiting = _visiting || new Set();
    if(!visiting.has(backingProduct.id)){
      visiting.add(backingProduct.id);
      return stdCost(backingProduct, visiting);
    }
    // ตรวจพบการอ้างอิงเป็นวงกลม — ปล่อยผ่านไปใช้ค่าซื้อดิบของ mat เอง (ด้านล่าง) แทนการวนซ้ำไม่รู้จบ
  }
  const perPurchaseUnit = rawPurchaseUnitCost(mat);
  const ratio = (mat.purchaseToUsageRatio>0) ? mat.purchaseToUsageRatio : 1;
  return perPurchaseUnit/ratio;
}
// ผู้ดูแลระบบ (admin) สามารถกำหนด "ราคาต้นทุนจริง" ทับค่าที่คำนวณได้ทั้งหมดข้างบน (ทั้ง stdCost อัตโนมัติ และ
// bulk/ประวัติ/unitCost/อัตราแปลง) mat.costOverride: number (บาทต่อ m.unit) เมื่อตั้งค่าไว้ -> ใช้ค่านี้ตรงๆ
// ทันที, undefined/null = ไม่ override (คำนวณตามปกติผ่าน computedUnitCost)
function effectiveUnitCost(mat, _visiting){
  if(typeof mat.costOverride==='number' && !isNaN(mat.costOverride) && mat.costOverride>=0) return mat.costOverride;
  return computedUnitCost(mat, _visiting);
}
function productLaborByStep(p){
  // Defensive getter (same pattern as matDates/subWoNotes): p.laborByStep may be absent when
  // loadState() returns seedData() directly (bypassing migrateState) on a fresh/first load, or on
  // an older product created before per-step labor existed. Each step resolves to {hours, rate}
  // (เวลาที่ใช้ผลิต ชม. × ค่าแรง/ชม.). A legacy flat baht number per step (from the previous
  // per-step revision) is treated as hours:1 so its total baht cost is unchanged. Falls all the
  // way back to the old fixed laborWeld/laborAssemble split (also as hours:1) for pre-per-step data.
  const o = {};
  state.productionSteps.forEach(function(s){ o[s] = {hours:0, rate:0}; });
  if(p.laborByStep){
    Object.keys(p.laborByStep).forEach(function(k){
      const v = p.laborByStep[k];
      if(v && typeof v==='object') o[k] = {hours:v.hours||0, rate:v.rate||0};
      else o[k] = {hours:1, rate:v||0};
    });
  } else {
    if('เชื่อม' in o) o['เชื่อม'] = {hours:1, rate:p.laborWeld||0};
    if('ประกอบ' in o) o['ประกอบ'] = {hours:1, rate:p.laborAssemble||0};
  }
  return o;
}
function hmToDecimalHours(v){
  // "เวลาที่ใช้ผลิต (ชม.)" is entered clock-style (ชม.นาที), not true decimal hours: the digits
  // after the point ARE minutes, e.g. 0.1 -> 10 นาที (not 6 นาที), 1.30 -> 1 ชม. 30 นาที. Converts
  // to true decimal hours for cost math (0.1 -> 0+10/60 = 0.1667 ชม.). Whole numbers (1, 2, ...) are
  // unaffected since their fractional part is 0 — so legacy hours:1 fallback data still computes
  // the exact same baht totals as before.
  v = Number(v)||0;
  const h = Math.trunc(v);
  const mm = Math.round((Math.abs(v)-Math.abs(h))*100);
  return h + (v<0?-1:1)*(mm/60);
}
function fmtHM(v){
  // Display helper matching hmToDecimalHours' clock-style parsing: 0.1 -> "0 ชม. 10 นาที".
  v = Number(v)||0;
  const h = Math.trunc(v);
  const mm = Math.round((Math.abs(v)-Math.abs(h))*100);
  return h+' ชม. '+mm+' นาที';
}
function laborCostByStep(p){
  // Labor time entered per step is for the WHOLE lot (productLotSize(p) units of output) when the
  // formula is lot-based — mirrors how BOM line quantities work (see productMaterialCostAfterScrap).
  // Divide by lot size here to land on a PER-UNIT labor cost, which is what every downstream cost
  // function (stdCost/marginInfo/Cost page/laborAccrued) expects. lotSize defaults to 1, so this is
  // a no-op for every pre-existing formula.
  const raw = productLaborByStep(p);
  const lot = productLotSize(p);
  const o = {};
  Object.keys(raw).forEach(function(k){ o[k] = hmToDecimalHours(raw[k].hours||0)*(raw[k].rate||0)/lot; });
  return o;
}
function laborTotal(product){
  const o = laborCostByStep(product);
  return Object.keys(o).reduce(function(s,k){ return s+(o[k]||0); },0);
}
function productLotSize(p){ return (p && p.lotSize>0) ? p.lotSize : 1; }
// รวมระยะเวลาที่ใช้ผลิตทุกขั้นตอน (ชม., ทศนิยมจริง — แปลงจากรูปแบบ ชม.นาที ที่กรอกด้วย hmToDecimalHours
// เหมือน laborCostByStep) ต่อ 1 หน่วยผลิต — เวลาที่กรอกต่อขั้นตอนคือเวลาสำหรับทั้ง Lot เมื่อสูตรเป็นแบบ Lot
// (เช่นเดียวกับ laborCostByStep) จึงหารด้วยขนาด Lot ให้ลงมาเป็นต่อหน่วยเสมอ lotSize เริ่มต้น 1 จึงเป็น
// no-op สำหรับสูตรที่ไม่ได้ตั้งค่า Lot ไว้
function productionTimeTotalHours(p){
  const raw = productLaborByStep(p);
  const lot = productLotSize(p);
  return Object.keys(raw).reduce(function(s,k){ return s+hmToDecimalHours(raw[k].hours||0); },0)/lot;
}
// Display helper for a TRUE decimal-hours value (e.g. from productionTimeTotalHours) — different from
// fmtHM() above, which expects the raw clock-style ชม.นาที input format instead.
function fmtDecimalHM(v){
  v = Number(v)||0;
  let h = Math.floor(v);
  let mm = Math.round((v-h)*60);
  if(mm>=60){ h += 1; mm -= 60; }
  return h+' ชม. '+mm+' นาที';
}
// Builds <optgroup>-separated <option> markup for a material picker: plain raw materials in one
// group, "BOM ย่อย" (wipItem products that also carry a material record via the dual pattern —
// i.e. สินค้าระหว่างทำที่มีสูตรของตัวเอง) in a second group, and สินค้าสำเร็จรูปที่เปิด "ใช้เป็นวัตถุดิบใน
// สูตรอื่นได้" (same dual pattern, but the product stays a normal finished good — active:true,
// !wipItem, shows on the FG page as usual) in a third — so a formula-builder can pick an existing
// product's formula as a component instead of typing it as a flat cost figure.
function materialOptionGroupsHtml(selectedId){
  const regular = [], subBom = [], fgComponent = [];
  state.materials.forEach(function(m){
    const pr = productById(m.id);
    if(pr && pr.wipItem) subBom.push(m);
    else if(pr && (pr.usableAsMaterial || m.id===selectedId)) fgComponent.push(m);
    else if(!pr) regular.push(m);
    // else: pr exists, !wipItem, !usableAsMaterial, and not the line currently being edited — this
    // product turned OFF "ใช้เป็นวัตถุดิบในสูตรอื่นได้" (or never had it on); omit from every group so
    // it can't be picked for a NEW line, without touching any BOM line that already references it.
  });
  const opt = function(m){ return '<option value="'+m.id+'" data-code="'+esc(m.id)+'"'+(m.id===selectedId?' selected':'')+'>'+esc(m.id)+' — '+esc(m.name)+' ('+m.unit+')</option>'; };
  let html = '';
  if(regular.length) html += '<optgroup label="วัตถุดิบทั่วไป">'+regular.map(opt).join('')+'</optgroup>';
  if(subBom.length) html += '<optgroup label="🔧 BOM ย่อย (สินค้าระหว่างทำที่มีสูตรของตัวเอง)">'+subBom.map(opt).join('')+'</optgroup>';
  if(fgComponent.length) html += '<optgroup label="📦 สินค้าสำเร็จรูป (ใช้เป็นส่วนประกอบ)">'+fgComponent.map(opt).join('')+'</optgroup>';
  return html;
}
// ผูกช่องค้นหาข้อความ (searchId) เข้ากับ <select> รายการวัตถุดิบ (selectId) ที่สร้างจาก
// materialOptionGroupsHtml — พิมพ์คำ (ชื่อ) หรือรหัสวัตถุดิบก็หาเจอได้ทั้งสองแบบ เพราะข้อความของแต่ละ
// <option> มีทั้งรหัสและชื่ออยู่แล้ว ("รหัส — ชื่อ (หน่วย)") กรองด้วยการซ่อน/แสดง option ตรงๆ (ไม่ได้
// rebuild DOM) จึงไม่กระทบค่าที่เลือกอยู่เดิม — option "✚ วัตถุดิบใหม่" (value="__new__") ถ้ามี จะ
// แสดงเสมอไม่ว่าจะค้นหาอะไรก็ตาม เพื่อให้ยังกดเพิ่มวัตถุดิบใหม่ได้ระหว่างค้นหา
function wireMaterialSearchFilter(searchId, selectId){
  const searchInput = document.getElementById(searchId);
  const select = document.getElementById(selectId);
  if(!searchInput || !select) return;
  searchInput.addEventListener('input', function(){
    const q = searchInput.value.trim().toLowerCase();
    Array.prototype.forEach.call(select.querySelectorAll('optgroup'), function(og){
      let anyVisible = false;
      Array.prototype.forEach.call(og.querySelectorAll('option'), function(opt){
        const match = !q || opt.value==='__new__' || opt.textContent.toLowerCase().indexOf(q)!==-1;
        opt.hidden = !match;
        if(match) anyVisible = true;
      });
      og.hidden = !anyVisible;
    });
    Array.prototype.forEach.call(select.querySelectorAll(':scope > option'), function(opt){
      const match = !q || opt.value==='__new__' || opt.textContent.toLowerCase().indexOf(q)!==-1;
      opt.hidden = !match;
    });
  });
}
function productMaterialCostAfterScrap(p, _visiting){
  // BOM line quantities are entered for the WHOLE lot (productLotSize(p) units of output) when
  // the formula is lot-based — divide by lot size here to land back on a PER-UNIT material cost,
  // which is what every downstream cost function (stdCost/marginInfo/Cost page/suggestedPrice)
  // expects. lotSize defaults to 1, so this is a no-op for every pre-existing formula. _visiting is
  // threaded through purely for the product-backed-material circular-reference guard — see
  // computedUnitCost() above; every existing 1-arg call site is unaffected (starts a fresh check).
  const matCostForLot = p.bom.reduce(function(s,c){ const m=materialById(c.materialId); return m? s+c.qty*effectiveUnitCost(m, _visiting) : s; },0);
  const matCostPerUnit = matCostForLot/productLotSize(p);
  return matCostPerUnit/(1-(p.scrapPct||0)/100);
}
// Quantity of a single BOM line needed to fulfil `targetQty` units of finished output — scales
// the line's per-lot qty down to a per-unit rate first (÷ lot size), then back up by targetQty,
// and finally grosses up for scrap/loss. Used everywhere material is actually reserved/issued
// against a work order (MRP netting, routing/sub-WO tables, material requisition, print forms).
function bomLineRequirement(p, c, targetQty){
  return c.qty*targetQty/productLotSize(p)/(1-(p.scrapPct||0)/100);
}
function productOverheadPct(p, _visiting){
  // Defensive getter: overheadPct is a new field (default 10% for every new formula). Older
  // products only ever stored a flat baht `overhead` figure, so back-derive the equivalent
  // percentage of (material-after-scrap + labor) here — this keeps stdCost() identical to
  // before for existing products unless the user explicitly edits the % in the formula popup.
  if(p.overheadPct!==undefined && p.overheadPct!==null) return p.overheadPct;
  const base = productMaterialCostAfterScrap(p, _visiting)+laborTotal(p);
  return base>0 ? (p.overhead||0)/base*100 : 10;
}
function overheadAmount(p, _visiting){
  const base = productMaterialCostAfterScrap(p, _visiting)+laborTotal(p);
  return base*productOverheadPct(p, _visiting)/100;
}
function stdCost(product, _visiting){
  return productMaterialCostAfterScrap(product, _visiting) + laborTotal(product) + overheadAmount(product, _visiting);
}
function suggestedPrice(product){ return stdCost(product)*(1+product.markupPct/100); }
function sellPrice(product){ return product.price; } // the real, editable selling price (may differ from the markup-suggested price)
function marginInfo(product){
  const cost=stdCost(product), price=sellPrice(product);
  return { cost:cost, price:price, profit:price-cost, pct: price? (price-cost)/price*100 : 0 };
}
function stockStatus(m){
  if(m.stock < m.safety) return 'critical';
  if(m.stock < m.min) return 'warning';
  return 'good';
}
function suggestedOrderQty(m){ return Math.max(0, Math.ceil((m.min+m.safety)-m.stock-hubIncoming(m.id))); }
function producedByStep(woId, step){
  return state.dailyLogs.filter(function(l){ return l.woId===woId && l.step===step; }).reduce(function(s,l){ return s+l.qty; },0);
}
function defectByStep(woId, step){
  return state.dailyLogs.filter(function(l){ return l.woId===woId && l.step===step; }).reduce(function(s,l){ return s+(l.defect||0); },0);
}
function finishedQtyOfWO(wo){
  const p=productById(wo.productId); const steps=activeSteps(p);
  const lastStep = steps[steps.length-1];
  return lastStep? producedByStep(wo.id, lastStep) : 0;
}

function toast(msg, kind){
  const stack = document.getElementById('toastStack');
  const t = el('<div class="toast">'+esc(msg)+'</div>');
  if(kind==='critical'){ t.style.background='var(--critical)'; t.style.color='#fff'; }
  if(kind==='good'){ t.style.background='var(--good)'; t.style.color='#fff'; }
  stack.appendChild(t);
  setTimeout(function(){ t.style.opacity='0'; t.style.transition='opacity .25s'; setTimeout(function(){ t.remove(); }, 260); }, 3400);
}
function openModal(title, bodyHtml, footHtml, extraClass){
  closeModal();
  const root = document.getElementById('modalRoot');
  const overlay = el(
    '<div class="modal-overlay" id="modalOverlay">'+
      '<div class="modal-box'+(extraClass? ' '+extraClass : '')+'" role="dialog" aria-modal="true">'+
        '<div class="modal-head"><h3>'+esc(title)+'</h3><button class="close-x" id="modalCloseX">✕</button></div>'+
        '<div class="modal-body">'+bodyHtml+'</div>'+
        (footHtml? '<div class="modal-foot">'+footHtml+'</div>' : '')+
      '</div>'+
    '</div>');
  root.appendChild(overlay);
  document.getElementById('modalCloseX').addEventListener('click', closeModal);
  overlay.addEventListener('click', function(e){ if(e.target===overlay) closeModal(); });
}
function closeModal(){ document.getElementById('modalRoot').innerHTML=''; }

function copyText(text){
  function done(ok){ toast(ok? 'คัดลอกไปยังคลิปบอร์ดแล้ว':'คัดลอกไม่สำเร็จ กรุณาคัดลอกด้วยตนเอง', ok?'good':'critical'); }
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(text).then(function(){ done(true); }).catch(function(){ done(false); });
  } else {
    try{ const ta=document.createElement('textarea'); ta.value=text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); done(true); }catch(e){ done(false); }
  }
}
function csvEscape(v){ v=String(v===undefined||v===null?'':v); if(/[",\n]/.test(v)) return '"'+v.replace(/"/g,'""')+'"'; return v; }
function toCSV(headers, rows){ const lines=[headers.map(csvEscape).join(',')]; rows.forEach(function(r){ lines.push(r.map(csvEscape).join(',')); }); return lines.join('\r\n'); }
function showExportModal(filename, headers, rows){
  const csv = toCSV(headers, rows);
  openModal('ส่งออกข้อมูล CSV — '+filename,
    '<p class="helptext">คัดลอกข้อความด้านล่างแล้ววางลงใน Excel หรือ Google Sheets เพื่อบันทึกเป็นไฟล์ '+esc(filename)+'</p>'+
    '<textarea class="code-block" id="csvArea" readonly>'+esc(csv)+'</textarea>',
    '<button class="btn ghost" id="modalCancel">ปิด</button><button class="btn primary" id="copyCsvBtn">📋 คัดลอก CSV</button>'
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  document.getElementById('copyCsvBtn').addEventListener('click', function(){ copyText(csv); });
}
function parseCSVLine(line){
  const result=[]; let cur=''; let inQ=false;
  for(let i=0;i<line.length;i++){
    const ch=line[i];
    if(inQ){ if(ch==='"'){ if(line[i+1]==='"'){ cur+='"'; i++; } else inQ=false; } else cur+=ch; }
    else { if(ch==='"') inQ=true; else if(ch===','){ result.push(cur); cur=''; } else cur+=ch; }
  }
  result.push(cur);
  return result.map(function(s){ return s.trim(); });
}
function parseCSV(text){
  return text.split(/\r\n|\n/).filter(function(l){ return l.trim()!==''; }).map(parseCSVLine);
}

/* ======================= SVG CHART HELPERS ======================= */
function barChart(data, opts){
  opts = opts||{};
  const w = opts.width||480, h = opts.height||190, padL=34, padB=30, padT=10, padR=10;
  const fmt = opts.fmt || function(v){ return String(Math.round(v)); };
  const max = Math.max.apply(null, data.map(function(d){ return d.value; }).concat([1]));
  const bw = (w-padL-padR)/data.length;
  let bars='', grid='';
  for(let i=0;i<=4;i++){
    const y = padT + (h-padT-padB)*(1-i/4);
    grid += '<line x1="'+padL+'" y1="'+y+'" x2="'+(w-padR)+'" y2="'+y+'" stroke="var(--border)" stroke-width="1"/>';
    grid += '<text x="4" y="'+(y+3)+'">'+fmt(max*i/4)+'</text>';
  }
  data.forEach(function(d,i){
    const bh = (h-padT-padB) * (d.value/max);
    const x = padL + i*bw + bw*0.16;
    const bwid = bw*0.68;
    const y = h-padB-bh;
    bars += '<rect x="'+x+'" y="'+y+'" width="'+bwid+'" height="'+bh+'" rx="4" fill="'+(d.color||'var(--series-1)')+'"><title>'+esc(d.label)+': '+fmt(d.value)+'</title></rect>';
    bars += '<text x="'+(x+bwid/2)+'" y="'+(h-padB+14)+'" text-anchor="middle">'+esc(d.label)+'</text>';
    bars += '<text x="'+(x+bwid/2)+'" y="'+(y-5)+'" text-anchor="middle" fill="var(--text-secondary)" font-weight="600">'+fmt(d.value)+'</text>';
  });
  return '<svg class="chart" viewBox="0 0 '+w+' '+h+'" style="width:100%;height:auto;">'+grid+bars+'</svg>';
}
function sparklineArea(points, opts){
  opts = opts||{};
  const w = opts.width||760, h = opts.height||150, padL=8,padR=8,padT=14,padB=22;
  const max = Math.max.apply(null, points.map(function(p){return p.value;}).concat([1]));
  const stepX = (w-padL-padR) / (points.length-1||1);
  let path='', dots='', labels='';
  points.forEach(function(p,i){
    const x = padL + i*stepX;
    const y = padT + (h-padT-padB) * (1 - (p.value)/(max||1));
    path += (i===0?'M':'L') + x.toFixed(1)+','+y.toFixed(1)+' ';
    if(i===0 || i===points.length-1 || i%3===0) labels += '<text x="'+x+'" y="'+(h-4)+'" text-anchor="middle">'+esc(p.label)+'</text>';
    if(i===points.length-1) dots += '<circle cx="'+x+'" cy="'+y+'" r="4" fill="var(--accent)" stroke="var(--surface)" stroke-width="2"/>';
  });
  const areaPath = path + 'L'+(padL+(points.length-1)*stepX).toFixed(1)+','+(h-padB)+' L'+padL+','+(h-padB)+' Z';
  return '<svg class="chart" viewBox="0 0 '+w+' '+h+'" style="width:100%;height:auto;">'+
    '<defs><linearGradient id="sparkfill2" x1="0" y1="0" x2="0" y2="1">'+
    '<stop offset="0%" stop-color="var(--accent)" stop-opacity="0.28"/><stop offset="100%" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>'+
    '<path d="'+areaPath+'" fill="url(#sparkfill2)" stroke="none"/>'+
    '<path d="'+path+'" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>'+dots+labels+'</svg>';
}

/* ======================= RENDER: ROUTER =======================
 * Every independent piece below is guarded on its own so that a bug in one
 * part (sidebar nav, role tag, the active view, etc.) can never blank out or
 * skip the others -- the worst case is one missing widget, never a dead page.
 */
function safeRun_(label, fn){
  try{ fn(); }catch(err){ console.error('UI error in "'+label+'":', err); }
}
// Round M: a module set to 'none' for the CURRENT role must be unreachable, not just hidden from the
// sidebar — if ui.view is currently pointing at one (stale from before a permission change, a role
// switch, or a direct nav that's since been revoked), bounce to the first module this role can still
// view. If literally nothing is viewable (a role with every module set to 'none' — only possible via
// a deliberate, unusual configuration) leave ui.view as-is rather than looping forever; the role
// switcher in the sidebar footer is always available to get back to a role that can see something.
function ensureViewAccessible(){
  if(canView(ui.view)) return;
  const firstVisible = NAV.find(function(n){ return canView(n.id); });
  if(firstVisible) ui.view = firstVisible.id;
}
function render(){
  safeRun_('ensureViewAccessible', ensureViewAccessible);
  safeRun_('renderSidebarNav', renderSidebarNav);
  safeRun_('roleSelect', renderRoleSelect);
  safeRun_('roleTag', function(){
    const r = state.roles.find(function(x){ return x.id===ui.role; });
    document.getElementById('roleTag').textContent = r ? r.label : ui.role;
  });
  safeRun_('viewTitle/viewSub', function(){
    const nav = NAV.find(function(n){ return n.id===ui.view; });
    document.getElementById('viewTitle').textContent = nav? nav.label : '';
    document.getElementById('viewSub').textContent = viewSubtitle(ui.view);
  });
  const root = document.getElementById('viewRoot');
  root.innerHTML = '';
  try{
    const renderer = VIEW_RENDERERS[ui.view] || VIEW_RENDERERS.overview;
    root.appendChild(renderer());
  }catch(err){
    console.error('Render error on view "'+ui.view+'":', err);
    root.innerHTML = '<div class="card"><div class="card-head"><div><h2>เกิดข้อผิดพลาดในการแสดงผลหน้านี้</h2>'+
      '<p>ลองกด "↺ รีเซ็ต" ที่เมนูด้านซ้ายเพื่อล้างข้อมูลเก่าที่ค้างอยู่ในเบราว์เซอร์นี้ หรือส่งข้อความแจ้งข้อผิดพลาดด้านล่างนี้กลับมาเพื่อให้แก้ไขให้</p></div></div>'+
      '<textarea class="code-block" readonly style="min-height:120px">'+esc('หน้า: '+ui.view+'\n'+String(err&&err.stack||err))+'</textarea></div>';
  }
  safeRun_('todayDate', function(){
    document.getElementById('todayDate').textContent = new Date(TODAY+'T00:00:00').toLocaleDateString('th-TH',{weekday:'long', day:'numeric', month:'long', year:'numeric'});
  });
  safeRun_('renderSyncTag', renderSyncTag);
}
function viewSubtitle(v){
  return ({
    overview:'สรุปยอดขาย กำไร และสถานะสินค้าคงคลังแบบเรียลไทม์',
    bom:'สูตรการผลิต ขั้นตอนที่ใช้ต่อรายการวัตถุดิบ และราคาขายแนะนำจาก % Markup',
    cost:'ต้นทุน/หน่วยของสินค้าที่ Active พร้อมแก้ไขราคาขายและดู Margin',
    mrp:'คำนวณต้นทุนวัตถุดิบที่ต้องใช้ตาม SKU และ Lot No. เทียบสต็อกปัจจุบัน',
    plan:'งานไหนยังขาดวัตถุดิบ ต้องสั่งอะไร ภายในวันไหน จากสต็อก ECOUNT ล่าสุด',
    pr:'ติดตามใบขอซื้อวัตถุดิบ อนุมัติ และบันทึกเข้า Ecount',
    wo:'ใบสั่งผลิตพร้อมตารางเบิกวัตถุดิบแยกตามขั้นตอนการผลิต',
    kanban:'ติดตามความคืบหน้าของใบสั่งผลิตแต่ละใบผ่านขั้นตอนหน้างาน จนถึงส่งมอบเข้าคลังสินค้าสำเร็จรูป',
    shopfloor:'บันทึกยอดผลผลิตรายวันต่อขั้นตอน พร้อมยอดค้างผลิตแบบเรียลไทม์',
    stock:'บริหารสต็อกวัตถุดิบและฮาร์ดแวร์ จุดสั่งซื้อซ้ำ และการแจ้งเตือน',
    wip:'มูลค่างานระหว่างทำและความคืบหน้าของใบสั่งผลิตที่ยังเปิดอยู่',
    fg:'สต็อกสินค้าสำเร็จรูป มูลค่าคลังตามต้นทุน และ Margin ต่อรายการ',
    ai:'คำแนะนำเชิงวิเคราะห์และการแจ้งเตือน LINE Notify ฝ่ายจัดซื้อ',
    settings:'ตั้งค่าหมวดหมู่สินค้า/วัตถุดิบ แผนก และขั้นตอนการผลิตของระบบ',
  })[v] || '';
}
function renderSidebarNav(){
  const wrap = document.getElementById('nav-list');
  wrap.innerHTML='';
  let shortageCount = 0, pendingPr = 0;
  try{ shortageCount = state.materials.filter(function(m){ return !m.pending && stockStatus(m)!=='good'; }).length; }catch(e){ console.error('shortageCount badge error:', e); }
  try{ pendingPr = state.purchaseRequests.filter(function(r){ return r.status==='รออนุมัติ'; }).length; }catch(e){ console.error('pendingPr badge error:', e); }
  NAV.forEach(function(n){
    if(!canView(n.id)) return; // Round M: 'none' access hides the module from the menu entirely
    try{
      const item = el('<div class="nav-item'+(ui.view===n.id?' active':'')+'"><span class="ic">'+n.ic+'</span><span>'+n.label+'</span></div>');
      if(n.id==='stock' && shortageCount>0) item.appendChild(el('<span class="badge-mini">'+shortageCount+'</span>'));
      if(n.id==='pr' && pendingPr>0) item.appendChild(el('<span class="badge-mini">'+pendingPr+'</span>'));
      item.addEventListener('click', function(){ if(n.id==='plan'){ planView.data=null; planView.error=''; } ui.view=n.id; document.getElementById('sidebar').classList.remove('open'); render(); });
      wrap.appendChild(item);
    }catch(e){ console.error('nav item render error for', n.id, e); }
  });
}
function statTile(label, value, sub, trend){
  return '<div class="stat-tile"><div class="label">'+esc(label)+'</div><div class="value">'+value+'</div>'+
    (sub? '<div class="delta'+(trend?' '+trend:'')+'">'+esc(sub)+'</div>' : '')+'</div>';
}
function costLine(label, value, strong){
  return '<div style="display:flex;justify-content:space-between;padding:5px 0;'+(strong?'font-weight:700':'')+'"><span style="color:var(--text-secondary);font-size:13px">'+esc(label)+'</span><span class="mono">'+value+'</span></div>';
}
function field(label, id, type, value, extra){
  return '<div class="field"><label for="'+id+'">'+esc(label)+'</label><input id="'+id+'" type="'+(type||'text')+'" value="'+(value===undefined?'':esc(value))+'" '+(extra||'')+'/></div>';
}
function stepChips(steps, opts){
  opts = opts || {};
  if(opts.editable){
    return '<div class="step-chips">'+state.productionSteps.map(function(s){
      const active = (steps||[]).indexOf(s)!==-1;
      return '<button type="button" class="step-chip'+(active?' active':'')+'" data-toggle-step="1" data-pid="'+esc(opts.pid)+'" data-idx="'+opts.idx+'" data-step="'+esc(s)+'" title="กดเพื่อ'+(active?'เอาออกจาก':'เพิ่มเข้า')+'ขั้นตอนนี้">'+esc(s)+'</button>';
    }).join('')+'</div>';
  }
  return '<div class="step-chips">'+state.productionSteps.map(function(s){
    return '<span class="step-chip'+((steps||[]).indexOf(s)!==-1?' active':'')+'">'+s+'</span>';
  }).join('')+'</div>';
}

/* ======================= VIEW: OVERVIEW ======================= */
function computeSalesSummary(){
  let revenue=0, cogs=0;
  state.sales.forEach(function(s){ const p=productById(s.productId); revenue += sellPrice(p)*s.qty; cogs += stdCost(p)*s.qty; });
  return { revenue:revenue, cogs:cogs, profit:revenue-cogs, pct: revenue? (revenue-cogs)/revenue*100:0 };
}
function computeWipTotal(){
  let total=0;
  state.workOrders.filter(function(w){ return w.status!=='เสร็จสิ้น'; }).forEach(function(w){ total += wipValue(w); });
  return total;
}
function wipValue(w){
  if(!w.started) return 0;
  const p = productById(w.productId);
  const matCost = p.bom.reduce(function(s,c){ return s+c.qty*effectiveUnitCost(materialById(c.materialId)); },0)/productLotSize(p)/(1-p.scrapPct/100);
  const issuedMaterial = matCost*w.targetQty;
  const laborAccrued = laborTotal(p)*finishedQtyOfWO(w);
  return issuedMaterial+laborAccrued;
}
function renderOverview(){
  const wrap = document.createElement('div');
  const editable = canEdit('overview');
  const sales = computeSalesSummary();
  const wip = computeWipTotal();
  const activeWO = state.workOrders.filter(function(w){ return w.status!=='เสร็จสิ้น'; }).length;
  const shortages = state.materials.filter(function(m){ return !m.pending && stockStatus(m)!=='good'; });

  const tiles = el('<div class="grid grid-4"></div>');
  tiles.innerHTML =
    statTile('ยอดขายสะสม', fmtTHB(sales.revenue), state.sales.length+' รายการขาย') +
    statTile('กำไรขั้นต้นสะสม', fmtTHB(sales.profit), 'Margin '+fmtNum(sales.pct,1)+'%') +
    statTile('มูลค่างานระหว่างทำ (WIP)', fmtTHB(wip), activeWO+' ใบสั่งผลิตยังไม่ปิดงาน') +
    statTile('วัตถุดิบต้องเฝ้าระวัง', shortages.length+' รายการ', shortages.length? 'ต่ำกว่าจุดสั่งซื้อซ้ำ':'สต็อกปกติทั้งหมด', shortages.length?'down':'up');
  wrap.appendChild(tiles);

  const row = el('<div class="grid grid-2" style="margin-top:16px"></div>');
  const trendCard = el('<div class="card"><div class="card-head"><div><h2>แนวโน้มยอดขายรายวัน</h2></div></div></div>');
  const salesByDate = {};
  state.sales.forEach(function(s){ const p=productById(s.productId); salesByDate[s.date]=(salesByDate[s.date]||0)+sellPrice(p)*s.qty; });
  const dates = Object.keys(salesByDate).sort();
  const points = dates.map(function(d){ return {label:d.slice(8,10)+'/'+d.slice(5,7), value:Math.round(salesByDate[d])}; });
  trendCard.appendChild(el('<div>'+(points.length? sparklineArea(points) : '<div class="helptext">ยังไม่มีข้อมูลยอดขาย</div>')+'</div>'));
  row.appendChild(trendCard);

  const alertCard = el('<div class="card"><div class="card-head"><div><h2>การแจ้งเตือนสต็อกวัตถุดิบ</h2></div></div></div>');
  const alertBody = document.createElement('div');
  if(shortages.length===0){ alertBody.appendChild(el('<div class="helptext">ไม่มีวัตถุดิบที่ต่ำกว่าจุดสั่งซื้อในขณะนี้</div>')); }
  else {
    shortages.forEach(function(m){
      const st = stockStatus(m); const ic = st==='critical'? '🔴':'🟠';
      alertBody.appendChild(el(
        '<div class="alert-row"><span class="ic">'+ic+'</span><div class="txt"><b>'+esc(m.name)+'</b><span>คงเหลือ '+fmtNum(m.stock)+' '+m.unit+' • จุดสั่งซื้อ '+fmtNum(m.min)+' '+m.unit+'</span></div>'+
        '<span class="pill '+st+'"><span class="dot"></span>'+(st==='critical'?'ต่ำกว่า Safety':'ถึงจุดสั่งซื้อ')+'</span></div>'
      ));
    });
  }
  alertCard.appendChild(alertBody);
  row.appendChild(alertCard);
  wrap.appendChild(row);

  const backlogCard = el('<div class="card" style="margin-top:16px"><div class="card-head"><div><h2>ยอดค้างผลิตตามขั้นตอน (Backlog)</h2></div></div></div>');
  const backlogByStep = {};
  state.workOrders.filter(function(w){ return w.status!=='เสร็จสิ้น' && w.started; }).forEach(function(w){
    woActiveSteps(w).forEach(function(s){
      const done = producedByStep(w.id, s);
      backlogByStep[s] = (backlogByStep[s]||0) + Math.max(0, w.targetQty-done);
    });
  });
  const stepData = state.productionSteps.filter(function(s){ return backlogByStep[s]!==undefined; }).map(function(s){ return {label:s, value:backlogByStep[s]}; });
  backlogCard.appendChild(el('<div>'+(stepData.length? barChart(stepData,{height:170}) : '<div class="helptext">ไม่มีใบสั่งผลิตที่เริ่มเดินไลน์ในขณะนี้</div>')+'</div>'));
  wrap.appendChild(backlogCard);

  // สินค้าสำเร็จรูปแยกตามหมวดหมู่ — จำนวนสต็อกและมูลค่าคงคลัง ให้ดูภาพรวมได้เร็วโดยไม่ต้องไปนับที่หน้า
  // "สินค้าสำเร็จรูป" เอง — ใช้ fgProducts/stdCost แบบเดียวกับหน้านั้น (ไม่รวม BOM ย่อย/WIP) แยกเป็น 2
  // กราฟ (จำนวน vs มูลค่า) เพราะหน่วยต่างกันมาก รวมกราฟเดียวจะเทียบกันไม่ได้ (ดู dataviz "one axis")
  const fgProductsOv = state.products.filter(function(p){ return !p.wipItem; });
  const fgByCategory = {};
  fgProductsOv.forEach(function(p){
    const cat = p.category || 'อื่นๆ';
    if(!fgByCategory[cat]) fgByCategory[cat] = {qty:0, value:0};
    fgByCategory[cat].qty += Math.max(0, p.stock);
    fgByCategory[cat].value += Math.max(0, p.stock)*stdCost(p);
  });
  const fgCategories = Object.keys(fgByCategory);
  if(fgCategories.length){
    const fgRow = el('<div class="grid grid-2" style="margin-top:16px"></div>');
    const fgQtyCard = el('<div class="card"><div class="card-head"><div><h2>สต็อกสินค้าสำเร็จรูปแยกตามหมวดหมู่ (จำนวน)</h2></div></div></div>');
    const fgQtyData = fgCategories.map(function(c){ return {label:c, value:Math.round(fgByCategory[c].qty)}; });
    fgQtyCard.appendChild(el('<div>'+barChart(fgQtyData,{height:180,fmt:function(v){return fmtNum(v,0);}})+'</div>'));
    fgRow.appendChild(fgQtyCard);
    const fgValueCard = el('<div class="card"><div class="card-head"><div><h2>มูลค่าคงคลังสินค้าสำเร็จรูปแยกตามหมวดหมู่ (บาท)</h2></div></div></div>');
    const fgValueData = fgCategories.map(function(c){ return {label:c, value:fgByCategory[c].value, color:'var(--series-3)'}; });
    fgValueCard.appendChild(el('<div>'+barChart(fgValueData,{height:180,fmt:function(v){return fmtNum(v,0);}})+'</div>'));
    fgRow.appendChild(fgValueCard);
    wrap.appendChild(fgRow);
  }

  const saleCard = el('<div class="card" style="margin-top:16px"><div class="card-head"><div><h2>บันทึกการขายด่วน</h2></div></div></div>');
  if(editable){
    const form = el('<div class="form-grid" style="align-items:end"></div>');
    form.innerHTML =
      '<div class="field"><label>สินค้า</label><select id="ovSaleProduct">'+state.products.map(function(p){ return '<option value="'+p.id+'">'+p.name+' (คงเหลือ '+fmtNum(p.stock)+')</option>'; }).join('')+'</select></div>'+
      field('จำนวน (หน่วย)','ovSaleQty','number',1)+
      '<div class="field"><button class="btn primary" id="ovRecordSaleBtn" style="width:100%">บันทึกการขาย</button></div>';
    saleCard.appendChild(form);
  } else {
    saleCard.appendChild(el('<div class="empty-locked">🔒 บทบาทปัจจุบันดูข้อมูลได้อย่างเดียว — สลับเป็น "ฝ่ายขาย" หรือ "ผู้จัดการโรงงาน" เพื่อบันทึกการขาย</div>'));
  }
  const stw = document.createElement('div'); stw.className='table-wrap'; stw.style.marginTop='14px';
  let srows='';
  state.sales.slice().reverse().slice(0,8).forEach(function(s, i){
    const p = productById(s.productId);
    srows += '<tr><td class="num mono">'+(i+1)+'</td><td class="mono">'+s.id+'</td><td class="mono">'+fmtDateThai(s.date)+'</td><td>'+esc(p.name)+'</td><td class="num mono">'+fmtNum(s.qty)+'</td><td class="num mono">'+fmtTHB(sellPrice(p)*s.qty)+'</td></tr>';
  });
  stw.innerHTML = '<table><thead><tr><th class="th-num">ลำดับ</th><th>เลขที่</th><th>วันที่</th><th>สินค้า</th><th class="th-num">จำนวน</th><th class="th-num">มูลค่า</th></tr></thead><tbody>'+srows+'</tbody></table>';
  saleCard.appendChild(stw);
  wrap.appendChild(saleCard);

  wrap.addEventListener('click', function(e){
    if(e.target.id==='ovRecordSaleBtn'){
      const pid = document.getElementById('ovSaleProduct').value;
      const qty = parseFloat(document.getElementById('ovSaleQty').value)||0;
      const p = productById(pid);
      if(qty<=0) return toast('กรุณาระบุจำนวนที่มากกว่า 0','critical');
      if(qty>p.stock) return toast('สต็อกไม่พอ — คงเหลือ '+fmtNum(p.stock)+' '+p.unit,'critical');
      p.stock -= qty;
      state.sales.push({id:'SO-'+String(state.nextSoSeq++).padStart(4,'0'), date:TODAY, productId:pid, qty:qty});
      saveState(); render(); toast('บันทึกการขายเรียบร้อย — ตัดสต็อก '+fmtNum(qty)+' '+p.unit,'good');
    }
  });

  return wrap;
}

/* ======================= VIEW: BOM ======================= */
function renderBOM(){
  const wrap = document.createElement('div');
  const editable = canEdit('bom');

  const toolsCard = el('<div class="card"><div class="card-head"><div><h2>นำเข้า / ส่งออกข้อมูล BOM</h2></div></div></div>');
  const toolRow = el('<div class="btn-row"></div>');
  toolRow.appendChild(el('<button class="chip-btn" id="downloadTemplateBtn">⇩ ดาวน์โหลดเทมเพลต Excel</button>'));
  const hiddenCount = state.products.filter(function(p){ return !p.wipItem && p.active===false; }).length;
  if(hiddenCount>0){
    toolRow.appendChild(el('<button class="chip-btn" id="toggleHiddenFormulasBtn">'+(ui.hideInactiveFormulas? '👁 แสดงสูตรที่ปิดใช้งาน ('+hiddenCount+')' : '🙈 ซ่อนสูตรที่ปิดใช้งาน ('+hiddenCount+')')+'</button>'));
  }
  if(editable){
    toolRow.appendChild(el('<label class="chip-btn" style="cursor:pointer">⇧ นำเข้าไฟล์ Excel<input type="file" id="importXlsxInput" accept=".xlsx,.xls" style="display:none"/></label>'));
    toolRow.appendChild(el('<button class="btn primary sm" id="newFormulaBtn">+ สร้างสูตรผลิตใหม่</button>'));
  }
  toolsCard.appendChild(toolRow);
  if(editable) toolsCard.appendChild(el('<p class="helptext" style="margin-top:8px">คอลัมน์ในเทมเพลต: รหัสสินค้า (สินค้าที่มีอยู่แล้ว ที่จะเพิ่ม BOM เข้าไป) / รหัสวัตถุดิบ (ถ้าตรงกับวัตถุดิบที่มีอยู่แล้วระบบจะใช้รายการเดิม ถ้าไม่พบระบบจะสร้างวัตถุดิบใหม่ในคลังวัตถุดิบให้ทันทีโดยใช้รหัสนี้) / ชื่อวัตถุดิบ / จำนวนที่ใช้ / หน่วย / ราคา/หน่วย / ขั้นตอนผลิต</p>'));
  wrap.appendChild(toolsCard);

  const pendingMats = state.materials.filter(function(m){ return m.pending; });
  if(editable && pendingMats.length>0){
    // clean up stale selections (e.g. registered/deleted since last render)
    Object.keys(ui.selectedPendingMats).forEach(function(id){
      if(!ui.selectedPendingMats[id]) return;
      if(!pendingMats.some(function(m){ return m.id===id; })) delete ui.selectedPendingMats[id];
    });
    const selectedIds = Object.keys(ui.selectedPendingMats).filter(function(id){ return ui.selectedPendingMats[id]; });
    const allSelected = pendingMats.length>0 && pendingMats.every(function(m){ return ui.selectedPendingMats[m.id]; });
    const pendingCard = el('<div class="card" style="margin-top:16px;border-color:var(--warning)"></div>');
    pendingCard.appendChild(el('<div class="card-head"><div><h2>🆕 รหัสวัตถุดิบใหม่รอลงทะเบียนคลัง ('+pendingMats.length+' รายการ)</h2></div></div>'));
    let prows = '';
    pendingMats.forEach(function(m){
      const checked = ui.selectedPendingMats[m.id]? ' checked':'';
      prows += '<tr><td><input type="checkbox" class="pending-mat-chk" data-matid="'+esc(m.id)+'"'+checked+'/></td><td class="mono">'+esc(m.id)+'</td><td>'+esc(m.name)+'</td><td>'+esc(m.unit)+'</td></tr>';
    });
    const ptw = document.createElement('div'); ptw.className='table-wrap';
    ptw.innerHTML = '<table><thead><tr><th style="width:36px"><input type="checkbox" id="pendingSelectAllChk"'+(allSelected? ' checked':'')+'/></th><th>รหัสวัตถุดิบ</th><th>ชื่อ</th><th>หน่วย</th></tr></thead><tbody>'+prows+'</tbody></table>';
    pendingCard.appendChild(ptw);
    pendingCard.appendChild(el(
      '<div class="btn-row" style="margin-top:10px;align-items:center">'+
      '<span class="pill '+(selectedIds.length>0?'good':'neutral')+'">เลือกแล้ว '+selectedIds.length+' รายการ</span>'+
      '<button class="btn sm" id="bulkRegMaterialBtn">📦 ลงทะเบียนที่เลือกเป็นคลังวัตถุดิบ</button>'+
      '<button class="btn sm primary" id="bulkRegWipBtn">⏳ ลงทะเบียนที่เลือกเป็นคลังสินค้าระหว่างทำ</button>'+
      '</div>'
    ));
    wrap.appendChild(pendingCard);
  }

  state.products.filter(function(p){ return !p.wipItem && (!ui.hideInactiveFormulas || p.active!==false); }).forEach(function(p){
    const m = marginInfo(p);
    const bomOpen = !!ui.bomExpanded[p.id];
    const card = el('<div class="card" style="margin-top:16px'+(p.active===false?';opacity:.6':'')+'"></div>');
    card.appendChild(el(
      '<div class="card-head"><div><h2>'+esc(p.name)+'</h2><p class="mono">'+p.id+' • '+esc(p.category||'-')+' • หน่วย: '+p.unit+'</p></div>'+
      '<div class="btn-row" style="align-items:center">'+
      '<span class="pill '+(m.pct>30?'good':m.pct>15?'warning':'critical')+'"><span class="dot"></span>Gross Margin '+fmtNum(m.pct,1)+'%</span>'+
      (editable? '<button class="chip-btn" data-act="toggle-active" data-pid="'+p.id+'">'+(p.active===false? '⭘ Inactive (กดเพื่อเปิดใช้งาน)' : '✓ Active (กดเพื่อปิดใช้งาน)')+'</button>' :
        '<span class="pill '+(p.active===false?'neutral':'good')+'"><span class="dot"></span>'+(p.active===false?'Inactive':'Active')+'</span>')+
      '<button class="btn sm" data-act="toggle-bom-detail" data-pid="'+p.id+'">'+(bomOpen? '🙈 ซ่อนรายการวัตถุดิบ' : '👁 ดูรายการวัตถุดิบ ('+p.bom.length+')')+'</button>'+
      (editable? '<button class="btn sm" data-act="edit-product" data-pid="'+p.id+'">✎ แก้ไข</button>' : '')+
      (editable? '<button class="btn sm danger" data-act="del-product" data-pid="'+p.id+'">🗑 ลบสูตรการผลิต</button>' : '')+
      '</div></div>'
    ));

    if(!bomOpen){
      card.appendChild(el('<p class="helptext" style="margin-top:6px">ต้นทุนการผลิตจริง/หน่วย <b class="mono">'+fmtTHB(m.cost)+'</b> — กด "👁 ดูรายการวัตถุดิบ" เพื่อดูรายละเอียดวัตถุดิบและต้นทุนแบบเต็ม</p>'));
      wrap.appendChild(card);
      return;
    }

    const tw = document.createElement('div'); tw.className='table-wrap';
    let rows='';
    p.bom.forEach(function(c, idx){
      const mat = materialById(c.materialId);
      const eff = effectiveUnitCost(mat);
      const lineCost = c.qty*eff;
      const pendingBadge = mat.pending? ' <span class="pill warning" style="font-size:9.5px">🆕 รหัสใหม่ — ยังไม่ลงทะเบียนคลัง</span>' : '';
      const registerBtn = (editable && mat.pending)? '<button class="btn sm primary" data-act="register-pending" data-matid="'+esc(mat.id)+'">+ ลงทะเบียนรหัสใหม่</button>' : '';
      const subBomProduct = productById(mat.id);
      const isSubBom = !!(subBomProduct && subBomProduct.wipItem);
      const subBomBadge = isSubBom? ' <span class="pill neutral" style="font-size:9.5px" title="สินค้าระหว่างทำที่มีสูตรการผลิตของตัวเอง">🔧 BOM ย่อย</span>' : '';
      const subBomBtn = isSubBom? '<button class="btn sm" data-act="edit-subformula" data-pid="'+esc(mat.id)+'" title="แก้ไขสูตรของ BOM ย่อยนี้">✎ สูตร BOM ย่อย</button>' : '';
      rows += '<tr><td class="num mono">'+(idx+1)+'</td><td class="mono">'+esc(mat.id)+'</td><td><span class="mono" style="color:var(--text-secondary);font-size:11.5px">'+esc(mat.id)+'</span> — '+esc(mat.name)+(mat.bulk? ' <span class="pill neutral" style="font-size:9.5px">ตัดแบ่งจากแผ่นใหญ่</span>':'')+pendingBadge+subBomBadge+'</td><td>'+stepChips(c.steps, {editable:editable, pid:p.id, idx:idx})+'</td>'+
        '<td class="num mono">'+fmtNum(c.qty)+'</td><td>'+mat.unit+'</td><td class="num mono">'+fmtTHB(eff)+'</td><td class="num mono">'+fmtTHB(lineCost)+'</td>'+
        (editable? '<td class="btn-row">'+registerBtn+subBomBtn+'<button class="btn sm" data-act="edit-line" data-pid="'+p.id+'" data-idx="'+idx+'">✎</button><button class="btn sm danger" data-act="del-line" data-pid="'+p.id+'" data-idx="'+idx+'">✕</button></td>':(subBomBtn? '<td class="btn-row">'+subBomBtn+'</td>':'<td></td>'))+
        '</tr>';
    });
    const lotSizeQ = productLotSize(p);
    tw.innerHTML = '<table><thead><tr><th class="th-num">ลำดับ</th><th>รหัสวัตถุดิบ</th><th>รายการวัตถุดิบ</th><th>ขั้นตอนผลิต</th><th class="th-num">จำนวนที่ใช้'+(lotSizeQ>1? ' (ต่อ Lot '+fmtNum(lotSizeQ)+' '+esc(p.unit)+')' : '')+'</th><th>หน่วย</th><th class="th-num">ราคา/หน่วยจริง</th><th class="th-num">ต้นทุนรวม'+(lotSizeQ>1? '/Lot' : '')+'</th><th></th></tr></thead><tbody>'+rows+'</tbody></table>';
    card.appendChild(tw);
    if(editable) card.appendChild(el('<div class="btn-row" style="margin-top:10px"><button class="btn sm" data-act="add-line" data-pid="'+p.id+'">+ เพิ่มวัตถุดิบ</button></div>'));
    if(lotSizeQ>1) card.appendChild(el('<p class="helptext" style="margin-top:6px">💡 สูตรนี้เป็นแบบ Lot ขนาด '+fmtNum(lotSizeQ)+' '+esc(p.unit)+'/Lot — จำนวนวัตถุดิบและต้นทุนรวมในตารางด้านบนคือยอด<b>ต่อ 1 Lot</b> ส่วนต้นทุนด้านล่างนี้ระบบคำนวณเป็น<b>ต่อหน่วย</b>ให้อัตโนมัติแล้ว (÷ '+fmtNum(lotSizeQ)+')</p>'));

    const costGrid = el('<div class="grid grid-2" style="margin-top:14px"></div>');
    const matCostForLotQ = p.bom.reduce(function(s,c){ return s+c.qty*effectiveUnitCost(materialById(c.materialId)); },0);
    const matCost = matCostForLotQ/lotSizeQ;
    const laborRawP = productLaborByStep(p);
    const left = document.createElement('div');
    left.innerHTML =
      (lotSizeQ>1? costLine('ต้นทุนวัตถุดิบรวม/Lot', fmtTHB(matCostForLotQ)) : '') +
      costLine('ต้นทุนวัตถุดิบ/หน่วย', fmtTHB(matCost)) +
      costLine('อัตราสูญเสีย (Scrap/Loss)', p.scrapPct+'%') +
      costLine('ต้นทุนวัตถุดิบหลังหักสูญเสีย/หน่วย', fmtTHB(matCost/(1-p.scrapPct/100))) +
      state.productionSteps.filter(function(s){ return (laborRawP[s].hours||0)>0 || (laborRawP[s].rate||0)>0; }).map(function(s){
        const hr = laborRawP[s];
        return costLine('ค่าแรง — '+s+' ('+fmtHM(hr.hours)+' × '+fmtTHB(hr.rate)+'/ชม.'+(lotSizeQ>1?'/Lot':'')+')', fmtTHB(hmToDecimalHours(hr.hours)*hr.rate));
      }).join('') +
      costLine('รวมระยะเวลาที่ใช้ผลิต/หน่วย (ทุกขั้นตอน)', fmtDecimalHM(productionTimeTotalHours(p))) +
      costLine('ต้นทุนค่าแรง/หน่วย', fmtTHB(laborTotal(p))) +
      costLine('ค่าโสหุ้ยการผลิต (Overhead '+fmtNum(productOverheadPct(p),1)+'%)', fmtTHB(overheadAmount(p))) +
      '<div class="divider"></div>' + costLine('ต้นทุนการผลิตจริง/หน่วย', fmtTHB(m.cost), true);
    costGrid.appendChild(left);

    const right = document.createElement('div');
    const sug = suggestedPrice(p);
    right.innerHTML =
      '<div class="field" style="margin-bottom:10px"><label>% Markup (เครื่องมือช่วยคิดราคา)</label><input type="number" class="markup-input" data-pid="'+p.id+'" value="'+p.markupPct+'" '+(editable?'':'disabled')+'/></div>' +
      costLine('ราคาขายแนะนำจาก Markup', fmtTHB(sug)) +
      (editable? '<div class="btn-row" style="margin:6px 0 10px"><button class="btn sm" data-act="apply-suggested" data-pid="'+p.id+'">ใช้ราคานี้เป็นราคาขายจริง</button></div>' : '') +
      '<div class="divider"></div>' +
      costLine('ราคาขายจริง (ตั้งที่หน้าต้นทุนการผลิต)', fmtTHB(m.price), true) +
      costLine('กำไรขั้นต้น/หน่วย', fmtTHB(m.profit)) +
      costLine('สต็อกสินค้าสำเร็จรูป', fmtNum(p.stock)+' '+p.unit);
    costGrid.appendChild(right);
    card.appendChild(costGrid);

    if(!editable) card.appendChild(el('<div class="empty-locked">🔒 บทบาทปัจจุบันดูข้อมูลได้อย่างเดียว — สลับเป็น "ผู้จัดการโรงงาน" เพื่อแก้ไขสูตรการผลิต</div>'));
    wrap.appendChild(card);
  });

  wrap.addEventListener('input', function(e){
    if(e.target.classList.contains('markup-input')){
      const p = productById(e.target.dataset.pid);
      p.markupPct = parseFloat(e.target.value)||0;
      saveState(); render();
    }
  });

  wrap.addEventListener('change', function(e){
    if(e.target.classList.contains('pending-mat-chk')){
      const id = e.target.dataset.matid;
      if(e.target.checked) ui.selectedPendingMats[id] = true; else delete ui.selectedPendingMats[id];
      render();
      return;
    }
    if(e.target.id==='pendingSelectAllChk'){
      const pendingMats = state.materials.filter(function(m){ return m.pending; });
      if(e.target.checked){ pendingMats.forEach(function(m){ ui.selectedPendingMats[m.id] = true; }); }
      else { ui.selectedPendingMats = {}; }
      render();
      return;
    }
  });

  wrap.addEventListener('click', function(e){
    if(e.target.id==='downloadTemplateBtn') return downloadBomTemplateXlsx();
    if(e.target.id==='newFormulaBtn') return openCreateFormulaModal();
    if(e.target.id==='toggleHiddenFormulasBtn'){ ui.hideInactiveFormulas = !ui.hideInactiveFormulas; render(); return; }
    const bomDetailBtn = e.target.closest('[data-act="toggle-bom-detail"]');
    if(bomDetailBtn){
      const pid = bomDetailBtn.dataset.pid;
      ui.bomExpanded[pid] = !ui.bomExpanded[pid];
      render();
      return;
    }
    const stepToggleBtn = e.target.closest('[data-toggle-step]');
    if(stepToggleBtn){
      const p = productById(stepToggleBtn.dataset.pid);
      const line = p.bom[parseInt(stepToggleBtn.dataset.idx,10)];
      const step = stepToggleBtn.dataset.step;
      line.steps = line.steps || [];
      const pos = line.steps.indexOf(step);
      if(pos!==-1) line.steps.splice(pos,1); else line.steps.push(step);
      saveState(); render();
      return;
    }
    const toggleBtn = e.target.closest('[data-act="toggle-active"]');
    if(toggleBtn){
      const p = productById(toggleBtn.dataset.pid);
      p.active = p.active===false? true : false;
      saveState(); render(); toast(p.active? p.name+' เปิดใช้งานแล้ว' : p.name+' ปิดใช้งานแล้ว (จะไม่แสดงในหน้าต้นทุนการผลิต)','good');
      return;
    }
    const applyBtn = e.target.closest('[data-act="apply-suggested"]');
    if(applyBtn){
      const p = productById(applyBtn.dataset.pid);
      p.price = Math.round(suggestedPrice(p)*100)/100;
      saveState(); render(); toast('ใช้ราคาขายแนะนำเป็นราคาขายจริงแล้ว','good');
      return;
    }
    const registerBtn = e.target.closest('[data-act="register-pending"]');
    if(registerBtn) return openRegisterPendingMaterialModal(registerBtn.dataset.matid);
    const subBomBtn = e.target.closest('[data-act="edit-subformula"]');
    if(subBomBtn) return openEditFormulaModal(subBomBtn.dataset.pid);
    if(e.target.id==='bulkRegMaterialBtn' || e.target.id==='bulkRegWipBtn'){
      const ids = Object.keys(ui.selectedPendingMats).filter(function(id){ return ui.selectedPendingMats[id]; });
      if(!ids.length){ toast('กรุณาติ๊กเลือกรหัสอย่างน้อย 1 รายการก่อน','critical'); return; }
      openBulkRegisterPendingConfirm(ids, e.target.id==='bulkRegWipBtn'? 'wip' : 'material');
      return;
    }
    const addBtn = e.target.closest('[data-act="add-line"]');
    if(addBtn) return openAddLineModal(addBtn.dataset.pid);
    const editBtn = e.target.closest('[data-act="edit-line"]');
    if(editBtn) return openAddLineModal(editBtn.dataset.pid, parseInt(editBtn.dataset.idx,10));
    const delBtn = e.target.closest('[data-act="del-line"]');
    if(delBtn){
      const p = productById(delBtn.dataset.pid);
      p.bom.splice(parseInt(delBtn.dataset.idx,10),1);
      saveState(); render(); toast('ลบรายการวัตถุดิบแล้ว','good');
      return;
    }
    const delProductBtn = e.target.closest('[data-act="del-product"]');
    if(delProductBtn){
      openDeleteProductConfirm(delProductBtn.dataset.pid);
      return;
    }
    const editProductBtn = e.target.closest('[data-act="edit-product"]');
    if(editProductBtn){
      openEditFormulaModal(editProductBtn.dataset.pid);
      return;
    }
  });

  const importInput = wrap.querySelector('#importXlsxInput');
  if(importInput){
    importInput.addEventListener('change', function(e){
      const file = e.target.files[0]; if(!file) return;
      if(!xlsxReady()){ importInput.value=''; return; }
      const reader = new FileReader();
      reader.onload = function(ev){ previewExcelImport(parseWorkbookRows(ev.target.result)); };
      reader.readAsArrayBuffer(file);
      importInput.value='';
    });
  }

  return wrap;
}
function openRegisterPendingMaterialModal(matId){
  const mat = materialById(matId);
  if(!mat) return;
  openModal('เลือกปลายทางสำหรับรหัสใหม่ — '+mat.id,
    '<p class="helptext">รหัสวัตถุดิบ <b class="mono">'+esc(mat.id)+'</b> — '+esc(mat.name)+' ยังไม่ได้ลงทะเบียนในคลังใด เลือกว่าจะให้รหัสนี้ไปแสดงที่หน้าเมนูใด</p>'+
    '<div class="btn-row" style="margin-top:12px;flex-direction:column;align-items:stretch;gap:8px">'+
      '<button class="btn" id="regMaterialBtn" style="justify-content:center">📦 +รหัสคลังวัตถุดิบ (ซื้อสำเร็จรูปเข้ามาใช้ผลิต)</button>'+
      '<button class="btn primary" id="regWipBtn" style="justify-content:center">⏳ +รหัสสินค้าระหว่างทำ (ชิ้นงานที่มีสูตร/ขั้นตอนผลิตของตัวเอง)</button>'+
    '</div>',
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button>'
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  document.getElementById('regMaterialBtn').addEventListener('click', function(){
    mat.pending = false;
    saveState(); closeModal(); render();
    toast('เพิ่มรหัส '+mat.id+' เข้าคลังวัตถุดิบแล้ว','good');
  });
  document.getElementById('regWipBtn').addEventListener('click', function(){
    mat.pending = false;
    if(!productById(mat.id)){
      const wipProduct = { id:mat.id, name:mat.name, category:state.categories[0]||'อื่นๆ', unit:mat.unit, active:true, stock:0, bom:[], scrapPct:0, laborByStep:{}, overheadPct:10, markupPct:30, wipItem:true };
      state.products.push(wipProduct);
    }
    saveState(); closeModal(); render();
    toast('เพิ่มรหัส '+mat.id+' เข้าคลังสินค้าระหว่างทำแล้ว — ไปกำหนดสูตรการผลิตที่หน้า "สูตรการผลิต" ต่อได้','good');
  });
}
function openBulkRegisterPendingConfirm(matIds, destination){
  const mats = matIds.map(materialById).filter(function(m){ return m && m.pending; });
  if(!mats.length) return;
  const destLabel = destination==='wip'? '⏳ คลังสินค้าระหว่างทำ' : '📦 คลังวัตถุดิบ';
  const list = mats.map(function(m){ return '<li class="mono">'+esc(m.id)+' — '+esc(m.name)+'</li>'; }).join('');
  openModal('ยืนยันลงทะเบียน '+mats.length+' รายการ เข้า'+destLabel,
    '<p class="helptext">รหัสวัตถุดิบต่อไปนี้จะถูกลงทะเบียนเข้า <b>'+destLabel+'</b> พร้อมกันทั้งหมด:</p>'+
    '<ul style="max-height:220px;overflow:auto;margin:8px 0 0 18px;font-size:13px">'+list+'</ul>',
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn primary" id="confirmBulkRegBtn">ยืนยันลงทะเบียน ('+mats.length+')</button>'
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  document.getElementById('confirmBulkRegBtn').addEventListener('click', function(){
    mats.forEach(function(mat){
      mat.pending = false;
      if(destination==='wip' && !productById(mat.id)){
        const wipProduct = { id:mat.id, name:mat.name, category:state.categories[0]||'อื่นๆ', unit:mat.unit, active:true, stock:0, bom:[], scrapPct:0, laborByStep:{}, overheadPct:10, markupPct:30, wipItem:true };
        state.products.push(wipProduct);
      }
    });
    ui.selectedPendingMats = {};
    saveState(); closeModal(); render();
    toast('ลงทะเบียน '+mats.length+' รายการ เข้า'+destLabel+'แล้ว','good');
  });
}
function openDeleteProductConfirm(pid){
  const p = productById(pid);
  if(!p) return;
  const usedInWO = state.workOrders.some(function(w){ return w.productId===pid; });
  const usedInSales = state.sales.some(function(s){ return s.productId===pid; });
  const usedInLogs = state.dailyLogs.some(function(l){ const w=woById(l.woId); return w && w.productId===pid; });
  if(usedInWO || usedInSales || usedInLogs){
    openModal('ไม่สามารถลบสูตรการผลิตได้',
      '<p class="helptext">สินค้า "'+esc(p.name)+'" ('+p.id+') มีประวัติการใช้งานในระบบแล้ว (ใบสั่งผลิต และ/หรือ ประวัติการขาย/บันทึกการผลิต) การลบจะทำให้ข้อมูลย้อนหลังเสียหาย จึงไม่สามารถลบได้<br><br>หากต้องการหยุดใช้งานสินค้านี้แทน ให้กดปุ่ม "✓ Active (กดเพื่อปิดใช้งาน)" เพื่อปิดใช้งานแทนการลบ</p>',
      '<button class="btn primary" id="modalCancel">รับทราบ</button>'
    );
    document.getElementById('modalCancel').addEventListener('click', closeModal);
    return;
  }
  openModal('ยืนยันการลบสูตรการผลิต',
    '<p class="helptext">ต้องการลบสูตรการผลิตของ "'+esc(p.name)+'" ('+p.id+') ใช่หรือไม่?<br>การลบจะลบข้อมูลสินค้าและสูตรการผลิตทั้งหมดออกจากระบบอย่างถาวร และไม่สามารถย้อนกลับได้</p>',
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn danger" id="confirmDelProductBtn">ลบสูตรการผลิต</button>'
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  document.getElementById('confirmDelProductBtn').addEventListener('click', function(){
    const idx = state.products.findIndex(function(x){ return x.id===pid; });
    if(idx!==-1) state.products.splice(idx,1);
    closeModal();
    if(mrpSel.productId===pid) ensureMrpSelValid();
    saveState(); render();
    toast('ลบสูตรการผลิต '+p.name+' เรียบร้อยแล้ว','good');
  });
}
function openDeleteMaterialConfirm(matId){
  const m = materialById(matId);
  if(!m) return;
  const usedInBom = state.products.some(function(p){ return (p.bom||[]).some(function(c){ return c.materialId===matId; }); });
  const usedInPr = state.purchaseRequests.some(function(r){ return r.items.some(function(it){ return it.materialId===matId; }); });
  const usedInDraft = ui.prDraft.some(function(d){ return d.materialId===matId; });
  const usedInStockLog = state.stockLog.some(function(l){ return l.materialId===matId; });
  const hasStock = (m.stock||0) > 0;
  if(usedInBom || usedInPr || usedInDraft || usedInStockLog || hasStock){
    const reasons = [];
    if(usedInBom) reasons.push('ถูกใช้อยู่ในสูตรการผลิต (BOM) ของสินค้าอย่างน้อย 1 รายการ');
    if(usedInPr) reasons.push('มีประวัติอยู่ในใบขอซื้อ (PR) แล้ว');
    if(usedInDraft) reasons.push('อยู่ในรายการที่รอออกใบขอซื้อ (ลบออกจากรายการนั้นก่อน)');
    if(usedInStockLog) reasons.push('มีประวัติการเคลื่อนไหวสต็อกแล้ว');
    if(hasStock) reasons.push('ยังมีสต็อกคงเหลืออยู่ '+fmtNum(m.stock)+' '+m.unit);
    openModal('ไม่สามารถลบวัตถุดิบได้',
      '<p class="helptext">วัตถุดิบ "'+esc(m.name)+'" ('+esc(m.id)+') ยังใช้งานอยู่ในระบบ:</p>'+
      '<ul style="margin:8px 0 0 18px;font-size:13px">'+reasons.map(function(r){ return '<li>'+esc(r)+'</li>'; }).join('')+'</ul>',
      '<button class="btn primary" id="modalCancel">รับทราบ</button>'
    );
    document.getElementById('modalCancel').addEventListener('click', closeModal);
    return;
  }
  openModal('ยืนยันการลบวัตถุดิบ',
    '<p class="helptext">ต้องการลบวัตถุดิบ "'+esc(m.name)+'" ('+esc(m.id)+') ใช่หรือไม่? การลบจะลบข้อมูลออกจากระบบอย่างถาวรและไม่สามารถย้อนกลับได้</p>',
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn danger" id="confirmDelMaterialBtn">ลบวัตถุดิบ</button>'
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  document.getElementById('confirmDelMaterialBtn').addEventListener('click', function(){
    const idx = state.materials.findIndex(function(x){ return x.id===matId; });
    if(idx!==-1) state.materials.splice(idx,1);
    closeModal(); saveState(); render();
    toast('ลบวัตถุดิบ '+m.name+' เรียบร้อยแล้ว','good');
  });
}
function xlsxReady(){
  if(typeof XLSX==='undefined'){ toast('ไม่สามารถโหลดไลบรารี Excel ได้ — ตรวจสอบการเชื่อมต่ออินเทอร์เน็ตแล้วลองใหม่','critical'); return false; }
  return true;
}
function downloadBomTemplateXlsx(){
  if(!xlsxReady()) return;
  const data = [
    ['รหัสสินค้า','รหัสวัตถุดิบ','ชื่อวัตถุดิบ','จำนวนที่ใช้','หน่วย','ราคา/หน่วย','ขั้นตอนผลิต'],
    ['TI-101','MAT-201','ตัวอย่าง: เหล็กแผ่น SS400',10,'กก.',32,'ตัด+เจียร์+เชื่อม'],
  ];
  const ws = XLSX.utils.aoa_to_sheet(data);
  ws['!cols'] = [{wch:12},{wch:12},{wch:30},{wch:12},{wch:8},{wch:10},{wch:18}];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'BOM Template');
  XLSX.writeFile(wb, 'bom_template.xlsx');
}
function parseWorkbookRows(arrayBuffer){
  const wb = XLSX.read(arrayBuffer, {type:'array'});
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, {header:1, raw:true, defval:''});
  return rows.filter(function(r){ return r.some(function(v){ return String(v).trim()!==''; }); });
}
function previewExcelImport(rows){
  if(rows.length && /รหัสสินค้า|รหัสวัตถุดิบ|ชื่อวัตถุดิบ/.test(rows[0].join(''))) rows.shift();
  const parsed = rows.map(function(r){
    const pid=String(r[0]||'').trim(), matCode=String(r[1]||'').trim(), matName=String(r[2]||'').trim(),
      qty=parseFloat(r[3])||0, unit=String(r[4]||'').trim(), priceVal=parseFloat(r[5])||0, stepsStr=String(r[6]||'').trim();
    const p = productById(pid);
    const steps = stepsStr.split(/[+\/,]/).map(function(s){ return s.trim(); }).filter(function(s){ return state.productionSteps.indexOf(s)!==-1; });
    if(matCode){
      // "coded" row: the file gives an explicit รหัสวัตถุดิบ, so the row unambiguously means
      // "product (pid) uses this material" — pid auto-resolves/auto-creates silently (no ambiguity there).
      // The real per-row decision is only about the material itself when it doesn't exist yet: should it
      // become a "งานระหว่างทำ" item (its own product record, so it can get its own formula/routing later —
      // still attached to THIS product's BOM either way) or a plain "คลังวัตถุดิบ" purchased material?
      const mat = materialById(matCode);
      const matExistsAsProduct = !mat && !!productById(matCode);
      const willCreate = !mat && !!matName;
      const action = willCreate ? (matExistsAsProduct ? 'wip' : (/^r/i.test(matCode) ? 'material' : 'wip')) : null;
      return { mode:'coded', pid:pid, product:p, matCode:matCode, matName:matName, mat:mat, willCreate:willCreate, matExistsAsProduct:matExistsAsProduct, unit:unit, priceVal:priceVal, steps:steps, qty:qty, action:action };
    }
    // "legacy" row: no material code at all given — the รหัสสินค้า cell itself may just be a bare
    // material/product code (older-format files with no separate material-code column)
    const mat = state.materials.find(function(m){ return m.name.indexOf(matName)!==-1 || matName.indexOf(m.name)!==-1; });
    const willCreate = !mat && !!matName;
    const action = (!p && pid) ? (/^r/i.test(pid) ? 'material' : 'wip') : null;
    return { mode:'legacy', pid:pid, product:p, matCode:'', matName:matName, mat:mat, willCreate:willCreate, unit:unit, priceVal:priceVal, steps:steps, qty:qty, action:action };
  });
  function rowOk(r){
    if(r.mode==='coded'){
      if(!r.pid || r.qty<=0) return false;
      return !!(r.mat || (r.willCreate && r.action));
    }
    if(r.product) return !!((r.mat||r.willCreate) && r.qty>0);
    if(!r.pid) return false;
    if(r.action==='wip') return !!((r.mat||r.willCreate) && r.qty>0);
    if(r.action==='material') return true;
    return false;
  }
  function renderPreview(){
    let rowsHtml='';
    parsed.forEach(function(r, i){
      let statusHtml, actionCell = '<td></td>';
      const autoParentNote = (r.mode==='coded' && !r.product) ? '<br/><span class="helptext" style="font-size:10.5px">🆕 จะสร้างสินค้า '+esc(r.pid)+' ใหม่ด้วย</span>' : '';
      if(r.mode==='coded'){
        if(!r.pid) statusHtml = '<span class="pill critical"><span class="dot"></span>ไม่พบรหัสสินค้า</span>';
        else if(r.qty<=0) statusHtml = '<span class="pill critical"><span class="dot"></span>จำนวนไม่ถูกต้อง</span>';
        else if(r.mat) statusHtml = '<span class="pill good"><span class="dot"></span>ใช้วัตถุดิบเดิม '+esc(r.mat.id)+'</span>'+autoParentNote;
        else if(r.willCreate){
          statusHtml = (r.action==='wip'
            ? '<span class="pill warning"><span class="dot"></span>🆕 จะสร้างวัตถุดิบใหม่ (งานระหว่างทำ)'+(r.matExistsAsProduct?' — มีสินค้านี้อยู่แล้ว':'')+'</span>'
            : '<span class="pill warning"><span class="dot"></span>🆕 จะสร้างวัตถุดิบใหม่ (คลังวัตถุดิบ)</span>')+autoParentNote;
          actionCell = '<td><select class="pid-action-select" data-idx="'+i+'" style="font-size:12px">'+
            '<option value="wip"'+(r.action==='wip'?' selected':'')+'>+ รหัสงานระหว่างทำ</option>'+
            '<option value="material"'+(r.action==='material'?' selected':'')+'>+ รหัสคลังวัตถุดิบ</option>'+
          '</select></td>';
        } else statusHtml = '<span class="pill critical"><span class="dot"></span>ไม่พบวัตถุดิบ</span>';
      } else if(r.product){
        if(r.qty<=0) statusHtml = '<span class="pill critical"><span class="dot"></span>จำนวนไม่ถูกต้อง</span>';
        else if(r.mat) statusHtml = '<span class="pill good"><span class="dot"></span>ใช้วัตถุดิบเดิม '+esc(r.mat.id)+'</span>';
        else if(r.willCreate) statusHtml = '<span class="pill warning"><span class="dot"></span>🆕 จะสร้างวัตถุดิบใหม่'+(r.matCode?' ('+esc(r.matCode)+')':'')+'</span>';
        else statusHtml = '<span class="pill critical"><span class="dot"></span>ไม่พบวัตถุดิบ</span>';
      } else if(!r.pid){
        statusHtml = '<span class="pill critical"><span class="dot"></span>ไม่พบรหัสสินค้า</span>';
      } else {
        if(r.action==='wip') statusHtml = '<span class="pill warning"><span class="dot"></span>🆕 จะสร้างสินค้าใหม่ (งานระหว่างทำ)</span>';
        else if(r.action==='material') statusHtml = '<span class="pill warning"><span class="dot"></span>🆕 จะสร้างวัตถุดิบใหม่ (คลังวัตถุดิบ)</span>';
        else statusHtml = '<span class="pill critical"><span class="dot"></span>ไม่พบรหัสสินค้า — กรุณาเลือก</span>';
        actionCell = '<td><select class="pid-action-select" data-idx="'+i+'" style="font-size:12px">'+
          '<option value="">— เลือก —</option>'+
          '<option value="wip"'+(r.action==='wip'?' selected':'')+'>+ รหัสงานระหว่างทำ</option>'+
          '<option value="material"'+(r.action==='material'?' selected':'')+'>+ รหัสคลังวัตถุดิบ</option>'+
        '</select></td>';
      }
      rowsHtml += '<tr><td class="num mono">'+(i+1)+'</td><td class="mono">'+esc(r.pid)+'</td><td class="mono">'+esc(r.matCode||'—')+'</td><td>'+esc(r.matName)+'</td><td class="num mono">'+fmtNum(r.qty)+'</td>'+
        '<td>'+statusHtml+'</td>'+actionCell+'</tr>';
    });
    const needsActionCount = parsed.filter(function(r){ return r.mode==='coded' ? r.willCreate : (!r.product && r.pid); }).length;
    const okCount = parsed.filter(rowOk).length;
    openModal('ตัวอย่างข้อมูลก่อนนำเข้า ('+parsed.length+' แถว)',
      '<p class="helptext">ตรวจสอบความถูกต้องก่อนยืนยันนำเข้า — แถวที่มีรหัสวัตถุดิบระบุมา จะผูกเข้าสูตรการผลิตของรหัสสินค้าเสมอ (สร้างรหัสสินค้าให้อัตโนมัติถ้ายังไม่มี) ถ้ารหัสวัตถุดิบตรงกับที่มีอยู่แล้วระบบจะใช้รายการเดิม ถ้ายังไม่มีกรุณาเลือกว่าจะให้เป็น "+ รหัสงานระหว่างทำ" (สร้างเป็นสินค้า/ชิ้นงานที่มีสูตรการผลิตของตัวเองได้ในภายหลัง แล้วผูกเข้า BOM นี้ด้วย) หรือ "+ รหัสคลังวัตถุดิบ" (สร้างเป็นวัตถุดิบซื้อสำเร็จธรรมดา แล้วผูกเข้า BOM นี้เช่นกัน) — ทั้งสองแบบผูกเข้าสูตรการผลิตเสมอ ต่างกันแค่ประเภทของรายการที่สร้างขึ้น — รหัสวัตถุดิบที่ขึ้นต้นด้วย R จะเลือก "+ รหัสคลังวัตถุดิบ" ให้อัตโนมัติ เปลี่ยนได้ตามต้องการ</p>'+
      (needsActionCount? '<div class="btn-row" style="margin-bottom:8px;align-items:center">'+
        '<span class="helptext">ตั้งค่าทั้งหมด ('+needsActionCount+' แถวที่ต้องเลือกประเภท):</span>'+
        '<button type="button" class="btn sm" id="bulkSetWipBtn">+ รหัสงานระหว่างทำ ทั้งหมด</button>'+
        '<button type="button" class="btn sm" id="bulkSetMatBtn">+ รหัสคลังวัตถุดิบ ทั้งหมด</button></div>' : '')+
      '<div class="table-wrap"><table><thead><tr><th class="th-num">ลำดับ</th><th>รหัสสินค้า</th><th>รหัสวัตถุดิบ (จากไฟล์)</th><th>วัตถุดิบ (จากไฟล์)</th><th class="th-num">จำนวน</th><th class="th-center">สถานะ</th><th>การดำเนินการ</th></tr></thead><tbody>'+rowsHtml+'</tbody></table></div>',
      '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn primary" id="confirmImportBtn">ยืนยันนำเข้า ('+okCount+' แถว)</button>',
      'full'
    );
    document.getElementById('modalCancel').addEventListener('click', closeModal);
    document.getElementById('modalOverlay').addEventListener('change', function(e){
      const sel = e.target.closest('.pid-action-select');
      if(sel){ parsed[parseInt(sel.dataset.idx,10)].action = sel.value || null; renderPreview(); }
    });
    const bulkWip = document.getElementById('bulkSetWipBtn');
    if(bulkWip) bulkWip.addEventListener('click', function(){ parsed.forEach(function(r){ if(r.mode==='coded'? r.willCreate : (!r.product && r.pid)) r.action='wip'; }); renderPreview(); });
    const bulkMat = document.getElementById('bulkSetMatBtn');
    if(bulkMat) bulkMat.addEventListener('click', function(){ parsed.forEach(function(r){ if(r.mode==='coded'? r.willCreate : (!r.product && r.pid)) r.action='material'; }); renderPreview(); });
    document.getElementById('confirmImportBtn').addEventListener('click', function(){
      let count=0, createdMatCount=0, createdParentProductCount=0, createdWipComponentCount=0, createdStandaloneMatCount=0;
      const createdMatIds=[], createdParentProductIds=[], createdWipComponentIds=[], createdStandaloneMatIds=[];
      parsed.forEach(function(r){
        if(!rowOk(r)) return;
        if(r.mode==='coded'){
          let product = r.product || productById(r.pid);
          if(!product){
            product = { id:r.pid, name:'สินค้าใหม่ - '+r.pid, category:state.categories[0]||'อื่นๆ', unit:'ชุด', active:true, stock:0, bom:[], scrapPct:0, laborWeld:0, laborAssemble:0, overhead:0, markupPct:30 };
            state.products.push(product);
            createdParentProductCount++; createdParentProductIds.push(product.id);
          }
          let mat = r.mat || materialById(r.matCode);
          if(!mat){
            if(r.action==='wip' && !productById(r.matCode)){
              const wipProduct = { id:r.matCode, name:r.matName, category:state.categories[0]||'อื่นๆ', unit:r.unit||'ชุด', active:true, stock:0, bom:[], scrapPct:0, laborWeld:0, laborAssemble:0, overhead:0, markupPct:30, wipItem:true };
              state.products.push(wipProduct);
              createdWipComponentCount++; createdWipComponentIds.push(wipProduct.id);
            }
            mat = { id:r.matCode, name:r.matName, category:state.materialCategories[0], unit:r.unit||'หน่วย', unitCost:r.priceVal||0, stock:0, min:0, safety:0, supplier:'' };
            state.materials.push(mat);
            createdMatCount++; createdMatIds.push(mat.id);
          }
          product.bom.push({materialId:mat.id, qty:r.qty, steps:r.steps.length? r.steps: ['ประกอบ']});
          count++;
          return;
        }
        if(!r.product && r.action==='material'){
          if(!materialById(r.pid)){
            const mat = { id:r.pid, name:r.matName||r.pid, category:state.materialCategories[0], unit:r.unit||'หน่วย', unitCost:r.priceVal||0, stock:0, min:0, safety:0, supplier:'' };
            state.materials.push(mat);
            createdStandaloneMatCount++; createdStandaloneMatIds.push(mat.id);
          }
          return;
        }
        let product = r.product;
        if(!product && r.action==='wip'){
          product = productById(r.pid);
          if(!product){
            product = { id:r.pid, name:r.matName? ('สินค้าใหม่ - '+r.matName) : r.pid, category:state.categories[0]||'อื่นๆ', unit:'ชุด', active:true, stock:0, bom:[], scrapPct:0, laborWeld:0, laborAssemble:0, overhead:0, markupPct:30, wipItem:true };
            state.products.push(product);
            createdParentProductCount++; createdParentProductIds.push(product.id);
          }
        }
        if(!product) return;
        let mat = r.mat || (r.matCode && materialById(r.matCode));
        if(!mat){
          const matId = (r.matCode && !materialById(r.matCode)) ? r.matCode : nextMaterialId();
          mat = { id:matId, name:r.matName, category:state.materialCategories[0], unit:r.unit||'หน่วย', unitCost:r.priceVal||0, stock:0, min:0, safety:0, supplier:'' };
          state.materials.push(mat);
          createdMatCount++; createdMatIds.push(matId);
        }
        product.bom.push({materialId:mat.id, qty:r.qty, steps:r.steps.length? r.steps: ['ประกอบ']});
        count++;
      });
      saveState(); closeModal(); render();
      let msg = 'นำเข้าข้อมูล BOM แล้ว '+count+' แถว';
      if(createdParentProductCount) msg += ' — สร้างสินค้าใหม่ '+createdParentProductCount+' รายการ ('+createdParentProductIds.join(', ')+')';
      if(createdWipComponentCount) msg += ' — สร้างชิ้นงานระหว่างทำใหม่ (มีสูตรของตัวเองได้) '+createdWipComponentCount+' รายการ ('+createdWipComponentIds.join(', ')+')';
      if(createdMatCount) msg += ' — เพิ่มวัตถุดิบใหม่ '+createdMatCount+' รายการ ('+createdMatIds.join(', ')+')';
      if(createdStandaloneMatCount) msg += ' — เพิ่มวัตถุดิบใหม่จากรหัสที่เลือก "+รหัสคลังวัตถุดิบ" '+createdStandaloneMatCount+' รายการ ('+createdStandaloneMatIds.join(', ')+')';
      if(createdParentProductCount||createdWipComponentCount||createdMatCount||createdStandaloneMatCount) msg += ' — สต็อกเริ่มต้น 0 กรุณาไปตรวจสอบ/ปรับปรุงข้อมูล';
      toast(msg,'good');
    });
  }
  renderPreview();
}

/* ---- Create new formula (BOM) modal ---- */
let newFormulaDraft = null;
function openCreateFormulaModal(){
  const laborByStep = {};
  state.productionSteps.forEach(function(s){ laborByStep[s] = {hours:0, rate:stepDefaultLaborRate(s)}; }); // ค่าแรง/ชม. — ใช้ค่าที่ตั้งไว้ในหน้าตั้งค่า > ขั้นตอนผลิต ถ้ามี ไม่งั้น fallback เป็นมาตรฐาน 70 บาท
  newFormulaDraft = { editingPid:null, category:state.categories[0], code:'', name:'', unit:'ชุด', active:true, scrapPct:2, laborByStep:laborByStep, overheadPct:10, markupPct:30, lotSize:1, lines:[] };
  renderCreateFormulaModal();
}
function openEditFormulaModal(pid){
  const p = productById(pid);
  if(!p) return;
  newFormulaDraft = {
    editingPid: pid,
    category: p.category, code: p.id, name: p.name, unit: p.unit, active: p.active!==false,
    scrapPct: p.scrapPct, laborByStep: productLaborByStep(p), overheadPct: productOverheadPct(p), markupPct: p.markupPct, lotSize: productLotSize(p),
    lines: p.bom.map(function(c){ return {materialId:c.materialId, newMaterial:null, qty:c.qty, steps:(c.steps||[]).slice()}; })
  };
  renderCreateFormulaModal();
}
function renderCreateFormulaModal(){
  const d = newFormulaDraft;
  const catOptions = state.categories.map(function(c){ return '<option value="'+esc(c)+'"'+(c===d.category?' selected':'')+'>'+esc(c)+'</option>'; }).join('');
  const matOptions = '<option value="">— เลือกวัตถุดิบ —</option>'+
    '<option value="__new__">✚ วัตถุดิบใหม่ (ยังไม่มีในระบบ)</option>'+
    materialOptionGroupsHtml(null);
  const newMatCatOptions = state.materialCategories.map(function(c){ return '<option value="'+esc(c)+'">'+esc(c)+'</option>'; }).join('');
  const stepChipsHtml = state.productionSteps.map(function(s){ return '<button type="button" class="chip-btn" data-newstep="'+s+'">'+s+'</button>'; }).join(' ');
  openModal(d.editingPid? 'แก้ไขสูตรการผลิต — '+d.editingPid : 'สร้างสูตรการผลิตใหม่',
    '<div class="form-grid">'+
      '<div class="field"><label>หมวดหมู่</label><select id="nfCategory">'+catOptions+'</select></div>'+
      '<div class="field"><label>รหัสสินค้า</label><input id="nfCode" type="text" value="'+esc(d.code)+'" placeholder="เช่น TI-105"'+(d.editingPid?' readonly style="background:var(--surface-2);color:var(--text-secondary)"':'')+'/></div>'+
      '<div class="field" style="grid-column:1/-1"><label>รายการสินค้า</label><input id="nfName" type="text" value="'+esc(d.name)+'" placeholder="ชื่อสินค้า"/></div>'+
      '<div class="field"><label>หน่วย</label><input id="nfUnit" type="text" value="'+esc(d.unit)+'"/></div>'+
      '<div class="field"><label>สถานะ</label><select id="nfActive"><option value="1" '+(d.active?'selected':'')+'>Active</option><option value="0" '+(!d.active?'selected':'')+'>Inactive</option></select></div>'+
      '<div class="field"><label>ขนาด Lot ของสูตรนี้ (จำนวนที่ผลิตได้ต่อ 1 สูตร)</label><input id="nfLotSize" type="number" min="1" step="1" value="'+(d.lotSize||1)+'"/></div>'+
    '</div>'+
    '<p class="helptext" id="nfLotSizeHint" style="margin-top:-6px;margin-bottom:10px"></p>'+
    '<div class="divider"></div>'+
    '<div class="section-title" style="margin-top:0">รายละเอียดวัตถุดิบที่ใช้ผลิต</div>'+
    '<div class="btn-row" style="margin-bottom:6px">'+
      '<button type="button" class="chip-btn" id="nfDownloadTemplateBtn">⇩ ดาวน์โหลด Template Excel</button>'+
      '<label class="chip-btn" style="cursor:pointer">⇧ Import วัตถุดิบจาก Excel<input type="file" id="nfImportInput" accept=".xlsx,.xls" style="display:none"/></label>'+
    '</div>'+
    '<p class="helptext" style="margin-bottom:10px">Template มีคอลัมน์ รหัสสินค้า/รหัสวัตถุดิบ/ชื่อวัตถุดิบ/จำนวนที่ใช้/หน่วย/ราคาต่อหน่วย/ขั้นตอนผลิต — สำหรับสูตรใหม่นี้ไม่ต้องกรอกคอลัมน์รหัสสินค้า (เว้นว่างได้ ใช้เฉพาะตอนเพิ่ม BOM เข้าสินค้าที่มีอยู่แล้วจากหน้าหลัก) ส่วนรหัสวัตถุดิบ ถ้ากรอกไว้ระบบจะใช้เป็นรหัสวัตถุดิบใหม่ในคลังวัตถุดิบทันที ถ้าเว้นว่างระบบจะตั้งรหัสให้อัตโนมัติ</p>'+
    (!d.editingPid? '<p class="helptext" style="margin-bottom:10px;color:var(--accent-strong)">💡 ยังไม่ต้องกรอกวัตถุดิบตอนนี้ก็ได้ — กด "บันทึกสูตรการผลิต" เพื่อสร้างสินค้าหลักไว้ก่อน แล้วค่อยกลับมา "✎ แก้ไข" เพื่อเพิ่มรายการวัตถุดิบทีหลังได้</p>' : '')+
    '<div class="mini-line-form">'+
      '<div class="field"><label>รหัสสินค้า (เลือกจากคลังวัตถุดิบ)</label><input type="text" id="nfLineMatSearch" placeholder="พิมพ์รหัสหรือชื่อวัตถุดิบเพื่อค้นหา..." style="margin-bottom:4px"/><select id="nfLineMat">'+matOptions+'</select></div>'+
      '<div class="field"><label>ชื่อวัตถุดิบ</label><input id="nfLineMatCode" type="text" readonly placeholder="—" style="background:var(--surface-2);color:var(--text-secondary)"/></div>'+
      '<div class="field"><label id="nfLineQtyLabel">จำนวนที่ใช้/หน่วยผลิต</label><input id="nfLineQty" type="number" step="0.001" placeholder="0"/></div>'+
      '<div id="nfNewMatFields" class="field" style="grid-column:1/-1;display:none;background:var(--surface); border:1px dashed var(--warning); border-radius:10px; padding:10px">'+
        '<p class="helptext" style="margin-bottom:8px">⚠ นี่คือ<b>รหัสวัตถุดิบใหม่</b> ยังไม่มีในฐานข้อมูล — กรอกรายละเอียดด้านล่าง เมื่อบันทึกสูตรการผลิตแล้ว รหัสนี้จะยังไม่ถูกเพิ่มเข้าคลังวัตถุดิบหรือคลังสินค้าระหว่างทำโดยอัตโนมัติ ระบบจะแสดงเป็น "รหัสใหม่" ที่หน้าสูตรการผลิต ให้ไปเลือกภายหลังว่าจะให้รหัสนี้ไปแสดงที่หน้าคลังวัตถุดิบ หรือหน้าคลังสินค้าระหว่างทำ</p>'+
        '<div class="form-grid">'+
          '<div class="field"><label>รหัสวัตถุดิบ (เว้นว่างให้ระบบตั้งให้)</label><input id="nfNewMatCode" type="text" placeholder="เว้นว่างได้"/></div>'+
          '<div class="field" style="grid-column:span 2"><label>ชื่อวัตถุดิบ *</label><input id="nfNewMatName" type="text" placeholder="ชื่อวัตถุดิบใหม่"/></div>'+
          '<div class="field"><label>หน่วย</label><input id="nfNewMatUnit" type="text" placeholder="เช่น กก., ชิ้น"/></div>'+
          '<div class="field"><label>ราคา/หน่วย</label><input id="nfNewMatCost" type="number" step="0.01" placeholder="0"/></div>'+
          '<div class="field"><label>หมวดหมู่</label><select id="nfNewMatCategory">'+newMatCatOptions+'</select></div>'+
        '</div>'+
      '</div>'+
      '<div class="field" style="grid-column:1/-1"><label>ขั้นตอนผลิตที่เกี่ยวข้อง</label><div class="btn-row" id="nfStepChips">'+stepChipsHtml+'</div></div>'+
      '<div class="field" style="grid-column:1/-1"><button type="button" class="btn sm primary" id="nfAddLineBtn">+ เพิ่มรายการวัตถุดิบนี้</button></div>'+
    '</div>'+
    '<div id="nfLinesWrap" style="margin-top:12px"></div>'+
    '<div class="divider"></div>'+
    '<div class="section-title" style="margin-top:14px">ค่าแรงตามขั้นตอนการผลิต</div>'+
    '<p class="helptext" style="margin-bottom:8px">กรอกเวลาที่ใช้ผลิตแบบ ชม.นาที (เช่น พิมพ์ 0.10 = 10 นาที, พิมพ์ 1.30 = 1 ชั่วโมง 30 นาที) และค่าแรง/ชม. แยกตามแต่ละขั้นตอนการผลิต — ระบบจะคำนวณค่าแรงรวมให้อัตโนมัติ เฉพาะขั้นตอนที่ใช้จริงในสูตรนี้ก็พอ ที่เหลือปล่อยเป็น 0 ได้</p>'+
    '<p class="helptext" id="nfLaborLotHint" style="margin-top:-4px;margin-bottom:8px"></p>'+
    '<div class="table-wrap" id="nfLaborGrid"><table><thead><tr><th>ขั้นตอนการผลิต</th><th class="th-num">เวลาที่ใช้ผลิต (ชม.นาที)</th><th class="th-num">ค่าแรง/ชม. (บาท)</th><th class="th-num" id="nfLaborColHeader">รวม (บาท)</th></tr></thead><tbody>'+
      state.productionSteps.map(function(s){
        const hr = (d.laborByStep && d.laborByStep[s]) ? d.laborByStep[s] : {hours:0, rate:stepDefaultLaborRate(s)};
        return '<tr><td>'+esc(s)+'</td>'+
          '<td class="num"><input type="number" step="0.01" min="0" class="nf-labor-hours" data-step="'+esc(s)+'" value="'+esc(hr.hours||0)+'" style="width:90px;text-align:right"/><div class="helptext nf-labor-hm-hint" data-step="'+esc(s)+'" style="font-size:10px;text-align:right">'+fmtHM(hr.hours)+'</div></td>'+
          '<td class="num"><input type="number" step="0.01" min="0" class="nf-labor-rate" data-step="'+esc(s)+'" value="'+esc(hr.rate||0)+'" style="width:100px;text-align:right"/></td>'+
          '<td class="num mono nf-labor-line-total" data-step="'+esc(s)+'">'+fmtTHB(hmToDecimalHours(hr.hours||0)*(hr.rate||0))+'</td></tr>';
      }).join('')+
      '<tr><td colspan="3" style="text-align:right;font-weight:700" id="nfLaborGrandTotalLabel">ต้นทุนค่าแรงรวม</td><td class="num mono" id="nfLaborGrandTotal" style="font-weight:700">'+fmtTHB(nfLaborTotal(d))+'</td></tr>'+
    '</tbody></table></div>'+
    '<div class="form-grid" style="margin-top:14px">'+
      field('% Scrap / Loss','nfScrap','number',d.scrapPct)+
      field('ค่าโสหุ้ยการผลิต (% ของต้นทุนวัตถุดิบ+ค่าแรง)','nfOverheadPct','number',d.overheadPct)+
      field('% Markup เริ่มต้น','nfMarkup','number',d.markupPct)+
    '</div>'+
    '<div class="card" style="margin-top:14px;background:var(--surface-2)"><div id="nfCostSummary" class="mono" style="font-weight:700"></div></div>',
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn primary" id="nfSaveBtn">'+(d.editingPid?'บันทึกการแก้ไข':'บันทึกสูตรการผลิต')+'</button>',
    'full'
  );
  wireCreateFormulaModal();
  refreshNfLines();
}
function nfReadFieldsIntoDraft(){
  const d = newFormulaDraft;
  d.category = document.getElementById('nfCategory').value;
  d.code = document.getElementById('nfCode').value.trim();
  d.name = document.getElementById('nfName').value.trim();
  d.unit = document.getElementById('nfUnit').value.trim()||'ชุด';
  d.active = document.getElementById('nfActive').value==='1';
  d.lotSize = Math.max(1, parseFloat(document.getElementById('nfLotSize').value)||1);
  d.scrapPct = parseFloat(document.getElementById('nfScrap').value)||0;
  const laborByStep = {};
  document.querySelectorAll('.nf-labor-hours').forEach(function(inp){
    const step = inp.dataset.step;
    if(!laborByStep[step]) laborByStep[step] = {hours:0, rate:0};
    laborByStep[step].hours = parseFloat(inp.value)||0;
  });
  document.querySelectorAll('.nf-labor-rate').forEach(function(inp){
    const step = inp.dataset.step;
    if(!laborByStep[step]) laborByStep[step] = {hours:0, rate:0};
    laborByStep[step].rate = parseFloat(inp.value)||0;
  });
  d.laborByStep = laborByStep;
  d.overheadPct = parseFloat(document.getElementById('nfOverheadPct').value)||0;
  d.markupPct = parseFloat(document.getElementById('nfMarkup').value)||0;
}
function nfLaborTotal(d){
  return Object.keys(d.laborByStep||{}).reduce(function(s,k){ const hr=d.laborByStep[k]||{hours:0,rate:0}; return s+hmToDecimalHours(hr.hours||0)*(hr.rate||0); },0);
}
function refreshNfLines(){
  const d = newFormulaDraft;
  const wrapEl = document.getElementById('nfLinesWrap');
  if(!wrapEl) return;
  if(!d.lines.length){
    wrapEl.innerHTML = '<div class="helptext">ยังไม่มีรายการวัตถุดิบ — เพิ่มด้วยฟอร์มด้านบน หรือ Import จาก Excel</div>';
  } else {
    let rows='';
    let matCost=0;
    d.lines.forEach(function(l, idx){
      const isNew = !l.materialId && l.newMaterial;
      const code = isNew? (l.newMaterial.code||'(อัตโนมัติ)') : materialById(l.materialId).id;
      const name = isNew? l.newMaterial.name : materialById(l.materialId).name;
      const unit = isNew? (l.newMaterial.unit||'') : materialById(l.materialId).unit;
      const eff = nfLineUnitCost(l);
      matCost += l.qty*eff;
      const badges = (isNew? ' <span class="pill warning" style="font-size:9.5px">🆕 รหัสใหม่ (ยังไม่ลงทะเบียนคลัง)</span>' : '') +
        (l.possibleDup? ' <span class="pill critical" style="font-size:9.5px" title="'+esc(l.possibleDup)+'">⚠ คล้ายของเดิม</span>' : '');
      rows += '<tr><td class="num mono">'+(idx+1)+'</td><td class="mono">'+esc(code)+'</td><td>'+esc(name)+badges+'</td><td>'+stepChips(l.steps)+'</td><td class="num mono">'+fmtNum(l.qty)+' '+esc(unit)+'</td><td class="num mono">'+fmtTHB(l.qty*eff)+'</td>'+
        '<td><button type="button" class="btn sm danger" data-nfdel="'+idx+'">✕</button></td></tr>';
    });
    wrapEl.innerHTML = '<div class="table-wrap"><table><thead><tr><th class="th-num">ลำดับ</th><th>รหัสสินค้า</th><th>วัตถุดิบ</th><th>ขั้นตอน</th><th class="th-num">จำนวน</th><th class="th-num">ต้นทุน</th><th></th></tr></thead><tbody>'+rows+'</tbody></table></div>';
  }
  updateNfCostSummary();
}
function nfLineUnitCost(l){
  if(l.materialId) return effectiveUnitCost(materialById(l.materialId));
  if(l.newMaterial) return l.newMaterial.unitCost||0;
  return 0;
}
function updateNfCostSummary(){
  nfReadFieldsIntoDraft();
  const d = newFormulaDraft;
  document.querySelectorAll('.nf-labor-line-total').forEach(function(cell){
    const hr = d.laborByStep[cell.dataset.step]||{hours:0,rate:0};
    cell.textContent = fmtTHB(hmToDecimalHours(hr.hours||0)*(hr.rate||0));
  });
  document.querySelectorAll('.nf-labor-hm-hint').forEach(function(hint){
    const hr = d.laborByStep[hint.dataset.step]||{hours:0,rate:0};
    hint.textContent = fmtHM(hr.hours||0);
  });
  // ค่าแรงในตารางด้านบนคือเวลา/ต้นทุนที่กรอกไว้ "ต่อ 1 สูตร (Lot)" เช่นเดียวกับจำนวนวัตถุดิบใน BOM —
  // laborSum จึงเป็นยอดรวมค่าแรงต่อ Lot ต้องหารด้วย lot เพื่อให้ได้ค่าแรงต่อหน่วยก่อนนำไปรวมต้นทุน
  const laborSumForLot = nfLaborTotal(d);
  const grandTotalEl = document.getElementById('nfLaborGrandTotal');
  if(grandTotalEl) grandTotalEl.textContent = fmtTHB(laborSumForLot);
  const lot = Math.max(1, d.lotSize||1);
  const laborSumPerUnit = laborSumForLot/lot;
  const grandTotalLabelEl = document.getElementById('nfLaborGrandTotalLabel');
  if(grandTotalLabelEl) grandTotalLabelEl.textContent = lot>1? 'ต้นทุนค่าแรงรวม/Lot' : 'ต้นทุนค่าแรงรวม';
  const laborColHeaderEl = document.getElementById('nfLaborColHeader');
  if(laborColHeaderEl) laborColHeaderEl.textContent = lot>1? 'รวม/Lot (บาท)' : 'รวม (บาท)';
  const matCostForLot = d.lines.reduce(function(s,l){ return s+l.qty*nfLineUnitCost(l); },0);
  const matCostPerUnit = matCostForLot/lot;
  const afterScrap = matCostPerUnit/(1-(d.scrapPct||0)/100);
  const overheadAmt = (afterScrap+laborSumPerUnit)*(d.overheadPct||0)/100;
  const cost = afterScrap+laborSumPerUnit+overheadAmt;
  const price = cost*(1+d.markupPct/100);
  const summaryEl = document.getElementById('nfCostSummary');
  if(summaryEl) summaryEl.innerHTML =
    (lot>1? 'ต้นทุนวัตถุดิบรวม/Lot ('+fmtNum(lot)+' '+esc(d.unit||'หน่วย')+') '+fmtTHB(matCostForLot)+' &nbsp;÷&nbsp; Lot &nbsp;=&nbsp; ' : '')+
    'ต้นทุนวัตถุดิบ/หน่วย (หลังหักสูญเสีย) '+fmtTHB(afterScrap)+' &nbsp;+&nbsp; '+
    (lot>1? 'ค่าแรงรวม/Lot '+fmtTHB(laborSumForLot)+' &nbsp;÷&nbsp; Lot &nbsp;=&nbsp; ค่าแรง/หน่วย '+fmtTHB(laborSumPerUnit) : 'ค่าแรงรวม '+fmtTHB(laborSumPerUnit))+
    ' &nbsp;+&nbsp; ค่าโสหุ้ย ('+fmtNum(d.overheadPct,1)+'%) '+fmtTHB(overheadAmt)+' &nbsp;=&nbsp; ต้นทุนรวม/หน่วย <span style="color:var(--accent-strong)">'+fmtTHB(cost)+'</span> &nbsp;|&nbsp; ราคาขายแนะนำ '+fmtTHB(price);
  const qtyLabel = document.getElementById('nfLineQtyLabel');
  if(qtyLabel) qtyLabel.textContent = lot>1? ('จำนวนที่ใช้/Lot ('+fmtNum(lot)+' '+(d.unit||'หน่วย')+')') : 'จำนวนที่ใช้/หน่วยผลิต';
  const lotHint = document.getElementById('nfLotSizeHint');
  if(lotHint) lotHint.textContent = lot>1? ('รายการวัตถุดิบด้านล่างนี้ให้กรอกจำนวนที่ใช้ "ต่อ 1 สูตร (Lot)" คือผลิตได้ '+fmtNum(lot)+' '+(d.unit||'หน่วย')+' — ระบบจะคำนวณต้นทุนต่อหน่วยให้อัตโนมัติที่หน้าต้นทุนการผลิต') : '';
  const laborLotHint = document.getElementById('nfLaborLotHint');
  if(laborLotHint) laborLotHint.textContent = lot>1? ('💡 เวลาที่กรอกในตารางด้านล่างนี้คือเวลารวมที่ใช้ผลิต "ต่อ 1 Lot" ('+fmtNum(lot)+' '+(d.unit||'หน่วย')+') ไม่ใช่ต่อหน่วย — ระบบจะหารด้วยขนาด Lot ให้อัตโนมัติเพื่อคำนวณค่าแรงต่อหน่วย') : '';
}
function wireCreateFormulaModal(){
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  document.getElementById('nfDownloadTemplateBtn').addEventListener('click', function(){ downloadBomTemplateXlsx(); });
  wireMaterialSearchFilter('nfLineMatSearch','nfLineMat');
  document.getElementById('modalOverlay').addEventListener('input', function(e){
    if(e.target.id==='nfScrap'||e.target.classList.contains('nf-labor-hours')||e.target.classList.contains('nf-labor-rate')||e.target.id==='nfOverheadPct'||e.target.id==='nfMarkup'||e.target.id==='nfLotSize'){
      updateNfCostSummary();
    }
  });
  document.getElementById('nfStepChips').addEventListener('click', function(e){
    const btn = e.target.closest('[data-newstep]'); if(!btn) return; btn.classList.toggle('selected');
  });
  document.getElementById('nfLineMat').addEventListener('change', function(e){
    const box = document.getElementById('nfNewMatFields');
    if(box) box.style.display = e.target.value==='__new__' ? '' : 'none';
    const codeField = document.getElementById('nfLineMatCode');
    if(codeField){
      if(e.target.value==='__new__') codeField.value = '(กรอกรายละเอียดวัตถุดิบใหม่ด้านล่าง)';
      else { const mSel = materialById(e.target.value); codeField.value = mSel? mSel.name : ''; }
    }
  });
  document.getElementById('nfAddLineBtn').addEventListener('click', function(){
    const matSel = document.getElementById('nfLineMat').value;
    const qty = parseFloat(document.getElementById('nfLineQty').value)||0;
    if(!matSel) return toast('กรุณาเลือกวัตถุดิบ','critical');
    if(qty<=0) return toast('กรุณาระบุจำนวนที่มากกว่า 0','critical');
    const steps = Array.prototype.slice.call(document.querySelectorAll('#nfStepChips .chip-btn.selected')).map(function(b){ return b.dataset.newstep; });

    function finishAdd(materialId, newMaterial){
      newFormulaDraft.lines.push({materialId:materialId||null, newMaterial:newMaterial||null, qty:qty, steps:steps.length?steps:['ประกอบ']});
      refreshNfLines();
    }

    if(matSel==='__new__'){
      const name = (document.getElementById('nfNewMatName').value||'').trim();
      if(!name) return toast('กรุณาระบุชื่อวัตถุดิบใหม่','critical');
      const code = (document.getElementById('nfNewMatCode').value||'').trim();
      if(code && (materialById(code) || productById(code) || newFormulaDraft.lines.some(function(l){ return l.newMaterial && l.newMaterial.code===code; }))){
        return toast('รหัส "'+code+'" มีอยู่แล้ว (ในคลังวัตถุดิบหรือคลังสินค้าระหว่างทำ) กรุณาระบุรหัสอื่นหรือเว้นว่างไว้ให้ระบบตั้งให้','critical');
      }
      const unit = (document.getElementById('nfNewMatUnit').value||'').trim()||'หน่วย';
      const unitCost = parseFloat(document.getElementById('nfNewMatCost').value)||0;
      const category = document.getElementById('nfNewMatCategory').value;
      const newMaterial = {code:code||null, name:name, unit:unit, unitCost:unitCost, category:category};
      const similar = findSimilarMaterials(name);
      if(similar.length){
        nfReadFieldsIntoDraft();
        openModal('พบวัตถุดิบที่ชื่อใกล้เคียงกันอยู่แล้ว',
          '<p class="helptext">ระบบพบวัตถุดิบที่มีชื่อใกล้เคียงกับ "'+esc(name)+'" อยู่แล้วในฐานข้อมูล กรุณาตรวจสอบว่าเป็นรายการเดียวกันหรือไม่ ก่อนเพิ่มเป็นวัตถุดิบใหม่</p>'+
          '<ul style="margin:8px 0 0 18px;font-size:13px">'+similar.map(function(m){ return '<li class="mono">'+esc(m.id)+' — '+esc(m.name)+'</li>'; }).join('')+'</ul>',
          '<button class="btn ghost" id="modalCancel">ยกเลิก กลับไปแก้ไข</button><button class="btn primary" id="confirmNewMatBtn">ยืนยัน เป็นวัตถุดิบใหม่จริง</button>'
        );
        document.getElementById('modalCancel').addEventListener('click', function(){ closeModal(); renderCreateFormulaModal(); });
        document.getElementById('confirmNewMatBtn').addEventListener('click', function(){
          finishAdd(null, newMaterial);
          closeModal(); renderCreateFormulaModal();
        });
        return;
      }
      finishAdd(null, newMaterial);
      document.getElementById('nfNewMatFields').style.display='none';
      ['nfNewMatCode','nfNewMatName','nfNewMatUnit','nfNewMatCost'].forEach(function(id){ const elx=document.getElementById(id); if(elx) elx.value=''; });
    } else {
      finishAdd(matSel, null);
    }
    document.getElementById('nfLineMat').value='';
    document.getElementById('nfLineMatCode').value='';
    document.getElementById('nfLineQty').value='';
    document.querySelectorAll('#nfStepChips .chip-btn.selected').forEach(function(b){ b.classList.remove('selected'); });
  });
  document.getElementById('nfLinesWrap').addEventListener('click', function(e){
    const delBtn = e.target.closest('[data-nfdel]'); if(!delBtn) return;
    newFormulaDraft.lines.splice(parseInt(delBtn.dataset.nfdel,10),1);
    refreshNfLines();
  });
  document.getElementById('nfImportInput').addEventListener('change', function(e){
    const file = e.target.files[0]; if(!file) return;
    if(!xlsxReady()){ document.getElementById('nfImportInput').value=''; return; }
    const reader = new FileReader();
    reader.onload = function(ev){
      const rows = parseWorkbookRows(ev.target.result);
      if(rows.length && /รหัสสินค้า|รหัสวัตถุดิบ|ชื่อวัตถุดิบ/.test(rows[0].join(''))) rows.shift();
      let added=0, addedNew=0, addedDup=0;
      rows.forEach(function(r){
        const matCode = String(r[1]||'').trim();
        const matName = String(r[2]||'').trim();
        const qty = parseFloat(r[3])||0;
        const unit = String(r[4]||'').trim();
        const priceVal = parseFloat(r[5])||0;
        const stepsStr = String(r[6]||'').trim();
        if(!matName || qty<=0) return;
        const steps = stepsStr.split(/[+\/,]/).map(function(s){ return s.trim(); }).filter(function(s){ return state.productionSteps.indexOf(s)!==-1; });
        let mat = matCode? materialById(matCode) : null;
        if(!mat && !matCode) mat = state.materials.find(function(m){ return m.name.indexOf(matName)!==-1 || matName.indexOf(m.name)!==-1; });
        if(mat){
          newFormulaDraft.lines.push({materialId:mat.id, qty:qty, steps:steps.length?steps:['ประกอบ']});
          added++;
        } else {
          let code = matCode || null;
          if(code && (materialById(code) || newFormulaDraft.lines.some(function(l){ return l.newMaterial && l.newMaterial.code===code; }))){
            code = null; // code already used elsewhere -- fall back to auto-assign instead of colliding
          }
          const similar = findSimilarMaterials(matName);
          newFormulaDraft.lines.push({
            materialId:null,
            newMaterial:{code:code, name:matName, unit:unit||'หน่วย', unitCost:priceVal, category:state.materialCategories[0]},
            qty:qty, steps:steps.length?steps:['ประกอบ'],
            possibleDup: similar.length? similar.map(function(m){ return m.id+' — '+m.name; }).join(', ') : null
          });
          added++; addedNew++;
          if(similar.length) addedDup++;
        }
      });
      refreshNfLines();
      let msg = added? 'นำเข้าวัตถุดิบจาก Excel แล้ว '+added+' รายการ' : 'ไม่พบข้อมูลที่นำเข้าได้ในไฟล์';
      if(addedNew) msg += ' (วัตถุดิบใหม่ที่ยังไม่มีในระบบ '+addedNew+' รายการ — จะสร้างเป็น "รหัสใหม่" เมื่อบันทึกสูตรการผลิต ยังไม่เข้าคลังวัตถุดิบหรือคลังสินค้าระหว่างทำจนกว่าจะเลือกปลายทางที่หน้าสูตรการผลิต)';
      if(addedDup) msg += ' ⚠ พบ '+addedDup+' รายการชื่อคล้ายของเดิม โปรดตรวจสอบในตารางก่อนบันทึก';
      toast(msg, added? (addedDup? 'critical':'good') : 'critical');
      document.getElementById('nfImportInput').value='';
    };
    reader.readAsArrayBuffer(file);
  });
  document.getElementById('nfSaveBtn').addEventListener('click', function(){
    nfReadFieldsIntoDraft();
    const d = newFormulaDraft;
    if(!d.code) return toast('กรุณาระบุรหัสสินค้า','critical');
    if(!d.editingPid && productById(d.code)) return toast('รหัสสินค้านี้มีอยู่แล้ว','critical');
    if(!d.name) return toast('กรุณาระบุรายการสินค้า','critical');
    // Materials can be left empty here — the product/formula shell saves first, and BOM lines
    // can be added later from "✎ แก้ไข" on the BOM page (no forced all-at-once entry).
    const newLines = d.lines.filter(function(l){ return !l.materialId && l.newMaterial; });
    for(let i=0;i<newLines.length;i++){
      const nm = newLines[i].newMaterial;
      if(nm.code && (materialById(nm.code) || productById(nm.code))) return toast('รหัส "'+nm.code+'" มีอยู่แล้วในระบบ (คลังวัตถุดิบหรือคลังสินค้าระหว่างทำ) กรุณาแก้ไขก่อนบันทึก','critical');
    }

    function finalizeSave(){
      const createdMaterials = [];
      newLines.forEach(function(l){
        const id = l.newMaterial.code || nextMaterialId();
        // New material codes are NOT auto-registered to any warehouse page — they're saved as
        // "pending" so the BOM line resolves (materialById works everywhere) but the material
        // stays hidden from the คลังวัตถุดิบ page until someone explicitly picks a destination
        // (+รหัสคลังวัตถุดิบ / +รหัสสินค้าระหว่างทำ) from the สูตรการผลิต page.
        const mat = { id:id, name:l.newMaterial.name, category:l.newMaterial.category||state.materialCategories[0], unit:l.newMaterial.unit||'หน่วย', unitCost:l.newMaterial.unitCost||0, stock:0, min:0, safety:0, supplier:'', pending:true };
        state.materials.push(mat);
        createdMaterials.push(mat);
        l.materialId = id; l.newMaterial = null;
      });
      if(d.editingPid){
        const existing = productById(d.editingPid);
        existing.category = d.category; existing.name = d.name; existing.active = d.active; existing.unit = d.unit;
        existing.markupPct = d.markupPct; existing.scrapPct = d.scrapPct; existing.laborByStep = d.laborByStep; existing.overheadPct = d.overheadPct; existing.lotSize = Math.max(1, d.lotSize||1);
        existing.bom = d.lines;
        saveState(); closeModal(); render();
        let editMsg = 'แก้ไขสูตรการผลิต '+existing.id+' เรียบร้อยแล้ว';
        if(createdMaterials.length) editMsg += ' — พบรหัสวัตถุดิบใหม่ '+createdMaterials.length+' รายการ ('+createdMaterials.map(function(m){return m.id;}).join(', ')+') ยังไม่ได้ลงทะเบียนคลัง ไปที่หน้าสูตรการผลิต (👁 ดูรายการวัตถุดิบ) เพื่อเลือกว่าจะให้เข้าคลังวัตถุดิบหรือคลังสินค้าระหว่างทำ';
        toast(editMsg,'good');
        return;
      }
      const cost = (function(){
        const lot = Math.max(1, d.lotSize||1);
        const matCostForLot = d.lines.reduce(function(s,l){ return s+l.qty*effectiveUnitCost(materialById(l.materialId)); },0);
        const afterScrap = (matCostForLot/lot)/(1-(d.scrapPct||0)/100);
        const laborSum = nfLaborTotal(d);
        const overheadAmt = (afterScrap+laborSum)*(d.overheadPct||0)/100;
        return afterScrap+laborSum+overheadAmt;
      })();
      state.products.push({
        id:d.code, name:d.name, category:d.category, active:d.active, unit:d.unit,
        price: Math.round(cost*(1+d.markupPct/100)*100)/100,
        markupPct:d.markupPct, scrapPct:d.scrapPct, laborByStep:d.laborByStep, overheadPct:d.overheadPct, lotSize:Math.max(1, d.lotSize||1),
        stock:0, bom:d.lines
      });
      saveState(); closeModal(); render();
      let msg = 'สร้างสูตรการผลิต '+d.code+' เรียบร้อยแล้ว';
      if(!d.lines.length) msg += ' — ยังไม่มีรายการวัตถุดิบ กด "✎ แก้ไข" ที่การ์ดสินค้านี้เพื่อเพิ่มวัตถุดิบภายหลังได้';
      if(createdMaterials.length) msg += ' — พบรหัสวัตถุดิบใหม่ '+createdMaterials.length+' รายการ ('+createdMaterials.map(function(m){return m.id;}).join(', ')+') ยังไม่ได้ลงทะเบียนคลัง ไปที่หน้าสูตรการผลิต (👁 ดูรายการวัตถุดิบ) เพื่อเลือกว่าจะให้เข้าคลังวัตถุดิบหรือคลังสินค้าระหว่างทำ';
      toast(msg,'good');
    }

    const dupWarnings = [];
    newLines.forEach(function(l){
      const similar = findSimilarMaterials(l.newMaterial.name);
      if(similar.length) dupWarnings.push({line:l, similar:similar});
    });
    if(dupWarnings.length){
      openModal('ตรวจพบวัตถุดิบใหม่ที่ชื่อคล้ายของเดิม ('+dupWarnings.length+' รายการ)',
        '<p class="helptext">กรุณาตรวจสอบก่อนบันทึก — อาจเป็นวัตถุดิบเดียวกับที่มีอยู่แล้วในระบบ ไม่ควรสร้างซ้ำ</p>'+
        dupWarnings.map(function(w){ return '<div style="margin-top:8px"><b>'+esc(w.line.newMaterial.name)+'</b><div class="helptext">คล้ายกับ: '+w.similar.map(function(m){ return esc(m.id)+' — '+esc(m.name); }).join(', ')+'</div></div>'; }).join('')+
        '<p class="helptext" style="margin-top:10px">กด "ดำเนินการต่อ" หากยืนยันว่าเป็นวัตถุดิบใหม่จริง ไม่ซ้ำกับของเดิม หรือ "ยกเลิก" เพื่อกลับไปแก้ไขรายการ</p>',
        '<button class="btn ghost" id="modalCancel">ยกเลิก กลับไปแก้ไข</button><button class="btn primary" id="confirmSaveDupBtn">ดำเนินการต่อ บันทึกสูตรการผลิต</button>'
      );
      document.getElementById('modalCancel').addEventListener('click', function(){ closeModal(); renderCreateFormulaModal(); });
      document.getElementById('confirmSaveDupBtn').addEventListener('click', finalizeSave);
      return;
    }
    finalizeSave();
  });
}
function openAddLineModal(pid, idx){
  const p = productById(pid);
  const existing = idx!==undefined? p.bom[idx] : null;
  const matOptions = materialOptionGroupsHtml(existing? existing.materialId : null);
  const lot = productLotSize(p);
  const qtyLabel = lot>1? ('จำนวนที่ใช้/Lot ('+fmtNum(lot)+' '+esc(p.unit)+')') : 'จำนวนที่ใช้ต่อ 1 หน่วยผลิต';
  const stepChipsHtml = state.productionSteps.map(function(s){
    const sel = existing && existing.steps && existing.steps.indexOf(s)!==-1;
    return '<button type="button" class="chip-btn'+(sel?' selected':'')+'" data-step="'+s+'">'+s+'</button>';
  }).join(' ');
  openModal((existing?'แก้ไข':'เพิ่ม')+'วัตถุดิบ — '+p.name,
    '<div class="field"><label>รหัสสินค้า (เลือกจากคลังวัตถุดิบ)</label><input type="text" id="lineMatSearch" placeholder="พิมพ์รหัสหรือชื่อวัตถุดิบเพื่อค้นหา..." style="margin-bottom:4px"/><select id="lineMat">'+matOptions+'</select></div>'+
    '<div class="field" style="margin-top:10px"><label>ชื่อวัตถุดิบ</label><input id="lineMatCode" type="text" readonly value="'+esc(existing? (materialById(existing.materialId)? materialById(existing.materialId).name : '') : '')+'" placeholder="—" style="background:var(--surface-2);color:var(--text-secondary)"/></div>'+
    (lot>1? '<p class="helptext" style="margin-top:6px">💡 สูตรนี้เป็นแบบ Lot — กรอกจำนวนที่ใช้ต่อ 1 Lot ('+fmtNum(lot)+' '+esc(p.unit)+')</p>' : '')+
    '<div style="margin-top:10px">'+field(qtyLabel,'lineQty','number',existing?existing.qty:1,'step="0.001"')+'</div>'+
    '<div class="field" style="margin-top:10px"><label>ขั้นตอนผลิตที่เกี่ยวข้อง (กดเลือกได้หลายรายการ)</label><div class="btn-row" id="stepChipRow">'+stepChipsHtml+'</div></div>',
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn primary" id="saveLineBtn">บันทึก</button>'
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  wireMaterialSearchFilter('lineMatSearch','lineMat');
  document.getElementById('lineMat').addEventListener('change', function(e){
    const mSel = materialById(e.target.value);
    document.getElementById('lineMatCode').value = mSel? mSel.name : '';
  });
  document.getElementById('stepChipRow').addEventListener('click', function(e){
    const btn = e.target.closest('[data-step]'); if(!btn) return; btn.classList.toggle('selected');
  });
  document.getElementById('saveLineBtn').addEventListener('click', function(){
    const matId = document.getElementById('lineMat').value;
    const qty = parseFloat(document.getElementById('lineQty').value)||0;
    const steps = Array.prototype.slice.call(document.querySelectorAll('#stepChipRow .chip-btn.selected')).map(function(b){ return b.dataset.step; });
    const line = { materialId:matId, qty:qty, steps:steps };
    if(existing) p.bom[idx]=line; else p.bom.push(line);
    saveState(); closeModal(); render(); toast('บันทึกรายการวัตถุดิบแล้ว','good');
  });
}

/* ======================= VIEW: PRODUCTION COST ======================= */
function costBreakdownHtml(p){
  const lot = productLotSize(p);
  const matCostForLot = p.bom.reduce(function(s,c){ return s+c.qty*effectiveUnitCost(materialById(c.materialId)); },0);
  const matCost = matCostForLot/lot;
  const afterScrap = matCost/(1-(p.scrapPct||0)/100);
  const m = marginInfo(p);
  const laborRawP = productLaborByStep(p);
  return '<div class="grid grid-2" style="gap:6px 24px">'+
    (lot>1? costLine('ต้นทุนวัตถุดิบรวม/Lot', fmtTHB(matCostForLot)) : '') +
    costLine('ต้นทุนวัตถุดิบ/หน่วย', fmtTHB(matCost)) +
    costLine('อัตราสูญเสีย (Scrap/Loss)', p.scrapPct+'%') +
    costLine('ต้นทุนวัตถุดิบหลังหักสูญเสีย', fmtTHB(afterScrap)) +
    state.productionSteps.filter(function(s){ return (laborRawP[s].hours||0)>0 || (laborRawP[s].rate||0)>0; }).map(function(s){
      const hr = laborRawP[s];
      return costLine('ค่าแรง — '+s+' ('+fmtHM(hr.hours)+' × '+fmtTHB(hr.rate)+'/ชม.'+(lot>1?'/Lot':'')+')', fmtTHB(hmToDecimalHours(hr.hours)*hr.rate));
    }).join('') +
    costLine('รวมระยะเวลาที่ใช้ผลิต/หน่วย (ทุกขั้นตอน)', fmtDecimalHM(productionTimeTotalHours(p))) +
    costLine('ต้นทุนค่าแรง/หน่วย', fmtTHB(laborTotal(p))) +
    costLine('ค่าโสหุ้ยการผลิต (Overhead '+fmtNum(productOverheadPct(p),1)+'%)', fmtTHB(overheadAmount(p))) +
    '</div><div class="divider"></div>' + costLine('ต้นทุนการผลิตจริง/หน่วย', fmtTHB(m.cost), true);
}
function renderCost(){
  const wrap = document.createElement('div');
  const editable = canEdit('bom');
  const catFiltered = state.products.filter(function(p){ return !p.wipItem && p.active!==false && (!ui.costCatFilter || p.category===ui.costCatFilter); });
  const card = el('<div class="card"></div>');
  card.appendChild(el('<div class="card-head"><div><h2>ตารางต้นทุน/หน่วย</h2></div>'+
    '<div class="field" style="min-width:220px"><label>หมวดหมู่สินค้า</label><select id="costCatFilter"><option value="">— ทั้งหมด —</option>'+
      state.categories.map(function(c){ return '<option value="'+esc(c)+'"'+(ui.costCatFilter===c?' selected':'')+'>'+esc(c)+'</option>'; }).join('')+
    '</select></div>'+
  '</div>'));
  const tw = document.createElement('div'); tw.className='table-wrap';
  let rows='';
  catFiltered.forEach(function(p, i){
    const m = marginInfo(p);
    const marginClass = m.pct>30?'good':m.pct>15?'warning':'critical';
    const expanded = !!ui.costExpanded[p.id];
    rows += '<tr><td class="num mono">'+(i+1)+'</td><td class="mono">'+p.id+'</td><td>'+esc(p.name)+'<div class="helptext">'+esc(p.category||'')+'</div></td>'+
      '<td class="num mono">'+fmtTHB(m.cost)+'</td>'+
      '<td class="num">'+(editable? '<input type="number" step="0.01" class="price-input" data-pid="'+p.id+'" value="'+p.price+'" style="width:120px;text-align:right;padding:6px 8px;border-radius:7px;border:1px solid var(--border-strong);background:var(--surface)"/>' : fmtTHB(p.price))+'</td>'+
      '<td class="num mono" style="font-weight:700;color:'+(m.profit>=0?'var(--good)':'var(--critical)')+'">'+fmtTHB(m.profit)+'</td>'+
      '<td><span class="pill '+marginClass+'"><span class="dot"></span>'+fmtNum(m.pct,1)+'%</span></td>'+
      '<td><button type="button" class="btn sm" data-act="toggle-cost-detail" data-pid="'+p.id+'">'+(expanded?'▾ ซ่อน':'▸ รายละเอียด')+'</button></td></tr>';
    if(expanded){
      rows += '<tr><td></td><td colspan="6" style="padding:10px 12px;background:var(--surface-2);border-radius:8px">'+costBreakdownHtml(p)+'</td></tr>';
    }
  });
  if(!rows) rows = '<tr><td colspan="8" class="helptext" style="padding:16px">ยังไม่มีสูตรการผลิตที่ Active — ไปที่หน้า "สูตรการผลิต (BOM)" เพื่อสร้างหรือเปิดใช้งานสูตร</td></tr>';
  tw.innerHTML = '<table><thead><tr><th class="th-num">ลำดับ</th><th>รหัสสินค้า</th><th>ชื่อสินค้า</th><th class="th-num">ต้นทุนรวม/หน่วย</th><th class="th-num">ราคาขาย/หน่วย</th><th class="th-num">กำไร/หน่วย</th><th class="th-center">Margin</th><th></th></tr></thead><tbody>'+rows+'</tbody></table>';
  card.appendChild(tw);
  if(!editable) card.appendChild(el('<div class="empty-locked">🔒 บทบาทปัจจุบันดูข้อมูลได้อย่างเดียว — สลับเป็น "ผู้จัดการโรงงาน" เพื่อแก้ไขราคาขาย</div>'));
  wrap.appendChild(card);

  wrap.addEventListener('click', function(e){
    const toggleBtn = e.target.closest('[data-act="toggle-cost-detail"]');
    if(toggleBtn){
      const pid = toggleBtn.dataset.pid;
      ui.costExpanded[pid] = !ui.costExpanded[pid];
      render();
    }
  });
  wrap.addEventListener('change', function(e){
    if(e.target.classList.contains('price-input')){
      const p = productById(e.target.dataset.pid);
      const val = parseFloat(e.target.value);
      if(isNaN(val) || val<0){ toast('กรุณาระบุราคาที่ถูกต้อง','critical'); render(); return; }
      p.price = val;
      saveState(); render(); toast('อัปเดตราคาขาย '+p.name+' แล้ว','good');
      return;
    }
    if(e.target.id==='costCatFilter'){
      ui.costCatFilter = e.target.value;
      render();
    }
  });
  return wrap;
}

/* ======================= VIEW: MRP ======================= */
// lotNo/salesOrderNo/deliveryDate deliberately start BLANK (not auto-generated) — the user fills these
// in themselves; only a shortfall at save-time (see "+ เพิ่มแผนการผลิต") falls back to an auto lot no.
let mrpSel = { productId: state.products[0] ? state.products[0].id : null, targetQty: 20, lotNo: '', salesOrderNo: '', deliveryDate: '' }; // Round K: 20 is now the standard default target qty
function ensureMrpSelValid(){
  if(!state.products.find(function(p){ return p.id===mrpSel.productId; })){
    mrpSel.productId = state.products.length? state.products[0].id : null;
  }
}
/* ---- แผนผลิต (multi-SKU production plan): a plan bundles several Product SKU × qty lines under
   ONE plan number, computes the COMBINED material requirement across all its lines at once (so a
   material shared by two products in the plan is only counted/requested once), and can be saved as
   a standalone document — saving does NOT itself create work orders or purchase requests; those
   stay separate explicit actions from the plan editor, same as the single-SKU quick calculator. ---- */
let mrpPlanDraft = null; // { id, lines:[{productId,targetQty,lotNo}] } — the plan currently being built/edited, or null
function newProductionPlanId(){ return 'PLAN-'+TODAY.slice(0,4)+'-'+String(state.nextPlanSeq++).padStart(4,'0'); }
function startNewProductionPlan(){
  mrpPlanDraft = { id: newProductionPlanId(), lines: [] };
  saveState(); // persists the reserved plan number counter even if the draft is abandoned unsaved
}
function findSavedPlan(id){ return state.productionPlans.find(function(pl){ return pl.id===id; }); }
function planIsDirty(){
  if(!mrpPlanDraft) return false;
  const saved = findSavedPlan(mrpPlanDraft.id);
  if(!saved) return mrpPlanDraft.lines.length>0;
  return JSON.stringify(saved.lines)!==JSON.stringify(mrpPlanDraft.lines);
}
function saveProductionPlan(){
  if(!mrpPlanDraft || !mrpPlanDraft.lines.length) return null;
  const existing = findSavedPlan(mrpPlanDraft.id);
  const record = { id: mrpPlanDraft.id, lines: mrpPlanDraft.lines.map(function(l){ return {productId:l.productId, targetQty:l.targetQty, lotNo:l.lotNo, salesOrderNo:l.salesOrderNo||'', deliveryDate:l.deliveryDate||''}; }), createdDate: existing? existing.createdDate : TODAY, savedAt: TODAY };
  if(existing){ const idx = state.productionPlans.indexOf(existing); state.productionPlans[idx] = record; }
  else state.productionPlans.push(record);
  saveState();
  return record;
}
function loadProductionPlan(id){
  const pl = findSavedPlan(id);
  if(!pl) return;
  mrpPlanDraft = { id: pl.id, lines: pl.lines.map(function(l){ return {productId:l.productId, targetQty:l.targetQty, lotNo:l.lotNo, salesOrderNo:l.salesOrderNo||'', deliveryDate:l.deliveryDate||''}; }) };
}
// Sums each line's own BOM requirement (by material) across every line in the plan FIRST, then nets
// the COMBINED total against committed/pending supply once — a material shared by two different
// product lines in the same plan is requested only once, correctly combined (not double-counted).
function computePlanMaterialNeeds(lines){
  const neededByMat = {};
  (lines||[]).forEach(function(ln){
    const p = productById(ln.productId);
    if(!p || !Array.isArray(p.bom)) return;
    p.bom.forEach(function(c){
      const mat = materialById(c.materialId);
      if(!mat) return;
      neededByMat[mat.id] = (neededByMat[mat.id]||0) + bomLineRequirement(p, c, ln.targetQty||0);
    });
  });
  return Object.keys(neededByMat).map(function(matId){
    const mat = materialById(matId);
    const required = neededByMat[matId];
    const reserved = committedDemandForMaterial(matId);
    const incoming = pendingSupplyForMaterial(matId);
    const availableForNewPlan = Math.max(0, (mat.stock||0)-reserved+incoming);
    const shortage = Math.max(0, required-availableForNewPlan);
    // Round K: suggest exactly the shortage — no extra safety-stock padding (e.g. stock=0, need=5 → suggest 5).
    const suggestPO = shortage>0? Math.ceil(shortage) : 0;
    return { mat:mat, required:required, shortage:shortage, suggestPO:suggestPO, reserved:reserved, incoming:incoming, availableForNewPlan:availableForNewPlan };
  }).sort(function(a,b){ return a.mat.id<b.mat.id? -1 : (a.mat.id>b.mat.id? 1 : 0); });
}
function planEstCost(lines){
  return (lines||[]).reduce(function(s, ln){ const p=productById(ln.productId); return p? s+marginInfo(p).cost*(ln.targetQty||0) : s; }, 0);
}
// แท็บ "แผนผลิต" is now a pure browse/history view — building & saving a plan's lines happens on
// the "คำนวณด่วน (1 รายการ)" tab itself (เลขที่แผนผลิต field + "+ เพิ่มแผนการผลิต" button there, which
// auto-saves on every add), so this tab shows ONLY the list of plans saved so far.
// One row per PLAN LINE (not per plan) — a saved plan can bundle several Product SKU × qty × lot
// lines, each with its own Lot No./delivery date, so this table flattens every line from every
// saved plan into one list; "สถานะวัตถุดิบ" is computed per-line (same single-SKU logic the
// "คำนวณด่วน" tab itself uses), not the plan's combined multi-line total.
function renderMrpPlanTab(){
  const wrap = document.createElement('div');
  const listCard = el('<div class="card"></div>');
  listCard.appendChild(el('<div class="card-head"><div><h2>แผนผลิตที่บันทึกไว้</h2></div></div>'));
  const ltw = document.createElement('div'); ltw.className='table-wrap';
  let planRows='';
  let seq=0;
  state.productionPlans.slice().reverse().forEach(function(pl){
    pl.lines.forEach(function(ln){
      seq++;
      const p = productById(ln.productId);
      const shortCount = p? computeMrpRows(ln.productId, ln.targetQty).filter(function(r){ return r.shortage>0; }).length : 0;
      planRows += '<tr><td class="num mono">'+seq+'</td>'+
        '<td><button type="button" class="btn-link mono" data-act="load-plan" data-id="'+pl.id+'" style="background:none;border:none;padding:0;color:var(--accent);font-weight:700;cursor:pointer;text-decoration:underline">'+pl.id+'</button></td>'+
        '<td class="mono">'+esc(ln.lotNo)+'</td>'+
        '<td class="mono">'+esc(ln.productId)+'</td>'+
        '<td>'+(p? esc(p.name) : '<span class="helptext">— ไม่พบสินค้า —</span>')+'</td>'+
        '<td class="num mono">'+fmtNum(ln.targetQty)+(p?' '+esc(p.unit):'')+'</td>'+
        '<td class="mono">'+fmtDateThai(pl.createdDate)+'</td>'+
        '<td class="mono">'+(ln.deliveryDate? fmtDateThai(ln.deliveryDate) : '—')+'</td>'+
        '<td>'+(!p? '<span class="pill neutral"><span class="dot"></span>—</span>' : shortCount>0? '<span class="pill critical"><span class="dot"></span>ขาด '+shortCount+' รายการ</span>' : '<span class="pill good"><span class="dot"></span>เพียงพอ</span>')+'</td>'+
        '</tr>';
    });
  });
  if(!planRows) planRows = '<tr><td colspan="9" class="helptext" style="padding:16px">ยังไม่มีแผนผลิตที่บันทึกไว้ — เพิ่มรายการที่แท็บ "คำนวณด่วน (1 รายการ)" แล้วกด "+ เพิ่มแผนการผลิต"</td></tr>';
  ltw.innerHTML = '<table><thead><tr><th class="th-num">ลำดับ</th><th>เลขที่แผนผลิต</th><th>Lot No.</th><th>Product SKU</th><th>รายการสินค้า</th><th class="th-num">จำนวนเป้าหมาย</th><th>วันที่สร้าง</th><th>วันที่ส่งมอบ</th><th>สถานะวัตถุดิบ</th></tr></thead><tbody>'+planRows+'</tbody></table>';
  listCard.appendChild(ltw);
  wrap.appendChild(listCard);

  return wrap;
}
function renderMRP(){
  ensureMrpSelValid();
  const wrap = document.createElement('div');
  const tabs = el('<div class="tabs-row"><button class="tab-btn'+(ui.mrpTab!=='plans'?' active':'')+'" data-mrptab="quick">คำนวณด่วน (1 รายการ)</button><button class="tab-btn'+(ui.mrpTab==='plans'?' active':'')+'" data-mrptab="plans">แผนผลิต</button></div>');
  wrap.appendChild(tabs);
  if(ui.mrpTab==='plans'){
    wrap.appendChild(renderMrpPlanTab());
    wrap.addEventListener('click', function(e){
      const tabBtn = e.target.closest('[data-mrptab]');
      if(tabBtn){ ui.mrpTab = tabBtn.dataset.mrptab; render(); return; }
      // Reopening a saved plan now always hands off to the "คำนวณด่วน" tab — that's the only place
      // plan lines get added/edited (see the quick-calc tab branch below); this tab is list-only.
      const loadBtn = e.target.closest('[data-act="load-plan"]');
      if(loadBtn){ loadProductionPlan(loadBtn.dataset.id); ui.mrpTab = 'quick'; render(); return; }
    });
    return wrap;
  }
  const card = el('<div class="card"></div>');
  card.appendChild(el('<div class="card-head"><div><h2>คำนวณความต้องการวัตถุดิบ</h2></div>'+
    (canEdit('mrp')? '<button class="btn sm" id="newPlanFromQuickBtn" title="เริ่มแผนผลิตใหม่ (รวมหลายรหัสสินค้า)">+ แผนผลิตใหม่</button>' : '')+
  '</div>'));
  const fg = el('<div class="form-grid" style="align-items:end"></div>');
  fg.appendChild(el('<div class="field"><label>เลขที่แผนผลิต</label><input id="mrpPlanIdField" type="text" class="mono" value="'+(mrpPlanDraft?esc(mrpPlanDraft.id):'')+'" placeholder="ยังไม่มีแผนที่กำลังทำ" readonly style="background:var(--surface-2);font-weight:700"/></div>'));
  const sel = el('<div class="field"><label>Product SKU</label><select id="mrpProduct"></select></div>');
  const selEl = sel.querySelector('select');
  state.products.forEach(function(p){ selEl.appendChild(el('<option value="'+p.id+'"'+(p.id===mrpSel.productId?' selected':'')+'>'+p.id+' — '+p.name+'</option>')); });
  fg.appendChild(sel);
  fg.appendChild(el('<div class="field"><label>จำนวนเป้าหมาย</label><input id="mrpQty" type="number" min="1" value="'+mrpSel.targetQty+'"/></div>'));
  fg.appendChild(el('<div class="field"><label>Lot No.</label><input id="mrpLot" type="text" placeholder="ระบุ Lot No." value="'+esc(mrpSel.lotNo)+'"/></div>'));
  fg.appendChild(el('<div class="field"><label>เลขที่ใบสั่งขาย</label><input id="mrpSalesOrder" type="text" placeholder="ระบุเลขที่ใบสั่งขาย (ถ้ามี)" value="'+esc(mrpSel.salesOrderNo)+'"/></div>'));
  fg.appendChild(el('<div class="field"><label>วันที่ส่งมอบ</label><input id="mrpDeliveryDate" type="date" value="'+esc(mrpSel.deliveryDate)+'"/></div>'));
  fg.appendChild(el('<div class="field"><button class="btn primary" id="mrpRun" style="width:100%">คำนวณ</button></div>'));
  if(canEdit('mrp')) fg.appendChild(el('<div class="field"><button class="btn" data-act="add-to-plan" style="width:100%">+ เพิ่มแผนการผลิต</button></div>'));
  if(canEdit('mrp')||ui.role==='manager') fg.appendChild(el('<div class="field"><button class="btn primary" data-act="to-wo" style="width:100%">🏭 สร้างใบสั่งผลิต</button></div>'));
  card.appendChild(fg);
  wrap.appendChild(card);

  const resultHost = el('<div id="mrpResult"></div>');
  wrap.appendChild(resultHost);
  renderMrpResult(resultHost);

  wrap.addEventListener('click', function(e){
    const tabBtn0 = e.target.closest('[data-mrptab]');
    if(tabBtn0){ ui.mrpTab = tabBtn0.dataset.mrptab; render(); return; }
    if(e.target.id==='newPlanFromQuickBtn'){
      startNewProductionPlan();
      render();
      toast('เริ่มแผนผลิตใหม่ '+mrpPlanDraft.id+' แล้ว — คำนวณแล้วกด "+ เพิ่มแผนการผลิต" เพื่อเพิ่มรายการเข้าแผนนี้','good');
      return;
    }
    if(e.target.id==='mrpRun'){
      mrpSel.productId = document.getElementById('mrpProduct').value;
      mrpSel.targetQty = parseFloat(document.getElementById('mrpQty').value)||0;
      mrpSel.lotNo = document.getElementById('mrpLot').value||'';
      mrpSel.salesOrderNo = document.getElementById('mrpSalesOrder').value||'';
      mrpSel.deliveryDate = document.getElementById('mrpDeliveryDate').value||'';
      renderMrpResult(resultHost);
      updateMrpTotalCostBox();
    }
    const addToPlanBtn = e.target.closest('[data-act="add-to-plan"]');
    if(addToPlanBtn){
      // Sync mrpSel from the current form fields first — this button now sits right in the
      // calc form itself (not only after "คำนวณ" runs), so it must reflect whatever is currently
      // selected even if the user never clicked "คำนวณ" first.
      mrpSel.productId = document.getElementById('mrpProduct').value;
      mrpSel.targetQty = parseFloat(document.getElementById('mrpQty').value)||0;
      mrpSel.lotNo = document.getElementById('mrpLot').value||'';
      mrpSel.salesOrderNo = document.getElementById('mrpSalesOrder').value||'';
      mrpSel.deliveryDate = document.getElementById('mrpDeliveryDate').value||'';
      if(!mrpSel.productId || !(mrpSel.targetQty>0)) return toast('กรุณาเลือก Product SKU และระบุจำนวนเป้าหมายมากกว่า 0','critical');
      if(!mrpPlanDraft) startNewProductionPlan();
      mrpPlanDraft.lines.push({productId:mrpSel.productId, targetQty:mrpSel.targetQty, lotNo:mrpSel.lotNo||('LOT-'+mrpPlanDraft.id+'-'+(mrpPlanDraft.lines.length+1)), salesOrderNo:mrpSel.salesOrderNo, deliveryDate:mrpSel.deliveryDate});
      const rec = saveProductionPlan();
      const planId = rec? rec.id : mrpPlanDraft.id;
      render();
      toast('เพิ่ม '+mrpSel.productId+' เข้าแผนผลิต '+planId+' และบันทึกแผนแล้ว — ดูรายการทั้งหมดได้ที่แท็บ "แผนผลิต"','good');
      return;
    }
    const buyBtn = e.target.closest('[data-act="confirm-purchase"]');
    if(buyBtn){
      if(!canEdit('pr')) return toast('บทบาทปัจจุบันไม่มีสิทธิ์ขอซื้อ','critical');
      // r.shortage already nets out anything currently pending/approved as incoming supply
      // (see pendingSupplyForMaterial), so every row here is a REAL shortfall that still needs to
      // be requested — even for a material that already has an earlier PR against it (e.g. planning
      // production again at a larger quantity than last time). Don't skip those; request them again.
      const allShortage = computeMrpRows(mrpSel.productId, mrpSel.targetQty).filter(function(r){ return r.shortage>0; });
      if(!allShortage.length) return toast('วัตถุดิบเพียงพอ ไม่มีรายการที่ต้องขอซื้อ','good');
      allShortage.forEach(function(r){ addToPrDraft(r.mat.id, r.suggestPO); });
      saveState(); ui.view='pr'; ui.prTab='draft'; render();
      const alreadyPartial = allShortage.filter(function(r){ return materialHasPendingPr(r.mat.id); }).length;
      toast('เพิ่มวัตถุดิบ '+allShortage.length+' รายการเข้ารายการรอออกใบขอซื้อแล้ว'+(alreadyPartial? ' ('+alreadyPartial+' รายการมีคำขอซื้อเดิมอยู่แล้ว แต่ยังขาดเพิ่ม จึงขอซื้อเพิ่มให้)':''),'good');
      return;
    }
    const woBtn = e.target.closest('[data-act="to-wo"]');
    if(woBtn){
      if(!canEdit('wo') && !canEdit('mrp')) { /* manager only reachable anyway */ }
      // WO due date auto-pulls from the delivery date recorded on this plan line, if one was
      // entered — falls back to TODAY when the user left "วันที่ส่งมอบ" blank.
      const result = createWorkOrder({productId:mrpSel.productId, targetQty:mrpSel.targetQty, lotNo:mrpSel.lotNo, due:mrpSel.deliveryDate||TODAY});
      saveState(); ui.view='wo'; render();
      toast(result.adjusted? 'สร้างใบสั่งผลิต '+result.wo.id+' เรียบร้อยแล้ว — ปัดจำนวนจาก '+fmtNum(result.requestedQty)+' เป็น '+fmtNum(result.wo.targetQty)+' ให้ลงตัวกับขนาด Lot ของสูตรนี้' : 'สร้างใบสั่งผลิต '+result.wo.id+' เรียบร้อยแล้ว','good');
    }
  });
  return wrap;
}
function committedDemandForMaterial(materialId){
  // Materials already required by OTHER open work orders that have not yet had stock withdrawn (w.started===false).
  // These are "reserved" against current stock even though they haven't been deducted yet.
  return state.workOrders.filter(function(w){ return !w.started && w.status!=='เสร็จสิ้น'; }).reduce(function(sum, w){
    const wp = productById(w.productId);
    if(!wp || !Array.isArray(wp.bom)) return sum;
    const line = wp.bom.find(function(c){ return c.materialId===materialId; });
    if(!line) return sum;
    return sum + bomLineRequirement(wp, line, w.targetQty);
  }, 0);
}
function pendingSupplyForMaterial(materialId){
  // Quantities already requested (draft cart + non-rejected PRs) count as incoming supply for planning purposes.
  const inDraft = ui.prDraft.filter(function(d){ return d.materialId===materialId; }).reduce(function(s,d){ return s+(d.qty||0); },0);
  const inPr = state.purchaseRequests.filter(function(r){ return r.status==='รออนุมัติ'||r.status==='อนุมัติแล้ว'; }).reduce(function(sum, r){
    const it = r.items.find(function(x){ return x.materialId===materialId; });
    return sum + (it? (it.qty||0) : 0);
  }, 0);
  // ใบขอซื้อที่กลายเป็นใบสั่งซื้อใน ECOUNT แล้วนับจากใบสั่งซื้อแทน
  const covered = Object.keys(hubOrders().covered).reduce(function(s, k){
    const pr = k.slice(0,-materialId.length-1);
    return k===pr+'|'+materialId && state.purchaseRequests.some(function(r){ return r.id===pr && r.status==='อนุมัติแล้ว'; })? s+hubOrders().covered[k] : s;
  }, 0);
  return inDraft+Math.max(0, inPr-covered)+hubIncoming(materialId);
}
function computeMrpRows(productId, qty){
  const p = productById(productId);
  if(!p || !Array.isArray(p.bom)) return [];
  return p.bom.filter(function(c){ return materialById(c.materialId); }).map(function(c){
    const mat = materialById(c.materialId);
    const required = bomLineRequirement(p, c, qty);
    const reserved = committedDemandForMaterial(mat.id);
    const incoming = pendingSupplyForMaterial(mat.id);
    const availableForNewPlan = Math.max(0, (mat.stock||0)-reserved+incoming);
    const shortage = Math.max(0, required-availableForNewPlan);
    // Round K: suggest exactly the shortage — no extra safety-stock padding (e.g. stock=0, need=5 → suggest 5).
    const suggestPO = shortage>0? Math.ceil(shortage) : 0;
    return { mat:mat, required:required, shortage:shortage, suggestPO:suggestPO, reserved:reserved, incoming:incoming, availableForNewPlan:availableForNewPlan };
  });
}
function mrpTotalCostText(){
  const p = productById(mrpSel.productId);
  if(!p) return '-';
  const m = marginInfo(p);
  return fmtTHB(m.cost*mrpSel.targetQty)+' ('+fmtNum(mrpSel.targetQty)+' '+p.unit+')';
}
function updateMrpTotalCostBox(){
  const box = document.getElementById('mrpTotalCost');
  if(box) box.textContent = mrpTotalCostText();
}
function renderMrpResult(host){
  host.innerHTML='';
  const p = productById(mrpSel.productId);
  const qty = mrpSel.targetQty;
  const rows = computeMrpRows(mrpSel.productId, qty);
  const anyShortage = rows.some(function(r){ return r.shortage>0; });

  const card = el('<div class="card"></div>');
  const headEl = el('<div class="card-head"><div><h2>รายการวัตถุดิบที่ต้องใช้</h2></div></div>');
  // Round K: the shortage/OK pill AND the "ขอซื้อวัตถุดิบที่ขาด" button now both live in the top-right
  // of this card-head (button stacked under the pill) — instead of the button sitting below the whole
  // table. Still conditional: the button only renders when there's an actual shortage to buy for.
  const headRight = document.createElement('div');
  headRight.style.cssText='display:flex;flex-direction:column;align-items:flex-end;gap:8px';
  headRight.innerHTML = anyShortage? '<span class="pill critical"><span class="dot"></span>วัตถุดิบขาด '+rows.filter(function(r){return r.shortage>0;}).length+' รายการ</span>' : '<span class="pill good"><span class="dot"></span>วัตถุดิบเพียงพอ</span>';
  if(anyShortage && canEdit('pr')){
    headRight.appendChild(el('<button class="btn primary" data-act="confirm-purchase">🧾 ขอซื้อวัตถุดิบที่ขาด</button>'));
  }
  headEl.appendChild(headRight);
  card.appendChild(headEl);
  const tw = document.createElement('div'); tw.className='table-wrap';
  let body='';
  rows.forEach(function(r, i){
    const ordered = r.shortage>0 && materialHasPendingPr(r.mat.id); // has an earlier PR too, but this plan needs even more
    const noteParts=[];
    if(r.reserved>0) noteParts.push('จองไว้ WO อื่น -'+fmtNum(r.reserved));
    if(r.incoming>0) noteParts.push('ที่สั่งซื้อไปแล้ว +'+fmtNum(r.incoming));
    const noteHtml = (noteParts.length? '<div class="helptext" style="font-size:10.5px;margin-top:2px">'+noteParts.join(' • ')+'</div>' : '')+hubOrderHtml(r.mat.id, r.shortage<=0);
    body += '<tr><td class="num mono">'+(i+1)+'</td><td class="mono">'+esc(r.mat.id)+'</td><td>'+esc(r.mat.name)+'</td><td class="num mono">'+fmtNum(r.required)+' '+r.mat.unit+'</td>'+
      '<td class="num mono">'+fmtNum(r.availableForNewPlan)+' '+r.mat.unit+noteHtml+'</td>'+
      '<td class="num mono">'+(r.shortage>0? '<span style="color:var(--critical);font-weight:700">'+fmtNum(r.shortage)+'</span>' : '—')+'</td>'+
      '<td class="num mono">'+(r.suggestPO>0? fmtNum(r.suggestPO,0)+' '+r.mat.unit : '—')+
        (ordered? ' <span title="มีคำขอซื้อเดิมอยู่แล้ว แต่แผนนี้ต้องใช้เพิ่ม — กดขอซื้อเพิ่มได้" style="cursor:help">⚠</span>' : '')+
      '</td></tr>';
  });
  tw.innerHTML = '<table><thead><tr><th class="th-num">ลำดับ</th><th>รหัสวัตถุดิบ</th><th>วัตถุดิบ</th><th class="th-num">ต้องใช้</th><th class="th-num">คงเหลือใช้ได้จริง</th><th class="th-num">ส่วนขาด</th><th class="th-num">แนะนำเติมสต็อก</th></tr></thead><tbody>'+body+'</tbody></table>';
  card.appendChild(tw);
  host.appendChild(card);
}

/* ======================= VIEW: PURCHASE REQUESTS ======================= */
function prSummaryHtml(pr){
  const first = pr.items[0]; const mat = materialById(first.materialId);
  let txt = esc(mat.name)+' <span class="num mono">× '+fmtNum(first.qty)+' '+mat.unit+'</span>';
  if(pr.items.length>1) txt += '<div class="helptext">และอีก '+(pr.items.length-1)+' รายการ</div>';
  return txt;
}
function renderPrDetail(pr){
  const wrap = document.createElement('div');
  const editable = canEdit('pr');
  wrap.appendChild(el('<button class="btn ghost sm" id="prBackBtn">← กลับไปที่รายการใบขอซื้อ</button>'));

  const statusPill = pr.status==='อนุมัติแล้ว'?'good':pr.status==='รออนุมัติ'?'warning':pr.status==='ปฏิเสธ'?'critical':'neutral';
  const card = el('<div class="card" style="margin-top:12px"></div>');
  card.appendChild(el('<div class="card-head"><div><h2>Preview ใบขอซื้อ '+esc(pr.id)+'</h2><p>'+pr.items.length+' รายการ</p></div>'+
    '<span class="pill '+statusPill+'"><span class="dot"></span>'+esc(pr.status)+'</span></div>'));
  const infoGrid = el('<div class="grid grid-2" style="margin-bottom:14px"></div>');
  infoGrid.innerHTML = costLine('เลขที่ PR', esc(pr.id)) + costLine('สถานะ', esc(pr.status)) +
    costLine('วันที่ขอซื้อ', fmtDateThai(pr.requestedDate)) + costLine('วันที่ต้องการ', pr.neededDate? fmtDateThai(pr.neededDate) : '-') +
    costLine('วันที่อนุมัติ', pr.approvedDate? fmtDateThai(pr.approvedDate) : '-');
  card.appendChild(infoGrid);

  const tw = document.createElement('div'); tw.className='table-wrap';
  let rows='';
  pr.items.forEach(function(it, i){
    const mat = materialById(it.materialId);
    rows += '<tr><td class="num mono">'+(i+1)+'</td><td class="mono">'+mat.id+'</td><td>'+esc(mat.name)+'</td>'+
      '<td class="num mono">'+fmtNum(mat.min)+'</td><td class="num mono">'+fmtNum(mat.stock)+' '+mat.unit+'</td>'+
      '<td class="num mono">'+fmtNum(it.qty)+' '+mat.unit+'</td><td>'+esc(mat.category||'-')+'</td></tr>';
  });
  tw.innerHTML = '<table><thead><tr><th class="th-num">ลำดับ</th><th>รหัส</th><th>รายการ</th><th class="th-num">Min Stock</th><th class="th-num">สต็อกคงเหลือ</th><th class="th-num">จำนวนที่ขอซื้อ</th><th>หมวดหมู่</th></tr></thead><tbody>'+rows+'</tbody></table>';
  card.appendChild(tw);

  const canAct = editable && pr.status==='รออนุมัติ';
  card.appendChild(el('<div class="btn-row" style="margin-top:16px">'+
    '<button class="btn" id="printDetailBtn">🖨 พิมพ์ใบขอซื้อ</button>'+
    (canAct? '<button class="btn danger" id="rejectDetailBtn">ปฏิเสธ</button><button class="btn primary" id="approveDetailBtn">✓ อนุมัติ</button>' : '')+
  '</div>'));
  wrap.appendChild(card);

  wrap.addEventListener('click', function(e){
    if(e.target.id==='prBackBtn'){ ui.prDetailId=null; render(); return; }
    if(e.target.id==='printDetailBtn'){ printPurchaseRequest(pr); return; }
    if(e.target.id==='approveDetailBtn'){ pr.status='อนุมัติแล้ว'; pr.approvedDate=TODAY; saveState(); render(); toast('อนุมัติใบขอซื้อ '+pr.id+' แล้ว','good'); return; }
    if(e.target.id==='rejectDetailBtn'){ pr.status='ปฏิเสธ'; delete ui.prSelected[pr.id]; saveState(); render(); toast('ปฏิเสธใบขอซื้อ '+pr.id+' แล้ว','good'); return; }
  });
  return wrap;
}
function printPurchaseRequest(pr){
  let itemRows='';
  pr.items.forEach(function(it, i){
    const mat = materialById(it.materialId);
    itemRows += '<tr><td>'+(i+1)+'</td><td>'+esc(mat.id)+'</td><td>'+esc(mat.name)+'</td><td>'+esc(mat.category||'-')+'</td><td class="num mono">'+fmtNum(it.qty)+' '+mat.unit+'</td></tr>';
  });
  const html =
    '<div class="print-header"><div><h2>ใบขอซื้อ (Purchase Request)</h2><div>RST ASIA — Smart MRP &amp; BOM สูตรการผลิต</div></div>'+
    '<div style="text-align:right"><div class="mono" style="font-size:16px;font-weight:700">'+pr.id+'</div><div>สถานะ: '+esc(pr.status)+'</div><div>วันที่พิมพ์: '+fmtDateThai(TODAY)+'</div></div></div>'+
    '<table class="print-table"><tr><th style="width:25%">วันที่ขอซื้อ</th><td>'+fmtDateThai(pr.requestedDate)+'</td><th style="width:20%">วันที่อนุมัติ</th><td>'+(pr.approvedDate?fmtDateThai(pr.approvedDate):'-')+'</td></tr></table>'+
    '<h4 style="margin:14px 0 4px">รายการวัตถุดิบที่ขอซื้อ</h4>'+
    '<table class="print-table"><thead><tr><th>ลำดับ</th><th>รหัส</th><th>รายการ</th><th>หมวดหมู่</th><th>จำนวน</th></tr></thead><tbody>'+itemRows+'</tbody></table>'+
    '<div class="sign-row">'+
    '<div class="sign-box">ลงชื่อผู้ขอซื้อ<br>วันที่ ______ / ______ / ______</div>'+
    '<div class="sign-box">ลงชื่อผู้อนุมัติ<br>วันที่ ______ / ______ / ______</div></div>';
  document.getElementById('print-area').innerHTML = html;
  window.print();
}
// Per-PR Excel download — real .xlsx (SheetJS), same writeFile pattern as the BOM/purchase-history
// template downloads, replacing the removed bulk "+ บันทึก PR เข้า Ecount" action.
// Round J: reshaped to match Template_PR.xlsx's own 23-column "1_สร้างใบขอซื้อ" layout exactly —
// same headers/row-shape as ecountPrRows() already builds for the ECOUNT import file at issue-time,
// so both exports (issue-time and this per-row list-tab download) stay identical to one template.
function exportPrExcel(pr){
  if(!xlsxReady()) return;
  const rows = ecountPrRows(pr, pr.ecountMeta||{});
  const ws = XLSX.utils.aoa_to_sheet([ECOUNT_PR_HEADERS].concat(rows));
  ws['!cols'] = ECOUNT_PR_HEADERS.map(function(){ return {wch:16}; });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, pr.id.slice(0,31));
  XLSX.writeFile(wb, pr.id+'.xlsx');
}
function renderPR(){
  if(ui.prDetailId){
    const detailPr = prById(ui.prDetailId);
    if(detailPr) return renderPrDetail(detailPr);
    ui.prDetailId = null;
  }
  const wrap = document.createElement('div');
  const editable = canEdit('pr');

  const prTabs = el('<div class="tabs-row">'+
    '<button class="tab-btn'+(ui.prTab==='draft'?' active':'')+'" data-prtab="draft">รายการที่รอออกใบขอซื้อ'+(ui.prDraft.length? ' ('+ui.prDraft.length+')' : '')+'</button>'+
    '<button class="tab-btn'+(ui.prTab==='list'?' active':'')+'" data-prtab="list">ตารางรายการใบขอซื้อ (Purchase Requests)</button>'+
  '</div>');
  wrap.appendChild(prTabs);

  /* ---- staging cart: items waiting to be issued as a PR ---- */
  const draftCard = el('<div class="card"></div>');
  draftCard.appendChild(el('<div class="card-head"><div><h2>รายการที่รอออกใบขอซื้อ</h2></div>'+
    (editable? '<div class="btn-row"><button class="btn sm" id="addDraftItemBtn">+ เพิ่มวัตถุดิบ</button></div>':'')+'</div>'));
  const draftCatOptions = state.materialCategories.filter(function(c){ return ui.prDraft.some(function(d){ const m=materialById(d.materialId); return m && m.category===c; }); });
  draftCard.appendChild(el('<div class="field" style="max-width:260px;margin-bottom:10px"><label>กรองตามหมวดหมู่</label><select id="prDraftCatFilter"><option value="">ทุกหมวดหมู่</option>'+
    draftCatOptions.map(function(c){ return '<option value="'+esc(c)+'"'+(ui.prDraftCatFilter===c?' selected':'')+'>'+esc(c)+'</option>'; }).join('')+
    '</select></div>'));
  const filteredDraft = ui.prDraft.filter(function(d){ if(!ui.prDraftCatFilter) return true; const m=materialById(d.materialId); return m && m.category===ui.prDraftCatFilter; });
  const draftChecked = filteredDraft.filter(function(d){ return ui.prDraftChecked[d.materialId]; }).length;
  const dtw = document.createElement('div'); dtw.className='table-wrap';
  let drows='';
  filteredDraft.forEach(function(d, i){
    const mat = materialById(d.materialId);
    drows += '<tr><td class="checkbox-cell">'+(editable? '<input type="checkbox" data-draft-select="'+mat.id+'" '+(ui.prDraftChecked[mat.id]?'checked':'')+'/>' : '')+'</td>'+
      '<td class="num mono">'+(i+1)+'</td><td class="mono">'+mat.id+'</td><td>'+esc(mat.name)+'</td>'+
      '<td class="num mono">'+fmtNum(mat.min)+'</td>'+
      '<td class="num mono">'+fmtNum(mat.stock)+' '+mat.unit+'</td>'+
      '<td class="num mono">'+(editable? '<input type="number" min="0" step="0.01" class="draft-qty-input" data-draft-qty="'+mat.id+'" value="'+d.qty+'" style="width:110px;text-align:right"/>' : fmtNum(d.qty))+' '+mat.unit+'</td>'+
      '<td>'+esc(mat.category||'-')+'</td>'+
      (editable? '<td><button class="btn sm danger" data-draft-rm="'+mat.id+'">ลบ</button></td>' : '<td></td>')+
      '</tr>';
  });
  if(!drows) drows = '<tr><td colspan="9" class="helptext" style="padding:16px">'+(ui.prDraftCatFilter? 'ไม่มีรายการในหมวดหมู่นี้' : 'ยังไม่มีรายการที่รอออกใบขอซื้อ')+'</td></tr>';
  dtw.innerHTML = '<table><thead><tr><th class="checkbox-cell">'+(editable&&filteredDraft.length? '<input type="checkbox" id="draftSelectAll" '+(draftChecked>0&&draftChecked===filteredDraft.length?'checked':'')+'/>':'')+'</th>'+
    '<th class="th-num">ลำดับ</th><th>รหัสวัตถุดิบ</th><th>รายการ</th><th class="th-num">Min Stock</th><th class="th-num">สต็อกคงเหลือ</th><th class="th-num">จำนวนที่ขอซื้อ</th><th>หมวดหมู่</th><th></th></tr></thead><tbody>'+drows+'</tbody></table>';
  draftCard.appendChild(dtw);
  if(editable){
    const draftMetaGrid = el('<div class="form-grid" style="max-width:520px;margin-top:12px"></div>');
    draftMetaGrid.appendChild(el('<div class="field"><label>วันที่ต้องการ (สำหรับ PR ที่จะออก)</label><input type="date" id="prNeededDate" value="'+esc(ui.prNeededDate||'')+'"/></div>'));
    // โครงการ (project) — set here on the draft tab up front (per Template_PR's "โครงการ" column) so
    // it's already chosen before "+ ออก PR" opens the ECOUNT confirm step; that step's own "โครงการ"
    // dropdown (peProject) still allows changing it per PR, but defaults to whatever's picked here.
    draftMetaGrid.appendChild(el('<div class="field"><label>โครงการ</label><select id="prProjectField"><option value="">— ไม่ระบุโครงการ —</option>'+
      state.projects.map(function(pr){ return '<option value="'+esc(pr)+'"'+(pr===ui.prProject?' selected':'')+'>'+esc(pr)+'</option>'; }).join('')+
    '</select></div>'));
    draftCard.appendChild(draftMetaGrid);
    draftCard.appendChild(el('<div class="btn-row" style="margin-top:12px"><button class="btn primary" id="issuePrBtn">+ ออก PR ('+draftChecked+' รายการที่เลือก)</button></div>'));
  }
  if(ui.prTab==='draft') wrap.appendChild(draftCard);

  /* ---- PR documents list ---- */
  const card = el('<div class="card"></div>');
  card.appendChild(el('<div class="card-head"><div><h2>ตารางรายการใบขอซื้อ (Purchase Requests)</h2></div></div>'));
  const toolRow = el('<div class="form-grid" style="align-items:end; margin-bottom:14px"></div>');
  toolRow.appendChild(el('<div class="field"><label>ค้นหา</label><input class="search-input" id="prSearch" placeholder="ค้นหาด้วยเลขที่ PR, วัตถุดิบ หรือสถานะ" value="'+esc(ui.prFilter)+'"/></div>'));
  toolRow.appendChild(el('<div class="btn-row"><button class="btn sm" id="exportPrBtn">⇩ CSV</button></div>'));
  card.appendChild(toolRow);

  const q = (ui.prFilter||'').toLowerCase();
  const list = state.purchaseRequests.filter(function(r){
    if(!q) return true;
    const inItems = r.items.some(function(it){ return materialById(it.materialId).name.toLowerCase().indexOf(q)!==-1; });
    return r.id.toLowerCase().indexOf(q)!==-1 || inItems || r.status.toLowerCase().indexOf(q)!==-1;
  });
  const tw = document.createElement('div'); tw.className='table-wrap';
  let rows='';
  list.slice().reverse().forEach(function(r, i){
    const statusPill = r.status==='อนุมัติแล้ว'?'good':r.status==='รออนุมัติ'?'warning':r.status==='ปฏิเสธ'?'critical':'neutral';
    rows += '<tr>'+
      '<td class="num mono">'+(i+1)+'</td>'+
      '<td><button type="button" class="btn-link mono" data-act="preview" data-id="'+r.id+'" style="background:none;border:none;padding:0;color:var(--accent);font-weight:700;cursor:pointer;text-decoration:underline">'+r.id+'</button></td><td>'+prSummaryHtml(r)+'</td>'+
      '<td class="mono">'+fmtDateThai(r.requestedDate)+'</td>'+
      '<td class="th-center" style="text-align:center"><span class="pill '+statusPill+'"><span class="dot"></span>'+r.status+'</span></td>'+
      '<td class="mono">'+(r.approvedDate? fmtDateThai(r.approvedDate) : '-')+'</td>'+
      '<td class="btn-row">'+
        '<button class="btn sm" data-act="preview" data-id="'+r.id+'">Preview</button>'+
        '<button class="btn sm" data-act="print" data-id="'+r.id+'">🖨</button>'+
        '<button class="btn sm" data-act="export-pr-xlsx" data-id="'+r.id+'">⇩ Excel</button>'+
        (editable && r.status==='รออนุมัติ'? '<button class="btn sm" data-act="approve" data-id="'+r.id+'">อนุมัติ</button><button class="btn sm danger" data-act="reject" data-id="'+r.id+'">ปฏิเสธ</button>' : '')+
        (editable && r.status==='อนุมัติแล้ว'? '<button class="btn sm" data-act="receive" data-id="'+r.id+'" title="ของเข้าคลังและบันทึกรับใน ECOUNT แล้ว ระบบจะไม่นับใบนี้เป็นของกำลังเข้าอีก">📥 รับของแล้ว</button>' : '')+
      '</td>'+
      '</tr>';
  });
  if(!rows) rows = '<tr><td colspan="8" class="helptext" style="padding:16px">ไม่พบรายการที่ตรงกับการค้นหา</td></tr>';
  tw.innerHTML = '<table><thead><tr>'+
    '<th class="th-num">ลำดับ</th><th>เลขที่ PR</th><th>รายการ</th><th>วันที่ขอซื้อ</th><th class="th-center">สถานะ</th><th>วันที่อนุมัติ</th><th></th></tr></thead><tbody>'+rows+'</tbody></table>';
  card.appendChild(tw);
  if(!editable) card.appendChild(el('<div class="empty-locked">🔒 บทบาทปัจจุบันดูข้อมูลได้อย่างเดียว — สลับเป็น "เจ้าหน้าที่คลัง", "ฝ่ายจัดซื้อ" หรือ "ผู้จัดการโรงงาน" เพื่อออก PR/อนุมัติ</div>'));
  if(ui.prTab==='list') wrap.appendChild(card);

  wrap.addEventListener('input', function(e){
    if(e.target.id==='prSearch'){ ui.prFilter=e.target.value; render(); return; }
    if(e.target.dataset.draftQty){
      const d = ui.prDraft.find(function(x){ return x.materialId===e.target.dataset.draftQty; });
      if(d) d.qty = parseFloat(e.target.value)||0;
      saveState();
      return;
    }
  });
  wrap.addEventListener('change', function(e){
    if(e.target.id==='draftSelectAll'){
      filteredDraft.forEach(function(d){ ui.prDraftChecked[d.materialId] = e.target.checked; });
      render(); return;
    }
    if(e.target.dataset.draftSelect){
      ui.prDraftChecked[e.target.dataset.draftSelect] = e.target.checked;
      render(); return;
    }
    if(e.target.id==='prDraftCatFilter'){
      ui.prDraftCatFilter = e.target.value;
      render(); return;
    }
    if(e.target.id==='prNeededDate'){
      ui.prNeededDate = e.target.value;
      return;
    }
    if(e.target.id==='prProjectField'){
      ui.prProject = e.target.value;
      return;
    }
  });
  wrap.addEventListener('click', function(e){
    const prTabBtn = e.target.closest('[data-prtab]');
    if(prTabBtn){ ui.prTab = prTabBtn.dataset.prtab; render(); return; }
    if(e.target.id==='addDraftItemBtn'){
      openModal('เพิ่มวัตถุดิบเข้ารายการรอออกใบขอซื้อ',
        '<div class="field"><label>วัตถุดิบ</label><select id="draftMat">'+state.materials.filter(function(m){ return !m.pending; }).map(function(m){ return '<option value="'+m.id+'">'+esc(m.name)+' ('+m.unit+')</option>'; }).join('')+'</select></div>'+
        '<div style="margin-top:10px">'+field('จำนวน','draftQty','number',1)+'</div>',
        '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn primary" id="confirmAddDraft">เพิ่ม</button>');
      document.getElementById('modalCancel').addEventListener('click', closeModal);
      document.getElementById('confirmAddDraft').addEventListener('click', function(){
        const matId = document.getElementById('draftMat').value;
        const qty = parseFloat(document.getElementById('draftQty').value)||0;
        if(qty<=0) return toast('กรุณาระบุจำนวนที่มากกว่า 0','critical');
        addToPrDraft(matId, qty); saveState(); closeModal(); render();
      });
      return;
    }
    const rmBtn = e.target.closest('[data-draft-rm]');
    if(rmBtn){
      ui.prDraft = ui.prDraft.filter(function(d){ return d.materialId!==rmBtn.dataset.draftRm; });
      delete ui.prDraftChecked[rmBtn.dataset.draftRm];
      saveState(); render(); return;
    }
    if(e.target.id==='issuePrBtn'){
      const checkedItems = ui.prDraft.filter(function(d){ return ui.prDraftChecked[d.materialId]; });
      if(!checkedItems.length) return toast('กรุณาติ๊กเลือกรายการที่ต้องการออกใบขอซื้ออย่างน้อย 1 รายการ','critical');
      const neededDateInput = document.getElementById('prNeededDate');
      const neededDate = neededDateInput? neededDateInput.value : '';
      const def = state.prEcountDefaults || {};
      const preProject = ui.prProject || def.project || '';
      // Fields marked bold below mirror Template_PR.xlsx's own convention (bold header = required
      // column there) — สถานที่/ประเภทธุรกรรม/วัตถุประสงค์ที่ขอ/แผนกที่ขอซื้อ are the header-level
      // fields the template marks required that the user actually types/picks here.
      openModal('ยืนยันออกใบขอซื้อ — บันทึกเข้า ECOUNT',
        '<p class="helptext">รายการนี้จะถูกออกเป็นใบขอซื้อในระบบ และจัดรูปแบบเป็นไฟล์ตาม template ใบขอซื้อของ ECOUNT ให้พร้อมนำเข้าทันที กรอกข้อมูลหัวใบขอซื้อด้านล่าง (ระบบจะจำค่าที่กรอกไว้ใช้ครั้งถัดไป) — <b>ตัวหนังสือสีเข้ม</b> คือช่องที่ต้องกรอก</p>'+
        '<div class="form-grid">'+
          field('PIC (ผู้ขอซื้อ)','pePic','text',def.pic)+
          '<div class="field"><label for="peLocation" style="color:var(--text-strong,#111);font-weight:700">สถานที่ *</label><input id="peLocation" type="text" value="'+esc(def.location||'')+'"/></div>'+
          '<div class="field"><label for="peTxnType" style="color:var(--text-strong,#111);font-weight:700">ประเภทธุรกรรม *</label><input id="peTxnType" type="text" value="'+esc(def.txnType||'')+'"/></div>'+
          field('สกุลเงิน','peCurrency','text',def.currency||'THB')+
          field('อัตราแลกเปลี่ยน','peExchangeRate','number',def.exchangeRate||1,'step="0.0001"')+
          '<div class="field"><label for="peProject">โครงการ</label><select id="peProject">'+
            '<option value=""'+(!preProject?' selected':'')+'>— ไม่ระบุโครงการ —</option>'+
            state.projects.map(function(pr){ return '<option value="'+esc(pr)+'"'+(pr===preProject?' selected':'')+'>'+esc(pr)+'</option>'; }).join('')+
          '</select></div>'+
          '<div class="field"><label for="pePurpose" style="color:var(--text-strong,#111);font-weight:700">วัตถุประสงค์ที่ขอ *</label><input id="pePurpose" type="text" value="'+esc(def.purpose||'')+'"/></div>'+
          '<div class="field"><label for="peDept" style="color:var(--text-strong,#111);font-weight:700">แผนกที่ขอซื้อ *</label><select id="peDept">'+
            state.departments.map(function(d){ return '<option value="'+esc(d)+'"'+(d===def.department?' selected':'')+'>'+esc(d)+'</option>'; }).join('')+
          '</select></div>'+
        '</div>'+
        '<div class="field" style="margin-top:10px"><label for="peNote">หมายเหตุ</label><textarea id="peNote" rows="2"></textarea></div>',
        '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn primary" id="confirmIssuePrBtn">✓ ยืนยันออกใบขอซื้อ</button>'
      );
      document.getElementById('modalCancel').addEventListener('click', closeModal);
      document.getElementById('confirmIssuePrBtn').addEventListener('click', function(){
        const locationVal = document.getElementById('peLocation').value.trim();
        const txnTypeVal = document.getElementById('peTxnType').value.trim();
        const purposeVal = document.getElementById('pePurpose').value.trim();
        if(!locationVal || !txnTypeVal || !purposeVal) return toast('กรุณากรอกช่องที่จำเป็น (ตัวหนังสือสีเข้ม): สถานที่, ประเภทธุรกรรม, วัตถุประสงค์ที่ขอ ให้ครบก่อนยืนยัน','critical');
        const meta = {
          pic: document.getElementById('pePic').value.trim(),
          location: locationVal,
          txnType: txnTypeVal,
          currency: document.getElementById('peCurrency').value.trim()||'THB',
          exchangeRate: parseFloat(document.getElementById('peExchangeRate').value)||1,
          project: document.getElementById('peProject').value.trim(),
          purpose: purposeVal,
          department: document.getElementById('peDept').value,
          note: document.getElementById('peNote').value.trim(),
        };
        state.prEcountDefaults = { pic:meta.pic, location:meta.location, txnType:meta.txnType, currency:meta.currency, exchangeRate:meta.exchangeRate, project:meta.project, purpose:meta.purpose, department:meta.department };
        const newPr = { id:'PR-'+TODAY.slice(0,4)+'-'+String(state.nextPrSeq++).padStart(4,'0'), items:checkedItems.map(function(d){ return {materialId:d.materialId, qty:d.qty}; }), requestedDate:nowDateStr(), neededDate:neededDate||null, status:'รออนุมัติ', approvedDate:null, ecountMeta:meta };
        state.purchaseRequests.push(newPr);
        ui.prDraft = ui.prDraft.filter(function(d){ return !ui.prDraftChecked[d.materialId]; });
        ui.prDraftChecked = {};
        ui.prNeededDate = '';
        ui.prTab = 'list';
        saveState();
        closeModal();
        const rows = ecountPrRows(newPr, meta);
        function showEcountFile(prefix, kind){
          toast(prefix+' — เตรียมไฟล์นำเข้า ECOUNT ('+newPr.id+') ให้แล้ว ตาม template', kind||'good');
          showExportModal('ECOUNT_ใบขอซื้อ_'+newPr.id+'.csv', ECOUNT_PR_HEADERS, rows);
          render();
        }
        if(apiConfigured()){
          fetch(config.sheetApiUrl, { method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'}, body: JSON.stringify({action:'ecountCreatePR', prId:newPr.id, headers:ECOUNT_PR_HEADERS, rows:rows}) })
            .then(function(r){ return r.json(); })
            .then(function(res){ showEcountFile(res.ok? 'ออกใบขอซื้อ '+newPr.id+' และบันทึกเข้า ECOUNT แล้ว' : 'ออกใบขอซื้อ '+newPr.id+' แล้ว แต่ ECOUNT แจ้งว่า: '+res.message, res.ok?'good':'warning'); })
            .catch(function(err){ showEcountFile('ออกใบขอซื้อ '+newPr.id+' แล้ว แต่เชื่อมต่อ ECOUNT ไม่สำเร็จ: '+err, 'warning'); });
        } else {
          showEcountFile('ออกใบขอซื้อ '+newPr.id+' แล้ว (ยังไม่ได้เชื่อมต่อ ECOUNT — ไปที่ตั้งค่า > การเชื่อมต่อ เพื่อเชื่อมจริง)', 'good');
        }
      });
      return;
    }
    if(e.target.id==='exportPrBtn'){
      const headers=['เลขที่ PR','วัตถุดิบ','จำนวน','หน่วย','วันที่ขอซื้อ','สถานะ','วันที่อนุมัติ'];
      const data=[];
      list.forEach(function(r){ r.items.forEach(function(it){ const mat=materialById(it.materialId); data.push([r.id,mat.name,it.qty,mat.unit,r.requestedDate,r.status,r.approvedDate||'-']); }); });
      showExportModal('purchase_requests.csv', headers, data);
      return;
    }
    const prevBtn = e.target.closest('[data-act="preview"]');
    if(prevBtn){ ui.prDetailId = prevBtn.dataset.id; render(); return; }
    const printBtn = e.target.closest('[data-act="print"]');
    if(printBtn){ printPurchaseRequest(prById(printBtn.dataset.id)); return; }
    const exportXlsxBtn = e.target.closest('[data-act="export-pr-xlsx"]');
    if(exportXlsxBtn){ exportPrExcel(prById(exportXlsxBtn.dataset.id)); return; }
    const appBtn = e.target.closest('[data-act="approve"]');
    if(appBtn){ const pr=prById(appBtn.dataset.id); pr.status='อนุมัติแล้ว'; pr.approvedDate=TODAY; saveState(); render(); toast('อนุมัติใบขอซื้อแล้ว','good'); return; }
    const rcvBtn = e.target.closest('[data-act="receive"]');
    if(rcvBtn){ prById(rcvBtn.dataset.id).status='รับของแล้ว'; saveState(); render(); toast('ปิดใบขอซื้อ '+rcvBtn.dataset.id+' แล้ว ยอดคงเหลือจะเพิ่มเมื่อบันทึกรับใน ECOUNT','good'); return; }
    const rejBtn = e.target.closest('[data-act="reject"]');
    if(rejBtn){ prById(rejBtn.dataset.id).status='ปฏิเสธ'; delete ui.prSelected[rejBtn.dataset.id]; saveState(); render(); return; }
  });

  return wrap;
}

/* ======================= VIEW: WORK ORDERS ======================= */
function renderWO(){
  if(ui.woDetailId){
    const detailWo = woById(ui.woDetailId);
    if(detailWo){
      if(ui.subWoStep){
        if(woActiveSteps(detailWo).indexOf(ui.subWoStep)!==-1) return renderSubWoDetail(detailWo, ui.subWoStep);
        ui.subWoStep = null;
      }
      return renderWoDetail(detailWo);
    }
    ui.woDetailId = null; ui.subWoStep = null;
  }
  const wrap = document.createElement('div');
  const editable = canEdit('wo');
  const card = el('<div class="card"></div>');
  card.appendChild(el('<div class="card-head"><div><h2>รายการใบสั่งผลิต</h2></div>'+
    '<div class="btn-row">'+(editable?'<button class="btn primary sm" id="newWoBtn">+ สร้างใบสั่งผลิต</button>':'')+'<button class="btn sm" id="exportWoBtn">⇩ CSV</button></div></div>'));
  const tw = document.createElement('div'); tw.className='table-wrap';
  let rows='';
  state.workOrders.slice().reverse().forEach(function(w, i){
    const p = productById(w.productId);
    const fin = finishedQtyOfWO(w);
    const pct = Math.min(100, Math.round(fin/w.targetQty*100));
    const statusPill = w.status==='เสร็จสิ้น'?'good':(w.status==='กำลังผลิต'?'warning':'neutral');
    rows += '<tr><td class="num mono">'+(i+1)+'</td><td><button type="button" class="btn-link mono" data-act="view-wo" data-id="'+w.id+'" style="background:none;border:none;padding:0;color:var(--accent);font-weight:700;cursor:pointer;text-decoration:underline">'+w.id+'</button></td><td>'+esc(p.name)+'</td><td class="mono">'+esc(w.lotNo)+'</td><td class="num mono">'+fmtNum(w.targetQty)+'</td>'+
      '<td class="num mono">'+fmtNum(fin)+' ('+pct+'%)</td>'+
      '<td><span class="pill '+statusPill+'"><span class="dot"></span>'+w.status+'</span></td>'+
      '<td class="mono">'+(editable? '<input type="date" class="woDueInput" data-wo="'+w.id+'" value="'+esc(w.due||'')+'" style="padding:4px 6px;border-radius:6px;border:1px solid var(--border-strong);background:var(--surface)"/>' : fmtDateThai(w.due))+'</td>'+
      '<td class="btn-row"><button class="btn sm" data-act="view-wo" data-id="'+w.id+'">เปิด</button><button class="btn sm" data-act="print-wo" data-id="'+w.id+'">🖨</button></td></tr>';
  });
  tw.innerHTML = '<table><thead><tr><th class="th-num">ลำดับ</th><th>เลขที่ใบสั่งผลิต</th><th>สินค้า</th><th>Lot No.</th><th class="th-num">เป้าหมาย</th><th class="th-num">ผลิตแล้ว (QC)</th><th class="th-center">สถานะ</th><th>กำหนดส่ง</th><th></th></tr></thead><tbody>'+rows+'</tbody></table>';
  card.appendChild(tw);
  wrap.appendChild(card);

  wrap.addEventListener('click', function(e){
    if(e.target.id==='newWoBtn') return openNewWoModal();
    if(e.target.id==='exportWoBtn'){
      const headers=['WO','สินค้า','Lot No.','เป้าหมาย','ผลิตแล้ว','สถานะ','วันที่สร้าง','กำหนดส่ง'];
      const data = state.workOrders.map(function(w){ const p=productById(w.productId); return [w.id,p.name,w.lotNo,w.targetQty,finishedQtyOfWO(w),w.status,w.created,w.due]; });
      showExportModal('work_orders.csv', headers, data);
      return;
    }
    const viewBtn = e.target.closest('[data-act="view-wo"]');
    if(viewBtn){ ui.woDetailId = viewBtn.dataset.id; ui.subWoStep = null; render(); return; }
    const printBtn = e.target.closest('[data-act="print-wo"]');
    if(printBtn) return printWorkOrder(woById(printBtn.dataset.id));
  });
  wrap.addEventListener('change', function(e){
    if(e.target.classList.contains('woDueInput')){
      const w = woById(e.target.dataset.wo);
      if(w && e.target.value){ w.due = e.target.value; saveState(); toast('อัปเดตกำหนดส่งมอบของ '+w.id+' แล้ว','good'); }
      return;
    }
  });
  return wrap;
}
function roundUpToLot(p, qty){
  const lot = productLotSize(p);
  if(lot<=1) return qty;
  return Math.ceil((qty||0)/lot)*lot;
}
// Central WO-creation path — used by both the WO page's own "+ สร้างใบสั่งผลิต" form and the MRP
// page's "→ สร้างใบสั่งผลิต" button. When the product's formula is lot-based (lotSize>1), the
// requested quantity is always forced up to the nearest exact multiple of the lot size before the
// WO is saved — moving warehouses/formulas never partially fulfils a lot's worth of material.
function createWorkOrder(opts){
  const p = productById(opts.productId);
  const requestedQty = opts.targetQty||0;
  const finalQty = p? roundUpToLot(p, requestedQty) : requestedQty;
  const id = 'WO-'+TODAY.slice(0,4)+'-'+String(state.nextWoSeq++).padStart(4,'0');
  const wo = {
    id:id, productId:opts.productId, targetQty:finalQty,
    lotNo: opts.lotNo||('LOT-'+TODAY),
    status:'รอเริ่มผลิต', started:false, created:opts.created||TODAY, due: opts.due||TODAY
  };
  state.workOrders.push(wo);
  return { wo:wo, adjusted: finalQty!==requestedQty, requestedQty:requestedQty };
}
function newWoLotHintText(){
  const p = productById(document.getElementById('newWoProduct').value);
  const lot = productLotSize(p);
  if(lot<=1) return '';
  const qty = parseFloat(document.getElementById('newWoQty').value)||0;
  const rounded = roundUpToLot(p, qty);
  return 'สูตรนี้เป็นแบบ Lot ขนาด '+fmtNum(lot)+' '+p.unit+'/Lot — ระบบจะปัดจำนวนขึ้นให้ลงตัวกับ Lot อัตโนมัติ'+(rounded!==qty? ' (จะสร้างเป็น '+fmtNum(rounded)+' '+p.unit+')' : '');
}
function openNewWoModal(){
  openModal('สร้างใบสั่งผลิตใหม่',
    '<div class="form-grid">'+
    '<div class="field"><label>สินค้า</label><select id="newWoProduct">'+state.products.map(function(p){ return '<option value="'+p.id+'">'+p.id+' — '+p.name+'</option>'; }).join('')+'</select></div>'+
    field('จำนวนเป้าหมาย','newWoQty','number',10)+
    field('Lot No.','newWoLot','text','LOT-'+TODAY.slice(0,7)+'-0'+state.nextWoSeq)+
    field('กำหนดส่งมอบ','newWoDue','date',TODAY)+
    '</div>'+
    '<p class="helptext" id="newWoLotHint" style="margin-top:6px;color:var(--warning)"></p>',
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn primary" id="createWoBtn">สร้าง WO</button>'
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  const updateHint = function(){ document.getElementById('newWoLotHint').textContent = newWoLotHintText(); };
  updateHint();
  document.getElementById('newWoProduct').addEventListener('change', updateHint);
  document.getElementById('newWoQty').addEventListener('input', updateHint);
  document.getElementById('createWoBtn').addEventListener('click', function(){
    const result = createWorkOrder({
      productId: document.getElementById('newWoProduct').value,
      targetQty: parseFloat(document.getElementById('newWoQty').value)||0,
      lotNo: document.getElementById('newWoLot').value,
      due: document.getElementById('newWoDue').value||TODAY
    });
    saveState(); closeModal(); render();
    toast(result.adjusted? 'สร้างใบสั่งผลิต '+result.wo.id+' แล้ว — ปัดจำนวนจาก '+fmtNum(result.requestedQty)+' เป็น '+fmtNum(result.wo.targetQty)+' '+' ให้ลงตัวกับขนาด Lot ของสูตรนี้' : 'สร้างใบสั่งผลิต '+result.wo.id+' แล้ว','good');
  });
}
function routingTable(p, targetQty){
  const steps = activeSteps(p);
  let rows='';
  steps.forEach(function(s){
    const lines = p.bom.filter(function(c){ return (c.steps||[]).indexOf(s)!==-1; });
    const partsTxt = lines.map(function(c){
      const mat = materialById(c.materialId);
      const need = bomLineRequirement(p, c, targetQty);
      return esc(mat.name)+' ('+fmtNum(need)+' '+mat.unit+')';
    }).join('<br>');
    rows += '<tr><td style="font-weight:700">'+s+'</td><td>'+partsTxt+'</td><td class="mono"></td></tr>';
  });
  return '<table class="print-table"><thead><tr><th>ขั้นตอนผลิต</th><th>วัตถุดิบ/ชิ้นส่วนที่ต้องเบิก</th><th>ผู้เบิก/เวลา</th></tr></thead><tbody>'+rows+'</tbody></table>';
}
function subWoId(w, step){ return w.id+'-'+step; }
function subWoMaterialDate(w, step, materialId){
  if(w.matDates && w.matDates[step] && w.matDates[step][materialId]) return w.matDates[step][materialId];
  return w.due;
}
function setSubWoMaterialDate(w, step, materialId, val){
  if(!w.matDates) w.matDates = {};
  if(!w.matDates[step]) w.matDates[step] = {};
  w.matDates[step][materialId] = val;
}
function subWoNote(w, step){ return (w.subWoNotes && w.subWoNotes[step]) || ''; }
function setSubWoNote(w, step, val){ if(!w.subWoNotes) w.subWoNotes = {}; w.subWoNotes[step] = val; }
function subWoOperator(w, step){ return (w.subWoOperator && w.subWoOperator[step]) || ''; }
function setSubWoOperator(w, step, val){ if(!w.subWoOperator) w.subWoOperator = {}; w.subWoOperator[step] = val; }
function subWoSupervisor(w, step){ return (w.subWoSupervisor && w.subWoSupervisor[step]) || ''; }
function setSubWoSupervisor(w, step, val){ if(!w.subWoSupervisor) w.subWoSupervisor = {}; w.subWoSupervisor[step] = val; }
// ---- Extra sub-WO-step "linked sub-order" info (Q2: an extra step may pick a WIP product code and
// carry its own target qty + needed date, functioning as its own mini production order separate
// from the parent WO's main product) ----
function subWoStepInfo(w, step){ return (w.extraStepInfo && w.extraStepInfo[step]) || null; }
function setSubWoStepInfo(w, step, info){ if(!w.extraStepInfo) w.extraStepInfo = {}; w.extraStepInfo[step] = info; }
// Resolves what a sub-WO-step actually needs: for a normal formula step, the parent product's own
// BOM lines tagged with that step (against the WO's targetQty). For an extra step linked to a WIP
// product code (subWoStepInfo), the LINKED product's own full BOM (against that step's own target
// qty) — since the linked item is treated as its own separate sub-production order.
function subWoStepContext(w, step){
  const info = subWoStepInfo(w, step);
  if(info && info.wipProductId){
    const wp = productById(info.wipProductId);
    if(wp){
      const lines = wp.bom.map(function(c){ return { mat: materialById(c.materialId), need: bomLineRequirement(wp, c, info.targetQty||0) }; }).filter(function(l){ return !!l.mat; });
      return { product: wp, targetQty: info.targetQty||0, neededDate: info.neededDate||w.due, lines: lines, isExtra: true };
    }
  }
  const p = productById(w.productId);
  const lines = p.bom.filter(function(c){ return (c.steps||[]).indexOf(step)!==-1; }).map(function(c){ return { mat: materialById(c.materialId), need: bomLineRequirement(p, c, w.targetQty) }; });
  return { product: p, targetQty: w.targetQty, neededDate: w.due, lines: lines, isExtra: false };
}
// ---- Per-sub-WO-step material issue (Q1: material withdrawal moves from one whole-WO deduction to
// N independent per-step events, each trackable/printable/ECOUNT-syncable on its own) ----
// Round K: derives a per-step material-issue status from the ACTUAL lines vs what's been physically
// deducted so far (w.issuedMaterialIds), instead of the old plain issued/not-issued boolean — a
// step's issue slip can now be saved with only SOME lines selected (partial withdrawal) when stock is
// short on the rest. 'none' = nothing withdrawn yet, 'partial' = some but not all lines withdrawn,
// 'full' = every line this step needs has been withdrawn (by this step, or shared with another step).
function subWoIssueStatus(w, step){
  const ctx = subWoStepContext(w, step);
  if(!ctx.lines.length) return 'none';
  const issuedIds = w.issuedMaterialIds || [];
  const issuedCount = ctx.lines.filter(function(l){ return l.mat && issuedIds.indexOf(l.mat.id)!==-1; }).length;
  if(issuedCount<=0) return 'none';
  return issuedCount>=ctx.lines.length ? 'full' : 'partial';
}
function subWoMaterialIssued(w, step){ return subWoIssueStatus(w, step)==='full'; }
// Deducts stock for this step's material lines and records the step as "issued". Materials shared
// across multiple steps of the SAME WO (a BOM line tagged with several steps) are only ever
// physically deducted once — tracked via w.issuedMaterialIds — so issuing step A then step B never
// double-counts a material both steps reference; step B's own status still becomes "issued".
// Round K: `selectedMatIds`, when passed, restricts this call to only that subset of the step's
// material lines (partial withdrawal — e.g. some lines are short on stock and left for later).
// Omitting it (the bulk "เบิกวัตถุดิบ" path) keeps the old behaviour of issuing everything still
// pending for this step.
function issueSubWoMaterial(w, step, selectedMatIds){
  if(subWoMaterialIssued(w, step)) return;
  const ctx = subWoStepContext(w, step);
  if(!w.issuedMaterialIds) w.issuedMaterialIds = [];
  ctx.lines.forEach(function(l){
    if(!l.mat) return;
    if(w.issuedMaterialIds.indexOf(l.mat.id)!==-1) return;
    if(selectedMatIds && selectedMatIds.indexOf(l.mat.id)===-1) return;
    l.mat.stock = Math.max(0, l.mat.stock-l.need);
    state.stockLog.push({date:TODAY, materialId:l.mat.id, type:'OUT', qty:l.need, ref:subWoId(w,step)});
    w.issuedMaterialIds.push(l.mat.id);
  });
  if(!w.stepIssue) w.stepIssue = {};
  w.stepIssue[step] = {issued:true, issuedAt:TODAY, ecountSynced:false};
  if(!w.started){ w.started = true; w.status='กำลังผลิต'; }
}
/* Header row for the ECOUNT material-issue import format, following the same shape convention as
   ECOUNT_PR_HEADERS. */
const ECOUNT_ISSUE_HEADERS = ['วันที่','เลขที่ใบสั่งผลิตย่อย','เลขที่ใบสั่งผลิต','ขั้นตอนผลิต','รหัสวัตถุดิบ','ชื่อวัตถุดิบ','จำนวนที่เบิก','หน่วย'];
function ecountIssueRows(w, step, ctx){
  return ctx.lines.map(function(l){ return [TODAY, subWoId(w,step), w.id, step, l.mat.id, l.mat.name, l.need, l.mat.unit]; });
}
// Same apiConfigured()-attempt pattern as the PR "ออก PR" flow (issuePrBtn handler): tries a live
// push to the Apps Script backend, but ALWAYS marks the step's local "saved" state regardless of
// network outcome — the physical stock deduction and step status already happened synchronously in
// issueSubWoMaterial, so a user is never blocked from printing/continuing just because ECOUNT is
// unreachable. ecountSynced only reflects whether the background push itself succeeded.
function pushMaterialIssueToEcount(w, step){
  const ctx = subWoStepContext(w, step);
  const rows = ecountIssueRows(w, step, ctx);
  function markSynced(msg, kind){
    if(w.stepIssue && w.stepIssue[step]) w.stepIssue[step].ecountSynced = true;
    saveState();
    toast(msg, kind||'good');
    render();
  }
  if(apiConfigured()){
    fetch(config.sheetApiUrl, { method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'}, body: JSON.stringify({action:'ecountMaterialIssue', woId:w.id, step:step, subWoId:subWoId(w,step), headers:ECOUNT_ISSUE_HEADERS, rows:rows}) })
      .then(function(r){ return r.json(); })
      .then(function(res){ markSynced(res.ok? 'บันทึกใบเบิกจ่ายวัตถุดิบ '+subWoId(w,step)+' และส่งข้อมูลเข้า ECOUNT แล้ว' : 'บันทึกใบเบิกจ่ายวัตถุดิบแล้ว แต่ ECOUNT แจ้งว่า: '+res.message, res.ok?'good':'warning'); })
      .catch(function(err){ markSynced('บันทึกใบเบิกจ่ายวัตถุดิบแล้ว แต่เชื่อมต่อ ECOUNT ไม่สำเร็จ: '+err, 'warning'); });
  } else {
    markSynced('บันทึกใบเบิกจ่ายวัตถุดิบ '+subWoId(w,step)+' แล้ว (ยังไม่ได้เชื่อมต่อ ECOUNT — ไปที่ตั้งค่า > การเชื่อมต่อ เพื่อเชื่อมจริง)', 'good');
  }
}
function openSaveSubWoIssueModal(w, step){
  const ctx = subWoStepContext(w, step);
  if(!ctx.lines.length) return toast('ขั้นตอนนี้ไม่มีวัตถุดิบที่ต้องเบิก','warning');
  let rows='';
  ctx.lines.forEach(function(l, i){
    const already = w.issuedMaterialIds && w.issuedMaterialIds.indexOf(l.mat.id)!==-1;
    const short = l.need > l.mat.stock;
    // Round K: a per-line checkbox lets the user pick which materials to withdraw RIGHT NOW — some
    // lines may be short on stock (or the user simply wants to hold off on them), so this supports
    // partial issuance instead of forcing all-or-nothing. Lines already issued (this step or a
    // shared step elsewhere on this WO) show locked/checked since there's nothing left to select.
    const chk = already
      ? '<input type="checkbox" checked disabled title="เบิกไปแล้ว"/>'
      : '<input type="checkbox" class="subwo-issue-line-chk" data-mat="'+esc(l.mat.id)+'" checked/>';
    rows += '<tr><td class="num mono">'+(i+1)+'</td><td style="text-align:center">'+chk+'</td><td class="mono">'+l.mat.id+'</td><td>'+esc(l.mat.name)+'</td>'+
      '<td class="num mono"'+(short&&!already?' style="color:var(--critical);font-weight:700"':'')+'>'+fmtNum(l.need)+' '+l.mat.unit+(short&&!already?' <span title="สต็อกไม่พอ — ถ้าเบิกจะตัดลงเหลือ 0" style="cursor:help">⚠</span>':'')+'</td>'+
      '<td class="num mono">'+fmtNum(l.mat.stock)+' '+l.mat.unit+'</td>'+
      '<td>'+(already?'<span class="pill good" style="font-size:11px">เบิกแล้วจากขั้นตอนอื่น</span>':(short?'<span class="pill warning" style="font-size:11px">สต็อกไม่พอ</span>':''))+'</td></tr>';
  });
  openModal('บันทึกใบจ่าย — '+subWoId(w,step),
    '<p class="helptext">รายการวัตถุดิบสำหรับขั้นตอน "'+esc(step)+'" ของ '+esc(ctx.product.name)+' × '+fmtNum(ctx.targetQty)+' '+ctx.product.unit+' — ติ๊กเลือกรายการที่จะเบิกตอนนี้ แล้วกดยืนยัน (รายการที่ไม่ได้เลือกหรือสต็อกไม่พอ จะค้างไว้ให้เบิกเพิ่มภายหลังได้ — รายการที่เบิกไปแล้วจากขั้นตอนอื่นของ WO เดียวกันจะไม่ถูกตัดซ้ำ)</p>'+
    '<div class="table-wrap" style="margin-top:10px"><table><thead><tr><th class="th-num">ลำดับ</th><th>เบิก</th><th>รหัส</th><th>วัตถุดิบ</th><th class="th-num">จำนวนที่ต้องเบิก</th><th class="th-num">คงเหลือในคลัง</th><th>สถานะ</th></tr></thead><tbody>'+rows+'</tbody></table></div>',
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn primary" id="confirmSaveSubWoIssueBtn">🧾 บันทึกใบจ่าย</button>'
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  document.getElementById('confirmSaveSubWoIssueBtn').addEventListener('click', function(){
    const selected = Array.prototype.map.call(document.querySelectorAll('.subwo-issue-line-chk:checked'), function(el){ return el.dataset.mat; });
    const anyUnissued = ctx.lines.some(function(l){ return !(w.issuedMaterialIds && w.issuedMaterialIds.indexOf(l.mat.id)!==-1); });
    if(anyUnissued && !selected.length) return toast('กรุณาเลือกอย่างน้อย 1 รายการที่จะเบิก','warning');
    issueSubWoMaterial(w, step, selected);
    saveState();
    closeModal();
    render();
    pushMaterialIssueToEcount(w, step);
    if(subWoIssueStatus(w, step)==='partial'){
      toast('บันทึกใบจ่าย '+subWoId(w,step)+' บางส่วนแล้ว — ยังมีวัตถุดิบบางรายการค้างเบิก (สต็อกไม่พอ/ยังไม่ได้เลือก) กรุณาเบิกเพิ่มภายหลัง','warning');
    }
  });
}
function subWoListRows(w){
  const steps = woActiveSteps(w);
  const editable = canEdit('wo');
  let rows='';
  steps.forEach(function(s){
    const ctx = subWoStepContext(w, s);
    const lines = ctx.lines;
    const done = producedByStep(w.id, s);
    const issueStatus = subWoIssueStatus(w, s); // 'none' | 'partial' | 'full' (Round K)
    const rowspan = Math.max(1, lines.length);
    // Save the material-issue slip directly from the list (skips a trip into the sub-WO detail page
    // for the common case) — reuses the exact same confirm-modal flow (openSaveSubWoIssueModal) the
    // detail page's own save button uses, so stock deduction stays single-path. Once saved, a small
    // link to re-download the ใบจ่ายสินค้า Excel (Template_ใบจ่ายสินค้า format) sits right next to the
    // checkmark badge — the document of record now lives here instead of a separate print button.
    // Round K: the button stays visible for a 'partial' status too (relabeled "เบิกเพิ่มเติม") so the
    // remaining, not-yet-withdrawn lines can be issued once stock is available.
    const withdrawBtn = (lines.length && issueStatus!=='full' && editable)
      ? '<div style="margin-top:4px"><button type="button" class="btn sm primary" data-act="issue-sub-wo-inline" data-step="'+esc(s)+'">🧾 '+(issueStatus==='partial'?'เบิกเพิ่มเติม':'บันทึกใบจ่าย')+'</button></div>' : '';
    const issuedBadge = issueStatus==='full'
      ? '<span class="pill good" style="font-size:10px;margin-left:6px">✓ บันทึกใบจ่ายแล้ว</span> <button type="button" class="btn-link mono" data-act="export-sub-wo-issue" data-wo="'+w.id+'" data-step="'+esc(s)+'" style="background:none;border:none;padding:0;color:var(--accent);font-size:10px;cursor:pointer;text-decoration:underline">⇩ Excel ใบจ่าย</button>'
      : issueStatus==='partial'
        ? '<span class="pill warning" style="font-size:10px;margin-left:6px">⚠ เบิกบางส่วน</span> <button type="button" class="btn-link mono" data-act="export-sub-wo-issue" data-wo="'+w.id+'" data-step="'+esc(s)+'" style="background:none;border:none;padding:0;color:var(--accent);font-size:10px;cursor:pointer;text-decoration:underline">⇩ Excel ใบจ่าย</button>'
        : '<span class="pill neutral" style="font-size:10px;margin-left:6px">ยังไม่บันทึกใบจ่าย</span>';
    const extraTag = ctx.isExtra? '<div class="helptext">🔗 '+esc(ctx.product.id)+' — '+esc(ctx.product.name)+'</div>' : '';
    // vertical-align:top so the sub-WO number sits at the TOP of its merged (rowspan) cell — the
    // table's default td vertical-align is "middle", which would otherwise center it in the
    // middle of the span whenever a step has more than one material line.
    const stepCell = '<td rowspan="'+rowspan+'" style="vertical-align:top"><button type="button" class="btn-link mono" data-act="view-sub-wo" data-step="'+esc(s)+'" style="background:none;border:none;padding:0;color:var(--accent);font-weight:700;cursor:pointer;text-decoration:underline">'+esc(subWoId(w,s))+'</button>'+withdrawBtn+'<div style="margin-top:4px">'+issuedBadge+'</div><div class="helptext">'+esc(s)+'</div>'+extraTag+'</td>';
    // หัวหน้างาน replaces the old redundant "เปิด" button here (the sub-WO id above is already the
    // click-to-open link) — sourced from the same operators roster configured at ตั้งค่า > ผู้ปฏิบัติงาน.
    const supOptions = '<option value="">— เลือกหัวหน้างาน —</option>'+state.operators.map(function(o){ return '<option value="'+esc(o)+'"'+(subWoSupervisor(w,s)===o?' selected':'')+'>'+esc(o)+'</option>'; }).join('');
    const supervisorCell = editable
      ? '<div style="margin-bottom:6px"><label class="helptext" style="display:block;margin-bottom:2px">หัวหน้างาน</label><select class="subwo-supervisor-select" data-step="'+esc(s)+'" style="font-size:11.5px;padding:3px 4px">'+supOptions+'</select></div>'
      : '<div class="helptext" style="margin-bottom:6px">หัวหน้างาน: '+(subWoSupervisor(w,s)? esc(subWoSupervisor(w,s)) : '— ยังไม่ระบุ —')+'</div>';
    // vertical-align:top on all three rowspan cells (ผลิตแล้ว/เป้าหมาย/รายละเอียด+ปุ่ม) so a
    // multi-material-line step keeps everything lined up with the FIRST row instead of centering
    // in the middle of the merged span — same fix already applied to stepCell above.
    const tailCells = '<td class="num mono" rowspan="'+rowspan+'" style="vertical-align:top">'+fmtNum(done)+'</td><td class="num mono" rowspan="'+rowspan+'" style="vertical-align:top">'+fmtNum(ctx.targetQty)+'</td>'+
      '<td rowspan="'+rowspan+'" style="vertical-align:top">'+supervisorCell+'<div class="btn-row"><button type="button" class="btn sm" data-act="print-sub-wo" data-wo="'+w.id+'" data-step="'+esc(s)+'">🖨 ใบสั่งผลิต</button></div></td>';
    if(!lines.length){
      rows += '<tr>'+stepCell+'<td class="mono">—</td><td class="helptext">— ไม่มีวัตถุดิบเฉพาะขั้นตอนนี้ —</td><td class="num mono">—</td>'+tailCells+'</tr>';
    } else {
      lines.forEach(function(l, li){
        rows += '<tr>'+(li===0?stepCell:'')+
          '<td class="mono">'+esc(l.mat.id)+'</td><td>'+esc(l.mat.name)+'</td><td class="num mono">'+fmtNum(l.need)+' '+esc(l.mat.unit)+'</td>'+
          (li===0?tailCells:'')+'</tr>';
      });
    }
  });
  return rows;
}
function renderWoDetail(w){
  const p = productById(w.productId);
  const editable = canEdit('wo');
  const wrap = document.createElement('div');
  wrap.appendChild(el('<button class="btn ghost sm" id="woBackBtn">← กลับไปที่รายการใบสั่งผลิต</button>'));
  const statusPill = w.status==='เสร็จสิ้น'?'good':(w.status==='กำลังผลิต'?'warning':'neutral');
  const card = el('<div class="card" style="margin-top:12px"></div>');
  card.appendChild(el('<div class="card-head"><div><h2>ใบสั่งผลิต '+esc(w.id)+'</h2><p>'+esc(p.name)+'</p></div>'+
    '<span class="pill '+statusPill+'"><span class="dot"></span>'+esc(w.status)+'</span></div>'));
  const infoGrid = el('<div class="grid grid-2" style="margin-bottom:14px"></div>');
  infoGrid.innerHTML = costLine('สินค้า', esc(p.name)) + costLine('Lot No.', esc(w.lotNo)) +
    costLine('จำนวนเป้าหมาย', fmtNum(w.targetQty)+' '+p.unit) + costLine('กำหนดส่งมอบ', fmtDateThai(w.due));
  card.appendChild(infoGrid);
  card.appendChild(el('<div class="section-title" style="display:flex;justify-content:space-between;align-items:center">ใบสั่งงานย่อยตามขั้นตอนผลิต'+(editable? '<button type="button" class="btn sm" id="addSubWoStepBtn">+ เพิ่มใบสั่งงานย่อย-ขั้นตอน</button>' : '')+'</div>'));
  const tw = document.createElement('div'); tw.className='table-wrap';
  tw.innerHTML = '<table><thead><tr><th>เลขที่ใบสั่งผลิตย่อย-ขั้นตอน</th><th>รหัสวัตถุดิบ</th><th>วัตถุดิบที่ต้องเบิก</th><th class="th-num">จำนวนเบิก</th><th class="th-num">ผลิตแล้ว</th><th class="th-num">เป้าหมาย</th><th></th></tr></thead><tbody>'+subWoListRows(w)+'</tbody></table>';
  card.appendChild(tw);
  const anyStepUnissued = woActiveSteps(w).some(function(s){ return subWoStepContext(w, s).lines.length && !subWoMaterialIssued(w, s); });
  card.appendChild(el('<div class="btn-row" style="margin-top:16px">'+
    '<button class="btn" id="printWoDetailBtn">🖨 พิมพ์ / PDF</button>'+
    '<button class="btn" id="printReqWoDetailBtn">🖨 พิมพ์ใบเบิกวัตถุดิบ</button>'+
    (editable && anyStepUnissued? '<button class="btn primary" id="requisitionWoDetailBtn">📦 เบิกวัตถุดิบ (ทุกขั้นตอนที่ยังไม่เบิก)</button>' : '')+
  '</div>'));
  wrap.appendChild(card);

  wrap.addEventListener('click', function(e){
    if(e.target.id==='woBackBtn'){ ui.woDetailId=null; ui.subWoStep=null; render(); return; }
    if(e.target.id==='printWoDetailBtn'){ printWorkOrder(w); return; }
    if(e.target.id==='printReqWoDetailBtn'){ printMaterialRequisition(w); return; }
    if(e.target.id==='requisitionWoDetailBtn'){ openMaterialRequisitionModal(w); return; }
    if(e.target.id==='addSubWoStepBtn'){ openAddSubWoStepModal(w); return; }
    const subBtn = e.target.closest('[data-act="view-sub-wo"]');
    if(subBtn){ ui.subWoStep = subBtn.dataset.step; render(); return; }
    const issueInlineBtn = e.target.closest('[data-act="issue-sub-wo-inline"]');
    if(issueInlineBtn){ openSaveSubWoIssueModal(w, issueInlineBtn.dataset.step); return; }
    const printSubBtn = e.target.closest('[data-act="print-sub-wo"]');
    if(printSubBtn){ printSubWorkOrder(woById(printSubBtn.dataset.wo), printSubBtn.dataset.step); return; }
    const exportIssueBtn = e.target.closest('[data-act="export-sub-wo-issue"]');
    if(exportIssueBtn){ exportSubWoIssueExcel(woById(exportIssueBtn.dataset.wo), exportIssueBtn.dataset.step); return; }
  });
  wrap.addEventListener('change', function(e){
    if(e.target.classList.contains('subwo-supervisor-select')){
      setSubWoSupervisor(w, e.target.dataset.step, e.target.value);
      saveState();
      return;
    }
  });
  return wrap;
}
function openAddSubWoStepModal(w){
  const current = woActiveSteps(w);
  const avail = state.productionSteps.filter(function(s){ return current.indexOf(s)===-1; });
  if(!avail.length) return toast('ไม่มีขั้นตอนการผลิตอื่นให้เพิ่มแล้ว — ใช้ครบทุกขั้นตอนในระบบแล้ว','warning');
  const wipOptions = state.products.filter(function(p){ return p.wipItem; });
  openModal('เพิ่มใบสั่งงานย่อย-ขั้นตอน — '+w.id,
    '<div class="form-grid">'+
    '<div class="field" style="grid-column:1/-1"><label>เลือกขั้นตอนการผลิตที่จะเพิ่ม</label><select id="addSubWoStepSel">'+avail.map(function(s){ return '<option value="'+esc(s)+'">'+esc(s)+'</option>'; }).join('')+'</select></div>'+
    '<div class="field" style="grid-column:1/-1"><label>รหัสสินค้า (จากคลังสินค้าระหว่างทำ) — เลือกถ้าขั้นตอนนี้มีเป้าหมายผลิตของตัวเอง</label><select id="addSubWoStepWip"><option value="">— ไม่ผูกกับรหัสใด (เป็นข้อมูลอ้างอิงเฉยๆ) —</option>'+wipOptions.map(function(p){ return '<option value="'+p.id+'">'+esc(p.id)+' — '+esc(p.name)+'</option>'; }).join('')+'</select></div>'+
    field('จำนวนที่สั่งผลิต (เป้าหมายของขั้นตอนนี้)','addSubWoStepQty','number',0)+
    field('วันที่ต้องการ','addSubWoStepDate','date',w.due)+
    '</div>'+
    '<p class="helptext" style="margin-top:8px">ถ้าเลือกรหัสสินค้าจากคลังสินค้าระหว่างทำ ขั้นตอนนี้จะกลายเป็นเหมือนใบสั่งผลิตย่อยของตัวเอง มีเป้าหมาย/กำหนดส่งมอบแยกจากสินค้าหลักของ '+w.id+' และวัตถุดิบที่ต้องเบิกจะดึงจากสูตรการผลิตของรหัสนั้นแทน ถ้าไม่เลือก ขั้นตอนนี้จะไม่มีวัตถุดิบผูกอยู่และใช้จำนวนเป้าหมายเดียวกับ '+w.id+' — ต้องการเพิ่มรหัสใหม่? ไปที่หน้า "คลังสินค้าระหว่างทำ" ก่อน แล้วกลับมาเลือกที่นี่ได้</p>',
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn primary" id="confirmAddSubWoStepBtn">+ เพิ่มขั้นตอน</button>'
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  document.getElementById('confirmAddSubWoStepBtn').addEventListener('click', function(){
    const step = document.getElementById('addSubWoStepSel').value;
    if(!step) return;
    const wipId = document.getElementById('addSubWoStepWip').value;
    const qty = parseFloat(document.getElementById('addSubWoStepQty').value)||0;
    const neededDate = document.getElementById('addSubWoStepDate').value || w.due;
    if(wipId && qty<=0) return toast('กรุณาระบุจำนวนที่สั่งผลิตมากกว่า 0 เมื่อเลือกรหัสสินค้า','critical');
    if(!w.extraSteps) w.extraSteps=[];
    w.extraSteps.push(step);
    if(wipId) setSubWoStepInfo(w, step, { wipProductId:wipId, targetQty:qty, neededDate:neededDate });
    saveState(); closeModal(); render();
    toast('เพิ่มใบสั่งงานย่อย-ขั้นตอน "'+step+'" เข้า '+w.id+' แล้ว'+(wipId? ' — ผูกกับรหัส '+wipId+' เป้าหมาย '+fmtNum(qty) : ''),'good');
  });
}
function renderSubWoDetail(w, step){
  const ctx = subWoStepContext(w, step);
  const p = ctx.product;
  const editable = canEdit('wo');
  const subId = subWoId(w, step);
  const done = producedByStep(w.id, step);
  const defect = defectByStep(w.id, step);
  const issueStatus = subWoIssueStatus(w, step); // 'none' | 'partial' | 'full' (Round K)
  const wrap = document.createElement('div');
  wrap.appendChild(el('<button class="btn ghost sm" id="subWoBackBtn">← กลับไปที่ '+esc(w.id)+'</button>'));
  const card = el('<div class="card" style="margin-top:12px"></div>');
  card.appendChild(el('<div class="card-head"><div><h2>ใบสั่งผลิตย่อย '+esc(subId)+'</h2><p>'+esc(p.name)+' — '+esc(step)+(ctx.isExtra? ' <span class="pill neutral" style="font-size:11px">🔗 มีเป้าหมาย/กำหนดส่งมอบของตัวเอง</span>' : '')+'</p></div></div>'));
  const infoGrid = el('<div class="grid grid-2" style="margin-bottom:14px"></div>');
  infoGrid.innerHTML = costLine('อ้างอิงใบสั่งผลิต', esc(w.id)) + costLine('ขั้นตอนผลิต', esc(step)) +
    costLine('จำนวนเป้าหมาย', fmtNum(ctx.targetQty)+' '+p.unit) +
    costLine('ผลิตแล้ว (ขั้นตอนนี้)', fmtNum(done)+' '+p.unit+(defect? ' (ของเสีย '+fmtNum(defect)+')':''));
  if(ctx.isExtra) infoGrid.innerHTML += costLine('วันที่ต้องการ (ของขั้นตอนนี้)', fmtDateThai(ctx.neededDate));
  card.appendChild(infoGrid);
  const opOptions = '<option value="">— เลือกผู้ปฏิบัติงาน —</option>'+state.operators.map(function(o){ return '<option value="'+esc(o)+'"'+(subWoOperator(w,step)===o?' selected':'')+'>'+esc(o)+'</option>'; }).join('');
  const assignGrid = el('<div class="form-grid" style="margin-bottom:14px"></div>');
  assignGrid.innerHTML =
    '<div class="field" style="grid-column:1/-1"><label>รายละเอียดคำสั่งงาน</label>'+
      (editable? '<textarea id="subWoNoteInput" rows="2" placeholder="พิมพ์รายละเอียด/หมายเหตุคำสั่งงานสำหรับขั้นตอนนี้">'+esc(subWoNote(w,step))+'</textarea>'
        : '<p class="helptext">'+(subWoNote(w,step)? esc(subWoNote(w,step)) : '— ไม่มีรายละเอียดเพิ่มเติม —')+'</p>')+
    '</div>'+
    '<div class="field"><label>ผู้ปฏิบัติงาน</label>'+
      (editable? '<select id="subWoOperatorSelect">'+opOptions+'</select>'
        : '<p class="helptext">'+(subWoOperator(w,step)? esc(subWoOperator(w,step)) : '— ยังไม่ระบุ —')+'</p>')+
    '</div>';
  card.appendChild(assignGrid);
  const lines = ctx.lines;
  const tw = document.createElement('div'); tw.className='table-wrap';
  let rows='';
  lines.forEach(function(l, i){
    const dateVal = subWoMaterialDate(w, step, l.mat.id);
    rows += '<tr><td class="num mono">'+(i+1)+'</td><td class="mono">'+esc(l.mat.id)+'</td><td>'+esc(l.mat.name)+'</td>'+
      '<td class="num mono">'+fmtNum(l.need)+' '+l.mat.unit+'</td>'+
      '<td>'+(editable? '<input type="date" class="subwo-date-input" data-mat="'+esc(l.mat.id)+'" value="'+esc(dateVal)+'"/>' : fmtDateThai(dateVal))+'</td></tr>';
  });
  if(!rows) rows = '<tr><td colspan="5" class="helptext" style="padding:16px">— ไม่มีวัตถุดิบเฉพาะขั้นตอนนี้ —</td></tr>';
  tw.innerHTML = '<table><thead><tr><th class="th-num">ลำดับ</th><th>รหัส</th><th>รายการ</th><th class="th-num">จำนวนที่เบิก</th><th>วันที่ต้องการ</th></tr></thead><tbody>'+rows+'</tbody></table>';
  card.appendChild(tw);
  let actionsHtml = '<button class="btn" id="printSubWoDetailBtn">🖨 พิมพ์ใบสั่งผลิต</button>';
  if(lines.length){
    // Round K: a 'partial' step gets BOTH buttons — export what's already been withdrawn, and
    // re-open the modal to issue the lines still pending (short stock / not yet selected).
    if(issueStatus!=='none') actionsHtml += '<button class="btn" id="exportSubWoIssueDetailBtn">⇩ Excel ใบจ่ายสินค้า</button>';
    if(issueStatus!=='full' && editable) actionsHtml += '<button class="btn primary" id="saveSubWoIssueBtn">🧾 '+(issueStatus==='partial'?'เบิกเพิ่มเติม':'บันทึกใบจ่าย')+'</button>';
  }
  card.appendChild(el('<div class="btn-row" style="margin-top:16px">'+actionsHtml+'</div>'));
  if(lines.length){
    if(issueStatus==='full'){
      const info = w.stepIssue[step];
      card.appendChild(el('<p class="pill good" style="margin-top:10px;display:inline-flex;align-items:center;gap:4px">✓ บันทึกใบจ่ายแล้ว เมื่อ '+fmtDateThai(info.issuedAt)+(info.ecountSynced? ' — ส่งข้อมูลเข้า ECOUNT แล้ว' : ' — กำลังส่งข้อมูลเข้า ECOUNT...')+'</p>'));
    } else if(issueStatus==='partial'){
      const info = w.stepIssue[step];
      card.appendChild(el('<p class="pill warning" style="margin-top:10px;display:inline-flex;align-items:center;gap:4px">⚠ เบิกบางส่วนแล้ว เมื่อ '+fmtDateThai(info.issuedAt)+' — ยังมีวัตถุดิบบางรายการค้างเบิก กดปุ่ม "เบิกเพิ่มเติม" เพื่อเบิกส่วนที่เหลือ</p>'));
    } else if(editable){
      card.appendChild(el('<p class="helptext" style="margin-top:8px;color:var(--warning)">⚠ ยังไม่ได้บันทึกใบจ่ายสำหรับขั้นตอนนี้ — กดปุ่ม "บันทึกใบจ่าย" ก่อน เพื่อตัดสต็อกและเปิดใช้งานการดาวน์โหลดใบจ่าย (ป้องกันลืม)</p>'));
    }
  }
  wrap.appendChild(card);

  wrap.addEventListener('change', function(e){
    if(e.target.classList.contains('subwo-date-input')){
      setSubWoMaterialDate(w, step, e.target.dataset.mat, e.target.value);
      saveState();
      return;
    }
    if(e.target.id==='subWoOperatorSelect'){
      setSubWoOperator(w, step, e.target.value);
      saveState();
      return;
    }
  });
  wrap.addEventListener('input', function(e){
    if(e.target.id==='subWoNoteInput'){
      setSubWoNote(w, step, e.target.value);
      saveState();
      return;
    }
  });
  wrap.addEventListener('click', function(e){
    if(e.target.id==='subWoBackBtn'){ ui.subWoStep=null; render(); return; }
    if(e.target.id==='printSubWoDetailBtn'){ printSubWorkOrder(w, step); return; }
    if(e.target.id==='exportSubWoIssueDetailBtn'){ exportSubWoIssueExcel(w, step); return; }
    if(e.target.id==='saveSubWoIssueBtn'){ openSaveSubWoIssueModal(w, step); return; }
  });
  return wrap;
}
function openMaterialRequisitionModal(w){
  const p = productById(w.productId);
  let rows='';
  p.bom.forEach(function(c, i){
    const mat = materialById(c.materialId);
    const need = bomLineRequirement(p, c, w.targetQty);
    const short = need > mat.stock;
    rows += '<tr><td class="num mono">'+(i+1)+'</td><td class="mono">'+mat.id+'</td><td>'+esc(mat.name)+'</td>'+
      '<td class="num mono"'+(short?' style="color:var(--critical);font-weight:700"':'')+'>'+fmtNum(need)+' '+mat.unit+'</td>'+
      '<td class="num mono">'+fmtNum(mat.stock)+' '+mat.unit+'</td></tr>';
  });
  const anyShort = p.bom.some(function(c){ const mat=materialById(c.materialId); const need=bomLineRequirement(p, c, w.targetQty); return need>mat.stock; });
  openModal('ใบเบิกวัตถุดิบ — '+w.id,
    '<p class="helptext">รายการวัตถุดิบตามสูตรการผลิตของ '+esc(p.name)+' × '+fmtNum(w.targetQty)+' '+p.unit+' — กดยืนยันเพื่อตัดสต็อกวัตถุดิบในคลังวัตถุดิบโดยอัตโนมัติ</p>'+
    (anyShort? '<div class="empty-locked" style="border-color:var(--critical);color:var(--critical)">⚠ มีวัตถุดิบไม่พอในคลังบางรายการ (ตัวเลขสีแดง) ระบบจะตัดสต็อกลงเหลือ 0 สำหรับรายการนั้น</div>' : '')+
    '<div class="table-wrap" style="margin-top:10px"><table><thead><tr><th class="th-num">ลำดับ</th><th>รหัส</th><th>วัตถุดิบ</th><th class="th-num">จำนวนที่ต้องเบิก</th><th class="th-num">คงเหลือในคลัง</th></tr></thead><tbody>'+rows+'</tbody></table></div>',
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn primary" id="confirmRequisitionBtn">✓ ยืนยัน (ตัดสต็อกอัตโนมัติ)</button>'
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  document.getElementById('confirmRequisitionBtn').addEventListener('click', function(){
    startWorkOrder(w);
    closeModal(); render();
  });
}
// Bulk "เบิกวัตถุดิบ" for the whole WO at once — issues every sub-WO-step that hasn't already had
// its own material issue saved (see issueSubWoMaterial), so this stays a safe shortcut alongside
// the per-step "บันทึกใบเบิกจ่ายวัตถุดิบ" flow: a step already issued individually is simply
// skipped here, never double-deducted.
function startWorkOrder(w){
  const already = woActiveSteps(w).every(function(s){ return subWoMaterialIssued(w, s); });
  if(already && w.started) return;
  woActiveSteps(w).forEach(function(s){ issueSubWoMaterial(w, s); });
  w.started = true; w.status='กำลังผลิต';
  saveState();
  toast('เบิกวัตถุดิบและตัดสต็อกสำหรับ '+w.id+' เรียบร้อย — เริ่มเดินไลน์แล้ว','good');
}
function printMaterialRequisition(w){
  const p = productById(w.productId);
  let rows='';
  p.bom.forEach(function(c, i){
    const mat = materialById(c.materialId);
    const need = bomLineRequirement(p, c, w.targetQty);
    rows += '<tr><td>'+(i+1)+'</td><td>'+esc(mat.id)+'</td><td>'+esc(mat.name)+'</td><td class="num mono">'+fmtNum(need)+' '+mat.unit+'</td></tr>';
  });
  const html =
    '<div class="print-header"><div><h2>ใบเบิกวัตถุดิบ (Material Requisition)</h2><div>RST ASIA — Smart MRP &amp; BOM สูตรการผลิต</div></div>'+
    '<div style="text-align:right"><div class="mono" style="font-size:16px;font-weight:700">'+w.id+'</div><div>Lot No. '+esc(w.lotNo)+'</div><div>วันที่พิมพ์: '+fmtDateThai(TODAY)+'</div></div></div>'+
    '<table class="print-table"><tr><th style="width:25%">สินค้า</th><td>'+esc(p.name)+' ('+p.id+')</td><th style="width:20%">จำนวนเป้าหมาย</th><td>'+fmtNum(w.targetQty)+' '+p.unit+'</td></tr></table>'+
    '<h4 style="margin:14px 0 4px">รายการวัตถุดิบที่ต้องเบิกตามสูตรการผลิต</h4>'+
    '<table class="print-table"><thead><tr><th>ลำดับ</th><th>รหัส</th><th>วัตถุดิบ</th><th>จำนวน</th></tr></thead><tbody>'+rows+'</tbody></table>'+
    '<div class="sign-row">'+
    '<div class="sign-box">ลงชื่อผู้เบิก<br>วันที่ ______ / ______ / ______</div>'+
    '<div class="sign-box">ลงชื่อผู้จ่ายของ (คลังวัตถุดิบ)<br>วันที่ ______ / ______ / ______</div></div>';
  document.getElementById('print-area').innerHTML = html;
  window.print();
}
function printWorkOrder(w){
  const p = productById(w.productId);
  const html =
    '<div class="print-header"><div><h2>ใบสั่งผลิต (Work Order)</h2><div>RST ASIA — Smart MRP &amp; BOM สูตรการผลิต</div></div>'+
    '<div style="text-align:right"><div class="mono" style="font-size:16px;font-weight:700">'+w.id+'</div><div>Lot No. '+esc(w.lotNo)+'</div><div>วันที่พิมพ์: '+fmtDateThai(TODAY)+'</div></div></div>'+
    '<table class="print-table"><tr><th style="width:25%">สินค้า</th><td>'+esc(p.name)+' ('+p.id+')</td><th style="width:20%">จำนวนเป้าหมาย</th><td>'+fmtNum(w.targetQty)+' '+p.unit+'</td></tr>'+
    '<tr><th>วันที่สร้าง WO</th><td>'+fmtDateThai(w.created)+'</td><th>กำหนดส่งมอบ</th><td>'+fmtDateThai(w.due)+'</td></tr>'+
    '<tr><th>สถานะ</th><td colspan="3">'+w.status+'</td></tr></table>'+
    '<h4 style="margin:14px 0 4px">ตารางเบิกวัตถุดิบแยกตามขั้นตอนการผลิต (Routing)</h4>'+
    routingTable(p, w.targetQty)+
    '<h4 style="margin:14px 0 4px">QC Checklist</h4>'+
    '<table class="print-table"><tr><td>☐ ตรวจสอบขนาด/ความหนาเหล็กตามแบบ</td><td>☐ ตรวจสอบแนวเชื่อมและความแข็งแรงโครงสร้าง</td></tr>'+
    '<tr><td>☐ ตรวจสอบระบบไฮดรอลิก (รอยรั่ว/แรงดัน)</td><td>☐ ตรวจสอบสีพ่นและการเคลือบผิว</td></tr>'+
    '<tr><td>☐ ทดสอบการประกอบและช่วงชักใช้งาน</td><td>☐ บันทึกจำนวนของเสีย (Defects)</td></tr></table>'+
    '<div class="sign-row" style="grid-template-columns:1fr 1fr 1fr">'+
    '<div class="sign-box">ลงชื่อหัวหน้ากะ<br>วันที่ ______ / ______ / ______</div>'+
    '<div class="sign-box">ลงชื่อช่างผู้รับผิดชอบ<br>วันที่ ______ / ______ / ______</div>'+
    '<div class="sign-box">ลงชื่อผู้จัดการโรงงาน<br>วันที่ ______ / ______ / ______</div></div>';
  document.getElementById('print-area').innerHTML = html;
  window.print();
}
function printSubWorkOrder(w, step){
  const p = productById(w.productId);
  const subId = subWoId(w, step);
  const lines = p.bom.filter(function(c){ return (c.steps||[]).indexOf(step)!==-1; });
  let partsRows = '';
  lines.forEach(function(c, i){
    const mat = materialById(c.materialId);
    const need = bomLineRequirement(p, c, w.targetQty);
    partsRows += '<tr><td>'+(i+1)+'</td><td>'+esc(mat.id)+'</td><td>'+esc(mat.name)+'</td><td class="num mono">'+fmtNum(need)+' '+mat.unit+'</td></tr>';
  });
  const done = producedByStep(w.id, step);
  const defect = defectByStep(w.id, step);
  const html =
    '<div class="print-header"><div><h2>ใบสั่งผลิตย่อย (Sub Work Order)</h2><div>RST ASIA — Smart MRP &amp; BOM สูตรการผลิต</div></div>'+
    '<div style="text-align:right"><div class="mono" style="font-size:16px;font-weight:700">'+subId+'</div><div>อ้างอิงใบสั่งผลิต '+w.id+'</div><div>Lot No. '+esc(w.lotNo)+'</div><div>วันที่พิมพ์: '+fmtDateThai(TODAY)+'</div></div></div>'+
    '<table class="print-table"><tr><th style="width:25%">สินค้า</th><td>'+esc(p.name)+' ('+p.id+')</td><th style="width:20%">ขั้นตอนผลิต</th><td>'+esc(step)+'</td></tr>'+
    '<tr><th>จำนวนเป้าหมาย</th><td>'+fmtNum(w.targetQty)+' '+p.unit+'</td><th>ผลิตแล้ว (ขั้นตอนนี้)</th><td>'+fmtNum(done)+' '+p.unit+(defect? ' (ของเสีย '+fmtNum(defect)+')':'')+'</td></tr>'+
    '<tr><th>กำหนดส่งมอบ</th><td colspan="3">'+fmtDateThai(w.due)+'</td></tr></table>'+
    '<h4 style="margin:14px 0 4px">วัตถุดิบ/ชิ้นส่วนที่ต้องเบิกสำหรับขั้นตอนนี้</h4>'+
    '<table class="print-table"><thead><tr><th>ลำดับ</th><th>รหัส</th><th>วัตถุดิบ</th><th>จำนวน</th></tr></thead><tbody>'+(partsRows||'<tr><td colspan="4" class="helptext">— ไม่มีวัตถุดิบเฉพาะขั้นตอนนี้ —</td></tr>')+'</tbody></table>'+
    '<div class="sign-row">'+
    '<div class="sign-box">ลงชื่อช่างผู้ปฏิบัติงาน<br>วันที่ ______ / ______ / ______</div>'+
    '<div class="sign-box">ลงชื่อหัวหน้ากะ (ตรวจรับ)<br>วันที่ ______ / ______ / ______</div></div>';
  document.getElementById('print-area').innerHTML = html;
  window.print();
}
// Material issue slip ("ใบจ่ายสินค้า") for ONE sub-WO/step, exported as an Excel file matching the
// company's Template_ใบจ่ายสินค้า.xlsx column layout exactly (Round J) — replaces the old HTML/print
// version (printSubWoMaterialIssue) now that "บันทึกใบจ่าย" is the button of record for this document;
// the sub-WO id itself doubles as the issue-slip number since there's no separate slip-numbering
// sequence in this system.
const SUB_WO_ISSUE_HEADERS = ['วันที่','เปลี่ยนลำดับ','PIC','สถานที่จ่ายสินค้า','โรงงานปลายทาง','เลขที่ใบจ่ายสินค้า','โครงการ','ลำดับงาน','No','รหัสสินค้าจากคำสั่งงาน','รหัสสินค้า','ชื่อสินค้า','จำนวน','หมายเหตุ','หมายเลข Serial/Lot'];
function subWoIssueRows(w, step){
  const ctx = subWoStepContext(w, step);
  const info = w.stepIssue && w.stepIssue[step];
  const dateStr = info && info.issuedAt ? info.issuedAt : TODAY;
  const subId = subWoId(w, step);
  const issuedIds = w.issuedMaterialIds || [];
  // Round K: only lines that have ACTUALLY been withdrawn so far go on the slip — with partial
  // issuance now possible, some of this step's BOM lines may still be pending and shouldn't appear
  // on the printed/exported ใบจ่ายสินค้า as if they'd already left the warehouse.
  const issuedLines = ctx.lines.filter(function(l){ return l.mat && issuedIds.indexOf(l.mat.id)!==-1; });
  return issuedLines.map(function(l, i){
    return [
      dateStr, i+1, subWoOperator(w,step)||'', 'คลังวัตถุดิบ', 'RST ASIA', subId, '', step, i+1,
      w.productId, l.mat.id, l.mat.name, l.need, subWoNote(w,step)||'', w.lotNo||'',
    ];
  });
}
function exportSubWoIssueExcel(w, step){
  if(!xlsxReady()) return;
  const rows = subWoIssueRows(w, step);
  if(!rows.length) return toast('ยังไม่มีวัตถุดิบที่เบิกจริงสำหรับขั้นตอนนี้','warning');
  const ws = XLSX.utils.aoa_to_sheet([SUB_WO_ISSUE_HEADERS].concat(rows));
  ws['!cols'] = SUB_WO_ISSUE_HEADERS.map(function(){ return {wch:16}; });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, subWoId(w,step).slice(0,31));
  XLSX.writeFile(wb, 'ใบจ่ายสินค้า_'+subWoId(w,step)+'.xlsx');
}

/* ======================= VIEW: KANBAN (ติดตามหน้างาน) ======================= */
// Kanban board rows are now the REAL configured production steps (state.productionSteps, set at
// Settings > ขั้นตอนผลิต) rather than a separate hardcoded pipeline — see renderKanban(). QC is
// always the last entry (enforced elsewhere: activeSteps() always appends it), so it doubles as the
// row where the "ส่งมอบเข้าคลัง" delivery action appears once that step's target is reached.
function deliverWoToFG(w){
  if(w.deliveredToFG) return;
  const p = productById(w.productId);
  // WIP-tracked items (p.wipItem) are credited incrementally at every QC daily-log entry instead
  // (see the save-log handler on the shop-floor page) — crediting the full targetQty again here
  // would double-count them, so only true finished-goods items get the batch credit at delivery.
  if(!p.wipItem) p.stock += w.targetQty;
  w.deliveredToFG = true;
  w.status = 'เสร็จสิ้น';
}
// Shared production-logging logic used by BOTH the daily shop-floor log page ("today" tab) and the
// Kanban board's per-stage quantity entry (task 5) — both write into the same state.dailyLogs array,
// so progress recorded on either page is immediately visible on the other (and on the WO-grouped
// progress view, task 8). Returns a toast message string, or null if nothing was entered.
function logProduction(woId, step, qty, def){
  qty = qty||0; def = def||0;
  if(qty<=0 && def<=0) return null;
  state.dailyLogs.push({id:'LOG-'+String(state.nextLogSeq++).padStart(4,'0'), date:TODAY, woId:woId, step:step, qty:qty, defect:def});
  const w = woById(woId);
  const net = Math.max(0, qty-def);
  const info = subWoStepInfo(w, step);
  let msg = 'บันทึกผลผลิตแล้ว';
  if(info && info.wipProductId){
    // Extra sub-WO-step linked to its own WIP product code — credits that product's stock directly
    // and tracks completion against the step's OWN target qty, independent of the parent WO.
    const wp = productById(info.wipProductId);
    if(wp){
      if(net>0) wp.stock += net;
      const stepDone = producedByStep(woId, step);
      msg = 'บันทึกผลผลิตแล้ว — เพิ่มสต็อกคลังสินค้าระหว่างทำของ '+wp.id+' '+fmtNum(net)+' '+wp.unit+(stepDone>=(info.targetQty||0)? ' ('+subWoId(w,step)+' ผลิตครบเป้าหมายของขั้นตอนนี้แล้ว)':'');
    }
  } else if(step==='QC'){
    const p = productById(w.productId);
    const fin = finishedQtyOfWO(w);
    if(p.wipItem){
      // WIP-tracked items credit the WIP warehouse stock immediately on every QC log entry — no
      // need to wait for the whole work order to reach its target quantity.
      if(net>0) p.stock += net;
      if(fin>=w.targetQty && !w.deliveredToFG) deliverWoToFG(w);
      msg = 'บันทึกผลผลิตแล้ว — เพิ่มสต็อกคลังสินค้าระหว่างทำ '+fmtNum(net)+' '+p.unit+(fin>=w.targetQty?' ('+w.id+' ผลิตครบเป้าหมายแล้ว)':'');
    } else if(fin>=w.targetQty && !w.deliveredToFG){
      deliverWoToFG(w);
      msg = w.id+' ผลิตครบเป้าหมาย — เพิ่มสต็อกสินค้าสำเร็จรูป '+fmtNum(w.targetQty)+' '+p.unit;
    }
  }
  saveState();
  return msg;
}
/* Round K: per-log "รับเข้าคลัง Ecount" push — QC is always the LAST production step (see the note
   on renderKanban below), so a QC log entry is the point a batch's finished/WIP output is considered
   received into stock; the physical stock credit already happens synchronously inside logProduction
   above (matching the same synchronous-action / async-ECOUNT-push split used for material issue —
   see pushMaterialIssueToEcount) — this only handles pushing that record to ECOUNT and tracking
   whether the push succeeded, via a flag on the log record itself (l.ecountReceiveSynced) so the
   history tab can show a "บันทึก"/"✓ ส่งแล้ว" state per row. */
const ECOUNT_RECEIVE_HEADERS = ['วันที่','เลขที่ใบสั่งผลิต','ขั้นตอนผลิต','รหัสสินค้า','ชื่อสินค้า','จำนวนที่ผลิต','ของเสีย','จำนวนรับเข้าคลัง (สุทธิ)','หน่วย'];
function pushProductionReceiveToEcount(log){
  const w = woById(log.woId);
  const p = w ? productById(w.productId) : null;
  if(!w || !p) return toast('ไม่พบใบสั่งผลิตหรือสินค้าของรายการนี้','critical');
  const net = Math.max(0, (log.qty||0)-(log.defect||0));
  const rows = [[log.date, w.id, log.step, p.id, p.name, log.qty, log.defect||0, net, p.unit]];
  function markSynced(msg, kind){
    log.ecountReceiveSynced = true;
    saveState();
    toast(msg, kind||'good');
    render();
  }
  if(apiConfigured()){
    fetch(config.sheetApiUrl, { method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'}, body: JSON.stringify({action:'ecountProductionReceive', logId:log.id, woId:w.id, step:log.step, headers:ECOUNT_RECEIVE_HEADERS, rows:rows}) })
      .then(function(r){ return r.json(); })
      .then(function(res){ markSynced(res.ok? 'บันทึกรับเข้าคลัง '+log.id+' และส่งข้อมูลเข้า ECOUNT แล้ว' : 'บันทึกรับเข้าคลังแล้ว แต่ ECOUNT แจ้งว่า: '+res.message, res.ok?'good':'warning'); })
      .catch(function(err){ markSynced('บันทึกรับเข้าคลังแล้ว แต่เชื่อมต่อ ECOUNT ไม่สำเร็จ: '+err, 'warning'); });
  } else {
    markSynced('บันทึกรับเข้าคลัง '+log.id+' แล้ว (ยังไม่ได้เชื่อมต่อ ECOUNT — ไปที่ตั้งค่า > การเชื่อมต่อ เพื่อเชื่อมจริง)', 'good');
  }
}
function renderKanban(){
  const wrap = document.createElement('div');
  const editable = canEdit('kanban');
  const openWOs = state.workOrders.filter(function(w){ return w.status!=='เสร็จสิ้น' || !w.deliveredToFG; });
  const queued = openWOs.filter(function(w){ return !w.started; });
  const started = openWOs.filter(function(w){ return w.started; });
  // QC is always the last entry of state.productionSteps (enforced elsewhere: activeSteps() always
  // appends it, and it can't be deleted from Settings) — reused here as the row where the delivery
  // action appears, instead of a separate "ส่งมอบเข้าคลัง" stage after it.
  const lastGlobalStep = state.productionSteps[state.productionSteps.length-1];

  const card = el('<div class="card"></div>');
  card.appendChild(el('<div class="card-head"><div><h2>ติดตามหน้างาน (Kanban)</h2></div></div>'));
  wrap.appendChild(card);

  // ---- Queue row (not started — no sub-WO step has had its materials issued yet, so it doesn't
  // belong to any step-row yet) ----
  const queueRow = el('<div style="margin-bottom:18px"></div>');
  queueRow.appendChild(el('<div class="kanban-col-head" style="border-bottom:1px solid var(--border);padding:2px 4px 8px;margin-bottom:8px"><b>รอเริ่มผลิต</b><span class="pill neutral">'+queued.length+'</span></div>'));
  const queueBoard = el('<div class="kanban-board"></div>');
  if(!queued.length) queueBoard.appendChild(el('<p class="helptext" style="padding:6px">— ไม่มี —</p>'));
  queued.forEach(function(w){
    const p = productById(w.productId);
    const col = el('<div class="kanban-col"></div>');
    const box = el(
      '<div class="kanban-card" data-wo="'+w.id+'">'+
      '<button type="button" class="btn-link mono wo-id" data-act="open-wo" data-wo="'+w.id+'" style="display:block;background:none;border:none;padding:0;color:var(--accent);font-weight:700;cursor:pointer;text-decoration:underline;font-size:inherit;text-align:left">'+esc(w.id)+'</button>'+
      '<div class="prod-name">'+esc(p.id)+' — '+esc(p.name)+'</div>'+
      '<div class="mono" style="font-size:11.5px;color:var(--text-secondary)">Lot No. '+esc(w.lotNo)+'</div>'+
      '</div>'
    );
    // Material withdrawal now happens per sub-WO-step from the WO detail page (see Round C) and
    // auto-starts the WO the moment any step is issued — so no "เบิกวัตถุดิบ+เริ่มผลิต" button lives
    // here anymore; just point at where that action actually is.
    box.appendChild(el('<p class="helptext" style="margin-top:6px">ไปเบิกวัตถุดิบทีละขั้นตอนที่หน้า "ใบสั่งผลิต (WO)" เพื่อเริ่มผลิต — การ์ดนี้จะไปแสดงในแถวขั้นตอนนั้นให้อัตโนมัติทันทีที่เบิกขั้นตอนแรก</p>'));
    col.appendChild(box);
    queueBoard.appendChild(col);
  });
  queueRow.appendChild(queueBoard);
  wrap.appendChild(queueRow);

  // ---- One row PER CONFIGURED PRODUCTION STEP (state.productionSteps) — a started WO's card shows
  // up independently in EVERY step-row it currently has open (per its own real routing, woActiveSteps),
  // not just a single "current stage"; it drops out of a (non-final) step's row once that step's own
  // target is reached, and stays in the final (QC) row — offering delivery once ready — until delivered.
  state.productionSteps.forEach(function(step){
    const isLast = step===lastGlobalStep;
    const entries = started.filter(function(w){ return woActiveSteps(w).indexOf(step)!==-1; })
      .map(function(w){ return { w:w, ctx: subWoStepContext(w, step) }; })
      .filter(function(e){ return isLast? !e.w.deliveredToFG : producedByStep(e.w.id, step)<e.ctx.targetQty; });
    const stageRow = el('<div style="margin-bottom:18px"></div>');
    stageRow.appendChild(el('<div class="kanban-col-head" style="border-bottom:1px solid var(--border);padding:2px 4px 8px;margin-bottom:8px"><b>'+esc(step)+'</b><span class="pill neutral">'+entries.length+'</span></div>'));
    const stageBoard = el('<div class="kanban-board"></div>');
    if(!entries.length) stageBoard.appendChild(el('<p class="helptext" style="padding:6px">— ไม่มี —</p>'));
    entries.forEach(function(entry){
      const w = entry.w, ctx = entry.ctx;
      const done = producedByStep(w.id, step);
      const pct = ctx.targetQty? Math.min(100, Math.round(done/ctx.targetQty*100)) : 0;
      const canDeliver = done>=ctx.targetQty;
      const col = el('<div class="kanban-col"></div>');
      const box = el(
        '<div class="kanban-card" data-wo="'+w.id+'" data-step="'+esc(step)+'">'+
        '<button type="button" class="btn-link mono wo-id" data-act="open-wo" data-wo="'+w.id+'" style="display:block;background:none;border:none;padding:0;color:var(--accent);font-weight:700;cursor:pointer;text-decoration:underline;font-size:inherit;text-align:left">'+esc(w.id)+'</button>'+
        '<div style="font-size:11px;margin:3px 0 2px">ใบสั่งงานย่อย: <button type="button" class="btn-link mono" data-act="open-sub-wo" data-wo="'+w.id+'" data-step="'+esc(step)+'" style="background:var(--accent);border:1px solid var(--border-strong);border-radius:5px;padding:1px 5px;color:#fff;font-weight:700;cursor:pointer;font-size:10.5px">'+esc(subWoId(w, step))+'</button></div>'+
        '<div class="prod-name">'+esc(ctx.product.id)+' — '+esc(ctx.product.name)+(ctx.isExtra? ' <span class="helptext">🔗 '+esc(w.productId)+'</span>':'')+'</div>'+
        '<div class="mono" style="font-size:11.5px;color:var(--text-secondary)">Lot No. '+esc(w.lotNo)+'</div>'+
        '<div style="font-size:11.5px;margin-top:4px;display:flex;align-items:center;gap:5px;flex-wrap:wrap">วันที่เริ่มผลิต: '+
          (editable? '<input type="date" class="kanbanStartDateInput" data-wo="'+w.id+'" value="'+esc(w.startDate||'')+'" style="padding:2px 4px;border-radius:5px;border:1px solid var(--border-strong);background:var(--surface);font-size:11px"/>'
            : '<span class="mono">'+(w.startDate? fmtDateThai(w.startDate) : '—')+'</span>')+
        '</div>'+
        '<div class="prog-bar"><i style="width:'+pct+'%"></i></div>'+
        '<div class="mono qty-row" style="font-size:11.5px">ผลิตแล้ว<span>'+fmtNum(done)+' / '+fmtNum(ctx.targetQty)+' '+esc(ctx.product.unit)+' ('+pct+'%)</span></div>'+
        '</div>'
      );
      if(editable){
        if(!isLast || !canDeliver){
          box.appendChild(el(
            '<div class="qty-row" style="margin-top:8px;gap:5px;align-items:center;justify-content:flex-start">'+
              '<input type="number" min="0" class="kanbanQtyInput" data-wo="'+w.id+'" data-stage="'+esc(step)+'" style="width:56px;padding:4px 5px;border-radius:5px;border:1px solid var(--border-strong);background:var(--surface);font-size:11.5px" placeholder="จำนวน"/>'+
              '<button type="button" class="btn sm" data-act="kanban-plus20" data-wo="'+w.id+'" data-stage="'+esc(step)+'">+20</button>'+
              '<button type="button" class="btn sm primary" data-act="kanban-save-qty" data-wo="'+w.id+'" data-stage="'+esc(step)+'">บันทึก</button>'+
            '</div>'
          ));
        }
        if(isLast){
          box.appendChild(el('<div class="btn-row"><button type="button" class="btn sm primary" data-act="kanban-deliver" data-wo="'+w.id+'" '+(canDeliver?'':'disabled title="ยังบันทึกผลผลิตผ่าน QC ไม่ครบเป้าหมาย"')+'>✓ ส่งมอบเข้าคลัง</button></div>'));
        }
      }
      col.appendChild(box);
      stageBoard.appendChild(col);
    });
    stageRow.appendChild(stageBoard);
    wrap.appendChild(stageRow);
  });

  if(!editable) wrap.appendChild(el('<div class="empty-locked" style="margin-top:14px">🔒 บทบาทปัจจุบันดูข้อมูลได้อย่างเดียว — สลับเป็น "ฝ่ายผลิต", "หัวหน้ากะ" หรือ "ผู้จัดการโรงงาน" เพื่อบันทึกผลผลิต</div>'));

  wrap.addEventListener('click', function(e){
    const openWoBtn = e.target.closest('[data-act="open-wo"]');
    if(openWoBtn){
      ui.view = 'wo';
      ui.woDetailId = openWoBtn.dataset.wo;
      ui.subWoStep = null;
      render();
      return;
    }
    const openSubWoBtn = e.target.closest('[data-act="open-sub-wo"]');
    if(openSubWoBtn){
      ui.view = 'wo';
      ui.woDetailId = openSubWoBtn.dataset.wo;
      ui.subWoStep = openSubWoBtn.dataset.step;
      render();
      return;
    }
    const deliverBtn = e.target.closest('[data-act="kanban-deliver"]');
    if(deliverBtn){
      const w = woById(deliverBtn.dataset.wo);
      const p = productById(w.productId);
      const fin = finishedQtyOfWO(w);
      if(fin<w.targetQty) return toast('ยังบันทึกผลผลิตผ่าน QC ไม่ครบเป้าหมาย ('+fmtNum(fin)+' / '+fmtNum(w.targetQty)+')','critical');
      deliverWoToFG(w);
      saveState(); render();
      toast(p.wipItem? w.id+' ปิดงานแล้ว — สต็อกคลังสินค้าระหว่างทำถูกบันทึกไว้แล้วตอนบันทึกผลผลิตรายวัน' : w.id+' ส่งมอบเข้าคลังสินค้าสำเร็จรูปแล้ว — เพิ่มสต็อก '+fmtNum(w.targetQty)+' '+p.unit,'good');
      return;
    }
    const plus20Btn = e.target.closest('[data-act="kanban-plus20"]');
    if(plus20Btn){
      const inp = wrap.querySelector('.kanbanQtyInput[data-wo="'+plus20Btn.dataset.wo+'"][data-stage="'+plus20Btn.dataset.stage+'"]');
      if(inp) inp.value = (parseFloat(inp.value)||0)+20;
      return;
    }
    const saveQtyBtn = e.target.closest('[data-act="kanban-save-qty"]');
    if(saveQtyBtn){
      const woId = saveQtyBtn.dataset.wo, stage = saveQtyBtn.dataset.stage;
      const inp = wrap.querySelector('.kanbanQtyInput[data-wo="'+woId+'"][data-stage="'+stage+'"]');
      const qty = parseFloat(inp && inp.value)||0;
      const msg = logProduction(woId, stage, qty, 0);
      if(!msg) return toast('กรุณากรอกจำนวนที่ผลิตได้','critical');
      const w = woById(woId);
      toast(finishedQtyOfWO(w)>=w.targetQty? msg+' — '+w.id+' ผลิตครบเป้าหมายแล้ว':msg, 'good');
      render();
      return;
    }
  });
  wrap.addEventListener('change', function(e){
    if(e.target.classList.contains('kanbanStartDateInput')){
      const w = woById(e.target.dataset.wo);
      if(w){ w.startDate = e.target.value; saveState(); }
      return;
    }
  });

  return wrap;
}

/* ======================= VIEW: SHOP FLOOR DAILY LOG ======================= */
function renderShopfloor(){
  const wrap = document.createElement('div');
  const editable = canEdit('shopfloor');
  const tabs = el('<div class="tabs-row"><button class="tab-btn'+(ui.shopTab==='today'?' active':'')+'" data-tab="today">บันทึกผลผลิตวันนี้</button><button class="tab-btn'+(ui.shopTab==='byWO'?' active':'')+'" data-tab="byWO">สรุปตามใบสั่งงานหลัก</button><button class="tab-btn'+(ui.shopTab==='history'?' active':'')+'" data-tab="history">ประวัติย้อนหลัง</button></div>');
  wrap.appendChild(tabs);

  if(ui.shopTab==='today'){
    const card = el('<div class="card"></div>');
    card.appendChild(el('<div class="card-head"><div><h2>บันทึกยอดผลผลิตรายวัน — '+fmtDateThai(TODAY)+'</h2></div></div>'));
    const tw = document.createElement('div'); tw.className='table-wrap';
    let rows=''; let rowIdx=0;
    state.workOrders.filter(function(w){ return w.started && w.status!=='เสร็จสิ้น'; }).forEach(function(w){
      const p = productById(w.productId);
      woActiveSteps(w).forEach(function(s){
        rowIdx++;
        const ctx = subWoStepContext(w, s);
        const done = producedByStep(w.id, s);
        const backlog = Math.max(0, ctx.targetQty-done);
        rows += '<tr><td class="num mono">'+rowIdx+'</td><td class="mono">'+esc(w.id)+'</td><td class="mono">'+esc(ctx.product.id)+'</td><td style="max-width:220px">'+esc(ctx.product.name)+(ctx.isExtra? ' <span class="helptext">🔗 '+esc(p.id)+'</span>':'')+'</td><td>'+s+'</td>'+
          '<td class="num mono">'+fmtNum(ctx.targetQty)+'</td><td class="num mono">'+fmtNum(done)+'</td>'+
          '<td class="num mono'+(backlog>0?' backlog-hi':'')+'">'+fmtNum(backlog)+'</td>'+
          (editable? '<td><input type="number" min="0" class="dailyQtyInput" data-wo="'+w.id+'" data-step="'+s+'" style="width:76px;padding:5px 6px;border-radius:6px;border:1px solid var(--border-strong);background:var(--surface)" placeholder="จำนวน"/></td>'+
          '<td><input type="number" min="0" class="dailyDefInput" data-wo="'+w.id+'" data-step="'+s+'" style="width:64px;padding:5px 6px;border-radius:6px;border:1px solid var(--border-strong);background:var(--surface)" placeholder="เสีย"/></td>'+
          '<td><button class="btn sm primary" data-act="save-log" data-wo="'+w.id+'" data-step="'+s+'">บันทึก</button></td>' : '<td colspan="3"></td>')+
          '</tr>';
      });
    });
    if(!rows) rows = '<tr><td colspan="11" class="helptext" style="padding:16px">ไม่มีใบสั่งผลิตที่เริ่มเดินไลน์ในขณะนี้</td></tr>';
    tw.innerHTML = '<table><thead><tr><th class="th-num">ลำดับ</th><th>เลขที่ใบสั่งผลิต</th><th>Product SKU</th><th>รายการสินค้า</th><th>ขั้นตอนผลิต</th><th class="th-num">เป้าหมาย</th><th class="th-num">ผลิตแล้ว</th><th class="th-num">ค้างผลิต</th><th class="th-center">จำนวนวันนี้</th><th class="th-center">ของเสีย</th><th></th></tr></thead><tbody>'+rows+'</tbody></table>';
    card.appendChild(tw);
    if(!editable) card.appendChild(el('<div class="empty-locked">🔒 บทบาทปัจจุบันดูข้อมูลได้อย่างเดียว — สลับเป็น "ฝ่ายผลิต", "หัวหน้ากะ" หรือ "ผู้จัดการโรงงาน" เพื่อบันทึกยอดผลผลิต</div>'));
    wrap.appendChild(card);
  } else if(ui.shopTab==='byWO'){
    // WO-grouped % progress view — sourced from the SAME state.dailyLogs array that both this
    // page's "today" tab AND the Kanban board's per-stage quantity entry write into, so entries
    // recorded on either page show up here automatically.
    const card = el('<div class="card"></div>');
    card.appendChild(el('<div class="card-head"><div><h2>สรุปความคืบหน้าตามใบสั่งงานหลัก</h2></div></div>'));
    const relevantWOs = state.workOrders.filter(function(w){ return w.started; }).slice().reverse();
    if(!relevantWOs.length){
      card.appendChild(el('<p class="helptext" style="padding:16px">ยังไม่มีใบสั่งผลิตที่เริ่มเดินไลน์</p>'));
    } else {
      relevantWOs.forEach(function(w){
        const p = productById(w.productId);
        const fin = finishedQtyOfWO(w);
        const overallPct = w.targetQty? Math.min(100, Math.round(fin/w.targetQty*100)) : 0;
        const box = el('<div class="card" style="margin-top:12px;background:var(--surface-2)"></div>');
        box.appendChild(el('<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px"><div><b class="mono">'+esc(w.id)+'</b> — '+esc(p.name)+' <span class="helptext">Lot '+esc(w.lotNo)+'</span></div><span class="pill '+(w.status==='เสร็จสิ้น'?'good':'warning')+'"><span class="dot"></span>'+esc(w.status)+' ('+overallPct+'%)</span></div>'));
        let stepRows='';
        woActiveSteps(w).forEach(function(s){
          const ctx = subWoStepContext(w, s);
          const done = producedByStep(w.id, s);
          const pct = ctx.targetQty? Math.min(100, Math.round(done/ctx.targetQty*100)) : 0;
          stepRows += '<div style="margin-top:9px">'+
            '<div style="display:flex;justify-content:space-between;font-size:12.5px"><span>'+esc(s)+(ctx.isExtra? ' <span class="helptext">🔗 '+esc(ctx.product.id)+'</span>':'')+'</span><span class="mono">'+fmtNum(done)+' / '+fmtNum(ctx.targetQty)+' ('+pct+'%)</span></div>'+
            '<div style="height:6px;border-radius:99px;background:var(--surface-3);overflow:hidden;margin-top:3px"><div style="height:100%;background:var(--accent);width:'+pct+'%"></div></div>'+
          '</div>';
        });
        box.insertAdjacentHTML('beforeend', stepRows);
        card.appendChild(box);
      });
    }
    wrap.appendChild(card);
  } else {
    const card = el('<div class="card"></div>');
    card.appendChild(el('<div class="card-head"><div><h2>ประวัติการบันทึกสะสมย้อนหลัง</h2></div></div>'));
    const tw = document.createElement('div'); tw.className='table-wrap';
    let rows='';
    // Round K: added Product SKU column, and a "รับเข้าคลัง Ecount" column shown ONLY for QC-step
    // rows — QC is always the LAST production step, so that's the point a batch's output is
    // considered received into stock (the stock credit itself already happened at log time in
    // logProduction; this button only pushes/confirms that record to ECOUNT).
    state.dailyLogs.slice().reverse().slice(0,60).forEach(function(l, i){
      const w = woById(l.woId); const p = w? productById(w.productId): null;
      let ecountCell = '—';
      if(l.step==='QC'){
        ecountCell = l.ecountReceiveSynced
          ? '<span class="pill good" style="font-size:10.5px">✓ ส่งเข้า ECOUNT แล้ว</span>'
          : (canEdit('shopfloor') ? '<button type="button" class="btn sm primary" data-act="save-ecount-receive" data-logid="'+esc(l.id)+'">บันทึก</button>' : '<span class="pill neutral" style="font-size:10.5px">ยังไม่บันทึก</span>');
      }
      rows += '<tr><td class="num mono">'+(i+1)+'</td><td class="mono">'+fmtDateThai(l.date)+'</td><td class="mono">'+l.woId+'</td><td class="mono">'+(p?esc(p.id):'-')+'</td><td>'+(p?esc(p.name):'-')+'</td><td>'+esc(l.step)+'</td><td class="num mono">'+fmtNum(l.qty)+'</td><td class="num mono">'+fmtNum(l.defect||0)+'</td><td>'+ecountCell+'</td></tr>';
    });
    tw.innerHTML = '<table><thead><tr><th class="th-num">ลำดับ</th><th>วันที่</th><th>WO</th><th>Product SKU</th><th>สินค้า</th><th>ขั้นตอน</th><th class="th-num">จำนวนที่ผลิต</th><th class="th-num">ของเสีย</th><th>รับเข้าคลัง Ecount</th></tr></thead><tbody>'+rows+'</tbody></table>';
    card.appendChild(tw);
    wrap.appendChild(card);
  }

  wrap.addEventListener('click', function(e){
    const tabBtn = e.target.closest('[data-tab]');
    if(tabBtn){ ui.shopTab = tabBtn.dataset.tab; render(); return; }
    const saveBtn = e.target.closest('[data-act="save-log"]');
    if(saveBtn){
      const woId = saveBtn.dataset.wo, step = saveBtn.dataset.step;
      const qtyInput = wrap.querySelector('.dailyQtyInput[data-wo="'+woId+'"][data-step="'+step+'"]');
      const defInput = wrap.querySelector('.dailyDefInput[data-wo="'+woId+'"][data-step="'+step+'"]');
      const qty = parseFloat(qtyInput.value)||0;
      const def = parseFloat(defInput.value)||0;
      const msg = logProduction(woId, step, qty, def);
      if(!msg) return toast('กรุณากรอกจำนวนที่ผลิตได้','critical');
      toast(msg,'good');
      render();
      return;
    }
    const ecountBtn = e.target.closest('[data-act="save-ecount-receive"]');
    if(ecountBtn){
      const log = state.dailyLogs.find(function(l){ return l.id===ecountBtn.dataset.logid; });
      if(log) pushProductionReceiveToEcount(log);
      return;
    }
  });
  return wrap;
}

/* ======================= VIEW: STOCK ======================= */
/* ======================= สต็อกทุกรายการจาก ECOUNT (แท็บในหน้าคลังวัตถุดิบ) =======================
 * มีทุกรหัสในรายงานสินค้าคงคลัง รวมรหัสที่ยังไม่ได้อยู่ในทะเบียนวัตถุดิบหรือสินค้าของระบบนี้ */
const NO_GROUP = 'ยังไม่ระบุกลุ่มใน ECOUNT';
const ALL_STOCK_PAGE = 200;
const allStock = { data:null, key:'', error:'', loading:false, group:'', status:'all', search:'', limit:ALL_STOCK_PAGE };
function allStockKey(){ return state.hubInfo? String(state.hubInfo.fetchedAt) : ''; }
function loadAllStock(){
  if(allStock.loading) return;
  allStock.loading = true; allStock.error = '';
  planningCall({action:'planningStock'}).then(function(res){ allStock.data = res.data; allStock.key = allStockKey(); })
    .catch(function(err){ const m = String(err.message||err); allStock.error = /ไม่รู้จักคำสั่ง/.test(m)? 'หลังบ้านยังเป็นรุ่นเดิม ต้องวาง Code.gs รุ่นใหม่ใน Apps Script แล้วทำให้ใช้งานได้เป็นเวอร์ชันใหม่ก่อน' : m; })
    .then(function(){ allStock.loading = false; if(ui.view==='stock' && ui.stockTab!=='materials') render(); });
}
// รหัสที่เบิกในระบบนี้หลังวันของรายงาน แสดงยอดหลังหักเบิก ให้ตรงกับแท็บวัตถุดิบ
function allStockQty(x){ const h = state.hubInfo && state.hubInfo.items[x.id]; return x.qty-(h && h.used || 0); }
function allStockStatus(x){ const q = allStockQty(x); return q<0? 'neg' : q===0? 'zero' : x.min>0 && q<x.min? 'low' : 'ok'; }
const ALL_STOCK_STATUS = [['all','ทุกสถานะ'],['has','มีของ'],['low','ต่ำกว่าขั้นต่ำ'],['zero','หมด'],['neg','ติดลบ'],['old','ยอดเก่า']];
function allStockMatch(x, status){ const s = allStockStatus(x); return status==='all' || (status==='has'? allStockQty(x)>0 : status==='old'? !!x.oldAt : s===status); }
function allStockRows(ignoreGroup){
  const q = allStock.search.trim().toLowerCase();
  return allStock.data.items.filter(function(x){
    return (ignoreGroup || !allStock.group || (x.group||NO_GROUP)===allStock.group) && allStockMatch(x, allStock.status) && (!q || (x.id+' '+x.name).toLowerCase().indexOf(q)>=0);
  });
}
function qtyText(n){ return n.toLocaleString('th-TH',{maximumFractionDigits:2}); }
function stockTabs(){
  const all = ui.stockTab!=='materials';
  const n = allStock.data? ' ('+fmtNum(allStock.data.items.length)+')' : '';
  return el('<div class="tabs-row"><button class="tab-btn'+(all?' active':'')+'" data-stocktab="all">สต็อกทุกรายการ'+n+'</button><button class="tab-btn'+(all?'':' active')+'" data-stocktab="materials">วัตถุดิบในสูตร & ขอซื้อ</button></div>');
}
function renderAllStock(){
  const wrap = document.createElement('div');
  wrap.appendChild(stockTabs());
  if(!allStock.data || (allStock.key!==allStockKey() && !allStock.error)) loadAllStock();
  if(!allStock.data){
    wrap.appendChild(el('<div class="card"><div class="card-head"><div><h2>'+(allStock.error? 'ดึงสต็อกทุกรายการไม่สำเร็จ' : 'กำลังดึงสต็อกทุกรายการ...')+'</h2><p>'+esc(allStock.error)+'</p></div>'+(allStock.error? '<button class="btn sm" id="allStockRetry">ลองใหม่</button>' : '')+'</div></div>'));
  } else {
    const items = allStock.data.items;
    const noGroup = items.filter(function(x){ return !x.group; }).length;
    wrap.appendChild(hubBar(items, fmtNum(items.length)+' รหัส'+(noGroup? ' ในจำนวนนี้ '+fmtNum(noGroup)+' รหัสยังไม่ระบุกลุ่มใน ECOUNT' : '')));
    const tiles = el('<div class="grid grid-4"></div>');
    tiles.innerHTML = [['all','รายการทั้งหมด',''],['has','มีของ','good'],['low','ต่ำกว่าขั้นต่ำ','warning'],['neg','ติดลบ','critical']].map(function(t){
      return '<div class="stat-tile kpi-filter'+(allStock.status===t[0]?' active':'')+'" data-allstatus="'+t[0]+'"><div class="label">'+t[1]+'</div><div class="value"'+(t[2]? ' style="color:var(--'+t[2]+')"' : '')+'>'+fmtNum(items.filter(function(x){ return allStockMatch(x,t[0]); }).length)+'</div><div class="delta">จาก '+fmtNum(items.length)+' รหัสใน ECOUNT</div></div>'; }).join('');
    wrap.appendChild(tiles);
    const card = el('<div class="card" style="margin-top:16px"><div class="card-head"><div><h2 id="allStockTitle"></h2></div><div class="btn-row"><button class="btn sm" id="allStockCsv">⇩ CSV</button></div></div>'+
      '<div class="form-grid" style="margin:0 16px 12px"><div class="field"><label>กลุ่มสินค้า</label><select id="allStockGroup"></select></div>'+
      '<div class="field"><label>ค้นหา (รหัสหรือชื่อสินค้า)</label><input class="search-input" id="allStockSearch" placeholder="พิมพ์รหัสหรือชื่อสินค้า..." value="'+esc(allStock.search)+'"/></div>'+
      '<div class="field"><label>สถานะ</label><select id="allStockStatus">'+ALL_STOCK_STATUS.map(function(s){ return '<option value="'+s[0]+'"'+(allStock.status===s[0]?' selected':'')+'>'+s[1]+'</option>'; }).join('')+'</select></div></div>'+
      '<div class="table-wrap"></div><div id="allStockMore" style="padding:12px 16px;text-align:center"></div></div>');
    wrap.appendChild(card);
    drawAllStock(card);
  }
  wrap.addEventListener('click', function(e){
    const tile = e.target.closest('[data-allstatus]');
    if(tile){ allStock.status = tile.dataset.allstatus; allStock.limit = ALL_STOCK_PAGE; render(); return; }
    if(e.target.id==='allStockRetry'){ allStock.error=''; loadAllStock(); render(); return; }
    if(e.target.id==='allStockMoreBtn'){ allStock.limit += ALL_STOCK_PAGE; drawAllStock(wrap); return; }
    if(e.target.id==='allStockCsv') showExportModal('stock_all.csv', ['รหัส','ชื่อสินค้า','กลุ่มสินค้า','คงเหลือ','ขั้นต่ำ','ยอดเก่าของวันที่'], allStockRows().map(function(x){ return [x.id,x.name,x.group||NO_GROUP,allStockQty(x),x.min,x.oldAt.slice(0,10)]; }));
  });
  // วาดเฉพาะตาราง ช่องค้นหาจึงไม่หลุดโฟกัสระหว่างพิมพ์
  wrap.addEventListener('input', function(e){ if(e.target.id==='allStockSearch'){ allStock.search = e.target.value; allStock.limit = ALL_STOCK_PAGE; drawAllStock(wrap); } });
  wrap.addEventListener('change', function(e){
    if(e.target.id==='allStockGroup'){ allStock.group = e.target.value; allStock.limit = ALL_STOCK_PAGE; drawAllStock(wrap); }
    if(e.target.id==='allStockStatus'){ allStock.status = e.target.value; allStock.limit = ALL_STOCK_PAGE; render(); }
  });
  return wrap;
}
function drawAllStock(root){
  const count = {}, rows = allStockRows();
  allStockRows(true).forEach(function(x){ const g = x.group||NO_GROUP; count[g] = (count[g]||0)+1; });
  const names = {}; allStock.data.items.forEach(function(x){ names[x.group||NO_GROUP] = 1; });
  const groups = Object.keys(names).sort(function(a,b){ return (a===NO_GROUP)-(b===NO_GROUP) || a.localeCompare(b,'th'); });
  root.querySelector('#allStockGroup').innerHTML = '<option value="">ทุกกลุ่ม ('+fmtNum(allStockRows(true).length)+')</option>'+groups.map(function(g){ return '<option value="'+esc(g)+'"'+(allStock.group===g?' selected':'')+'>'+esc(g)+' ('+fmtNum(count[g]||0)+')</option>'; }).join('');
  root.querySelector('#allStockTitle').textContent = (allStock.group||'สต็อกทุกกลุ่มสินค้า')+' '+fmtNum(rows.length)+' รายการ';
  const pill = { neg:['critical','ติดลบ'], zero:['neutral','หมด'], low:['warning','ต่ำกว่าขั้นต่ำ'], ok:['good','มีของ'] };
  // เรียงตามกลุ่ม และคั่นหัวกลุ่มเมื่อดูทุกกลุ่มพร้อมกัน
  const sorted = allStock.group? rows : groups.reduce(function(out, g){ return out.concat(rows.filter(function(x){ return (x.group||NO_GROUP)===g; })); }, []);
  let last = null;
  root.querySelector('.table-wrap').innerHTML = '<table><thead><tr><th class="th-num">ลำดับ</th><th>รหัส</th><th>ชื่อสินค้า</th><th class="th-num">คงเหลือ</th><th class="th-num">ขั้นต่ำ</th><th>สถานะ</th></tr></thead><tbody>'+
    (sorted.slice(0, allStock.limit).map(function(x, i){
      const g = x.group||NO_GROUP, p = pill[allStockStatus(x)], mat = materialById(x.id)||productById(x.id);
      const head = !allStock.group && g!==last? '<tr><td colspan="6" style="background:var(--surface-2);font-weight:700">'+esc(g)+' <span class="helptext">'+fmtNum(count[g])+' รายการ</span></td></tr>' : '';
      last = g;
      return head+'<tr><td class="num mono">'+(i+1)+'</td><td class="mono">'+esc(x.id)+'</td><td>'+esc(x.name||'ไม่มีชื่อในรายงาน')+'</td><td class="num mono" style="font-weight:700">'+qtyText(allStockQty(x))+(mat && mat.unit? ' '+esc(mat.unit) : '')+(x.oldAt? '<div class="helptext" style="margin-top:2px;color:var(--critical);font-weight:400">ยอดเก่า '+hubStampText(x.oldAt)+'</div>' : '')+'</td>'+
        '<td class="num mono">'+(x.min>0? qtyText(x.min) : '-')+'</td><td><span class="pill '+p[0]+'"><span class="dot"></span>'+p[1]+'</span></td></tr>';
    }).join('') || '<tr><td colspan="6" class="helptext" style="padding:16px">ไม่พบรายการตามเงื่อนไขนี้</td></tr>')+'</tbody></table>';
  root.querySelector('#allStockMore').innerHTML = sorted.length>allStock.limit? '<button class="btn sm" id="allStockMoreBtn">แสดงเพิ่ม (เห็นแล้ว '+fmtNum(allStock.limit)+' จาก '+fmtNum(sorted.length)+')</button>' : '';
}

function renderStock(){
  if(ui.stockTab!=='materials') return renderAllStock();
  const wrap = document.createElement('div');
  wrap.appendChild(stockTabs());
  const editable = canEdit('stock');

  const isAdmin = ui.role==='admin';
  // "จำนวนสั่งซื้อขั้นต่ำ" is a narrower privilege than the general 'stock' edit permission — only
  // the ฝ่ายจัดซื้อ (purchasing) role may set it, gated directly here rather than through canEdit().
  const isPurchasing = ui.role==='purchasing';
  // A material with a matching wipItem product belongs to the คลังสินค้าระหว่างทำ page now —
  // even though the material record is kept internally (BOM cost lookups still resolve by
  // materialId), it must show in exactly ONE warehouse page, never both.
  const visibleMaterials = state.materials.filter(function(m){ return !m.pending && !productById(m.id); });
  const counts = { all: visibleMaterials.length, good:0, warning:0, critical:0 };
  visibleMaterials.forEach(function(m){ counts[stockStatus(m)]++; });
  const filterMeta = [
    {key:'all', label:'รายการทั้งหมด', color:null},
    {key:'good', label:'สถานะปกติ', color:'good'},
    {key:'warning', label:'ถึงจุดสั่งซื้อ', color:'warning'},
    {key:'critical', label:'วิกฤต', color:'critical'},
  ];
  wrap.appendChild(hubBar(visibleMaterials));
  const tiles = el('<div class="grid grid-4"></div>');
  tiles.innerHTML = filterMeta.map(function(f){
    const active = ui.stockFilter===f.key;
    return '<div class="stat-tile kpi-filter'+(active?' active':'')+'" data-stockfilter="'+f.key+'">'+
      '<div class="label">'+esc(f.label)+'</div>'+
      '<div class="value"'+(f.color?' style="color:var(--'+f.color+')"':'')+'>'+counts[f.key]+'</div>'+
      '<div class="delta">รายการวัตถุดิบ</div></div>';
  }).join('');
  wrap.appendChild(tiles);

  const searchQ = (ui.stockSearch||'').trim().toLowerCase();
  const filtered = visibleMaterials.filter(function(m){
    if(ui.stockFilter!=='all' && stockStatus(m)!==ui.stockFilter) return false;
    if(ui.stockCatFilter && m.category!==ui.stockCatFilter) return false;
    if(searchQ && m.id.toLowerCase().indexOf(searchQ)===-1 && m.name.toLowerCase().indexOf(searchQ)===-1) return false;
    return true;
  });
  const filteredIds = filtered.map(function(m){ return m.id; });
  const selectedIds = Object.keys(ui.stockSelected).filter(function(id){ return ui.stockSelected[id] && filteredIds.indexOf(id)!==-1; });
  const allFilteredSelected = filtered.length>0 && selectedIds.length===filtered.length;

  const card = el('<div class="card" style="margin-top:16px"></div>');
  card.appendChild(el('<div class="card-head"><div><h2>คลังวัตถุดิบ &amp; ฮาร์ดแวร์</h2></div>'+
    '<div class="btn-row">'+(canEdit('pr')? '<button class="btn sm primary" id="bulkRequestBtn" '+(selectedIds.length? '' : 'disabled')+'>🛒 ขอซื้อที่เลือก ('+selectedIds.length+')</button>' : '')+
    '<button class="btn sm" id="exportStockBtn">⇩ CSV</button><button class="btn sm" id="lineTestBtn">🔔 ทดสอบแจ้งเตือน LINE</button></div></div>'));
  const stockFilterRow = el('<div class="form-grid" style="margin:0 16px 12px"></div>');
  stockFilterRow.innerHTML =
    '<div class="field"><label>ค้นหา (รหัสหรือชื่อวัตถุดิบ)</label><input class="search-input" id="stockSearch" placeholder="พิมพ์รหัสหรือชื่อวัตถุดิบ..." value="'+esc(ui.stockSearch)+'"/></div>'+
    '<div class="field" style="min-width:200px"><label>หมวดหมู่วัตถุดิบ</label><select id="stockCatFilter"><option value="">— ทั้งหมด —</option>'+
      state.materialCategories.map(function(c){ return '<option value="'+esc(c)+'"'+(ui.stockCatFilter===c?' selected':'')+'>'+esc(c)+'</option>'; }).join('')+
      '</select></div>';
  card.appendChild(stockFilterRow);
  const tw = document.createElement('div'); tw.className='table-wrap';
  let rows='';
  filtered.forEach(function(m, i){
    const st = stockStatus(m);
    const eff = effectiveUnitCost(m);
    const hasUnitConversion = !!(m.purchaseUnit && m.purchaseUnit.trim()) || (m.purchaseToUsageRatio && m.purchaseToUsageRatio!==1);
    const costCell = m.bulk? fmtTHB(eff)+'<div class="helptext" style="margin-top:2px">จากแผ่นใหญ่ '+fmtTHB(m.bulk.bulkCost)+'/'+esc(m.bulk.bulkUnit)+'</div>' :
      (hasUnitConversion? fmtTHB(eff)+'<div class="helptext" style="margin-top:2px">แปลงจาก '+fmtTHB(rawPurchaseUnitCost(m))+'/'+esc(m.purchaseUnit||m.unit)+'</div>' : fmtTHB(eff));
    const orderQty = suggestedOrderQty(m);
    const minOrderCell = isPurchasing?
      '<input type="number" min="0" class="mono" data-minorderqty="'+m.id+'" value="'+(m.minOrderQty||0)+'" style="width:66px;padding:3px 4px;border-radius:5px;border:1px solid var(--border-strong);background:var(--surface)"/>' :
      fmtNum(m.minOrderQty||0);
    let actionCell = '';
    if(canEdit('pr')) actionCell += '<button class="btn sm primary" data-act="request" data-id="'+m.id+'" title="ขอซื้อ">🛒 ขอซื้อ</button>';
    if(isAdmin){
      actionCell += '<button class="btn sm" data-act="move-wip" data-id="'+m.id+'" title="ย้ายรหัสนี้ไปคลังสินค้าระหว่างทำ (สร้างสูตรการผลิตของตัวเองได้)">⏳ ย้ายไประหว่างทำ</button>';
      actionCell += '<button class="btn sm danger" data-act="del-material" data-id="'+m.id+'" title="ลบวัตถุดิบ">🗑</button>';
    }
    rows += '<tr><td class="checkbox-cell">'+(canEdit('pr')? '<input type="checkbox" data-stocksel="'+m.id+'" '+(ui.stockSelected[m.id]?'checked':'')+'/>' : '')+'</td><td class="num mono">'+(i+1)+'</td><td class="mono">'+m.id+'</td><td>'+esc(m.name)+'</td>'+
      '<td>'+esc(m.category||'')+'</td>'+
      '<td class="num mono">'+fmtNum(m.stock)+' '+m.unit+hubTagHtml(m.id)+hubOrderHtml(m.id, m.stock>=m.min+m.safety)+'</td>'+
      '<td class="num mono">'+fmtNum(m.min)+(m.hubMin && m.hubMin===m.min? '<div class="helptext" style="margin-top:2px">จาก ECOUNT</div>' : '')+'</td>'+
      '<td class="num">'+minOrderCell+'</td>'+
      '<td class="num mono">'+costCell+'</td>'+
      '<td><span class="pill '+st+'"><span class="dot"></span>'+(st==='good'?'ปกติ':st==='warning'?'ถึงจุดสั่งซื้อ':'วิกฤต')+'</span></td>'+
      '<td class="num mono">'+(orderQty>0? '<span style="font-weight:700;color:var(--critical)">'+fmtNum(orderQty)+' '+m.unit+'</span>' : '—')+'</td>'+
      (actionCell? '<td class="btn-row">'+actionCell+'</td>' : '<td></td>')+
      '</tr>';
  });
  if(!rows) rows = '<tr><td colspan="12" class="helptext" style="padding:16px">ไม่มีวัตถุดิบในสถานะนี้</td></tr>';
  const statusFilterSelect = '<select id="stockStatusFilter" style="margin-left:6px;font-size:11px;padding:1px 3px;border-radius:4px;border:1px solid var(--border-strong);background:var(--surface)">'+
    filterMeta.map(function(f){ return '<option value="'+f.key+'"'+(ui.stockFilter===f.key?' selected':'')+'>'+esc(f.label)+'</option>'; }).join('')+
    '</select>';
  tw.innerHTML = '<table><thead><tr><th class="checkbox-cell">'+(canEdit('pr')&&filtered.length? '<input type="checkbox" id="stockSelectAll" '+(allFilteredSelected?'checked':'')+'/>' : '')+'</th><th class="th-num">ลำดับ</th><th>รหัส</th><th>วัตถุดิบ</th><th>หมวดหมู่วัตถุดิบ</th><th class="th-num">คงเหลือ</th><th class="th-num">Min Stock</th><th class="th-num">สั่งซื้อขั้นต่ำ</th><th class="th-num">ต้นทุน/หน่วยจริง</th><th class="th-center">สถานะ'+statusFilterSelect+'</th><th class="th-num">จำนวนที่ต้องสั่ง</th><th></th></tr></thead><tbody>'+rows+'</tbody></table>';
  card.appendChild(tw);
  if(!editable) card.appendChild(el('<div class="empty-locked">🔒 บทบาทปัจจุบันดูข้อมูลได้อย่างเดียว — สลับเป็น "เจ้าหน้าที่คลัง", "ฝ่ายจัดซื้อ" หรือ "ผู้จัดการโรงงาน" เพื่อขอซื้อ (ปุ่มย้ายไประหว่างทำ/ลบ ใช้ได้เฉพาะบทบาท "ผู้ดูแลระบบ" เท่านั้น)</div>'));
  wrap.appendChild(card);

  wrap.addEventListener('click', function(e){
    const filterBtn = e.target.closest('[data-stockfilter]');
    if(filterBtn){ ui.stockFilter = filterBtn.dataset.stockfilter; render(); return; }
    if(e.target.id==='bulkRequestBtn'){
      if(!selectedIds.length) return;
      selectedIds.forEach(function(id){
        const mat = materialById(id);
        if(!mat) return;
        const qty = Math.max(1, suggestedOrderQty(mat), mat.minOrderQty||0);
        addToPrDraft(id, qty);
      });
      const n = selectedIds.length;
      ui.stockSelected = {};
      saveState(); ui.view='pr'; ui.prTab='draft'; render();
      toast('เพิ่มวัตถุดิบ '+n+' รายการที่เลือกเข้ารายการรอออกใบขอซื้อแล้ว','good');
      return;
    }
    if(e.target.id==='exportStockBtn'){
      const headers=['รหัส','วัตถุดิบ','หมวดหมู่วัตถุดิบ','คงเหลือ','หน่วย','Min Stock','สั่งซื้อขั้นต่ำ','Safety Stock','ต้นทุน/หน่วยจริง','จำนวนที่ต้องสั่ง','ผู้จำหน่าย'];
      showExportModal('raw_material_stock.csv', headers, visibleMaterials.map(function(m){ return [m.id,m.name,m.category,m.stock,m.unit,m.min,m.minOrderQty||0,m.safety,effectiveUnitCost(m).toFixed(2),suggestedOrderQty(m),m.supplier]; }));
      return;
    }
    if(e.target.id==='lineTestBtn'){
      const short = visibleMaterials.filter(function(m){ return stockStatus(m)!=='good'; });
      const msg = short.length===0? 'ไม่มีวัตถุดิบที่ต้องแจ้งเตือนในขณะนี้' :
        '[LINE Notify — จัดซื้อ] แจ้งเตือนวัตถุดิบถึงจุดสั่งซื้อซ้ำ:\n'+short.map(function(m){ return '• '+m.name+' คงเหลือ '+fmtNum(m.stock)+' '+m.unit; }).join('\n');
      openModal('ตัวอย่างข้อความแจ้งเตือน LINE (จำลอง)',
        '<p class="helptext">ตัวอย่างข้อความที่ระบบจะส่งเข้ากลุ่ม LINE Notify ฝ่ายจัดซื้อโดยอัตโนมัติเมื่อเชื่อมต่อ Webhook จริงแล้ว (การสาธิตนี้ไม่ได้ส่งข้อความออกจริง)</p>'+
        '<textarea class="code-block" readonly style="min-height:120px">'+esc(msg)+'</textarea>',
        '<button class="btn primary" id="modalCancel">ปิด</button>');
      document.getElementById('modalCancel').addEventListener('click', closeModal);
      return;
    }
    const btn = e.target.closest('[data-act]'); if(!btn) return;
    const m = materialById(btn.dataset.id); const act = btn.dataset.act;
    if(act==='del-material'){
      openDeleteMaterialConfirm(btn.dataset.id);
      return;
    }
    if(act==='request'){
      const suggested = Math.max(1, suggestedOrderQty(m), m.minOrderQty||0);
      openModal('ขอซื้อวัตถุดิบ — '+m.name,
        '<p class="helptext">รายการนี้จะถูกเพิ่มเข้ารายการรอออกใบขอซื้อที่หน้า "ใบขอซื้อ (PR)" ซึ่งสามารถแก้ไขจำนวนและรวมกับรายการอื่นก่อนออกเป็น PR จริงได้</p>'+
        field('จำนวนที่ขอซื้อ ('+m.unit+')','reqQty','number',suggested),
        '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn primary" id="confirmRequest">เพิ่มเข้ารายการขอซื้อ</button>');
      document.getElementById('modalCancel').addEventListener('click', closeModal);
      document.getElementById('confirmRequest').addEventListener('click', function(){
        const qty = parseFloat(document.getElementById('reqQty').value)||0;
        if(qty<=0) return toast('กรุณาระบุจำนวนที่มากกว่า 0','critical');
        addToPrDraft(m.id, qty);
        closeModal(); ui.view='pr'; ui.prTab='draft'; render();
        toast('เพิ่ม "'+m.name+'" เข้ารายการรอออกใบขอซื้อแล้ว','good');
      });
      return;
    }
    if(act==='move-wip'){
      if(productById(m.id)) return toast('รหัส "'+m.id+'" เป็นคลังสินค้าระหว่างทำอยู่แล้ว','critical');
      // Moving warehouses never touches the code or name — the material record is kept exactly as-is
      // (not deleted), so any formula elsewhere that references this materialId keeps resolving its
      // cost/name/unit correctly. Only the physical stock relocates to the WIP side, and the material
      // simply stops showing on this page (it now shows on คลังสินค้าระหว่างทำ instead) — so there is
      // nothing to block on here.
      openModal('ย้ายรหัสไปคลังสินค้าระหว่างทำ — '+m.name,
        '<p class="helptext">รหัส <b class="mono">'+esc(m.id)+'</b> — '+esc(m.name)+' จะไปลงทะเบียนเป็นสินค้า/ชิ้นงานในคลังสินค้าระหว่างทำแทน — มีสูตรการผลิตและขั้นตอนผลิตของตัวเองได้ สต็อกคงเหลือปัจจุบัน ('+fmtNum(m.stock)+' '+m.unit+') จะถูกย้ายไปเป็นสต็อกคลังสินค้าระหว่างทำให้ด้วย รหัสนี้จะไม่แสดงที่หน้าคลังวัตถุดิบอีกต่อไป (แต่ข้อมูลรหัส/ชื่อ/ต้นทุนยังอยู่ในระบบ ไม่กระทบสูตรการผลิตอื่นที่อ้างอิงรหัสนี้อยู่) หลังย้ายแล้วให้ไปกำหนดสูตรการผลิตที่หน้า "สูตรการผลิต" ต่อได้ทันที</p>',
        '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn primary" id="confirmMoveWipBtn">⏳ ยืนยันย้ายไประหว่างทำ</button>'
      );
      document.getElementById('modalCancel').addEventListener('click', closeModal);
      document.getElementById('confirmMoveWipBtn').addEventListener('click', function(){
        const carriedStock = m.stock||0;
        const wipProduct = { id:m.id, name:m.name, category:state.categories[0]||'อื่นๆ', unit:m.unit, active:true, stock:carriedStock, bom:[], scrapPct:0, laborByStep:{}, overheadPct:10, markupPct:30, wipItem:true };
        state.products.push(wipProduct);
        m.stock = 0; // stock relocates to the WIP side; the material record itself stays untouched otherwise
        saveState(); closeModal(); render();
        toast('ย้ายรหัส '+m.id+' ไปคลังสินค้าระหว่างทำแล้ว (สต็อก '+fmtNum(carriedStock)+' '+m.unit+' ย้ายไปด้วย) — ไปกำหนดสูตรการผลิตที่หน้า "สูตรการผลิต" ต่อได้','good');
      });
      return;
    }
  });
  wrap.addEventListener('input', function(e){
    if(e.target.id==='stockSearch'){
      const at = e.target.selectionStart;
      ui.stockSearch = e.target.value; render();
      const box = document.getElementById('stockSearch'); if(box){ box.focus(); box.setSelectionRange(at, at); } // วาดหน้าใหม่แล้วพิมพ์ต่อได้
      return;
    }
  });
  wrap.addEventListener('change', function(e){
    if(e.target.id==='stockStatusFilter'){ ui.stockFilter = e.target.value; render(); return; }
    if(e.target.id==='stockCatFilter'){ ui.stockCatFilter = e.target.value; render(); return; }
    if(e.target.id==='stockSelectAll'){
      filtered.forEach(function(m){ ui.stockSelected[m.id] = e.target.checked; });
      render(); return;
    }
    if(e.target.dataset.stocksel){
      ui.stockSelected[e.target.dataset.stocksel] = e.target.checked;
      render(); return;
    }
    if(e.target.dataset.minorderqty){
      if(!isPurchasing) return; // defensive — the input only renders for this role anyway
      const mat = materialById(e.target.dataset.minorderqty);
      if(mat){ mat.minOrderQty = Math.max(0, parseFloat(e.target.value)||0); saveState(); }
      return;
    }
  });

  const logCard = el('<div class="card" style="margin-top:16px"><div class="card-head"><div><h2>ประวัติการเคลื่อนไหวล่าสุด</h2></div></div></div>');
  const ltw = document.createElement('div'); ltw.className='table-wrap';
  let lrows='';
  state.stockLog.slice().reverse().slice(0,12).forEach(function(l){
    const mat = materialById(l.materialId);
    const typeColor = l.type==='IN'?'good':l.type==='OUT'?'critical':'warning';
    lrows += '<tr><td class="mono">'+fmtDateThai(l.date)+'</td><td>'+esc(mat.name)+'</td><td><span class="pill '+typeColor+'"><span class="dot"></span>'+l.type+'</span></td><td class="num mono">'+fmtNum(l.qty)+'</td><td class="mono">'+esc(l.ref)+'</td></tr>';
  });
  ltw.innerHTML = '<table><thead><tr><th class="th-num">ลำดับ</th><th>วันที่</th><th>วัตถุดิบ</th><th class="th-center">ประเภท</th><th class="th-num">จำนวน</th><th>อ้างอิง</th></tr></thead><tbody>'+lrows+'</tbody></table>';
  logCard.appendChild(ltw);
  wrap.appendChild(logCard);
  return wrap;
}

/* ======================= VIEW: PURCHASE PRICE STATUS (สถานะการซื้อ) ======================= */
const THAI_MONTH_ABBR = {'ม.ค.':1,'ก.พ.':2,'มี.ค.':3,'เม.ย.':4,'พ.ค.':5,'มิ.ย.':6,'ก.ค.':7,'ส.ค.':8,'ก.ย.':9,'ต.ค.':10,'พ.ย.':11,'ธ.ค.':12};
function parseThaiBuddhistDate(str){
  // Handles the Ecount "สถานะการซื้อ" report's date format, e.g. "02 ม.ค. 2569 -1"
  // (DD <Thai-month-abbr> BuddhistYYYY, optionally followed by a " -N" same-day sequence suffix).
  // Returns an ISO "YYYY-MM-DD" string, or '' if it doesn't match.
  if(!str) return '';
  const cleaned = String(str).trim().replace(/\s*-\s*\d+\s*$/, '').trim();
  const m = cleaned.match(/^(\d{1,2})\s+([ก-๙.]+)\s+(\d{4})$/);
  if(!m) return '';
  const month = THAI_MONTH_ABBR[m[2]];
  if(!month) return '';
  const gregYear = parseInt(m[3],10) - 543;
  return gregYear+'-'+String(month).padStart(2,'0')+'-'+String(m[1]).padStart(2,'0');
}
const PPH_ECOUNT_COLS = ['วันที่-ลำดับ','เลขที่ใบสั่งซื้อ','รหัสสินค้า','ชื่อสินค้า (ข้อมูลจำเพาะ)','หมายเลขการซื้อ','จำนวน','ราคาต่อหน่วย','ส่วนลด%','จำนวนเงิน','ภาษี','ยอดรวม','ชื่อลูกค้า/ผู้ขาย','ชื่อ PIC','เลขที่ใบส่งสินค้า/ใบกำกับภาษี','ชื่อโครงการ','ชื่อกลุ่มสินค้า I','สถานะใบสำคัญ'];
function downloadPurchaseHistoryTemplateXlsx(){
  if(!xlsxReady()) return;
  const data = [
    PPH_ECOUNT_COLS,
    ['02 ม.ค. 2569 -1','PO-2026-0099','MAT-101','ตัวอย่างวัตถุดิบ','RE2601020005',1000,33.5,'',33500,'',33500,'บจ.สยามเหล็กแผ่น','เจ้าหน้าที่จัดซื้อ','','','วัตถุดิบ','ยืนยัน'],
  ];
  const ws = XLSX.utils.aoa_to_sheet(data);
  ws['!cols'] = PPH_ECOUNT_COLS.map(function(){ return {wch:16}; });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'สถานะการซื้อ');
  XLSX.writeFile(wb, 'purchase_price_history_template.xlsx');
}
function previewPurchaseHistoryImport(rows){
  // Auto-detect which layout the file uses: the app's own simple 6-column template, or a direct
  // export of the ERP's "รายละเอียดสถานะการซื้อ" report (17 columns, with a title row before the
  // header row, and subtotal/grand-total/footer rows mixed into the data — those are simply skipped
  // below because they always have a blank รหัสสินค้า cell).
  let format = 'simple', headerIdx = -1;
  for(let i=0;i<Math.min(rows.length,5);i++){
    const joined = rows[i].join('|');
    if(/รหัสสินค้า/.test(joined) && /เลขที่ใบสั่งซื้อ/.test(joined)){ format='ecount'; headerIdx=i; break; }
    if(/รหัสวัตถุดิบ/.test(joined) && /วันที่ซื้อ/.test(joined)){ format='simple'; headerIdx=i; break; }
  }
  const dataRows = headerIdx!==-1 ? rows.slice(headerIdx+1) : rows.slice();
  const valid = [], invalid = [];
  dataRows.forEach(function(r, i){
    const rowNo = i+headerIdx+2;
    let materialId, matNameFile, date, price, supplier, qty, ref, status;
    if(format==='ecount'){
      materialId = String(r[2]||'').trim();
      if(!materialId) return; // subtotal / grand-total / footer row — silently skip, not a real data row
      matNameFile = String(r[3]||'').trim();
      date = parseThaiBuddhistDate(r[0]);
      price = parseFloat(r[6]);
      supplier = String(r[11]||'').trim();
      qty = parseFloat(r[5])||0;
      ref = String(r[1]||'').trim() || String(r[13]||'').trim();
      status = String(r[16]||'').trim();
      if(status && status!=='ยืนยัน'){ invalid.push({rowNo:rowNo, reason:'สถานะใบสำคัญ "'+status+'" (ไม่ใช่ "ยืนยัน") จึงไม่นำเข้า'}); return; }
    } else {
      materialId = String(r[0]||'').trim();
      matNameFile = '';
      date = String(r[1]||'').trim();
      price = parseFloat(r[2]);
      supplier = String(r[3]||'').trim();
      qty = parseFloat(r[4])||0;
      ref = String(r[5]||'').trim();
    }
    if(!materialId){ invalid.push({rowNo:rowNo, reason:'ไม่ได้ระบุรหัสวัตถุดิบ'}); return; }
    const mat = materialById(materialId);
    if(!mat){ invalid.push({rowNo:rowNo, reason:'ไม่พบรหัสวัตถุดิบ "'+materialId+'"'+(matNameFile?' ('+matNameFile+')':'')+' ในคลังวัตถุดิบ'}); return; }
    if(!date){ invalid.push({rowNo:rowNo, reason:'วันที่ซื้อไม่ถูกต้องหรือไม่ได้ระบุ'}); return; }
    if(!(price>0)){ invalid.push({rowNo:rowNo, reason:'ราคา/หน่วยต้องมากกว่า 0'}); return; }
    valid.push({materialId:materialId, date:date, price:price, supplier:supplier, qty:qty, ref:ref, matName:mat.name});
  });
  const PREVIEW_CAP = 300;
  const shownValid = valid.slice(0, PREVIEW_CAP);
  const shownInvalid = invalid.slice(0, PREVIEW_CAP);
  openModal('นำเข้าประวัติราคาซื้อ — พบ '+dataRows.length+' แถว'+(format==='ecount'?' (รูปแบบรายงานสถานะการซื้อ)':''),
    '<p class="helptext">พบรายการที่นำเข้าได้ <b style="color:var(--good, var(--accent-strong))">'+valid.length+'</b> แถว'+(invalid.length? ' และข้าม <b style="color:var(--critical)">'+invalid.length+'</b> แถว (ดูเหตุผลด้านล่าง)':'')+'</p>'+
    (valid.length? '<div class="table-wrap" style="margin-top:10px;max-height:260px;overflow:auto"><table><thead><tr><th>รหัส</th><th>ชื่อ</th><th>วันที่</th><th class="th-num">ราคา/หน่วย</th><th>ผู้ขาย</th></tr></thead><tbody>'+
      shownValid.map(function(v){ return '<tr><td class="mono">'+esc(v.materialId)+'</td><td>'+esc(v.matName)+'</td><td class="mono">'+esc(v.date)+'</td><td class="num mono">'+fmtTHB(v.price)+'</td><td>'+esc(v.supplier)+'</td></tr>'; }).join('')+
      (valid.length>PREVIEW_CAP? '<tr><td colspan="5" class="helptext" style="text-align:center">…และอีก '+(valid.length-PREVIEW_CAP)+' แถว</td></tr>':'')+
      '</tbody></table></div>' : '')+
    (invalid.length? '<div class="section-title">แถวที่ข้าม</div><ul style="margin:4px 0 0 18px;font-size:12.5px;max-height:160px;overflow:auto">'+shownInvalid.map(function(x){ return '<li>แถวที่ '+x.rowNo+': '+esc(x.reason)+'</li>'; }).join('')+(invalid.length>PREVIEW_CAP? '<li>…และอีก '+(invalid.length-PREVIEW_CAP)+' แถว</li>':'')+'</ul>' : ''),
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button>'+(valid.length? '<button class="btn primary" id="confirmImportPphBtn">✓ นำเข้า '+valid.length+' แถว</button>' : '')
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  const confirmBtn = document.getElementById('confirmImportPphBtn');
  if(confirmBtn){
    confirmBtn.addEventListener('click', function(){
      valid.forEach(function(v){
        state.purchasePriceHistory.push({materialId:v.materialId, date:v.date, price:v.price, supplier:v.supplier, qty:v.qty, ref:v.ref});
      });
      saveState(); closeModal(); render();
      toast('นำเข้าประวัติราคาซื้อ '+valid.length+' แถวแล้ว — ต้นทุนวัตถุดิบจะคำนวณจากราคาสูงสุดในประวัติโดยอัตโนมัติ','good');
    });
  }
}
function renderPurchaseStatus(){
  const wrap = document.createElement('div');
  const editable = canEdit('purchaseStatus');
  // ราคาต้นทุนจริง (ต้นทุนที่ใช้จริง/หน่วยใช้งาน) แก้ไขตรงได้เฉพาะ "ผู้ดูแลระบบ" และ "ผู้จัดการโรงงาน"
  // เท่านั้น — แยกต่างหากจาก canEdit('purchaseStatus') ข้างบน (ที่คุมช่อง "กรอกเอง"/หน่วยที่ซื้อ/อัตราแปลง
  // ซึ่งเปิดกว้างกว่านี้ ให้เจ้าหน้าที่คลัง/ฝ่ายจัดซื้อแก้ได้ด้วย) ตามรูปแบบเดียวกับ isAdmin ใน
  // renderStock()/renderWip() แต่ขยายรายชื่อ role ที่แก้ได้ตามที่ผู้ใช้ระบุ
  const canEditCostOverride = ui.role==='admin' || ui.role==='manager';
  const toolsCard = el('<div class="card"><div class="card-head"><div><h2>สถานะการซื้อ — ประวัติราคาซื้อวัตถุดิบ</h2></div></div></div>');
  const toolRow = el('<div class="btn-row"></div>');
  toolRow.appendChild(el('<button class="chip-btn" id="downloadPphTemplateBtn">⇩ ดาวน์โหลดเทมเพลต Excel</button>'));
  if(editable) toolRow.appendChild(el('<label class="chip-btn" style="cursor:pointer">⇧ นำเข้าไฟล์ Excel<input type="file" id="importPphInput" accept=".xlsx,.xls" style="display:none"/></label>'));
  toolsCard.appendChild(toolRow);
  wrap.appendChild(toolsCard);

  const materialsWithHist = state.materials.filter(function(m){ return !m.pending; });
  const card = el('<div class="card" style="margin-top:16px"><div class="card-head"><div><h2>ต้นทุนวัตถุดิบตามประวัติราคาซื้อ</h2></div></div></div>');
  let rows = '';
  materialsWithHist.forEach(function(m, i){
    const hist = purchaseHistoryForMaterial(m.id);
    const maxPrice = maxPurchasePrice(m.id);
    const open = !!ui.purchaseHistExpanded[m.id];
    // รหัสที่มี "สินค้า" ผูกอยู่ และเปิด "ใช้เป็นวัตถุดิบในสูตรอื่นได้" (usableAsMaterial) ไว้ — ต้นทุนของ
    // รายการเหล่านี้คำนวณจาก stdCost ของสูตรตัวเองแบบสดเสมอ (ดู computedUnitCost) ช่องราคาซื้อ/หน่วยที่ซื้อ/
    // อัตราแปลงด้านล่างจึงไม่มีผลกับรายการเหล่านี้อีกต่อไป เลยซ่อนเป็น "—" แทนเพื่อไม่ให้สับสน — "BOM ย่อย"/WIP
    // items ที่ยังไม่ได้เปิด usableAsMaterial (ของเดิมก่อนรอบนี้ทั้งหมด) ยังใช้ช่องกรอกเอง/ประวัติเหมือนเดิมทุกอย่าง
    const backingProduct = productById(m.id);
    const isProductBacked = !!(backingProduct && backingProduct.usableAsMaterial);
    const hasConversion = !isProductBacked && (!!(m.purchaseUnit && m.purchaseUnit.trim()) || (m.purchaseToUsageRatio && m.purchaseToUsageRatio!==1));
    // หน่วยที่ซื้อ ตั้งแต่รอบนี้เป็นแบบแสดงผลอย่างเดียวในตาราง — แก้ไขได้เฉพาะผ่านปุ่ม "แบ่งย่อย"
    // (openUnitBreakdownModal) ซึ่งกำหนดหน่วยที่ซื้อ+อัตราแปลงพร้อมกันในหน้าต่างเดียว แทนการกรอกตรง
    // ในตาราง 2 ช่องแยกกันแบบเดิม — purchaseUnit/purchaseToUsageRatio ยังเป็นฟิลด์เดิมทุกประการ
    // (ดู Round Q) เปลี่ยนแค่ UX ที่ใช้ตั้งค่า
    const purchaseUnitCell = isProductBacked? '<span class="helptext">—</span>' : esc(m.purchaseUnit || m.unit);
    const overrideActive = typeof m.costOverride==='number' && !isNaN(m.costOverride) && m.costOverride>=0;
    // ค่าที่ระบบคำนวณได้จริง (ไม่รวม override) — ไว้แสดงเทียบให้ผู้ดูแลระบบเห็นว่าค่าที่กรอกทับต่างจากที่คำนวณได้แค่ไหน
    const computedEff = computedUnitCost(m);
    const conversionNote = isProductBacked?
      ('🏭 คำนวณจาก "ต้นทุนการผลิตจริง/หน่วย" ของสูตร '+esc(m.id)+' เอง'+(backingProduct.wipItem? ' (BOM ย่อย)':' (สินค้าสำเร็จรูป)')) :
      (hasConversion? 'จาก '+fmtTHB(rawPurchaseUnitCost(m))+'/'+esc(m.purchaseUnit||m.unit)+' ÷ '+fmtNum(m.purchaseToUsageRatio||1,4)+' = /'+esc(m.unit) : '');
    let effCell;
    if(canEditCostOverride){
      effCell = '<input type="number" min="0" step="0.01" class="pph-cost-override-input" data-mid="'+esc(m.id)+'" value="'+(overrideActive? m.costOverride : Number(computedEff.toFixed(2)))+'" style="width:100px;text-align:right;font-weight:700"/>'+
        (overrideActive?
          '<div class="helptext" style="margin-top:2px;font-weight:400;color:#b45309">🔒 กำหนดค่าเอง (ระบบคำนวณได้ '+fmtTHB(computedEff)+') <button type="button" class="btn sm ghost" data-act="clear-cost-override" data-mid="'+esc(m.id)+'" style="margin-left:4px">ล้างค่า</button></div>' :
          (conversionNote? '<div class="helptext" style="margin-top:2px;font-weight:400">'+conversionNote+'</div>' : ''));
    } else {
      effCell = fmtTHB(effectiveUnitCost(m))+
        (overrideActive? '<div class="helptext" style="margin-top:2px;font-weight:400;color:#b45309">🔒 กำหนดค่าเอง</div>' :
          (conversionNote? '<div class="helptext" style="margin-top:2px;font-weight:400">'+conversionNote+'</div>' : ''));
    }
    const breakdownBtn = (isProductBacked || !editable) ? '' :
      '<button class="btn sm" data-act="open-unit-breakdown" data-mid="'+esc(m.id)+'" title="กำหนดหน่วยที่ซื้อ/แปลงหน่วยเป็นหน่วยใช้งาน">📐 '+(hasConversion? 'แก้ไขแบ่งย่อย' : 'แบ่งย่อย')+'</button>';
    rows += '<tr><td class="num mono">'+(i+1)+'</td><td class="mono">'+esc(m.id)+'</td><td>'+esc(m.name)+'</td>'+
      '<td class="num mono">'+(isProductBacked? '<span class="helptext">—</span>' : (editable? '<input type="number" min="0" step="0.01" class="pph-manual-cost-input" data-mid="'+esc(m.id)+'" value="'+m.unitCost+'" style="width:100px;text-align:right"/>' : fmtTHB(m.unitCost)))+'</td>'+
      '<td class="num mono">'+(isProductBacked? '<span class="helptext">—</span>' : (maxPrice!==null? fmtTHB(maxPrice) : '—'))+'</td>'+
      '<td class="num">'+purchaseUnitCell+'</td>'+
      '<td class="num mono" style="font-weight:700">'+effCell+'</td>'+
      '<td class="num mono">'+hist.length+'</td>'+
      '<td class="btn-row">'+(hist.length? '<button class="btn sm" data-act="toggle-pph" data-mid="'+esc(m.id)+'">'+(open?'🙈 ซ่อน':'👁 ดูประวัติ')+'</button>' : '')+breakdownBtn+'</td></tr>';
    if(open && hist.length){
      let subRows = hist.map(function(h){ return '<tr><td class="mono">'+esc(h.date)+'</td><td class="num mono">'+fmtTHB(h.price)+'</td><td>'+esc(h.supplier||'—')+'</td><td class="num mono">'+(h.qty? fmtNum(h.qty):'—')+'</td><td class="mono">'+esc(h.ref||'—')+'</td></tr>'; }).join('');
      rows += '<tr><td></td><td colspan="8" style="padding:6px 6px 12px 24px"><div class="table-wrap"><table><thead><tr><th>วันที่ซื้อ</th><th class="th-num">ราคา/หน่วยซื้อ</th><th>ผู้ขาย</th><th class="th-num">จำนวนที่ซื้อ</th><th>เอกสารอ้างอิง</th></tr></thead><tbody>'+subRows+'</tbody></table></div></td></tr>';
    }
  });
  if(!rows) rows = '<tr><td colspan="9" class="helptext" style="padding:16px">ไม่มีวัตถุดิบในระบบ</td></tr>';
  const tw = document.createElement('div'); tw.className='table-wrap';
  const effHeaderLabel = 'ต้นทุนที่ใช้จริง/หน่วยใช้งาน'+(canEditCostOverride? ' (แก้ไขได้)' : '');
  tw.innerHTML = '<table><thead><tr><th class="th-num">ลำดับ</th><th>รหัส</th><th>ชื่อวัตถุดิบ</th><th class="th-num">ราคา/หน่วยซื้อ (กรอกเอง)</th><th class="th-num">ราคาสูงสุด/หน่วยซื้อ (จากประวัติ)</th><th class="th-num">หน่วยที่ซื้อ</th><th class="th-num">'+effHeaderLabel+'</th><th class="th-num">จำนวนประวัติ</th><th></th></tr></thead><tbody>'+rows+'</tbody></table>';
  card.appendChild(tw);
  if(!editable) card.appendChild(el('<div class="empty-locked">🔒 บทบาทปัจจุบันดูข้อมูลได้อย่างเดียว — สลับเป็น "เจ้าหน้าที่คลัง", "ฝ่ายจัดซื้อ" หรือ "ผู้จัดการโรงงาน" เพื่อนำเข้าประวัติราคาซื้อ</div>'));
  wrap.appendChild(card);

  wrap.addEventListener('click', function(e){
    if(e.target.id==='downloadPphTemplateBtn') return downloadPurchaseHistoryTemplateXlsx();
    const toggleBtn = e.target.closest('[data-act="toggle-pph"]');
    if(toggleBtn){
      const mid = toggleBtn.dataset.mid;
      ui.purchaseHistExpanded[mid] = !ui.purchaseHistExpanded[mid];
      render();
      return;
    }
    const clearOverrideBtn = e.target.closest('[data-act="clear-cost-override"]');
    if(clearOverrideBtn){
      if(!canEditCostOverride) return;
      const mat = materialById(clearOverrideBtn.dataset.mid);
      if(mat){
        mat.costOverride = null;
        saveState(); render();
        toast('ล้างราคาต้นทุนที่กำหนดเองแล้ว กลับไปใช้ค่าที่ระบบคำนวณ','good');
      }
      return;
    }
    const breakdownBtn = e.target.closest('[data-act="open-unit-breakdown"]');
    if(breakdownBtn){
      if(!editable) return;
      openUnitBreakdownModal(breakdownBtn.dataset.mid);
      return;
    }
  });
  const importInput = wrap.querySelector('#importPphInput');
  if(importInput){
    importInput.addEventListener('change', function(e){
      const file = e.target.files[0]; if(!file) return;
      if(!xlsxReady()){ importInput.value=''; return; }
      const reader = new FileReader();
      reader.onload = function(ev){ previewPurchaseHistoryImport(parseWorkbookRows(ev.target.result)); };
      reader.readAsArrayBuffer(file);
      importInput.value='';
    });
  }
  // Manual "(กรอกเอง)" cost input — commits on blur/Enter (change, not input, so a full re-render
  // doesn't steal focus mid-keystroke). This writes straight to m.unitCost, which effectiveUnitCost()
  // already falls back to whenever a material has no imported purchase-price history — so a manually
  // entered number here immediately feeds production-cost/MRP/PR calculations for any material that
  // hasn't had a price imported yet, with no separate field or override logic needed.
  wrap.addEventListener('change', function(e){
    if(e.target.classList.contains('pph-manual-cost-input')){
      const mat = materialById(e.target.dataset.mid);
      if(!mat) return;
      const v = parseFloat(e.target.value);
      mat.unitCost = isNaN(v)||v<0? 0 : v;
      saveState();
      render();
    }
    // ราคาต้นทุนจริงที่ผู้ดูแลระบบ/ผู้จัดการโรงงานกำหนดทับค่าที่คำนวณได้ทั้งหมด (bulk/ประวัติ/กรอกเอง/
    // อัตราแปลง/stdCost อัตโนมัติ) — ใช้ตรงๆ ใน effectiveUnitCost() ทันที ปล่อยว่าง/ค่าติดลบ = ล้าง
    // override กลับไปใช้ค่าที่ระบบคำนวณตามปกติ
    if(e.target.classList.contains('pph-cost-override-input')){
      if(!canEditCostOverride) return;
      const mat = materialById(e.target.dataset.mid);
      if(!mat) return;
      const v = parseFloat(e.target.value);
      mat.costOverride = (!isNaN(v) && v>=0) ? v : null;
      saveState();
      render();
    }
  });
  return wrap;
}
// "แบ่งย่อยหน่วย" — ตั้งค่า purchaseUnit + purchaseToUsageRatio (Round Q) พร้อมกันในหน้าต่างเดียว แทน
// การกรอกตรงในตาราง 2 ช่องแยกกันแบบเดิม (Round W) — ตัวอย่าง: ซื้อแหวนสปริงเป็นหน่วย กก. ราคา/กก. แต่
// สูตรการผลิตใช้นับเป็น "ชิ้น" กรอก "หน่วยที่ซื้อ = กก." และ "1 กก. แบ่งได้กี่ชิ้น" ระบบจะคำนวณ
// ต้นทุนต่อหน่วยใช้งานให้อัตโนมัติทันที (ยังคง override ด้วยราคาต้นทุนจริงที่ผู้ดูแลระบบ/ผู้จัดการ
// โรงงานกำหนดเองได้เหมือนเดิม — effectiveUnitCost() เช็ค costOverride ก่อนเสมอ)
function openUnitBreakdownModal(mid){
  const mat = materialById(mid);
  if(!mat) return;
  const rawCost = rawPurchaseUnitCost(mat);
  openModal('แบ่งย่อยหน่วย — '+esc(mat.name),
    '<p class="helptext">ใช้เมื่อหน่วยที่ซื้อไม่ตรงกับหน่วยที่ใช้ในสูตรการผลิต เช่น ซื้อเป็นราคา/กก. แต่ในสูตรใช้นับเป็น/ชิ้น — ราคา/หน่วยของวัตถุดิบนี้ (ทั้งช่อง "กรอกเอง" และจากประวัติการซื้อ) จะถือว่าเป็นราคาต่อ "หน่วยที่ซื้อ" ที่กรอกด้านล่างนี้เสมอ</p>'+
    field('หน่วยที่ซื้อ (เช่น กก., ม้วน)','ubUnit','text',mat.purchaseUnit||'','placeholder="'+esc(mat.unit)+'"')+
    '<div style="margin-top:10px">'+field('1 หน่วยที่ซื้อ แบ่งย่อยได้กี่ "'+esc(mat.unit)+'" (หน่วยใช้งาน)','ubRatio','number',mat.purchaseToUsageRatio||1,'min="0.0001" step="0.0001"')+'</div>'+
    '<div class="card" style="margin-top:12px;background:var(--surface-2)"><div id="ubPreview" class="mono" style="font-weight:700"></div></div>',
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button>'+
    (hasConversionSet(mat)? '<button class="btn ghost" id="ubClearBtn">ล้างการแบ่งย่อย</button>' : '')+
    '<button class="btn primary" id="ubSaveBtn">บันทึก</button>'
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  function updatePreview(){
    const unit = document.getElementById('ubUnit').value.trim() || mat.unit;
    const ratio = parseFloat(document.getElementById('ubRatio').value)||1;
    const perUsage = ratio>0? rawCost/ratio : 0;
    document.getElementById('ubPreview').innerHTML =
      fmtTHB(rawCost)+'/'+esc(unit)+' ÷ '+fmtNum(ratio,4)+' = <span style="color:var(--accent-strong)">'+fmtTHB(perUsage)+'/'+esc(mat.unit)+'</span>';
  }
  document.getElementById('ubUnit').addEventListener('input', updatePreview);
  document.getElementById('ubRatio').addEventListener('input', updatePreview);
  updatePreview();
  const clearBtn = document.getElementById('ubClearBtn');
  if(clearBtn) clearBtn.addEventListener('click', function(){
    mat.purchaseUnit = '';
    mat.purchaseToUsageRatio = 1;
    saveState(); closeModal(); render();
    toast('ล้างการแบ่งย่อยหน่วยแล้ว','good');
  });
  document.getElementById('ubSaveBtn').addEventListener('click', function(){
    const unit = document.getElementById('ubUnit').value.trim();
    const ratio = parseFloat(document.getElementById('ubRatio').value);
    if(!unit) return toast('กรุณาระบุหน่วยที่ซื้อ','critical');
    if(isNaN(ratio) || ratio<=0) return toast('กรุณาระบุจำนวนที่แบ่งย่อยได้มากกว่า 0','critical');
    mat.purchaseUnit = unit;
    mat.purchaseToUsageRatio = ratio;
    saveState(); closeModal(); render();
    toast('บันทึกการแบ่งย่อยหน่วยแล้ว','good');
  });
}
function hasConversionSet(m){
  return !!(m.purchaseUnit && m.purchaseUnit.trim()) || (m.purchaseToUsageRatio && m.purchaseToUsageRatio!==1);
}

/* ======================= VIEW: WIP (WORK-IN-PROGRESS WAREHOUSE) ======================= */
// ---- Inline add/edit/delete CRUD directly on the คลังสินค้าระหว่างทำ (WIP stock) table — a
// lighter-weight path than going through the full BOM/formula editor just to register a new
// in-process code, edit its basic details, or retire one that's no longer used. ----
function openAddWipItemModal(){
  openModal('เพิ่มรหัสคลังสินค้าระหว่างทำ',
    '<div class="form-grid">'+
    field('รหัส','wipNewId','text','')+
    field('ชื่อสินค้า/ชิ้นงาน','wipNewName','text','')+
    field('หน่วยนับ','wipNewUnit','text','ชิ้น')+
    '<div class="field"><label>หมวดหมู่</label><select id="wipNewCat">'+state.categories.map(function(c){ return '<option value="'+esc(c)+'">'+esc(c)+'</option>'; }).join('')+'</select></div>'+
    field('สต็อกเริ่มต้น','wipNewStock','number',0)+
    '</div>',
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn primary" id="confirmAddWipItemBtn">+ เพิ่มรหัส</button>'
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  document.getElementById('confirmAddWipItemBtn').addEventListener('click', function(){
    const id = document.getElementById('wipNewId').value.trim();
    const name = document.getElementById('wipNewName').value.trim();
    const unit = document.getElementById('wipNewUnit').value.trim()||'ชิ้น';
    const category = document.getElementById('wipNewCat').value;
    const stock = parseFloat(document.getElementById('wipNewStock').value)||0;
    if(!id || !name) return toast('กรุณากรอกรหัสและชื่อสินค้า','critical');
    if(productById(id) || materialById(id)) return toast('รหัส "'+id+'" มีอยู่แล้วในระบบ กรุณาใช้รหัสอื่น','critical');
    const p = { id:id, name:name, category:category||state.categories[0]||'อื่นๆ', unit:unit, active:true, stock:stock, bom:[], scrapPct:0, laborByStep:{}, overheadPct:10, markupPct:30, wipItem:true };
    state.products.push(p);
    saveState(); closeModal(); render();
    toast('เพิ่มรหัส '+id+' เข้าคลังสินค้าระหว่างทำแล้ว','good');
  });
}
function openEditWipItemModal(pid){
  const p = productById(pid);
  if(!p) return;
  openModal('แก้ไขรายละเอียด — '+p.id,
    '<div class="form-grid">'+
    field('ชื่อสินค้า/ชิ้นงาน','wipEditName','text',p.name)+
    field('หน่วยนับ','wipEditUnit','text',p.unit)+
    '<div class="field"><label>หมวดหมู่</label><select id="wipEditCat">'+state.categories.map(function(c){ return '<option value="'+esc(c)+'"'+(c===p.category?' selected':'')+'>'+esc(c)+'</option>'; }).join('')+'</select></div>'+
    field('สต็อกคงเหลือ','wipEditStock','number',p.stock)+
    '</div>',
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn primary" id="confirmEditWipItemBtn">บันทึก</button>'
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  document.getElementById('confirmEditWipItemBtn').addEventListener('click', function(){
    const name = document.getElementById('wipEditName').value.trim();
    if(!name) return toast('กรุณากรอกชื่อสินค้า','critical');
    p.name = name;
    p.unit = document.getElementById('wipEditUnit').value.trim()||p.unit;
    p.category = document.getElementById('wipEditCat').value;
    p.stock = parseFloat(document.getElementById('wipEditStock').value)||0;
    saveState(); closeModal(); render();
    toast('บันทึกรายละเอียด '+p.id+' แล้ว','good');
  });
}
// Same usage-safety checks as openMoveWipToMaterialConfirm's `reasons` — a WIP item with its own
// formula, WO/log/sales history, or that's referenced as a BOM ingredient elsewhere can't be
// deleted without losing data, so those cases are blocked with an explanation instead.
function wipItemUsageReasons(p){
  const reasons = [];
  if(p.bom && p.bom.length) reasons.push('มีสูตรการผลิต (BOM) ของตัวเอง ('+p.bom.length+' รายการ)');
  if(state.workOrders.some(function(w){ return w.productId===p.id; })) reasons.push('มีใบสั่งผลิต (WO) ที่อ้างอิงรหัสนี้อยู่แล้ว');
  if(state.workOrders.some(function(w){ return w.extraStepInfo && Object.keys(w.extraStepInfo).some(function(s){ return w.extraStepInfo[s].wipProductId===p.id; }); })) reasons.push('มีใบสั่งงานย่อย-ขั้นตอนที่ผูกรหัสนี้เป็นเป้าหมายอยู่');
  if(state.dailyLogs.some(function(l){ const w=woById(l.woId); return w && w.productId===p.id; })) reasons.push('มีประวัติบันทึกผลผลิตรายวันแล้ว');
  if(state.sales.some(function(s){ return s.productId===p.id; })) reasons.push('มีประวัติการขายแล้ว');
  if(state.products.some(function(other){ return other.id!==p.id && (other.bom||[]).some(function(c){ return c.materialId===p.id; }); })) reasons.push('มีสูตรการผลิตอื่นที่ใช้รหัสนี้เป็นวัตถุดิบ/ชิ้นส่วนอยู่');
  return reasons;
}
function openDeleteWipItemConfirm(pid){
  const p = productById(pid);
  if(!p) return;
  const reasons = wipItemUsageReasons(p);
  if(reasons.length){
    openModal('ลบรหัสนี้ไม่ได้ — '+p.id,
      '<p class="helptext">รหัส "'+esc(p.name)+'" ('+esc(pid)+') ยังใช้งานอยู่:</p>'+
      '<ul style="margin:8px 0 0 18px;font-size:13px">'+reasons.map(function(r){ return '<li>'+esc(r)+'</li>'; }).join('')+'</ul>',
      '<button class="btn primary" id="modalCancel">รับทราบ</button>'
    );
    document.getElementById('modalCancel').addEventListener('click', closeModal);
    return;
  }
  openModal('ลบรหัส — '+p.id,
    '<p class="helptext">ยืนยันลบรหัส <b class="mono">'+esc(pid)+'</b> — '+esc(p.name)+' ออกจากคลังสินค้าระหว่างทำ? การลบนี้ย้อนกลับไม่ได้</p>',
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn primary" id="confirmDeleteWipItemBtn" style="background:var(--critical);border-color:var(--critical)">🗑 ยืนยันลบ</button>'
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  document.getElementById('confirmDeleteWipItemBtn').addEventListener('click', function(){
    const idx = state.products.findIndex(function(x){ return x.id===pid; });
    if(idx!==-1) state.products.splice(idx,1);
    saveState(); closeModal(); render();
    toast('ลบรหัส '+pid+' ออกจากคลังสินค้าระหว่างทำแล้ว','good');
  });
}
function renderWIP(){
  const wrap = document.createElement('div');
  const isAdmin = ui.role==='admin';
  const editable = canEdit('wip');
  const openWOs = state.workOrders.filter(function(w){ return w.status!=='เสร็จสิ้น'; });
  const startedWOs = openWOs.filter(function(w){ return w.started; });
  const total = computeWipTotal();
  const materialIssued = startedWOs.reduce(function(s,w){
    const p = productById(w.productId);
    const matCost = p.bom.reduce(function(a,c){ return a+c.qty*effectiveUnitCost(materialById(c.materialId)); },0)/productLotSize(p)/(1-p.scrapPct/100);
    return s+matCost*w.targetQty;
  },0);
  const laborAccrued = startedWOs.reduce(function(s,w){ const p=productById(w.productId); return s+laborTotal(p)*finishedQtyOfWO(w); },0);

  const tiles = el('<div class="grid grid-4"></div>');
  tiles.innerHTML =
    statTile('มูลค่างานระหว่างทำ (WIP) รวม', fmtTHB(total), openWOs.length+' ใบสั่งผลิตที่ยังเปิดอยู่') +
    statTile('ต้นทุนวัตถุดิบที่เบิกใช้แล้ว', fmtTHB(materialIssued), startedWOs.length+' ใบที่เริ่มเดินไลน์แล้ว') +
    statTile('ค่าแรงสะสมตามผลผลิตจริง', fmtTHB(laborAccrued), 'ตามยอดผ่าน QC สะสม') +
    statTile('ใบสั่งผลิตยังไม่เริ่มเดินไลน์', openWOs.length-startedWOs.length, 'รอตัดสต็อกวัตถุดิบ');
  wrap.appendChild(tiles);

  /* ---- สต็อกคลังสินค้าระหว่างทำ (รหัสที่ย้ายมาจากคลังวัตถุดิบ หรือสร้างเป็น "+รหัสงานระหว่างทำ") ----
     เพิ่มสต็อกอัตโนมัติทุกครั้งที่บันทึกผลผลิตรายวันผ่านขั้นตอน QC ของรหัสเหล่านี้ (ดู save-log handler
     ที่หน้าบันทึกผลผลิตรายวัน) ไม่ต้องรอให้ครบเป้าหมายทั้งใบสั่งผลิตเหมือนสินค้าสำเร็จรูปทั่วไป */
  const wipItems = state.products.filter(function(p){ return p.wipItem; });
  const wipStockValue = wipItems.reduce(function(s,p){ return s+stdCost(p)*p.stock; },0);
  const stockCard = el('<div class="card" style="margin-top:16px"></div>');
  stockCard.appendChild(el('<div class="card-head"><div><h2>คลังสินค้าระหว่างทำ (สต็อกคงเหลือ)</h2></div>'+
    '<div class="btn-row">'+(editable? '<button class="btn sm primary" id="addWipItemBtn">+ เพิ่มรหัส</button>' : '')+'<button class="btn sm" id="exportWipStockBtn">⇩ CSV</button></div></div>'));
  const stw = document.createElement('div'); stw.className='table-wrap';
  let srows='';
  wipItems.forEach(function(p, i){
    const cost = stdCost(p);
    srows += '<tr><td class="num mono">'+(i+1)+'</td><td class="mono">'+p.id+'</td><td>'+esc(p.name)+'</td>'+
      '<td class="num mono">'+fmtNum(p.stock)+' '+p.unit+hubTagHtml(p.id)+'</td>'+
      '<td class="num mono">'+fmtTHB(cost)+'</td>'+
      '<td class="num mono" style="font-weight:700">'+fmtTHB(cost*p.stock)+'</td>'+
      '<td>'+esc(p.category||'-')+'</td>'+
      '<td class="btn-row"><button type="button" class="btn sm" data-act="edit-product" data-pid="'+p.id+'">✎ แก้ไขสูตร</button>'+
      (editable? '<button type="button" class="btn sm" data-act="edit-wip-item" data-pid="'+p.id+'">✎ แก้ไขรายละเอียด</button>' : '')+
      (isAdmin? '<button type="button" class="btn sm" data-act="move-to-material" data-pid="'+p.id+'" title="ย้ายรหัสนี้กลับไปคลังวัตถุดิบ">📦 ย้ายไปคลังวัตถุดิบ</button>' : '')+
      (editable? '<button type="button" class="btn sm" data-act="delete-wip-item" data-pid="'+p.id+'" title="ลบรหัสนี้ออกจากคลังสินค้าระหว่างทำ">🗑 ลบ</button>' : '')+
      '</td></tr>';
  });
  if(!srows) srows = '<tr><td colspan="8" class="helptext" style="padding:16px">ยังไม่มีรหัสในคลังสินค้าระหว่างทำ — ย้ายรหัสจากหน้า "คลังวัตถุดิบ" หรือเลือก "คลังสินค้าระหว่างทำ" ตอนเพิ่มวัตถุดิบใหม่ที่หน้าสูตรการผลิต</td></tr>';
  stw.innerHTML = '<table><thead><tr><th class="th-num">ลำดับ</th><th>รหัส</th><th>สินค้า/ชิ้นงาน</th><th class="th-num">คงเหลือ</th><th class="th-num">ต้นทุน/หน่วย</th><th class="th-num">มูลค่าคลัง</th><th>หมวดหมู่</th><th></th></tr></thead><tbody>'+srows+'</tbody></table>';
  stockCard.appendChild(stw);
  stockCard.appendChild(el('<p class="helptext" style="margin-top:10px">มูลค่าคลังสินค้าระหว่างทำรวม <b class="mono">'+fmtTHB(wipStockValue)+'</b> ('+wipItems.length+' รหัส)</p>'));
  wrap.appendChild(stockCard);

  const card = el('<div class="card" style="margin-top:16px"><div class="card-head"><div><h2>รายละเอียดงานระหว่างทำ</h2></div></div></div>');
  const tw = document.createElement('div'); tw.className='table-wrap';
  let rows='';
  openWOs.forEach(function(w, i){
    const p = productById(w.productId);
    const fin = finishedQtyOfWO(w);
    const pct = Math.min(100, Math.round(fin/w.targetQty*100));
    const statusPill = w.status==='กำลังผลิต'?'warning':'neutral';
    const val = wipValue(w);
    const expanded = !!ui.wipExpanded[w.id];
    rows += '<tr><td class="num mono">'+(i+1)+'</td><td class="mono">'+w.id+'</td><td>'+esc(p.name)+'</td><td class="mono">'+esc(w.lotNo)+'</td>'+
      '<td class="th-center" style="text-align:center"><span class="pill '+statusPill+'"><span class="dot"></span>'+(w.started?w.status:'ยังไม่เริ่ม')+'</span></td>'+
      '<td class="num mono">'+fmtNum(fin)+' / '+fmtNum(w.targetQty)+' ('+pct+'%)</td>'+
      '<td class="num mono" style="font-weight:700">'+fmtTHB(val)+'</td>'+
      '<td><button type="button" class="btn sm" data-act="toggle-wip-detail" data-wo="'+w.id+'">'+(expanded?'▾ ซ่อน':'▸ รายละเอียด')+'</button></td></tr>';
    if(expanded){
      const logs = state.dailyLogs.filter(function(l){ return l.woId===w.id; }).slice().reverse();
      let logRows='';
      logs.forEach(function(l){
        logRows += '<tr><td class="mono">'+fmtDateThai(l.date)+'</td><td>'+esc(l.step)+'</td><td class="num mono">'+fmtNum(l.qty)+' '+p.unit+'</td><td class="num mono">'+fmtNum(l.defect||0)+'</td></tr>';
      });
      if(!logRows) logRows = '<tr><td colspan="4" class="helptext" style="padding:10px">ยังไม่มีการบันทึกผลผลิตสำหรับใบสั่งผลิตนี้</td></tr>';
      rows += '<tr><td></td><td colspan="7" style="padding:0 0 14px 0">'+
        '<div class="table-wrap" style="margin:0 0 0 0"><table><thead><tr><th>วันที่บันทึก</th><th>ขั้นตอนผลิต</th><th class="th-num">จำนวนที่ผลิตได้</th><th class="th-num">ของเสีย</th></tr></thead><tbody>'+logRows+'</tbody></table></div>'+
        '</td></tr>';
    }
  });
  if(!rows) rows = '<tr><td colspan="8" class="helptext" style="padding:16px">ไม่มีงานระหว่างทำในขณะนี้</td></tr>';
  tw.innerHTML = '<table><thead><tr><th class="th-num">ลำดับ</th><th>เลขที่ WO</th><th>สินค้า</th><th>Lot No.</th><th class="th-center">สถานะ</th><th class="th-num">ผลิตแล้ว/เป้าหมาย</th><th class="th-num">มูลค่า WIP</th><th></th></tr></thead><tbody>'+rows+'</tbody></table>';
  card.appendChild(tw);
  wrap.appendChild(card);

  wrap.addEventListener('click', function(e){
    const toggleBtn = e.target.closest('[data-act="toggle-wip-detail"]');
    if(toggleBtn){
      const woId = toggleBtn.dataset.wo;
      ui.wipExpanded[woId] = !ui.wipExpanded[woId];
      render();
      return;
    }
    if(e.target.id==='exportWipStockBtn'){
      const headers=['รหัส','สินค้า/ชิ้นงาน','คงเหลือ','หน่วย','ต้นทุน/หน่วย','มูลค่าคลัง','หมวดหมู่'];
      const data = wipItems.map(function(p){ const cost=stdCost(p); return [p.id,p.name,p.stock,p.unit,cost.toFixed(2),(cost*p.stock).toFixed(2),p.category||'-']; });
      showExportModal('wip_warehouse_stock.csv', headers, data);
      return;
    }
    const editBtn = e.target.closest('[data-act="edit-product"]');
    if(editBtn){ openEditFormulaModal(editBtn.dataset.pid); return; }
    const moveToMatBtn = e.target.closest('[data-act="move-to-material"]');
    if(moveToMatBtn){ openMoveWipToMaterialConfirm(moveToMatBtn.dataset.pid); return; }
    if(e.target.id==='addWipItemBtn'){ openAddWipItemModal(); return; }
    const editWipBtn = e.target.closest('[data-act="edit-wip-item"]');
    if(editWipBtn){ openEditWipItemModal(editWipBtn.dataset.pid); return; }
    const delWipBtn = e.target.closest('[data-act="delete-wip-item"]');
    if(delWipBtn){ openDeleteWipItemConfirm(delWipBtn.dataset.pid); return; }
  });
  return wrap;
}
/* Moves a wipItem product back to being a plain material in คลังวัตถุดิบ. Blocked if the item has
   its own BOM/formula or any production history (WO/daily logs/sales), since that data would be
   lost. If a material record with the same id already exists (the "dual" pattern used when this
   code is also referenced as a BOM ingredient elsewhere), its stock is merged in and the product
   is removed. Otherwise a new material record is created from the product's stock/unit, then the
   product is removed — mirroring the Stock-page "ย้ายไประหว่างทำ" move in reverse. */
function openMoveWipToMaterialConfirm(pid){
  const p = productById(pid);
  if(!p || !p.wipItem) return;
  const reasons = [];
  if(p.bom && p.bom.length) reasons.push('มีสูตรการผลิต (BOM) ของตัวเองแล้ว ('+p.bom.length+' รายการ) — ย้ายกลับเป็นวัตถุดิบธรรมดาไม่ได้ เพราะจะเสียข้อมูลสูตรการผลิตนี้ไป');
  const usedInWO = state.workOrders.some(function(w){ return w.productId===pid; });
  if(usedInWO) reasons.push('มีใบสั่งผลิต (WO) ที่อ้างอิงรหัสนี้อยู่แล้ว');
  const usedInLogs = state.dailyLogs.some(function(l){ const w=woById(l.woId); return w && w.productId===pid; });
  if(usedInLogs) reasons.push('มีประวัติบันทึกผลผลิตรายวันแล้ว');
  const usedInSales = state.sales.some(function(s){ return s.productId===pid; });
  if(usedInSales) reasons.push('มีประวัติการขายแล้ว');
  if(reasons.length){
    openModal('ย้ายรหัสนี้กลับไปคลังวัตถุดิบไม่ได้',
      '<p class="helptext">รหัส "'+esc(p.name)+'" ('+esc(pid)+') ยังใช้งานอยู่ในคลังสินค้าระหว่างทำ:</p>'+
      '<ul style="margin:8px 0 0 18px;font-size:13px">'+reasons.map(function(r){ return '<li>'+esc(r)+'</li>'; }).join('')+'</ul>',
      '<button class="btn primary" id="modalCancel">รับทราบ</button>'
    );
    document.getElementById('modalCancel').addEventListener('click', closeModal);
    return;
  }
  openModal('ย้ายรหัสไปคลังวัตถุดิบ — '+p.name,
    '<p class="helptext">รหัส <b class="mono">'+esc(pid)+'</b> — '+esc(p.name)+' จะถูก<b>ย้ายออกจากคลังสินค้าระหว่างทำ</b> และไปแสดงที่หน้าคลังวัตถุดิบแทน สต็อกคงเหลือปัจจุบัน ('+fmtNum(p.stock)+' '+p.unit+') จะถูกย้ายไปเป็นสต็อกคลังวัตถุดิบให้ด้วย รหัสนี้จะไม่แสดงที่หน้าคลังสินค้าระหว่างทำอีกต่อไป</p>',
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn primary" id="confirmMoveToMatBtn">📦 ยืนยันย้ายไปคลังวัตถุดิบ</button>'
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  document.getElementById('confirmMoveToMatBtn').addEventListener('click', function(){
    let mat = materialById(pid);
    const wasNew = !mat;
    if(mat){
      mat.stock = (mat.stock||0) + (p.stock||0);
    } else {
      mat = { id:pid, name:p.name, category:state.materialCategories[0]||'อื่นๆ', unit:p.unit, unitCost:0, stock:p.stock||0, min:0, safety:0, supplier:'' };
      state.materials.push(mat);
    }
    const idx = state.products.findIndex(function(x){ return x.id===pid; });
    if(idx!==-1) state.products.splice(idx,1);
    saveState(); closeModal(); render();
    toast('ย้ายรหัส '+pid+' ไปคลังวัตถุดิบแล้ว (สต็อก '+fmtNum(mat.stock)+' '+mat.unit+' รวมแล้ว)'+(wasNew? ' — กรุณาไปตรวจสอบ/ปรับปรุงราคาต่อหน่วยที่หน้าคลังวัตถุดิบ':''),'good');
  });
}

/* ======================= VIEW: FINISHED GOODS ======================= */
// Blocks turning OFF "ใช้เป็นวัตถุดิบในสูตรอื่นได้" for a สินค้าสำเร็จรูป while another product's formula
// still references it as a component — same safety-net pattern as wipItemUsageReasons() above, just
// scoped to the one thing that actually breaks if removed out from under an active formula.
function fgUsableAsMaterialUsageReasons(p){
  const reasons = [];
  if(state.products.some(function(other){ return other.id!==p.id && (other.bom||[]).some(function(c){ return c.materialId===p.id; }); })) reasons.push('มีสูตรการผลิตอื่นที่ใช้รหัสนี้เป็นส่วนประกอบอยู่');
  return reasons;
}
function renderFG(){
  const wrap = document.createElement('div');
  const editable = canEdit('fg');
  const fgProducts = state.products.filter(function(p){ return !p.wipItem; });
  let totalValue=0, totalUnits=0, totalRevenuePotential=0;
  fgProducts.forEach(function(p){ const cost=stdCost(p); const have=Math.max(0,p.stock); totalValue+=cost*have; totalUnits+=have; totalRevenuePotential+=sellPrice(p)*have; /* ยอดติดลบคือยอดที่ยังไม่ได้ปรับใน ECOUNT ไม่นับเป็นมูลค่า */ });

  wrap.appendChild(hubBar(fgProducts));
  const tiles = el('<div class="grid grid-3"></div>');
  tiles.innerHTML =
    statTile('มูลค่าคลังสินค้าสำเร็จรูป (ตามต้นทุน)', fmtTHB(totalValue), fgProducts.length+' รายการสินค้า') +
    statTile('จำนวนหน่วยคงเหลือรวม', fmtNum(totalUnits), 'ทุกรายการรวมกัน') +
    statTile('มูลค่าคาดขายได้ (ราคาขายปัจจุบัน)', fmtTHB(totalRevenuePotential), 'หากขายสต็อกทั้งหมด ณ ราคาปัจจุบัน');
  wrap.appendChild(tiles);

  const card = el('<div class="card" style="margin-top:16px"><div class="card-head"><div><h2>สต็อกสินค้าสำเร็จรูป</h2></div>'+
    '<div class="btn-row"><button class="btn sm" id="exportFgBtn">⇩ CSV</button></div></div></div>');
  const tw = document.createElement('div'); tw.className='table-wrap';
  let rows='';
  fgProducts.forEach(function(p, i){
    const cost = stdCost(p);
    const price = sellPrice(p);
    const marginPct = price? (price-cost)/price*100 : 0;
    const compCell = p.usableAsMaterial?
      ('<span class="pill good" style="font-size:9.5px">✅ ใช้เป็นส่วนประกอบได้</span>'+(editable? '<div style="margin-top:4px"><button class="btn sm ghost" data-act="toggle-fg-component" data-pid="'+esc(p.id)+'">ปิดการใช้งาน</button></div>' : '')) :
      (editable? '<button class="btn sm" data-act="toggle-fg-component" data-pid="'+esc(p.id)+'">+ เปิดใช้เป็นส่วนประกอบ</button>' : '<span class="helptext">—</span>');
    rows += '<tr><td class="num mono">'+(i+1)+'</td><td class="mono">'+p.id+'</td><td>'+esc(p.name)+'<div class="helptext">'+esc(p.category||'')+'</div></td>'+
      '<td class="num mono">'+fmtNum(p.stock)+' '+p.unit+hubTagHtml(p.id)+'</td>'+
      '<td class="num mono">'+fmtTHB(cost)+'</td><td class="num mono">'+fmtTHB(price)+'</td>'+
      '<td class="num mono" style="font-weight:700">'+fmtTHB(cost*Math.max(0,p.stock))+'</td>'+
      '<td class="num mono" style="color:'+(marginPct>=25?'var(--good)':marginPct>=10?'var(--warning)':'var(--critical)')+'">'+fmtNum(marginPct,1)+'%</td>'+
      '<td>'+compCell+'</td></tr>';
  });
  tw.innerHTML = '<table><thead><tr><th class="th-num">ลำดับ</th><th>รหัส</th><th>สินค้า</th><th class="th-num">คงเหลือ</th><th class="th-num">ต้นทุน/หน่วย</th><th class="th-num">ราคาขาย</th><th class="th-num">มูลค่าคลัง</th><th class="th-num">Margin</th><th>ใช้เป็นวัตถุดิบในสูตรอื่น</th></tr></thead><tbody>'+rows+'</tbody></table>';
  card.appendChild(tw);
  if(!editable) card.appendChild(el('<div class="empty-locked">🔒 บทบาทปัจจุบันดูข้อมูลได้อย่างเดียว — สลับเป็น "ผู้จัดการโรงงาน" เพื่อแก้ไขราคาขายที่หน้า "ต้นทุนการผลิต"</div>'));
  wrap.appendChild(card);

  wrap.addEventListener('click', function(e){
    if(e.target.id==='exportFgBtn'){
      const headers=['รหัส','สินค้า','คงเหลือ','หน่วย','ต้นทุน/หน่วย','ราคาขาย','มูลค่าคลัง','Margin %'];
      const data = fgProducts.map(function(p){ const cost=stdCost(p); const price=sellPrice(p); const mp=price?(price-cost)/price*100:0; return [p.id,p.name,p.stock,p.unit,cost.toFixed(2),price.toFixed(2),(cost*p.stock).toFixed(2),mp.toFixed(1)]; });
      showExportModal('finished_goods.csv', headers, data);
    }
    const toggleBtn = e.target.closest('[data-act="toggle-fg-component"]');
    if(toggleBtn){
      if(!editable) return;
      const p = productById(toggleBtn.dataset.pid);
      if(!p) return;
      if(p.usableAsMaterial){
        const reasons = fgUsableAsMaterialUsageReasons(p);
        if(reasons.length){
          openModal('ปิดการใช้งานไม่ได้ — '+p.id,
            '<p class="helptext">รหัส "'+esc(p.name)+'" ('+esc(p.id)+') ยังถูกใช้งานอยู่:</p><ul style="margin:8px 0 0 18px;font-size:13px">'+reasons.map(function(r){ return '<li>'+esc(r)+'</li>'; }).join('')+'</ul>',
            '<button class="btn primary" id="modalCancel">รับทราบ</button>'
          );
          document.getElementById('modalCancel').addEventListener('click', closeModal);
          return;
        }
        p.usableAsMaterial = false;
        saveState(); render();
        toast('ปิดการใช้งานแล้ว — รหัส '+p.id+' จะไม่แสดงในช่องเลือกวัตถุดิบของสูตรอื่นอีก (สูตรที่ใช้อยู่แล้วก่อนหน้านี้ไม่ได้รับผลกระทบ)','good');
      } else {
        p.usableAsMaterial = true;
        // สร้างรหัส "วัตถุดิบ" คู่กัน (dual pattern เดียวกับ BOM ย่อย/WIP) ให้ปรากฏในช่องเลือกวัตถุดิบของสูตร
        // อื่นได้ — unitCost/stock ที่นี่ไม่มีผลต่อการคำนวณอีกต่อไป (computedUnitCost ดึงจาก stdCost(p) สด
        // เสมอเมื่อมีสินค้าที่ id ตรงกัน) เก็บไว้เผื่อ export/import แบบเก่าอ้างอิงโครงสร้างเดิม
        if(!materialById(p.id)){
          state.materials.push({ id:p.id, name:p.name, category:(state.materialCategories&&state.materialCategories[0])||'อื่นๆ', unit:p.unit, unitCost:0, stock:0, min:0, safety:0, supplier:'' });
        }
        saveState(); render();
        toast('เปิดใช้งานแล้ว — รหัส '+p.id+' เลือกเป็นวัตถุดิบในสูตรของสินค้าอื่นได้แล้ว (ต้นทุนคำนวณจาก "ต้นทุนการผลิตจริง/หน่วย" ของสูตรนี้แบบอัตโนมัติทุกครั้ง)','good');
      }
    }
  });
  return wrap;
}

/* ======================= VIEW: AI & LINE NOTIFY ======================= */
function renderAI(){
  const wrap = document.createElement('div');
  wrap.appendChild(el('<div class="card"><div class="card-head"><div><h2>AI Production Optimizer</h2></div></div></div>'));

  const openWOs = state.workOrders.filter(function(w){ return w.status!=='เสร็จสิ้น' && w.started; });
  const backlogByStep = {};
  openWOs.forEach(function(w){
    woActiveSteps(w).forEach(function(s){ backlogByStep[s]=(backlogByStep[s]||0)+Math.max(0, w.targetQty-producedByStep(w.id,s)); });
  });
  let bottleneckStep=null, maxBacklog=0;
  Object.keys(backlogByStep).forEach(function(k){ if(backlogByStep[k]>maxBacklog){ maxBacklog=backlogByStep[k]; bottleneckStep=k; } });

  const grouped = {};
  state.workOrders.filter(function(w){ return !w.started; }).forEach(function(w){ grouped[w.productId]=(grouped[w.productId]||[]).concat(w.id); });
  const changeoverNote = Object.keys(grouped).filter(function(k){ return grouped[k].length>1; });

  const costliest = state.materials.filter(function(m){ return !m.pending; }).sort(function(a,b){ return effectiveUnitCost(b)-effectiveUnitCost(a); })[0];

  const cards = document.createElement('div');
  cards.style.marginTop='16px';
  cards.appendChild(el(
    '<div class="ai-card"><b>🎯 จัดลำดับคิวการผลิต</b><p>'+
    (changeoverNote.length? 'พบใบสั่งผลิตสินค้าเดียวกันหลายใบที่ยังไม่เริ่มเดินไลน์ ('+changeoverNote.map(function(id){return productById(id).name;}).join(', ')+') แนะนำจัดคิวให้ต่อเนื่องกันเพื่อลดจำนวนครั้งการตั้งเครื่อง (setup) ตัด/เชื่อม/พ่นสี' : 'ขณะนี้คิวการผลิตกระจายตัวดี ไม่พบสินค้าเดียวกันที่ควรจัดคิวติดกันเพิ่มเติม')+
    '</p></div>'
  ));
  cards.appendChild(el(
    '<div class="ai-card"><b>⚠️ จุดเสี่ยงคอขวด (Bottleneck)</b><p>'+
    (bottleneckStep? 'ขั้นตอน "'+bottleneckStep+'" มียอดค้างผลิตสะสมสูงสุด ('+fmtNum(maxBacklog)+' หน่วย) จากใบสั่งผลิตที่เปิดอยู่ แนะนำเสริมกำลังคนหรือเครื่องจักรในขั้นตอนนี้เพื่อลดการค้างสะสม' : 'ยังไม่พบขั้นตอนที่มีงานค้างผิดปกติในขณะนี้')+
    '</p></div>'
  ));
  cards.appendChild(el(
    '<div class="ai-card"><b>💡 แนวทางลดต้นทุน</b><p>'+
    (costliest? '"'+costliest.name+'" เป็นวัตถุดิบที่มีต้นทุนต่อหน่วยสูงที่สุด ('+fmtTHB(effectiveUnitCost(costliest))+'/'+costliest.unit+') แนะนำเจรจาสัญญาซื้อล่วงหน้า (Forward Contract) กับ '+esc(costliest.supplier)+' หรือสั่งซื้อปริมาณมากเพื่อรับส่วนลดขั้นบันได' : 'ยังไม่มีข้อมูลวัตถุดิบในระบบ กรุณาเพิ่มวัตถุดิบก่อนเพื่อดูคำแนะนำ')+
    '</p></div>'
  ));
  const shortages = state.materials.filter(function(m){ return !m.pending && stockStatus(m)!=='good'; });
  if(shortages.length){
    cards.appendChild(el(
      '<div class="ai-card"><b>📦 ความเสี่ยงวัตถุดิบขาดสต็อก</b><p>'+
      'วัตถุดิบ '+shortages.map(function(m){return m.name;}).join(', ')+' ใกล้หรือต่ำกว่าจุดสั่งซื้อซ้ำ อาจกระทบกำหนดส่งมอบหากมีใบสั่งผลิตใหม่เข้ามา แนะนำเปิดใบขอซื้อล่วงหน้าก่อนวางแผนผลิตรอบถัดไป'+
      '</p></div>'
    ));
  }
  wrap.appendChild(cards);

  const lineCard = el('<div class="card" style="margin-top:16px"><div class="card-head"><div><h2>LINE Notify ฝ่ายจัดซื้อ</h2></div></div></div>');
  wrap.appendChild(lineCard);
  return wrap;
}

/* ======================= VIEW: SETTINGS ======================= */
function categoryInUse(name){ return state.products.some(function(p){ return p.category===name; }); }
function materialCategoryInUse(name){ return state.materials.some(function(m){ return m.category===name; }); }
function stepInUse(name){ return state.products.some(function(p){ return p.bom.some(function(c){ return (c.steps||[]).indexOf(name)!==-1; }); }); }
function operatorInUse(name){ return state.workOrders.some(function(w){ return w.subWoOperator && Object.keys(w.subWoOperator).some(function(k){ return w.subWoOperator[k]===name; }); }); }
function projectInUse(name){
  return state.purchaseRequests.some(function(r){ return r.ecountMeta && r.ecountMeta.project===name; }) ||
    (state.prEcountDefaults && state.prEcountDefaults.project===name);
}
function settingsRenameCategory(oldName, newName){ state.products.forEach(function(p){ if(p.category===oldName) p.category=newName; }); }
function settingsRenameMatCategory(oldName, newName){ state.materials.forEach(function(m){ if(m.category===oldName) m.category=newName; }); }
function settingsRenameProject(oldName, newName){
  state.purchaseRequests.forEach(function(r){ if(r.ecountMeta && r.ecountMeta.project===oldName) r.ecountMeta.project=newName; });
  if(state.prEcountDefaults && state.prEcountDefaults.project===oldName) state.prEcountDefaults.project=newName;
}
function settingsSubBomHtml(){
  const subBomProducts = state.products.filter(function(p){ return p.wipItem; });
  if(!subBomProducts.length){
    return '<p class="helptext">ยังไม่มี BOM ย่อย — เมื่อลงทะเบียนรหัสวัตถุดิบใหม่เป็น "+รหัสสินค้าระหว่างทำ" จากหน้าสูตรการผลิต หรือหน้าคลังวัตถุดิบ รายการนั้นจะกลายเป็น BOM ย่อยที่เลือกใช้ในสูตรการผลิตอื่นได้ และจะแสดงในตารางนี้</p>';
  }
  let rows = '';
  subBomProducts.forEach(function(p, i){
    const m = marginInfo(p);
    rows += '<tr><td class="num mono">'+(i+1)+'</td><td class="mono">'+esc(p.id)+'</td><td>'+esc(p.name)+'</td><td class="num mono">'+p.bom.length+' รายการ</td><td class="num mono">'+fmtTHB(m.cost)+'</td>'+
      '<td class="btn-row"><button class="btn sm" data-act="edit-subformula" data-pid="'+esc(p.id)+'">✎ แก้ไขสูตร</button></td></tr>';
  });
  return '<p class="helptext" style="margin-bottom:10px">สินค้าระหว่างทำที่มีสูตรการผลิตของตัวเอง (สูตรย่อย) — เลือกใช้เป็นวัตถุดิบ/ส่วนประกอบในสูตรการผลิตของสินค้าอื่นได้จากช่อง "วัตถุดิบ" ตอนสร้าง/แก้ไขสูตรการผลิต (จะแยกกลุ่มไว้ในตัวเลือก) จัดการสต็อก/ทะเบียนได้ที่หน้า "คลังสินค้าระหว่างทำ"</p>'+
    '<div class="table-wrap"><table><thead><tr><th class="th-num">ลำดับ</th><th>รหัส</th><th>ชื่อ</th><th class="th-num">จำนวนวัตถุดิบใน BOM ย่อย</th><th class="th-num">ต้นทุน/หน่วย</th><th></th></tr></thead><tbody>'+rows+'</tbody></table></div>';
}
function settingsRenameStep(oldName, newName){
  state.products.forEach(function(p){
    p.bom.forEach(function(c){ c.steps=(c.steps||[]).map(function(s){ return s===oldName?newName:s; }); });
    if(p.laborByStep && Object.prototype.hasOwnProperty.call(p.laborByStep, oldName)){
      p.laborByStep[newName] = p.laborByStep[oldName];
      delete p.laborByStep[oldName];
    }
  });
  state.dailyLogs.forEach(function(l){ if(l.step===oldName) l.step=newName; });
  if(state.stepLaborRates && Object.prototype.hasOwnProperty.call(state.stepLaborRates, oldName)){
    state.stepLaborRates[newName] = state.stepLaborRates[oldName];
    delete state.stepLaborRates[oldName];
  }
}
// Default ค่าแรง/ชม. offered for a step in the create-formula labor grid — pulled from what was set
// at Settings > ขั้นตอนผลิต; falls back to the old flat standard rate (70) when that step's rate at
// Settings hasn't been configured (still 0), so existing behavior/tests are unchanged until a manager
// actually sets a rate there.
function stepDefaultLaborRate(step){
  const r = state.stepLaborRates && state.stepLaborRates[step];
  return (typeof r==='number' && r>0)? r : 70;
}
function settingsListHtml(list, key, editable, inUseFn){
  let html='';
  list.forEach(function(name, i){
    html += '<div class="settings-item"><span class="idx mono">'+(i+1)+'</span>'+
      '<input type="text" data-rename="'+key+'" data-idx="'+i+'" value="'+esc(name)+'" '+(editable?'':'disabled')+'/>'+
      (editable? '<button class="btn sm danger" data-rm="'+key+'" data-idx="'+i+'" title="ลบรายการนี้">ลบ</button>' : '')+
      '</div>';
  });
  if(editable){
    html += '<div class="settings-item" style="margin-top:10px;background:transparent;border-style:dashed">'+
      '<span class="idx">+</span><input type="text" id="newItem_'+key+'" placeholder="เพิ่มรายการใหม่"/>'+
      '<button class="btn sm primary" data-add="'+key+'">+ เพิ่ม</button></div>';
  }
  return html;
}
// ---- Round K: Excel import for master lists that are just a single column of names (currently
// only "โครงการ" asked for this, but written generically so it's trivial to offer to other simple
// lists later) ----
function downloadSimpleListTemplateXlsx(label, filename){
  if(!xlsxReady()) return;
  const ws = XLSX.utils.aoa_to_sheet([[label], ['ตัวอย่าง: '+label+' A']]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, label.slice(0,31));
  XLSX.writeFile(wb, filename);
}
function previewSimpleListImport(stateKey, label, rows){
  if(rows.length && new RegExp(label).test(String(rows[0][0]||''))) rows = rows.slice(1);
  const seen = {}, names = [];
  rows.forEach(function(r){
    const v = String(r[0]||'').trim();
    if(v && !seen[v]){ seen[v]=true; names.push(v); }
  });
  const existing = state[stateKey];
  const toAdd = names.filter(function(n){ return existing.indexOf(n)===-1; });
  const dupCount = names.length - toAdd.length;
  openModal('นำเข้ารายชื่อ'+label+' — พบ '+names.length+' รายการ',
    '<p class="helptext">จะเพิ่ม'+label+'ใหม่ <b style="color:var(--good, var(--accent-strong))">'+toAdd.length+'</b> รายการ'+(dupCount? ' (ข้าม '+dupCount+' รายการที่มีอยู่แล้ว)':'')+'</p>'+
    (toAdd.length? '<ul style="margin:8px 0 0 18px;font-size:13px;max-height:240px;overflow:auto">'+toAdd.map(function(n){ return '<li>'+esc(n)+'</li>'; }).join('')+'</ul>' : ''),
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button>'+(toAdd.length? '<button class="btn primary" id="confirmImportSimpleListBtn">✓ นำเข้า '+toAdd.length+' รายการ</button>' : '')
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  const confirmBtn = document.getElementById('confirmImportSimpleListBtn');
  if(confirmBtn){
    confirmBtn.addEventListener('click', function(){
      toAdd.forEach(function(n){ existing.push(n); });
      saveState(); closeModal(); render();
      toast('นำเข้า'+label+' '+toAdd.length+' รายการแล้ว','good');
    });
  }
}
// Appends a "⇩ เทมเพลต / ⇧ นำเข้า Excel" toolbar under a settings list body — shared by any tab that
// offers Excel import (โครงการ here; สถานที่ has its own import with a different row shape below).
function appendSimpleListImportTools(bodyEl, stateKey, label, editable){
  if(!editable) return;
  const row = el('<div class="btn-row" style="margin-top:12px"></div>');
  row.appendChild(el('<button class="chip-btn" data-simplelist-template="'+stateKey+'">⇩ ดาวน์โหลดเทมเพลต Excel</button>'));
  row.appendChild(el('<label class="chip-btn" style="cursor:pointer">⇧ นำเข้าไฟล์ Excel<input type="file" class="simplelist-import-input" data-simplelist-import="'+stateKey+'" data-simplelist-label="'+esc(label)+'" accept=".xlsx,.xls" style="display:none"/></label>'));
  bodyEl.appendChild(row);
}
// ---- Round K: สถานที่ (locations) tab — รหัสสถานที่/ชื่อสถานที่/ประเภท, own CRUD + Excel import ----
function settingsLocationsHtml(editable){
  let html = '';
  if(editable){
    html += '<div class="btn-row" style="margin-bottom:12px">'+
      '<button class="chip-btn" id="downloadLocationTemplateBtn">⇩ ดาวน์โหลดเทมเพลต Excel</button>'+
      '<label class="chip-btn" style="cursor:pointer">⇧ นำเข้าไฟล์ Excel<input type="file" id="importLocationInput" accept=".xlsx,.xls" style="display:none"/></label>'+
    '</div>';
  }
  html += '<div class="table-wrap"><table><thead><tr><th>รหัสสถานที่</th><th>ชื่อสถานที่</th><th>ประเภท</th><th></th></tr></thead><tbody>';
  state.locations.forEach(function(loc, i){
    html += '<tr>'+
      '<td><input type="text" class="mono" data-locfield="code" data-idx="'+i+'" value="'+esc(loc.code)+'" '+(editable?'':'disabled')+' style="width:110px"/></td>'+
      '<td><input type="text" data-locfield="name" data-idx="'+i+'" value="'+esc(loc.name)+'" '+(editable?'':'disabled')+'/></td>'+
      '<td><input type="text" data-locfield="type" data-idx="'+i+'" value="'+esc(loc.type)+'" '+(editable?'':'disabled')+' style="width:140px"/></td>'+
      '<td>'+(editable? '<button class="btn sm danger" data-rm-location="'+i+'" title="ลบรายการนี้">ลบ</button>' : '')+'</td>'+
      '</tr>';
  });
  if(!state.locations.length) html += '<tr><td colspan="4" class="helptext" style="padding:16px">ยังไม่มีรายการสถานที่</td></tr>';
  html += '</tbody></table></div>';
  if(editable){
    html += '<div class="form-grid" style="margin-top:12px;max-width:640px">'+
      field('รหัสสถานที่','locNewCode','text','')+
      field('ชื่อสถานที่','locNewName','text','')+
      field('ประเภท','locNewType','text','')+
      '<div class="field"><button class="btn primary" id="addLocationBtn" style="width:100%">+ เพิ่มสถานที่</button></div>'+
    '</div>';
  }
  return html;
}
function downloadLocationTemplateXlsx(){
  if(!xlsxReady()) return;
  const data = [['รหัสสถานที่','ชื่อสถานที่','ประเภท'], ['LOC-01','คลังวัตถุดิบหลัก','คลังสินค้า']];
  const ws = XLSX.utils.aoa_to_sheet(data);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'สถานที่');
  XLSX.writeFile(wb, 'location_template.xlsx');
}
function previewLocationImport(rows){
  if(rows.length && /รหัสสถานที่/.test(String(rows[0][0]||''))) rows = rows.slice(1);
  const existingCodes = {}; state.locations.forEach(function(l){ existingCodes[l.code]=true; });
  const valid = [], skipped = [];
  const seenInFile = {};
  rows.forEach(function(r, i){
    const code = String(r[0]||'').trim(), name = String(r[1]||'').trim(), type = String(r[2]||'').trim();
    const rowNo = i+2;
    if(!code || !name){ skipped.push({rowNo:rowNo, reason:'ไม่ได้ระบุรหัสสถานที่หรือชื่อสถานที่'}); return; }
    if(existingCodes[code] || seenInFile[code]){ skipped.push({rowNo:rowNo, reason:'รหัส "'+code+'" มีอยู่แล้ว'}); return; }
    seenInFile[code]=true;
    valid.push({code:code, name:name, type:type});
  });
  openModal('นำเข้ารายชื่อสถานที่ — พบ '+rows.length+' แถว',
    '<p class="helptext">จะเพิ่มสถานที่ใหม่ <b style="color:var(--good, var(--accent-strong))">'+valid.length+'</b> รายการ'+(skipped.length? ' และข้าม <b style="color:var(--critical)">'+skipped.length+'</b> แถว (ดูเหตุผลด้านล่าง)':'')+'</p>'+
    (valid.length? '<div class="table-wrap" style="margin-top:10px;max-height:240px;overflow:auto"><table><thead><tr><th>รหัส</th><th>ชื่อ</th><th>ประเภท</th></tr></thead><tbody>'+
      valid.map(function(v){ return '<tr><td class="mono">'+esc(v.code)+'</td><td>'+esc(v.name)+'</td><td>'+esc(v.type)+'</td></tr>'; }).join('')+'</tbody></table></div>' : '')+
    (skipped.length? '<div class="section-title">แถวที่ข้าม</div><ul style="margin:4px 0 0 18px;font-size:12.5px;max-height:160px;overflow:auto">'+skipped.map(function(x){ return '<li>แถวที่ '+x.rowNo+': '+esc(x.reason)+'</li>'; }).join('')+'</ul>' : ''),
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button>'+(valid.length? '<button class="btn primary" id="confirmImportLocationsBtn">✓ นำเข้า '+valid.length+' รายการ</button>' : '')
  );
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  const confirmBtn = document.getElementById('confirmImportLocationsBtn');
  if(confirmBtn){
    confirmBtn.addEventListener('click', function(){
      valid.forEach(function(v){ state.locations.push(v); });
      saveState(); closeModal(); render();
      toast('นำเข้าสถานที่ '+valid.length+' รายการแล้ว','good');
    });
  }
}
// ---- Round K/M: กำหนดสิทธิ์ (module permissions) tab — role × module access-level matrix, plus
// role management (add/rename/delete) since Round M ----
function settingsPermissionsHtml(editable){
  const addRow = editable
    ? '<div class="btn-row" style="margin-bottom:12px"><input type="text" id="newRoleInput" placeholder="ชื่อบทบาทใหม่ เช่น ช่างเทคนิค" style="max-width:240px"/><button type="button" class="btn sm primary" id="addRoleBtn">+ เพิ่มบทบาท</button></div>'
    : '';
  let html = addRow+'<div class="table-wrap"><table><thead><tr><th>บทบาท</th>'+
    PERMISSION_MODULES.map(function(m){ return '<th style="text-align:center;font-size:11px;white-space:nowrap">'+esc(m.label)+'</th>'; }).join('')+
    '</tr></thead><tbody>';
  state.roles.forEach(function(r){
    const perms = state.rolePermissions[r.id]||{};
    const labelCell = editable
      ? '<input type="text" class="role-label-input mono" data-role="'+esc(r.id)+'" value="'+esc(r.label)+'" style="min-width:110px"/>'
      : '<b>'+esc(r.label)+'</b>';
    const rmBtn = (editable && !r.builtin)
      ? ' <button type="button" class="btn sm danger" data-rm-role="'+esc(r.id)+'" title="ลบบทบาทนี้">ลบ</button>' : '';
    const builtinTag = r.builtin? ' <span class="helptext" style="font-size:10px;white-space:nowrap">(บทบาทหลัก — ลบไม่ได้)</span>' : '';
    html += '<tr><td style="white-space:nowrap">'+labelCell+builtinTag+rmBtn+'</td>'+
      PERMISSION_MODULES.map(function(m){
        const val = PERMISSION_LEVELS.indexOf(perms[m.id])!==-1 ? perms[m.id] : 'view';
        return '<td style="text-align:center"><select class="perm-select" data-role="'+esc(r.id)+'" data-mod="'+m.id+'" '+(editable?'':'disabled')+'>'+
          '<option value="edit"'+(val==='edit'?' selected':'')+'>แก้ไข</option>'+
          '<option value="view"'+(val==='view'?' selected':'')+'>ใช้งาน</option>'+
          '<option value="none"'+(val==='none'?' selected':'')+'>ไม่ใช้งาน</option>'+
        '</select></td>';
      }).join('')+
    '</tr>';
  });
  html += '</tbody></table></div>';
  return html;
}
function settingsStepsHtml(editable){
  let html='';
  state.productionSteps.forEach(function(name, i){
    const isLast = i===state.productionSteps.length-1;
    html += '<div class="settings-item"><span class="idx mono">'+(i+1)+'</span>'+
      '<input type="text" data-rename="step" data-idx="'+i+'" value="'+esc(name)+'" '+(editable?'':'disabled')+'/>'+
      '<span style="display:flex;align-items:center;gap:4px;font-size:12px;color:var(--text-secondary);white-space:nowrap">ค่าแรง/ชม.<input type="number" min="0" step="1" class="mono" data-steprate="'+i+'" value="'+(state.stepLaborRates[name]||0)+'" '+(editable?'':'disabled')+' style="width:70px;padding:3px 5px;border-radius:5px;border:1px solid var(--border-strong);background:var(--surface)"/>บาท</span>'+
      (editable? '<button class="btn sm" data-stepmove="up" data-idx="'+i+'" '+(i===0?'disabled':'')+' title="เลื่อนขึ้น">↑</button>'+
        '<button class="btn sm" data-stepmove="down" data-idx="'+i+'" '+(isLast?'disabled':'')+' title="เลื่อนลง">↓</button>'+
        '<button class="btn sm danger" data-rm="step" data-idx="'+i+'" title="ลบขั้นตอนนี้">ลบ</button>' : '')+
      '</div>';
  });
  if(editable){
    html += '<div class="settings-item" style="margin-top:10px;background:transparent;border-style:dashed">'+
      '<span class="idx">+</span><input type="text" id="newItem_step" placeholder="เพิ่มขั้นตอนผลิตใหม่"/>'+
      '<button class="btn sm primary" data-add="step">+ เพิ่ม</button></div>';
  }
  return html;
}
function settingsIntegrationsHtml(editable){
  const statusLine = (function(){
    if(!apiConfigured()) return 'ยังไม่ได้ตั้งค่า';
    if(syncState.status==='error') return 'ผิดพลาด — '+esc(syncState.lastError);
    if(syncState.lastSyncAt) return 'ซิงค์ล่าสุด '+new Date(syncState.lastSyncAt).toLocaleString('th-TH');
    return 'ตั้งค่าแล้ว ยังไม่เคยซิงค์';
  })();
  return (
    '<div class="section-title" style="margin-top:0">🗄 ฐานข้อมูล Google Sheet</div>'+
    '<p class="helptext">ระบบนี้เชื่อมกับ Google Sheet ผ่าน Apps Script Web App ตัวเดียวกันสำหรับทุกคนที่ใช้ไฟล์นี้ — URL ถูกฝังไว้ในตัวไฟล์เรียบร้อยแล้ว ไม่ต้องตั้งค่าจากหน้านี้อีก ถ้าทีมพัฒนาปรับปรุงระบบฝั่ง Apps Script แล้ว Deploy เป็นเวอร์ชันใหม่ทับ Deployment เดิม (URL เดิม) ทุกคนที่ใช้ไฟล์นี้จะได้รับการอัปเดตโดยอัตโนมัติโดยไม่ต้องทำอะไรเพิ่ม</p>'+
    '<div class="field" style="max-width:640px"><label>Apps Script Web App URL (ฝังไว้ในระบบแล้ว — แก้ไขจากหน้านี้ไม่ได้)</label><input type="text" value="'+esc(config.sheetApiUrl||'')+'" disabled/></div>'+
    (editable? (
      '<div class="btn-row" style="margin-top:8px">'+
        '<button class="btn sm" id="testSheetBtn">🔌 ทดสอบการเชื่อมต่อ</button>'+
        '<button class="btn sm" id="pullBtn">⬇ ดึงข้อมูลจาก Sheet</button>'+
        '<button class="btn sm" id="pushBtn">⬆ ส่งข้อมูลขึ้น Sheet</button>'+
      '</div>'+
      '<p class="helptext" style="margin-top:12px">🔄 ระบบซิงค์ข้อมูลกับ Google Sheet ให้อัตโนมัติเสมอ ทั้งตอนบันทึกข้อมูล (ส่งขึ้น) และตอนเปิดหน้าเว็บ (ดึงลงมา) — ทุกอุปกรณ์ที่เปิดลิงก์นี้จะเห็นข้อมูลชุดเดียวกัน ไม่ต้องตั้งค่าเพิ่มเติม ใช้ปุ่มด้านบนเฉพาะกรณีต้องการบังคับดึง/ส่งข้อมูลทันทีโดยไม่ต้องรอ</p>'
    ) : '')+
    '<p class="helptext" id="sheetSyncStatusLine" style="margin-top:8px">สถานะ: '+statusLine+'</p>'+
    '<div class="section-title">🔗 เชื่อมต่อ ECOUNT API</div>'+
    '<p class="helptext">ระบบส่งข้อมูลเข้า ECOUNT ผ่าน Apps Script ตัวเดียวกับฐานข้อมูล Google Sheet ด้านบน (ต้องกรอก URL ก่อน) โดย <b>credential จริงของ ECOUNT (COM_CODE / USER_ID / API_CERT_KEY) ต้องตั้งค่าใน "Script Properties" ของ Apps Script เท่านั้น</b> — ห้ามใส่ในเว็บนี้เด็ดขาด เพราะไฟล์นี้จะถูก publish เป็นเว็บสาธารณะบน GitHub Pages ใครก็เปิดดู source ได้ ดูวิธีตั้งค่าใน README.md</p>'+
    (editable? '<div class="btn-row"><button class="btn sm" id="ecountTestBtn">🧪 ทดสอบเชื่อมต่อ ECOUNT</button></div>' : '')+
    '<p class="helptext" id="ecountTestResult" style="margin-top:6px"></p>'
  );
}
function settingsResetHtml(editable){
  const checkRows = RESET_DATA_CATEGORIES.map(function(c){
    return '<tr><td><label style="display:flex;align-items:center;gap:8px;cursor:pointer"><input type="checkbox" class="reset-chk" id="resetChk-'+c.key+'" data-key="'+c.key+'" checked/> '+esc(c.label)+'</label></td><td class="th-num mono">'+c.count().toLocaleString('th-TH')+' รายการ</td></tr>';
  }).join('');
  return (
    '<div style="background:var(--critical-soft);border:1px solid var(--critical);border-radius:var(--radius);padding:16px 18px;margin-bottom:18px">'+
      '<div style="font-weight:700;color:var(--critical);margin-bottom:6px">⚠️ คำเตือน — การล้างข้อมูลไม่สามารถย้อนกลับได้</div>'+
      '<p class="helptext" style="margin:0">ใช้ฟังก์ชันนี้เมื่อต้องการล้างข้อมูลตัวอย่าง/ข้อมูลทดสอบออกจากระบบ ก่อนเริ่มใช้งานจริง — <b>เลือกเฉพาะรายการที่ต้องการล้าง</b> ด้านล่างนี้ ข้อมูลที่ถูกลบจะ<b>ไม่สามารถกู้คืนได้</b></p>'+
    '</div>'+
    '<div class="section-title" style="margin-top:0">เลือกรายการที่ต้องการล้าง</div>'+
    (editable? '<div class="btn-row" style="margin-bottom:8px"><button type="button" class="chip-btn" id="resetSelectAllBtn">เลือกทั้งหมด</button><button type="button" class="chip-btn" id="resetSelectNoneBtn">ไม่เลือกเลย</button></div>' : '')+
    '<div class="table-wrap"><table><thead><tr><th>รายการ (ติ๊กเพื่อเลือกล้าง)</th><th class="th-num">จำนวนปัจจุบัน</th></tr></thead><tbody>'+checkRows+'</tbody></table></div>'+
    '<p class="helptext" style="margin-top:8px">รายการที่ถูกเลือก เลขที่เอกสารที่เกี่ยวข้อง (WO / PR / SO / บันทึกผลผลิตรายวัน) จะเริ่มนับใหม่จาก 1 เฉพาะประเภทที่ถูกล้างเท่านั้น</p>'+
    '<div class="section-title">ข้อมูลหน้าตั้งค่า — จะไม่ถูกล้างโดยปุ่มนี้เด็ดขาด</div>'+
    '<p class="helptext">หมวดหมู่สินค้า, หมวดหมู่วัตถุดิบ, แผนก, ขั้นตอนผลิต, ผู้ปฏิบัติงาน, โครงการ, สถานที่, สิทธิ์การใช้งาน และการตั้งค่าการเชื่อมต่อ Google Sheet/ECOUNT ที่หน้า "ตั้งค่า" จะไม่ถูกล้างไม่ว่าจะเลือกช่องด้านบนอย่างไรก็ตาม (ไม่มีช่องให้เลือกล้างข้อมูลกลุ่มนี้) — แต่ระบบจะ<b>ปิดซิงค์อัตโนมัติให้ทันที</b>ทุกครั้งที่กดล้างข้อมูล เพื่อป้องกันข้อมูลว่างถูกส่งทับข้อมูลจริงบน Google Sheet โดยไม่ตั้งใจ เมื่อพร้อมใช้งานจริงแล้วให้กลับมาเปิดซิงค์อัตโนมัติ หรือกดปุ่ม "ส่งข้อมูลขึ้น Sheet" ที่แท็บ "การเชื่อมต่อ" ด้วยตนเองอีกครั้ง</p>'+
    (editable? '<div class="btn-row" style="margin-top:16px"><button class="btn danger" id="openResetDataBtn">🗑 ล้างข้อมูลที่เลือก</button></div>' : '')
  );
}
function renderSettings(){
  const wrap = document.createElement('div');
  const editable = canEdit('settings');
  const tabs = el('<div class="tabs-row">'+
    '<button class="tab-btn'+(ui.settingsTab==='categories'?' active':'')+'" data-stab="categories">หมวดหมู่สินค้า</button>'+
    '<button class="tab-btn'+(ui.settingsTab==='matCategories'?' active':'')+'" data-stab="matCategories">หมวดหมู่วัตถุดิบ</button>'+
    '<button class="tab-btn'+(ui.settingsTab==='departments'?' active':'')+'" data-stab="departments">แผนก</button>'+
    '<button class="tab-btn'+(ui.settingsTab==='steps'?' active':'')+'" data-stab="steps">ขั้นตอนผลิต</button>'+
    '<button class="tab-btn'+(ui.settingsTab==='operators'?' active':'')+'" data-stab="operators">ผู้ปฏิบัติงาน</button>'+
    '<button class="tab-btn'+(ui.settingsTab==='projects'?' active':'')+'" data-stab="projects">โครงการ</button>'+
    '<button class="tab-btn'+(ui.settingsTab==='locations'?' active':'')+'" data-stab="locations">สถานที่</button>'+
    '<button class="tab-btn'+(ui.settingsTab==='permissions'?' active':'')+'" data-stab="permissions">กำหนดสิทธิ์</button>'+
    '<button class="tab-btn'+(ui.settingsTab==='subBom'?' active':'')+'" data-stab="subBom">BOM ย่อย</button>'+
    '<button class="tab-btn'+(ui.settingsTab==='integrations'?' active':'')+'" data-stab="integrations">การเชื่อมต่อ</button>'+
    '<button class="tab-btn'+(ui.settingsTab==='resetData'?' active':'')+'" data-stab="resetData">ล้างข้อมูล</button>'+
  '</div>');
  wrap.appendChild(tabs);

  const card = el('<div class="card"></div>');
  const meta = ({
    categories: {title:'หมวดหมู่สินค้า', desc:'ใช้จัดกลุ่มสินค้าในหน้าสูตรการผลิตและต้นทุนการผลิต'},
    matCategories: {title:'หมวดหมู่วัตถุดิบ', desc:'ใช้แสดงในหน้าใบขอซื้อและคลังวัตถุดิบ'},
    departments: {title:'แผนก', desc:'รายชื่อแผนกในองค์กรสำหรับอ้างอิงทั่วทั้งระบบ'},
    steps: {title:'ขั้นตอนผลิต', desc:'ลำดับขั้นตอนการผลิตที่ใช้ในสูตรการผลิต ใบสั่งผลิต และบันทึกผลผลิตรายวัน — เลื่อนลำดับได้ด้วยปุ่ม ↑ ↓ (QC เป็นขั้นตอนบังคับสุดท้ายของทุกสินค้า ลบไม่ได้) กำหนดค่าแรง/ชม. มาตรฐานของแต่ละขั้นตอนได้ที่นี่ — จะไปแสดงเป็นค่าเริ่มต้นอัตโนมัติที่หน้า "สร้างสูตรการผลิต" ทุกครั้งที่สร้างสูตรใหม่'},
    operators: {title:'ผู้ปฏิบัติงาน', desc:'รายชื่อผู้ปฏิบัติงานสำหรับเลือกที่หน้าใบสั่งงานย่อย (ใบสั่งผลิต)'},
    projects: {title:'โครงการ', desc:'รายชื่อโครงการสำหรับเลือกตอนออกใบขอซื้อ (PR) — เพิ่มทีละรายการหรือนำเข้าจาก Excel ก็ได้ — เพิ่มแล้วจะอยู่ในระบบถาวร ไม่หายแม้รีเฟรชหน้าเว็บ จนกว่าจะลบออกเองที่นี่'},
    locations: {title:'สถานที่', desc:'รายชื่อสถานที่ (คลัง/โรงงาน/หน้างาน ฯลฯ) — รหัสสถานที่/ชื่อสถานที่/ประเภท — เพิ่มทีละรายการหรือนำเข้าจาก Excel ก็ได้'},
    permissions: {title:'กำหนดสิทธิ์', desc:'เพิ่มบทบาทใหม่ได้เอง (บทบาทหลักของระบบลบไม่ได้ แต่เปลี่ยนชื่อได้) และกำหนดสิทธิ์การเข้าถึงแต่ละโมดูล (หน้า) ต่อบทบาทได้ 3 ระดับ: แก้ไข = ดู+แก้ไขข้อมูลได้, ใช้งาน = ดูได้อย่างเดียว, ไม่ใช้งาน = ซ่อนเมนูนี้ทั้งหมดสำหรับบทบาทนั้น'},
    subBom: {title:'BOM ย่อย', desc:'สินค้าระหว่างทำที่มีสูตรการผลิตของตัวเอง (สูตรย่อย) — เลือกใช้เป็นวัตถุดิบ/ส่วนประกอบในสูตรการผลิตอื่นได้จากหน้า "สูตรการผลิต"'},
    integrations: {title:'การเชื่อมต่อ', desc:'เชื่อมฐานข้อมูล Google Sheet และ ECOUNT API สำหรับใช้งานร่วมกันทั้งทีม'},
    resetData: {title:'ล้างข้อมูล', desc:'ล้างข้อมูลตัวอย่าง/ข้อมูลทดสอบทั้งหมด ก่อนเริ่มใช้งานระบบจริง'},
  })[ui.settingsTab];
  card.appendChild(el('<div class="card-head"><div><h2>'+esc(meta.title)+'</h2></div></div>'));
  const body = document.createElement('div');
  if(ui.settingsTab==='categories') body.innerHTML = settingsListHtml(state.categories, 'cat', editable);
  else if(ui.settingsTab==='matCategories') body.innerHTML = settingsListHtml(state.materialCategories, 'matcat', editable);
  else if(ui.settingsTab==='departments') body.innerHTML = settingsListHtml(state.departments, 'dept', editable);
  else if(ui.settingsTab==='steps') body.innerHTML = settingsStepsHtml(editable);
  else if(ui.settingsTab==='operators') body.innerHTML = settingsListHtml(state.operators, 'operator', editable);
  else if(ui.settingsTab==='projects'){ body.innerHTML = settingsListHtml(state.projects, 'project', editable); appendSimpleListImportTools(body, 'projects', 'โครงการ', editable); }
  else if(ui.settingsTab==='locations') body.innerHTML = settingsLocationsHtml(editable);
  else if(ui.settingsTab==='permissions') body.innerHTML = settingsPermissionsHtml(editable);
  else if(ui.settingsTab==='subBom') body.innerHTML = settingsSubBomHtml();
  else if(ui.settingsTab==='integrations') body.innerHTML = settingsIntegrationsHtml(editable);
  else if(ui.settingsTab==='resetData') body.innerHTML = settingsResetHtml(editable);
  card.appendChild(body);
  if(!editable) card.appendChild(el('<div class="empty-locked">🔒 บทบาทปัจจุบันดูข้อมูลได้อย่างเดียว — สลับเป็น "ผู้จัดการโรงงาน" เพื่อแก้ไขการตั้งค่า</div>'));
  wrap.appendChild(card);

  wrap.addEventListener('click', function(e){
    const tabBtn = e.target.closest('[data-stab]');
    if(tabBtn){ ui.settingsTab = tabBtn.dataset.stab; render(); return; }
    const subBomBtn = e.target.closest('[data-act="edit-subformula"]');
    if(subBomBtn) return openEditFormulaModal(subBomBtn.dataset.pid);
    if(!editable) return;

    const listOf = { cat:state.categories, matcat:state.materialCategories, dept:state.departments, step:state.productionSteps, operator:state.operators, project:state.projects };
    const inUseOf = { cat:categoryInUse, matcat:materialCategoryInUse, dept:function(){return false;}, step:stepInUse, operator:operatorInUse, project:projectInUse };
    const labelOf = { cat:'หมวดหมู่สินค้า', matcat:'หมวดหมู่วัตถุดิบ', dept:'แผนก', step:'ขั้นตอนผลิต', operator:'ผู้ปฏิบัติงาน', project:'โครงการ' };

    const addBtn = e.target.closest('[data-add]');
    if(addBtn){
      const key = addBtn.dataset.add;
      const input = document.getElementById('newItem_'+key);
      const val = (input.value||'').trim();
      if(!val) return toast('กรุณาระบุชื่อรายการ','critical');
      const list = listOf[key];
      if(list.indexOf(val)!==-1) return toast('มีรายการนี้อยู่แล้ว','critical');
      if(key==='step') state.stepLaborRates[val] = 0;
      list.push(val); saveState(); render(); toast('เพิ่ม'+labelOf[key]+' "'+val+'" แล้ว','good');
      return;
    }
    const rmBtn = e.target.closest('[data-rm]');
    if(rmBtn){
      const key = rmBtn.dataset.rm; const idx = parseInt(rmBtn.dataset.idx,10);
      const list = listOf[key]; const name = list[idx];
      if(key==='step' && name==='QC') return toast('QC เป็นขั้นตอนบังคับสุดท้ายของทุกสินค้า ไม่สามารถลบได้','critical');
      if(list.length<=1 && key!=='project') return toast('ต้องมีอย่างน้อย 1 รายการ','critical');
      if(inUseOf[key](name)) return toast('"'+name+'" ถูกใช้งานอยู่ในข้อมูลปัจจุบัน กรุณาเปลี่ยนรายการที่เกี่ยวข้องก่อนลบ','critical');
      if(key==='step') delete state.stepLaborRates[name];
      list.splice(idx,1); saveState(); render(); toast('ลบ'+labelOf[key]+' "'+name+'" แล้ว','good');
      return;
    }
    const moveBtn = e.target.closest('[data-stepmove]');
    if(moveBtn){
      const idx = parseInt(moveBtn.dataset.idx,10);
      const dir = moveBtn.dataset.stepmove==='up'? -1 : 1;
      const list = state.productionSteps;
      const swapIdx = idx+dir;
      if(swapIdx<0 || swapIdx>=list.length) return;
      const tmp = list[idx]; list[idx]=list[swapIdx]; list[swapIdx]=tmp;
      saveState(); render();
      return;
    }

    if(e.target.id==='testSheetBtn'){
      const url = config.sheetApiUrl;
      if(!url) return toast('ยังไม่ได้ฝัง Apps Script Web App URL ไว้ในระบบ','critical');
      toast('กำลังทดสอบการเชื่อมต่อ...', 'good');
      fetch(url+'?action=ping').then(function(r){ return r.json(); }).then(function(res){
        toast(res.ok? 'เชื่อมต่อ Google Sheet สำเร็จ ✓' : 'เชื่อมต่อไม่สำเร็จ: '+res.message, res.ok?'good':'critical');
      }).catch(function(err){ toast('เชื่อมต่อไม่สำเร็จ: '+err, 'critical'); });
      return;
    }
    if(e.target.id==='pullBtn'){
      if(isDirty()){
        openModal('มีข้อมูลที่ยังไม่ได้ส่งขึ้น Sheet',
          '<p class="helptext">เครื่องนี้มีข้อมูลที่แก้ไขแล้วแต่ยังไม่ได้ส่งขึ้น Google Sheet — ถ้าดึงข้อมูลตอนนี้ การแก้ไขล่าสุดในเครื่องนี้จะถูกทับด้วยข้อมูลจาก Sheet ต้องการดึงข้อมูลต่อหรือไม่?</p>',
          '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn danger" id="confirmPullOverwrite">ดึงข้อมูล (ทับของในเครื่อง)</button>');
        document.getElementById('modalCancel').addEventListener('click', closeModal);
        document.getElementById('confirmPullOverwrite').addEventListener('click', function(){ closeModal(); syncPull(false); });
        return;
      }
      syncPull(false);
      return;
    }
    if(e.target.id==='pushBtn'){ syncPush(false); return; }
    if(e.target.id==='ecountTestBtn'){
      const resultEl = document.getElementById('ecountTestResult');
      resultEl.textContent = 'กำลังทดสอบ...';
      ecountTestConnection().then(function(res){
        resultEl.textContent = (res.ok? '✓ ' : '✗ ') + res.message;
      }).catch(function(err){ resultEl.textContent = '✗ '+err; });
      return;
    }
    if(e.target.id==='resetSelectAllBtn'){
      document.querySelectorAll('.reset-chk').forEach(function(chk){ chk.checked = true; });
      return;
    }
    if(e.target.id==='resetSelectNoneBtn'){
      document.querySelectorAll('.reset-chk').forEach(function(chk){ chk.checked = false; });
      return;
    }
    if(e.target.id==='openResetDataBtn'){
      const selectedKeys = Array.prototype.slice.call(document.querySelectorAll('.reset-chk:checked')).map(function(chk){ return chk.dataset.key; });
      if(!selectedKeys.length) return toast('กรุณาเลือกอย่างน้อย 1 รายการที่ต้องการล้าง','critical');
      const selectedLabels = RESET_DATA_CATEGORIES.filter(function(c){ return selectedKeys.indexOf(c.key)!==-1; }).map(function(c){ return c.label; });
      const CONFIRM_PHRASE = 'ล้างข้อมูล';
      openModal('ยืนยันการล้างข้อมูล',
        '<p class="helptext">การดำเนินการนี้จะลบข้อมูลที่เลือกไว้ออกจากระบบอย่างถาวร <b>ไม่สามารถย้อนกลับได้</b>:</p>'+
        '<ul style="margin:8px 0 0 18px;font-size:13px">'+selectedLabels.map(function(l){ return '<li>'+esc(l)+'</li>'; }).join('')+'</ul>'+
        '<p class="helptext" style="margin-top:10px">ข้อมูลหน้าตั้งค่า (หมวดหมู่/แผนก/ขั้นตอนผลิต/ผู้ปฏิบัติงาน/โครงการ/สถานที่/สิทธิ์การใช้งาน/การเชื่อมต่อ) จะไม่ถูกล้าง</p>'+
        '<div class="field" style="max-width:420px;margin-top:10px"><label>พิมพ์ "'+CONFIRM_PHRASE+'" เพื่อยืนยัน</label><input type="text" id="resetConfirmInput" placeholder="'+CONFIRM_PHRASE+'" autocomplete="off"></div>',
        '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn danger" id="confirmResetDataBtn" disabled>🗑 ล้างข้อมูลถาวร</button>',
        '');
      document.getElementById('modalCancel').addEventListener('click', closeModal);
      const resetConfirmInput = document.getElementById('resetConfirmInput');
      const confirmResetDataBtn = document.getElementById('confirmResetDataBtn');
      resetConfirmInput.addEventListener('input', function(){
        confirmResetDataBtn.disabled = resetConfirmInput.value.trim() !== CONFIRM_PHRASE;
      });
      confirmResetDataBtn.addEventListener('click', function(){
        if(resetConfirmInput.value.trim() !== CONFIRM_PHRASE) return;
        closeModal();
        clearAllBusinessData(selectedKeys);
      });
      resetConfirmInput.focus();
      return;
    }
  });
  wrap.addEventListener('change', function(e){
    if(!editable) return;
    const input = e.target.closest('[data-rename]'); if(!input) return;
    const key = input.dataset.rename; const idx = parseInt(input.dataset.idx,10);
    const listOf = { cat:state.categories, matcat:state.materialCategories, dept:state.departments, step:state.productionSteps, operator:state.operators, project:state.projects };
    const list = listOf[key];
    const oldName = list[idx];
    const newName = (input.value||'').trim();
    if(!newName){ input.value=oldName; return toast('ชื่อรายการห้ามว่าง','critical'); }
    if(newName===oldName) return;
    if(list.indexOf(newName)!==-1){ input.value=oldName; return toast('มีรายการนี้อยู่แล้ว','critical'); }
    if(key==='step' && oldName==='QC'){ input.value=oldName; return toast('QC เป็นขั้นตอนบังคับสุดท้ายของทุกสินค้า ไม่สามารถแก้ไขชื่อได้','critical'); }
    list[idx] = newName;
    if(key==='cat') settingsRenameCategory(oldName, newName);
    if(key==='matcat') settingsRenameMatCategory(oldName, newName);
    if(key==='step') settingsRenameStep(oldName, newName);
    if(key==='operator') state.workOrders.forEach(function(w){ if(w.subWoOperator) Object.keys(w.subWoOperator).forEach(function(k){ if(w.subWoOperator[k]===oldName) w.subWoOperator[k]=newName; }); });
    if(key==='project') settingsRenameProject(oldName, newName);
    saveState(); render(); toast('เปลี่ยนชื่อเป็น "'+newName+'" แล้ว','good');
  });

  wrap.addEventListener('change', function(e){
    if(!editable) return;
    const rateInput = e.target.closest('[data-steprate]'); if(!rateInput) return;
    const idx = parseInt(rateInput.dataset.steprate,10);
    const step = state.productionSteps[idx]; if(!step) return;
    state.stepLaborRates[step] = Math.max(0, parseFloat(rateInput.value)||0);
    saveState();
    toast('บันทึกค่าแรง/ชม. ของขั้นตอน "'+step+'" แล้ว — จะใช้เป็นค่าเริ่มต้นอัตโนมัติเมื่อสร้างสูตรการผลิตใหม่','good');
  });

  // ---- Round K: simple-list (โครงการ) Excel import — template download + file picker ----
  wrap.addEventListener('click', function(e){
    const tmplBtn = e.target.closest('[data-simplelist-template]');
    if(tmplBtn){ downloadSimpleListTemplateXlsx('โครงการ', 'project_template.xlsx'); return; }
  });
  wrap.addEventListener('change', function(e){
    const importInput = e.target.closest('[data-simplelist-import]');
    if(!importInput) return;
    const file = importInput.files[0]; if(!file) return;
    if(!xlsxReady()){ importInput.value=''; return; }
    const stateKey = importInput.dataset.simplelistImport, label = importInput.dataset.simplelistLabel;
    const reader = new FileReader();
    reader.onload = function(ev){ previewSimpleListImport(stateKey, label, parseWorkbookRows(ev.target.result)); };
    reader.readAsArrayBuffer(file);
    importInput.value='';
  });

  // ---- Round K: สถานที่ (locations) tab — CRUD + Excel import ----
  wrap.addEventListener('click', function(e){
    if(!editable) return;
    if(e.target.id==='downloadLocationTemplateBtn'){ downloadLocationTemplateXlsx(); return; }
    if(e.target.id==='addLocationBtn'){
      const code = (document.getElementById('locNewCode').value||'').trim();
      const name = (document.getElementById('locNewName').value||'').trim();
      const type = (document.getElementById('locNewType').value||'').trim();
      if(!code || !name) return toast('กรุณาระบุรหัสสถานที่และชื่อสถานที่','critical');
      if(state.locations.some(function(l){ return l.code===code; })) return toast('มีรหัสสถานที่นี้อยู่แล้ว','critical');
      state.locations.push({code:code, name:name, type:type});
      saveState(); render(); toast('เพิ่มสถานที่ "'+name+'" แล้ว','good');
      return;
    }
    const rmLocBtn = e.target.closest('[data-rm-location]');
    if(rmLocBtn){
      const idx = parseInt(rmLocBtn.dataset.rmLocation,10);
      const loc = state.locations[idx]; if(!loc) return;
      state.locations.splice(idx,1); saveState(); render();
      toast('ลบสถานที่ "'+loc.name+'" แล้ว','good');
      return;
    }
  });
  wrap.addEventListener('change', function(e){
    if(e.target.id==='importLocationInput'){
      const file = e.target.files[0]; if(!file) return;
      if(!xlsxReady()){ e.target.value=''; return; }
      const reader = new FileReader();
      reader.onload = function(ev){ previewLocationImport(parseWorkbookRows(ev.target.result)); };
      reader.readAsArrayBuffer(file);
      e.target.value='';
      return;
    }
    const locField = e.target.closest('[data-locfield]');
    if(locField){
      if(!editable) return;
      const idx = parseInt(locField.dataset.idx,10);
      const field_ = locField.dataset.locfield;
      const loc = state.locations[idx]; if(!loc) return;
      const val = (locField.value||'').trim();
      if((field_==='code'||field_==='name') && !val){ locField.value = loc[field_]; return toast((field_==='code'?'รหัสสถานที่':'ชื่อสถานที่')+'ห้ามว่าง','critical'); }
      if(field_==='code' && val!==loc.code && state.locations.some(function(l,i){ return i!==idx && l.code===val; })){ locField.value = loc.code; return toast('มีรหัสสถานที่นี้อยู่แล้ว','critical'); }
      loc[field_] = val;
      saveState();
      return;
    }
  });

  // ---- Round K/M: กำหนดสิทธิ์ (module permissions + role management) ----
  // Never let the LAST role holding "edit" access to the "settings" module lose it — that would lock
  // everyone out of ever reopening this tab to undo the change (or add a role back) again.
  function settingsEditHolderCount(exceptRole){
    return state.roles.filter(function(r){
      return r.id!==exceptRole && state.rolePermissions[r.id] && state.rolePermissions[r.id].settings==='edit';
    }).length;
  }
  wrap.addEventListener('change', function(e){
    if(e.target.classList.contains('perm-select')){
      if(!editable) return;
      const role = e.target.dataset.role, mod = e.target.dataset.mod;
      const newVal = e.target.value;
      if(!state.rolePermissions[role]) state.rolePermissions[role] = defaultRolePermissionsFor(role);
      const oldVal = state.rolePermissions[role][mod];
      if(mod==='settings' && oldVal==='edit' && newVal!=='edit' && settingsEditHolderCount(role)===0){
        e.target.value = 'edit';
        return toast('ต้องมีอย่างน้อย 1 บทบาทที่ "แก้ไข" โมดูล "ตั้งค่า" ได้เสมอ — ป้องกันการถูกล็อกออกจากหน้านี้','critical');
      }
      state.rolePermissions[role][mod] = newVal;
      saveState(); render();
      const roleLabel = (state.roles.find(function(r){ return r.id===role; })||{}).label || role;
      const modLabel = (PERMISSION_MODULES.find(function(m){ return m.id===mod; })||{}).label || mod;
      const levelLabel = {edit:'แก้ไข', view:'ใช้งาน', none:'ไม่ใช้งาน (ซ่อนเมนู)'}[newVal] || newVal;
      toast('ปรับสิทธิ์ "'+roleLabel+'" ('+modLabel+') เป็น "'+levelLabel+'" แล้ว','good');
      return;
    }
    if(e.target.classList.contains('role-label-input')){
      if(!editable) return;
      const id = e.target.dataset.role;
      const val = (e.target.value||'').trim();
      const role = state.roles.find(function(r){ return r.id===id; });
      if(!role) return;
      if(!val){ e.target.value = role.label; return toast('ชื่อบทบาทห้ามว่าง','critical'); }
      if(state.roles.some(function(r){ return r.id!==id && r.label===val; })){ e.target.value = role.label; return toast('มีบทบาทชื่อนี้อยู่แล้ว','critical'); }
      role.label = val; saveState(); render();
      return;
    }
  });
  wrap.addEventListener('click', function(e){
    if(e.target.id==='addRoleBtn'){
      if(!editable) return;
      const input = document.getElementById('newRoleInput');
      const label = (input.value||'').trim();
      if(!label) return toast('กรุณาระบุชื่อบทบาทใหม่','critical');
      if(state.roles.some(function(r){ return r.label===label; })) return toast('มีบทบาทชื่อนี้อยู่แล้ว','critical');
      const id = 'role_'+(state.nextRoleSeq++);
      // New custom roles start able to VIEW every module but EDIT none — a safe, visible-but-inert
      // default the admin then dials in per module, rather than either extreme (full access or fully
      // hidden) by surprise.
      state.roles.push({id:id, label:label, builtin:false});
      state.rolePermissions[id] = defaultRolePermissionsFor(id);
      PERMISSION_MODULES.forEach(function(m){ state.rolePermissions[id][m.id] = 'view'; });
      saveState(); render();
      toast('เพิ่มบทบาท "'+label+'" แล้ว — ตั้งค่าสิทธิ์แต่ละโมดูลได้จากตารางด้านล่าง','good');
      return;
    }
    const rmRoleBtn = e.target.closest('[data-rm-role]');
    if(rmRoleBtn){
      if(!editable) return;
      const id = rmRoleBtn.dataset.rmRole;
      const role = state.roles.find(function(r){ return r.id===id; });
      if(!role) return;
      if(role.builtin) return toast('บทบาทหลักของระบบลบไม่ได้','critical');
      if(ui.role===id) return toast('ไม่สามารถลบบทบาทที่กำลังใช้งานอยู่ในขณะนี้ได้ — สลับไปบทบาทอื่นที่มุมซ้ายล่างก่อน','critical');
      if(state.rolePermissions[id] && state.rolePermissions[id].settings==='edit' && settingsEditHolderCount(id)===0){
        return toast('ลบบทบาทนี้ไม่ได้ — เป็นบทบาทเดียวที่เหลือที่ "แก้ไข" โมดูล "ตั้งค่า" ได้ (ป้องกันล็อกทุกคนออกจากหน้านี้)','critical');
      }
      state.roles = state.roles.filter(function(r){ return r.id!==id; });
      delete state.rolePermissions[id];
      saveState(); render();
      toast('ลบบทบาท "'+role.label+'" แล้ว','good');
      return;
    }
  });

  return wrap;
}

/* ======================= สต็อกจาก DATA HUB (ECOUNT) =======================
 * getState ของ backend ใส่ยอดคงเหลือจาก Data Hub มาใน materials[].stock / products[].stock แล้ว และแนบ
 * state.hubInfo บอกที่มาของแต่ละรหัส ส่วนนี้มีหน้าที่แสดงที่มาและสั่งดึงใหม่เท่านั้น */
function hubStampText(s){ return fmtDateThai(String(s).slice(0,10))+(String(s).slice(11) && String(s).slice(11)!=='00:00'? ' '+String(s).slice(11)+' น.' : ''); }
function hubTagHtml(id){
  const h = state.hubInfo;
  if(!h || !h.asOf) return '';
  const it = h.items[id];
  const line = function(t, bad){ return '<div class="helptext" style="margin-top:2px'+(bad?';color:var(--critical)':'')+'">'+t+'</div>'; };
  if(!it) return line('ไม่พบใน ECOUNT', true);
  if(it.stale) return line('ยอดเก่า '+hubStampText(it.at), true);
  if(it.used) return line('ECOUNT '+fmtNum(it.qty)+' หักเบิก '+fmtNum(it.used));
  return it.qty<0? line('ติดลบใน ECOUNT', true) : '';
}
function hubOrders(){ return (state.hubInfo && state.hubInfo.orders) || { sure:{}, ask:{}, covered:{}, asOf:'', receiptAsOf:'', staleDays:0 }; }
function hubIncoming(id){ return (hubOrders().sure[id]||[]).reduce(function(s,o){ return s+o.left; }, 0); }
function hubOrderHtml(id, quiet){
  const o = hubOrders(), text = function(x){ return esc(x.ref)+' จำนวน '+fmtNum(x.left)+(x.due? ' กำหนด '+fmtDateThai(x.due) : ''); };
  return (o.sure[id]? '<div class="helptext" style="margin-top:2px">กำลังเข้า '+o.sure[id].map(text).join(', ')+'</div>' : '')+
    (o.ask[id]? '<div class="helptext" style="margin-top:2px'+(quiet? '' : ';color:var(--critical)')+'" title="เลยกำหนดส่งหรือยังไม่มีใบสั่งซื้อ ระบบจึงไม่นับเป็นของเข้า">ถามก่อนสั่งซ้ำ '+o.ask[id].map(text).join(', ')+'</div>' : '');
}
function hubOrdersWarning(){
  const o = hubOrders();
  if(o.error) return 'อ่านใบสั่งซื้อจาก Data Hub ไม่ได้: '+esc(o.error);
  return o.staleDays>2? 'รายงานใบสั่งซื้อถึง '+hubStampText(o.asOf)+' และการรับของถึง '+hubStampText(o.receiptAsOf)+' เก่ากว่าสต็อก '+o.staleDays+' วัน ควรส่งเข้า Data Hub ใหม่ก่อนสั่งซื้อ' : '';
}
function hubBar(list, summary){
  const h = state.hubInfo;
  const bar = el('<div class="card" style="margin-bottom:16px;padding:12px 16px"><div style="display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;justify-content:space-between"><div id="hubText"></div><div class="btn-row"></div></div></div>');
  const text = bar.querySelector('#hubText');
  if(h && h.asOf){
    const found = list.filter(function(x){ return h.items[x.id]; });
    const neg = found.filter(function(x){ return h.items[x.id].qty<0; }).length;
    text.innerHTML = '<b>ยอดคงเหลือจาก ECOUNT ผ่าน Data Hub ('+esc(h.company)+') ณ '+hubStampText(h.asOf)+'</b><div class="helptext">'+(summary || 'พบ '+found.length+' จาก '+list.length+' รหัส'+(neg? ' ติดลบ '+neg+' รหัส' : ''))+(h.error? ' <span style="color:var(--critical)">ดึงรอบล่าสุดไม่ได้ แสดงยอดที่ดึงไว้ก่อนหน้า: '+esc(h.error)+'</span>' : '')+'</div>'+(hubOrdersWarning()? '<div class="helptext" style="color:var(--critical)">'+hubOrdersWarning()+'</div>' : '');
  } else {
    text.innerHTML = '<b style="color:var(--critical)">ยังไม่ได้ยอดจาก Data Hub</b><div class="helptext">ตัวเลขด้านล่างเป็นยอดที่บันทึกในระบบนี้'+(h && h.error? ' ('+esc(h.error)+')' : '')+'</div>';
  }
  const btn = el('<button class="btn sm">⟳ ดึงยอดล่าสุด</button>');
  btn.addEventListener('click', function(){ btn.disabled = true; btn.textContent = 'กำลังดึง...'; hubRefresh().then(function(){ render(); }); });
  bar.querySelector('.btn-row').appendChild(btn);
  return bar;
}
// ส่งงานที่ค้างบันทึกขึ้นไปก่อนเสมอ ไม่เช่นนั้นการดึงจะทับสิ่งที่เพิ่งแก้ในเครื่องนี้ (กติกาเดียวกับตอนเปิดหน้าเว็บ)
function hubRefresh(){
  if(!apiConfigured()) return Promise.resolve();
  if(syncPushTimer) clearTimeout(syncPushTimer);
  return (isDirty()? syncPush(true) : Promise.resolve()).then(function(){
    if(isDirty()) throw new Error('ยังส่งข้อมูลที่แก้ไว้ขึ้น Google Sheet ไม่ได้');
    return planningCall({action:'planningHubRefresh'});
  }).then(function(){ return syncPull(true); }).then(function(){ toast('ดึงยอดล่าสุดจาก Data Hub แล้ว','good'); })
    .catch(function(err){ toast('ดึงยอดจาก Data Hub ไม่สำเร็จ: '+(err.message||err),'critical'); });
}
function planningCall(body){
  return fetch(config.sheetApiUrl, { method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'}, body: JSON.stringify(body) })
    .then(function(r){ return r.json(); })
    .then(function(res){ if(!res.ok) throw new Error(res.message||'ไม่มีข้อมูลตอบกลับ'); return res; });
}

/* ======================= VIEW: แผนวัตถุดิบ & สั่งซื้อ =======================
 * ตัวเลขคำนวณที่ backend (StockPlanning.gs) จากข้อมูลใน Google Sheet จึงต้องส่งสิ่งที่แก้ค้างไว้ขึ้นไปก่อน */
const planView = { data:null, error:'', loading:false, checked:{} };
function loadPlan(){
  if(planView.loading) return;
  planView.loading = true; planView.error = '';
  if(syncPushTimer) clearTimeout(syncPushTimer);
  (isDirty()? syncPush(true) : Promise.resolve()).then(function(){ return planningCall({action:'planningLoad'}); }).then(function(res){
    planView.data = res.data; planView.checked = {};
    planBuys().forEach(function(m){ planView.checked[m.id] = m.short>0 && !m.ask.length; }); // ติ๊กไว้ให้เฉพาะของที่งานรออยู่ และไม่มีใบเดิมใน ECOUNT ที่ต้องถามก่อน
  }).catch(function(err){ planView.error = String(err.message||err); })
    .then(function(){ planView.loading = false; if(ui.view==='plan') render(); });
}
function planBuys(){
  return planView.data.materials.filter(function(m){ return m.buy && materialById(m.id) && !ui.prDraft.some(function(d){ return d.materialId===m.id; }); })
    .sort(function(a,b){ return (b.short>0)-(a.short>0) || (a.buy.orderBy||'9').localeCompare(b.buy.orderBy||'9') || (b.buy.cost||0)-(a.buy.cost||0); });
}
function renderPlan(){
  const wrap = document.createElement('div');
  const editable = canEdit('pr');
  if(!planView.data){
    if(!apiConfigured()) planView.error = 'ยังไม่ได้เชื่อมต่อ Google Sheet';
    else if(!planView.error) loadPlan();
    wrap.appendChild(el('<div class="card"><div class="card-head"><div><h2>'+(planView.error? 'คำนวณแผนไม่สำเร็จ' : 'กำลังคำนวณแผนจากสต็อกล่าสุด')+'</h2><p>'+esc(planView.error)+'</p></div>'+(planView.error? '<button class="btn sm" id="planReload">ลองใหม่</button>' : '')+'</div></div>'));
  } else {
    const d = planView.data, buys = planBuys();
    const jobs = d.jobs, short = jobs.filter(function(j){ return j.status==='short'; }), late = buys.filter(function(m){ return m.buy.late; });
    const need = buys.filter(function(m){ return m.short>0; }).length;
    const sel = buys.filter(function(m){ return planView.checked[m.id]; });
    const story = !jobs.length? 'ยังไม่มีใบสั่งผลิตที่เปิดอยู่' : short.length? short.length+' จาก '+jobs.length+' งานผลิตยังขาดวัตถุดิบ' : 'งานผลิตทั้ง '+jobs.length+' งานไม่มีของขาด';
    const lead = short.length? 'งานแรกที่ติดคือ '+short[0].id+' '+short[0].name+' ผลิตได้ '+fmtNum(short[0].canNow)+' จาก '+fmtNum(short[0].qty)+' '+short[0].unit : buys.length? 'มี '+buys.length+' รายการต่ำกว่าขั้นต่ำที่ควรเติม' : 'ไม่มีรายการที่ต้องสั่งซื้อ';
    const head = el('<div class="card" style="margin-bottom:16px"><div class="card-head"><div><h2>'+esc(story)+'</h2><p>'+esc(lead)+'</p></div><div class="btn-row"><button class="btn sm" id="planReload">'+(planView.loading? 'กำลังคำนวณ...' : '⟳ คำนวณใหม่')+'</button>'+
      '<a class="btn sm" target="_blank" rel="noopener" href="'+esc(config.sheetApiUrl)+'?action=planning">จำลองแผนและดูต้นทุน ↗</a></div></div></div>');
    wrap.appendChild(head);
    const warn = hubOrdersWarning();
    if(warn) wrap.appendChild(el('<div class="card" style="margin-bottom:16px;padding:12px 16px"><b style="color:var(--critical)">'+warn+'</b></div>'));
    const tiles = el('<div class="grid grid-4"></div>');
    tiles.innerHTML = statTile('งานที่ผลิตได้ทันที', jobs.filter(function(j){ return j.status==='ready'; }).length+'/'+jobs.length, 'จากของในคลังตอนนี้') +
      statTile('วัตถุดิบที่งานรออยู่', fmtNum(need), 'รายการที่ต้องซื้อ') + statTile('เลยวันควรสั่งซื้อ', fmtNum(late.length), 'ต้องสั่งทันที') +
      statTile('มูลค่าที่เลือกไว้', fmtTHB(sel.reduce(function(t,m){ return t+(m.buy.cost||0); },0)), sel.length+' รายการ ตามราคาซื้อล่าสุด');
    wrap.appendChild(tiles);
    if(jobs.length){
      const jc = el('<div class="card" style="margin-top:16px"><div class="card-head"><div><h2>แต่ละงานผลิตได้กี่ชุด</h2></div></div><div class="table-wrap"></div></div>');
      jc.querySelector('.table-wrap').innerHTML = '<table><thead><tr><th>งาน</th><th>กำหนดเสร็จ</th><th class="th-num">ผลิตได้ทันที</th><th class="th-num">วัตถุดิบที่ขาด</th><th>สถานะ</th></tr></thead><tbody>'+
        jobs.map(function(j){ const p = j.status==='ready'? ['good','พร้อมผลิต'] : j.status==='waiting'? ['warning','รอของเข้า'] : ['critical','ยังขาดของ'];
          return '<tr><td>'+esc(j.name)+'<div class="helptext">'+esc(j.id)+'</div></td><td class="mono">'+(j.due? fmtDateThai(j.due) : '-')+'</td><td class="num mono">'+fmtNum(j.canNow)+' / '+fmtNum(j.qty)+' '+esc(j.unit)+'</td><td class="num mono">'+j.shortCount+'</td><td><span class="pill '+p[0]+'"><span class="dot"></span>'+p[1]+'</span></td></tr>'; }).join('')+'</tbody></table>';
      wrap.appendChild(jc);
    }
    const bc = el('<div class="card" style="margin-top:16px"><div class="card-head"><div><h2>ต้องสั่งอะไร ภายในวันไหน</h2><p>หักของในคลัง ของที่จองให้งานอื่น ใบขอซื้อ และใบสั่งซื้อใน ECOUNT ที่ยังไม่รับของแล้ว ระบบเลือกไว้ให้เฉพาะรายการที่งานผลิตรออยู่ และไม่มีใบเดิมใน ECOUNT ที่ต้องยืนยันก่อน</p></div>'+
      (editable? '<button class="btn sm primary" id="planToPr" '+(sel.length? '' : 'disabled')+'>🧾 ใส่ร่างใบขอซื้อ ('+sel.length+')</button>' : '')+'</div><div class="table-wrap"></div></div>');
    bc.querySelector('.table-wrap').innerHTML = '<table><thead><tr><th class="checkbox-cell">'+(editable && buys.length? '<input type="checkbox" id="planAll" aria-label="เลือกทั้งหมด" '+(sel.length===buys.length? 'checked' : '')+'/>' : '')+'</th><th>วัตถุดิบ</th><th>ควรสั่งภายใน</th><th class="th-num">คงเหลือ</th><th class="th-num">ควรสั่ง</th><th class="th-num">มูลค่า (บาท)</th><th>ใช้กับงาน</th></tr></thead><tbody>'+
      (buys.map(function(m){ return '<tr><td class="checkbox-cell">'+(editable? '<input type="checkbox" aria-label="เลือก '+esc(m.name)+'" data-plansel="'+esc(m.id)+'" '+(planView.checked[m.id]? 'checked' : '')+'/>' : '')+'</td><td>'+esc(m.name)+'<div class="helptext mono">'+esc(m.id)+'</div></td>'+
        '<td>'+(m.buy.late? '<span class="pill critical"><span class="dot"></span>สั่งทันที</span>' : m.buy.orderBy? fmtDateThai(m.buy.orderBy) : 'เติมขั้นต่ำ')+'</td><td class="num mono">'+fmtNum(m.rawStock)+hubTagHtml(m.id)+hubOrderHtml(m.id)+'</td>'+
        '<td class="num mono" style="font-weight:700">'+fmtNum(m.buy.useQty, m.buy.useQty%1? 2 : 0)+' '+esc(m.unit)+'</td><td class="num mono">'+(m.buy.cost===null? 'ไม่มีราคา' : fmtTHB(m.buy.cost))+'</td><td>'+esc(m.users.join(', ')||'-')+'</td></tr>'; }).join('') ||
        '<tr><td colspan="7" class="helptext" style="padding:16px">ไม่มีรายการที่ต้องสั่งซื้อ หรืออยู่ในร่างใบขอซื้อแล้ว</td></tr>')+'</tbody></table>';
    wrap.appendChild(bc);
  }
  wrap.addEventListener('change', function(e){
    if(e.target.id==='planAll'){ planBuys().forEach(function(m){ planView.checked[m.id] = e.target.checked; }); render(); }
    else if(e.target.dataset.plansel){ planView.checked[e.target.dataset.plansel] = e.target.checked; render(); }
  });
  wrap.addEventListener('click', function(e){
    if(e.target.id==='planReload'){ planView.error=''; loadPlan(); render(); return; }
    if(e.target.id==='planToPr'){
      const pick = planBuys().filter(function(m){ return planView.checked[m.id]; });
      pick.forEach(function(m){ addToPrDraft(m.id, m.buy.useQty); ui.prDraftChecked[m.id] = true; });
      const dates = pick.map(function(m){ return m.buy.needBy; }).filter(Boolean).sort();
      if(dates.length && !ui.prNeededDate) ui.prNeededDate = dates[0];
      planView.data = null; ui.view='pr'; ui.prTab='draft'; render();
      toast('ใส่ร่างใบขอซื้อ '+pick.length+' รายการแล้ว ตรวจจำนวนก่อนกดออกใบขอซื้อ','good');
    }
  });
  return wrap;
}

/* ======================= WIRING ======================= */
const VIEW_RENDERERS = {
  overview: renderOverview, bom: renderBOM, cost: renderCost, mrp: renderMRP, plan: renderPlan, pr: renderPR,
  wo: renderWO, kanban: renderKanban, shopfloor: renderShopfloor, stock: renderStock, purchaseStatus: renderPurchaseStatus, wip: renderWIP, fg: renderFG,
  ai: renderAI, settings: renderSettings,
};
// Round M: roles are user-manageable now (add/rename/delete at ตั้งค่า > กำหนดสิทธิ์), so this
// dropdown's options can no longer be built once at boot — it's rebuilt every render() from the
// live state.roles, but only actually touches the DOM (and re-wires its listener) when the role
// list has actually changed since last time, so it doesn't fight the browser's own <select> focus.
function renderRoleSelect(){
  const sel = document.getElementById('roleSelect');
  if(!sel) return;
  const signature = state.roles.map(function(r){ return r.id+''+r.label; }).join('');
  if(sel.dataset.builtFor !== signature){
    sel.innerHTML = '';
    state.roles.forEach(function(r){ sel.appendChild(el('<option value="'+esc(r.id)+'">'+esc(r.label)+'</option>')); });
    sel.dataset.builtFor = signature;
    if(!sel.dataset.wired){
      sel.addEventListener('change', function(){ ui.role = sel.value; render(); });
      sel.dataset.wired = '1';
    }
  }
  sel.value = ui.role;
}
document.getElementById('themeToggle').addEventListener('click', function(){
  const rootEl = document.documentElement;
  const cur = rootEl.getAttribute('data-theme');
  if(cur==='dark'){ rootEl.setAttribute('data-theme','light'); }
  else if(cur==='light'){ rootEl.removeAttribute('data-theme'); }
  else { rootEl.setAttribute('data-theme','dark'); }
});
document.getElementById('resetBtn').addEventListener('click', function(){
  openModal('รีเซ็ตข้อมูลตัวอย่าง','<p class="helptext">การรีเซ็ตจะล้างข้อมูลที่บันทึกไว้ในเบราว์เซอร์นี้ทั้งหมด และกลับไปใช้ข้อมูลตัวอย่างเริ่มต้น ต้องการดำเนินการต่อหรือไม่?</p>',
    '<button class="btn ghost" id="modalCancel">ยกเลิก</button><button class="btn danger" id="confirmReset">รีเซ็ตข้อมูล</button>');
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  document.getElementById('confirmReset').addEventListener('click', function(){ closeModal(); resetData(); });
});
document.getElementById('viewRoot').addEventListener('click', function(e){ const t = e.target.closest('[data-stocktab]'); if(t){ ui.stockTab = t.dataset.stocktab; render(); } });
document.getElementById('menuBtn').addEventListener('click', function(){ document.getElementById('sidebar').classList.toggle('open'); });
document.getElementById('syncStatusTag').addEventListener('click', function(){ ui.view='settings'; ui.settingsTab='integrations'; render(); });

const DRAFT_KEY = 'agriforgeMrp_prDraft_v1';
try{ const saved = JSON.parse(localStorage.getItem(DRAFT_KEY)); if(Array.isArray(saved)) ui.prDraft = saved.filter(function(d){ return materialById(d.materialId); }); }catch(e){}
window.addEventListener('pagehide', function(){ try{ localStorage.setItem(DRAFT_KEY, JSON.stringify(ui.prDraft)); }catch(e){} });
try{
  render();
  // Always sync with the shared Google Sheet on load, so every device shows the same real data
  // (see the Round Y note in scheduleAutoSync() above for why push is no longer opt-in either).
  // One thing an unconditional pull-on-boot must NOT do: overwrite a local edit that this same
  // browser made but never got around to pushing (e.g. the tab was closed before the debounced
  // auto-push fired, or the device was offline at the time). isDirty() tracks exactly that case.
  //   - dirty:     push the pending local edit up FIRST, then pull to reconcile with whatever
  //                else changed on the Sheet meanwhile. If the push itself fails (still offline),
  //                skip the pull entirely — pulling now would clobber the still-unsynced edit
  //                with older Sheet data, which is the exact bug this is guarding against.
  //   - not dirty: nothing local is at risk, so just pull straight away as before.
  if(apiConfigured()){
    if(isDirty()){
      syncPush(true).then(function(){ if(!isDirty()){ syncPull(true); } });
    } else {
      syncPull(true);
    }
  }
}catch(bootErr){
  console.error('Fatal boot error:', bootErr);
  document.body.innerHTML =
    '<div style="max-width:640px;margin:60px auto;padding:24px;font-family:sans-serif;line-height:1.6;color:#222">'+
      '<h2>ระบบเปิดไม่สำเร็จ</h2>'+
      '<p>เกิดข้อผิดพลาดที่ทำให้ระบบเริ่มทำงานไม่ได้ กดปุ่มด้านล่างเพื่อล้างข้อมูลเก่าที่อาจค้างอยู่ในเบราว์เซอร์นี้แล้วเริ่มใหม่ (ข้อมูลที่เคยกรอกไว้ในเครื่องนี้จะถูกล้างไปด้วย) หรือคัดลอกข้อความด้านล่างส่งกลับมาเพื่อให้ช่วยตรวจสอบ</p>'+
      '<button id="emergencyResetBtn" style="padding:10px 16px;font-size:14px;cursor:pointer;margin-bottom:14px">ล้างข้อมูลเก่าแล้วเริ่มใหม่</button>'+
      '<pre style="white-space:pre-wrap;background:#f3f3f3;padding:12px;border-radius:8px;font-size:12px;color:#333">'+esc(String(bootErr&&bootErr.stack||bootErr))+'</pre>'+
    '</div>';
  const emergencyBtn = document.getElementById('emergencyResetBtn');
  if(emergencyBtn) emergencyBtn.addEventListener('click', function(){
    try{ localStorage.removeItem(STORAGE_KEY); localStorage.removeItem(CONFIG_KEY); }catch(e){}
    location.reload();
  });
}
