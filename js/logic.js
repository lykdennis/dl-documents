/* DL 文件小工具 — 純邏輯層（無 DOM、無網絡）。
   金額一律用「仙」整數；數量可以係小數。
   呢個 file 同時俾瀏覽器同 node tests 用（UMD）。 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.DLLogic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DOC_TYPES = {
    quotation: { prefix: 'Q', title: 'Quotation', label: '報價單' },
    invoice: { prefix: 'I', title: 'Invoice', label: '發票' },
    receipt: { prefix: 'R', title: 'Receipt', label: '收據' }
  };
  var PAYMENT_METHODS = ['cheque', 'bank_transfer', 'cash', 'fps', 'payme'];
  var PAYMENT_LABELS = {
    cheque: 'Cheque', bank_transfer: 'Bank transfer', cash: 'Cash',
    fps: 'FPS', payme: 'PayMe'
  };

  /* ---------- 金額 ---------- */
  // "$1,350" / "1350.5" / 1350.5 -> 仙整數；無效回 null
  function parseMoneyToCents(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') {
      if (!isFinite(v)) return null;
      return Math.round(v * 100);
    }
    var s = String(v).replace(/[$,\s]/g, '');
    if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return null;
    var neg = s[0] === '-';
    if (neg) s = s.slice(1);
    var parts = s.split('.');
    var cents = parseInt(parts[0], 10) * 100 +
      (parts[1] ? parseInt((parts[1] + '0').slice(0, 2), 10) : 0);
    return neg ? -cents : cents;
  }
  function centsToInput(cents) {
    if (cents == null) return '';
    var neg = cents < 0; cents = Math.abs(cents);
    var d = Math.floor(cents / 100), c = cents % 100;
    return (neg ? '-' : '') + d + (c ? '.' + String(c).padStart(2, '0') : '');
  }
  // 顯示：$12,510 / $12,510.50（有仙先顯示小數）
  function fmtMoney(cents, withDollar) {
    if (cents == null || !isFinite(cents)) return '—';
    var neg = cents < 0; cents = Math.abs(Math.round(cents));
    var d = Math.floor(cents / 100), c = cents % 100;
    var s = String(d).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    if (c) s += '.' + String(c).padStart(2, '0');
    return (neg ? '-' : '') + (withDollar === false ? '' : '$') + s;
  }
  function itemAmountCents(item) {
    var fee = item.feeCents || 0;
    var qty = Number(item.quantity) || 0;
    return Math.round(fee * qty);
  }
  function itemsTotalCents(items) {
    return (items || []).reduce(function (sum, it) { return sum + itemAmountCents(it); }, 0);
  }
  function fmtQty(q) {
    var n = Number(q);
    if (!isFinite(n)) return '';
    return String(Math.round(n * 1000) / 1000);
  }

  /* ---------- 英文金額大寫 ---------- */
  var ONES = ['Zero','One','Two','Three','Four','Five','Six','Seven','Eight','Nine',
    'Ten','Eleven','Twelve','Thirteen','Fourteen','Fifteen','Sixteen','Seventeen','Eighteen','Nineteen'];
  var TENS = ['', '', 'Twenty','Thirty','Forty','Fifty','Sixty','Seventy','Eighty','Ninety'];
  function under1000(n) {
    var parts = [];
    if (n >= 100) { parts.push(ONES[Math.floor(n / 100)] + ' Hundred'); n %= 100; }
    if (n >= 20) {
      parts.push(TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : ''));
    } else if (n > 0) parts.push(ONES[n]);
    return parts.join(' ');
  }
  function numberToWords(n) {
    n = Math.floor(Math.abs(n));
    if (n === 0) return 'Zero';
    var scales = [[1000000000, 'Billion'], [1000000, 'Million'], [1000, 'Thousand']];
    var parts = [];
    scales.forEach(function (sc) {
      if (n >= sc[0]) { parts.push(under1000(Math.floor(n / sc[0])) + ' ' + sc[1]); n %= sc[0]; }
    });
    if (n > 0) parts.push(under1000(n));
    return parts.join(' ');
  }
  // 1251000 仙 -> "Hong Kong Dollars Twelve Thousand Five Hundred Ten only"
  function amountInWords(cents) {
    var neg = cents < 0; cents = Math.abs(Math.round(cents));
    var d = Math.floor(cents / 100), c = cents % 100;
    var s = 'Hong Kong Dollars ' + numberToWords(d);
    if (c) s += ' and Cents ' + numberToWords(c);
    return (neg ? 'Minus ' : '') + s + ' only';
  }

  /* ---------- 日期 ---------- */
  var MONTHS = ['January','February','March','April','May','June','July',
    'August','September','October','November','December'];
  function fmtDateLong(iso) { // '2026-11-30' -> 'November 30, 2026'
    if (!iso) return '';
    var p = String(iso).slice(0, 10).split('-');
    if (p.length !== 3) return String(iso);
    return MONTHS[+p[1] - 1] + ' ' + (+p[2]) + ', ' + p[0];
  }
  function todayIso(now) {
    var t = now || new Date();
    return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' +
      String(t.getDate()).padStart(2, '0');
  }
  function addDaysIso(iso, days) {
    var p = String(iso).slice(0, 10).split('-');
    var t = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
    t.setUTCDate(t.getUTCDate() + days);
    return t.toISOString().slice(0, 10);
  }
  function daysBetween(aIso, bIso) { // b - a（日）
    function ms(iso) { var p = String(iso).slice(0, 10).split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
    return Math.round((ms(bIso) - ms(aIso)) / 86400000);
  }

  /* ---------- 編號 ---------- */
  function numberLabel(docType, n) {
    if (n == null) return '';
    return DOC_TYPES[docType].prefix + String(n).padStart(6, '0');
  }

  /* ---------- 預設條款 ---------- */
  function defaultClauses(settings) {
    var s = settings || {};
    return [
      { title: 'Validity', body: '- This quotation is valid for ' +
          (s.quotationValidityDays || 30) + ' days from the date of issue.' },
      { title: 'Payment Terms', body:
          '- Course fees will be settled on a monthly basis, or according to mutual agreement between both parties.\n' +
          '- Payment can be arranged via bank transfer or by cheque. Details are as follows:\n' +
          '  Payable to: ' + (s.payableTo || 'DL PRODUCTIONS') + '\n' +
          '  Bank: {{bank_name}}\n' +
          '  Account No.: {{bank_account}}' },
      { title: 'Cancellation and Rescheduling', body:
          '- If either party is unable to conduct a scheduled lesson for any reason, both parties shall mutually agree on make-up arrangements or other practical solutions.' },
      { title: 'Agreement Basis', body:
          '- This quotation, once confirmed by the school, shall serve as the basis of our service arrangement.' }
    ];
  }
  function defaultPaymentTerms(settings) {
    var s = settings || {};
    return 'Payment due within ' + (s.invoiceDueDays || 14) + ' days.\n' +
      'Payment can be arranged via bank transfer or by cheque. Details are as follows:\n' +
      '- Payable to: ' + (s.payableTo || 'DL PRODUCTIONS') + '\n' +
      '- Bank: {{bank_name}}\n' +
      '- Account No.: {{bank_account}}';
  }
  // 將 {{bank_name}} 等代碼填實；回傳 {text, missing:[...]}
  function fillTokens(text, settings) {
    var s = settings || {};
    var map = {
      bank_name: s.bankName || '', bank_account: s.bankAccount || '',
      payable_to: s.payableTo || '', company_name: s.companyName || 'DL PRODUCTIONS'
    };
    var missing = [];
    var out = String(text || '').replace(/\{\{(\w+)\}\}/g, function (m, key) {
      if (!(key in map)) { missing.push(key); return m; }
      if (!map[key]) missing.push(key);
      return map[key];
    });
    return { text: out, missing: missing };
  }
  // 檢查文字有冇未填佔位：{{...}}、空括號 ()、（銀行名）一類
  function findPlaceholders(text) {
    var s = String(text || '');
    var hits = [];
    if (/\{\{\w+\}\}/.test(s)) hits.push('未填代碼 {{…}}');
    if (/\(\s*\)/.test(s)) hits.push('空括號 ()');
    if (/[（(][^）)]*(銀行名|戶口|BR number|Owner 名|公司地址|公司電話|E-mail)[^）)]*[）)]/.test(s)) {
      hits.push('佔位文字');
    }
    return hits;
  }

  /* ---------- 狀態推導 ---------- */
  // documents: 全部文件；allocations: [{receiptId, invoiceId, amountCents}]
  function activeAllocations(documents, allocations) {
    var byId = {};
    documents.forEach(function (d) { byId[d.id] = d; });
    return (allocations || []).filter(function (a) {
      var r = byId[a.receiptId], inv = byId[a.invoiceId];
      return r && inv && r.status === 'issued' && inv.status === 'issued';
    });
  }
  function invoicePaidCents(invoiceId, documents, allocations) {
    return activeAllocations(documents, allocations)
      .filter(function (a) { return a.invoiceId === invoiceId; })
      .reduce(function (s, a) { return s + a.amountCents; }, 0);
  }
  // 回傳 {paidCents, outstandingCents, state: draft|unpaid|partial|paid|overdue|void}
  function invoiceStatus(invoice, documents, allocations, today) {
    if (invoice.status === 'draft') return { paidCents: 0, outstandingCents: invoice.totalCents || 0, state: 'draft' };
    if (invoice.status === 'void') return { paidCents: 0, outstandingCents: 0, state: 'void' };
    var paid = invoicePaidCents(invoice.id, documents, allocations);
    var outstanding = (invoice.totalCents || 0) - paid;
    var state;
    if (outstanding <= 0) state = 'paid';
    else if (invoice.dueDate && today && daysBetween(invoice.dueDate, today) > 0) state = 'overdue';
    else if (paid > 0) state = 'partial';
    else state = 'unpaid';
    return { paidCents: paid, outstandingCents: outstanding, state: state };
  }
  var INVOICE_STATE_LABELS = {
    draft: '草稿', unpaid: '未付款', partial: '部分付款',
    paid: '已付清', overdue: '逾期', void: '作廢'
  };

  // Quotation 每個 item 嘅已開/剩餘（只計已發出、未作廢 Invoice 嘅 item）
  function quotationDrawdown(quotation, documents) {
    var items = (quotation.payload && quotation.payload.items) || [];
    var invoicedQty = {}, invoicedCents = {};
    documents.forEach(function (d) {
      if (d.docType !== 'invoice' || d.status !== 'issued') return;
      ((d.payload && d.payload.items) || []).forEach(function (it) {
        if (!it.quotationItemId) return;
        invoicedQty[it.quotationItemId] = (invoicedQty[it.quotationItemId] || 0) + (Number(it.quantity) || 0);
        invoicedCents[it.quotationItemId] = (invoicedCents[it.quotationItemId] || 0) + itemAmountCents(it);
      });
    });
    return items.map(function (it) {
      var qQty = Number(it.quantity) || 0;
      var iQty = invoicedQty[it.id] || 0;
      var qCents = itemAmountCents(it);
      var iCents = invoicedCents[it.id] || 0;
      return {
        itemId: it.id, name: it.name,
        quotedQty: qQty, invoicedQty: iQty, remainingQty: qQty - iQty,
        quotedCents: qCents, invoicedCents: iCents, remainingCents: qCents - iCents,
        feeCents: it.feeCents, unit: it.unit
      };
    });
  }
  function quotationState(quotation, documents, today) {
    if (quotation.status === 'draft') return 'draft';
    if (quotation.status === 'void') return 'void';
    if (quotation.status === 'cancelled') return 'cancelled';
    var dd = quotationDrawdown(quotation, documents);
    var anyInvoiced = dd.some(function (r) { return r.invoicedQty > 0; });
    var allDone = dd.length > 0 && dd.every(function (r) { return r.remainingQty <= 0; });
    if (allDone && anyInvoiced) return 'completed';
    if (quotation.status === 'accepted') return 'accepted';
    if (quotation.validUntil && today && daysBetween(quotation.validUntil, today) > 0 && !anyInvoiced) return 'expired';
    return 'issued';
  }
  var QUOTATION_STATE_LABELS = {
    draft: '草稿', issued: '已發出', accepted: '已接受', expired: '已過期',
    cancelled: '已取消', completed: '已完成開單', void: '作廢'
  };

  /* ---------- 驗證 ---------- */
  // 回傳 {errors:[], warnings:[]}；errors 阻止發出，warnings 要確認先繼續
  function validateDocument(doc, ctx) {
    ctx = ctx || {};
    var errors = [], warnings = [];
    var p = doc.payload || {};
    if (!doc.customerId && !p.customerName) errors.push('未填顧客');
    if (!doc.docDate) errors.push('未填日期');
    var items = p.items || [];
    if (doc.docType !== 'receipt' || !(p.allocations && p.allocations.length)) {
      if (!items.length) errors.push('至少要有一個 Item');
      items.forEach(function (it, i) {
        if (!String(it.name || '').trim()) errors.push('Item ' + (i + 1) + ' 未填名稱');
        if (!(Number(it.quantity) > 0)) errors.push('Item ' + (i + 1) + ' 數量要大過 0');
        if (!(it.feeCents >= 0)) errors.push('Item ' + (i + 1) + ' 費用唔正確');
      });
    }
    var total = doc.docType === 'receipt' && p.allocations && p.allocations.length
      ? p.allocations.reduce(function (s, a) { return s + (a.amountCents || 0); }, 0)
      : itemsTotalCents(items);
    if (!(total > 0)) errors.push('總數要大過 0');

    // 條款佔位檢查（填完代碼之後）
    var texts = [];
    (p.clauses || []).forEach(function (c) { texts.push(c.title + '\n' + c.body); });
    if (p.paymentTerms) texts.push(p.paymentTerms);
    texts.forEach(function (t) {
      var filled = fillTokens(t, ctx.settings);
      if (filled.missing.length) errors.push('條款有未填資料：' + filled.missing.join(', ') + '（去設定填銀行資料）');
      findPlaceholders(filled.text).forEach(function (h) { errors.push('條款有' + h + '，發出前要填實'); });
    });

    if (doc.docType === 'receipt') {
      if (p.paymentMethod === 'cheque') {
        if (!String(p.chequeNo || '').trim()) errors.push('支票要填 Cheque No.');
        if (!String(p.chequeBank || '').trim()) errors.push('支票要填付款銀行');
      }
      var allocs = p.allocations || [];
      if (allocs.length && ctx.documents) {
        var byId = {};
        ctx.documents.forEach(function (d) { byId[d.id] = d; });
        var seen = {};
        allocs.forEach(function (a) {
          var inv = byId[a.invoiceId];
          if (!inv) { errors.push('分配嘅 Invoice 唔存在'); return; }
          if (seen[a.invoiceId]) errors.push('同一張 Invoice 重複分配');
          seen[a.invoiceId] = true;
          if (inv.customerId !== doc.customerId) errors.push('Receipt 只可以清同一客戶嘅 Invoice');
          if (inv.status !== 'issued') errors.push('Invoice ' + (inv.numberLabel || '') + ' 唔係已發出狀態');
          var st = invoiceStatus(inv, ctx.documents, ctx.allocations || [], ctx.today);
          if (a.amountCents > st.outstandingCents) {
            errors.push('分配金額大過 Invoice ' + (inv.numberLabel || '') + ' 尚欠 ' + fmtMoney(st.outstandingCents));
          }
          if (!(a.amountCents > 0)) errors.push('分配金額要大過 0');
          if (doc.docDate && inv.docDate && daysBetween(inv.docDate, doc.docDate) < 0) {
            warnings.push('Receipt 日期早過 Invoice ' + (inv.numberLabel || '') + ' 日期');
          }
        });
      }
      // 重複支票號碼（同客戶）
      if (p.paymentMethod === 'cheque' && p.chequeNo && ctx.documents) {
        var dup = ctx.documents.some(function (d) {
          return d.id !== doc.id && d.docType === 'receipt' && d.status === 'issued' &&
            d.customerId === doc.customerId && d.payload &&
            d.payload.paymentMethod === 'cheque' &&
            String(d.payload.chequeNo || '').trim() === String(p.chequeNo).trim();
        });
        if (dup) warnings.push('呢個客戶之前用過相同支票號碼');
      }
    }

    if (doc.docType === 'invoice' && ctx.documents) {
      // 超量 / 價錢不同（軟連結，只警告）
      var quotations = {};
      ctx.documents.forEach(function (d) { if (d.docType === 'quotation') quotations[d.id] = d; });
      var checked = {};
      items.forEach(function (it) {
        if (!it.quotationItemId || !doc.quotationId) return;
        var q = quotations[doc.quotationId];
        if (!q) return;
        var qItem = ((q.payload && q.payload.items) || []).filter(function (x) { return x.id === it.quotationItemId; })[0];
        if (!qItem) return;
        if (it.feeCents !== qItem.feeCents && !checked['fee' + it.id]) {
          warnings.push('「' + it.name + '」價錢同 Quotation 不同');
          checked['fee' + it.id] = true;
        }
        if (!checked[it.quotationItemId]) {
          checked[it.quotationItemId] = true;
          var dd = quotationDrawdown(q, ctx.documents.filter(function (d) { return d.id !== doc.id; }));
          var row = dd.filter(function (r) { return r.itemId === it.quotationItemId; })[0];
          var thisQty = items.filter(function (x) { return x.quotationItemId === it.quotationItemId; })
            .reduce(function (s, x) { return s + (Number(x.quantity) || 0); }, 0);
          if (row && row.invoicedQty + thisQty > row.quotedQty) {
            warnings.push('「' + qItem.name + '」累計數量超過 Quotation（報價 ' +
              fmtQty(row.quotedQty) + '，已開 ' + fmtQty(row.invoicedQty) + '，今次 ' + fmtQty(thisQty) + '）');
          }
        }
      });
    }

    // 補開舊日期：日期早過同類已發出文件嘅最新日期
    if (ctx.documents && doc.docDate) {
      var latest = null;
      ctx.documents.forEach(function (d) {
        if (d.id !== doc.id && d.docType === doc.docType && d.status !== 'draft' && d.docDate) {
          if (!latest || d.docDate > latest) latest = d.docDate;
        }
      });
      if (latest && doc.docDate < latest) {
        warnings.push('文件日期早過之前已發出嘅同類文件（補錄舊單？）編號次序會同日期唔一致');
      }
    }
    return { errors: errors, warnings: warnings, totalCents: total };
  }

  /* ---------- 客戶相似名稱 ---------- */
  function normalizeName(s) {
    return String(s || '').toLowerCase().replace(/[\s　·・.,，。()（）\-_]/g, '');
  }
  function levenshtein(a, b) {
    var m = a.length, n = b.length;
    if (!m) return n; if (!n) return m;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= n; j++) prev[j] = j;
    for (i = 1; i <= m; i++) {
      cur[0] = i;
      for (j = 1; j <= n; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1,
          prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      var t = prev; prev = cur; cur = t;
    }
    return prev[n];
  }
  function similarCustomers(name, customers, excludeId) {
    var nn = normalizeName(name);
    if (!nn) return [];
    return (customers || []).filter(function (c) {
      if (c.id === excludeId || c.archived) return false;
      var cn = normalizeName(c.name);
      if (!cn) return false;
      if (cn === nn) return true;
      if (cn.indexOf(nn) >= 0 || nn.indexOf(cn) >= 0) return true;
      var dist = levenshtein(nn, cn);
      return dist <= Math.max(1, Math.floor(Math.max(nn.length, cn.length) / 4));
    });
  }

  /* ---------- 統計 ---------- */
  // period: 'YYYY-MM' 或 'YYYY'
  function periodStats(documents, allocations, period) {
    var invoiced = 0, received = 0;
    documents.forEach(function (d) {
      if (!d.docDate || d.docDate.indexOf(period) !== 0) return;
      if (d.docType === 'invoice' && d.status === 'issued') invoiced += d.totalCents || 0;
      if (d.docType === 'receipt' && d.status === 'issued') received += d.totalCents || 0;
    });
    var outstanding = 0;
    documents.forEach(function (d) {
      if (d.docType === 'invoice' && d.status === 'issued') {
        outstanding += Math.max(0, invoiceStatus(d, documents, allocations).outstandingCents);
      }
    });
    return { invoicedCents: invoiced, receivedCents: received, outstandingCents: outstanding };
  }

  /* ---------- PDF 分頁 planner ----------
     blocks: [{id, kind, height}]，kind: item|total|clause|payment|signature|other
     最後一個 block 應該係 signature。
     規則：
       - 順序填頁，第一頁容量 firstCapacity，之後 contCapacity。
       - item 盡量唔切開（planner 以成個 block 為單位；超高 item 由 renderer 預先拆行）。
       - total 唔可以孤零零喺頁頂：如果 total 放唔入而上一頁最後係 item，
         將該 item 連 total 一齊移去下一頁（除非 item 本身已佔滿一頁）。
       - signature 唔可以孤零零一頁：如果 signature 放唔入本頁，
         將本頁最後一個 clause/payment block 連 signature 一齊移去下一頁；
         如果本頁冇 clause/payment（例如只有 item），就將最後一個 item 移過去。
       - 永遠唔縮細字體、唔壓縮 signature 高度。
     回傳 pages: [[blockId,...], ...] */
  function planPages(blocks, firstCapacity, contCapacity) {
    if (!blocks.length) return [[]];
    var pages = [];
    var page = [];
    var capacity = firstCapacity;
    var used = 0;
    function newPage() {
      pages.push(page); page = []; used = 0; capacity = contCapacity;
    }
    blocks.forEach(function (block, idx) {
      var isSignature = block.kind === 'signature';
      if (used + block.height <= capacity || page.length === 0) {
        // 放得入（或者成頁空，block 高過一頁都要放，renderer 已拆行）
        page.push(block); used += block.height;
        return;
      }
      // 放唔入
      if (block.kind === 'total' && page.length) {
        var last = page[page.length - 1];
        if (last.kind === 'item' && page.length > 1 &&
            last.height + block.height <= contCapacity) {
          page.pop(); used -= last.height;
          newPage();
          page.push(last); used += last.height;
          page.push(block); used += block.height;
          return;
        }
      }
      if (isSignature && page.length) {
        // 搵本頁最後一個 clause/payment（優先），冇就用最後一個 block
        var moveIdx = -1;
        for (var i = page.length - 1; i >= 0; i--) {
          if (page[i].kind === 'clause' || page[i].kind === 'payment') { moveIdx = i; break; }
        }
        if (moveIdx === -1) moveIdx = page.length - 1;
        var moved = page.splice(moveIdx);
        // 如果移走之後本頁變空（即係成頁得嗰啲 block），就唔好移，
        // 直接 signature 去下一頁（嗰頁本身已經有內容，唔算孤零零）。
        if (page.length === 0) {
          page = moved;
          newPage();
          page.push(block); used += block.height;
          return;
        }
        newPage();
        moved.forEach(function (b) { page.push(b); used += b.height; });
        // moved + signature 理論上應該放得入新頁；如果唔得（clause 超長），
        // 就將 moved 留喺新頁，signature 再去下一頁，但咁會變孤零零——
        // 所以呢個情況 renderer 要預先將超長 clause 拆細。呢度照放，唔切 signature。
        page.push(block); used += block.height;
        return;
      }
      newPage();
      page.push(block); used += block.height;
    });
    if (page.length) pages.push(page);
    return pages.map(function (p) { return p.map(function (b) { return b.id; }); });
  }

  return {
    DOC_TYPES: DOC_TYPES, PAYMENT_METHODS: PAYMENT_METHODS, PAYMENT_LABELS: PAYMENT_LABELS,
    parseMoneyToCents: parseMoneyToCents, centsToInput: centsToInput, fmtMoney: fmtMoney,
    itemAmountCents: itemAmountCents, itemsTotalCents: itemsTotalCents, fmtQty: fmtQty,
    numberToWords: numberToWords, amountInWords: amountInWords,
    fmtDateLong: fmtDateLong, todayIso: todayIso, addDaysIso: addDaysIso, daysBetween: daysBetween,
    numberLabel: numberLabel,
    defaultClauses: defaultClauses, defaultPaymentTerms: defaultPaymentTerms,
    fillTokens: fillTokens, findPlaceholders: findPlaceholders,
    activeAllocations: activeAllocations, invoicePaidCents: invoicePaidCents,
    invoiceStatus: invoiceStatus, INVOICE_STATE_LABELS: INVOICE_STATE_LABELS,
    quotationDrawdown: quotationDrawdown, quotationState: quotationState,
    QUOTATION_STATE_LABELS: QUOTATION_STATE_LABELS,
    validateDocument: validateDocument,
    similarCustomers: similarCustomers, periodStats: periodStats,
    planPages: planPages
  };
});
