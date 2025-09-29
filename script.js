// SpendLite v6.6.27 – Month filter + export respects selected month
// Keeps: UCASE categories, jolly theme, import/export rules, category filter, VISA- keyword, tabs export + grand total

const COL = { DATE: 2, DEBIT: 5, LONGDESC: 9 }; // 0-based mapping for 10-col export

let CURRENT_TXNS = [];
let CURRENT_RULES = [];
let CURRENT_FILTER = null; // category filter
let MONTH_FILTER = "";     // 'YYYY-MM' or ''
let CURRENT_PAGE = 1;
const PAGE_SIZE = 10;

function formatMonthLabel(ym) {
  if (!ym) return 'All months';
  const [y, m] = ym.split('-').map(Number);
  const date = new Date(y, m - 1, 1);
  return date.toLocaleString(undefined, { month: 'long', year: 'numeric' });
}

function friendlyMonthOrAll(label) {
  if (!label) return 'All months';
  if (/^\d{4}-\d{2}$/.test(label)) return formatMonthLabel(label);
  return String(label);
}
function forFilename(label) {
  return String(label).replace(/\s+/g, '_');
}


const LS_KEYS = { RULES: 'spendlite_rules_v6626', FILTER: 'spendlite_filter_v6626', MONTH: 'spendlite_month_v6627', TXNS_COLLAPSED: 'spendlite_txns_collapsed_v7' };

function toTitleCase(str) {
  if (!str) return '';
  return String(str)
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b([a-z])/g, (m, p1) => p1.toUpperCase());
}

function parseAmount(s) {
  if (s == null) return 0;
  s = String(s).replace(/[^\d\-,.]/g, '').replace(/,/g, '');
  return Number(s) || 0;
}

function loadCsvText(csvText) {
  const rows = Papa.parse(csvText.trim(), { skipEmptyLines: true }).data;
  const startIdx = rows.length && isNaN(parseAmount(rows[0][COL.DEBIT])) ? 1 : 0;
  const txns = [];
  for (let i = startIdx; i < rows.length; i++) {
    const r = rows[i];
    if (!r || r.length < 10) continue;
    const effectiveDate = r[COL.DATE] || '';
    const debit = parseAmount(r[COL.DEBIT]);
    const longDesc = (r[COL.LONGDESC] || '').trim();
    if ( (effectiveDate || longDesc) && Number.isFinite(debit) && debit !== 0 ) {
       txns.push({ date: effectiveDate, amount: debit, description: longDesc });
    }
  }
  CURRENT_TXNS = txns; saveTxnsToLocalStorage();
  try { updateMonthBanner(); } catch {}
  rebuildMonthDropdown();
  applyRulesAndRender();
  return txns;
}
// --- Date helpers (AU-friendly) ---
function parseDateSmart(s){
  if (!s) return null;
  const str = String(s).trim();
  let m;

  // 1) Unambiguous ISO-like: YYYY-MM-DD or YYYY/MM/DD
  m = str.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/);
  if (m) return new Date(+m[1], +m[2]-1, +m[3]);

  // 2) Force AU style for slashes/dashes: DD/MM/YYYY (so 1/6/2025 = 1 June 2025)
  m = str.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (m) return new Date(+m[3], +m[2]-1, +m[1]);

  // 3) Month-name formats (e.g. "Mon 1 September, 2025", "1 September 2025")
  const s2 = str.replace(/^\d{1,2}:\d{2}\s*(am|pm)\s*/i, ''); // strip leading time if present
  m = s2.match(/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)?\s*(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December),?\s+(\d{4})/i);
  if (m){
    const day = +m[1];
    const monthName = m[2].toLowerCase();
    const y = +m[3];
    const mm = {january:0,february:1,march:2,april:3,may:4,june:5,july:6,august:7,september:8,october:9,november:10,december:11};
    const mi = mm[monthName];
    if (mi != null) return new Date(y, mi, day);
  }

  // 4) Give up (don’t fall back to native US parser)
  return null;
}
function yyyymm(d) { return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`; }

function getFirstTxnMonth(txns = CURRENT_TXNS) {
  if (!txns.length) return null;
  const d = parseDateSmart(txns[0].date);
  if (!d || isNaN(d)) return null;
  return yyyymm(d);
}

// Build month list for dropdown
function rebuildMonthDropdown() {
  const sel = document.getElementById('monthFilter');
  const months = new Set();
  for (const t of CURRENT_TXNS) {
    const d = parseDateSmart(t.date);
    if (d) months.add(yyyymm(d));
  }
  const list = Array.from(months).sort(); // ascending
  const current = MONTH_FILTER;
  sel.innerHTML = `<option value="">All months</option>` + list.map(m => `<option value="${m}">${formatMonthLabel(m)}</option>`).join('');
  sel.value = current && list.includes(current) ? current : "";
  updateMonthBanner();
}

function monthFilteredTxns() {
  if (!MONTH_FILTER) return CURRENT_TXNS;
  return CURRENT_TXNS.filter(t => {
    const d = parseDateSmart(t.date);
    return d && yyyymm(d) === MONTH_FILTER;
  });
}

function parseRules(text) {
  const lines = String(text || "").split(/\r?\n/);
  const rules = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const parts = trimmed.split(/=>/i);
    if (parts.length >= 2) {
      const keyword = parts[0].trim().toLowerCase();
      const category = parts[1].trim().toUpperCase();
      if (keyword && category) rules.push({ keyword, category });
    }
  }
  return rules;
}

// flexible matcher to support multi-word (e.g., "paypal pypl")
function matchesKeyword(descLower, keywordLower){
  if (!keywordLower) return false;
  const text = String(descLower || '').toLowerCase();
  const tokens = String(keywordLower).toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return false;
  // Treat letters/digits/& . _ as "word" characters; anything else is a boundary.
  const delim = '[^A-Za-z0-9&._]';
  return tokens.every(tok => {
    const safe = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|${delim})${safe}(?:${delim}|$)`, 'i');
    return re.test(text);
  });
}

