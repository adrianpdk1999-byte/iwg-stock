/**
 * STOCK FINDER — shared branded-SKU stock across shops.
 * Google Apps Script backend, bound to one Google Sheet. The page (Index.html) calls doPost with JSON.
 *
 * Sheets:
 *   Stock     : SKU | Brand | Model | Colour | Size | UPC | Description | Photo | Link | Cost | <one column per shop code>
 *   Shops     : Code | Name | PIN (unused) | Active
 *   Users     : UserID | Name | Shop | Password | Role (Staff / Manager / Admin) | Active (Y/N) | Shops (Managers: blank = own shop, list of codes, or ALL)
 *   Logins    : Time | UserID | Name | Shop | Device
 *   Requests  : ID | Requested | Shop | Type (STOCK IN / STOCK OUT / ADJUST) | SKU | Qty | Reason | Status | RequestedBy | DecidedBy | DecidedAt | Details
 *   Transfers : ID | Requested | From | To | SKU | Qty | Status | RequestedBy | Note | ApprovedBy | ApprovedAt | ReceivedBy | ReceivedAt
 *   Log       : Time | Shop | Type | SKU | Qty | Balance | Ref | Staff | Note
 *   Consigned : Owner | Holder | SKU | Qty | Updated | UpdatedBy   (frames one shop consigned to another; counted in the holder's stock)
 *   ConsignSales : ID | Time | Holder | Owner | SKU | Qty | Receipt | SoldBy | Status | ConfirmedBy | ConfirmedAt | Note
 *
 * Cost is never sent to the page. Staff see only the cost code: RODENSTICK = 1234567890,
 * and the derived RSP: cost x 4, rounded up to the next RM10.
 * Needs the Advanced Drive Service (Drive API v3) for reading scanned DOs.
 */

var SHEET_STOCK = 'Stock', SHEET_SHOPS = 'Shops', SHEET_LOG = 'Log', SHEET_USERS = 'Users',
    SHEET_LOGINS = 'Logins', SHEET_TRANSFERS = 'Transfers', SHEET_REQ = 'Requests',
    SHEET_TAKES = 'StockTakes', SHEET_TAKE_LINES = 'StockTakeLines';
var TAKE_HEAD = ['ID', 'Shop', 'Status', 'Started', 'StartedBy', 'Finished', 'FinishedBy', 'Request', 'Summary'];
var TK = { ID: 0, SHOP: 1, STATUS: 2, START: 3, BY: 4, FIN: 5, FINBY: 6, REQ: 7, SUM: 8 };
var TL_HEAD = ['Take', 'SKU', 'System', 'Counted', 'CheckedBy', 'CheckedAt'];
var TL = { TAKE: 0, SKU: 1, SYS: 2, CNT: 3, BY: 4, AT: 5 };
/*
 * Roles: Staff   = look up; Sold today is a REQUEST approved by a Manager of that shop or an Admin.
 *        Manager = record sales directly, approve Staff sales and confirm arriving transfers for their shops,
 *                  REQUEST stock in, stock out, adjustments and transfers (an Admin approves).
 *        Admin   = everything directly, and approves requests.
 * Only Admins change stock counts directly. Column G lists the extra shops a Manager may work for (requests + sales).
 */
var REQ_HEAD = ['ID', 'Requested', 'Shop', 'Type', 'SKU', 'Qty', 'Reason', 'Status', 'RequestedBy', 'DecidedBy', 'DecidedAt', 'Details'];
var R = { ID: 0, REQ: 1, SHOP: 2, TYPE: 3, SKU: 4, QTY: 5, REASON: 6, STATUS: 7, BY: 8, DECBY: 9, DECAT: 10, DET: 11 };
var FIXED = ['SKU', 'Brand', 'Model', 'Colour', 'Size', 'UPC', 'Description', 'Photo', 'Link', 'Cost'];
var C = { SKU: 0, BRAND: 1, MODEL: 2, COLOUR: 3, SIZE: 4, UPC: 5, DESC: 6, PHOTO: 7, LINK: 8, COST: 9 };
var LOG_HEAD = ['Time', 'Shop', 'Type', 'SKU', 'Qty', 'Balance', 'Ref', 'Staff', 'Note'];
var USER_HEAD = ['UserID', 'Name', 'Shop', 'Password', 'Role', 'Active', 'Adjust'];
var LOGIN_HEAD = ['Time', 'UserID', 'Name', 'Shop', 'Device', 'Result'];
var MAX_TRIES = 5, LOCK_MINUTES = 15, PASS_DAYS = 30;
var TR_HEAD = ['ID', 'Requested', 'From', 'To', 'SKU', 'Qty', 'Status', 'RequestedBy', 'Note', 'ApprovedBy', 'ApprovedAt', 'ReceivedBy', 'ReceivedAt', 'Kind'];
var T = { ID: 0, REQ: 1, FROM: 2, TO: 3, SKU: 4, QTY: 5, STATUS: 6, BY: 7, NOTE: 8, APPBY: 9, APPAT: 10, RCVBY: 11, RCVAT: 12, KIND: 13 };
// Kind: '' normal transfer · CONSIGN (owner sends frames on consignment) · RETURN (holder sends unsold consigned frames back)
var SHEET_CONS = 'Consigned', SHEET_CONS_SALES = 'ConsignSales';
var CN_HEAD = ['Owner', 'Holder', 'SKU', 'Qty', 'Updated', 'UpdatedBy'];
var CN = { OWNER: 0, HOLDER: 1, SKU: 2, QTY: 3, AT: 4, BY: 5 };
var CS_HEAD = ['ID', 'Time', 'Holder', 'Owner', 'SKU', 'Qty', 'Receipt', 'SoldBy', 'Status', 'ConfirmedBy', 'ConfirmedAt', 'Note'];
var CS = { ID: 0, T: 1, HOLDER: 2, OWNER: 3, SKU: 4, QTY: 5, RCPT: 6, BY: 7, STATUS: 8, CONFBY: 9, CONFAT: 10, NOTE: 11 };
var COST_LETTERS = 'RODENSTICK'; // R=1 O=2 D=3 E=4 N=5 S=6 T=7 I=8 C=9 K=0
// Model prefix -> brand. Add more brands here later (e.g. OO: 'Oakley').
var BRAND_PREFIX = { RB: 'Ray-Ban', RX: 'Ray-Ban', RJ: 'Ray-Ban', RY: 'Ray-Ban', RW: 'Ray-Ban Meta',
  OO: 'Oakley', OX: 'Oakley', OJ: 'Oakley', OY: 'Oakley', OW: 'Oakley Meta', PR: 'Prada', PS: 'Prada', MU: 'Miu Miu',
  VO: 'Vogue Eyewear', OV: 'Oliver Peoples', HC: 'Coach', EA: 'Emporio Armani', AX: 'Armani Exchange', SK: 'Swarovski' };
var SHEET_INVOICES = 'Invoices';
var INV_HEAD = ['Invoice', 'Date', 'Supplier', 'Shop', 'Lines', 'Qty', 'Amount', 'SavedBy', 'SavedAt', 'Ref'];
var SCAN_FOLDER = 'Stock Finder - DO scans', PHOTO_FOLDER = 'Stock Finder - photos';

/* ---------------- monthly stock take deadline ----------------
 * Every shop submits one stock take a month, by the end of the day before the month's last day.
 * Reminders from the 25th; after the deadline the shop stays "overdue" until it submits.
 */
var TAKE_REMIND_FROM = 25;
function ymd_(d) { return Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd'); }
function takeDue_(st) {
  var now = new Date(), tz = Session.getScriptTimeZone();
  var y = Number(Utilities.formatDate(now, tz, 'yyyy')), m = Number(Utilities.formatDate(now, tz, 'MM')), day = Number(Utilities.formatDate(now, tz, 'dd'));
  var last = new Date(y, m, 0).getDate(), dueDay = last - 1;
  var monthStart = new Date(y, m - 1, 1), prevStart = new Date(y, m - 2, 1);
  var T = takes_(), L = null, out = [];
  st = st || loadStock_();
  shops_().forEach(function (s) {
    var rows = T.rows.filter(function (r) { return String(r[TK.SHOP]) === s.code; });
    var sent = function (from) { return rows.some(function (r) { return (r[TK.STATUS] === 'SUBMITTED' || r[TK.STATUS] === 'DONE') && r[TK.FIN] instanceof Date && r[TK.FIN] >= from; }); };
    // last month counts as missed only for a shop that already did stock takes before last month (new shops start clean)
    var hadBefore = rows.some(function (r) { return (r[TK.STATUS] === 'SUBMITTED' || r[TK.STATUS] === 'DONE') && r[TK.FIN] instanceof Date && r[TK.FIN] < prevStart; });
    var done = sent(monthStart), prevMissed = hadBefore && !sent(prevStart);
    var open = rows.filter(function (r) { return r[TK.STATUS] === 'OPEN'; }).pop(), pct = 0;
    if (open) {
      L = L || rows_(sheetOrCreate_(SHEET_TAKE_LINES, TL_HEAD), TL_HEAD.length);
      var c = st.col[s.code], need = {}, n = 0, got = 0;
      st.rows.forEach(function (r) { if (r[C.SKU] && Number(r[c]) > 0) { need[String(r[C.SKU])] = 1; n++; } });
      L.forEach(function (r) { if (String(r[TL.TAKE]) === String(open[TK.ID]) && r[TL.CNT] !== '' && need[String(r[TL.SKU])]) { got++; need[String(r[TL.SKU])] = 0; } });
      pct = n ? Math.round(got * 100 / n) : 100;
    }
    out.push({ shop: s.code, name: s.name, done: done, open: !!open, pct: pct, overdue: !done && (day > dueDay || prevMissed) });
  });
  return { month: Utilities.formatDate(now, tz, 'MMMM yyyy'), due: dueDay + ' ' + Utilities.formatDate(now, tz, 'MMM'), day: day, dueDay: dueDay,
    remind: day >= TAKE_REMIND_FROM, shops: out };
}
/** Once a day (first use after 9am), from the 25th: one stock-take summary to Admins; one overdue alert per shop. No timer needed. */
function dailyCheck_() {
  try {
    var props = PropertiesService.getScriptProperties(), now = new Date(), today = ymd_(now);
    if (props.getProperty('daily_done') === today || Number(Utilities.formatDate(now, Session.getScriptTimeZone(), 'H')) < 9) return;
    props.setProperty('daily_done', today);
    var D = takeDue_(), admins = users_().filter(function (x) { return x.active && x.admin; });
    if (D.remind || D.shops.some(function (s) { return s.overdue; })) {
      var lines = D.shops.map(function (s) {
        return (s.done ? '✅ ' : s.overdue ? '🔴 ' : s.open ? '🟡 ' : '⚪ ') + s.name + ': ' + (s.done ? 'submitted' : (s.overdue ? 'OVERDUE · ' : '') + (s.open ? 'in progress ' + s.pct + '%' : 'not started'));
      });
      queuePush_(admins, '📋 Stock take ' + D.month + ' · due ' + D.due, lines.join('\n'), true);
    }
    D.shops.forEach(function (s) {
      var k = 'overdue_' + today.slice(0, 7) + '_' + s.shop;
      if (s.overdue && !props.getProperty(k)) { props.setProperty(k, '1'); queuePush_(admins, '🔴 Stock take overdue · ' + s.name, s.name + ' has not submitted the stock take for ' + D.month + ' (due ' + D.due + ').', true); }
    });
  } catch (e) { /* never blocks the request */ }
}

/* ---------------- web app ---------------- */

function doGet(e) {
  // Plain file + text replace (no template engine, so the page's JavaScript is served untouched).
  var html = HtmlService.createHtmlOutputFromFile('Index').getContent()
    .split('__API_URL__').join(ScriptApp.getService().getUrl());
  return HtmlService.createHtmlOutput(html)
    .setTitle('Stock Finder')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

var API = {
  api_login: api_login, api_logout: api_logout, api_getData: api_getData, api_recordSales: api_recordSales, api_receive: api_receive,
  api_requestTransfer: api_requestTransfer, api_decideTransfer: api_decideTransfer,
  api_receiveTransfer: api_receiveTransfer, api_cancelTransfer: api_cancelTransfer,
  api_importShop: api_importShop, api_ocr: api_ocr, api_setPhoto: api_setPhoto, api_history: api_history,
  api_adjust: api_adjust, api_log: api_log, api_stockOut: api_stockOut, api_decideRequest: api_decideRequest,
  api_cancelRequest: api_cancelRequest, api_notifications: api_notifications, api_markSeen: api_markSeen,
  api_tgStatus: api_tgStatus, api_tgLink: api_tgLink, api_tgCheck: api_tgCheck, api_tgUnlink: api_tgUnlink,
  api_takeState: api_takeState, api_takeStart: api_takeStart, api_takeSave: api_takeSave, api_takeSubmit: api_takeSubmit,
  api_takeCancel: api_takeCancel, api_invoiceCheck: api_invoiceCheck, api_confirmSent: api_confirmSent,
  api_saleGaps: api_saleGaps, api_fixSaleGap: api_fixSaleGap, api_staffNames: api_staffNames, api_setPerson: api_setPerson,
  api_confirmConsSale: api_confirmConsSale, api_markConsigned: api_markConsigned, api_consSales: api_consSales, api_serverInfo: api_serverInfo, api_updateServer: api_updateServer
};

function doPost(e) {
  var out;
  try {
    var req = JSON.parse(e.postData.contents);
    var fn = API[req.fn];
    if (!fn) throw new Error('Unknown action ' + req.fn + '. The server code may be out of date.');
    out = { ok: true, result: fn.apply(null, req.args || []) };
    if (req.fn !== 'api_login') dailyCheck_();
  } catch (err) { out = { ok: false, error: String(err && err.message || err) }; }
  if (out.ok) flushPush_(); else PUSHQ_ = [];   // notifications only for actions that succeeded
  return json_(out);
}

/** Unique reference like RQ-261114-153012-7: date-time plus a counter that never repeats. */
function newId_(prefix) {
  var props = PropertiesService.getScriptProperties();
  var n = Number(props.getProperty('seq') || 0) + 1;
  props.setProperty('seq', String(n));
  return prefix + '-' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyMMdd-HHmmss') + '-' + n;
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/** Run from the editor to create any missing tabs. Safe to run again. */
function setup() {
  sheetOrCreate_(SHEET_SHOPS, ['Code', 'Name', 'PIN', 'Active']);
  sheetOrCreate_(SHEET_STOCK, FIXED);
  sheetOrCreate_(SHEET_LOG, LOG_HEAD);
  sheetOrCreate_(SHEET_USERS, USER_HEAD).getRange('D:D').setNumberFormat('@');
  sheetOrCreate_(SHEET_LOGINS, LOGIN_HEAD);
  trSheet_();
  sheetOrCreate_(SHEET_REQ, REQ_HEAD);
  sheetOrCreate_(SHEET_INVOICES, INV_HEAD);
  sheetOrCreate_(SHEET_CONS, CN_HEAD);
  sheetOrCreate_(SHEET_CONS_SALES, CS_HEAD);
}
function trSheet_() {
  var sh = sheetOrCreate_(SHEET_TRANSFERS, TR_HEAD);
  if (String(sh.getRange(1, T.KIND + 1).getValue()) !== 'Kind') sh.getRange(1, T.KIND + 1).setValue('Kind').setFontWeight('bold');
  return sh;
}

/* ---------------- normalising ---------------- */

function normModel(s) {
  s = String(s || '').toUpperCase().replace(/\s+/g, '');
  // Luxottica prints 0RB2140; some POS print ORB2140 (letter O), OR2140F or OB4105
  return s.replace(/^[0O](?=R[BXJYW]?\d|R[BXJY]R?\d)/, '').replace(/^0(?=(?:O[OXJYW]|PR|PS|MU|VO|OV|HC|EA|AX|SK)\d)/, '').replace(/^R(?=\d)/, 'RB');
}
function normColour(s) { return String(s || '').toUpperCase().replace(/\s+/g, ''); }
function normSize(s) { var m = String(s || '').match(/\d{2,3}/); return m ? m[0] : ''; }
function normUpc(s) { return String(s || '').replace(/\D/g, ''); }
function skuKey(model, colour, size) {
  return [normModel(model), normColour(colour), normSize(size)].filter(String).join(' ');
}
function brandOf(model) { return BRAND_PREFIX[normModel(model).slice(0, 2)] || ''; }

/** Whole-ringgit cost to letters: 384.48 -> 384 -> DIE. */
function costCode(n) {
  n = Math.round(Number(n));
  if (!(n > 0)) return '';
  return String(n).split('').map(function (d) { return COST_LETTERS.charAt((Number(d) + 9) % 10); }).join('');
}

/** Derived RSP: cost x 4, rounded UP to the next RM10 (384.48 -> 1537.92 -> 1540). Works in sen to avoid float slips. */
function rsp(n) {
  n = Number(n);
  if (!(n > 0)) return 0;
  var sen = Math.round(n * 400);          // cost x 4, in sen
  return Math.ceil(sen / 1000) * 10;      // up to the next RM10
}

/* ---------------- sheet helpers ---------------- */

function sheet_(name) {
  var sh = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sh) throw new Error('Missing sheet "' + name + '". Run setup() in the Apps Script editor.');
  return sh;
}
function sheetOrCreate_(name, head) {
  var ss = SpreadsheetApp.getActive(), sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}
function rows_(sh, width) {
  var n = sh.getLastRow() - 1;
  return n > 0 ? sh.getRange(2, 1, n, width).getValues() : [];
}

function shops_() {
  return rows_(sheet_(SHEET_SHOPS), 4)
    .filter(function (r) { return r[0] && String(r[3] || 'Y').toUpperCase() !== 'N'; })
    .map(function (r) { return { code: String(r[0]).trim(), name: String(r[1] || r[0]).trim() }; });
}

function users_() {
  return rows_(sheetOrCreate_(SHEET_USERS, USER_HEAD), USER_HEAD.length)
    .filter(function (r) { return r[0]; })
    .map(function (r) {
      return { id: String(r[0]).trim(), name: String(r[1] || r[0]).trim(), shop: String(r[2] || '').trim(),
        pass: String(r[3]).trim(), admin: /admin/i.test(r[4]), manager: /manager/i.test(r[4]), active: String(r[5] || 'Y').toUpperCase() !== 'N',
        adjust: /admin/i.test(r[4]) ? 'ALL' : '',            // direct adjustment: Admins only
        shopsCol: String(r[6] || '').trim() };
    });
}

/* ---------------- login security ----------------
 * Password is checked ONLY at login, with a lockout after MAX_TRIES wrong attempts.
 * A successful login returns a random login pass; the phone keeps the pass, never the password.
 * The pass expires after PASS_DAYS, on Log out, or at once when the user's password is changed
 * or the user is set inactive. Only a hash of each pass is stored on the server.
 */
function hash_(s) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s)));
}
function failKey_(id) { return 'fail_' + hash_(String(id).toLowerCase()).slice(0, 24); }

