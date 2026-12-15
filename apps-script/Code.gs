/**
 * Survey backend: receives answers from the GitHub Pages survey and stores them
 * in this (private) Google Sheet. Photos and voice notes go to a private Drive folder,
 * and the sheet stores links to them.
 *
 * Paste this into Extensions > Apps Script of your results Sheet, then deploy
 * as a web app (see README.md).
 */

const SHEET_NAME = 'Responses';
const FOLDER_NAME = 'Survey uploads (private)';
const MAX_FILE_BYTES = 15 * 1024 * 1024;      // 15 MB per photo or voice note
const MAX_TEXT_LENGTH = 6000;                  // per answer
const ALLOWED_MIME = /^(image\/(jpeg|png|webp)|audio\/(webm|mp4|ogg|mpeg|x-m4a|aac))$/;

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const body = JSON.parse(e.postData.contents);
    if (body.hp) return json_({ ok: true });                 // bot filled the hidden field
    const responses = body.responses || {};
    if (!responses.response_id) return json_({ ok: false, error: 'Missing response_id' });

    lock.waitLock(30000);
    const sheet = getSheet_();
    if (alreadyStored_(sheet, String(responses.response_id))) return json_({ ok: true, duplicate: true });

    const row = {};
    Object.keys(responses).forEach(function (k) { row[cleanKey_(k)] = clean_(responses[k]); });
    row.received_at = new Date();

    (body.files || []).forEach(function (f) {
      if (!f || !f.data || !ALLOWED_MIME.test(f.mimeType || '')) return;
      const bytes = Utilities.base64Decode(f.data);
      if (bytes.length > MAX_FILE_BYTES) return;
      const name = responses.response_id + '_' + String(f.name || f.field).replace(/[^\w.\-]/g, '_');
      const file = getFolder_().createFile(Utilities.newBlob(bytes, f.mimeType, name));
      row[cleanKey_(f.field)] = file.getUrl();
    });

    appendRow_(sheet, row);
    return json_({ ok: true });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  } finally {
    try { lock.releaseLock(); } catch (e) { /* not held */ }
  }
}

// Visiting the web app URL in a browser just confirms it is running. It never shows data.
function doGet() {
  return json_({ ok: true, message: 'Survey endpoint is running.' });
}

function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);
}

function getFolder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('FOLDER_ID');
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { /* deleted: make a new one */ }
  }
  const folder = DriveApp.createFolder(FOLDER_NAME);
  props.setProperty('FOLDER_ID', folder.getId());
  return folder;
}

/** Writes one row, adding any new column headers on the right as needed. */
function appendRow_(sheet, row) {
  const lastCol = sheet.getLastColumn();
  let headers = lastCol ? sheet.getRange(1, 1, 1, lastCol).getValues()[0] : [];
  const missing = Object.keys(row).filter(function (k) { return headers.indexOf(k) === -1; });
  if (missing.length) {
    sheet.getRange(1, headers.length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
    headers = headers.concat(missing);
    sheet.setFrozenRows(1);
  }
  sheet.appendRow(headers.map(function (h) { return row[h] === undefined ? '' : row[h]; }));
}

function alreadyStored_(sheet, id) {
  if (sheet.getLastRow() < 2) return false;
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const col = headers.indexOf('response_id') + 1;
  if (!col) return false;
  return !!sheet.getRange(2, col, sheet.getLastRow() - 1, 1)
    .createTextFinder(id).matchEntireCell(true).findNext();
}

function cleanKey_(k) { return String(k).replace(/[^\w]/g, '_').slice(0, 80); }

/** Trims long text and stops answers from being run as spreadsheet formulas. */
function clean_(v) {
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  let s = String(v == null ? '' : v).slice(0, MAX_TEXT_LENGTH);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return s;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