function categorise(txns, rules) {
  for (const t of txns) {
    const descLower = String(t.desc || t.description || "").toLowerCase();
    const amount = Math.abs(Number(t.amount || t.debit || 0));

    // 1) normal rule match
    let matched = null;
    for (const r of rules) {
      if (matchesKeyword(descLower, r.keyword)) {
        matched = r.category;
        break;
      }
    }

    // 2) special case: tiny purchases at petrol stations → Coffee
    //    (do it based on the *resulting category*, not the description text)
    if (matched && String(matched).toUpperCase() === "PETROL" && amount <= 2) {
      matched = "COFFEE";
    }

    t.category = matched || "UNCATEGORISED";
  }
}


function computeCategoryTotals(txns) {
  const byCat = new Map();
  for (const t of txns) {
    const cat = (t.category || 'UNCATEGORISED').toUpperCase(); const displayCat = toTitleCase(cat);
    byCat.set(cat, (byCat.get(cat) || 0) + t.amount);
  }
  const rows = [...byCat.entries()].sort((a,b) => b[1]-a[1]);
  const grand = rows.reduce((acc, [,v]) => acc + v, 0);
  return { rows, grand };
}

function renderCategoryTotals(txns) {
  const { rows, grand } = computeCategoryTotals(txns);
  const totalsDiv = document.getElementById('categoryTotals');
  let html = '<table class="cats"><colgroup><col class="col-cat"><col class="col-total"><col class="col-pct"></colgroup><thead><tr><th>Category</th><th class="num">Total</th><th class="num">%</th></tr></thead><tbody>';
  for (const [cat, total] of rows) {
    html += `<tr>
      <td><a class="catlink" data-cat="${escapeHtml(cat)}"><span class="category-name">${escapeHtml(toTitleCase(cat))}</span></a></td>
      <td class="num">${total.toFixed(2)}</td><td class="num">${(grand ? (total / grand * 100) : 0).toFixed(1)}%</td>
    </tr>`;
  }
  html += `</tbody><tfoot><tr><td>Total</td><td class="num">${grand.toFixed(2)}</td><td class="num">100%</td></tr></tfoot></table>`;
  totalsDiv.innerHTML = html;

  totalsDiv.querySelectorAll('a.catlink').forEach(a => {
    a.addEventListener('click', () => {
      CURRENT_FILTER = a.getAttribute('data-cat');
      try { localStorage.setItem(LS_KEYS.FILTER, CURRENT_FILTER || ''); } catch {}
      updateFilterUI(); CURRENT_PAGE = 1;
      renderTransactionsTable();
    });
  });
}