/** Checks the login pass sent with every request. */
function checkUser_(auth, noPerson) {
  var token = String(auth && auth.token || '');
  var bad = new Error('Your login has expired. Please log in again.');
  if (token.length < 30) throw bad;
  var props = PropertiesService.getScriptProperties(), key = 'tok_' + hash_(token);
  var rec = props.getProperty(key);
  if (!rec) throw bad;
  rec = JSON.parse(rec);
  if (Date.now() > rec.exp) { props.deleteProperty(key); throw bad; }
  var u = users_().filter(function (x) { return x.id.toLowerCase() === String(rec.uid).toLowerCase(); })[0];
  if (!u || !u.active || hash_(u.pass) !== rec.ph) { props.deleteProperty(key); throw bad; }
  // Staff accounts are shared: the person using it types their name, and it goes on every record.
  if (!u.admin && !u.manager) {
    var person = cleanPerson_(auth && auth.person);
    if (!person && !noPerson) throw new Error('Enter your name first.');
    if (person) { u.person = person; u.account = u.name; u.name = u.name + ' (' + person + ')'; }
  }
  ACTOR_ = u;
  return u;
}
function cleanPerson_(s) { return String(s || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30); }

/** Names typed on a shared Staff account, newest first (the dropdown at login). */
function staffNames_(uid) {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('names_' + String(uid).toLowerCase()) || '[]'); } catch (e) { return []; }
}
function api_staffNames(auth) {
  var u = checkUser_(auth, true);
  return { names: (!u.admin && !u.manager) ? staffNames_(u.id) : [] };
}
/** A person starts using a shared Staff account: remember the name, record and report the login. */
function api_setPerson(auth, person, device) {
  var u = checkUser_(auth, true);
  person = cleanPerson_(person);
  if (!person) throw new Error('Enter your name.');
  if (u.admin || u.manager) return { name: u.name };
  var list = staffNames_(u.id).filter(function (n) { return n.toLowerCase() !== person.toLowerCase(); });
  list.unshift(person);
  PropertiesService.getScriptProperties().setProperty('names_' + u.id.toLowerCase(), JSON.stringify(list.slice(0, 40)));
  var acct = u.account || u.name; u.name = acct + ' (' + person + ')';
  sheetOrCreate_(SHEET_LOGINS, LOGIN_HEAD).appendRow([new Date(), u.id, u.name, u.shop, String(device || '').slice(0, 200), 'NAME: ' + person]);
  // alert the owner when a (different) person starts using the account today; reopening the app needs no new alert
  var pk = 'lastp_' + u.id.toLowerCase(), pv = ymd_(new Date()) + '|' + person.toLowerCase(), props = PropertiesService.getScriptProperties();
  if (props.getProperty(pk) !== pv) { props.setProperty(pk, pv); loginAlert_(u, u.id, 'OK', device); }
  u.name = acct;
  return { name: acct + ' (' + person + ')' };
}

function checkAdmin_(auth) {
  var u = checkUser_(auth);
  if (!u.admin) throw new Error('Only the owner (Admin) can do this.');
  return u;
}
/**
 * Shops a user may work for. Admin: all. Manager: own shop plus column G of the Users tab
 * ("ALL", or codes separated by commas / spaces / slashes). Staff: own shop only.
 */
