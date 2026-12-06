/**
 * RST IT Action Plan - Backend API (Google Apps Script)
 * Dev: tana.pittayatanadol
 */

const SHEET_NAME = 'ActionPlans';
const MAP_FOLDER_ID = '1g-azGRuCtxKgxH6NIlmW6P2BbNpDgB9r';
const DEFAULT_MAP_FILE_ID = '1PQ8as9X7LEuLK657wzNVkwck6PLSZQjI';
const MAP_FILE_ID_PROPERTY = 'RST_NETWORK_MAP_FILE_ID';
const MAP_META_PROPERTY = 'RST_NETWORK_MAP_META';
const MAP_MAX_BYTES = 8 * 1024 * 1024;

// Run this function once from the Apps Script editor after adding Drive scopes.
// Google will display the OAuth consent screen for Google Drive access.
function authorizeNetworkMapDrive() {
  const folder = DriveApp.getFolderById(MAP_FOLDER_ID);
  const file = DriveApp.getFileById(DEFAULT_MAP_FILE_ID);
  return 'Drive access ready: ' + folder.getName() + ' / ' + file.getName();
}

// รันฟังก์ชันนี้ 1 ครั้งเพื่อสร้างตารางและข้อมูลตั้งต้น (หากยังไม่มีชีต)
function setupInitialData() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
  }
  sheet.clear();

  const headers = [
    'ID', 'Year', 'Phase', 'Week', 'Subject', 'Description',
    'Status', 'Progress', 'Reason_Analysis', 'Remark', 'Updated_At', 'Sort_Order'
  ];
  sheet.appendRow(headers);
  sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#e2e8f0');

  const now = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM-dd HH:mm:ss');
  const initialRows = [
    ['ACT-01', '2026', 'ปี 2026', 1, 'Network Optimization', 'ปรับปรุงจุดอับสัญญาณและจัดการ VLAN ให้เป็นระเบียบตามที่สำรวจไว้', 'เสร็จสิ้น', 100, 'สำรวจจุดอับสัญญาณครบทุกสาขาและปรับ Channel/VLAN บน MikroTik และ Aruba AP เรียบร้อย', 'แก้ไขจุดที่ต้องปรับปรุงเพิ่มจากเดือนแรก', now],
    ['ACT-02', '2026', 'ปี 2026', 1, 'Access & Identity Control', 'จัดระเบียบสิทธิ์พนักงาน (Google Workspace/Office 365) และเปิดใช้ MFA', 'กำลังดำเนินการ', 70, 'เปิดใช้ MFA ให้กลุ่มผู้บริหารและบัญชีแล้ว เหลือพนักงานหน้าร้านบางสาขาที่ต้องนัดรีโมทตั้งค่า', 'ต่อเนื่องจาก Account Inventory และการขอสิทธิ์เดือนแรก', now],
    ['ACT-03', '2026', 'ปี 2026', 1, 'Bandwidth Management', 'ตั้งค่าการจำกัดความเร็ว (Queue) และจัดลำดับความสำคัญของ Traffic (QoS)', 'รอดำเนินการ', 0, 'รอเก็บ Log ปริมาณการใช้งานช่วงพีคของระบบ ERP (ECOUNT/Bplus) ก่อนกำหนดเพดาน Queue', 'ปรับปรุงประสิทธิภาพเน็ตหลังจากเช็คสัญญาและทดสอบ Bandwidth', now],
    ['ACT-04', '2026', 'ปี 2026', 2, 'Core Service Redundancy', 'ตั้งค่าระบบสำรองเน็ต (Failover) ให้สลับการทำงานอัตโนมัติเมื่อเส้นหลักหลุด', 'เสร็จสิ้น', 100, 'ตั้งค่า Dual-ISP Failover บน MikroTik RB1100AHx4 พร้อม Script เช็ค Ping DNS สำเร็จ ทดสอบถอดสายเส้นหลักแล้วสลับได้ภายใน 5 วินาที', 'พัฒนาต่อจาก Backup Link Proposal เดือนแรก', now],
    ['ACT-05', '2026', 'ปี 2026', 2, 'Centralized Data Policy', 'กำหนดสิทธิ์การเข้าถึงโฟลเดอร์กลาง แยกตามแผนกอย่างชัดเจน', 'กำลังดำเนินการ', 50, 'สร้างโครงสร้าง Folder และ Permission บน Synology NAS เรียบร้อย รอหัวหน้าแต่ละแผนกยืนยันรายชื่อผู้มีสิทธิ์เข้าถึง', 'เพิ่มความปลอดภัยให้ระบบจัดเก็บข้อมูล (NAS/Cloud)', now],
    ['ACT-06', '2026', 'ปี 2026', 2, 'Storage & Backup Schedule', 'ตั้งค่าการสำรองข้อมูลอัตโนมัติ (Automated Backup) และระบบ Snapshot', 'รอดำเนินการ', 0, '', 'เปลี่ยนจากการ Backup แบบ Manual เป็นระบบอัตโนมัติ', now],
    ['ACT-07', '2026', 'ปี 2026', 3, 'VPN Client Standard', 'สร้างคู่มือและติดตั้งโปรแกรม VPN สำหรับพนักงานหรือสาขาที่ต้องเชื่อมต่อระยะไกล', 'ติดปัญหา/ล่าช้า', 30, 'ยังไม่สำเร็จทั้งหมดเนื่องจากโน้ตบุ๊กพนักงานบางเครื่องเป็น Windows รุ่นเก่าและติดสิทธิ์ Admin เครื่อง ต้องไล่อัปเดตทีละเครื่อง', 'ต่อยอดจาก Branch Connection ให้ใช้งานได้เสถียรยิ่งขึ้น', now],
    ['ACT-08', '2026', 'ปี 2026', 3, 'IT Ticket Implementation', 'เริ่มใช้งานระบบรับแจ้งซ่อมอย่างเป็นทางการ พร้อมจัดทำแบบฟอร์มบันทึกปัญหา', 'กำลังดำเนินการ', 60, 'พัฒนาตัวระบบ RST-FixPoint เสร็จแล้ว อยู่ระหว่างทดสอบ Flow แจ้งเตือนเข้ากลุ่มงาน IT', 'ต่อยอดจาก IT Support Channel เดือนแรก', now],
    ['ACT-09', '2026', 'ปี 2026', 3, 'Digital Asset Register', 'อัปเดตทะเบียนทรัพย์สินไอทีเข้าระบบดิจิทัล (เช่น Excel Online หรือระบบ Inventory)', 'รอดำเนินการ', 0, '', 'เปลี่ยนจากสมุดคุมหรือ Tag กระดาษ มาเป็นระบบดิจิทัล', now],
    ['ACT-10', '2026', 'ปี 2026', 4, 'IT Policy & Security Training', 'จัดทำคู่มือความปลอดภัยเบื้องต้นสำหรับพนักงาน (เช่น การตั้งรหัสผ่าน, การระวัง Phishing)', 'รอดำเนินการ', 0, '', 'สร้างความตระหนักรู้ด้านความปลอดภัยให้องค์กร', now],
    ['ACT-11', '2026', 'ปี 2026', 4, 'Monthly IT Summary Report', 'สรุปผลการปรับปรุงระบบและรายงานสถานะความปลอดภัยให้ผู้บริหาร', 'รอดำเนินการ', 0, '', 'ต่อยอดจาก Gap Analysis Report เพื่อรายงานความคืบหน้า', now],

    ['ACT-2027-01', '2027', 'ปี 2027', 1, '2027 Carry-Over & Branch Standardization', 'ปิดงานค้างจากปี 2026 และปรับมาตรฐาน Network / VPN / MFA ทุกสาขาให้เหมือนกัน', 'กำลังดำเนินการ', 20, 'เริ่มต้นปีด้วยการสรุปรายการค้างและไล่เก็บมาตรฐานรายสาขาเพื่อลดปัญหาซ้ำซ้อน', 'โฟกัสต้นปี 2027', now],
    ['ACT-2027-02', '2027', 'ปี 2027', 2, 'Backup Restore Drill & Storage Scaling', 'ทดสอบกู้คืนข้อมูลจาก Backup / Snapshot จริง และวางแผนเพิ่มพื้นที่เก็บข้อมูลระยะยาว', 'รอดำเนินการ', 0, '', 'ป้องกันข้อมูลสูญหายและดิสก์เต็ม', now],
    ['ACT-2027-03', '2027', 'ปี 2027', 3, 'Access Audit & Cyber Awareness 2027', 'ทบทวนสิทธิ์ผู้ใช้งานเข้า-ออก และจัดอบรมความปลอดภัยไซเบอร์ให้พนักงาน', 'รอดำเนินการ', 0, '', 'ลดความเสี่ยงด้านสิทธิ์และ Phishing', now],
    ['ACT-2027-04', '2027', 'ปี 2027', 4, 'Internal App & BI Decision Flow', 'เชื่อมโยงข้อมูลรายงาน/สต็อก/KPI ให้ผู้บริหารดูภาพรวมได้ไวขึ้น และสรุปแผนปีถัดไป', 'รอดำเนินการ', 0, '', 'ต่อยอดระบบภายในที่พัฒนาไว้', now]
  ];

  const seededRows = initialRows.map((row, index) => [...row, index + 1]);
  sheet.getRange(2, 1, seededRows.length, headers.length).setValues(seededRows);
}