function renderMonthTotals() {
  // Use the same filtered set as the transactions table
  const txns = getFilteredTxns(monthFilteredTxns());
  let debit = 0, credit = 0, count = 0;
  for (const t of txns) {
    const amt = Number(t.amount) || 0;
    if (amt > 0) debit += amt; else credit += Math.abs(amt);
    count++;
  }
  const net = debit - credit;
  const el = document.getElementById('monthTotals');
  if (el) {
    const label = friendlyMonthOrAll(MONTH_FILTER);
    const cat = CURRENT_FILTER ? ` + category "${CURRENT_FILTER}"` : "";
    el.innerHTML = `Showing <span class="badge">${count}</span> transactions for <strong>${friendlyMonthOrAll(MONTH_FILTER)}${cat}</strong> · ` +
                   `Debit: <strong>$${debit.toFixed(2)}</strong> · ` +
                   `Credit: <strong>$${credit.toFixed(2)}</strong> · ` +
                   `Net: <strong>$${net.toFixed(2)}</strong>`;
  }
}

function applyRulesAndRender({keepPage = false} = {}) { if (!keepPage) CURRENT_PAGE = 1;
  CURRENT_RULES = parseRules(document.getElementById('rulesBox').value);
  try { localStorage.setItem(LS_KEYS.RULES, document.getElementById('rulesBox').value); } catch {}
  const txns = monthFilteredTxns();
  categorise(txns, CURRENT_RULES);
  renderMonthTotals();
  renderCategoryTotals(txns);
  renderTransactionsTable(txns);
  saveTxnsToLocalStorage();
  try { updateMonthBanner(); } catch {}
}


function computeDebitCredit(txns) {
  let sumDebit = 0, sumCredit = 0;
  for (const t of txns) {
    if (t.amount > 0) sumDebit += t.amount;
    else sumCredit += Math.abs(t.amount);
  }
  return {sumDebit, sumCredit, net: sumDebit - sumCredit};
}

function renderTotalsBar(txns) {
  const {sumDebit, sumCredit, net} = computeDebitCredit(txns);
  const el = document.getElementById('totalsBar');
  if (!el) return;
  const monthLabel = friendlyMonthOrAll(MONTH_FILTER);
  el.innerHTML = `Rows: <strong>${txns.length}</strong> · Debit: <strong>$${sumDebit.toFixed(2)}</strong> · Credit: <strong>$${sumCredit.toFixed(2)}</strong> · Net: <strong>$${net.toFixed(2)}</strong> (${monthLabel})`;
}