function allowedShops_(u) {
  var all = shops_().map(function (s) { return s.code; });
  if (u.admin) return all;
  if (!u.manager) return all.filter(function (c) { return c === u.shop; });
  var g = String(u.shopsCol || '').toUpperCase();
  if (/(^|[^A-Z])ALL([^A-Z]|$)/.test(g)) return all;
  var want = g.split(/[\s,\/;|]+/).filter(String);
  return all.filter(function (c) { return c === u.shop || want.indexOf(c.toUpperCase()) >= 0; });
}
/** The shop a request acts for: the shop asked for if the user may work for it, else their own. */
function shopFor_(u, shop) {
  var code = (shop && allowedShops_(u).indexOf(shop) >= 0) ? shop : u.shop;
  if (shop && shop !== code && !u.admin) throw new Error('You are not set up to work for ' + shop + '. Ask the owner.');
  if (!shops_().some(function (s) { return s.code === code; })) throw new Error('Unknown shop "' + code + '". Check the Users tab.');
  return code;
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/** Loads Stock into memory, adding a column for any new shop in the Shops sheet. */
function loadStock_() {
  var sh = sheet_(SHEET_STOCK);
  var lastCol = Math.max(sh.getLastColumn(), FIXED.length);
  var head = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
  FIXED.forEach(function (h, i) {
    if (head[i] !== h) throw new Error('Stock tab column ' + (i + 1) + ' should be "' + h + '" but is "' + head[i] + '".');
  });
  shops_().forEach(function (s) {
    if (head.indexOf(s.code) < 0) { head.push(s.code); sh.getRange(1, head.length).setValue(s.code).setFontWeight('bold'); }
  });
  var rows = rows_(sh, head.length);
  var st = { sh: sh, head: head, rows: rows, col: {}, bySku: {}, byUpc: {} };
  head.forEach(function (h, i) { if (i >= FIXED.length && h) st.col[h] = i; });
  rows.forEach(function (r, i) {
    if (r[C.SKU]) st.bySku[String(r[C.SKU])] = i;
    var u = normUpc(r[C.UPC]); if (u) st.byUpc[u] = i;
  });
  return st;
}

function saveStock_(st) {
  if (!st.rows.length) return;
  st.rows.forEach(function (r) { while (r.length < st.head.length) r.push(''); });
  st.sh.getRange(2, 1, st.rows.length, st.head.length).setValues(st.rows);
}

/** Finds (or creates) the row for an item. Returns the row index, or -1. */
function resolve_(st, it, create) {
  var upc = normUpc(it.upc);
  var key = it.sku ? String(it.sku) : skuKey(it.model, it.colour, it.size);
  var i = (key && st.bySku[key] != null) ? st.bySku[key] : (upc && st.byUpc[upc] != null ? st.byUpc[upc] : -1);
  if (i < 0) {
    if (!key || create === false) return -1;
    var model = normModel(it.model || key.split(' ')[0]);
    var r = [key, it.brand || brandOf(model), model, normColour(it.colour), normSize(it.size), upc, it.desc || '', '', '', Number(it.cost) > 0 ? Number(it.cost) : ''];
    while (r.length < st.head.length) r.push(0);
    st.rows.push(r);
    i = st.rows.length - 1;
    st.bySku[key] = i;
    if (upc) st.byUpc[upc] = i;
  } else {
    var row = st.rows[i]; // fill in details we learn later
    if (upc && !normUpc(row[C.UPC])) { row[C.UPC] = upc; st.byUpc[upc] = i; }
    if (it.desc && !row[C.DESC]) row[C.DESC] = it.desc;
  }
  return i;
}

/** Invoice price: the Cost column only goes up (a new frame takes the invoice price). Returns true when it changed. */
function raiseCost_(st, i, cost) {
  cost = Math.round(Number(cost) * 100) / 100;
  if (!(cost > 0)) return false;
  var old = Number(st.rows[i][C.COST]) || 0;
  if (old >= cost) return false;
  st.rows[i][C.COST] = cost;
  return true;
}

function addQty_(st, i, shop, delta) {
  var c = st.col[shop];
  if (c == null) throw new Error('Unknown shop ' + shop);
  var v = (Number(st.rows[i][c]) || 0) + delta;
  st.rows[i][c] = v;
  return v;
}

function log_(entries) {
  if (!entries.length) return;
  var sh = sheet_(SHEET_LOG);
  sh.getRange(sh.getLastRow() + 1, 1, entries.length, LOG_HEAD.length).setValues(entries);
  queueMoves_(entries);
}

function cleanLines_(lines) {
  return (lines || []).map(function (l) {
    return { sku: l.sku || '', model: l.model, colour: l.colour, size: l.size, upc: l.upc, desc: l.desc, qty: Math.round(Number(l.qty) || 0),
      rcpt: String(l.rcpt || '').trim(), cost: Number(l.cost) > 0 ? Math.round(Number(l.cost) * 100) / 100 : 0,
      brand: String(l.brand || '').slice(0, 40),
      from: String(l.from || '').trim(), fromQty: Math.max(0, Math.round(Number(l.fromQty) || 0)), cons: String(l.cons || '').trim() };
  }).filter(function (l) { return l.qty > 0 && (l.sku || l.model || l.upc); });
}

function fmt_(d) {
  return d instanceof Date && !isNaN(d) ? Utilities.formatDate(d, Session.getScriptTimeZone(), 'd MMM yyyy HH:mm') : String(d || '');
}

/* ---------------- phone notifications (OneSignal) ----------------
 * Switched on by two Script Properties (Apps Script → Project Settings → Script properties):
 *   ONESIGNAL_APP_ID   – the OneSignal App ID (not secret)
 *   ONESIGNAL_REST_KEY – the OneSignal REST API key (secret: never put it in the code or chat)
 * Each user's phone is linked under a private push ID derived from their User ID, so nobody can
 * sign a phone up for another person's notifications by guessing a User ID.
 */
var ACTOR_ = null, PUSHQ_ = [];
var MOVE_WORDS = { SOLD: 'sold', RECEIVE: 'stock in', 'STOCK OUT': 'stock out', ADJUST: 'adjusted', IMPORT: 'imported',
  'TRANSFER OUT': 'sent out', 'TRANSFER IN': 'received' };

function pushId_(uid) {
  var props = PropertiesService.getScriptProperties(), salt = props.getProperty('PUSH_SALT');
  if (!salt) { salt = Utilities.getUuid(); props.setProperty('PUSH_SALT', salt); }
  return 'u' + hash_(salt + ':' + String(uid).toLowerCase()).replace(/[^A-Za-z0-9]/g, '').slice(0, 32);
}
/** Admins plus the Managers who work for this shop. */
function watchers_(shop) {
  return users_().filter(function (x) { return x.active && (x.admin || (x.manager && allowedShops_(x).indexOf(shop) >= 0)); });
}
function queuePush_(users, title, body, includeSelf) {
  var me = ACTOR_ && !includeSelf ? ACTOR_.id.toLowerCase() : '';
  var ids = (users || []).filter(function (x) { return x && x.id.toLowerCase() !== me; }).map(function (x) { return x.id; });
  if (ids.length) PUSHQ_.push({ ids: ids, title: title, body: body });
}
/** One message per shop per action, e.g. "Anywear · Alex sold 2 frames: RB2140F 901S 52 …" */
function queueMoves_(entries) {
  var by = {}, sold = {};
  entries.forEach(function (e) {
    if (e[2] === 'SOLD') { (sold[e[1]] || (sold[e[1]] = [])).push(e); return; }
    var g = by[e[1]] || (by[e[1]] = { n: 0, types: {}, skus: [], who: {} });
    g.n += Math.abs(Number(e[4]) || 0); g.types[e[2]] = 1; g.who[e[7]] = 1;
    if (g.skus.indexOf(e[3]) < 0) g.skus.push(e[3]);
  });
  var names = {}; shops_().forEach(function (s) { names[s.code] = s.name; });
  Object.keys(by).forEach(function (shop) {
    var g = by[shop], what = Object.keys(g.types).map(function (t) { return MOVE_WORDS[t] || t.toLowerCase(); }).join(' / ');
    var who = Object.keys(g.who).join(', ');
    var body = who + ' ' + what + ' ' + g.n + ' frame' + (g.n === 1 ? '' : 's') + ': ' + g.skus.slice(0, 3).join(', ') + (g.skus.length > 3 ? ' …' : '');
    queuePush_(watchers_(shop), names[shop] || shop, body);
  });
  // Sales: one detailed message per shop: which frames, receipt, which account, which shop.
  // Admins get it even for their own sales; Managers for others' sales at their shops.
  Object.keys(sold).forEach(function (shop) {
    var es = sold[shop], n = 0, who = {};
    var lines = es.map(function (e) {
      var q = Math.abs(Number(e[4]) || 0); n += q;
      var acct = e[7] + (ACTOR_ && ACTOR_.name === e[7] ? ' (' + ACTOR_.id + ')' : '');
      who[acct + (/approved by/i.test(e[8] || '') ? ' · ' + String(e[8]).match(/approved by[^·;]*/i)[0].trim() : '')] = 1;
      return '• ' + e[3] + ' × ' + q + (e[6] ? ' · receipt ' + e[6] : '') + (e[5] !== '' && e[5] != null ? ' · left here ' + e[5] : '');
    });
    var title = '🧾 Sold ' + n + ' frame' + (n === 1 ? '' : 's') + ' · ' + (names[shop] || shop);
    var body = lines.join('\n') + '\nBy: ' + Object.keys(who).join(', ');
    var w = watchers_(shop);
    queuePush_(w.filter(function (x) { return x.admin; }), title, body, true);
    queuePush_(w.filter(function (x) { return !x.admin; }), title, body);
  });
}
/** Short phone description from the browser's user agent, e.g. "iPhone · Safari". */
function deviceName_(ua) {
  ua = String(ua || '');
  var dev = /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? ((ua.match(/Android[^;)]*;\s*([^;)]+?)(?:\s+Build|\))/) || [])[1] || 'Android') :
    /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : 'Unknown device';
  var br = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : 'browser';
  return dev + ' · ' + br;
}
function loginAlert_(u, id, result, device) {
  var names = {}; shops_().forEach(function (s) { names[s.code] = s.name; });
  var admins = users_().filter(function (x) { return x.active && x.admin; });
  var who = u ? u.name + ' (' + u.id + ', ' + (u.admin ? 'Admin' : u.manager ? 'Manager' : 'Staff') + ')' : 'Unknown ID "' + id + '"';
  queuePush_(admins, (result === 'OK' ? '🔑 Login' : '⚠️ ' + result) + (u && u.shop ? ' · ' + (names[u.shop] || u.shop) : ''),
    who + '\n' + deviceName_(device) + ' · ' + fmt_(new Date()), true);
}
function flushPush_() {
  var q = PUSHQ_; PUSHQ_ = [];
  if (!q.length) return;
  var props = PropertiesService.getScriptProperties();
  sendTelegram_(q, props);
  var app = props.getProperty('ONESIGNAL_APP_ID'), key = props.getProperty('ONESIGNAL_REST_KEY');
  if (!app || !key) return;                    // not set up yet: the in-app bell still works
  q.forEach(function (m) {
    try {
      UrlFetchApp.fetch('https://api.onesignal.com/notifications', {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        headers: { Authorization: 'Key ' + key },
        payload: JSON.stringify({ app_id: app, target_channel: 'push',
          include_aliases: { external_id: m.ids.map(pushId_) },
          headings: { en: m.title }, contents: { en: m.body }, url: 'https://stock.iweargroup.com/' })
      });
    } catch (e) { /* a failed notification never blocks stock work */ }
  });
}

/* ---------------- Telegram notifications ----------------
 * Switched on by Script Property TELEGRAM_BOT_TOKEN (from @BotFather; secret: never put it in code or chat).
 * Each user links their own Telegram from the app: a one-time code (15 minutes) is sent to the bot
 * with /start; the server reads it with getUpdates (no webhook needed) and stores the chat ID.
 */
function tgToken_() { return PropertiesService.getScriptProperties().getProperty('TELEGRAM_BOT_TOKEN') || ''; }
function tgCall_(method, payload) {
  var tok = tgToken_();
  if (!tok) throw new Error('Telegram is not set up yet. The owner adds the bot token first.');
  var r = UrlFetchApp.fetch('https://api.telegram.org/bot' + tok + '/' + method, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true, payload: JSON.stringify(payload || {}) });
  var j = JSON.parse(r.getContentText() || '{}');
  if (!j.ok) throw new Error('Telegram: ' + (j.description || 'request failed'));
  return j.result;
}
function sendTelegram_(q, props) {
  if (!tgToken_()) return;
  q.forEach(function (m) {
    m.ids.forEach(function (uid) {
      var chat = props.getProperty('tg_' + String(uid).toLowerCase());
      if (!chat) return;
      try { tgCall_('sendMessage', { chat_id: chat, text: m.title + '\n' + m.body + '\nhttps://stock.iweargroup.com/', disable_web_page_preview: true }); }
      catch (e) { /* a failed notification never blocks stock work */ }
    });
  });
}
/** Run this once from the Apps Script editor (select testTelegram ▸ Run) to give the script permission to contact Telegram. */
function testTelegram() {
  var me = tgCall_('getMe');
  Logger.log('Telegram bot OK: @' + me.username);
  PropertiesService.getScriptProperties().setProperty('TG_BOT_NAME', me.username);
  return me.username;
}
function api_tgStatus(auth) {
  var u = checkUser_(auth), props = PropertiesService.getScriptProperties();
  if (!tgToken_()) return { configured: false };
  var bot = props.getProperty('TG_BOT_NAME');
  if (!bot) { try { bot = tgCall_('getMe').username; props.setProperty('TG_BOT_NAME', bot); } catch (e) { return { configured: false, error: e.message }; } }
  return { configured: true, bot: bot, linked: !!props.getProperty('tg_' + u.id.toLowerCase()) };
}
/** Step 1: a one-time link the user opens in Telegram (t.me/<bot>?start=<code>). */
function api_tgLink(auth) {
  var u = checkUser_(auth), st = api_tgStatus(auth);
  if (!st.configured) throw new Error('Telegram is not set up yet. The owner adds the bot token first.');
  var code = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  CacheService.getScriptCache().put('tgc_' + code, u.id, 900);
  return { url: 'https://t.me/' + st.bot + '?start=' + code, bot: st.bot };
}
/** Step 2: after pressing Start in Telegram, read the bot's new messages and link matching codes. */
function api_tgCheck(auth) {
  var u = checkUser_(auth), props = PropertiesService.getScriptProperties(), cache = CacheService.getScriptCache();
  return withLock_(function () {
    var off = Number(props.getProperty('TG_OFFSET') || 0);
    var ups = tgCall_('getUpdates', { offset: off, timeout: 0, allowed_updates: ['message'] }) || [];
    ups.forEach(function (up) {
      off = Math.max(off, up.update_id + 1);
      var msg = up.message || {}, m = String(msg.text || '').match(/^\/start\s+([0-9a-f]{16})$/);
      if (!m || !msg.chat) return;
      var uid = cache.get('tgc_' + m[1]);
      if (!uid) { try { tgCall_('sendMessage', { chat_id: msg.chat.id, text: 'This link has expired. Open Stock Finder → More → Connect Telegram again.' }); } catch (e) {} return; }
      cache.remove('tgc_' + m[1]);
      props.setProperty('tg_' + uid.toLowerCase(), String(msg.chat.id));
      var who = users_().filter(function (x) { return x.id === uid; })[0];
      try { tgCall_('sendMessage', { chat_id: msg.chat.id, text: 'Connected to Stock Finder as ' + (who ? who.name : uid) + '. You will get approvals and stock alerts here.' }); } catch (e) {}
    });
    props.setProperty('TG_OFFSET', String(off));
    return { linked: !!props.getProperty('tg_' + u.id.toLowerCase()) };
  });
}
function api_tgUnlink(auth) {
  var u = checkUser_(auth);
  PropertiesService.getScriptProperties().deleteProperty('tg_' + u.id.toLowerCase());
  return { linked: false };
}

/* ---------------- self-update from GitHub (Admin: More → Update server) ----------------
 * Needs, once: the Apps Script API switched on (script.google.com/home/usersettings) and the oauthScopes
 * in appsscript.json (see SETUP.md). Only ever takes Code.gs from this fixed address; the other project
 * files (Index.html, appsscript.json) are kept as they are. If anything fails, the running version stays.
 */