// เพิ่มคอลัมน์ลำดับให้ชีตเดิมโดยไม่ต้องล้างข้อมูลหรือรัน setupInitialData ใหม่
function ensureSortOrderColumn(sheet) {
  const lastColumn = Math.max(sheet.getLastColumn(), 1);
  const headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0];
  let sortColumn = headers.indexOf('Sort_Order') + 1;

  if (sortColumn === 0) {
    sortColumn = lastColumn + 1;
    sheet.getRange(1, sortColumn).setValue('Sort_Order').setFontWeight('bold').setBackground('#e2e8f0');
  }

  const rowCount = Math.max(sheet.getLastRow() - 1, 0);
  if (rowCount > 0) {
    const range = sheet.getRange(2, sortColumn, rowCount, 1);
    const values = range.getValues();
    let changed = false;
    values.forEach((row, index) => {
      if (!Number(row[0])) {
        row[0] = index + 1;
        changed = true;
      }
    });
    if (changed) range.setValues(values);
  }

  return sortColumn;
}

// ดึงข้อมูลทั้งหมดไปแสดงบนหน้าเว็บ
function doGet(e) {
  try {
    if (e && e.parameter && e.parameter.action === 'getNetworkMap') {
      return getNetworkMapResponse();
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sheet = ss.getSheetByName(SHEET_NAME);
    if (!sheet) {
      setupInitialData();
      sheet = ss.getSheetByName(SHEET_NAME);
    }
    ensureSortOrderColumn(sheet);

    const data = sheet.getDataRange().getValues();
    if (data.length <= 1) {
      return jsonResponse({ status: 'success', data: [] });
    }

    const headers = data[0];
    const records = [];

    for (let i = 1; i < data.length; i++) {
      const row = data[i];
      if (!row[0]) continue;
      const obj = {};
      headers.forEach((h, idx) => {
        obj[h] = row[idx];
      });
      if (!obj.Year) {
        obj.Year = String(obj.ID).includes('2027') ? '2027' : '2026';
      }
      records.push(obj);
    }

    return jsonResponse({ status: 'success', data: records });
  } catch (err) {
    return jsonResponse({ status: 'error', message: err.toString() });
  }
}

// จัดการคำสั่ง create / update / delete
function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);

    const payload = JSON.parse(e.postData.contents);
    if (payload.action === 'updateNetworkMap') {
      return updateNetworkMap(payload);
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(SHEET_NAME);
    ensureSortOrderColumn(sheet);
    const data = sheet.getDataRange().getValues();
    const headers = data[0];
    const now = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM-dd HH:mm:ss');

    if (payload.action === 'reorder') {
      const orderedIds = Array.isArray(payload.orderedIds) ? payload.orderedIds.map(String) : [];
      const colSort = headers.indexOf('Sort_Order') + 1;
      if (!orderedIds.length || colSort <= 0) {
        return jsonResponse({ status: 'error', message: 'Invalid reorder data' });
      }

      const rowById = {};
      for (let i = 1; i < data.length; i++) {
        rowById[String(data[i][0]).trim()] = i + 1;
      }
      orderedIds.forEach((id, index) => {
        const rowNum = rowById[String(id).trim()];
        if (rowNum) sheet.getRange(rowNum, colSort).setValue(index + 1);
      });
      return jsonResponse({ status: 'success', message: 'Reordered' });
    }

    if (payload.action === 'update') {
      const colStatus = headers.indexOf('Status') + 1;
      const colProgress = headers.indexOf('Progress') + 1;
      const colReason = headers.indexOf('Reason_Analysis') + 1;
      const colRemark = headers.indexOf('Remark') + 1;
      const colUpdated = headers.indexOf('Updated_At') + 1;

      for (let i = 1; i < data.length; i++) {
        if (String(data[i][0]).trim() === String(payload.ID).trim()) {
          const rowNum = i + 1;
          if (colStatus > 0) sheet.getRange(rowNum, colStatus).setValue(payload.Status);
          if (colProgress > 0) sheet.getRange(rowNum, colProgress).setValue(Number(payload.Progress));
          if (colReason > 0) sheet.getRange(rowNum, colReason).setValue(payload.Reason_Analysis);
          if (colRemark > 0) sheet.getRange(rowNum, colRemark).setValue(payload.Remark);
          if (colUpdated > 0) sheet.getRange(rowNum, colUpdated).setValue(now);
          return jsonResponse({ status: 'success', message: 'Updated', id: payload.ID });
        }
      }
      return jsonResponse({ status: 'error', message: 'ID not found for update' });
    }

    if (payload.action === 'create') {
      const yearVal = String(payload.Year || '2027');
      const newId = 'ACT-' + yearVal + '-' + String(data.length).padStart(2, '0') + '-' + Math.floor(Math.random() * 90 + 10);
      const colYear = headers.indexOf('Year');
      const colWeek = headers.indexOf('Week');
      const colSort = headers.indexOf('Sort_Order');
      let nextSortOrder = 1;
      for (let i = 1; i < data.length; i++) {
        if (String(data[i][colYear] || '2026') === yearVal && Number(data[i][colWeek]) === Number(payload.Week || 1)) {
          nextSortOrder = Math.max(nextSortOrder, Number(data[i][colSort] || 0) + 1);
        }
      }
      const rowMap = {
        ID: newId,
        Year: yearVal,
        Phase: payload.Phase || ('ปี ' + yearVal),
        Week: Number(payload.Week || 1),
        Subject: payload.Subject || '',
        Description: payload.Description || '',
        Status: payload.Status || 'รอดำเนินการ',
        Progress: Number(payload.Progress || 0),
        Reason_Analysis: payload.Reason_Analysis || '',
        Remark: payload.Remark || '',
        Updated_At: now,
        Sort_Order: nextSortOrder
      };
      const newRow = headers.map(h => rowMap[h] !== undefined ? rowMap[h] : '');
      sheet.appendRow(newRow);
      return jsonResponse({ status: 'success', message: 'Created', id: newId });
    }

    if (payload.action === 'delete') {
      for (let i = 1; i < data.length; i++) {
        if (String(data[i][0]).trim() === String(payload.ID).trim()) {
          sheet.deleteRow(i + 1);
          return jsonResponse({ status: 'success', message: 'Deleted', id: payload.ID });
        }
      }
      return jsonResponse({ status: 'error', message: 'ID not found for delete' });
    }

    return jsonResponse({ status: 'error', message: 'Unknown action' });
  } catch (err) {
    return jsonResponse({ status: 'error', message: err.toString() });
  } finally {
    lock.releaseLock();
  }
}

