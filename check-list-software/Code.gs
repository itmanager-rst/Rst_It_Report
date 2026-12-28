const SHEET_NAME = "Licenses";
const NUM_COLS = 19; 

/* ───────────── อ่านข้อมูล ───────────── */
function doGet(e) {
  const action = (e && e.parameter && e.parameter.action) || "";
  if (action === "getLicenseData") {
    const sheet = getSheet_();
    const last = sheet.getLastRow();
    let rows = [];
    if (last >= 2) {
      rows = sheet.getRange(2, 1, last - 1, NUM_COLS).getValues();
    }
    // แปลงรูปแบบวันที่ให้ปลอดภัย ป้องกัน JSON พังเวลารับส่ง
    const safeRows = rows.map(row => {
      return row.map(cell => (cell instanceof Date) ? cell.toISOString().split('T')[0] : cell);
    });
    return json_(safeRows);
  }
  return json_({ success: false, message: "unknown action" });
}

/* ───────────── เขียนข้อมูล ───────────── */
function doPost(e) {
  let body = {};
  try { 
    body = JSON.parse(e.postData.contents); 
  } catch (err) {
    return json_({ success: false, message: "invalid JSON format" });
  }

  try {
    if (body.action === "saveOrUpdateLicense") return json_(saveOrUpdate_(body));
    if (body.action === "deleteLicense")      return json_(deleteLicense_(body));
    return json_({ success: false, message: "unknown action" });
  } catch (err) {
    return json_({ success: false, message: String(err) });
  }
}

/* บันทึกหรืออัปเดต */
function saveOrUpdate_(b) {
  if (!b.id || String(b.id).trim() === "") {
    return { success: false, message: "กรุณาระบุรหัสเครื่อง (id)" };
  }
  const sheet = getSheet_();
  const id = String(b.id).trim();
  const originalId = String(b.originalId || "").trim();

  // จัดเรียงลำดับอาร์เรย์ให้แมปตรงกับชุดดัชนี C ของหน้า HTML (0 ถึง 18)
  const rowValues = [
    id,                  // 0: ID
    b.name || "",        // 1: NAME
    b.software || "",    // 2: SOFTWARE
    b.version || "",     // 3: VERSION
    b.serial || "",      // 4: SERIAL
    b.exp || "Never",    // 5: EXP
    b.ma || "",          // 6: MA
    b.user || "",        // 7: USER
    b.os || "",          // 8: OS
    b.cpu || "",         // 9: CPU
    b.ram || "",         // 10: RAM
    b.deviceId || "",    // 11: DEVICEID
    b.productId || "",   // 12: PRODUCTID
    b.systemType || "",  // 13: SYSTYPE
    b.note || "",        // 14: NOTE
    b.images || "",      // 15: IMAGES
    b.recdate || "",     // 16: RECDATE
    b.recorderName || "",// 17: RECORDER
    b.verifierName || "" // 18: VERIFIER
  ];

  const last = sheet.getLastRow();
  const ids = last >= 2 ? sheet.getRange(2, 1, last - 1, 1).getValues() : [];
  const findRow = key => {
    for (let i = 0; i < ids.length; i++) {
      if (String(ids[i][0]).trim() === key) return i + 2;
    }
    return -1;
  };

  // โหมดแก้ไข
  if (originalId) {
    const r = findRow(originalId);
    if (r === -1) return { success: false, message: "ไม่พบข้อมูลเดิมรหัส " + originalId };
    if (id !== originalId && findRow(id) !== -1) {
      return { success: false, message: "รหัสเครื่อง " + id + " มีอยู่แล้ว กรุณาใช้รหัสอื่น" };
    }
    sheet.getRange(r, 1, 1, NUM_COLS).setValues([rowValues]);
    return { success: true, message: "แก้ไขข้อมูลเครื่อง " + id + " เรียบร้อย" };
  }

  // โหมดบันทึกใหม่
  const r = findRow(id);
  if (r !== -1) {
    sheet.getRange(r, 1, 1, NUM_COLS).setValues([rowValues]);
    return { success: true, message: "อัปเดตข้อมูลเครื่อง " + id + " เรียบร้อย" };
  }
  sheet.appendRow(rowValues);
  return { success: true, message: "บันทึกเครื่องใหม่ " + id + " เรียบร้อย" };
}

/* ลบข้อมูล */
function deleteLicense_(b) {
  const sheet = getSheet_();
  const id = String(b.id || "").trim();
  const last = sheet.getLastRow();
  if (!id || last < 2) return { success: false, message: "ไม่พบข้อมูล" };
  const ids = sheet.getRange(2, 1, last - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]).trim() === id) {
      sheet.deleteRow(i + 2);
      return { success: true, message: "ลบข้อมูลเครื่อง " + id + " แล้ว" };
    }
  }
  return { success: false, message: "ไม่พบรหัสเครื่อง " + id };
}

/* ───────────── ตัวช่วยจัดการตารางและเปิดสิทธิ์รับส่งข้อมูลข้ามโดเมน ───────────── */
function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
    sheet.appendRow(["id","name","software","version","serial","exp","ma","user",
                     "os","cpu","ram","deviceId","productId","systemType","note","images","recdate",
                     "recorderName", "verifierName"]); 
  }
  return sheet;
}

function json_(obj) {
  // บังคับการส่งข้อมูลกลับในรูปแบบที่อนุญาตให้เข้าถึงได้จากภายนอกโดเมน (CORS Bypass)
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}