var SERVER_VERSION = '2026-12-24a';
var UPDATE_SOURCE = 'https://raw.githubusercontent.com/adrianpdk1999-byte/iwg-stock/main/Code.gs';
function verOf_(code) { var m = String(code).match(/var SERVER_VERSION = '([^']+)'/); return m ? m[1] : ''; }
function scriptApi_(method, path, body) {
  var r = UrlFetchApp.fetch('https://script.googleapis.com/v1/projects/' + ScriptApp.getScriptId() + path, {
    method: method, contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, payload: body ? JSON.stringify(body) : undefined });
  var j = {}; try { j = JSON.parse(r.getContentText() || '{}'); } catch (e) {}
  if (r.getResponseCode() >= 300) {
    var m = (j.error && j.error.message) || ('HTTP ' + r.getResponseCode());
    var g = m;   // keep Google's own words: they say which setting is missing
    if (/User has not enabled/i.test(g)) m = 'Switch on the Apps Script API: script.google.com/home/usersettings (wait 5 minutes after switching).';
    else if (/has not been used|is disabled/i.test(g)) m = 'The Apps Script API is off for this script\'s Google Cloud project.';
    else if (/insufficient|scope/i.test(g)) m = 'Permissions missing: paste the new appsscript.json, then run setupAutoUpdate once in the editor.';
    if (m !== g) m += ' [Google: ' + g + ']';
    throw new Error('Update failed: ' + m);
  }
  return j;
}
function latestCode_() {
  var r = UrlFetchApp.fetch(UPDATE_SOURCE + '?t=' + Date.now(), { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('Could not read the new version from GitHub (' + r.getResponseCode() + ').');
  var code = r.getContentText();
  if (code.indexOf('function doPost(') < 0 || code.indexOf('var API = {') < 0 || !verOf_(code)) throw new Error('The file on GitHub does not look like Stock Finder. Nothing changed.');
  return code;
}
function api_serverInfo(auth) {
  checkAdmin_(auth);
  var latest = '';
  try { latest = verOf_(latestCode_()); } catch (e) { return { version: SERVER_VERSION, error: e.message }; }
  return { version: SERVER_VERSION, latest: latest, update: latest !== SERVER_VERSION };
}
function api_updateServer(auth) {
  var u = checkAdmin_(auth);
  return withLock_(function () {
    var code = latestCode_(), ver = verOf_(code);
    var content = scriptApi_('get', '/content');
    var files = (content.files || []).map(function (f) { return { name: f.name, type: f.type, source: f.name === 'Code' && f.type === 'SERVER_JS' ? code : f.source }; });
    if (!files.some(function (f) { return f.name === 'Code' && f.type === 'SERVER_JS'; })) throw new Error('Update failed: no Code.gs file in the project.');
    scriptApi_('put', '/content', { files: files });                    // Google refuses code with errors here
    var v = scriptApi_('post', '/versions', { description: 'Stock Finder ' + ver + ' · updated by ' + u.name });
    var url = ScriptApp.getService().getUrl(), deps = scriptApi_('get', '/deployments').deployments || [];
    var dep = deps.filter(function (d) { return d.deploymentId && url.indexOf(d.deploymentId) >= 0; })[0];
    if (!dep) throw new Error('Update failed: could not find the live web app deployment. Deploy it by hand once (Manage deployments → New version).');
    scriptApi_('put', '/deployments/' + dep.deploymentId, { deploymentConfig: { scriptId: ScriptApp.getScriptId(), versionNumber: v.versionNumber,
      manifestFileName: 'appsscript', description: 'Stock Finder ' + ver } });
    var lg = sheet_(SHEET_LOG);   // a record only (not a stock movement, so no notification)
    lg.appendRow([new Date(), '', 'SERVER UPDATE', '', 0, '', 'v' + v.versionNumber, u.name, SERVER_VERSION + ' → ' + ver]);
    return { from: SERVER_VERSION, to: ver, versionNumber: v.versionNumber };
  });
}
/** Run once from the editor (select setupAutoUpdate ▸ Run) after pasting appsscript.json, to allow the new permissions. */
function setupAutoUpdate() {
  var d = scriptApi_('get', '/deployments');
  Logger.log('OK: Apps Script API works. Deployments found: ' + (d.deployments || []).length + '. Latest on GitHub: ' + verOf_(latestCode_()));
}

/* ---------------- read ---------------- */

function getData_() {
  var st = loadStock_();
  var shops = shops_();
  var transit = {}, trs = transfers_();
  trs.forEach(function (t) {
    if (t.status !== 'IN TRANSIT') return;
    var m = transit[t.sku] || (transit[t.sku] = {});
    m[t.to] = (m[t.to] || 0) + t.qty;
  });
  var cmap = consMap_();
  var items = st.rows.filter(function (r) { return r[C.SKU]; }).map(function (r) {
    var q = {};
    shops.forEach(function (s) { q[s.code] = Number(r[st.col[s.code]]) || 0; });
    var sku = String(r[C.SKU]);
    return { sku: sku, brand: String(r[C.BRAND]), model: String(r[C.MODEL]), colour: String(r[C.COLOUR]),
      size: String(r[C.SIZE]), upc: String(r[C.UPC]), desc: String(r[C.DESC]), photo: String(r[C.PHOTO]),
      link: String(r[C.LINK] || ''), cost: costCode(r[C.COST]), rsp: rsp(r[C.COST]), qty: q, transit: transit[sku] || {}, cons: cmap[sku] || null };
  });
  // open transfers + the most recent closed ones
  var isOpen = function (t) { return t.status === 'PENDING' || t.status === 'IN TRANSIT' || t.status === 'TO CONFIRM'; };
  var open = trs.filter(isOpen);
  var closed = trs.filter(function (t) { return !isOpen(t); }).slice(-60);
  var reqs = requests_(), ropen = reqs.filter(function (r) { return r.status === 'PENDING'; });
  var rclosed = reqs.filter(function (r) { return r.status !== 'PENDING'; }).slice(-80);
  // open transfers also include sale-linked ones waiting for the sending shop
  return { shops: shops, items: items, transfers: open.concat(closed), requests: ropen.concat(rclosed), takeDue: takeDue_(st),
    consOpen: consSales_().filter(function (x) { return x.status === 'TO CONFIRM'; }), at: new Date().toISOString() };
}

function transfers_() {
  return rows_(trSheet_(), TR_HEAD.length)
    .filter(function (r) { return r[T.ID]; })
    .map(function (r) {
      return { id: String(r[T.ID]), requested: fmt_(r[T.REQ]), from: String(r[T.FROM]), to: String(r[T.TO]),
        sku: String(r[T.SKU]), qty: Number(r[T.QTY]) || 0, status: String(r[T.STATUS]), by: String(r[T.BY]),
        note: String(r[T.NOTE] || ''), approvedBy: String(r[T.APPBY] || ''), approvedAt: fmt_(r[T.APPAT]),
        receivedBy: String(r[T.RCVBY] || ''), receivedAt: fmt_(r[T.RCVAT]), kind: String(r[T.KIND] || '') };
    });
}

/* ---------------- API (called from the page) ---------------- */

function api_login(id, pass, device) {
  id = String(id || '').trim(); pass = String(pass || '').trim(); device = String(device || '').slice(0, 200);
  var cache = CacheService.getScriptCache(), fk = failKey_(id);
  var f = JSON.parse(cache.get(fk) || '{"n":0,"until":0}');
  var logins = sheetOrCreate_(SHEET_LOGINS, LOGIN_HEAD);
  if (f.until > Date.now()) {
    var mins = Math.ceil((f.until - Date.now()) / 60000);
    throw new Error('Too many wrong tries. This login is locked for ' + mins + ' more minute' + (mins === 1 ? '' : 's') + '.');
  }
  var u = users_().filter(function (x) { return x.id.toLowerCase() === id.toLowerCase(); })[0];
  if (!u || !u.active || !u.pass || u.pass !== pass) {
    f.n += 1;
    var locked = f.n >= MAX_TRIES;
    if (locked) { f.until = Date.now() + LOCK_MINUTES * 60000; f.n = 0; }
    cache.put(fk, JSON.stringify(f), LOCK_MINUTES * 60 + 60);
    logins.appendRow([new Date(), id.slice(0, 40), u ? u.name : '(unknown ID)', u ? u.shop : '', device, locked ? 'LOCKED ' + LOCK_MINUTES + ' MIN' : 'WRONG PASSWORD']);
    if (locked) {
      loginAlert_(u, id.slice(0, 40), 'Locked after ' + MAX_TRIES + ' wrong passwords', device);
      flushPush_();   // the login fails, so send the warning now
      throw new Error('Too many wrong tries. This login is locked for ' + LOCK_MINUTES + ' minutes.');
    }
    var left = MAX_TRIES - f.n;
    throw new Error('Wrong user ID or password.' + (left <= 2 ? ' ' + left + ' tr' + (left === 1 ? 'y' : 'ies') + ' left before a ' + LOCK_MINUTES + '-minute lock.' : ''));
  }
  cache.remove(fk);
  var props = PropertiesService.getScriptProperties();
  // tidy expired passes
  var all = props.getProperties(), now = Date.now();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('tok_') !== 0) return;
    try { if (JSON.parse(all[k]).exp < now) props.deleteProperty(k); } catch (e) { props.deleteProperty(k); }
  });
  var token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  props.setProperty('tok_' + hash_(token), JSON.stringify({ uid: u.id, exp: now + PASS_DAYS * 86400000, ph: hash_(u.pass) }));
  logins.appendRow([new Date(), u.id, u.name, u.shop, device, 'OK']);
  if (u.admin || u.manager) loginAlert_(u, u.id, 'OK', device);   // shared Staff accounts: alert once the name is typed
  var info = userInfo_(u);
  if (!u.admin && !u.manager) info.names = staffNames_(u.id);
  info.token = token;
  return info;
}

/** Ends this login pass (Log out). */
function api_logout(auth) {
  var token = String(auth && auth.token || '');
  if (token) PropertiesService.getScriptProperties().deleteProperty('tok_' + hash_(token));
  return true;
}
function userInfo_(u) { return { id: u.id, name: u.account || u.name, shop: u.shop, role: u.admin ? 'Admin' : u.manager ? 'Manager' : 'Staff', adjust: u.adjust, shops: allowedShops_(u), pushId: pushId_(u.id) }; }
function needManager_(u, what) {
  if (!u.admin && !u.manager) throw new Error('Only a Manager or the owner can ' + what + '. Ask your manager.');
}

function api_getData(auth) {
  var u = checkUser_(auth);
  var d = getData_();
  d.user = userInfo_(u);
  if (!u.admin && !u.manager) d.items.forEach(function (it) { it.cost = ''; });   // Staff never receive cost codes
  d.pushApp = PropertiesService.getScriptProperties().getProperty('ONESIGNAL_APP_ID') || '';
  return d;
}

/** End-of-day sales for one shop. */
function api_recordSales(auth, lines, note, shop) {
  var u = checkUser_(auth), code = shopFor_(u, shop);
  lines = cleanLines_(lines);
  if (lines.some(function (l) { return !l.rcpt; })) throw new Error('Receipt number is required for every frame sold.');
  lines.forEach(function (l) { if (l.from && l.fromQty) shopFor_({ admin: true }, l.from); });
  consCheck_(code, lines);
  if (!u.admin && !u.manager) return createRequest_(u, code, 'SOLD', lines, note || '');
  var res = withLock_(function () {
    var st = loadStock_(), t = new Date(), out = [], xf = saleXfers_(), cs = consSale_();
    lines.forEach(function (l) {
      var i = resolve_(st, l); if (i < 0) return;
      xf.add(st, out, t, code, i, l.from, l.fromQty, l.rcpt, u.name, u.name);
      var cnote = cs.add(t, code, l.cons, String(st.rows[i][C.SKU]), l.qty, l.rcpt, u.name, u.name);
      out.push([t, code, 'SOLD', st.rows[i][C.SKU], -l.qty, addQty_(st, i, code, -l.qty), l.rcpt, u.name, (note || '') + cnote]);
    });
    saveStock_(st); log_(out); xf.save(); cs.save();
    return { saved: lines.length, transfers: xf.ids(), consigned: cs.ids() };
  });
  return res;
}

/**
 * Sale-linked transfers: the selling shop sold a frame another shop had. On saving (or approving) the sale the frame
 * moves from that shop to the seller at once (shops share one building) and the sending shop only confirms it was sent.
 */
function saleXfers_() {
  var rows = [], ids = {};
  return {
    add: function (st, out, t, to, i, from, q, rcpt, who, approver) {
      q = Math.round(Number(q) || 0);
      if (!from || !(q > 0) || from === to) return;
      if (st.col[from] == null) throw new Error('Unknown shop ' + from);
      var id = ids[from] || (ids[from] = newId_('TR')), sku = st.rows[i][C.SKU];
      out.push([t, from, 'TRANSFER OUT', sku, -q, addQty_(st, i, from, -q), id, who, 'to ' + to + ' (sold there, receipt ' + rcpt + ')']);
      out.push([t, to, 'TRANSFER IN', sku, q, addQty_(st, i, to, q), id, who, 'from ' + from + ' (for sale, receipt ' + rcpt + ')']);
      rows.push([id, t, from, to, sku, q, 'TO CONFIRM', who, 'Sold at ' + to + ' · receipt ' + rcpt, approver, t, '', '', '']);
    },
    save: function () {
      if (!rows.length) return;
      var sh = trSheet_();
      sh.getRange(sh.getLastRow() + 1, 1, rows.length, TR_HEAD.length).setValues(rows);
      // the sending shop sees a banner in the app (no phone message)
    },
    ids: function () { return Object.keys(ids).map(function (k) { return ids[k]; }); }
  };
}

/** The sending shop confirms the frame for a sale-linked transfer was sent (or says it was not, which alerts the owner). */
function api_confirmSent(auth, id, ok, reason) {
  var u = checkUser_(auth), info = null;
  if (!ok) reason = reasonNeeded_(reason, 'saying it was not sent');
  var res = withLock_(function () {
    editTransfer_(id, 'TO CONFIRM', function (r) {
      if (!u.admin && allowedShops_(u).indexOf(String(r[T.FROM])) < 0) throw new Error('Only ' + r[T.FROM] + ' can confirm this transfer.');
      r[T.STATUS] = ok ? 'CONFIRMED' : 'DISPUTED'; r[T.RCVBY] = u.name; r[T.RCVAT] = new Date();
      if (!ok) r[T.NOTE] = (r[T.NOTE] ? r[T.NOTE] + ' · ' : '') + 'Not sent by us: ' + reason;
      info = info || { from: String(r[T.FROM]), to: String(r[T.TO]), skus: [] };
      info.skus.push(String(r[T.SKU]));
    });
    return { id: id, status: ok ? 'CONFIRMED' : 'DISPUTED' };
  });
  if (info && !ok) queuePush_(users_().filter(function (x) { return x.active && x.admin; }), '⚠️ Transfer disputed · ' + info.from,
    id + ': ' + info.to + ' sold ' + info.skus.join(', ') + ' as from ' + info.from + '.\n' + u.name + ' says it was not sent: ' + reason, true);
  return res;
}

/* ---------------- consignment ----------------
 * One shop (the owner) puts frames at another shop (the holder) on consignment. The frames count in the holder's
 * stock; the Consigned tab remembers how many of them still belong to the owner. Works for any pair of shops.
 *  - Transfer kind CONSIGN (owner -> holder) adds to it when approved; RETURN (holder -> owner) takes it off.
 *  - Managers / Admin can also mark or unmark frames already at the holder (no stock moves).
 *  - A sale at the holder says "own stock" or "consigned from X". A consigned sale lowers the consigned count and
 *    the owner shop confirms it (banner in the app), like a sale-linked transfer.
 */