function exportTotalsold() {
  const txns = monthFilteredTxns();
  const { rows, grand } = computeCategoryTotals(txns);
  // Always use a friendly label like "August 2025" for both header and filename
  const labelFriendly = friendlyMonthOrAll(MONTH_FILTER || getFirstTxnMonth(txns) || new Date().toISOString().slice(0,10));
  const header = `SpendLite Category Totals (${labelFriendly})`;
  const lines = [header, '='.repeat(header.length)];
  lines.push("Category\tAmount\t%");
  for (const [cat, total] of rows) {
    const pct = grand !== 0 ? (total / grand * 100) : 0;
    lines.push(`${cat}\t${total.toFixed(2)}\t${pct.toFixed(1)}%`);
  }
  lines.push('', `TOTAL\t${grand.toFixed(2)}\t100%`);
  const blob = new Blob([lines.join('\n')], {type: 'text/plain'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `category_totals_${forFilename(labelFriendly)}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
function exportTotals() {
  const txns = monthFilteredTxns();
  const { rows, grand } = computeCategoryTotals(txns);

  const label = friendlyMonthOrAll(MONTH_FILTER || getFirstTxnMonth(txns) || new Date());
  const header = `SpendLite Category Totals (${label})`;

  // dynamic widths for neat alignment
  const catWidth = Math.max(8, ...rows.map(([cat]) => toTitleCase(cat).length), 'Category'.length);
  const amtWidth = 12;
  const pctWidth = 6;

  const lines = [];
  lines.push(header);
  lines.push('='.repeat(header.length));
  lines.push(
    'Category'.padEnd(catWidth) + ' ' +
    'Amount'.padStart(amtWidth) + ' ' +
    '%'.padStart(pctWidth)
  );

  for (const [cat, total] of rows) {
    const pct = grand ? (total / grand * 100) : 0;
    lines.push(
      toTitleCase(cat).padEnd(catWidth) + ' ' +
      total.toFixed(2).padStart(amtWidth) + ' ' +
      (pct.toFixed(1) + '%').padStart(pctWidth)
    );
  }

  lines.push('');
  lines.push(
    'TOTAL'.padEnd(catWidth) + ' ' +
    grand.toFixed(2).padStart(amtWidth) + ' ' +
    '100%'.padStart(pctWidth)
  );

  const blob = new Blob([lines.join('\n')], { type: 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `category_totals_${forFilename(label)}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}


function getFilteredTxns(txns) {
  if (!CURRENT_FILTER) return txns;
  return txns.filter(t => (t.category || 'UNCATEGORISED').toUpperCase() === CURRENT_FILTER);
}

function updateFilterUI() {
  const label = document.getElementById('activeFilter');
  const btn = document.getElementById('clearFilterBtn');
  if (CURRENT_FILTER) { label.textContent = `— filtered by "${CURRENT_FILTER}"`; btn.style.display = ''; }
  else { label.textContent = ''; btn.style.display = 'none'; }
}

function updateMonthBanner() {
  const banner = document.getElementById('monthBanner');
  const label = friendlyMonthOrAll(MONTH_FILTER);
  banner.textContent = `— ${label}`;
}

function renderTransactionsTable(txns = monthFilteredTxns()) {
  const filtered = getFilteredTxns(txns);
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  if (CURRENT_PAGE > totalPages) CURRENT_PAGE = totalPages;
  if (CURRENT_PAGE < 1) CURRENT_PAGE = 1;
  const start = (CURRENT_PAGE - 1) * PAGE_SIZE;
  const pageItems = filtered.slice(start, start + PAGE_SIZE);
  const table = document.getElementById('transactionsTable');
  let html = '<tr><th>Date</th><th>Amount</th><th>Category</th><th>Description</th><th></th></tr>';
  pageItems.forEach((t) => {
    const idx = CURRENT_TXNS.indexOf(t);
    const cat = (t.category || 'UNCATEGORISED').toUpperCase(); const displayCat = toTitleCase(cat);
    html += `<tr>
      <td>${escapeHtml(t.date)}</td>
      <td>${t.amount.toFixed(2)}</td>
      <td><span class="category-name">${escapeHtml(displayCat)}</span></td>
      <td>${escapeHtml(t.description)}</td>
      <td><button class="rule-btn" onclick="assignCategory(${idx})">+</button></td>
    </tr>`;
  });
  table.innerHTML = html;
  renderPager(totalPages);
}

// --- helper: get next word after a marker (e.g., "paypal")
function nextWordAfter(marker, desc) {
  const lower = (desc || '').toLowerCase();
  const i = lower.indexOf(String(marker).toLowerCase());
  if (i === -1) return '';
  // slice after the marker, trim separators like space, dash, colon, slash, asterisk
  let after = (desc || '').slice(i + String(marker).length).replace(/^[\s\-:\/*]+/, '');
  const m = after.match(/^([A-Za-z0-9&._]+)/); // merchant-like token
  return m ? m[1] : '';
}


function assignCategory(idx) {
  const txn = CURRENT_TXNS[idx];
  if (!txn) return;
  const desc = txn.description || "";
  const up = desc.toUpperCase();

  // Build a suggested keyword
  let suggestedKeyword = "";
  if (/\bPAYPAL\b/.test(up)) {
    const nxt = nextWordAfter('paypal', desc);
    suggestedKeyword = ('PAYPAL' + (nxt ? ' ' + nxt : '')).toUpperCase();
  } else {
    const visaPos = up.indexOf("VISA-");
    if (visaPos !== -1) {
      const after = desc.substring(visaPos + 5).trim();
      suggestedKeyword = (after.split(/\s+/)[0] || "").toUpperCase();
    } else {
      suggestedKeyword = (desc.split(/\s+/)[0] || "").toUpperCase();
    }
  }

  // Let user confirm/edit keyword
  const keywordInput = prompt("Enter keyword to match:", suggestedKeyword);
  if (!keywordInput) return;
  const keyword = keywordInput.trim().toUpperCase();

  // Let user choose/add category (no automation)
  const defaultCat = (txn.category || "UNCATEGORISED").toUpperCase();
  const catInput = prompt("Enter category name:", defaultCat);
  if (!catInput) return;
  const category = catInput.trim().toUpperCase();

  // Upsert into rulesBox
  const box = document.getElementById('rulesBox');
  const lines = String(box.value || "").split(/\r?\n/);
  let updated = false;
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] || "").trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/=>/i);
    if (parts.length >= 2) {
      const k = parts[0].trim().toUpperCase();
      if (k === keyword) {
        lines[i] = `${keyword} => ${category}`;
        updated = true;
        break;
      }
    }
  }
  if (!updated) lines.push(`${keyword} => ${category}`);
  box.value = lines.join("\n");
  try { localStorage.setItem(LS_KEYS.RULES, box.value); } catch {}
  if (typeof applyRulesAndRender === 'function') applyRulesAndRender({keepPage: true});
}


function exportRules() {
  const text = document.getElementById('rulesBox').value || '';
  const blob = new Blob([text], {type: 'text/plain'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'rules_export.txt';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function importRulesFromFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    const text = reader.result || '';
    document.getElementById('rulesBox').value = text;
    applyRulesAndRender();
  };
  reader.readAsText(file);
}

function escapeHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#039;');
}

// UI wiring
document.getElementById('csvFile').addEventListener('change', (e) => {
  const file = e.target.files?.[0]; if (!file) return;
  const reader = new FileReader();
  reader.onload = () => { loadCsvText(reader.result); };
  reader.readAsText(file);
});
document.getElementById('recalculateBtn').addEventListener('click', applyRulesAndRender);
document.getElementById('exportRulesBtn').addEventListener('click', exportRules);
document.getElementById('exportTotalsBtn').addEventListener('click', exportTotals);
document.getElementById('importRulesBtn').addEventListener('click', () => document.getElementById('importRulesInput').click());
document.getElementById('importRulesInput').addEventListener('change', (e) => {
  const f = e.target.files && e.target.files[0]; if (f) importRulesFromFile(f);
});
document.getElementById('clearFilterBtn').addEventListener('click', () => {
  CURRENT_FILTER = null; try { localStorage.removeItem(LS_KEYS.FILTER); } catch {}
  updateFilterUI(); CURRENT_PAGE = 1; renderTransactionsTable(); renderMonthTotals(monthFilteredTxns());
});
document.getElementById('clearMonthBtn').addEventListener('click', () => {
  MONTH_FILTER = ""; try { localStorage.removeItem(LS_KEYS.MONTH); } catch {}
  document.getElementById('monthFilter').value = "";
  updateMonthBanner();
  CURRENT_PAGE = 1;
  applyRulesAndRender();
});
document.getElementById('monthFilter').addEventListener('change', (e) => {
  MONTH_FILTER = e.target.value || "";
  try { localStorage.setItem(LS_KEYS.MONTH, MONTH_FILTER); } catch {}
  updateMonthBanner();
  CURRENT_PAGE = 1;
  applyRulesAndRender();
});

window.addEventListener('DOMContentLoaded', async () => {
  // Restore rules
  let restored = false;
  try { const saved = localStorage.getItem(LS_KEYS.RULES); if (saved && saved.trim()) { document.getElementById('rulesBox').value = saved; restored = true; } } catch {}
  if (!restored) {
    try { const res = await fetch('rules.txt'); const text = await res.text(); document.getElementById('rulesBox').value = text; restored = true; } catch {}
  }
  if (!restored) document.getElementById('rulesBox').value = SAMPLE_RULES;

  // Restore filters
  try { const savedFilter = localStorage.getItem(LS_KEYS.FILTER); CURRENT_FILTER = savedFilter && savedFilter.trim() ? savedFilter.toUpperCase() : null; } catch {}
  try { const savedMonth = localStorage.getItem(LS_KEYS.MONTH); MONTH_FILTER = savedMonth || ""; } catch {}

  updateFilterUI(); CURRENT_PAGE = 1;
  updateMonthBanner();
});

const SAMPLE_RULES = `# Rules format: KEYWORD => CATEGORY
`;

// --- Transactions collapse logic ---
function isTxnsCollapsed() {
  try { return localStorage.getItem(LS_KEYS.TXNS_COLLAPSED) !== 'false'; } catch { return true; }
}
function setTxnsCollapsed(v) {
  try { localStorage.setItem(LS_KEYS.TXNS_COLLAPSED, v ? 'true' : 'false'); } catch {}
}
function applyTxnsCollapsedUI() {
  const body = document.getElementById('transactionsBody');
  const toggle = document.getElementById('txnsToggleBtn');
  const collapsed = isTxnsCollapsed();
  if (body) body.style.display = collapsed ? 'none' : '';
  if (toggle) toggle.textContent = collapsed ? 'Show transactions' : 'Hide transactions';
}
function toggleTransactions() {
  const collapsed = isTxnsCollapsed();
  setTxnsCollapsed(!collapsed);
  applyTxnsCollapsedUI();
}
document.addEventListener('DOMContentLoaded', () => {
  applyTxnsCollapsedUI();
});


function renderPager(totalPages) {
  const pager = document.getElementById('pager');
  if (!pager) return;
  const pages = totalPages || 1;
  const cur = CURRENT_PAGE;

  function pageButton(label, page, disabled=false, isActive=false) {
    const disAttr = disabled ? ' disabled' : '';
    const activeClass = isActive ? ' active' : '';
    return `<button class="page-btn${activeClass}" data-page="${page}"${disAttr}>${label}</button>`;
  }

  const windowSize = 5;
  let start = Math.max(1, cur - Math.floor(windowSize/2));
  let end = Math.min(pages, start + windowSize - 1);
  start = Math.max(1, Math.min(start, end - windowSize + 1));

  let html = '';
  html += pageButton('First', 1, cur === 1);
  html += pageButton('Prev', Math.max(1, cur - 1), cur === 1);

  for (let p = start; p <= end; p++) {
    html += pageButton(String(p), p, false, p === cur);
  }

  html += pageButton('Next', Math.min(pages, cur + 1), cur === pages);
  html += pageButton('Last', pages, cur === pages);
  html += `<span style="margin-left:8px">Page ${cur} / ${pages}</span>`;

  pager.innerHTML = html;
  pager.querySelectorAll('button.page-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const page = Number(e.currentTarget.getAttribute('data-page'));
      if (!page || page === CURRENT_PAGE) return;
      CURRENT_PAGE = page;
      renderTransactionsTable();
    });
  });

  // Wheel to flip pages
  const table = document.getElementById('transactionsTable');
  if (table && !table._wheelBound) {
    table.addEventListener('wheel', (e) => {
      if (pages <= 1) return;
      if (e.deltaY > 0 && CURRENT_PAGE < pages) { CURRENT_PAGE++; renderTransactionsTable(); }
      else if (e.deltaY < 0 && CURRENT_PAGE > 1) { CURRENT_PAGE--; renderTransactionsTable(); }
    }, { passive: true });
    table._wheelBound = true;
  }
}


function saveTxnsToLocalStorage(){
  try {
    const data = JSON.stringify(CURRENT_TXNS||[]);
    localStorage.setItem(LS_KEYS.TXNS_JSON, data);
    // mirror-save to standard keys for Advanced mode
    localStorage.setItem('spendlite_txns_json_v7', data);
    localStorage.setItem('spendlite_txns_json', data);
  } catch {}
}

// Ensure banner shows a friendly label on load
document.addEventListener('DOMContentLoaded', () => { try { updateMonthBanner(); } catch (e) {} });

// Save transactions right before leaving the page (safety net when switching to Advanced)
window.addEventListener('beforeunload', () => {
  try { localStorage.setItem(LS_KEYS.TXNS_JSON, JSON.stringify(CURRENT_TXNS||[])); } catch {}
});


/* === Modal Category Picker Integration (most-used first; optional rule) === */

// ===== Modal Category Picker (scrollable) =====
(function(){
  // Provide a safe collectCategories if it's missing
  if (typeof collectCategories !== 'function') {
    window.collectCategories = function(){
      const set = new Set();
      (window.CURRENT_RULES || []).forEach(r => { const c=(r&&r.category)||""; if(c) set.add(String(c).toUpperCase()); });
      (window.CURRENT_TXNS  || []).forEach(t => { const c=(t&&t.category)||""; if(c) set.add(String(c).toUpperCase()); });
      set.add('UNCATEGORISED');
      // sort by name
      return Array.from(set).sort((a,b)=>a.localeCompare(b));
    };
  }

  // Build frequency map to sort by "most used"
  function categoryFrequency(){
    const freq = new Map();
    (window.CURRENT_TXNS||[]).forEach(t=>{
      const c = (t && t.category) ? String(t.category).toUpperCase() : 'UNCATEGORISED';
      freq.set(c, (freq.get(c)||0)+1);
    });
    return freq;
  }

  function categoriesMostUsedFirst(){
    const cats = collectCategories();
    const f = categoryFrequency();
    return cats.slice().sort((a,b)=>(f.get(b)||0)-(f.get(a)||0) || a.localeCompare(b));
  }

  function ensureCategoryModal(){
    if (document.getElementById("catPickerModal")) return;
    const wrap = document.createElement("div");
    wrap.id = "catPickerModal";
    wrap.innerHTML = `
      <div class="catpicker-backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,.45);display:none;z-index:1000"></div>
      <div class="catpicker-sheet" style="position:fixed;left:0;right:0;bottom:0;max-height:80vh;background:#fff;border-radius:16px 16px 0 0;box-shadow:0 -12px 28px rgba(0,0,0,.25);padding:14px;display:none;z-index:1001">
        <h3 style="margin:0 0 8px;font-size:18px">Choose a category</h3>
        <input id="catSearchInput" type="search" placeholder="Search categories…" style="width:100%;font-size:16px;padding:10px;border:2px solid #eee;border-radius:10px;outline:none;margin-bottom:10px" />
        <div id="catList" style="overflow:auto;max-height:42vh;border:1px solid #eee;border-radius:10px"></div>

        <div style="display:flex;align-items:center;gap:8px;margin:10px 0 6px">
          <input type="checkbox" id="mkRuleChk" />
          <label for="mkRuleChk">Create rule using keyword:</label>
          <input id="kwInput" type="text" style="flex:1;font-size:14px;padding:8px;border:2px solid #eee;border-radius:8px" placeholder="(optional)"/>
        </div>

        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px">
          <button id="catTypeBtn" class="secondary" style="padding:10px 14px;border-radius:10px;border:2px solid #eee;background:#fff">Type custom…</button>
          <button id="catCancelBtn" class="secondary" style="padding:10px 14px;border-radius:10px;border:2px solid #eee;background:#fff">Cancel</button>
        </div>
      </div>`;
    document.body.appendChild(wrap);

    // Close handlers
    wrap.querySelector(".catpicker-backdrop").addEventListener("click", ()=>closeCategoryPicker());
    wrap.querySelector("#catCancelBtn").addEventListener("click", ()=>closeCategoryPicker());
  }

  function renderCatList(list, query=""){
    const box = document.getElementById("catList");
    const q = (query||"").trim().toLowerCase();
    const filtered = q ? list.filter(c=>c.toLowerCase().includes(q)) : list.slice();
    if(!filtered.length){
      box.innerHTML = `<div style="padding:12px 14px;color:#666">No matches — try another search or type custom.</div>`;
      return;
    }
    box.innerHTML = filtered.map(c => `
      <button class="cat-item" data-cat="${c}"
        style="display:block;width:100%;text-align:left;padding:12px 14px;border:0;border-bottom:1px solid #f1f1f1;background:#fff;font-size:16px">
        ${c}
      </button>`).join("");
    box.querySelectorAll(".cat-item").forEach(btn=>{
      btn.addEventListener("click",()=>{
        const cat = btn.dataset.cat;
        finishCategoryPicker({category:cat});
      });
    });
  }

  function openCategoryPickerUI(defaultKeyword){
    ensureCategoryModal();
    const backdrop=document.querySelector("#catPickerModal .catpicker-backdrop");
    const sheet   =document.querySelector("#catPickerModal .catpicker-sheet");
    const searchEl=document.getElementById("catSearchInput");
    const listEl  =document.getElementById("catList");
    const typeBtn =document.getElementById("catTypeBtn");
    const kwEl    =document.getElementById("kwInput");
    const mkRule  =document.getElementById("mkRuleChk");

    return new Promise(resolve=>{
      window.finishCategoryPicker = (payload)=>{
        const result = {
          category: payload && payload.category ? String(payload.category).toUpperCase() : null,
          makeRule: mkRule.checked || false,
          keyword: (kwEl.value||"").trim().toUpperCase()
        };
        // If they didn't type a keyword but requested rule, use default keyword
        if (result.makeRule && !result.keyword && defaultKeyword) result.keyword = String(defaultKeyword).toUpperCase();
        closeCategoryPicker();
        resolve(result);
      };
      window.closeCategoryPicker = ()=>{
        if (backdrop) backdrop.style.display="none";
        if (sheet) sheet.style.display="none";
        // cleanup
        try { window.finishCategoryPicker = null; } catch(e){}
      };

      // UI init
      kwEl.value = defaultKeyword || "";
      mkRule.checked = false; // default off, per your preference

      const cats = categoriesMostUsedFirst();
      renderCatList(cats, "");
      searchEl.value = "";
      searchEl.oninput = ()=>renderCatList(cats, searchEl.value);
      typeBtn.onclick = ()=>{
        const typed = prompt("Type a category name:", "UNCATEGORISED");
        if (!typed) return;
        finishCategoryPicker({category: typed});
      };

      backdrop.style.display="block";
      sheet.style.display="block";
      setTimeout(()=>searchEl.focus(), 50);
    });
  }

  // Expose opener
  window.openCategoryPicker = openCategoryPickerUI;
})();

// ===== assignCategory override to use modal (PayPal/VISA logic unchanged) =====
async function assignCategory(idx){
  const txn = CURRENT_TXNS[idx];
  if (!txn) return;

  const desc = txn.description || "";
  const up = desc.toUpperCase();

  // Suggested keyword (retains existing logic)
  let suggestedKeyword = "";
  if (/\\bPAYPAL\\b/.test(up)) {
    const nxt = nextWordAfter('paypal', desc);
    suggestedKeyword = ('PAYPAL' + (nxt ? ' ' + nxt : '')).toUpperCase();
  } else {
    const visaPos = up.indexOf("VISA-");
    if (visaPos !== -1) {
      const after = desc.substring(visaPos + 5).trim();
      suggestedKeyword = (after.split(/\\s+/)[0] || "").toUpperCase();
    } else {
      suggestedKeyword = (desc.split(/\\s+/)[0] || "").toUpperCase();
    }
  }

  // Open scrollable picker (default rule OFF)
  const choice = await openCategoryPicker(suggestedKeyword);
  if (!choice || !choice.category) return;
  const category = choice.category;

  // Assign category to this transaction immediately
  txn.category = category;

  // Optionally upsert rule (whole-word matching is handled elsewhere; we don't change that logic here)
  if (choice.makeRule && choice.keyword) {
    const box = document.getElementById('rulesBox');
    const lines = String(box.value || "").split(/\\r?\\n/);
    let updated = false;
    for (let i=0;i<lines.length;i++){
      const line = (lines[i]||"").trim();
      if (!line || line.startsWith('#')) continue;
      const parts = line.split(/=>/i);
      if (parts.length >= 2){
        const k = parts[0].trim().toUpperCase();
        if (k === choice.keyword){
          lines[i] = `${choice.keyword} => ${category}`;
          updated = true;
          break;
        }
      }
    }
    if (!updated) lines.push(`${choice.keyword} => ${category}`);
    box.value = lines.join("\\n");
    try{ localStorage.setItem(LS_KEYS.RULES, box.value); }catch(e){}
  }

  if (typeof applyRulesAndRender === 'function') applyRulesAndRender({keepPage:true});
}

/* === End Modal Integration === */