function updateNetworkMap(payload) {
  const dataUrl = String(payload.fileData || '');
  const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    return jsonResponse({ status: 'error', message: 'รองรับเฉพาะไฟล์ JPG, PNG หรือ WEBP' });
  }

  const mimeType = match[1];
  const bytes = Utilities.base64Decode(match[2]);
  if (!bytes.length || bytes.length > MAP_MAX_BYTES) {
    return jsonResponse({ status: 'error', message: 'ไฟล์ต้องมีขนาดไม่เกิน 8 MB' });
  }

  const extension = mimeType === 'image/png' ? 'png' : (mimeType === 'image/webp' ? 'webp' : 'jpg');
  const safeName = String(payload.fileName || 'RST-Network-Map')
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9ก-๙ _-]/g, '')
    .trim() || 'RST-Network-Map';
  const timeStamp = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyyMMdd-HHmmss');
  let mapFolder;
  try {
    mapFolder = DriveApp.getFolderById(MAP_FOLDER_ID);
  } catch (err) {
    const errorText = err && err.toString ? err.toString() : String(err);
    const needsAuthorization = /อนุญาต|authoriz|permission|scope/i.test(errorText);
    return jsonResponse({
      status: 'error',
      code: needsAuthorization ? 'DRIVE_AUTH_REQUIRED' : 'DRIVE_FOLDER_ACCESS_FAILED',
      message: needsAuthorization
        ? 'Apps Script ยังไม่ได้รับสิทธิ์ Google Drive กรุณาเปิด Apps Script แล้ว Run ฟังก์ชัน authorizeNetworkMapDrive หนึ่งครั้ง จากนั้น Deploy เวอร์ชันใหม่'
        : 'Apps Script เข้าถึงโฟลเดอร์ Image ไม่สำเร็จ: ' + errorText
    });
  }

  let file;
  try {
    const blob = Utilities.newBlob(bytes, mimeType, safeName + '-' + timeStamp + '.' + extension);
    file = mapFolder.createFile(blob);
  } catch (err) {
    return jsonResponse({
      status: 'error',
      message: 'บันทึกไฟล์ลงโฟลเดอร์ Image ไม่สำเร็จ: ' + err.toString()
    });
  }

  const properties = PropertiesService.getScriptProperties();
  const previousFileId = properties.getProperty(MAP_FILE_ID_PROPERTY);
  const updatedAt = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyy-MM-dd HH:mm:ss');
  const metadata = {
    fileName: file.getName(),
    mimeType: mimeType,
    size: bytes.length,
    updatedAt: updatedAt,
    note: String(payload.note || '').slice(0, 500)
  };

  properties.setProperty(MAP_FILE_ID_PROPERTY, file.getId());
  properties.setProperty(MAP_META_PROPERTY, JSON.stringify(metadata));

  if (previousFileId && previousFileId !== file.getId()) {
    try {
      DriveApp.getFileById(previousFileId).setTrashed(true);
    } catch (ignored) {}
  }

  return jsonResponse({ status: 'success', message: 'Network map updated', map: metadata });
}

function getNetworkMapResponse() {
  const properties = PropertiesService.getScriptProperties();
  const fileId = properties.getProperty(MAP_FILE_ID_PROPERTY) || DEFAULT_MAP_FILE_ID;
  if (!fileId) {
    return jsonResponse({ status: 'success', map: null });
  }

  try {
    const file = DriveApp.getFileById(fileId);
    const blob = file.getBlob();
    const metadata = JSON.parse(properties.getProperty(MAP_META_PROPERTY) || '{}');
    metadata.fileName = metadata.fileName || file.getName();
    metadata.mimeType = metadata.mimeType || blob.getContentType();
    metadata.size = metadata.size || file.getSize();
    metadata.updatedAt = metadata.updatedAt || Utilities.formatDate(file.getLastUpdated(), 'Asia/Bangkok', 'yyyy-MM-dd HH:mm:ss');
    metadata.note = metadata.note || 'Initial Network map';
    metadata.dataUrl = 'data:' + metadata.mimeType + ';base64,' + Utilities.base64Encode(blob.getBytes());
    return jsonResponse({ status: 'success', map: metadata });
  } catch (err) {
    return jsonResponse({ status: 'error', message: 'ไม่สามารถอ่านไฟล์ Network map: ' + err.toString() });
  }
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