function consLoad_() {
  var sh = sheetOrCreate_(SHEET_CONS, CN_HEAD), rows = rows_(sh, CN_HEAD.length), idx = {}, n0 = rows.length, dirty = {};
  var key = function (o, h, sku) { return o + '|' + h + '|' + sku; };
  rows.forEach(function (r, i) { if (r[CN.SKU]) idx[key(String(r[CN.OWNER]), String(r[CN.HOLDER]), String(r[CN.SKU]))] = i; });
  var cn = {
    rows: rows,
    get: function (o, h, sku) { var i = idx[key(o, h, sku)]; return i == null ? 0 : Math.max(0, Number(rows[i][CN.QTY]) || 0); },
    /** consigned at a holder from every owner */
    at: function (h, sku) {
      var n = 0;
      rows.forEach(function (r) { if (String(r[CN.HOLDER]) === h && String(r[CN.SKU]) === sku) n += Math.max(0, Number(r[CN.QTY]) || 0); });
      return n;
    },
    set: function (o, h, sku, q, who) {
      var k = key(o, h, sku), i = idx[k];
      if (i == null) { if (!(q > 0)) return; rows.push([o, h, sku, 0, '', '']); i = idx[k] = rows.length - 1; }
      rows[i][CN.QTY] = Math.max(0, q); rows[i][CN.AT] = new Date(); rows[i][CN.BY] = who || ''; dirty[i] = 1;
    },
    add: function (o, h, sku, d, who) { cn.set(o, h, sku, cn.get(o, h, sku) + d, who); },
    save: function () {
      Object.keys(dirty).forEach(function (i) { i = Number(i); if (i < n0) sh.getRange(i + 2, 1, 1, CN_HEAD.length).setValues([rows[i]]); });
      if (rows.length > n0) sh.getRange(n0 + 2, 1, rows.length - n0, CN_HEAD.length).setValues(rows.slice(n0));
      dirty = {}; n0 = rows.length;
    }
  };
  return cn;
}
/** {sku: {holder: {owner: qty}}} for every frame on consignment now. */
function consMap_() {
  var m = {};
  consLoad_().rows.forEach(function (r) {
    var q = Number(r[CN.QTY]) || 0, sku = String(r[CN.SKU]);
    if (!(q > 0) || !sku) return;
    var a = m[sku] || (m[sku] = {}), b = a[String(r[CN.HOLDER])] || (a[String(r[CN.HOLDER])] = {});
    b[String(r[CN.OWNER])] = q;
  });
  return m;
}
function consSales_() {
  return rows_(sheetOrCreate_(SHEET_CONS_SALES, CS_HEAD), CS_HEAD.length).filter(function (r) { return r[CS.ID]; }).map(function (r) {
    return { id: String(r[CS.ID]), time: fmt_(r[CS.T]), ts: r[CS.T] instanceof Date ? r[CS.T].getTime() : 0, holder: String(r[CS.HOLDER]),
      owner: String(r[CS.OWNER]), sku: String(r[CS.SKU]), qty: Number(r[CS.QTY]) || 0, rcpt: String(r[CS.RCPT] || ''), by: String(r[CS.BY] || ''),
      status: String(r[CS.STATUS]), confirmedBy: String(r[CS.CONFBY] || ''), confirmedAt: fmt_(r[CS.CONFAT]), note: String(r[CS.NOTE] || '') };
  });
}
/** Consigned sales collected while saving sales: lowers the consigned count; the owner shop confirms later. */
function consSale_() {
  var cn = null, rows = [];
  return {
    add: function (t, holder, owner, sku, q, rcpt, who, approver) {
      if (!owner || owner === holder || !(q > 0)) return '';
      cn = cn || consLoad_();
      var have = cn.get(owner, holder, sku);
      if (have < q) throw new Error(sku + ': only ' + have + ' at ' + holder + ' are consigned from ' + owner + '. Choose "Own stock" or correct the consigned count first.');
      cn.add(owner, holder, sku, -q, approver);
      rows.push([newId_('CS'), t, holder, owner, sku, q, rcpt, who, 'TO CONFIRM', '', '', approver && approver !== who ? 'approved by ' + approver : '']);
      return ' · consigned from ' + owner;
    },
    save: function () {
      if (!rows.length) return;
      cn.save();
      var sh = sheetOrCreate_(SHEET_CONS_SALES, CS_HEAD);
      sh.getRange(sh.getLastRow() + 1, 1, rows.length, CS_HEAD.length).setValues(rows);
    },
    ids: function () { return rows.map(function (r) { return r[0]; }); }
  };
}
/** Before a Staff sale goes for approval: are that many consigned frames there? */
function consCheck_(holder, lines) {
  var want = {}, cn = null;
  lines.forEach(function (l) {
    if (!l.cons) return;
    if (l.cons === holder) throw new Error('A shop cannot sell its own frames as consigned.');
    shopFor_({ admin: true }, l.cons);
    cn = cn || consLoad_();
    var k = l.cons + '|' + l.sku; want[k] = (want[k] || 0) + l.qty;
    var have = cn.get(l.cons, holder, String(l.sku));
    if (want[k] > have) throw new Error(l.sku + ': only ' + have + ' at ' + holder + ' are consigned from ' + l.cons + '.');
  });
}
/** The owner shop confirms a consigned sale (or says it is not right, which alerts the owner of the business). */
function api_confirmConsSale(auth, id, ok, reason) {
  var u = checkUser_(auth), info = null;
  if (!ok) reason = reasonNeeded_(reason, 'saying it is not right');
  var res = withLock_(function () {
    var sh = sheetOrCreate_(SHEET_CONS_SALES, CS_HEAD), v = rows_(sh, CS_HEAD.length), k = -1;
    v.forEach(function (r, i) { if (String(r[CS.ID]) === id) k = i; });
    if (k < 0 || String(v[k][CS.STATUS]) !== 'TO CONFIRM') throw new Error('Consigned sale ' + id + ' is no longer waiting. Refresh and try again.');
    var r = v[k];
    if (!u.admin && allowedShops_(u).indexOf(String(r[CS.OWNER])) < 0) throw new Error('Only ' + r[CS.OWNER] + ' can confirm this consigned sale.');
    r[CS.STATUS] = ok ? 'CONFIRMED' : 'DISPUTED'; r[CS.CONFBY] = u.name; r[CS.CONFAT] = new Date();
    if (!ok) r[CS.NOTE] = (r[CS.NOTE] ? r[CS.NOTE] + ' · ' : '') + 'Not right: ' + reason;
    sh.getRange(k + 2, 1, 1, CS_HEAD.length).setValues([r]);
    info = { holder: String(r[CS.HOLDER]), owner: String(r[CS.OWNER]), sku: String(r[CS.SKU]), qty: r[CS.QTY], rcpt: String(r[CS.RCPT]) };
    return { id: id, status: r[CS.STATUS] };
  });
  if (!ok) queuePush_(users_().filter(function (x) { return x.active && x.admin; }), '⚠️ Consigned sale disputed · ' + info.owner,
    id + ': ' + info.holder + ' sold ' + info.sku + ' × ' + info.qty + ' (receipt ' + info.rcpt + ') as consigned from ' + info.owner + '.\n' + u.name + ' says it is not right: ' + reason, true);
  return res;
}
/** Manager / Admin: set how many of a frame at the holder are consigned from the owner (no stock moves). */
function api_markConsigned(auth, owner, holder, sku, qty) {
  var u = checkUser_(auth);
  needManager_(u, 'mark consigned frames');
  owner = String(owner || ''); holder = String(holder || ''); sku = String(sku || '');
  shopFor_({ admin: true }, owner); shopFor_({ admin: true }, holder);
  if (owner === holder) throw new Error('Choose two different shops.');
  if (!u.admin && allowedShops_(u).indexOf(holder) < 0 && allowedShops_(u).indexOf(owner) < 0) throw new Error('You can only mark consigned frames for your own shops.');
  qty = Math.round(Number(qty));
  if (!isFinite(qty) || qty < 0 || qty > 999) throw new Error('Consigned quantity must be a number from 0 to 999.');
  return withLock_(function () {
    var st = loadStock_(), i = st.bySku[sku];
    if (i == null) throw new Error('Not in the stock list: ' + sku);
    var cn = consLoad_(), was = cn.get(owner, holder, sku), stock = Number(st.rows[i][st.col[holder]]) || 0, others = cn.at(holder, sku) - was;
    if (qty > was && qty + others > Math.max(0, stock)) throw new Error(holder + ' has ' + stock + ' of ' + sku + (others ? ' (' + others + ' already consigned from other shops)' : '') + ', so it cannot hold ' + qty + ' consigned.');
    if (qty === was) return { qty: qty, was: was };
    cn.set(owner, holder, sku, qty, u.name); cn.save();
    sheet_(SHEET_LOG).appendRow([new Date(), holder, 'CONSIGNED', sku, 0, '', '', u.name, 'consigned from ' + owner + ': ' + was + ' → ' + qty + ' (marked, no stock moved)']);
    if (!u.admin) queuePush_(users_().filter(function (x) { return x.active && x.admin; }), '🏷️ Consigned frames marked · ' + holder, u.name + ': ' + sku + ' consigned from ' + owner + ' ' + was + ' → ' + qty, true);
    return { qty: qty, was: was };
  });
}
/** Consigned sales, newest first (report). */
function api_consSales(auth, since) {
  checkUser_(auth);
  var from = since ? new Date(since + 'T00:00:00').getTime() : 0;
  return { sales: consSales_().filter(function (x) { return !from || x.ts >= from || x.status === 'TO CONFIRM'; }).reverse().slice(0, 1000) };
}

/** New stock arriving at a shop (from a supplier DO or invoice). inv = {no, date, supplier, force} when read from an invoice. */
function api_receive(auth, lines, ref, shop, inv) {
  var u = checkUser_(auth), code = shopFor_(u, shop);
  needManager_(u, 'record new stock');
  lines = cleanLines_(lines);
  var no = inv && String(inv.no || ref || '').trim();
  if (no) {
    var dup = invoiceDup_(no);
    if (dup && !inv.force) throw new Error('Invoice ' + no + ' was already entered for ' + dup.shop + ' by ' + dup.by + ' on ' + dup.at + '.');
  }
  var res;
  if (!u.admin) res = createRequest_(u, code, 'STOCK IN', lines, (no ? 'Invoice ' + no : ref ? 'DO ' + ref : 'New stock'));
  else res = withLock_(function () {
    var st = loadStock_(), t = new Date(), out = [], costs = 0;
    lines.forEach(function (l) {
      var i = resolve_(st, l); if (i < 0) return;
      out.push([t, code, 'RECEIVE', st.rows[i][C.SKU], l.qty, addQty_(st, i, code, l.qty), ref || no || '', u.name, no ? 'invoice ' + no : '']);
      if (raiseCost_(st, i, l.cost)) costs++;
    });
    saveStock_(st); log_(out);
    return { saved: out.length, costs: costs };
  });
  if (no) {
    var sh = sheetOrCreate_(SHEET_INVOICES, INV_HEAD);
    sh.appendRow([no, String(inv.date || ''), String(inv.supplier || ''), code, lines.length,
      lines.reduce(function (a, l) { return a + l.qty; }, 0),
      Math.round(lines.reduce(function (a, l) { return a + l.qty * (l.cost || 0); }, 0) * 100) / 100,
      u.name, new Date(), res.pending ? res.id : 'saved']);
  }
  return res;
}

/** The same invoice number saved before (a rejected or cancelled request does not count). */
function invoiceDup_(no) {
  var key = String(no).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!key) return null;
  var sh = SpreadsheetApp.getActive().getSheetByName(SHEET_INVOICES);
  if (!sh || sh.getLastRow() < 2) return null;
  var rows = rows_(sh, INV_HEAD.length).filter(function (r) { return String(r[0]).toUpperCase().replace(/[^A-Z0-9]/g, '') === key; });
  if (!rows.length) return null;
  var reqs = null;
  for (var k = rows.length - 1; k >= 0; k--) {
    var r = rows[k], ref = String(r[9] || '');
    if (/^RQ-/.test(ref)) {
      reqs = reqs || requests_();
      var rq = reqs.filter(function (x) { return x.id === ref; })[0];
      if (rq && (rq.status === 'REJECTED' || rq.status === 'CANCELLED')) continue;
    }
    return { no: String(r[0]), shop: String(r[3]), by: String(r[7]), at: fmt_(r[8]), ref: ref === 'saved' ? '' : ref };
  }
  return null;
}
function api_invoiceCheck(auth, no) {
  var u = checkUser_(auth);
  needManager_(u, 'enter invoices');
  return { dup: invoiceDup_(no) };
}

/** Step 1: a shop asks to send frames to another shop. Stock does not move yet. */
function api_requestTransfer(auth, toShop, lines, note, shop, kind) {
  var u = checkUser_(auth), from = shopFor_(u, shop);
  needManager_(u, 'request a transfer');
  if (!toShop || toShop === from) throw new Error('Choose a different shop to send to.');
  shopFor_({ admin: true }, toShop);
  kind = kind === 'CONSIGN' || kind === 'RETURN' ? kind : '';
  lines = cleanLines_(lines);
  return withLock_(function () {
    var st = loadStock_(), t = new Date();
    var id = newId_('TR');
    var rows = [], cn = kind === 'RETURN' ? consLoad_() : null, want = {};
    lines.forEach(function (l) {
      var i = resolve_(st, l, false);
      if (i < 0) throw new Error('Not in the stock list: ' + (l.sku || l.model));
      var sku = String(st.rows[i][C.SKU]);
      if (cn) {      // only frames that are consigned from that shop can go back as a return
        want[sku] = (want[sku] || 0) + l.qty;
        var have = cn.get(toShop, from, sku);
        if (want[sku] > have) throw new Error(sku + ': only ' + have + ' at ' + from + ' are consigned from ' + toShop + '.');
      }
      rows.push([id, t, from, toShop, sku, l.qty, 'PENDING', u.name, note || '', '', '', '', '', kind]);
    });
    if (!rows.length) throw new Error('Add at least one frame.');
    var sh = trSheet_();
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, TR_HEAD.length).setValues(rows);
    queuePush_(users_().filter(function (x) { return x.active && x.admin; }), 'Approval needed · ' + (kind === 'CONSIGN' ? 'consignment' : kind === 'RETURN' ? 'consignment return' : 'transfer'),
      u.name + ': ' + from + ' → ' + toShop + ', ' + rows.length + ' line' + (rows.length === 1 ? '' : 's') + ' (' + id + ')');
    return { id: id, lines: rows.length };
  });
}

