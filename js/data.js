/* DL 文件小工具 — 資料層。
   DemoStore：?demo=1 時用，假資料只存 localStorage，同真資料完全分開。
   SupabaseStore：config.js 填咗 URL + publishable key 時用；
     - 登入後經 REST 讀寫自己嘅資料（RLS 限制 owner）。
     - 發出/作廢/狀態/編號一律 call RPC，交易同驗證喺資料庫做。
     - publishable key 唔係 JWT，唔可以當 Authorization Bearer；
       Authorization 只帶用戶登入後嘅 JWT。 */
(function (root) {
  'use strict';
  var L = root.DLLogic;
  var cfg = (typeof window !== 'undefined' && window.APP_CONFIG) || {};
  var params = typeof location !== 'undefined'
    ? new URLSearchParams(location.search) : new URLSearchParams('');
  var DEMO = params.get('demo') === '1';
  var CONFIGURED = !!(cfg.supabaseUrl && cfg.supabaseAnonKey &&
    cfg.supabaseUrl.indexOf('YOUR-') === -1);

  function uuid() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16); crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.from(b, function (x) { return x.toString(16).padStart(2, '0'); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' +
      h.slice(16, 20) + '-' + h.slice(20);
  }
  function nowIso() { return new Date().toISOString(); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function defaultSettings() {
    return {
      companyName: 'DL PRODUCTIONS', address: '', email: '', phone: '',
      paymentTerms: '', payableTo: 'DL PRODUCTIONS',
      bankName: '', bankAccount: '', ownerName: '', ownerTitle: 'Owner',
      brNumber: '', logoPath: null, signaturePath: null, stampPath: null,
      quotationValidityDays: 30, invoiceDueDays: 14
    };
  }


  /* 上載 logo/簽名/印章前自動裁走四邊白邊/透明邊（canvas），
     令圖片填滿版面個框，唔會因為原圖大白邊而出到好細。
     任何一步失敗就用返原圖，唔阻上載。回傳 Promise<File|Blob>。 */
  function trimImageFile(file) {
    if (!file || !/^image\/(png|jpe?g|webp|bmp)$/i.test(file.type || '')) {
      return Promise.resolve(file);
    }
    function loadBitmap() {
      if (typeof createImageBitmap === 'function') return createImageBitmap(file);
      return new Promise(function (resolve, reject) {
        var url = URL.createObjectURL(file);
        var img = new Image();
        img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = function (e) { URL.revokeObjectURL(url); reject(e); };
        img.src = url;
      });
    }
    return loadBitmap().then(function (bmp) {
      var w = bmp.width, h = bmp.height;
      if (!w || !h) return file;
      var MAX = 2400;
      var k = Math.min(1, MAX / Math.max(w, h));
      var cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
      var canvas = document.createElement('canvas');
      canvas.width = cw; canvas.height = ch;
      var ctx = canvas.getContext('2d');
      ctx.drawImage(bmp, 0, 0, cw, ch);
      if (bmp.close) bmp.close();
      var data = ctx.getImageData(0, 0, cw, ch).data;
      var minX = cw, minY = ch, maxX = -1, maxY = -1;
      for (var y = 0; y < ch; y++) {
        for (var x = 0; x < cw; x++) {
          var i = (y * cw + x) * 4;
          var a = data[i + 3];
          var empty = a < 10 || (data[i] > 248 && data[i + 1] > 248 && data[i + 2] > 248);
          if (!empty) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < 0) return file;               // 成張空白，唔裁
      var pad = 4;
      minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
      maxX = Math.min(cw - 1, maxX + pad); maxY = Math.min(ch - 1, maxY + pad);
      var tw = maxX - minX + 1, th = maxY - minY + 1;
      if (tw >= cw - 2 && th >= ch - 2 && k === 1) return file;  // 冇邊可裁
      var out = document.createElement('canvas');
      out.width = tw; out.height = th;
      out.getContext('2d').drawImage(canvas, minX, minY, tw, th, 0, 0, tw, th);
      return new Promise(function (resolve) {
        out.toBlob(function (blob) {
          if (!blob) { resolve(file); return; }
          var name = (file.name || 'image').replace(/\.[^.]*$/, '') + '.png';
          try {
            resolve(new File([blob], name, { type: 'image/png' }));
          } catch (e) {
            blob.name = name;
            resolve(blob);
          }
        }, 'image/png');
      });
    }).catch(function () { return file; });
  }

  /* ================= Demo ================= */
  var DEMO_KEY = 'dl-documents-demo-v1';
  function demoSeed() {
    var settings = Object.assign(defaultSettings(), {
      address: 'Sample Address, Hong Kong', email: 'sample@example.invalid',
      phone: '9000 0000', bankName: 'Sample Bank', bankAccount: '000-000000-000',
      ownerName: 'Sample Owner', brNumber: '00000000'
    });
    settings.paymentTerms = L.defaultPaymentTerms(settings);
    var custId = uuid(), cust2Id = uuid();
    var customers = [
      { id: custId, name: 'ABC School (Sample)', contactName: 'Ms Chan (Sample)',
        address: 'Sample School Address', defaultClauses: null, defaultDueDays: 14,
        defaultPaymentMethod: 'cheque', internalNotes: '', archived: false,
        createdAt: nowIso(), updatedAt: nowIso() },
      { id: cust2Id, name: 'XYZ Centre (Sample)', contactName: 'Mr Lee (Sample)',
        address: '', defaultClauses: null, defaultDueDays: null,
        defaultPaymentMethod: 'bank_transfer', internalNotes: '', archived: false,
        createdAt: nowIso(), updatedAt: nowIso() }
    ];
    var catalogItems = [
      { id: uuid(), name: 'Guitar Ensemble Course (Sample)',
        remarks: 'Weekly group lessons.', feeCents: 96000, unit: '每堂',
        archived: false, createdAt: nowIso(), updatedAt: nowIso() },
      { id: uuid(), name: 'Individual Guitar Lessons (Sample)',
        remarks: 'Weekly individual lessons.', feeCents: 135000, unit: '每堂',
        archived: false, createdAt: nowIso(), updatedAt: nowIso() }
    ];
    var qItem1 = uuid(), qItem2 = uuid();
    var quotation = {
      id: uuid(), docType: 'quotation', status: 'accepted', number: 1,
      numberLabel: 'Q000001', docDate: '2026-10-12', dueDate: null,
      validUntil: '2026-11-11', customerId: custId, quotationId: null,
      totalCents: 4851000, internalNotes: '', issueKey: 'demo-q1',
      chequeStatus: null, issuedAt: nowIso(), voidedAt: null, voidReason: null,
      createdAt: nowIso(), updatedAt: nowIso(),
      payload: {
        customerName: 'ABC School (Sample)', contactName: 'Ms Chan (Sample)',
        customerAddress: 'Sample School Address',
        items: [
          { id: qItem1, name: 'Guitar Ensemble Course (Sample)',
            remarks: 'Weekly group lessons; 21 lessons in total.',
            feeCents: 96000, unit: '每堂', quantity: 21, quotationItemId: null, catalogItemId: null },
          { id: qItem2, name: 'Individual Guitar Lessons (Sample)',
            remarks: 'Weekly individual lessons; 21 lessons in total.',
            feeCents: 135000, unit: '每堂', quantity: 21, quotationItemId: null, catalogItemId: null }
        ],
        clauses: L.defaultClauses(settings)
      },
      snapshot: null
    };
    quotation.snapshot = demoSnapshot(quotation, settings);
    var invoice = {
      id: uuid(), docType: 'invoice', status: 'issued', number: 1,
      numberLabel: 'I000001', docDate: '2026-11-30', dueDate: '2026-12-14',
      validUntil: null, customerId: custId, quotationId: quotation.id,
      totalCents: 1251000, internalNotes: '', issueKey: 'demo-i1',
      chequeStatus: null, issuedAt: nowIso(), voidedAt: null, voidReason: null,
      createdAt: nowIso(), updatedAt: nowIso(),
      payload: {
        customerName: 'ABC School (Sample)', contactName: 'Ms Chan (Sample)',
        customerAddress: 'Sample School Address', printQuotationNumber: false,
        paymentTerms: settings.paymentTerms,
        items: [
          { id: uuid(), name: 'Individual Guitar Lessons (Sample)',
            remarks: 'November 2026: 5 lessons conducted as scheduled.',
            feeCents: 135000, unit: '每堂', quantity: 5, quotationItemId: qItem2, catalogItemId: null },
          { id: uuid(), name: 'Guitar Ensemble Course (Sample)',
            remarks: 'November 2026: 6 group lessons conducted as scheduled.',
            feeCents: 96000, unit: '每堂', quantity: 6, quotationItemId: qItem1, catalogItemId: null }
        ]
      },
      snapshot: null
    };
    invoice.snapshot = demoSnapshot(invoice, settings);
    return {
      settings: settings,
      counters: { quotation: 2, invoice: 2, receipt: 1 },
      customers: customers, catalogItems: catalogItems, presets: [],
      documents: [quotation, invoice], allocations: [], attachments: [],
      audit: []
    };
  }
  function demoSnapshot(doc, settings) {
    return Object.assign(clone(doc.payload), {
      docType: doc.docType, number: doc.number, numberLabel: doc.numberLabel,
      docDate: doc.docDate, dueDate: doc.dueDate, validUntil: doc.validUntil,
      totalCents: doc.totalCents,
      company: Object.assign(clone(settings), {
        logoUrl: settings.logoDataUrl || null,
        signatureUrl: settings.signatureDataUrl || null,
        stampUrl: settings.stampDataUrl || null
      }),
      issuedAt: nowIso()
    });
  }

  var DemoStore = {
    mode: 'demo',
    state: null,
    load: function () {
      try {
        var raw = localStorage.getItem(DEMO_KEY);
        this.state = raw ? JSON.parse(raw) : demoSeed();
      } catch (e) { this.state = demoSeed(); }
      this.persist();
      return Promise.resolve(this.state);
    },
    persist: function () {
      try { localStorage.setItem(DEMO_KEY, JSON.stringify(this.state)); } catch (e) {}
    },
    resetDemo: function () {
      this.state = demoSeed(); this.persist();
      return Promise.resolve(this.state);
    },
    saveSettings: function (settings) {
      this.state.settings = clone(settings); this.persist();
      return Promise.resolve();
    },
    upsert: function (listName, obj) {
      var list = this.state[listName];
      var i = list.findIndex(function (x) { return x.id === obj.id; });
      obj.updatedAt = nowIso();
      if (i >= 0) list[i] = clone(obj); else list.push(clone(obj));
      this.persist();
      return Promise.resolve(clone(obj));
    },
    saveCustomer: function (c) { return this.upsert('customers', c); },
    saveCatalogItem: function (c) { return this.upsert('catalogItems', c); },
    savePreset: function (p) { return this.upsert('presets', p); },
    deletePreset: function (id) {
      this.state.presets = this.state.presets.filter(function (p) { return p.id !== id; });
      this.persist(); return Promise.resolve();
    },
    saveDraft: function (doc, expectedUpdatedAt) {
      var existing = this.state.documents.find(function (d) { return d.id === doc.id; });
      if (existing && expectedUpdatedAt && existing.updatedAt !== expectedUpdatedAt) {
        var err = new Error('草稿已被另一部裝置修改'); err.code = 'CONFLICT';
        return Promise.reject(err);
      }
      if (existing && existing.status !== 'draft') {
        return Promise.reject(new Error('已發出文件唔可以修改'));
      }
      doc.updatedAt = nowIso();
      if (existing) Object.assign(existing, clone(doc));
      else this.state.documents.push(clone(doc));
      this.persist();
      return Promise.resolve(clone(doc));
    },
    deleteDraft: function (id) {
      this.state.documents = this.state.documents.filter(function (d) {
        return !(d.id === id && d.status === 'draft');
      });
      this.persist(); return Promise.resolve();
    },
    issue: function (doc) {
      var self = this;
      var existing = this.state.documents.find(function (d) { return d.id === doc.id; });
      if (existing && existing.status !== 'draft') {
        if (existing.issueKey === doc.issueKey) return Promise.resolve(clone(existing));
        return Promise.reject(new Error('文件已經發出'));
      }
      var check = L.validateDocument(doc, {
        settings: this.state.settings, documents: this.state.documents,
        allocations: this.state.allocations, today: L.todayIso()
      });
      if (check.errors.length) return Promise.reject(new Error(check.errors.join('；')));
      var number = this.state.counters[doc.docType]++;
      doc.number = number;
      doc.numberLabel = L.numberLabel(doc.docType, number);
      doc.totalCents = check.totalCents;
      doc.status = 'issued';
      doc.issuedAt = nowIso();
      if (doc.docType === 'receipt' && doc.payload.paymentMethod === 'cheque') {
        doc.chequeStatus = 'pending';
      }
      doc.snapshot = demoSnapshot(doc, this.state.settings);
      doc.updatedAt = nowIso();
      if (existing) Object.assign(existing, clone(doc));
      else this.state.documents.push(clone(doc));
      (doc.payload.allocations || []).forEach(function (a) {
        self.state.allocations.push({
          id: uuid(), receiptId: doc.id, invoiceId: a.invoiceId,
          amountCents: a.amountCents, createdAt: nowIso()
        });
      });
      this.state.audit.push({ id: uuid(), documentId: doc.id, action: 'issued',
        detail: { number_label: doc.numberLabel }, createdAt: nowIso() });
      this.persist();
      return Promise.resolve(clone(doc));
    },
    voidDocument: function (id, reason) {
      var doc = this.state.documents.find(function (d) { return d.id === id; });
      if (!doc) return Promise.reject(new Error('文件唔存在'));
      if (doc.docType === 'invoice') {
        var active = L.activeAllocations(this.state.documents, this.state.allocations)
          .some(function (a) { return a.invoiceId === id; });
        if (active) return Promise.reject(new Error('Invoice 有未作廢 Receipt，要先作廢 Receipt'));
      }
      doc.status = 'void'; doc.voidedAt = nowIso(); doc.voidReason = reason || '';
      doc.updatedAt = nowIso();
      this.state.audit.push({ id: uuid(), documentId: id, action: 'voided',
        detail: { reason: reason || '' }, createdAt: nowIso() });
      this.persist();
      return Promise.resolve(clone(doc));
    },
    setQuotationStatus: function (id, status) {
      var doc = this.state.documents.find(function (d) { return d.id === id; });
      if (!doc) return Promise.reject(new Error('文件唔存在'));
      doc.status = status; doc.updatedAt = nowIso(); this.persist();
      return Promise.resolve(clone(doc));
    },
    setChequeStatus: function (id, status) {
      var doc = this.state.documents.find(function (d) { return d.id === id; });
      if (!doc) return Promise.reject(new Error('文件唔存在'));
      doc.chequeStatus = status; doc.updatedAt = nowIso(); this.persist();
      return Promise.resolve(clone(doc));
    },
    setNextNumber: function (docType, next) {
      var maxUsed = 0;
      this.state.documents.forEach(function (d) {
        if (d.docType === docType && d.number) maxUsed = Math.max(maxUsed, d.number);
      });
      if (next <= maxUsed) return Promise.reject(new Error('編號已經用過'));
      if (maxUsed > 0 && next < this.state.counters[docType]) {
        return Promise.reject(new Error('編號唔可以倒退'));
      }
      this.state.counters[docType] = next; this.persist();
      return Promise.resolve(next);
    },
    uploadImage: function (kind, file) {
      var self = this;
      return trimImageFile(file).then(readAsDataUrl).then(function (dataUrl) {
        if (dataUrl.length > 1500000) throw new Error('Demo 圖片太大，請用細過約 1MB 嘅圖');
        self.state.settings[kind + 'DataUrl'] = dataUrl;
        self.state.settings[kind + 'Path'] = 'demo-' + kind;
        self.persist();
        return self.state.settings[kind + 'Path'];
      });
    },
    resolveImageUrl: function (path) {
      if (!path) return Promise.resolve(null);
      var s = this.state.settings;
      if (path === s.logoPath) return Promise.resolve(s.logoDataUrl || null);
      if (path === s.signaturePath) return Promise.resolve(s.signatureDataUrl || null);
      if (path === s.stampPath) return Promise.resolve(s.stampDataUrl || null);
      return Promise.resolve(null);
    },
    uploadAttachment: function (documentId, file) {
      var self = this;
      return readAsDataUrl(file).then(function (dataUrl) {
        if (dataUrl.length > 2500000) throw new Error('Demo 附件太大（約 1.8MB 上限）');
        var att = { id: uuid(), documentId: documentId, customerId: null,
          storagePath: 'demo-attachment-' + uuid(), fileName: file.name,
          mimeType: file.type, sizeBytes: file.size, dataUrl: dataUrl,
          createdAt: nowIso() };
        self.state.attachments.push(att); self.persist();
        return clone(att);
      });
    },
    deleteAttachment: function (att) {
      this.state.attachments = this.state.attachments.filter(function (a) { return a.id !== att.id; });
      this.persist(); return Promise.resolve();
    },
    attachmentUrl: function (att) { return Promise.resolve(att.dataUrl || null); }
  };
  function readAsDataUrl(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  /* ================= Supabase ================= */
  var BASE = (cfg.supabaseUrl || '').replace(/\/$/, '');
  var APIKEY = cfg.supabaseAnonKey || '';
  var SESSION_KEY = 'dl-documents-session';

  function settingsFromRow(r) {
    if (!r) return defaultSettings();
    return {
      companyName: r.company_name, address: r.address, email: r.email, phone: r.phone,
      paymentTerms: r.payment_terms, payableTo: r.payable_to,
      bankName: r.bank_name, bankAccount: r.bank_account,
      ownerName: r.owner_name, ownerTitle: r.owner_title, brNumber: r.br_number,
      logoPath: r.logo_path, signaturePath: r.signature_path, stampPath: r.stamp_path,
      quotationValidityDays: r.quotation_validity_days, invoiceDueDays: r.invoice_due_days
    };
  }
  function settingsToRow(s, uid) {
    return {
      owner_id: uid, company_name: s.companyName, address: s.address, email: s.email,
      phone: s.phone, payment_terms: s.paymentTerms, payable_to: s.payableTo,
      bank_name: s.bankName, bank_account: s.bankAccount,
      owner_name: s.ownerName, owner_title: s.ownerTitle, br_number: s.brNumber,
      logo_path: s.logoPath, signature_path: s.signaturePath, stamp_path: s.stampPath,
      quotation_validity_days: s.quotationValidityDays, invoice_due_days: s.invoiceDueDays
    };
  }
  function customerFromRow(r) {
    return { id: r.id, name: r.name, contactName: r.contact_name, address: r.address,
      defaultClauses: r.default_clauses, defaultDueDays: r.default_due_days,
      defaultPaymentMethod: r.default_payment_method, internalNotes: r.internal_notes,
      archived: r.archived, createdAt: r.created_at, updatedAt: r.updated_at };
  }
  function docFromRow(r) {
    return { id: r.id, docType: r.doc_type, status: r.status, number: r.number,
      numberLabel: r.number_label, docDate: r.doc_date, dueDate: r.due_date,
      validUntil: r.valid_until, customerId: r.customer_id, quotationId: r.quotation_id,
      totalCents: Number(r.total_cents), payload: r.payload || {}, snapshot: r.snapshot,
      internalNotes: r.internal_notes, issueKey: r.issue_key,
      chequeStatus: r.cheque_status, issuedAt: r.issued_at, voidedAt: r.voided_at,
      voidReason: r.void_reason, createdAt: r.created_at, updatedAt: r.updated_at };
  }
  function docToRow(d, uid) {
    return { id: d.id, owner_id: uid, doc_type: d.docType, status: 'draft',
      doc_date: d.docDate || null, due_date: d.dueDate || null,
      valid_until: d.validUntil || null, customer_id: d.customerId || null,
      quotation_id: d.quotationId || null, total_cents: d.totalCents || 0,
      payload: d.payload || {}, internal_notes: d.internalNotes || '',
      issue_key: d.issueKey || null };
  }

  var SupabaseStore = {
    mode: 'supabase',
    state: null,
    session: null,
    initSession: function () {
      try { this.session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); }
      catch (e) { this.session = null; }
      return this.session;
    },
    saveSession: function (s) {
      this.session = s;
      try {
        if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
        else localStorage.removeItem(SESSION_KEY);
      } catch (e) {}
    },
    _fetch: function (path, opts) {
      opts = opts || {};
      var headers = { apikey: APIKEY, 'Content-Type': 'application/json' };
      if (opts.auth && this.session) headers.Authorization = 'Bearer ' + this.session.access_token;
      if (opts.prefer) headers.Prefer = opts.prefer;
      return fetch(BASE + path, {
        method: opts.method || 'GET', headers: headers,
        body: opts.body != null ? JSON.stringify(opts.body) : undefined
      }).then(function (res) {
        return res.text().then(function (text) {
          var data = null;
          try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
          if (!res.ok) {
            var msg = (data && (data.message || data.msg || data.error_description || data.error)) ||
              ('HTTP ' + res.status);
            var err = new Error(msg); err.status = res.status; err.data = data;
            throw err;
          }
          return data;
        });
      });
    },
    signIn: function (email, password) {
      var self = this;
      return this._fetch('/auth/v1/token?grant_type=password', {
        method: 'POST', body: { email: email, password: password }
      }).then(function (data) {
        self.saveSession({
          access_token: data.access_token, refresh_token: data.refresh_token,
          expires_at: data.expires_at, user: data.user
        });
        return self.session;
      });
    },
    signOut: function () {
      var self = this;
      return this._fetch('/auth/v1/logout', { method: 'POST', auth: true, body: {} })
        .catch(function () {})
        .then(function () { self.saveSession(null); self.state = null; });
    },
    refreshIfNeeded: function () {
      var self = this;
      if (!this.session) return Promise.resolve(null);
      if (this.session.expires_at && this.session.expires_at * 1000 > Date.now() + 60000) {
        return Promise.resolve(this.session);
      }
      return this._fetch('/auth/v1/token?grant_type=refresh_token', {
        method: 'POST', body: { refresh_token: this.session.refresh_token }
      }).then(function (data) {
        self.saveSession({
          access_token: data.access_token, refresh_token: data.refresh_token,
          expires_at: data.expires_at, user: data.user
        });
        return self.session;
      }).catch(function () { self.saveSession(null); return null; });
    },
    uid: function () { return this.session && this.session.user && this.session.user.id; },
    load: function () {
      var self = this;
      return this.refreshIfNeeded().then(function (session) {
        if (!session) throw new Error('NOT_SIGNED_IN');
        return self._fetch('/rest/v1/rpc/dl_ensure_setup', {
          method: 'POST', auth: true, body: {}
        });
      }).then(function () {
        var tables = [
          ['dl_settings', ''], ['dl_counters', ''], ['dl_customers', '&order=name.asc'],
          ['dl_catalog_items', '&order=name.asc'], ['dl_remark_presets', '&order=name.asc'],
          ['dl_documents', '&order=created_at.asc'],
          ['dl_payment_allocations', ''], ['dl_attachments', '&order=created_at.asc'],
          ['dl_audit_log', '&order=created_at.asc']
        ];
        return Promise.all(tables.map(function (t) {
          return self._fetch('/rest/v1/' + t[0] + '?select=*' + t[1], { auth: true });
        }));
      }).then(function (rows) {
        var counters = { quotation: 1, invoice: 1, receipt: 1 };
        rows[1].forEach(function (r) { counters[r.doc_type] = r.next_number; });
        self.state = {
          settings: settingsFromRow(rows[0][0]),
          counters: counters,
          customers: rows[2].map(customerFromRow),
          catalogItems: rows[3].map(function (r) {
            return { id: r.id, name: r.name, remarks: r.remarks,
              feeCents: Number(r.fee_cents), unit: r.unit, archived: r.archived,
              createdAt: r.created_at, updatedAt: r.updated_at };
          }),
          presets: rows[4].map(function (r) {
            return { id: r.id, name: r.name, clauses: r.clauses,
              createdAt: r.created_at, updatedAt: r.updated_at };
          }),
          documents: rows[5].map(docFromRow),
          allocations: rows[6].map(function (r) {
            return { id: r.id, receiptId: r.receipt_id, invoiceId: r.invoice_id,
              amountCents: Number(r.amount_cents), createdAt: r.created_at };
          }),
          attachments: rows[7].map(function (r) {
            return { id: r.id, documentId: r.document_id, customerId: r.customer_id,
              storagePath: r.storage_path, fileName: r.file_name,
              mimeType: r.mime_type, sizeBytes: Number(r.size_bytes),
              createdAt: r.created_at };
          }),
          audit: rows[8].map(function (r) {
            return { id: r.id, documentId: r.document_id, action: r.action,
              detail: r.detail, createdAt: r.created_at };
          })
        };
        if (!self.state.settings.paymentTerms) {
          self.state.settings.paymentTerms = L.defaultPaymentTerms(self.state.settings);
        }
        return self.state;
      });
    },
    saveSettings: function (settings) {
      var self = this;
      return this._fetch('/rest/v1/dl_settings?on_conflict=owner_id', {
        method: 'POST', auth: true, prefer: 'resolution=merge-duplicates,return=representation',
        body: settingsToRow(settings, this.uid())
      }).then(function () { self.state.settings = clone(settings); });
    },
    _upsert: function (table, row) {
      return this._fetch('/rest/v1/' + table + '?on_conflict=id', {
        method: 'POST', auth: true, prefer: 'resolution=merge-duplicates,return=representation',
        body: row
      }).then(function (rows) { return rows[0]; });
    },
    saveCustomer: function (c) {
      var self = this;
      return this._upsert('dl_customers', {
        id: c.id, owner_id: this.uid(), name: c.name, contact_name: c.contactName || '',
        address: c.address || '', default_clauses: c.defaultClauses || null,
        default_due_days: c.defaultDueDays, default_payment_method: c.defaultPaymentMethod,
        internal_notes: c.internalNotes || '', archived: !!c.archived
      }).then(function (row) {
        var saved = customerFromRow(row);
        var i = self.state.customers.findIndex(function (x) { return x.id === saved.id; });
        if (i >= 0) self.state.customers[i] = saved; else self.state.customers.push(saved);
        return saved;
      });
    },
    saveCatalogItem: function (c) {
      var self = this;
      return this._upsert('dl_catalog_items', {
        id: c.id, owner_id: this.uid(), name: c.name, remarks: c.remarks || '',
        fee_cents: c.feeCents || 0, unit: c.unit || '每堂', archived: !!c.archived
      }).then(function (row) {
        var saved = { id: row.id, name: row.name, remarks: row.remarks,
          feeCents: Number(row.fee_cents), unit: row.unit, archived: row.archived,
          createdAt: row.created_at, updatedAt: row.updated_at };
        var i = self.state.catalogItems.findIndex(function (x) { return x.id === saved.id; });
        if (i >= 0) self.state.catalogItems[i] = saved; else self.state.catalogItems.push(saved);
        return saved;
      });
    },
    savePreset: function (p) {
      var self = this;
      return this._upsert('dl_remark_presets', {
        id: p.id, owner_id: this.uid(), name: p.name, clauses: p.clauses || []
      }).then(function (row) {
        var saved = { id: row.id, name: row.name, clauses: row.clauses,
          createdAt: row.created_at, updatedAt: row.updated_at };
        var i = self.state.presets.findIndex(function (x) { return x.id === saved.id; });
        if (i >= 0) self.state.presets[i] = saved; else self.state.presets.push(saved);
        return saved;
      });
    },
    deletePreset: function (id) {
      var self = this;
      return this._fetch('/rest/v1/dl_remark_presets?id=eq.' + id, {
        method: 'DELETE', auth: true, prefer: 'return=minimal'
      }).then(function () {
        self.state.presets = self.state.presets.filter(function (p) { return p.id !== id; });
      });
    },
    saveDraft: function (doc, expectedUpdatedAt) {
      var self = this;
      var existing = this.state.documents.find(function (d) { return d.id === doc.id; });
      var row = docToRow(doc, this.uid());
      if (!existing) {
        return this._fetch('/rest/v1/dl_documents', {
          method: 'POST', auth: true, prefer: 'return=representation', body: row
        }).then(function (rows) {
          var saved = docFromRow(rows[0]);
          self.state.documents.push(saved);
          return clone(saved);
        });
      }
      var path = '/rest/v1/dl_documents?id=eq.' + doc.id + '&status=eq.draft';
      if (expectedUpdatedAt) path += '&updated_at=eq.' + encodeURIComponent(expectedUpdatedAt);
      return this._fetch(path, {
        method: 'PATCH', auth: true, prefer: 'return=representation', body: row
      }).then(function (rows) {
        if (!rows.length) {
          var err = new Error('草稿已被另一部裝置修改，或者已經發出');
          err.code = 'CONFLICT';
          throw err;
        }
        var saved = docFromRow(rows[0]);
        var i = self.state.documents.findIndex(function (d) { return d.id === saved.id; });
        if (i >= 0) self.state.documents[i] = saved;
        return clone(saved);
      });
    },
    deleteDraft: function (id) {
      var self = this;
      return this._fetch('/rest/v1/dl_documents?id=eq.' + id + '&status=eq.draft', {
        method: 'DELETE', auth: true, prefer: 'return=minimal'
      }).then(function () {
        self.state.documents = self.state.documents.filter(function (d) { return d.id !== id; });
      });
    },
    _rpc: function (name, body) {
      return this._fetch('/rest/v1/rpc/' + name, { method: 'POST', auth: true, body: body });
    },
    issue: function (doc) {
      var self = this;
      if (!doc.issueKey) doc.issueKey = uuid();
      return this.saveDraft(doc, doc.updatedAt).catch(function (err) {
        // 如果草稿已經發出（重試），saveDraft 會 conflict；直接 call RPC 冪等回傳
        if (err.code === 'CONFLICT') return null;
        throw err;
      }).then(function () {
        return self._rpc('dl_issue_document', {
          p_document_id: doc.id, p_issue_key: doc.issueKey
        });
      }).then(function () { return self.load(); })
        .then(function (state) {
          return clone(state.documents.find(function (d) { return d.id === doc.id; }));
        });
    },
    voidDocument: function (id, reason) {
      var self = this;
      return this._rpc('dl_void_document', { p_document_id: id, p_reason: reason || '' })
        .then(function () { return self.load(); });
    },
    setQuotationStatus: function (id, status) {
      var self = this;
      return this._rpc('dl_set_quotation_status', { p_document_id: id, p_status: status })
        .then(function () { return self.load(); });
    },
    setChequeStatus: function (id, status) {
      var self = this;
      return this._rpc('dl_set_cheque_status', { p_document_id: id, p_status: status })
        .then(function () { return self.load(); });
    },
    setNextNumber: function (docType, next) {
      var self = this;
      return this._rpc('dl_set_next_number', { p_doc_type: docType, p_next: next })
        .then(function () { self.state.counters[docType] = next; return next; });
    },
    _uploadObject: function (path, file) {
      var self = this;
      return this.refreshIfNeeded().then(function () {
        return fetch(BASE + '/storage/v1/object/dl-private/' + path, {
          method: 'POST',
          headers: {
            apikey: APIKEY,
            Authorization: 'Bearer ' + self.session.access_token,
            'Content-Type': file.type || 'application/octet-stream',
            'x-upsert': 'false'
          },
          body: file
        });
      }).then(function (res) {
        if (!res.ok) {
          return res.text().then(function (t) { throw new Error('上載失敗：' + t.slice(0, 200)); });
        }
        return path;
      });
    },
    uploadImage: function (kind, file) {
      var self = this;
      return trimImageFile(file).then(function (trimmed) {
        var ext = ((trimmed.name || '').split('.').pop() || 'png')
          .toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
        // 每次上載用新路徑，舊文件快照指住舊圖，唔會跟住變
        var path = self.uid() + '/' + kind + '-' + uuid() + '.' + ext;
        return self._uploadObject(path, trimmed);
      });
    },
    resolveImageUrl: function (path) {
      if (!path) return Promise.resolve(null);
      var self = this;
      return this.refreshIfNeeded().then(function () {
        return self._fetch('/storage/v1/object/sign/dl-private/' + path, {
          method: 'POST', auth: true, body: { expiresIn: 3600 }
        });
      }).then(function (data) {
        return BASE + '/storage/v1' + data.signedURL;
      }).catch(function () { return null; });
    },
    uploadAttachment: function (documentId, file) {
      var self = this;
      var safeName = file.name.replace(/[^\w.\- ]/g, '_');
      var path = this.uid() + '/attachments/' + uuid() + '-' + safeName;
      return this._uploadObject(path, file).then(function () {
        return self._fetch('/rest/v1/dl_attachments', {
          method: 'POST', auth: true, prefer: 'return=representation',
          body: { owner_id: self.uid(), document_id: documentId, storage_path: path,
                  file_name: file.name, mime_type: file.type, size_bytes: file.size }
        });
      }).then(function (rows) {
        var r = rows[0];
        var att = { id: r.id, documentId: r.document_id, customerId: r.customer_id,
          storagePath: r.storage_path, fileName: r.file_name, mimeType: r.mime_type,
          sizeBytes: Number(r.size_bytes), createdAt: r.created_at };
        self.state.attachments.push(att);
        return clone(att);
      });
    },
    deleteAttachment: function (att) {
      var self = this;
      return this._fetch('/rest/v1/dl_attachments?id=eq.' + att.id, {
        method: 'DELETE', auth: true, prefer: 'return=minimal'
      }).then(function () {
        return fetch(BASE + '/storage/v1/object/dl-private/' + att.storagePath, {
          method: 'DELETE',
          headers: { apikey: APIKEY, Authorization: 'Bearer ' + self.session.access_token }
        }).catch(function () {});
      }).then(function () {
        self.state.attachments = self.state.attachments.filter(function (a) { return a.id !== att.id; });
      });
    },
    attachmentUrl: function (att) { return this.resolveImageUrl(att.storagePath); }
  };

  root.DLData = {
    DEMO: DEMO,
    CONFIGURED: CONFIGURED,
    store: DEMO ? DemoStore : (CONFIGURED ? SupabaseStore : null),
    uuid: uuid,
    defaultSettings: defaultSettings
  };
})(typeof self !== 'undefined' ? self : this);
