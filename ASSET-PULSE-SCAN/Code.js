/**
 * Smart Scanner - PR System Professional (Backend Script)
 * Complete Version with Force MinHQ Auto-Sync, Multi-Key Mapping & Full Features
 */

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  
  try {
    var rawContent = "";
    if (e.parameter && e.parameter.contents) {
      rawContent = e.parameter.contents; 
    } else if (e.postData && e.postData.contents) {
      rawContent = e.postData.contents; 
    }
    
    if (!rawContent) {
      throw new Error("Payload is empty");
    }
    
    var payload = JSON.parse(rawContent);
    var firstItem = Array.isArray(payload) ? payload[0] : payload;
    var action = firstItem ? firstItem.action : null;

    // Helper สร้าง Key ค้นหา (ตัดขีด ตัดช่องว่าง ตัดศูนย์นำหน้า)
    function getPossibleKeys(str) {
      var s = String(str || "").trim();
      var clean = s.replace(/[- ]/g, "").toUpperCase();
      var noZero = clean.replace(/^0+/, "");
      return [s, clean, noZero];
    }

    function findDataInMap(mapObj, rawCode) {
      if (!mapObj || !rawCode) return null;
      var keys = getPossibleKeys(rawCode);
      for (var k = 0; k < keys.length; k++) {
        if (mapObj[keys[k]] !== undefined && mapObj[keys[k]] !== null) return mapObj[keys[k]];
      }
      return null;
    }

    function getFirstValid(arr) {
      for (var i = 0; i < arr.length; i++) {
        var v = arr[i];
        if (v !== undefined && v !== null && v !== "" && !isNaN(v)) {
          return Number(v);
        }
      }
      return null;
    }

    function getValueForColumn(colName, pData, minHqFallback) {
      if (!pData) pData = {};
      var colTrim = colName.trim();
      
      // 1. ค้นตามชื่อหัวคอลัมน์ตรงๆ
      if (pData[colTrim] !== undefined && pData[colTrim] !== null && pData[colTrim] !== "") return Number(pData[colTrim]);
      if (pData[colTrim.replace(/\s+/g, "")] !== undefined) return Number(pData[colTrim.replace(/\s+/g, "")]);

      // 2. เช็กคอลัมน์ Min HQ (คอลัมน์ K)
      if (colTrim.indexOf("Min") !== -1 || colTrim.indexOf("min") !== -1) {
        var minVal = getFirstValid([
          pData.minHQ, pData.min_hq, pData.minHQStock, pData.min, pData.minstock, 
          pData.minStock, pData["Min สำนักงานใหญ่"], pData["min สำนักงานใหญ่"], 
          pData.min_stock, pData.min_hq_stock
        ]);
        if (minVal !== null) return minVal;
        if (minHqFallback !== undefined && minHqFallback !== null && !isNaN(minHqFallback)) return Number(minHqFallback);
        return null;
      }

      // 3. เช็กคอลัมน์ สต๊อกสาขาต่างๆ
      if (colTrim.indexOf("เดชอุดม") !== -1) return getFirstValid([pData.stockDechudom, pData.stock_dechudom, pData.dechudom, pData["Stock เดชอุดม"], pData.stockBranch]);
      if (colTrim.indexOf("ตระการ") !== -1) return getFirstValid([pData.stockTrakan, pData.stock_trakan, pData.trakan, pData["Stock ตระการพืชผล"]]);
      if (colTrim.indexOf("เบญจลักษณ์") !== -1) return getFirstValid([pData.stockBenjalak, pData.stock_benjalak, pData.benjalak, pData["Stock เบญจลักษณ์"]]);
      if (colTrim.indexOf("ฉนารายณ์") !== -1) return getFirstValid([pData.stockChanarai, pData.stock_chanarai, pData.chanarai, pData["Stock ฉนารายณ์"]]);
      if (colTrim.indexOf("ศรีเมืองใหม่") !== -1) return getFirstValid([pData.stockSriMueang, pData.stock_srimueang, pData.srimueang, pData["Stock ศรีเมืองใหม่"]]);
      if (colTrim.indexOf("ขุขันธ์") !== -1) return getFirstValid([pData.stockKhukhan, pData.stock_khukhan, pData.khukhan, pData["Stock ขุขันธ์"]]);
      if (colTrim.indexOf("HQ") !== -1 || colTrim.indexOf("ใหญ่") !== -1) return getFirstValid([pData.stockHQ, pData.stock_hq, pData.hq, pData.ecout, pData["Stock สำนักงานใหญ่"]]);

      return null;
    }

    // =========================================================
    // 🎯 กรณีที่ 1: รับข้อมูล Sync สต๊อกยิงตรงลง Sheet Master_Parts
    // =========================================================
    if (action === "updateMasterStock") {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheetMaster = ss.getSheetByName("Master_Parts") || ss.getSheetByName("MasterParts") || ss.getSheets()[0];
      var sheetMinHQ = ss.getSheetByName("Minstock-HQ") || ss.getSheetByName("MinHQ") || ss.getSheetByName("Min_HQ");
      
      if (!sheetMaster) {
        return ContentService.createTextOutput(JSON.stringify({"status": "error", "message": "ไม่พบแผ่นงาน Master_Parts"}))
          .setMimeType(ContentService.MimeType.JSON);
      }
      
      // ดึง Map ค่า Min HQ จากชีท Minstock-HQ อัตโนมัติ
      var minHQBackupMap = {};
      if (sheetMinHQ) {
        var lastMinRow = sheetMinHQ.getLastRow();
        if (lastMinRow > 1) {
          var minData = sheetMinHQ.getRange(1, 1, lastMinRow, sheetMinHQ.getLastColumn()).getValues();
          var minHeader = minData[0];
          var codeColIdx = 1; // Col B
          var minColIdx = 5;  // Col F

          for (var h = 0; h < minHeader.length; h++) {
            var hTitle = String(minHeader[h] || "").trim().toLowerCase();
            if (hTitle.indexOf("รหัส") !== -1 || hTitle.indexOf("code") !== -1) codeColIdx = h;
            if (hTitle.indexOf("min") !== -1) minColIdx = h;
          }

          for (var m = 1; m < minData.length; m++) {
            var mCode = String(minData[m][codeColIdx] || "").trim();
            var mMin = minData[m][minColIdx];
            if (mCode && mMin !== "" && !isNaN(mMin)) {
              var keys = getPossibleKeys(mCode);
              for (var k = 0; k < keys.length; k++) {
                minHQBackupMap[keys[k]] = Number(mMin);
              }
            }
          }
        }
      }

      var lastRow = sheetMaster.getLastRow();
      var lastCol = sheetMaster.getLastColumn();
      var stockMap = firstItem.stockMap || payload.stockMap || {};

      if (lastRow > 1 && lastCol >= 4) {
        var headers = sheetMaster.getRange(1, 1, 1, lastCol).getValues()[0];
        var numDataRows = lastRow - 1;
        var numDataCols = lastCol - 3;
        
        var existingRange = sheetMaster.getRange(2, 4, numDataRows, numDataCols);
        var existingValues = existingRange.getValues();
        var codes = sheetMaster.getRange(2, 1, numDataRows, 1).getValues();
        var outputValues = [];

        for (var i = 0; i < numDataRows; i++) {
          var rawCode = String(codes[i][0]).trim();
          var pData = findDataInMap(stockMap, rawCode);
          var minFallback = findDataInMap(minHQBackupMap, rawCode);
          var rowOutput = [];

          for (var c = 3; c < headers.length; c++) {
            var colIndexInOutput = c - 3;
            var colName = String(headers[c] || "").trim();
            var oldValue = existingValues[i][colIndexInOutput];

            var newVal = getValueForColumn(colName, pData, minFallback);

            if (newVal !== null && newVal !== undefined && !isNaN(newVal)) {
              rowOutput.push(newVal);
            } else {
              rowOutput.push(oldValue !== "" && !isNaN(oldValue) ? Number(oldValue) : 0);
            }
          }
          outputValues.push(rowOutput);
        }

        sheetMaster.getRange(2, 4, numDataRows, numDataCols).setValues(outputValues);
      }

      SpreadsheetApp.flush();
      return ContentService.createTextOutput(JSON.stringify({"status": "SUCCESS", "updatedRows": lastRow - 1}))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // =========================================================
    // 🎯 กรณีที่ 2: สั่งอัปเดต Minstock Manual
    // =========================================================
    if (action === "update_minstock") {
      SpreadsheetApp.flush();
      return ContentService.createTextOutput(JSON.stringify({"status": "SUCCESS", "message": "อัปเดต Minstock เรียบร้อยแล้ว"}))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // =========================================================
    // 🎯 กรณีที่ 3: Export Excel 
    // =========================================================
    if (action === "export_excel") {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheetSME = ss.getSheetByName("SME_List") || ss.getSheetByName("Config") || ss.getSheets()[1];
      var targetBranch = firstItem.targetBranch || firstItem.branch;

      if (sheetSME && targetBranch) {
        var smeData = sheetSME.getDataRange().getValues();
        var maxSeq = 0;
        
        for (var r = 1; r < smeData.length; r++) {
          if (smeData[r][1] && smeData[r][1].toString().trim() === targetBranch.trim()) {
            var val = Number(smeData[r][3]) || 0;
            if (val > maxSeq) {
              maxSeq = val;
            }
          }
        }
        
        var newSeq = maxSeq + 1;
        
        for (var r = 1; r < smeData.length; r++) {
          if (smeData[r][1] && smeData[r][1].toString().trim() === targetBranch.trim()) {
            sheetSME.getRange(r + 1, 4).setValue(newSeq);
          }
        }
      }

      SpreadsheetApp.flush();
      return ContentService.createTextOutput(JSON.stringify({"status": "success", "message": "Sequence updated for export"}))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // =========================================================
    // 🛒 กรณีที่ 4: บันทึกรายการขอซื้อลง Sheet1 (การสั่งซื้อผ่านหน้าเว็บ)
    // =========================================================
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet1 = ss.getSheetByName("Sheet1") || ss.getSheets()[0];
    var sheetSME = ss.getSheetByName("SME_List") || ss.getSheetByName("Config") || ss.getSheets()[1];
    
    var itemsToRecord = Array.isArray(payload) ? payload : [payload];
    
    if (itemsToRecord.length === 0) {
      return ContentService.createTextOutput(JSON.stringify({"status": "success", "message": "No items to process"}))
        .setMimeType(ContentService.MimeType.JSON);
    }

    if (sheet1) {
      var lastRowSheet1 = sheet1.getLastRow();
      if (lastRowSheet1 > 1) {
        sheet1.getRange(2, 1, lastRowSheet1 - 1, 10).clearContent(); 
      }
    }
    
    var nextNumber = 1;
    var allRowsData = [];
    var currentTime = new Date();
    
    for (var i = 0; i < itemsToRecord.length; i++) {
      var data = itemsToRecord[i];
      var rowData = [
        nextNumber + i,
        currentTime,
        data.branch || "",
        "'" + (data.partId || "").toString().trim(),
        data.partName || "",
        Number(data.stockBranch || data.stock) || 0,
        Number(data.quantity) || 1,
        data.recorder || "",
        data.remarks || "",
        data.docCode || ""
      ];
      allRowsData.push(rowData);
    }
    
    if (sheet1 && allRowsData.length > 0) {
      sheet1.getRange(2, 1, allRowsData.length, allRowsData[0].length).setValues(allRowsData);
    }

    if (sheetSME && itemsToRecord.length > 0) {
      var targetBranch = itemsToRecord[0].targetBranch || itemsToRecord[0].branch;
      if (targetBranch) {
        var smeData = sheetSME.getDataRange().getValues();
        var maxSeq = 0;
        
        for (var r = 1; r < smeData.length; r++) {
          if (smeData[r][1] && smeData[r][1].toString().trim() === targetBranch.trim()) {
            var val = Number(smeData[r][3]) || 0;
            if (val > maxSeq) {
              maxSeq = val;
            }
          }
        }
        
        var newSeq = maxSeq + 1;
        
        for (var r = 1; r < smeData.length; r++) {
          if (smeData[r][1] && smeData[r][1].toString().trim() === targetBranch.trim()) {
            sheetSME.getRange(r + 1, 4).setValue(newSeq);
          }
        }
      }
    }
    
    // 📊 [NEW] บันทึกประวัติใบขอซื้อลงฐานข้อมูล DB-PR-HISTORY (สำหรับ Dashboard)
    try {
      logPRHistory(itemsToRecord, { skipLock: true });
    } catch (histErr) {
      console.error("logPRHistory error: " + histErr);
    }

    SpreadsheetApp.flush();
    return ContentService.createTextOutput(JSON.stringify({"status": "success"}))
      .setMimeType(ContentService.MimeType.JSON);
                        
  } catch (error) {
    return ContentService.createTextOutput(JSON.stringify({"status": "error", "message": error.toString()}))
      .setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  // 📊 [NEW] API สำหรับหน้า dashboard.html
  if (e && e.parameter && e.parameter.action === 'dashboard') return getDashboardResponse(e);

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheetMaster = ss.getSheetByName("Master_Parts") || ss.getSheetByName("MasterParts") || ss.getSheets()[0]; 
  var sheetSME = ss.getSheetByName("SME_List") || ss.getSheetByName("Config") || ss.getSheets()[1]; 
  var sheetMinHQ = ss.getSheetByName("Minstock-HQ") || ss.getSheetByName("MinHQ") || ss.getSheetByName("Min_HQ");
  
  var responseData = { 
    masterParts: {}, 
    minHQMap: {},
    smeList: [], 
    branchList: [],
    branchMap: {},
    branchSeqMap: {} 
  };

  function getPossibleKeys(str) {
    var s = String(str || "").trim();
    var clean = s.replace(/[- ]/g, "").toUpperCase();
    var noZero = clean.replace(/^0+/, "");
    return [s, clean, noZero];
  }

  // 1. ดึงข้อมูลจากแผ่นงาน Minstock-HQ (Col B=รหัส, Col C=ชื่อ, Col E=Stock HQ, Col F=Min HQ)
  if (sheetMinHQ) {
    var lastRowMin = sheetMinHQ.getLastRow();
    if (lastRowMin > 1) {
      var minDataRows = sheetMinHQ.getRange(1, 1, lastRowMin, sheetMinHQ.getLastColumn()).getValues();
      var minHeader = minDataRows[0];
      var codeColIdx = 1; // Col B
      var nameColIdx = 2; // Col C
      var stockColIdx = 4; // Col E
      var minColIdx = 5;  // Col F

      // ตรวจเช็กหัวคอลัมน์อัตโนมัติหากมีการย้ายคอลัมน์
      for (var h = 0; h < minHeader.length; h++) {
        var hTitle = String(minHeader[h] || "").trim().toLowerCase();
        if (hTitle.indexOf("รหัส") !== -1 || hTitle.indexOf("code") !== -1) codeColIdx = h;
        if (hTitle.indexOf("ชื่อ") !== -1 || hTitle.indexOf("name") !== -1) nameColIdx = h;
        if (hTitle.indexOf("ecout") !== -1 || hTitle.indexOf("hq") !== -1 || hTitle.indexOf("สต๊อก") !== -1) stockColIdx = h;
        if (hTitle.indexOf("min") !== -1) minColIdx = h;
      }

      for (var m = 1; m < minDataRows.length; m++) {
        var mCode = minDataRows[m][codeColIdx] ? minDataRows[m][codeColIdx].toString().trim() : "";
        var mName = minDataRows[m][nameColIdx] ? minDataRows[m][nameColIdx].toString().trim() : "";
        var mStockHQ = (minDataRows[m][stockColIdx] !== "" && !isNaN(minDataRows[m][stockColIdx])) ? Number(minDataRows[m][stockColIdx]) : 0;
        var mMinHQ = (minDataRows[m][minColIdx] !== "" && !isNaN(minDataRows[m][minColIdx])) ? Number(minDataRows[m][minColIdx]) : 0;

        if (mCode) {
          var keys = getPossibleKeys(mCode);
          var minObj = {
            rawCode: mCode,
            name: mName,
            stockHQ: mStockHQ,
            minHQ: mMinHQ
          };
          for (var k = 0; k < keys.length; k++) {
            responseData.minHQMap[keys[k]] = minObj;
          }
        }
      }
    }
  }

  // 2. ดึงรายการจาก Sheet Master_Parts และแมปข้อมูลให้ตรงกับ Frontend
  if (sheetMaster) {
    var masterData = sheetMaster.getDataRange().getValues();
    if (masterData.length > 1) {
      var headers = masterData[0];

      // ค้นหาตำแหน่งคอลัมน์ Min สำนักงานใหญ่ ใน Master_Parts
      var masterMinColIdx = -1;
      for (var h = 0; h < headers.length; h++) {
        var hName = String(headers[h] || "").trim();
        if (hName.indexOf("Min") !== -1 || hName.indexOf("min") !== -1) {
          masterMinColIdx = h;
          break;
        }
      }

      for (var j = 1; j < masterData.length; j++) {
        var row = masterData[j];
        var code = row[0] ? row[0].toString().trim() : "";
        var name = row[1] ? row[1].toString().trim() : "";
        var status = row[2] ? row[2].toString().trim() : "";
        var stockBranch = (row[3] !== "" && !isNaN(row[3])) ? Number(row[3]) : 0;
        
        // ค้นหา Min/Stock HQ จาก minHQMap
        var keys = getPossibleKeys(code);
        var hqInfo = {};
        for (var k = 0; k < keys.length; k++) {
          if (responseData.minHQMap[keys[k]]) {
            hqInfo = responseData.minHQMap[keys[k]];
            break;
          }
        }
        
        var ecoutHQ = (hqInfo.stockHQ !== undefined) ? hqInfo.stockHQ : 0;
        
        // ลำดับการดึงค่า Min HQ: 1) จาก Minstock-HQ  2) จากคอลัมน์ K ใน Master_Parts
        var finalMinHQ = 0;
        if (hqInfo.minHQ !== undefined && hqInfo.minHQ > 0) {
          finalMinHQ = hqInfo.minHQ;
        } else if (masterMinColIdx !== -1 && row[masterMinColIdx] !== "" && !isNaN(row[masterMinColIdx])) {
          finalMinHQ = Number(row[masterMinColIdx]);
        }

        if (code) {
          var stocksObj = {};
          
          for (var colIdx = 3; colIdx < headers.length; colIdx++) {
            var hName = String(headers[colIdx] || "").trim();
            if (hName) {
              var val = (row[colIdx] !== "" && !isNaN(row[colIdx])) ? Number(row[colIdx]) : 0;
              stocksObj[hName] = val;

              if (hName.indexOf("เดชอุดม") !== -1) stocksObj["stockDechudom"] = val;
              if (hName.indexOf("ตระการ") !== -1) stocksObj["stockTrakan"] = val;
              if (hName.indexOf("เบญจลักษณ์") !== -1) stocksObj["stockBenjalak"] = val;
              if (hName.indexOf("ฉนารายณ์") !== -1) stocksObj["stockChanarai"] = val;
              if (hName.indexOf("ศรีเมืองใหม่") !== -1) stocksObj["stockSriMueang"] = val;
              if (hName.indexOf("ขุขันธ์") !== -1) stocksObj["stockKhukhan"] = val;
            }
          }

          var partObj = {
            name: name || hqInfo.name || "",
            status: status,
            stockBranch: stockBranch,
            ecout: ecoutHQ,
            stockHQ: ecoutHQ,
            minHQ: finalMinHQ,
            minStock: finalMinHQ,
            min_hq: finalMinHQ,
            stocks: stocksObj
          };

          for (var key in stocksObj) {
            partObj[key] = stocksObj[key];
          }

          responseData.masterParts[code] = partObj;
        }
      }
    }
  }

  // 3. ดึง SME_List
  if (sheetSME) {
    var lastRowSME = sheetSME.getLastRow();
    if (lastRowSME > 1) {
      var smeRows = sheetSME.getDataRange().getValues();
      var rawSmeList = [];
      var rawBranchList = [];

      for (var k = 1; k < smeRows.length; k++) {
        var empName = smeRows[k][0] ? smeRows[k][0].toString().trim() : "";
        var bName = smeRows[k][1] ? smeRows[k][1].toString().trim() : "";
        var bCode = smeRows[k][2] ? smeRows[k][2].toString().trim() : "";
        var bSeq = (smeRows[k][3] !== "" && !isNaN(smeRows[k][3])) ? Number(smeRows[k][3]) : 0;
        
        if (empName) rawSmeList.push(empName);
        if (bName) {
          rawBranchList.push(bName);
          if (bCode) responseData.branchMap[bName] = bCode;
          if (responseData.branchSeqMap[bName] === undefined || bSeq > responseData.branchSeqMap[bName]) {
            responseData.branchSeqMap[bName] = bSeq;
          }
        }
      }

      responseData.smeList = Array.from(new Set(rawSmeList));
      responseData.branchList = Array.from(new Set(rawBranchList));
    }
  }
  
  return ContentService.createTextOutput(JSON.stringify(responseData))
    .setMimeType(ContentService.MimeType.JSON);
}

/* =====================================================================
 *  📊 [NEW] HISTORY DB — ฐานข้อมูลประวัติใบขอซื้อ + API Dashboard
 *  ครั้งแรกหลังวางโค้ด: รัน setupHistoryDB() 1 ครั้ง แล้ว Deploy > New version
 * ===================================================================== */

// ฐานข้อมูลประวัติ (สร้างไว้ในโฟลเดอร์ ASSET-PULSE แล้ว)
const HISTORY_DB_ID = '1V_hANOYRgxFouFArow2C9mhXAwlRpwV2hPGQXEb8ZDY';
// ฐานข้อมูลหลักของระบบเดิม (DB-ASSET-PULSE) — ใช้อ่าน SME_List / Sheet1
const MAIN_DB_ID    = '1OULfZUQ6ZZYwp1ayOvjbi-IOlXaq-MCT_b68Sm-BJnI';

const HIST_TZ = 'Asia/Bangkok';
const SH_ITEMS = 'PR_Items';
const SH_DOCS  = 'PR_Docs';
const SH_BR    = 'Branches';

const ITEM_HEADERS = ['Submission ID','Timestamp','วันที่','เดือน','เลขที่เอกสาร','รหัสสาขา','สาขา','ผู้คีย์',
  'ลำดับในใบ','รหัสอะไหล่','ชื่ออะไหล่','Stock สาขา','Stock HQ','Min HQ','จำนวนขอซื้อ','หมายเหตุ','Action (Auto)','สถานะ'];
const DOC_HEADERS = ['Submission ID','Timestamp','วันที่','เดือน','เลขที่เอกสาร','รหัสสาขา','สาขา','ผู้คีย์',
  'จำนวนรายการ','จำนวนชิ้นรวม','รายการโอนสต๊อก HQ','รายการสั่งซื้อ','รายการลูกค้าสั่ง','รายการเติมสต๊อก','สถานะ'];

/* ------------------------------------------------------------------ */
/*  1) บันทึกประวัติ — เรียกจาก doPost                                  */
/* ------------------------------------------------------------------ */
function logPRHistory(items, opt) {
  if (!Array.isArray(items) || items.length === 0) return;
  // ปุ่ม Export Excel ก็ POST มาเหมือนกัน — ไม่นับเป็นการส่งใบขอซื้อ
  if (items[0] && items[0].action === 'export_excel') return;

  opt = opt || {};
  // ถูกเรียกจาก doPost ซึ่งถือ ScriptLock อยู่แล้ว → ส่ง skipLock: true เพื่อไม่ให้รอล็อกซ้อน
  const lock = opt.skipLock ? null : LockService.getScriptLock();
  if (lock) lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.openById(HISTORY_DB_ID);
    const shItems = ensureSheet_(ss, SH_ITEMS, ITEM_HEADERS);
    const shDocs  = ensureSheet_(ss, SH_DOCS, DOC_HEADERS);

    const now = opt.timestamp instanceof Date ? opt.timestamp : new Date();
    const dateStr  = Utilities.formatDate(now, HIST_TZ, 'yyyy-MM-dd');
    const monthStr = Utilities.formatDate(now, HIST_TZ, 'yyyy-MM');
    const subId = opt.submissionId || (Utilities.formatDate(now, HIST_TZ, 'yyyyMMdd-HHmmss') + '-' + Utilities.getUuid().slice(0, 4));
    const status = opt.status || 'ส่งแล้ว';

    // จัดกลุ่มตามเลขที่เอกสาร (ปกติ 1 การส่ง = 1 ใบ)
    const groups = {};
    items.forEach(function (it) {
      const doc = String(it.docCode || '').trim() || '(ไม่มีเลขที่)';
      (groups[doc] = groups[doc] || []).push(it);
    });

    const itemRows = [], docRows = [];
    Object.keys(groups).forEach(function (doc) {
      const list = groups[doc];
      const first = list[0];
      const brCode = doc.replace(/[0-9].*$/, '') || '';
      let qtySum = 0, nTransfer = 0, nBuy = 0, nCustomer = 0, nRestock = 0;

      list.forEach(function (it, i) {
        const qty = toNum_(it.quantity);
        qtySum += qty;
        if (it.autoAction === 'โอนสต๊อก HQ') nTransfer++; else nBuy++;
        if (it.remarks === 'ลูกค้าสั่ง') nCustomer++; else nRestock++;
        itemRows.push([
          subId, now, "'" + dateStr, "'" + monthStr, doc, brCode, String(it.branch || ''), String(it.recorder || ''),
          i + 1, "'" + String(it.partId || ''), String(it.partName || ''),
          toNum_(it.stockBranch), toNum_(it.stockHQ), toNum_(it.minHQ), qty,
          String(it.remarks || ''), String(it.autoAction || ''), status
        ]);
      });

      docRows.push([
        subId, now, "'" + dateStr, "'" + monthStr, doc, brCode, String(first.branch || ''), String(first.recorder || ''),
        list.length, qtySum, nTransfer, nBuy, nCustomer, nRestock, status
      ]);
    });

    appendRows_(shItems, itemRows);
    appendRows_(shDocs, docRows);
  } finally {
    if (lock) lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ */
/*  2) API สำหรับ Dashboard — doGet?action=dashboard&from=&to=&branch=  */
/* ------------------------------------------------------------------ */
function getDashboardResponse(e) {
  const p = (e && e.parameter) || {};
  let out;
  try {
    out = getDashboardData_(p.from, p.to, p.branch);
  } catch (err) {
    out = { ok: false, error: String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function getDashboardData_(from, to, branch) {
  const ss = SpreadsheetApp.openById(HISTORY_DB_ID);
  const sh = ensureSheet_(ss, SH_ITEMS, ITEM_HEADERS);
  const branches = readBranches_(ss);

  const last = sh.getLastRow();
  const rows = last > 1 ? sh.getRange(2, 1, last - 1, ITEM_HEADERS.length).getValues() : [];

  // คอลัมน์แบบ array เพื่อลดขนาด payload
  const cols = ['sub','ts','date','doc','code','branch','recorder','line','partId','partName',
                'stockBranch','stockHQ','minHQ','qty','remarks','action','status'];
  const data = [];
  rows.forEach(function (r) {
    if (!r[0] && !r[4]) return;
    const ts = r[1] instanceof Date ? r[1] : new Date(r[1]);
    const d  = isNaN(ts) ? String(r[2]) : Utilities.formatDate(ts, HIST_TZ, 'yyyy-MM-dd');
    if (from && d < from) return;
    if (to && d > to) return;
    if (branch && String(r[6]) !== branch) return;
    data.push([
      String(r[0]), isNaN(ts) ? '' : Utilities.formatDate(ts, HIST_TZ, "yyyy-MM-dd'T'HH:mm:ss"), d,
      String(r[4]), String(r[5]), String(r[6]), String(r[7]), toNum_(r[8]), String(r[9]), String(r[10]),
      toNum_(r[11]), toNum_(r[12]), toNum_(r[13]), toNum_(r[14]), String(r[15]), String(r[16]), String(r[17])
    ]);
  });

  return {
    ok: true,
    generatedAt: Utilities.formatDate(new Date(), HIST_TZ, "yyyy-MM-dd'T'HH:mm:ss"),
    branches: branches,
    cols: cols,
    rows: data
  };
}

/* ------------------------------------------------------------------ */
/*  3) ตั้งค่าครั้งแรก — รันมือ 1 ครั้งจาก Editor                        */
/* ------------------------------------------------------------------ */
function setupHistoryDB() {
  const ss = SpreadsheetApp.openById(HISTORY_DB_ID);
  ensureSheet_(ss, SH_ITEMS, ITEM_HEADERS);
  ensureSheet_(ss, SH_DOCS, DOC_HEADERS);

  // ซิงค์รายชื่อสาขา + รหัส จาก SME_List (คอลัมน์ B=สาขา, C=รหัส)
  const sme = SpreadsheetApp.openById(MAIN_DB_ID).getSheetByName('SME_List');
  if (sme && sme.getLastRow() > 1) {
    const vals = sme.getRange(2, 2, sme.getLastRow() - 1, 2).getValues();
    const seen = {}, out = [];
    vals.forEach(function (v) {
      const name = String(v[0]).trim(), code = String(v[1]).trim();
      if (name && !seen[name]) { seen[name] = 1; out.push([name, code]); }
    });
    const br = ensureSheet_(ss, SH_BR, ['สาขา', 'รหัส']);
    if (br.getLastRow() > 1) br.getRange(2, 1, br.getLastRow() - 1, 2).clearContent();
    if (out.length) br.getRange(2, 1, out.length, 2).setValues(out);
  }
  Logger.log('✅ HistoryDB พร้อมใช้งาน: ' + ss.getUrl());
}

/**
 * (ไม่บังคับ) ดึงข้อมูลที่ค้างอยู่ใน Sheet1 / "backup Sheet1" ของระบบเดิมเข้าฐานข้อมูลประวัติ
 * คอลัมน์เดิม: A ลำดับ | B วันเวลา | C สาขา | D รหัส | E ชื่อ | F Stockเดิม | G จำนวน | H ผู้คีย์ | I หมายเหตุ | J เลขที่เอกสาร
 */
function backfillFromOldSheets() {
  const main = SpreadsheetApp.openById(MAIN_DB_ID);
  ['backup Sheet1', 'Sheet1'].forEach(function (name) {
    const sh = main.getSheetByName(name);
    if (!sh || sh.getLastRow() < 2) return;
    const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 10).getValues();
    const byDoc = {};
    vals.forEach(function (r) {
      if (!r[3]) return;
      const doc = String(r[9] || '').trim() || ('BACKFILL-' + name);
      (byDoc[doc] = byDoc[doc] || { ts: parseOldDate_(r[1]), items: [] }).items.push({
        docCode: doc, branch: r[2], partId: r[3], partName: r[4], stockBranch: r[5],
        stockHQ: 0, minHQ: 0, quantity: r[6], recorder: r[7], remarks: r[8], autoAction: ''
      });
    });
    Object.keys(byDoc).forEach(function (doc) {
      logPRHistory(byDoc[doc].items, { timestamp: byDoc[doc].ts || new Date(), status: 'นำเข้าย้อนหลัง' });
    });
  });
}

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */
function ensureSheet_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers])
      .setFontWeight('bold').setBackground('#1e3a8a').setFontColor('#ffffff');
    sh.setFrozenRows(1);
  }
  return sh;
}

function appendRows_(sh, rows) {
  if (!rows.length) return;
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}

function readBranches_(ss) {
  const sh = ss.getSheetByName(SH_BR);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues()
    .filter(function (r) { return r[0]; })
    .map(function (r) { return { name: String(r[0]), code: String(r[1]) }; });
}

function toNum_(v) {
  const n = parseFloat(String(v).replace(/,/g, ''));
  return isNaN(n) ? 0 : n;
}

function parseOldDate_(v) {
  if (v instanceof Date) return v;
  // รูปแบบ "9/11/2026, 16:29:44" (วัน/เดือน/ปี) — รองรับปี พ.ศ. ด้วย
  const m = String(v).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\D+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  let y = +m[3]; if (y > 2400) y -= 543;
  return new Date(y, +m[2] - 1, +m[1], +m[4], +m[5], +(m[6] || 0));
} 