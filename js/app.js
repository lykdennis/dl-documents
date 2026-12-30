/* DL 文件小工具 — UI 主程式 */
(function () {
  'use strict';
  var L = window.DLLogic;
  var Data = window.DLData;
  var store = Data.store;
  var VERSION = 'v1.1.5';
  var state = null;
  var view = { name: 'dashboard', params: {} };
  var editing = null;          // 正在編輯嘅草稿（clone）
  var editingExpected = null;  // 樂觀鎖：載入時嘅 updatedAt
  var autosaveTimer = null;
  var imageUrlCache = {};
  var listFilters = { type: 'all', status: 'all', query: '', from: '', to: '' };

  var appEl = document.getElementById('app');
  document.getElementById('version').textContent = VERSION;
  if (Data.DEMO) {
    document.getElementById('mode-badge').style.display = 'inline-block';
    document.getElementById('mode-badge').textContent = 'DEMO';
    document.getElementById('demo-banner').style.display = 'block';
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function today() { return L.todayIso(); }
  function toast(msg) {
    var t = document.createElement('div');
    t.className = 'toast'; t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 3400);
  }
  function modal(html) {
    var layer = document.createElement('div');
    layer.className = 'modal-layer';
    layer.innerHTML = '<div class="modal">' + html + '</div>';
    document.body.appendChild(layer);
    layer.addEventListener('click', function (e) { if (e.target === layer) layer.remove(); });
    return layer;
  }
  function confirmDialog(title, bodyHtml, confirmLabel) {
    return new Promise(function (resolve) {
      var layer = modal('<h3>' + esc(title) + '</h3><div>' + bodyHtml + '</div>' +
        '<div class="btnrow"><button class="secondary" data-act="cancel">取消</button>' +
        '<button data-act="ok">' + esc(confirmLabel || '確認') + '</button></div>');
      layer.querySelector('[data-act="cancel"]').onclick = function () { layer.remove(); resolve(false); };
      layer.querySelector('[data-act="ok"]').onclick = function () { layer.remove(); resolve(true); };
    });
  }
  function autoGrow(textarea) {
    textarea.style.height = 'auto';
    textarea.style.height = Math.max(44, textarea.scrollHeight + 2) + 'px';
  }
  function bindAutoGrow(scope) {
    scope.querySelectorAll('textarea').forEach(function (t) {
      autoGrow(t);
      t.addEventListener('input', function () { autoGrow(t); });
    });
  }
  function customerById(id) { return state.customers.find(function (c) { return c.id === id; }); }
  function docById(id) { return state.documents.find(function (d) { return d.id === id; }); }
  function docDisplayStatus(doc) {
    if (doc.docType === 'invoice') {
      return L.INVOICE_STATE_LABELS[L.invoiceStatus(doc, state.documents, state.allocations, today()).state];
    }
    if (doc.docType === 'quotation') {
      return L.QUOTATION_STATE_LABELS[L.quotationState(doc, state.documents, today())];
    }
    return { draft: '草稿', issued: '已發出', void: '作廢' }[doc.status] || doc.status;
  }
  function statusBadge(doc) {
    var label = docDisplayStatus(doc);
    var cls = 'badge';
    if (['已付清', '已接受', '已完成開單', '已發出'].indexOf(label) >= 0) cls += ' ok';
    if (['逾期', '作廢', '已取消'].indexOf(label) >= 0) cls += ' due';
    if (['部分付款', '未付款', '已過期'].indexOf(label) >= 0) cls += ' warn';
    if (label === '草稿') cls += ' info';
    return '<span class="' + cls + '">' + esc(label) + '</span>';
  }
  function docTitle(doc) {
    return (doc.numberLabel || '草稿') + ' · ' + L.DOC_TYPES[doc.docType].label;
  }
  function go(name, params) {
    view = { name: name, params: params || {} };
    render();
    window.scrollTo(0, 0);
  }
  function tabbarHtml(active) {
    var tabs = [
      ['dashboard', '主頁'], ['documents', '文件'], ['customers', '客戶'],
      ['catalog', '常用項目'], ['stats', '統計'], ['settings', '設定']
    ];
    return '<nav id="tabbar" class="no-print">' + tabs.map(function (t) {
      return '<button data-tab="' + t[0] + '"' + (active === t[0] ? ' class="on"' : '') +
        '>' + t[1] + '</button>';
    }).join('') + '</nav>';
  }
  function bindTabbar() {
    document.querySelectorAll('[data-tab]').forEach(function (b) {
      b.onclick = function () { go(b.dataset.tab); };
    });
  }
  function docCard(doc) {
    var cust = customerById(doc.customerId);
    var extra = '';
    if (doc.docType === 'invoice' && doc.status === 'issued') {
      var st = L.invoiceStatus(doc, state.documents, state.allocations, today());
      if (st.outstandingCents > 0) extra = ' · 尚欠 ' + L.fmtMoney(st.outstandingCents);
    }
    return '<div class="card clickable" data-doc="' + doc.id + '">' +
      '<div class="row"><div><div class="name">' + esc(docTitle(doc)) + ' ' + statusBadge(doc) +
      '</div><div class="sub">' + esc(cust ? cust.name : (doc.payload.customerName || '')) +
      ' · ' + esc(doc.docDate || '') + esc(extra) + '</div></div>' +
      '<div class="amount">' + L.fmtMoney(doc.totalCents) + '</div></div></div>';
  }
  function bindDocCards(scope) {
    scope.querySelectorAll('[data-doc]').forEach(function (el) {
      el.onclick = function () { openDocument(el.dataset.doc); };
    });
  }
  function openDocument(id) {
    var doc = docById(id);
    if (!doc) return;
    if (doc.status === 'draft') startEdit(clone(doc));
    else go('detail', { id: id });
  }

  /* ================= 主頁 ================= */
  function renderDashboard() {
    var docs = state.documents.slice().sort(function (a, b) {
      return (b.updatedAt || '').localeCompare(a.updatedAt || '');
    });
    var drafts = docs.filter(function (d) { return d.status === 'draft'; });
    var overdue = [], dueSoon = [];
    state.documents.forEach(function (d) {
      if (d.docType !== 'invoice' || d.status !== 'issued') return;
      var st = L.invoiceStatus(d, state.documents, state.allocations, today());
      if (st.state === 'overdue') overdue.push(d);
      else if (st.outstandingCents > 0 && d.dueDate &&
               L.daysBetween(today(), d.dueDate) >= 0 && L.daysBetween(today(), d.dueDate) <= 7) {
        dueSoon.push(d);
      }
    });
    var outstandingTotal = state.documents
      .filter(function (d) { return d.docType === 'invoice' && d.status === 'issued'; })
      .reduce(function (s, d) {
        return s + Math.max(0, L.invoiceStatus(d, state.documents, state.allocations, today()).outstandingCents);
      }, 0);
    var html = '<div class="card"><div class="row"><div><div class="sub">未收總額</div>' +
      '<div class="name" style="font-size:24px">' + L.fmtMoney(outstandingTotal) + '</div></div>' +
      '<div class="sub">逾期 ' + overdue.length + ' 張<br>7 日內到期 ' + dueSoon.length + ' 張</div></div>' +
      '<div class="btnrow">' +
      '<button data-new="quotation">＋ 新報價單</button>' +
      '<button data-new="invoice">＋ 新發票</button>' +
      '<button data-new="receipt">＋ 新收據</button></div></div>';
    if (overdue.length) {
      html += '<h2>逾期未付</h2>' + overdue.map(docCard).join('');
    }
    if (dueSoon.length) {
      html += '<h2>就快到期（7 日內）</h2>' + dueSoon.map(docCard).join('');
    }
    if (drafts.length) html += '<h2>草稿</h2>' + drafts.map(docCard).join('');
    html += '<h2>最近文件</h2>' +
      (docs.length ? docs.slice(0, 12).map(docCard).join('')
                   : '<div class="card empty">未有文件，㩒上面開第一張。</div>');
    html += '<div class="footer-note">DL 文件小工具 ' + VERSION +
      (Data.DEMO ? ' · DEMO 模式（假資料）' : '') + '</div>';
    appEl.innerHTML = html + tabbarHtml('dashboard');
    bindTabbar(); bindDocCards(appEl);
    appEl.querySelectorAll('[data-new]').forEach(function (b) {
      b.onclick = function () { startNew(b.dataset.new); };
    });
  }

  /* ================= 文件列表 ================= */
  function renderDocuments() {
    var f = listFilters;
    var docs = state.documents.filter(function (d) {
      if (f.type !== 'all' && d.docType !== f.type) return false;
      if (f.status !== 'all') {
        var label = docDisplayStatus(d);
        if (f.status === 'draft' && d.status !== 'draft') return false;
        if (f.status === 'issued' && d.status === 'draft') return false;
        if (f.status === 'overdue' && label !== '逾期') return false;
        if (f.status === 'unpaid' && ['未付款', '部分付款', '逾期'].indexOf(label) < 0) return false;
        if (f.status === 'void' && d.status !== 'void') return false;
      }
      if (f.from && (d.docDate || '') < f.from) return false;
      if (f.to && (d.docDate || '') > f.to) return false;
      if (f.query) {
        var cust = customerById(d.customerId);
        var hay = ((d.numberLabel || '') + ' ' + (cust ? cust.name : '') + ' ' +
          (d.payload.customerName || '') + ' ' +
          ((d.payload.items || []).map(function (i) { return i.name; }).join(' '))).toLowerCase();
        if (hay.indexOf(f.query.toLowerCase()) < 0) return false;
      }
      return true;
    }).sort(function (a, b) {
      return (b.docDate || '').localeCompare(a.docDate || '') ||
             (b.number || 0) - (a.number || 0);
    });
    function opt(v, label, cur) {
      return '<option value="' + v + '"' + (cur === v ? ' selected' : '') + '>' + label + '</option>';
    }
    appEl.innerHTML =
      '<div class="card"><label>搜尋（編號／客戶／Item）</label>' +
      '<input id="f-query" value="' + esc(f.query) + '" placeholder="例如 Q000001">' +
      '<div class="filters"><div><label>類型</label><select id="f-type">' +
      opt('all', '全部', f.type) + opt('quotation', '報價單', f.type) +
      opt('invoice', '發票', f.type) + opt('receipt', '收據', f.type) + '</select></div>' +
      '<div><label>狀態</label><select id="f-status">' +
      opt('all', '全部', f.status) + opt('draft', '草稿', f.status) +
      opt('issued', '已發出', f.status) + opt('unpaid', '未付清', f.status) +
      opt('overdue', '逾期', f.status) + opt('void', '作廢', f.status) + '</select></div>' +
      '<div><label>由</label><input type="date" id="f-from" value="' + esc(f.from) + '"></div>' +
      '<div><label>至</label><input type="date" id="f-to" value="' + esc(f.to) + '"></div></div>' +
      '<div class="btnrow"><button data-new="quotation">＋ 報價單</button>' +
      '<button data-new="invoice">＋ 發票</button><button data-new="receipt">＋ 收據</button></div></div>' +
      '<h2>文件（' + docs.length + '）</h2>' +
      (docs.length ? docs.map(docCard).join('') : '<div class="card empty">冇符合嘅文件。</div>') +
      tabbarHtml('documents');
    bindTabbar(); bindDocCards(appEl);
    appEl.querySelectorAll('[data-new]').forEach(function (b) {
      b.onclick = function () { startNew(b.dataset.new); };
    });
    ['query', 'type', 'status', 'from', 'to'].forEach(function (key) {
      var el = document.getElementById('f-' + key);
      el.addEventListener(key === 'query' ? 'input' : 'change', function () {
        listFilters[key] = el.value;
        var pos = el.selectionStart;
        renderDocuments();
        var next = document.getElementById('f-' + key);
        if (next && key === 'query') { next.focus(); next.setSelectionRange(pos, pos); }
      });
    });
  }

  /* ================= 文件詳情 ================= */
  function resolveCompanyImages(company) {
    var jobs = [];
    [['logoPath', 'logoUrl'], ['signaturePath', 'signatureUrl'], ['stampPath', 'stampUrl']]
      .forEach(function (pair) {
        if (company[pair[1]]) return;
        var path = company[pair[0]];
        if (!path) return;
        if (imageUrlCache[path]) { company[pair[1]] = imageUrlCache[path]; return; }
        jobs.push(store.resolveImageUrl(path).then(function (url) {
          if (url) { imageUrlCache[path] = url; company[pair[1]] = url; }
        }));
      });
    return Promise.all(jobs).then(function () { return company; });
  }

  function buildPdfView(doc) {
    var src = doc.snapshot || doc.payload || {};
    var company = clone(src.company || state.settings);
    if (!src.company) {
      company.logoUrl = state.settings.logoDataUrl || null;
      company.signatureUrl = state.settings.signatureDataUrl || null;
      company.stampUrl = state.settings.stampDataUrl || null;
    }
    var allocations = [];
    var receiptSummary = null;
    var outstandingAfter = null;
    var corresponding = '';
    if (doc.docType === 'receipt') {
      var allocs = (src.allocations || []);
      var detailed = allocs.map(function (a) {
        var inv = docById(a.invoiceId);
        var paidByOthers = L.activeAllocations(state.documents, state.allocations)
          .filter(function (x) { return x.invoiceId === a.invoiceId && x.receiptId !== doc.id; })
          .reduce(function (s, x) { return s + x.amountCents; }, 0);
        // 草稿預覽：分配未入 allocations 表，用 payload 計
        var invTotal = inv ? inv.totalCents : 0;
        return {
          invoiceId: a.invoiceId,
          numberLabel: inv ? inv.numberLabel : '',
          docDate: inv ? inv.docDate : '',
          totalCents: invTotal,
          amountCents: a.amountCents,
          previouslyPaidCents: paidByOthers,
          outstandingAfterCents: invTotal - paidByOthers - a.amountCents
        };
      });
      allocations = detailed;
      corresponding = detailed.map(function (a) { return a.numberLabel; }).join(', ');
      if (detailed.length === 1) {
        receiptSummary = {
          invoiceTotalCents: detailed[0].totalCents,
          previouslyPaidCents: detailed[0].previouslyPaidCents,
          receivedCents: detailed[0].amountCents,
          outstandingCents: detailed[0].outstandingAfterCents
        };
      }
      if (detailed.length) {
        outstandingAfter = detailed.reduce(function (s, a) {
          return s + Math.max(0, a.outstandingAfterCents);
        }, 0);
      }
    }
    var quotationDoc = doc.quotationId ? docById(doc.quotationId) : null;
    return {
      docType: doc.docType, status: doc.status,
      numberLabel: doc.numberLabel, docDate: doc.docDate,
      dueDate: doc.dueDate, validUntil: doc.validUntil,
      customerName: src.customerName || '',
      contactName: src.contactName || '',
      customerAddress: src.customerAddress || '',
      items: clone(src.items || []),
      clauses: (src.clauses || []).map(function (c) {
        return { title: c.title, body: L.fillTokens(c.body, company).text };
      }),
      paymentTerms: src.paymentTerms ? L.fillTokens(src.paymentTerms, company).text : '',
      allocations: allocations, receiptSummary: receiptSummary,
      outstandingAfterCents: outstandingAfter,
      correspondingLabel: corresponding,
      paymentMethod: src.paymentMethod, chequeNo: src.chequeNo,
      chequeBank: src.chequeBank, referenceNo: src.referenceNo,
      printQuotationNumber: !!src.printQuotationNumber,
      quotationNumberLabel: quotationDoc ? quotationDoc.numberLabel : '',
      totalCents: doc.status === 'draft'
        ? L.validateDocument(doc, { settings: state.settings }).totalCents
        : doc.totalCents,
      company: company
    };
  }

  function renderDetail() {
    var doc = docById(view.params.id);
    if (!doc) { go('dashboard'); return; }
    var cust = customerById(doc.customerId);
    var html = '<div class="card"><div class="row"><div><div class="name">' +
      esc(docTitle(doc)) + ' ' + statusBadge(doc) + '</div>' +
      '<div class="sub">' + esc(cust ? cust.name : doc.payload.customerName || '') +
      ' · ' + esc(L.fmtDateLong(doc.docDate)) +
      (doc.dueDate ? ' · 到期 ' + esc(doc.dueDate) : '') +
      (doc.validUntil ? ' · 有效至 ' + esc(doc.validUntil) : '') + '</div></div>' +
      '<div class="amount">' + L.fmtMoney(doc.totalCents) + '</div></div>';

    if (doc.docType === 'invoice' && doc.status === 'issued') {
      var st = L.invoiceStatus(doc, state.documents, state.allocations, today());
      html += '<div class="sub">已收 ' + L.fmtMoney(st.paidCents) +
        ' · 尚欠 ' + L.fmtMoney(st.outstandingCents) + '</div>';
    }
    if (doc.docType === 'receipt' && doc.payload.paymentMethod === 'cheque' &&
        doc.status === 'issued') {
      var chequeLabels = { pending: '待兌現', cleared: '已兌現', bounced: '彈票' };
      html += '<div class="sub">支票狀態：' + esc(chequeLabels[doc.chequeStatus] || '待兌現') + '</div>' +
        '<div class="btnrow">' +
        '<button class="secondary small" data-cheque="cleared">標記已兌現</button>' +
        '<button class="secondary small" data-cheque="bounced">標記彈票</button>' +
        '<button class="secondary small" data-cheque="pending">待兌現</button></div>';
    }
    html += '<div class="btnrow no-print">' +
      '<button id="btn-print">列印 / 儲存 PDF</button>' +
      '<button class="secondary" id="btn-copy">複製成新草稿</button></div>';

    if (doc.docType === 'quotation' && doc.status !== 'void') {
      html += '<div class="btnrow no-print">' +
        '<button id="btn-monthly">開本月 Invoice</button>' +
        (doc.status === 'issued' ? '<button class="secondary" id="btn-accept">標記已接受</button>' : '') +
        (doc.status === 'accepted' ? '<button class="secondary" id="btn-unaccept">取消已接受</button>' : '') +
        '<button class="secondary" id="btn-revise">開新版 Quotation</button>' +
        '<button class="danger" id="btn-cancel-q">取消 Quotation</button></div>';
    }
    if (doc.docType === 'invoice' && doc.status === 'issued') {
      var st2 = L.invoiceStatus(doc, state.documents, state.allocations, today());
      if (st2.outstandingCents > 0) {
        html += '<div class="btnrow no-print"><button id="btn-receipt">開 Receipt 收款</button></div>';
      }
    }
    if ((doc.docType === 'invoice' || doc.docType === 'receipt') && doc.status === 'issued') {
      html += '<div class="btnrow no-print"><button class="danger" id="btn-void">作廢</button></div>';
    }
    if (doc.status === 'void') {
      html += '<div class="sub">作廢時間：' + esc((doc.voidedAt || '').slice(0, 19).replace('T', ' ')) +
        (doc.voidReason ? ' · 原因：' + esc(doc.voidReason) : '') + '</div>';
    }
    html += '</div>';

    if (doc.docType === 'quotation') {
      var dd = L.quotationDrawdown(doc, state.documents);
      html += '<div class="card"><h3>已開 / 剩餘</h3><table class="plain">' +
        '<tr><th>Item</th><th>報價</th><th>已開</th><th>剩餘</th><th>未開金額</th></tr>' +
        dd.map(function (r) {
          return '<tr><td>' + esc(r.name) + '</td><td>' + L.fmtQty(r.quotedQty) +
            '</td><td>' + L.fmtQty(r.invoicedQty) + '</td><td>' + L.fmtQty(r.remainingQty) +
            '</td><td>' + L.fmtMoney(r.remainingCents) + '</td></tr>';
        }).join('') + '</table>';
      var linked = state.documents.filter(function (d) { return d.quotationId === doc.id; });
      if (linked.length) {
        html += '<h3 style="margin-top:14px">由呢張 Quotation 開出嘅 Invoice</h3>' +
          linked.map(docCard).join('');
      }
      html += '</div>';
    }
    if (doc.docType === 'invoice') {
      var receipts = L.activeAllocations(state.documents, state.allocations)
        .filter(function (a) { return a.invoiceId === doc.id; })
        .map(function (a) { return docById(a.receiptId); }).filter(Boolean);
      if (receipts.length) {
        html += '<div class="card"><h3>收款紀錄</h3>' + receipts.map(docCard).join('') + '</div>';
      }
    }

    var atts = state.attachments.filter(function (a) { return a.documentId === doc.id; });
    html += '<div class="card no-print"><h3>私人附件（唔印喺 PDF）</h3>' +
      (atts.length ? atts.map(function (a) {
        return '<div class="row" style="padding:6px 0"><div>' + esc(a.fileName) +
          '<div class="sub">' + Math.round((a.sizeBytes || 0) / 1024) + ' KB</div></div>' +
          '<div><button class="secondary small" data-att-open="' + a.id + '">開啟</button> ' +
          '<button class="danger small" data-att-del="' + a.id + '">刪除</button></div></div>';
      }).join('') : '<div class="sub">未有附件（例如已簽 Quotation、支票相、入數紙）。</div>') +
      '<label style="display:block;margin-top:10px">上載附件<input type="file" id="att-file"></label></div>';

    var audit = state.audit.filter(function (a) { return a.documentId === doc.id; });
    html += '<div class="card no-print"><h3>紀錄</h3><div class="sub">' +
      '建立：' + esc((doc.createdAt || '').slice(0, 19).replace('T', ' ')) + '<br>' +
      (doc.issuedAt ? '發出：' + esc(doc.issuedAt.slice(0, 19).replace('T', ' ')) + '<br>' : '') +
      audit.map(function (a) {
        return esc(a.action) + ' · ' + esc((a.createdAt || '').slice(0, 19).replace('T', ' '));
      }).join('<br>') + '</div>' +
      (doc.internalNotes ? '<div style="margin-top:8px"><label>內部備註（唔印）</label><div>' +
        esc(doc.internalNotes) + '</div></div>' : '') + '</div>';

    html += '<h2 class="no-print">PDF 預覽</h2><div id="pdf-preview"></div>' + tabbarHtml('documents');
    appEl.innerHTML = html;
    bindTabbar(); bindDocCards(appEl);

    var pdfView = buildPdfView(doc);
    resolveCompanyImages(pdfView.company).then(function () {
      var el = document.getElementById('pdf-preview');
      if (el) window.DLPdf.render(el, pdfView);
    });
    document.getElementById('btn-print').onclick = function () {
      document.title = 'DL_' + (doc.numberLabel || 'DRAFT');
      window.print();
      setTimeout(function () { document.title = 'DL 文件小工具'; }, 500);
    };
    document.getElementById('btn-copy').onclick = function () {
      var copy = clone(doc);
      copy.id = Data.uuid(); copy.status = 'draft'; copy.number = null;
      copy.numberLabel = null; copy.snapshot = null; copy.issueKey = Data.uuid();
      copy.issuedAt = null; copy.voidedAt = null; copy.voidReason = null;
      copy.chequeStatus = null; copy.docDate = today();
      copy.createdAt = new Date().toISOString(); copy.updatedAt = copy.createdAt;
      if (copy.docType === 'invoice') {
        copy.dueDate = L.addDaysIso(today(), state.settings.invoiceDueDays);
      }
      if (copy.docType === 'quotation') {
        copy.validUntil = L.addDaysIso(today(), state.settings.quotationValidityDays);
      }
      (copy.payload.items || []).forEach(function (it) { it.id = Data.uuid(); });
      startEdit(copy);
    };
    var monthly = document.getElementById('btn-monthly');
    if (monthly) monthly.onclick = function () { startMonthlyInvoice(doc); };
    var revise = document.getElementById('btn-revise');
    if (revise) revise.onclick = function () {
      document.getElementById('btn-copy').click();
      toast('已複製成新版草稿，改完發出後記得取消舊版');
    };
    var accept = document.getElementById('btn-accept');
    if (accept) accept.onclick = function () { changeQuotationStatus(doc, 'accepted'); };
    var unaccept = document.getElementById('btn-unaccept');
    if (unaccept) unaccept.onclick = function () { changeQuotationStatus(doc, 'issued'); };
    var cancelQ = document.getElementById('btn-cancel-q');
    if (cancelQ) cancelQ.onclick = function () {
      confirmDialog('取消 Quotation', '取消後唔可以再由佢開 Invoice，確定？', '取消 Quotation')
        .then(function (ok) { if (ok) changeQuotationStatus(doc, 'cancelled'); });
    };
    var receiptBtn = document.getElementById('btn-receipt');
    if (receiptBtn) receiptBtn.onclick = function () { startReceiptForInvoice(doc); };
    var voidBtn = document.getElementById('btn-void');
    if (voidBtn) voidBtn.onclick = function () {
      var layer = modal('<h3>作廢 ' + esc(doc.numberLabel) + '</h3>' +
        '<p>編號會保留、唔會重用。' +
        (doc.docType === 'receipt' ? '相關 Invoice 尚欠會自動還原。' : '') + '</p>' +
        '<label>原因（可留空）</label><input id="void-reason">' +
        '<div class="btnrow"><button class="secondary" data-act="cancel">取消</button>' +
        '<button class="danger" data-act="ok">確認作廢</button></div>');
      layer.querySelector('[data-act="cancel"]').onclick = function () { layer.remove(); };
      layer.querySelector('[data-act="ok"]').onclick = function () {
        var reason = layer.querySelector('#void-reason').value;
        layer.remove();
        store.voidDocument(doc.id, reason).then(function () {
          return reloadState();
        }).then(function () { toast('已作廢'); render(); })
          .catch(function (e) { toast(e.message); });
      };
    };
    appEl.querySelectorAll('[data-cheque]').forEach(function (b) {
      b.onclick = function () {
        store.setChequeStatus(doc.id, b.dataset.cheque)
          .then(reloadState).then(render)
          .catch(function (e) { toast(e.message); });
      };
    });
    var attFile = document.getElementById('att-file');
    attFile.onchange = function () {
      if (!attFile.files[0]) return;
      store.uploadAttachment(doc.id, attFile.files[0])
        .then(function () { toast('附件已上載'); render(); })
        .catch(function (e) { toast(e.message); });
    };
    appEl.querySelectorAll('[data-att-open]').forEach(function (b) {
      b.onclick = function () {
        var att = state.attachments.find(function (a) { return a.id === b.dataset.attOpen; });
        store.attachmentUrl(att).then(function (url) {
          if (url) window.open(url, '_blank'); else toast('開唔到附件');
        });
      };
    });
    appEl.querySelectorAll('[data-att-del]').forEach(function (b) {
      b.onclick = function () {
        var att = state.attachments.find(function (a) { return a.id === b.dataset.attDel; });
        confirmDialog('刪除附件', '確定刪除「' + esc(att.fileName) + '」？', '刪除')
          .then(function (ok) {
            if (!ok) return;
            store.deleteAttachment(att).then(render).catch(function (e) { toast(e.message); });
          });
      };
    });
  }
  function changeQuotationStatus(doc, status) {
    store.setQuotationStatus(doc.id, status)
      .then(reloadState).then(render)
      .catch(function (e) { toast(e.message); });
  }
  function reloadState() {
    return store.load().then(function (s) { state = s; return s; });
  }

  /* ================= 編輯器 ================= */
  function blankItem() {
    return { id: Data.uuid(), name: '', remarks: '', feeCents: 0, unit: '每堂',
             quantity: 1, quotationItemId: null, catalogItemId: null };
  }
  function startNew(docType, preset) {
    var doc = {
      id: Data.uuid(), docType: docType, status: 'draft', number: null,
      numberLabel: null, docDate: today(), dueDate: null, validUntil: null,
      customerId: null, quotationId: null, totalCents: 0, internalNotes: '',
      issueKey: Data.uuid(), chequeStatus: null, issuedAt: null,
      voidedAt: null, voidReason: null,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      payload: { customerName: '', contactName: '', customerAddress: '', items: [blankItem()] },
      snapshot: null
    };
    if (docType === 'quotation') {
      doc.validUntil = L.addDaysIso(today(), state.settings.quotationValidityDays);
      doc.payload.clauses = L.defaultClauses(state.settings);
    }
    if (docType === 'invoice') {
      doc.dueDate = L.addDaysIso(today(), state.settings.invoiceDueDays);
      doc.payload.paymentTerms = state.settings.paymentTerms || L.defaultPaymentTerms(state.settings);
      doc.payload.printQuotationNumber = false;
    }
    if (docType === 'receipt') {
      doc.payload.items = [];
      doc.payload.allocations = [];
      doc.payload.paymentMethod = 'bank_transfer';
      doc.payload.chequeNo = ''; doc.payload.chequeBank = ''; doc.payload.referenceNo = '';
    }
    if (preset) preset(doc);
    startEdit(doc);
  }
  function applyCustomer(doc, customer) {
    doc.customerId = customer ? customer.id : null;
    if (!customer) return;
    doc.payload.customerName = customer.name;
    doc.payload.contactName = customer.contactName || '';
    doc.payload.customerAddress = customer.address || '';
    if (doc.docType === 'quotation' && customer.defaultClauses && customer.defaultClauses.length) {
      doc.payload.clauses = clone(customer.defaultClauses);
    }
    if (doc.docType === 'invoice' && customer.defaultDueDays != null && doc.docDate) {
      doc.dueDate = L.addDaysIso(doc.docDate, customer.defaultDueDays);
    }
    if (doc.docType === 'receipt' && customer.defaultPaymentMethod) {
      doc.payload.paymentMethod = customer.defaultPaymentMethod;
    }
  }
  function startMonthlyInvoice(quotation) {
    var dd = L.quotationDrawdown(quotation, state.documents);
    startNew('invoice', function (doc) {
      doc.quotationId = quotation.id;
      var cust = customerById(quotation.customerId);
      if (cust) applyCustomer(doc, cust);
      else {
        doc.customerId = quotation.customerId;
        doc.payload.customerName = quotation.payload.customerName || '';
        doc.payload.contactName = quotation.payload.contactName || '';
        doc.payload.customerAddress = quotation.payload.customerAddress || '';
      }
      doc.payload.items = (quotation.payload.items || []).map(function (it) {
        var row = dd.find(function (r) { return r.itemId === it.id; });
        return {
          id: Data.uuid(), name: it.name, remarks: it.remarks || '',
          feeCents: it.feeCents, unit: it.unit || '每堂',
          quantity: row ? Math.max(0, Math.min(row.remainingQty, 1)) : 1,
          quotationItemId: it.id, catalogItemId: it.catalogItemId || null
        };
      });
      toast('已帶入 Quotation 項目，填今個月數量就得（數量 0 嘅行發出前會提示，唔要就刪走）');
    });
  }
  function startReceiptForInvoice(invoice) {
    var st = L.invoiceStatus(invoice, state.documents, state.allocations, today());
    startNew('receipt', function (doc) {
      var cust = customerById(invoice.customerId);
      if (cust) applyCustomer(doc, cust);
      doc.customerId = invoice.customerId;
      var src = invoice.snapshot || invoice.payload || {};
      doc.payload.customerName = src.customerName || doc.payload.customerName || '';
      doc.payload.contactName = src.contactName || doc.payload.contactName || '';
      doc.payload.customerAddress = src.customerAddress || doc.payload.customerAddress || '';
      doc.payload.allocations = [{ invoiceId: invoice.id, amountCents: st.outstandingCents }];
      doc.payload.items = clone((invoice.snapshot || invoice.payload).items || []);
    });
  }
  function startEdit(doc) {
    editing = doc;
    editingExpected = doc.updatedAt;
    go('editor');
  }
  function scheduleAutosave() {
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(function () { saveEditing(true); }, 900);
  }
  function saveEditing(silent) {
    if (!editing) return Promise.resolve();
    syncEditorFromDom();
    editing.totalCents = L.validateDocument(editing, { settings: state.settings }).totalCents;
    return store.saveDraft(editing, editingExpected).then(function (saved) {
      editing.updatedAt = saved.updatedAt;
      editingExpected = saved.updatedAt;
      var el = document.getElementById('autosave-state');
      if (el) el.textContent = '草稿已自動儲存 ' + new Date().toLocaleTimeString('zh-HK');
      if (!silent) toast('草稿已儲存');
    }).catch(function (e) {
      if (e.code === 'CONFLICT') {
        confirmDialog('草稿衝突',
          '呢份草稿已被另一部裝置修改。重新載入會放棄今次未儲存嘅改動。', '重新載入')
          .then(function (ok) {
            if (ok) reloadState().then(function () {
              var fresh = docById(editing.id);
              if (fresh) startEdit(clone(fresh)); else go('documents');
            });
          });
      } else if (!silent) toast(e.message);
    });
  }

  function customerOptions(selectedId) {
    return '<option value="">— 揀客戶 —</option>' + state.customers
      .filter(function (c) { return !c.archived || c.id === selectedId; })
      .map(function (c) {
        return '<option value="' + c.id + '"' + (c.id === selectedId ? ' selected' : '') +
          '>' + esc(c.name) + (c.archived ? '（已封存）' : '') + '</option>';
      }).join('');
  }
  function catalogOptions() {
    return '<option value="">— 常用項目 —</option>' + state.catalogItems
      .filter(function (c) { return !c.archived; })
      .map(function (c) { return '<option value="' + c.id + '">' + esc(c.name) + '</option>'; })
      .join('');
  }
  function quotationItemOptions(doc, selected) {
    if (!doc.quotationId) return '<option value="">（先揀 Quotation）</option>';
    var q = docById(doc.quotationId);
    if (!q) return '<option value="">（Quotation 唔存在）</option>';
    return '<option value="">不對應 Quotation Item</option>' +
      (q.payload.items || []).map(function (it) {
        return '<option value="' + it.id + '"' + (it.id === selected ? ' selected' : '') +
          '>' + esc(it.name) + '</option>';
      }).join('');
  }

  function renderEditor() {
    var doc = editing;
    if (!doc) { go('dashboard'); return; }
    var p = doc.payload;
    var html = '<div class="card"><div class="row"><h3 style="margin:0">' +
      (doc.numberLabel ? esc(doc.numberLabel) : '新' + L.DOC_TYPES[doc.docType].label + '（草稿）') +
      '</h3><span class="sub" id="autosave-state"></span></div>' +
      '<label>客戶</label><select id="ed-customer">' + customerOptions(doc.customerId) + '</select>' +
      '<div class="grid2"><div><label>顧客名稱（印喺文件）</label>' +
      '<input id="ed-customer-name" value="' + esc(p.customerName) + '"></div>' +
      '<div><label>聯絡人</label><input id="ed-contact" value="' + esc(p.contactName) + '"></div></div>' +
      '<label>顧客地址 / 聯絡資料（可多行）</label>' +
      '<textarea id="ed-address">' + esc(p.customerAddress) + '</textarea>' +
      '<div class="grid3"><div><label>日期</label><input type="date" id="ed-date" value="' +
      esc(doc.docDate || '') + '"></div>';
    if (doc.docType === 'invoice') {
      html += '<div><label>到期日</label><input type="date" id="ed-due" value="' +
        esc(doc.dueDate || '') + '"></div>';
    }
    if (doc.docType === 'quotation') {
      html += '<div><label>有效至</label><input type="date" id="ed-valid" value="' +
        esc(doc.validUntil || '') + '"></div>';
    }
    html += '</div>';

    if (doc.docType === 'invoice') {
      var quotations = state.documents.filter(function (d) {
        return d.docType === 'quotation' && d.status !== 'draft' && d.status !== 'cancelled' &&
          (!doc.customerId || d.customerId === doc.customerId);
      });
      html += '<label>連結 Quotation（可選，軟連結追蹤剩餘堂數）</label>' +
        '<select id="ed-quotation"><option value="">不連結</option>' +
        quotations.map(function (q) {
          return '<option value="' + q.id + '"' + (q.id === doc.quotationId ? ' selected' : '') +
            '>' + esc(q.numberLabel) + ' · ' + esc(q.docDate) + ' · ' +
            esc(docDisplayStatus(q)) + '</option>';
        }).join('') + '</select>' +
        '<label class="checkrow" style="border:0"><input type="checkbox" id="ed-print-qno"' +
        (p.printQuotationNumber ? ' checked' : '') +
        '><span class="grow">喺 Invoice 印 Quotation 編號（預設唔印）</span></label>';
    }
    html += '</div>';

    if (doc.docType === 'receipt') html += receiptEditorHtml(doc);
    else html += itemsEditorHtml(doc);

    if (doc.docType === 'quotation') html += clausesEditorHtml(doc);
    if (doc.docType === 'invoice') {
      html += '<div class="card"><h3>Payment Terms（可多行）</h3>' +
        '<textarea id="ed-payment-terms">' + esc(p.paymentTerms || '') + '</textarea>' +
        '<div class="sub">可用 {{bank_name}}、{{bank_account}}、{{payable_to}} 代碼，發出時自動填入設定嘅銀行資料。</div></div>';
    }

    html += '<div class="card"><label>內部備註（唔印喺 PDF）</label>' +
      '<textarea id="ed-internal">' + esc(doc.internalNotes || '') + '</textarea>' +
      '<div id="ed-warnings"></div>' +
      '<div class="btnrow"><button class="secondary" id="btn-save-draft">儲存草稿</button>' +
      '<button class="secondary" id="btn-preview">預覽 PDF</button>' +
      '<button id="btn-issue">正式發出</button></div>' +
      '<div class="btnrow"><button class="danger" id="btn-delete-draft">刪除草稿</button></div>' +
      '<div class="sub" style="margin-top:8px">正式發出要連網絡；發出後唔可以直接改，要作廢再出新一張。</div></div>' +
      '<div id="pdf-preview"></div>' + tabbarHtml('documents');
    appEl.innerHTML = html;
    bindTabbar(); bindAutoGrow(appEl); bindEditor(doc);
    updateEditorTotals();
  }

  function itemsEditorHtml(doc) {
    var html = '<div class="card"><h3>項目</h3><div id="items-wrap">';
    doc.payload.items.forEach(function (it, i) { html += itemEditorHtml(doc, it, i); });
    html += '</div><div class="btnrow"><button class="secondary" id="btn-add-item">＋ 加項目</button></div>' +
      '<div class="row" style="margin-top:12px"><span>總數</span>' +
      '<span class="amount" id="ed-total" style="font-size:20px"></span></div></div>';
    return html;
  }
  function itemEditorHtml(doc, it, i) {
    return '<div class="item-editor" data-item-index="' + i + '">' +
      '<div class="row"><strong>Item ' + (i + 1) + '</strong>' +
      '<button class="ghost small" data-remove-item="' + i + '">刪除</button></div>' +
      '<label>由常用項目帶入</label><select data-field="catalog">' + catalogOptions() + '</select>' +
      '<label>名稱</label><input data-field="name" value="' + esc(it.name) + '">' +
      '<label>Remarks（可多行，服務期間寫喺度）</label>' +
      '<textarea data-field="remarks">' + esc(it.remarks || '') + '</textarea>' +
      '<div class="grid3">' +
      '<div><label>費用（HK$）</label><input data-field="fee" inputmode="decimal" value="' +
      esc(L.centsToInput(it.feeCents)) + '"></div>' +
      '<div><label>單位</label><input data-field="unit" value="' + esc(it.unit || '每堂') + '"></div>' +
      '<div><label>數量</label><input data-field="quantity" inputmode="decimal" value="' +
      esc(L.fmtQty(it.quantity)) + '"></div></div>' +
      (doc.docType === 'invoice'
        ? '<label>對應 Quotation Item（可選）</label><select data-field="quotationItem">' +
          quotationItemOptions(doc, it.quotationItemId) + '</select>' : '') +
      '<div class="row"><span class="sub">金額</span><span class="amount" data-item-amount></span></div>' +
      '</div>';
  }
  function clausesEditorHtml(doc) {
    var html = '<div class="card"><h3>底部 Remarks 條款</h3>' +
      '<label>載入預設</label><select id="clause-preset"><option value="">— 揀預設 —</option>' +
      '<option value="__default">標準四段</option>' +
      state.presets.map(function (pr) {
        return '<option value="' + pr.id + '">' + esc(pr.name) + '</option>';
      }).join('') + '</select><div id="clauses-wrap">';
    (doc.payload.clauses || []).forEach(function (c, i) {
      html += '<div class="clause-editor" data-clause-index="' + i + '">' +
        '<div class="row"><strong>' + (i + 1) + '.</strong><div>' +
        '<button class="ghost small" data-clause-up="' + i + '">↑</button>' +
        '<button class="ghost small" data-clause-down="' + i + '">↓</button>' +
        '<button class="ghost small" data-clause-del="' + i + '">刪除</button></div></div>' +
        '<label>標題</label><input data-clause-field="title" value="' + esc(c.title) + '">' +
        '<label>內容（可多行）</label><textarea data-clause-field="body">' +
        esc(c.body) + '</textarea></div>';
    });
    html += '</div><div class="btnrow"><button class="secondary" id="btn-add-clause">＋ 加條款</button></div>' +
      '<div class="btnrow"><button class="secondary" id="btn-save-customer-clauses">儲存為此客戶預設</button>' +
      '<button class="secondary" id="btn-save-preset">儲存為預設組合</button></div>' +
      '<div class="sub">今次修改只影響呢張文件；要更新客戶預設先㩒上面個掣。可用 {{bank_name}}、{{bank_account}} 代碼。</div></div>';
    return html;
  }
  function receiptEditorHtml(doc) {
    var p = doc.payload;
    var outstanding = state.documents.filter(function (d) {
      return d.docType === 'invoice' && d.status === 'issued' &&
        d.customerId === doc.customerId &&
        L.invoiceStatus(d, state.documents, state.allocations, today()).outstandingCents > 0;
    });
    var allocMap = {};
    (p.allocations || []).forEach(function (a) { allocMap[a.invoiceId] = a.amountCents; });
    var html = '<div class="card"><h3>收款分配</h3>';
    if (!doc.customerId) {
      html += '<div class="sub">先揀客戶，先會列出佢未付清嘅 Invoice。</div>';
    } else if (!outstanding.length && !(p.allocations || []).length) {
      html += '<div class="sub">呢個客戶冇未付清 Invoice。可以唔揀 Invoice，喺下面填收款金額出獨立 Receipt。</div>';
    }
    outstanding.forEach(function (inv) {
      var st = L.invoiceStatus(inv, state.documents, state.allocations, today());
      var checked = allocMap[inv.id] != null;
      html += '<div class="checkrow"><input type="checkbox" data-alloc-check="' + inv.id + '"' +
        (checked ? ' checked' : '') + '><div class="grow"><strong>' + esc(inv.numberLabel) +
        '</strong> · ' + esc(inv.docDate) + '<div class="sub">總數 ' + L.fmtMoney(inv.totalCents) +
        ' · 已收 ' + L.fmtMoney(st.paidCents) + ' · 尚欠 ' + L.fmtMoney(st.outstandingCents) +
        '</div></div><input class="alloc" data-alloc-amount="' + inv.id +
        '" inputmode="decimal" placeholder="分配金額" value="' +
        (checked ? esc(L.centsToInput(allocMap[inv.id])) : '') + '"></div>';
    });
    html += '<label style="margin-top:12px">獨立 Receipt 金額（冇揀 Invoice 先填）</label>' +
      '<input id="ed-manual-total" inputmode="decimal" value="' +
      esc(p.manualTotalCents != null ? L.centsToInput(p.manualTotalCents) : '') + '">' +
      '<div class="row"><span>今次收款總額</span>' +
      '<span class="amount" id="ed-total" style="font-size:20px"></span></div>' +
      '<div class="sub" id="ed-words"></div></div>';

    html += '<div class="card"><h3>付款方式</h3><label>方式</label>' +
      '<select id="ed-pay-method">' + L.PAYMENT_METHODS.map(function (m) {
        return '<option value="' + m + '"' + (p.paymentMethod === m ? ' selected' : '') +
          '>' + L.PAYMENT_LABELS[m] + '</option>';
      }).join('') + '</select><div id="pay-fields">' + paymentFieldsHtml(doc) + '</div></div>';
    return html;
  }
  function paymentFieldsHtml(doc) {
    var p = doc.payload;
    if (p.paymentMethod === 'cheque') {
      return '<div class="grid2"><div><label>Cheque No.（必填）</label>' +
        '<input id="ed-cheque-no" value="' + esc(p.chequeNo || '') + '"></div>' +
        '<div><label>付款銀行（必填）</label>' +
        '<input id="ed-cheque-bank" value="' + esc(p.chequeBank || '') + '"></div></div>' +
        '<div class="sub">Receipt 會顯示英文金額大寫同 cheque clearance 句子。</div>';
    }
    return '<label>交易參考編號（可選，填咗先顯示）</label>' +
      '<input id="ed-reference" value="' + esc(p.referenceNo || '') + '">' +
      '<div class="sub">唔會顯示 Cheque No.、Bank 同 clearance 句子。</div>';
  }

  function syncEditorFromDom() {
    var doc = editing;
    if (!doc || !document.getElementById('ed-customer')) return;
    var p = doc.payload;
    doc.customerId = document.getElementById('ed-customer').value || null;
    p.customerName = document.getElementById('ed-customer-name').value;
    p.contactName = document.getElementById('ed-contact').value;
    p.customerAddress = document.getElementById('ed-address').value;
    doc.docDate = document.getElementById('ed-date').value || null;
    var due = document.getElementById('ed-due');
    if (due) doc.dueDate = due.value || null;
    var valid = document.getElementById('ed-valid');
    if (valid) doc.validUntil = valid.value || null;
    doc.internalNotes = document.getElementById('ed-internal').value;

    if (doc.docType === 'invoice') {
      var q = document.getElementById('ed-quotation');
      doc.quotationId = q && q.value ? q.value : null;
      p.printQuotationNumber = document.getElementById('ed-print-qno').checked;
      p.paymentTerms = document.getElementById('ed-payment-terms').value;
    }
    if (doc.docType !== 'receipt') {
      document.querySelectorAll('[data-item-index]').forEach(function (wrap) {
        var i = +wrap.dataset.itemIndex;
        var it = p.items[i];
        if (!it) return;
        it.name = wrap.querySelector('[data-field="name"]').value;
        it.remarks = wrap.querySelector('[data-field="remarks"]').value;
        it.feeCents = L.parseMoneyToCents(wrap.querySelector('[data-field="fee"]').value) || 0;
        it.unit = wrap.querySelector('[data-field="unit"]').value || '每堂';
        it.quantity = Number(wrap.querySelector('[data-field="quantity"]').value) || 0;
        var qi = wrap.querySelector('[data-field="quotationItem"]');
        if (qi) it.quotationItemId = qi.value || null;
      });
    }
    if (doc.docType === 'quotation') {
      document.querySelectorAll('[data-clause-index]').forEach(function (wrap) {
        var i = +wrap.dataset.clauseIndex;
        if (!p.clauses[i]) return;
        p.clauses[i].title = wrap.querySelector('[data-clause-field="title"]').value;
        p.clauses[i].body = wrap.querySelector('[data-clause-field="body"]').value;
      });
    }
    if (doc.docType === 'receipt') {
      p.paymentMethod = document.getElementById('ed-pay-method').value;
      var cn = document.getElementById('ed-cheque-no');
      if (cn) p.chequeNo = cn.value;
      var cb = document.getElementById('ed-cheque-bank');
      if (cb) p.chequeBank = cb.value;
      var ref = document.getElementById('ed-reference');
      if (ref) p.referenceNo = ref.value;
      var allocs = [];
      document.querySelectorAll('[data-alloc-check]').forEach(function (chk) {
        if (!chk.checked) return;
        var amountEl = document.querySelector(
          '[data-alloc-amount="' + chk.dataset.allocCheck + '"]');
        allocs.push({
          invoiceId: chk.dataset.allocCheck,
          amountCents: L.parseMoneyToCents(amountEl.value) || 0
        });
      });
      p.allocations = allocs;
      var manual = document.getElementById('ed-manual-total');
      p.manualTotalCents = manual && manual.value
        ? L.parseMoneyToCents(manual.value) : null;
      // 單一 Invoice：帶入 item 表格（跟 sample 版面）；多張用分配清單
      if (allocs.length === 1) {
        var inv = docById(allocs[0].invoiceId);
        if (inv) p.items = clone((inv.snapshot || inv.payload).items || []);
      } else {
        p.items = [];
      }
      if (!allocs.length && p.manualTotalCents) {
        p.items = [{ id: (p.items[0] && p.items[0].id) || Data.uuid(),
          name: 'Payment received', remarks: '', feeCents: p.manualTotalCents,
          unit: '每堂', quantity: 1, quotationItemId: null, catalogItemId: null }];
      }
    }
  }
  function updateEditorTotals() {
    if (!editing) return;
    syncEditorFromDom();
    var check = L.validateDocument(editing, {
      settings: state.settings, documents: state.documents,
      allocations: state.allocations, today: today()
    });
    var totalEl = document.getElementById('ed-total');
    if (totalEl) totalEl.textContent = L.fmtMoney(check.totalCents);
    var words = document.getElementById('ed-words');
    if (words) words.textContent = check.totalCents > 0 ? L.amountInWords(check.totalCents) : '';
    document.querySelectorAll('[data-item-index]').forEach(function (wrap) {
      var it = editing.payload.items[+wrap.dataset.itemIndex];
      var el = wrap.querySelector('[data-item-amount]');
      if (it && el) el.textContent = L.fmtMoney(L.itemAmountCents(it));
    });
    var warnEl = document.getElementById('ed-warnings');
    if (warnEl) {
      warnEl.innerHTML = check.warnings.map(function (w) {
        return '<div class="sub" style="color:#9a6200">⚠ ' + esc(w) + '</div>';
      }).join('');
    }
    return check;
  }
  function bindEditor(doc) {
    appEl.querySelectorAll('input, select, textarea').forEach(function (el) {
      el.addEventListener('input', function () { updateEditorTotals(); scheduleAutosave(); });
      el.addEventListener('change', function () { updateEditorTotals(); scheduleAutosave(); });
    });
    var dateEl = document.getElementById('ed-date');
    if (dateEl) dateEl.addEventListener('change', function () {
      if (!dateEl.value) return;
      if (editing.docType === 'quotation') {
        var validEl = document.getElementById('ed-valid');
        if (validEl) validEl.value = L.addDaysIso(dateEl.value, state.settings.quotationValidityDays);
      }
      if (editing.docType === 'invoice') {
        var dueEl = document.getElementById('ed-due');
        var cust = customerById(editing.customerId);
        var days = cust && cust.defaultDueDays != null ? cust.defaultDueDays : state.settings.invoiceDueDays;
        if (dueEl) dueEl.value = L.addDaysIso(dateEl.value, days);
      }
      updateEditorTotals(); scheduleAutosave();
    });
    document.getElementById('ed-customer').addEventListener('change', function (e) {
      syncEditorFromDom();
      var cust = customerById(e.target.value);
      if (cust) applyCustomer(editing, cust);
      else editing.customerId = null;
      if (editing.docType === 'receipt') editing.payload.allocations = [];
      renderEditor();
      scheduleAutosave();
    });
    var quotationSel = document.getElementById('ed-quotation');
    if (quotationSel) quotationSel.addEventListener('change', function () {
      syncEditorFromDom(); renderEditor(); scheduleAutosave();
    });
    appEl.querySelectorAll('[data-field="catalog"]').forEach(function (sel) {
      sel.addEventListener('change', function () {
        var cat = state.catalogItems.find(function (c) { return c.id === sel.value; });
        if (!cat) return;
        syncEditorFromDom();
        var wrap = sel.closest('[data-item-index]');
        var it = editing.payload.items[+wrap.dataset.itemIndex];
        it.name = cat.name; it.remarks = cat.remarks || '';
        it.feeCents = cat.feeCents; it.unit = cat.unit; it.catalogItemId = cat.id;
        renderEditor(); scheduleAutosave();
      });
    });
    var addItem = document.getElementById('btn-add-item');
    if (addItem) addItem.onclick = function () {
      syncEditorFromDom(); editing.payload.items.push(blankItem());
      renderEditor(); scheduleAutosave();
    };
    appEl.querySelectorAll('[data-remove-item]').forEach(function (b) {
      b.onclick = function () {
        syncEditorFromDom();
        editing.payload.items.splice(+b.dataset.removeItem, 1);
        if (!editing.payload.items.length) editing.payload.items.push(blankItem());
        renderEditor(); scheduleAutosave();
      };
    });
    var addClause = document.getElementById('btn-add-clause');
    if (addClause) addClause.onclick = function () {
      syncEditorFromDom();
      editing.payload.clauses.push({ title: '', body: '' });
      renderEditor(); scheduleAutosave();
    };
    [['data-clause-up', -1], ['data-clause-down', 1]].forEach(function (pair) {
      appEl.querySelectorAll('[' + pair[0] + ']').forEach(function (b) {
        b.onclick = function () {
          syncEditorFromDom();
          var i = +b.getAttribute(pair[0]), j = i + pair[1];
          var clauses = editing.payload.clauses;
          if (j < 0 || j >= clauses.length) return;
          var t = clauses[i]; clauses[i] = clauses[j]; clauses[j] = t;
          renderEditor(); scheduleAutosave();
        };
      });
    });
    appEl.querySelectorAll('[data-clause-del]').forEach(function (b) {
      b.onclick = function () {
        syncEditorFromDom();
        editing.payload.clauses.splice(+b.dataset.clauseDel, 1);
        renderEditor(); scheduleAutosave();
      };
    });
    var presetSel = document.getElementById('clause-preset');
    if (presetSel) presetSel.addEventListener('change', function () {
      if (!presetSel.value) return;
      syncEditorFromDom();
      if (presetSel.value === '__default') {
        editing.payload.clauses = L.defaultClauses(state.settings);
      } else {
        var pr = state.presets.find(function (x) { return x.id === presetSel.value; });
        if (pr) editing.payload.clauses = clone(pr.clauses);
      }
      renderEditor(); scheduleAutosave();
    });
    var saveCustClauses = document.getElementById('btn-save-customer-clauses');
    if (saveCustClauses) saveCustClauses.onclick = function () {
      syncEditorFromDom();
      var cust = customerById(editing.customerId);
      if (!cust) { toast('先揀客戶'); return; }
      cust = clone(cust);
      cust.defaultClauses = clone(editing.payload.clauses);
      store.saveCustomer(cust).then(function () { toast('已儲存為此客戶預設'); })
        .catch(function (e) { toast(e.message); });
    };
    var savePreset = document.getElementById('btn-save-preset');
    if (savePreset) savePreset.onclick = function () {
      syncEditorFromDom();
      var layer = modal('<h3>儲存預設組合</h3><label>名稱</label><input id="preset-name">' +
        '<div class="btnrow"><button class="secondary" data-act="cancel">取消</button>' +
        '<button data-act="ok">儲存</button></div>');
      layer.querySelector('[data-act="cancel"]').onclick = function () { layer.remove(); };
      layer.querySelector('[data-act="ok"]').onclick = function () {
        var name = layer.querySelector('#preset-name').value.trim();
        if (!name) { toast('填預設名稱'); return; }
        layer.remove();
        store.savePreset({ id: Data.uuid(), name: name,
          clauses: clone(editing.payload.clauses),
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
          .then(function () { toast('預設已儲存'); renderEditor(); })
          .catch(function (e) { toast(e.message); });
      };
    };
    var payMethod = document.getElementById('ed-pay-method');
    if (payMethod) payMethod.addEventListener('change', function () {
      syncEditorFromDom(); renderEditor(); scheduleAutosave();
    });
    document.getElementById('btn-save-draft').onclick = function () { saveEditing(false); };
    document.getElementById('btn-preview').onclick = function () {
      syncEditorFromDom();
      var pdfView = buildPdfView(editing);
      resolveCompanyImages(pdfView.company).then(function () {
        var el = document.getElementById('pdf-preview');
        window.DLPdf.render(el, pdfView);
        el.scrollIntoView({ behavior: 'smooth' });
      });
    };
    document.getElementById('btn-delete-draft').onclick = function () {
      confirmDialog('刪除草稿', '確定刪除呢份草稿？', '刪除').then(function (ok) {
        if (!ok) return;
        store.deleteDraft(editing.id).then(function () {
          editing = null; return reloadState();
        }).then(function () { go('documents'); })
          .catch(function (e) { toast(e.message); });
      });
    };
    document.getElementById('btn-issue').onclick = issueEditing;
  }
  function issueEditing() {
    syncEditorFromDom();
    if (!navigator.onLine && !Data.DEMO) {
      toast('正式發出要連網絡，請連線後再試');
      return;
    }
    var check = L.validateDocument(editing, {
      settings: state.settings, documents: state.documents,
      allocations: state.allocations, today: today()
    });
    if (check.errors.length) {
      modal('<h3>未可以發出</h3>' + check.errors.map(function (e) {
        return '<p>• ' + esc(e) + '</p>';
      }).join('') + '<div class="btnrow"><button onclick="this.closest(\'.modal-layer\').remove()">知道</button></div>');
      return;
    }
    var proceed = function () {
      var btn = document.getElementById('btn-issue');
      btn.disabled = true; btn.textContent = '發出中…';
      editing.totalCents = check.totalCents;
      store.issue(editing).then(function (issued) {
        editing = null;
        return reloadState().then(function () {
          toast('已發出 ' + issued.numberLabel);
          go('detail', { id: issued.id });
        });
      }).catch(function (e) {
        btn.disabled = false; btn.textContent = '正式發出';
        toast('發出失敗：' + e.message);
      });
    };
    if (check.warnings.length) {
      confirmDialog('有警告，確定發出？',
        check.warnings.map(function (w) { return '<p>⚠ ' + esc(w) + '</p>'; }).join(''),
        '確定發出').then(function (ok) { if (ok) proceed(); });
    } else {
      confirmDialog('正式發出',
        '<p>發出後會派編號，內容唔可以直接改（要作廢再出）。確定？</p>', '正式發出')
        .then(function (ok) { if (ok) proceed(); });
    }
  }

  /* ================= 客戶 ================= */
  function renderCustomers() {
    var showArchived = view.params.archived;
    var list = state.customers.filter(function (c) { return showArchived || !c.archived; });
    appEl.innerHTML = '<div class="btnrow"><button id="btn-new-customer">＋ 新客戶</button>' +
      '<button class="secondary" id="btn-toggle-archived">' +
      (showArchived ? '隱藏已封存' : '顯示已封存') + '</button></div>' +
      '<h2>客戶（' + list.length + '）</h2>' +
      (list.length ? list.map(function (c) {
        var outstanding = state.documents
          .filter(function (d) { return d.docType === 'invoice' && d.customerId === c.id && d.status === 'issued'; })
          .reduce(function (s, d) {
            return s + Math.max(0, L.invoiceStatus(d, state.documents, state.allocations, today()).outstandingCents);
          }, 0);
        return '<div class="card clickable" data-customer="' + c.id + '">' +
          '<div class="row"><div><div class="name">' + esc(c.name) +
          (c.archived ? ' <span class="badge">已封存</span>' : '') + '</div>' +
          '<div class="sub">' + esc(c.contactName || '') + '</div></div>' +
          (outstanding > 0 ? '<div class="amount">尚欠 ' + L.fmtMoney(outstanding) + '</div>' : '') +
          '</div></div>';
      }).join('') : '<div class="card empty">未有客戶。</div>') + tabbarHtml('customers');
    bindTabbar();
    document.getElementById('btn-new-customer').onclick = function () { editCustomer(null); };
    document.getElementById('btn-toggle-archived').onclick = function () {
      go('customers', { archived: !showArchived });
    };
    appEl.querySelectorAll('[data-customer]').forEach(function (el) {
      el.onclick = function () { go('customer', { id: el.dataset.customer }); };
    });
  }
  function editCustomer(existing) {
    var c = existing ? clone(existing) : {
      id: Data.uuid(), name: '', contactName: '', address: '', defaultClauses: null,
      defaultDueDays: null, defaultPaymentMethod: null, internalNotes: '', archived: false,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    var layer = modal('<h3>' + (existing ? '編輯客戶' : '新客戶') + '</h3>' +
      '<label>顧客名稱</label><input id="cu-name" value="' + esc(c.name) + '">' +
      '<div id="cu-similar"></div>' +
      '<label>聯絡人</label><input id="cu-contact" value="' + esc(c.contactName) + '">' +
      '<label>地址 / 聯絡資料（可多行）</label><textarea id="cu-address">' + esc(c.address) + '</textarea>' +
      '<div class="grid2"><div><label>預設付款期（日）</label>' +
      '<input id="cu-due" type="number" min="0" value="' +
      (c.defaultDueDays == null ? '' : c.defaultDueDays) + '"></div>' +
      '<div><label>常用付款方式</label><select id="cu-pay">' +
      '<option value="">—</option>' + L.PAYMENT_METHODS.map(function (m) {
        return '<option value="' + m + '"' + (c.defaultPaymentMethod === m ? ' selected' : '') +
          '>' + L.PAYMENT_LABELS[m] + '</option>';
      }).join('') + '</select></div></div>' +
      '<label>內部備註（唔印）</label><textarea id="cu-notes">' + esc(c.internalNotes) + '</textarea>' +
      '<div class="btnrow"><button class="secondary" data-act="cancel">取消</button>' +
      '<button data-act="ok">儲存</button></div>');
    bindAutoGrow(layer);
    var nameInput = layer.querySelector('#cu-name');
    nameInput.addEventListener('input', function () {
      var similar = L.similarCustomers(nameInput.value, state.customers, c.id);
      layer.querySelector('#cu-similar').innerHTML = similar.length
        ? '<div class="sub" style="color:#9a6200">⚠ 有相似客戶：' +
          similar.map(function (s) { return esc(s.name); }).join('、') + '，係咪重複？</div>'
        : '';
    });
    layer.querySelector('[data-act="cancel"]').onclick = function () { layer.remove(); };
    layer.querySelector('[data-act="ok"]').onclick = function () {
      c.name = nameInput.value.trim();
      if (!c.name) { toast('填顧客名稱'); return; }
      c.contactName = layer.querySelector('#cu-contact').value;
      c.address = layer.querySelector('#cu-address').value;
      var due = layer.querySelector('#cu-due').value;
      c.defaultDueDays = due === '' ? null : Number(due);
      c.defaultPaymentMethod = layer.querySelector('#cu-pay').value || null;
      c.internalNotes = layer.querySelector('#cu-notes').value;
      store.saveCustomer(c).then(function () {
        layer.remove(); toast('客戶已儲存'); render();
      }).catch(function (e) { toast(e.message); });
    };
  }
  function renderCustomer() {
    var c = customerById(view.params.id);
    if (!c) { go('customers'); return; }
    var docs = state.documents.filter(function (d) { return d.customerId === c.id; })
      .sort(function (a, b) { return (b.docDate || '').localeCompare(a.docDate || ''); });
    var received = docs.filter(function (d) { return d.docType === 'receipt' && d.status === 'issued'; })
      .reduce(function (s, d) { return s + d.totalCents; }, 0);
    var outstanding = docs.filter(function (d) { return d.docType === 'invoice' && d.status === 'issued'; })
      .reduce(function (s, d) {
        return s + Math.max(0, L.invoiceStatus(d, state.documents, state.allocations, today()).outstandingCents);
      }, 0);
    appEl.innerHTML = '<div class="card"><div class="name">' + esc(c.name) +
      (c.archived ? ' <span class="badge">已封存</span>' : '') + '</div>' +
      '<div class="sub">' + esc(c.contactName || '') + '<br>' + esc(c.address || '') + '</div>' +
      '<div class="sub" style="margin-top:8px">已收 ' + L.fmtMoney(received) +
      ' · 尚欠 ' + L.fmtMoney(outstanding) + '</div>' +
      '<div class="btnrow"><button class="secondary" id="btn-edit-customer">編輯</button>' +
      '<button class="secondary" id="btn-archive-customer">' +
      (c.archived ? '取消封存' : '封存') + '</button></div>' +
      '<div class="btnrow"><button data-new-for="quotation">＋ 報價單</button>' +
      '<button data-new-for="invoice">＋ 發票</button>' +
      '<button data-new-for="receipt">＋ 收據</button></div></div>' +
      '<h2>文件</h2>' + (docs.length ? docs.map(docCard).join('')
        : '<div class="card empty">未有文件。</div>') + tabbarHtml('customers');
    bindTabbar(); bindDocCards(appEl);
    document.getElementById('btn-edit-customer').onclick = function () { editCustomer(c); };
    document.getElementById('btn-archive-customer').onclick = function () {
      var copy = clone(c); copy.archived = !copy.archived;
      store.saveCustomer(copy).then(render).catch(function (e) { toast(e.message); });
    };
    appEl.querySelectorAll('[data-new-for]').forEach(function (b) {
      b.onclick = function () {
        startNew(b.dataset.newFor, function (doc) { applyCustomer(doc, c); });
      };
    });
  }

  /* ================= 常用項目 ================= */
  function renderCatalog() {
    var showArchived = view.params.archived;
    var list = state.catalogItems.filter(function (c) { return showArchived || !c.archived; });
    appEl.innerHTML = '<div class="btnrow"><button id="btn-new-item">＋ 新常用項目</button>' +
      '<button class="secondary" id="btn-toggle-archived">' +
      (showArchived ? '隱藏已封存' : '顯示已封存') + '</button></div>' +
      '<h2>常用項目（' + list.length + '）</h2>' +
      (list.length ? list.map(function (c) {
        return '<div class="card clickable" data-catalog="' + c.id + '">' +
          '<div class="row"><div><div class="name">' + esc(c.name) +
          (c.archived ? ' <span class="badge">已封存</span>' : '') + '</div>' +
          '<div class="sub">' + esc((c.remarks || '').split('\n')[0]) + '</div></div>' +
          '<div class="amount">' + L.fmtMoney(c.feeCents) + ' / ' + esc(c.unit) + '</div></div></div>';
      }).join('') : '<div class="card empty">未有常用項目。</div>') + tabbarHtml('catalog');
    bindTabbar();
    document.getElementById('btn-new-item').onclick = function () { editCatalogItem(null); };
    document.getElementById('btn-toggle-archived').onclick = function () {
      go('catalog', { archived: !showArchived });
    };
    appEl.querySelectorAll('[data-catalog]').forEach(function (el) {
      el.onclick = function () {
        editCatalogItem(state.catalogItems.find(function (c) { return c.id === el.dataset.catalog; }));
      };
    });
  }
  function editCatalogItem(existing) {
    var c = existing ? clone(existing) : {
      id: Data.uuid(), name: '', remarks: '', feeCents: 0, unit: '每堂', archived: false,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    var layer = modal('<h3>' + (existing ? '編輯常用項目' : '新常用項目') + '</h3>' +
      '<label>名稱</label><input id="ci-name" value="' + esc(c.name) + '">' +
      '<label>預設 Remarks（可多行）</label><textarea id="ci-remarks">' + esc(c.remarks) + '</textarea>' +
      '<div class="grid2"><div><label>預設費用（HK$）</label>' +
      '<input id="ci-fee" inputmode="decimal" value="' + esc(L.centsToInput(c.feeCents)) + '"></div>' +
      '<div><label>單位</label><input id="ci-unit" value="' + esc(c.unit) + '"></div></div>' +
      '<div class="btnrow"><button class="secondary" data-act="cancel">取消</button>' +
      (existing ? '<button class="secondary" data-act="archive">' +
        (c.archived ? '取消封存' : '封存') + '</button>' : '') +
      '<button data-act="ok">儲存</button></div>');
    bindAutoGrow(layer);
    layer.querySelector('[data-act="cancel"]').onclick = function () { layer.remove(); };
    var archiveBtn = layer.querySelector('[data-act="archive"]');
    if (archiveBtn) archiveBtn.onclick = function () {
      c.archived = !c.archived;
      store.saveCatalogItem(c).then(function () { layer.remove(); render(); })
        .catch(function (e) { toast(e.message); });
    };
    layer.querySelector('[data-act="ok"]').onclick = function () {
      c.name = layer.querySelector('#ci-name').value.trim();
      if (!c.name) { toast('填名稱'); return; }
      c.remarks = layer.querySelector('#ci-remarks').value;
      c.feeCents = L.parseMoneyToCents(layer.querySelector('#ci-fee').value) || 0;
      c.unit = layer.querySelector('#ci-unit').value || '每堂';
      store.saveCatalogItem(c).then(function () {
        layer.remove(); toast('已儲存'); render();
      }).catch(function (e) { toast(e.message); });
    };
  }

  /* ================= 統計 / 匯出 ================= */
  function download(filename, content, mime) {
    var blob = new Blob([content], { type: mime });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }
  function csvEscape(v) {
    var s = String(v == null ? '' : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function renderStats() {
    var now = new Date();
    var year = view.params.year || now.getFullYear();
    var monthRows = '';
    for (var m = 1; m <= 12; m++) {
      var period = year + '-' + String(m).padStart(2, '0');
      var s = L.periodStats(state.documents, state.allocations, period);
      monthRows += '<tr><td>' + period + '</td><td>' + L.fmtMoney(s.invoicedCents, false) +
        '</td><td>' + L.fmtMoney(s.receivedCents, false) + '</td></tr>';
    }
    var yearStats = L.periodStats(state.documents, state.allocations, String(year));
    appEl.innerHTML = '<div class="card"><div class="row"><h3 style="margin:0">統計</h3>' +
      '<div><button class="secondary small" id="year-prev">←</button> ' +
      '<strong>' + year + '</strong> ' +
      '<button class="secondary small" id="year-next">→</button></div></div>' +
      '<div class="sub">全年開單 ' + L.fmtMoney(yearStats.invoicedCents) +
      ' · 已收 ' + L.fmtMoney(yearStats.receivedCents) +
      ' · 目前尚欠總額 ' + L.fmtMoney(yearStats.outstandingCents) + '</div>' +
      '<table class="plain"><tr><th>月份</th><th>開單 (HK$)</th><th>已收 (HK$)</th></tr>' +
      monthRows + '</table></div>' +
      '<div class="card"><h3>匯出</h3>' +
      '<div class="btnrow"><button class="secondary" id="btn-csv">匯出 CSV</button>' +
      '<button class="secondary" id="btn-backup">完整備份 JSON</button></div>' +
      '<div class="sub">備份檔包含客戶、銀行設定同全部文件紀錄，係敏感資料，要妥善保管，唔好隨便傳俾人。</div></div>' +
      tabbarHtml('stats');
    bindTabbar();
    document.getElementById('year-prev').onclick = function () { go('stats', { year: year - 1 }); };
    document.getElementById('year-next').onclick = function () { go('stats', { year: year + 1 }); };
    document.getElementById('btn-csv').onclick = function () {
      var rows = [['type', 'number', 'date', 'customer', 'status', 'total_hkd',
                   'paid_hkd', 'outstanding_hkd', 'due_date']];
      state.documents.slice().sort(function (a, b) {
        return (a.docDate || '').localeCompare(b.docDate || '');
      }).forEach(function (d) {
        var cust = customerById(d.customerId);
        var paid = '', outstanding = '';
        if (d.docType === 'invoice' && d.status === 'issued') {
          var st = L.invoiceStatus(d, state.documents, state.allocations, today());
          paid = L.centsToInput(st.paidCents);
          outstanding = L.centsToInput(st.outstandingCents);
        }
        rows.push([d.docType, d.numberLabel || '', d.docDate || '',
          cust ? cust.name : (d.payload.customerName || ''), docDisplayStatus(d),
          L.centsToInput(d.totalCents), paid, outstanding, d.dueDate || '']);
      });
      download('dl-documents-' + today() + '.csv',
        '﻿' + rows.map(function (r) { return r.map(csvEscape).join(','); }).join('\n'),
        'text/csv;charset=utf-8');
    };
    document.getElementById('btn-backup').onclick = function () {
      confirmDialog('完整備份',
        '<p>備份包含銀行設定、客戶同全部文件，係敏感資料。確定匯出？</p>', '匯出')
        .then(function (ok) {
          if (!ok) return;
          download('dl-documents-backup-' + today() + '.json',
            JSON.stringify({ exportedAt: new Date().toISOString(), version: VERSION,
              state: state }, null, 2),
            'application/json');
        });
    };
  }

  /* ================= 設定 ================= */
  function renderSettings() {
    var s = state.settings;
    function field(label, id, value, type) {
      return '<label>' + label + '</label><input id="' + id + '"' +
        (type ? ' type="' + type + '"' : '') + ' value="' + esc(value == null ? '' : value) + '">';
    }
    appEl.innerHTML = '<div class="card"><h3>公司設定</h3>' +
      field('公司名稱', 'set-company', s.companyName) +
      '<label>公司地址（可多行）</label><textarea id="set-address">' + esc(s.address) + '</textarea>' +
      '<div class="grid2"><div>' + field('電郵', 'set-email', s.email) + '</div>' +
      '<div>' + field('電話', 'set-phone', s.phone) + '</div></div>' +
      field('Payable to', 'set-payable', s.payableTo) +
      '<div class="grid2"><div>' + field('收款銀行', 'set-bank', s.bankName) + '</div>' +
      '<div>' + field('銀行戶口號碼', 'set-account', s.bankAccount) + '</div></div>' +
      '<div class="grid2"><div>' + field('Owner 名稱', 'set-owner', s.ownerName) + '</div>' +
      '<div>' + field('Owner 職銜', 'set-owner-title', s.ownerTitle) + '</div></div>' +
      field('Business Registration number', 'set-br', s.brNumber) +
      '<div class="grid2"><div>' +
      field('Quotation 有效期（日）', 'set-validity', s.quotationValidityDays, 'number') + '</div>' +
      '<div>' + field('Invoice 付款期（日）', 'set-due', s.invoiceDueDays, 'number') + '</div></div>' +
      '<label>Invoice Payment Terms 預設（可多行）</label>' +
      '<textarea id="set-terms">' + esc(s.paymentTerms || '') + '</textarea>' +
      '<div class="sub">可用 {{bank_name}}、{{bank_account}}、{{payable_to}} 代碼。' +
      '改設定只影響新文件，舊文件用發出時快照。</div>' +
      '<div class="btnrow"><button id="btn-save-settings">儲存設定</button>' +
      '<button class="secondary" id="btn-settings-preview">預覽版面</button></div></div>' +

      '<div class="card"><h3>Logo / 簽名 / 公司印章</h3>' +
      ['logo', 'signature', 'stamp'].map(function (kind) {
        var labels = { logo: 'Logo', signature: '簽名', stamp: '公司印章' };
        return '<label>' + labels[kind] + '</label>' +
          '<div id="img-' + kind + '" class="sub">未上載</div>' +
          '<input type="file" accept="image/*" data-upload="' + kind + '">';
      }).join('') +
      '<div class="sub">圖片存喺私人儲存空間，登入先讀到。每次上載用新檔案，舊文件唔會跟住變。</div></div>' +

      '<div class="card"><h3>下一個編號</h3>' +
      '<div class="sub">補錄舊單前，先設成最早舊單嘅編號，再按編號/日期順序逐張發出。' +
      '唔可以設到已使用編號；已有發出文件就唔可以倒退。</div>' +
      ['quotation', 'invoice', 'receipt'].map(function (t) {
        return '<div class="grid2" style="align-items:end"><div><label>' +
          L.DOC_TYPES[t].label + ' 下一個（' + L.DOC_TYPES[t].prefix + '）</label>' +
          '<input type="number" min="1" id="next-' + t + '" value="' +
          state.counters[t] + '"></div>' +
          '<button class="secondary" data-set-next="' + t + '">設定</button></div>';
      }).join('') + '</div>' +

      '<div class="card"><h3>Remarks 預設組合</h3>' +
      (state.presets.length ? state.presets.map(function (pr) {
        return '<div class="row" style="padding:6px 0"><div>' + esc(pr.name) +
          '<div class="sub">' + (pr.clauses || []).length + ' 段</div></div>' +
          '<button class="danger small" data-del-preset="' + pr.id + '">刪除</button></div>';
      }).join('') : '<div class="sub">未有預設組合。喺 Quotation 編輯頁可以儲存。</div>') +
      '</div>' +

      '<div class="card"><h3>帳戶</h3>' +
      (Data.DEMO
        ? '<div class="sub">DEMO 模式：假資料只存喺呢部機。</div>' +
          '<div class="btnrow"><button class="danger" id="btn-reset-demo">重設 Demo 資料</button></div>'
        : '<div class="sub">已登入：' + esc(store.session && store.session.user
            ? store.session.user.email : '') + '</div>' +
          '<div class="btnrow"><button class="secondary" id="btn-signout">登出</button></div>') +
      '<div class="footer-note">DL 文件小工具 ' + VERSION + '</div></div>' +
      '<div id="pdf-preview"></div>' + tabbarHtml('settings');
    bindTabbar(); bindAutoGrow(appEl);

    ['logo', 'signature', 'stamp'].forEach(function (kind) {
      var path = s[kind + 'Path'];
      var el = document.getElementById('img-' + kind);
      if (path) {
        store.resolveImageUrl(path).then(function (url) {
          if (url) el.innerHTML = '<img class="thumb" src="' + esc(url) + '" alt="">';
        });
      }
    });
    appEl.querySelectorAll('[data-upload]').forEach(function (input) {
      input.onchange = function () {
        if (!input.files[0]) return;
        var kind = input.dataset.upload;
        store.uploadImage(kind, input.files[0]).then(function (path) {
          var next = clone(state.settings);
          next[kind + 'Path'] = path;
          return store.saveSettings(next);
        }).then(function () {
          toast('圖片已上載'); render();
        }).catch(function (e) { toast(e.message); });
      };
    });
    document.getElementById('btn-save-settings').onclick = function () {
      var next = clone(state.settings);
      next.companyName = document.getElementById('set-company').value;
      next.address = document.getElementById('set-address').value;
      next.email = document.getElementById('set-email').value;
      next.phone = document.getElementById('set-phone').value;
      next.payableTo = document.getElementById('set-payable').value;
      next.bankName = document.getElementById('set-bank').value;
      next.bankAccount = document.getElementById('set-account').value;
      next.ownerName = document.getElementById('set-owner').value;
      next.ownerTitle = document.getElementById('set-owner-title').value;
      next.brNumber = document.getElementById('set-br').value;
      next.quotationValidityDays = Number(document.getElementById('set-validity').value) || 30;
      next.invoiceDueDays = Number(document.getElementById('set-due').value) || 14;
      next.paymentTerms = document.getElementById('set-terms').value;
      var bankChanged = next.bankName !== s.bankName || next.bankAccount !== s.bankAccount;
      var doSave = function () {
        store.saveSettings(next).then(function () { toast('設定已儲存'); })
          .catch(function (e) { toast(e.message); });
      };
      if (bankChanged) {
        confirmDialog('修改銀行資料',
          '<p>銀行名稱/戶口有改動，新文件會用新資料，舊文件唔受影響。確定？</p>', '確定儲存')
          .then(function (ok) { if (ok) doSave(); });
      } else doSave();
    };
    document.getElementById('btn-settings-preview').onclick = function () {
      var sample = {
        id: 'preview', docType: 'invoice', status: 'draft', numberLabel: 'I000001',
        docDate: today(), dueDate: L.addDaysIso(today(), s.invoiceDueDays),
        customerId: null, quotationId: null, totalCents: 1251000,
        payload: {
          customerName: 'ABC School (Sample)', contactName: 'Ms Chan (Sample)',
          customerAddress: 'Sample Address',
          paymentTerms: document.getElementById('set-terms').value,
          items: [
            { id: 'p1', name: 'Individual Guitar Lessons (Sample)',
              remarks: 'November 2026: 5 lessons conducted as scheduled.',
              feeCents: 135000, unit: '每堂', quantity: 5 },
            { id: 'p2', name: 'Guitar Ensemble Course (Sample)',
              remarks: 'November 2026: 6 group lessons conducted as scheduled.',
              feeCents: 96000, unit: '每堂', quantity: 6 }
          ]
        }
      };
      var pdfView = buildPdfView(sample);
      resolveCompanyImages(pdfView.company).then(function () {
        var el = document.getElementById('pdf-preview');
        window.DLPdf.render(el, pdfView);
        el.scrollIntoView({ behavior: 'smooth' });
      });
    };
    appEl.querySelectorAll('[data-set-next]').forEach(function (b) {
      b.onclick = function () {
        var t = b.dataset.setNext;
        var next = Number(document.getElementById('next-' + t).value);
        confirmDialog('設定下一個編號',
          '<p>' + L.DOC_TYPES[t].label + ' 下一張會係 ' +
          esc(L.numberLabel(t, next)) + '。確定？</p>', '確定')
          .then(function (ok) {
            if (!ok) return;
            store.setNextNumber(t, next).then(function () {
              toast('編號已設定'); render();
            }).catch(function (e) { toast(e.message); });
          });
      };
    });
    appEl.querySelectorAll('[data-del-preset]').forEach(function (b) {
      b.onclick = function () {
        store.deletePreset(b.dataset.delPreset).then(render)
          .catch(function (e) { toast(e.message); });
      };
    });
    var resetDemo = document.getElementById('btn-reset-demo');
    if (resetDemo) resetDemo.onclick = function () {
      confirmDialog('重設 Demo 資料', '會清走 demo 入面所有改動，確定？', '重設')
        .then(function (ok) {
          if (!ok) return;
          store.resetDemo().then(function (s2) { state = s2; go('dashboard'); });
        });
    };
    var signout = document.getElementById('btn-signout');
    if (signout) signout.onclick = function () {
      store.signOut().then(function () { location.reload(); });
    };
  }

  /* ================= 啟動 / 登入 ================= */
  function render() {
    if (!state) return;
    var renderers = {
      dashboard: renderDashboard, documents: renderDocuments, detail: renderDetail,
      editor: renderEditor, customers: renderCustomers, customer: renderCustomer,
      catalog: renderCatalog, stats: renderStats, settings: renderSettings
    };
    (renderers[view.name] || renderDashboard)();
  }
  function renderLogin(errorMsg) {
    appEl.innerHTML = '<div class="card" style="margin-top:40px"><h3>DL 文件小工具登入</h3>' +
      '<div class="sub">用返結他點名 app 嗰個帳戶登入。冇公開註冊。</div>' +
      (errorMsg ? '<p style="color:#ff3b30">' + esc(errorMsg) + '</p>' : '') +
      '<label>電郵</label><input id="login-email" type="email" autocomplete="username">' +
      '<label>密碼</label><input id="login-password" type="password" autocomplete="current-password">' +
      '<div class="btnrow"><button id="btn-login">登入</button></div>' +
      '<div class="sub" style="margin-top:10px">想試介面可以開 <a href="?demo=1">Demo 模式</a>（假資料）。</div></div>';
    document.getElementById('btn-login').onclick = function () {
      var email = document.getElementById('login-email').value.trim();
      var password = document.getElementById('login-password').value;
      store.signIn(email, password).then(function () { return store.load(); })
        .then(function (s) { state = s; go('dashboard'); })
        .catch(function (e) { renderLogin('登入失敗：' + e.message); });
    };
  }
  function renderNotConfigured() {
    appEl.innerHTML = '<div class="card" style="margin-top:40px"><h3>未完成設定</h3>' +
      '<p>config.js 未填 Supabase URL / publishable key。跟 SETUP.md 完成設定後再開。</p>' +
      '<div class="btnrow"><a class="btn" href="?demo=1">開 Demo 模式試介面</a></div></div>';
  }
  function boot() {
    if (!store) { renderNotConfigured(); return; }
    if (store.mode === 'supabase') {
      store.initSession();
      if (!store.session) { renderLogin(); return; }
    }
    store.load().then(function (s) {
      state = s;
      go('dashboard');
    }).catch(function (e) {
      if (e.message === 'NOT_SIGNED_IN') renderLogin();
      else renderLogin('載入失敗：' + e.message);
    });
  }
  window.addEventListener('resize', function () {
    var preview = document.getElementById('pdf-preview');
    if (preview) window.DLPdf.fitPreview(preview);
  });
  boot();
})();