/** Runs fn on every row of one transfer that has the expected status, then writes the rows back. */
function editTransfer_(id, status, fn) {
  var sh = trSheet_(), v = rows_(sh, TR_HEAD.length), hit = [];
  v.forEach(function (r, i) { if (String(r[T.ID]) === id && String(r[T.STATUS]) === status) hit.push(i); });
  if (!hit.length) throw new Error('Transfer ' + id + ' is no longer ' + status.toLowerCase() + '. Refresh and try again.');
  hit.forEach(function (i) { fn(v[i]); });   // all lines first: any error stops before anything is written
  hit.forEach(function (i) { sh.getRange(i + 2, 1, 1, TR_HEAD.length).setValues([v[i]]); });
  return hit.map(function (i) { return v[i]; });
}

/** Step 2 (owner): approve -> frames leave the sending shop and are in transit; or reject. */
function api_decideTransfer(auth, id, approve, reason) {
  var u = checkAdmin_(auth);
  if (!approve) reason = reasonNeeded_(reason, 'rejecting');
  var tr = transfers_().filter(function (x) { return x.id === id && x.status === 'PENDING'; })[0];
  if (tr) queuePush_(users_().filter(function (x) { return x.name === tr.by; }), 'Transfer ' + (approve ? 'approved' : 'rejected'),
    id + ' ' + tr.from + ' → ' + tr.to + ' ' + (approve ? 'approved' : 'rejected') + ' by ' + u.name + (approve ? '' : '\nReason: ' + reason));
  return withLock_(function () {
    var t = new Date();
    if (!approve) {
      editTransfer_(id, 'PENDING', function (r) { r[T.STATUS] = 'REJECTED'; r[T.APPBY] = u.name; r[T.APPAT] = t;
        r[T.NOTE] = (r[T.NOTE] ? r[T.NOTE] + ' · ' : '') + 'Rejected: ' + reason; });
      return { id: id, status: 'REJECTED' };
    }
    var st = loadStock_(), out = [], cn = null;
    editTransfer_(id, 'PENDING', function (r) {
      var i = st.bySku[String(r[T.SKU])];
      if (i == null) throw new Error('SKU not found: ' + r[T.SKU]);
      var q = Number(r[T.QTY]) || 0, kind = String(r[T.KIND] || ''), from = String(r[T.FROM]), to = String(r[T.TO]), sku = String(r[T.SKU]);
      var tag = kind === 'CONSIGN' ? 'consignment' : kind === 'RETURN' ? 'consignment return' : 'approved';
      if (kind) {
        cn = cn || consLoad_();
        if (kind === 'CONSIGN') cn.add(from, to, sku, q, u.name);
        else {
          var have = cn.get(to, from, sku);
          if (have < q) throw new Error(sku + ': only ' + have + ' at ' + from + ' are still consigned from ' + to + '. Reject this return or correct the consigned count.');
          cn.add(to, from, sku, -q, u.name);
        }
      }
      out.push([t, from, 'TRANSFER OUT', sku, -q, addQty_(st, i, from, -q), id, u.name, 'to ' + to + ' (' + tag + ')']);
      out.push([t, to, 'TRANSFER IN', sku, q, addQty_(st, i, to, q), id, u.name, 'from ' + from + ' (' + tag + ')']);
      r[T.STATUS] = 'RECEIVED'; r[T.APPBY] = u.name; r[T.APPAT] = t; r[T.RCVBY] = u.name; r[T.RCVAT] = t;
    });
    saveStock_(st); log_(out); if (cn) cn.save();
    return { id: id, status: 'RECEIVED' };
  });
}

/** Step 3 (receiving shop): frames arrived -> added to the receiving shop. */
function api_receiveTransfer(auth, id) {
  var u = checkUser_(auth);
  needManager_(u, 'confirm a transfer arrived');
  return withLock_(function () {
    var st = loadStock_(), t = new Date(), out = [];
    editTransfer_(id, 'IN TRANSIT', function (r) {
      if (allowedShops_(u).indexOf(String(r[T.TO])) < 0) throw new Error('Only the receiving shop can confirm this transfer.');
      var i = st.bySku[String(r[T.SKU])];
      if (i == null) throw new Error('SKU not found: ' + r[T.SKU]);
      var q = Number(r[T.QTY]) || 0;
      out.push([t, r[T.TO], 'TRANSFER IN', r[T.SKU], q, addQty_(st, i, String(r[T.TO]), q), id, u.name, 'from ' + r[T.FROM]]);
      r[T.STATUS] = 'RECEIVED'; r[T.RCVBY] = u.name; r[T.RCVAT] = t;
    });
    saveStock_(st); log_(out);
    return { id: id, status: 'RECEIVED' };
  });
}

/** The sending shop withdraws a request before it is approved. */
function api_cancelTransfer(auth, id, reason) {
  var u = checkUser_(auth);
  reason = String(reason || '').trim().slice(0, 300);
  if (!reason) throw new Error('Give a reason for cancelling the transfer.');
  var info = null;
  var res = withLock_(function () {
    editTransfer_(id, 'PENDING', function (r) {
      if (allowedShops_(u).indexOf(String(r[T.FROM])) < 0) throw new Error('Only the sending shop can cancel this request.');
      r[T.STATUS] = 'CANCELLED'; r[T.APPBY] = u.name; r[T.APPAT] = new Date();
      r[T.NOTE] = (r[T.NOTE] ? r[T.NOTE] + ' · ' : '') + 'Cancelled: ' + reason;
      info = info || { from: String(r[T.FROM]), to: String(r[T.TO]) };
    });
    return { id: id, status: 'CANCELLED' };
  });
  if (info) queuePush_(users_().filter(function (x) { return x.active && x.admin; }), 'Transfer cancelled · ' + info.from + ' → ' + info.to,
    id + ' cancelled by ' + u.name + '\nReason: ' + reason);
  return res;
}

/** Admin: replace one shop's whole stock with a POS export (stock count). */
function api_importShop(auth, shop, lines, fileName) {
  var u = checkAdmin_(auth);
  lines = cleanLines_(lines);
  return withLock_(function () {
    var st = loadStock_(), t = new Date(), out = [];
    var c = st.col[shop];
    if (c == null) throw new Error('Unknown shop ' + shop);
    st.rows.forEach(function (r) { r[c] = 0; });
    lines.forEach(function (l) {
      var i = resolve_(st, l); if (i < 0) return;
      out.push([t, shop, 'IMPORT', st.rows[i][C.SKU], l.qty, addQty_(st, i, shop, l.qty), fileName || '', u.name, 'stock replaced from POS export']);
    });
    saveStock_(st); log_(out);
    return { saved: out.length };
  });
}

/** Reads a scanned / photographed DO with Google Drive OCR. Returns plain text. */
function api_ocr(auth, files, shop) {
  var u = checkUser_(auth), code = shopFor_(u, shop);
  needManager_(u, 'read delivery orders');
  var folder = folder_(SCAN_FOLDER), text = [];
  (files || []).forEach(function (f) {
    var blob = Utilities.newBlob(Utilities.base64Decode(f.b64), f.mime, code + ' ' + f.name);
    folder.createFile(blob); // keep the original scan for checking later
    var doc = Drive.Files.create({ name: 'OCR tmp ' + f.name, mimeType: 'application/vnd.google-apps.document' }, blob, { ocrLanguage: 'en', fields: 'id' });
    try { text.push(DocumentApp.openById(doc.id).getBody().getText()); }
    finally { DriveApp.getFileById(doc.id).setTrashed(true); }
  });
  return { text: text.join('\n') };
}

/**
 * Owner report: sales that left the selling shop below zero while another shop had that frame.
 * Rebuilt from the Log balances. A fix creates a sale-linked transfer (stock moves now; sending shop confirms).
 */
function api_saleGaps(auth, since) {
  checkAdmin_(auth);
  var from = since ? new Date(since + 'T00:00:00') : null, bal = {}, out = [];
  var fixed = {};
  transfers_().forEach(function (t) { var m = t.note.match(/fix:(\S+)/); if (m) fixed[m[1]] = t.id + ' (' + t.status.toLowerCase() + ')'; });
  logRows_().forEach(function (r) {
    var b = bal[r.sku] || (bal[r.sku] = {});
    if (r.type === 'SOLD' && r.bal !== '' && r.bal < 0 && (!from || r.t >= from)) {
      var before = r.bal - r.qty, short = Math.min(-r.qty, -r.bal), others = [];   // r.qty is negative
      Object.keys(b).forEach(function (sh) { if (sh !== r.shop && b[sh] > 0) others.push({ shop: sh, qty: b[sh] }); });
      if (others.length) {
        var key = r.t.getTime() + '_' + r.shop + '_' + r.sku.replace(/\s+/g, '_');
        out.push({ key: key, time: r.time, shop: r.shop, sku: r.sku, sold: -r.qty, before: before, after: r.bal, short: short,
          rcpt: r.ref, staff: r.staff, others: others, fixed: fixed[key] || '' });
      }
    }
    if (r.bal !== '') b[r.shop] = r.bal;
  });
  var st = loadStock_();
  out.forEach(function (g) {
    var i = st.bySku[g.sku]; g.now = {};
    if (i != null) Object.keys(st.col).forEach(function (sh) { g.now[sh] = Number(st.rows[i][st.col[sh]]) || 0; });
  });
  return { gaps: out.reverse().slice(0, 300) };
}
function api_fixSaleGap(auth, key, sku, to, from, qty, rcpt) {
  var u = checkAdmin_(auth);
  qty = Math.round(Number(qty) || 0);
  if (!(qty > 0)) throw new Error('Quantity must be at least 1.');
  if (!from || from === to) throw new Error('Choose the shop the frame came from.');
  var dup = transfers_().filter(function (t) { return t.note.indexOf('fix:' + key) >= 0; })[0];
  if (dup) throw new Error('Already fixed by ' + dup.id + '.');
  return withLock_(function () {
    var st = loadStock_(), t = new Date(), out = [], xf = saleXfers_(), i = st.bySku[sku];
    if (i == null) throw new Error('SKU not found: ' + sku);
    xf.add(st, out, t, to, i, from, qty, rcpt || '-', u.name, u.name);
    saveStock_(st); log_(out); xf.save();
    var sh = sheet_(SHEET_TRANSFERS), v = rows_(sh, TR_HEAD.length), id = xf.ids()[0];
    v.forEach(function (r, k) { if (String(r[T.ID]) === id) sh.getRange(k + 2, T.NOTE + 1).setValue(String(r[T.NOTE]) + ' · fix:' + key); });
    return { id: id };
  });
}

/** Saves a product photo to Drive and links it to the SKU. */
function api_setPhoto(auth, sku, b64, mime) {
  checkUser_(auth);
  var f = folder_(PHOTO_FOLDER).createFile(Utilities.newBlob(Utilities.base64Decode(b64), mime, sku + '.jpg'));
  f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  var url = 'https://drive.google.com/thumbnail?id=' + f.getId() + '&sz=w800';
  return withLock_(function () {
    var st = loadStock_(), i = st.bySku[sku];
    if (i == null) throw new Error('SKU not found: ' + sku);
    st.sh.getRange(i + 2, C.PHOTO + 1).setValue(url);
    return { photo: url };
  });
}

/** Reads Log rows (oldest first) as objects. */
function logRows_() {
  var sh = sheet_(SHEET_LOG);
  return rows_(sh, LOG_HEAD.length).filter(function (r) { return r[0] !== '' && r[0] != null; }).map(function (r) {
    var t = r[0] instanceof Date ? r[0] : new Date(r[0]);
    return { t: t, time: fmt_(t), shop: String(r[1]), type: String(r[2]), sku: String(r[3]), qty: Number(r[4]) || 0,
      bal: r[5] === '' ? '' : Number(r[5]), ref: String(r[6] || ''), staff: String(r[7] || ''), note: String(r[8] || '') };
  });
}

/**
 * Full activity for one SKU, newest first: every logged movement, transfer requests
 * (pending / rejected / cancelled), and an "Opening stock" line per shop for stock that was
 * there before the first logged movement (e.g. loaded straight from POS reports).
 */
function api_history(auth, sku, limit) {
  checkUser_(auth);
  limit = Math.min(Number(limit) || 25, 2000);
  var log = logRows_().filter(function (x) { return x.sku === sku; });
  var out = log.map(function (x) { return { time: x.time, ts: x.t.getTime() || 0, shop: x.shop, type: x.type, qty: x.qty, bal: x.bal, ref: x.ref, staff: x.staff, note: x.note }; });
  transfers_().forEach(function (t) {
    if (t.sku !== sku) return;
    out.push({ time: t.requested, ts: Date.parse(t.requested) || 0, shop: t.from, type: 'TRANSFER ' + t.status, qty: '', bal: '',
      ref: t.id, staff: t.by, note: 'to ' + t.to + (t.approvedBy ? ' · ' + t.status.toLowerCase() + ' by ' + t.approvedBy : '') + (t.note ? ' · ' + t.note : '') });
  });
  consSales_().forEach(function (c) {
    if (c.sku !== sku) return;
    out.push({ time: c.time, ts: c.ts, shop: c.holder, type: 'CONSIGNED SALE ' + c.status, qty: '', bal: '', ref: c.id, staff: c.by,
      note: c.qty + ' consigned from ' + c.owner + ' · receipt ' + c.rcpt + (c.confirmedBy ? ' · ' + c.status.toLowerCase() + ' by ' + c.confirmedBy : '') + (c.note ? ' · ' + c.note : '') });
  });
  // opening stock: current qty minus everything logged since
  var st = loadStock_(), i = st.bySku[sku];
  if (i != null) {
    shops_().forEach(function (s) {
      var now = Number(st.rows[i][st.col[s.code]]) || 0;
      var moved = log.filter(function (x) { return x.shop === s.code; }).reduce(function (a, x) { return a + x.qty; }, 0);
      var first = log.filter(function (x) { return x.shop === s.code; })[0];
      if (now - moved !== 0) out.push({ time: first ? 'before ' + first.time : 'from POS report', ts: -1, shop: s.code, type: 'OPENING STOCK',
        qty: now - moved, bal: now - moved, ref: '', staff: '', note: 'loaded from POS closing stock report' });
    });
  }
  out.sort(function (a, b) { return b.ts - a.ts; });
  return out.slice(0, limit);
}

/** Only Admins change stock counts directly; Managers request (see api_adjust). */
function canAdjust_(u, shop) { return !!u.admin; }

/**
 * Stock adjustment (stock-take, damaged, found, correction). Each line sets the counted quantity
 * for one SKU at one shop; the difference is logged as ADJUST with the reason.
 */
function api_adjust(auth, shop, lines, reason) {
  var u = checkUser_(auth);
  if (!shops_().some(function (s) { return s.code === shop; })) throw new Error('Unknown shop ' + shop);
  reason = String(reason || '').trim();
  if (!reason) throw new Error('Give a reason for the adjustment.');
  if (!canAdjust_(u, shop)) {
    if (u.manager && allowedShops_(u).indexOf(shop) >= 0) {
      return createRequest_(u, shop, 'ADJUST', (lines || []).filter(function (l) { return l.count !== '' && l.count != null && isFinite(Number(l.count)); })
        .map(function (l) { return { sku: l.sku, model: l.model, colour: l.colour, size: l.size, upc: l.upc, qty: Math.round(Number(l.count)) }; }), reason);
    }
    throw new Error(u.manager ? 'You can only request adjustments for ' + allowedShops_(u).join(', ') + '.' : 'You are not authorised to adjust stock. Ask the owner.');
  }
  return withLock_(function () {
    var st = loadStock_(), t = new Date(), out = [];
    var ref = newId_('ADJ');
    (lines || []).forEach(function (l) {
      var target = Math.round(Number(l.count));
      if (!isFinite(target) || l.count === '' || l.count == null) return;
      var i = resolve_(st, { sku: l.sku, model: l.model, colour: l.colour, size: l.size, upc: l.upc });
      if (i < 0) return;
      var c = st.col[shop], before = Number(st.rows[i][c]) || 0, delta = target - before;
      if (!delta) return;
      st.rows[i][c] = target;
      out.push([t, shop, 'ADJUST', st.rows[i][C.SKU], delta, target, ref, u.name, reason + ' (was ' + before + ')']);
    });
    saveStock_(st); log_(out);
    return { saved: out.length, ref: ref };
  });
}

/* ---------------- stock out + approval requests ---------------- */

/** Stock leaving a shop for reasons other than a sale (return to supplier, damaged, sample ...). */
function api_stockOut(auth, lines, reason, shop) {
  var u = checkUser_(auth), code = shopFor_(u, shop);
  needManager_(u, 'take stock out');
  reason = String(reason || '').trim();
  if (!reason) throw new Error('Give a reason for taking the stock out.');
  lines = cleanLines_(lines);
  if (!u.admin) return createRequest_(u, code, 'STOCK OUT', lines, reason);
  return withLock_(function () {
    var st = loadStock_(), t = new Date(), out = [];
    lines.forEach(function (l) {
      var i = resolve_(st, l, false); if (i < 0) return;
      out.push([t, code, 'STOCK OUT', st.rows[i][C.SKU], -l.qty, addQty_(st, i, code, -l.qty), '', u.name, reason]);
    });
    saveStock_(st); log_(out);
    return { saved: out.length };
  });
}

/** A Manager's request: nothing moves until the owner approves. */
function createRequest_(u, shop, type, lines, reason) {
  if (!lines || !lines.length) throw new Error('Add at least one frame.');
  return withLock_(function () {
    var st = loadStock_(), t = new Date(), rows = [];
    var id = newId_('RQ');
    lines.forEach(function (l) {
      var i = l.sku ? st.bySku[String(l.sku)] : resolve_(st, l, false);
      if (i == null) i = -1;
      var key = i >= 0 ? String(st.rows[i][C.SKU]) : skuKey(l.model, l.colour, l.size);
      if (!key) return;
      if (i < 0 && type !== 'STOCK IN' && type !== 'SOLD') throw new Error('Not in the stock list: ' + key);
      rows.push([id, t, shop, type, key, Number(l.qty) || 0, reason || '', 'PENDING', u.name, '', '',
        JSON.stringify({ uid: u.id, model: l.model || '', colour: l.colour || '', size: l.size || '', upc: l.upc || '', desc: l.desc || '', rcpt: l.rcpt || '',
          cost: l.cost || 0, brand: l.brand || '', from: l.from || '', fromQty: l.fromQty || 0, cons: l.cons || '' })]);
    });
    if (!rows.length) throw new Error('Add at least one frame.');
    var sh = sheetOrCreate_(SHEET_REQ, REQ_HEAD);
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, REQ_HEAD.length).setValues(rows);
    var what = { SOLD: 'Sale', 'STOCK IN': 'Stock in', 'STOCK OUT': 'Stock out', ADJUST: 'Adjustment', 'STOCK TAKE': 'Stock take' }[type] || type;
    queuePush_(users_().filter(function (x) { return x.active && canDecide_(x, type, shop); }), 'Approval needed · ' + shop,
      what + ' by ' + u.name + ': ' + rows.length + ' line' + (rows.length === 1 ? '' : 's') + ' (' + id + ')');
    return { id: id, lines: rows.length, pending: true };
  });
}

function requests_() {
  return rows_(sheetOrCreate_(SHEET_REQ, REQ_HEAD), REQ_HEAD.length)
    .filter(function (r) { return r[R.ID]; })
    .map(function (r) {
      var d = {}; try { d = JSON.parse(r[R.DET] || '{}'); } catch (e) {}
      return { id: String(r[R.ID]), requested: fmt_(r[R.REQ]), shop: String(r[R.SHOP]), type: String(r[R.TYPE]), sku: String(r[R.SKU]),
        qty: Number(r[R.QTY]) || 0, reason: String(r[R.REASON] || ''), status: String(r[R.STATUS]), by: String(r[R.BY]), uid: d.uid || '', rcpt: d.rcpt || '',
        from: d.from || '', fromQty: Number(d.fromQty) || 0, cons: d.cons || '',
        decidedBy: String(r[R.DECBY] || ''), decidedAt: fmt_(r[R.DECAT]) };
    });
}

function editRequest_(id, fn) {
  var sh = sheetOrCreate_(SHEET_REQ, REQ_HEAD), v = rows_(sh, REQ_HEAD.length), hit = [];
  v.forEach(function (r, i) { if (String(r[R.ID]) === id && String(r[R.STATUS]) === 'PENDING') hit.push(i); });
  if (!hit.length) throw new Error('Request ' + id + ' is no longer pending. Refresh and try again.');
  hit.forEach(function (i) { fn(v[i]); });   // all lines first: any error stops before anything is written
  hit.forEach(function (i) { sh.getRange(i + 2, 1, 1, REQ_HEAD.length).setValues([v[i]]); });
}

/** Owner approves (stock moves now) or rejects a Manager's request. */
/** Admins decide every request; a Manager decides Staff sales (SOLD) for the shops they work for. */
function canDecide_(u, type, shop) {
  if (u.admin) return true;
  return u.manager && type === 'SOLD' && allowedShops_(u).indexOf(shop) >= 0;
}
/** A reject/cancel reason is required: trimmed, max 300 characters. */
function reasonNeeded_(reason, what) {
  reason = String(reason == null ? '' : reason).trim().slice(0, 300);
  if (!reason) throw new Error('Give a reason for ' + what + '.');
  return reason;
}
function api_decideRequest(auth, id, approve, reason) {
  var u = checkUser_(auth);
  if (!approve) reason = reasonNeeded_(reason, 'rejecting');
  var mine = requests_().filter(function (r) { return r.id === id && r.status === 'PENDING'; });
  mine.forEach(function (r) {
    if (!canDecide_(u, r.type, r.shop)) throw new Error(u.manager ? 'Only an Admin can approve this request.' : 'Only the owner (Admin) can do this.');
  });
  if (mine.length) queuePush_(users_().filter(function (x) { return x.id === mine[0].uid; }), 'Request ' + (approve ? 'approved' : 'rejected'),
    id + ' (' + mine[0].type.toLowerCase() + ', ' + mine[0].shop + ') ' + (approve ? 'approved' : 'rejected') + ' by ' + u.name + (approve ? '' : '\nReason: ' + reason));
  return withLock_(function () {
    var t = new Date();
    if (!approve) {
      editRequest_(id, function (r) { r[R.STATUS] = 'REJECTED'; r[R.DECBY] = u.name; r[R.DECAT] = t;
        r[R.REASON] = (r[R.REASON] ? r[R.REASON] + ' · ' : '') + 'Rejected: ' + reason; });
      takeAfterRequest_(id, 'OPEN', 'Rejected by ' + u.name + ': ' + reason + ' · recount the differences and send again');
      return { id: id, status: 'REJECTED' };
    }
    var st = loadStock_(), out = [], xf = saleXfers_(), cs = consSale_();
    editRequest_(id, function (r) {
      var d = {}; try { d = JSON.parse(r[R.DET] || '{}'); } catch (e) {}
      var shop = String(r[R.SHOP]), type = String(r[R.TYPE]), q = Number(r[R.QTY]) || 0;
      if (st.col[shop] == null) throw new Error('Unknown shop ' + shop);
      var i = resolve_(st, { sku: r[R.SKU], model: d.model, colour: d.colour, size: d.size, upc: d.upc, desc: d.desc, brand: d.brand, cost: d.cost }, type === 'STOCK IN' || type === 'SOLD');
      if (i < 0) throw new Error('SKU not found: ' + r[R.SKU]);
      var who = String(r[R.BY]), note = String(r[R.REASON] || '') + ' · approved by ' + u.name;
      if (type === 'STOCK IN') { out.push([t, shop, 'RECEIVE', st.rows[i][C.SKU], q, addQty_(st, i, shop, q), id, who, note]); raiseCost_(st, i, d.cost); }
      else if (type === 'SOLD') {
        xf.add(st, out, t, shop, i, d.from, d.fromQty, d.rcpt || id, who, u.name);
        var cnote = cs.add(t, shop, d.cons, String(st.rows[i][C.SKU]), q, d.rcpt || id, who, u.name);
        out.push([t, shop, 'SOLD', st.rows[i][C.SKU], -q, addQty_(st, i, shop, -q), d.rcpt || id, who, note + cnote]);
      }
      else if (type === 'STOCK OUT') out.push([t, shop, 'STOCK OUT', st.rows[i][C.SKU], -q, addQty_(st, i, shop, -q), id, who, note]);
      else if (type === 'STOCK TAKE') {
        if (q) out.push([t, shop, 'ADJUST', st.rows[i][C.SKU], q, addQty_(st, i, shop, q), id, who, note]);
      }
      else if (type === 'ADJUST') {
        var c = st.col[shop], before = Number(st.rows[i][c]) || 0;
        if (q !== before) { st.rows[i][c] = q; out.push([t, shop, 'ADJUST', st.rows[i][C.SKU], q - before, q, id, who, note + ' (was ' + before + ')']); }
      }
      r[R.STATUS] = 'APPROVED'; r[R.DECBY] = u.name; r[R.DECAT] = t;
    });
    saveStock_(st); log_(out); xf.save(); cs.save();
    takeAfterRequest_(id, 'DONE', null, u.name);
    return { id: id, status: 'APPROVED', moved: out.length };
  });
}

/** The requester (or the owner) withdraws a pending request. */
function api_cancelRequest(auth, id, reason) {
  var u = checkUser_(auth);
  reason = reasonNeeded_(reason, 'cancelling');
  return withLock_(function () {
    editRequest_(id, function (r) {
      var d = {}; try { d = JSON.parse(r[R.DET] || '{}'); } catch (e) {}
      if (!u.admin && d.uid !== u.id) throw new Error('Only the person who asked can cancel this request.');
      r[R.STATUS] = 'CANCELLED'; r[R.DECBY] = u.name; r[R.DECAT] = new Date();
      r[R.REASON] = (r[R.REASON] ? r[R.REASON] + ' · ' : '') + 'Cancelled: ' + reason;
    });
    takeAfterRequest_(id, 'OPEN', 'Request cancelled by ' + u.name + ': ' + reason);
    return { id: id, status: 'CANCELLED' };
  });
}

/* ---------------- stock take ----------------
 * One open stock take per shop. Anyone who works for the shop (Staff included) can count, at the same
 * time on several phones: every tick or count is saved per frame, and each phone reloads the others'
 * work. Each line remembers the system count at the moment it was checked, so sales recorded during
 * the count don't create false differences. Sending it in turns the differences into one request for
 * an Admin (an Admin's own stock take is applied straight away).
 */
function takeShop_(u, shop) {
  if (!shops_().some(function (s) { return s.code === shop; })) throw new Error('Unknown shop ' + shop);
  if (allowedShops_(u).indexOf(shop) < 0) throw new Error('You can only do stock takes for ' + allowedShops_(u).join(', ') + '.');
  return shop;
}
function takes_() {
  var sh = sheetOrCreate_(SHEET_TAKES, TAKE_HEAD);
  return { sh: sh, rows: rows_(sh, TAKE_HEAD.length) };
}
function openTake_(T, shop) {
  for (var i = T.rows.length - 1; i >= 0; i--) {
    var r = T.rows[i];
    if (String(r[TK.SHOP]) === shop && (r[TK.STATUS] === 'OPEN' || r[TK.STATUS] === 'SUBMITTED')) return i;
  }
  return -1;
}
function takeRow_(T, id) {
  for (var i = 0; i < T.rows.length; i++) if (String(T.rows[i][TK.ID]) === id) return i;
  throw new Error('Stock take ' + id + ' not found.');
}
function saveTake_(T, i) { T.sh.getRange(i + 2, 1, 1, TAKE_HEAD.length).setValues([T.rows[i]]); }
function takeLines_(id) {
  var sh = sheetOrCreate_(SHEET_TAKE_LINES, TL_HEAD), v = rows_(sh, TL_HEAD.length), out = {};
  v.forEach(function (r, i) { if (String(r[TL.TAKE]) === id && r[TL.CNT] !== '' && r[TL.CNT] != null) out[String(r[TL.SKU])] = { r: r, i: i }; });
  return { sh: sh, v: v, map: out };
}
function takeInfo_(r) {
  return { id: String(r[TK.ID]), shop: String(r[TK.SHOP]), status: String(r[TK.STATUS]), started: fmt_(r[TK.START]), by: String(r[TK.BY]),
    finished: fmt_(r[TK.FIN]), finishedBy: String(r[TK.FINBY] || ''), request: String(r[TK.REQ] || ''), summary: String(r[TK.SUM] || '') };
}
/** Everything a phone needs: the take, every frame the shop should have (system count now) and each frame's check. */
function takeState_(shop) {
  var T = takes_(), i = openTake_(T, shop), st = loadStock_(), c = st.col[shop], sys = {};
  st.rows.forEach(function (r) { var q = Number(r[c]) || 0; if (q && r[C.SKU]) sys[String(r[C.SKU])] = q; });
  var lines = {};
  if (i >= 0) {
    var L = takeLines_(String(T.rows[i][TK.ID]));
    Object.keys(L.map).forEach(function (sku) {
      var r = L.map[sku].r, k = st.bySku[sku];
      lines[sku] = { sys: Number(r[TL.SYS]) || 0, counted: Number(r[TL.CNT]) || 0, by: String(r[TL.BY]), at: fmt_(r[TL.AT]), atMs: r[TL.AT] instanceof Date ? r[TL.AT].getTime() : 0 };
      if (!(sku in sys) && k != null) sys[sku] = Number(st.rows[k][c]) || 0;
    });
  }
  var past = T.rows.filter(function (r) { return String(r[TK.SHOP]) === shop && r[TK.STATUS] !== 'OPEN' && r[TK.STATUS] !== 'SUBMITTED'; })
    .slice(-6).reverse().map(takeInfo_);
  return { shop: shop, take: i >= 0 ? takeInfo_(T.rows[i]) : null, sys: sys, lines: lines, past: past, now: Date.now() };
}
function api_takeState(auth, shop) {
  var u = checkUser_(auth);
  return takeState_(takeShop_(u, shop));
}
function api_takeStart(auth, shop) {
  var u = checkUser_(auth); shop = takeShop_(u, shop);
  withLock_(function () {
    var T = takes_();
    if (openTake_(T, shop) >= 0) return;          // someone already started: join it
    T.sh.appendRow([newId_('ST'), shop, 'OPEN', new Date(), u.name, '', '', '', '']);
  });
  return takeState_(shop);
}
/** changes: [{sku, counted}] — counted = number found on the shelf, or null to undo the check. */
function api_takeSave(auth, id, changes) {
  var u = checkUser_(auth);
  return withLock_(function () {
    var T = takes_(), ti = takeRow_(T, id), shop = takeShop_(u, String(T.rows[ti][TK.SHOP]));
    if (T.rows[ti][TK.STATUS] !== 'OPEN') throw new Error('This stock take has already been sent in.');
    var st = loadStock_(), c = st.col[shop], L = takeLines_(id), all = {}, t = new Date(), add = [];
    L.v.forEach(function (r, i) { if (String(r[TL.TAKE]) === id) all[String(r[TL.SKU])] = i; });
    (changes || []).forEach(function (ch) {
      var sku = String(ch.sku || ''), k = st.bySku[sku];
      if (k == null) throw new Error('Not in the stock list: ' + sku);
      var undo = ch.counted === null || ch.counted === '' || ch.counted === undefined;
      if (!undo && (Number(st.rows[k][c]) || 0) < 0) throw new Error(sku + ' is negative in the system. Negative stock is left as it is during a stock take.');
      var n = undo ? '' : Math.round(Number(ch.counted));
      if (!undo && (!isFinite(n) || n < 0 || n > 999)) throw new Error('Count for ' + sku + ' must be a number from 0 to 999.');
      var row = [id, sku, Number(st.rows[k][c]) || 0, n, undo ? '' : u.name, undo ? '' : t];
      if (all[sku] != null) { L.v[all[sku]] = row; L.sh.getRange(all[sku] + 2, 1, 1, TL_HEAD.length).setValues([row]); }
      else if (!undo) { add.push(row); all[sku] = -1; }
    });
    if (add.length) L.sh.getRange(L.sh.getLastRow() + 1, 1, add.length, TL_HEAD.length).setValues(add);
    return takeState_(shop);
  });
}
function api_takeSubmit(auth, id) {
  var u = checkUser_(auth), req = null, res;
  res = withLock_(function () {
    var T = takes_(), ti = takeRow_(T, id), shop = takeShop_(u, String(T.rows[ti][TK.SHOP]));
    if (T.rows[ti][TK.STATUS] !== 'OPEN') throw new Error('This stock take has already been sent in.');
    // Negative stock is left exactly as it is (the owner investigates how it was keyed in): not counted, never adjusted.
    var S = takeState_(shop), neg = Object.keys(S.sys).filter(function (k) { return S.sys[k] < 0; });
    var counted = Object.keys(S.lines).filter(function (k) { return !(S.sys[k] < 0) && S.lines[k].sys >= 0; });
    var todo = Object.keys(S.sys).filter(function (k) { return !S.lines[k] && S.sys[k] > 0; });
    if (todo.length) throw new Error(todo.length + ' frame' + (todo.length === 1 ? ' is' : 's are') + ' not checked yet. Tick or count every frame first (0 if missing).');
    var diffs = counted.map(function (k) { var l = S.lines[k]; return { sku: k, qty: l.counted - l.sys, counted: l.counted, sys: l.sys }; })
      .filter(function (d) { return d.qty; });
    var n = counted.length, plus = 0, minus = 0;
    diffs.forEach(function (d) { if (d.qty > 0) plus += d.qty; else minus -= d.qty; });
    // consigned frames: the shelf must still hold at least the consigned ones
    var cn = consLoad_(), short = [];
    Object.keys(S.lines).forEach(function (k) {
      var c = cn.at(shop, k);
      if (c > 0 && S.lines[k].counted < c) short.push(k + ' (counted ' + S.lines[k].counted + ', consigned ' + c + ')');
    });
    var summary = n + ' frame' + (n === 1 ? '' : 's') + ' checked · ' + (diffs.length ? diffs.length + ' different (+' + plus + ' / −' + minus + ')' : 'all correct') +
      (neg.length ? ' · ' + neg.length + ' negative left as is' : '') + (short.length ? ' · CONSIGNED SHORT: ' + short.join(', ') : '');
    if (short.length) queuePush_(users_().filter(function (x) { return x.active && x.admin; }), '⚠️ Consigned frames short · ' + shop,
      'Stock take ' + id + ' by ' + u.name + ' counted fewer than the consigned frames:\n' + short.join('\n'), true);
    T.rows[ti][TK.SUM] = summary; T.rows[ti][TK.FINBY] = u.name; T.rows[ti][TK.FIN] = new Date();
    var names = {}; shops_().forEach(function (s) { names[s.code] = s.name; });
    if (!diffs.length || u.admin) {
      if (diffs.length) {
        var st = loadStock_(), t = new Date(), out = [];
        diffs.forEach(function (d) {
          var i = st.bySku[d.sku];
          out.push([t, shop, 'ADJUST', d.sku, d.qty, addQty_(st, i, shop, d.qty), id, u.name, 'Stock take: counted ' + d.counted + ', system was ' + d.sys]);
        });
        saveStock_(st); log_(out);
      }
      T.rows[ti][TK.STATUS] = 'DONE'; saveTake_(T, ti);
      queuePush_(users_().filter(function (x) { return x.active && x.admin; }), '📋 Stock take done · ' + (names[shop] || shop), summary + '\nBy: ' + u.name);
      return { id: id, status: 'DONE', summary: summary };
    }
    T.rows[ti][TK.STATUS] = 'SUBMITTED'; saveTake_(T, ti);
    req = { shop: shop, diffs: diffs, summary: summary };
    return { id: id, status: 'SUBMITTED', summary: summary };
  });
  if (req) {
    var r = createRequest_(u, req.shop, 'STOCK TAKE', req.diffs.map(function (d) { return { sku: d.sku, qty: d.qty }; }),
      'Stock take ' + id + ' · ' + req.summary);
    withLock_(function () { var T = takes_(), ti = takeRow_(T, id); T.rows[ti][TK.REQ] = r.id; saveTake_(T, ti); });
    res.request = r.id;
  }
  return res;
}
/** After an Admin decides a stock-take request: DONE, or back to OPEN so the shop can recount. */
function takeAfterRequest_(reqId, status, note, who) {
  var T = takes_();
  T.rows.forEach(function (r, i) {
    if (String(r[TK.REQ]) !== reqId || r[TK.STATUS] !== 'SUBMITTED') return;
    r[TK.STATUS] = status;
    if (status === 'OPEN') { r[TK.REQ] = ''; r[TK.SUM] = note; r[TK.FIN] = ''; r[TK.FINBY] = ''; }
    else r[TK.SUM] = String(r[TK.SUM]) + ' · approved by ' + who;
    saveTake_(T, i);
  });
}
function api_takeCancel(auth, id, reason) {
  var u = checkUser_(auth);
  reason = reasonNeeded_(reason, 'cancelling the stock take');
  return withLock_(function () {
    var T = takes_(), ti = takeRow_(T, id), shop = takeShop_(u, String(T.rows[ti][TK.SHOP]));
    needManager_(u, 'cancel a stock take');
    if (T.rows[ti][TK.STATUS] !== 'OPEN') throw new Error('Only a stock take that has not been sent in can be cancelled.');
    T.rows[ti][TK.STATUS] = 'CANCELLED'; T.rows[ti][TK.FIN] = new Date(); T.rows[ti][TK.FINBY] = u.name; T.rows[ti][TK.SUM] = 'Cancelled by ' + u.name + ': ' + reason;
    saveTake_(T, ti);
    return takeState_(shop);
  });
}

/* ---------------- notifications (owner) ---------------- */

/** Movements by other people since the owner last looked, plus what is waiting for approval. */
function api_notifications(auth) {
  var u = checkUser_(auth);
  if (!u.admin && !u.manager) return { unread: 0, pending: 0, rows: [] };
  var seen = Number(PropertiesService.getScriptProperties().getProperty('seen_' + u.id) || 0);
  var mine = u.name.toLowerCase(), shops = allowedShops_(u);
  var rows = logRows_().filter(function (x) { return x.staff.toLowerCase() !== mine && shops.indexOf(x.shop) >= 0; });
  var unread = rows.filter(function (x) { return x.t.getTime() > seen; }).length;
  var recent = rows.slice(-60).reverse().map(function (x) {
    return { time: x.time, shop: x.shop, type: x.type, sku: x.sku, qty: x.qty, bal: x.bal, staff: x.staff, note: x.note, ref: x.ref, unread: x.t.getTime() > seen };
  });
  var pend = {};
  requests_().forEach(function (r) { if (r.status === 'PENDING' && canDecide_(u, r.type, r.shop)) pend[r.id] = 1; });
  if (u.admin) transfers_().forEach(function (t) { if (t.status === 'PENDING') pend[t.id] = 1; });
  return { unread: unread, pending: Object.keys(pend).length, rows: recent };
}

function api_markSeen(auth) {
  var u = checkUser_(auth);
  PropertiesService.getScriptProperties().setProperty('seen_' + u.id, String(Date.now()));
  return true;
}

/** Activity across SKUs for the Report tab. Staff without adjust rights see only their own shop. */
function api_log(auth, opts) {
  var u = checkUser_(auth);
  opts = opts || {};
  var from = opts.from ? new Date(opts.from + 'T00:00:00') : null, to = opts.to ? new Date(opts.to + 'T23:59:59') : null;
  var shop = opts.shop || '', mine = allowedShops_(u);
  if (shop && mine.indexOf(shop) < 0) shop = u.shop;
  var q = String(opts.q || '').toUpperCase().replace(/\s+/g, ' ').trim();
  var rows = logRows_().filter(function (x) {
    if (from && x.t < from) return false;
    if (to && x.t > to) return false;
    if (shop && x.shop !== shop) return false;
    if (!shop && mine.indexOf(x.shop) < 0) return false;
    if (opts.type && x.type.indexOf(opts.type) !== 0) return false;
    if (q && (x.sku + ' ' + x.staff + ' ' + x.ref + ' ' + x.note).toUpperCase().indexOf(q) < 0) return false;
    return true;
  });
  rows.reverse();
  var lim = Math.min(Number(opts.limit) || 500, 5000);
  return { total: rows.length, rows: rows.slice(0, lim).map(function (x) { delete x.t; return x; }) };
}

function folder_(name) {
  var it = DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : DriveApp.createFolder(name);
}
