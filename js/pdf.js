/* DL 文件小工具 — A4 PDF 版面渲染 + 確定性分頁。
   版面跟 Dennis 嘅 template / sample：
   第一頁完整頁首，之後簡化頁首 + 重複表格標題，Page X of Y，
   Continued on next page，總數只喺最後，簽名區塊唔切開、唔孤零零一頁。
   預覽同列印用同一份 DOM，內容一致。 */
(function (root) {
  'use strict';
  var L = root.DLLogic;

  var PAGE_W = 210, PAGE_H = 297, MARGIN = 15;
  var CONTENT_W = PAGE_W - MARGIN * 2;              // 180mm
  var PAD_TOP = 12, PAD_BOTTOM = 14;                // .pdf-page padding (mm)
  var CONTENT_H = PAGE_H - PAD_TOP - PAD_BOTTOM;    // 271mm
  var FOOTER_RESERVE = 6;                           // footer/Continued 預留
  var BASE_FONT_PT = 10;
  // Auto-fit：逐個縮放試，揀第一個入到一頁嘅；全部唔得就用最細嗰個分頁
  var FIT_SCALES = [1, 0.95, 0.90, 0.85, 0.80];

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  // 多行文字：保留手動換行，連續空格保留（條款縮排）
  function escMultiline(s) {
    return esc(s).replace(/ /g, function (m, offset, str) {
      return (offset === 0 || str[offset - 1] === '\n' || str[offset - 1] === ' ')
        ? '&nbsp;' : ' ';
    }).replace(/\n/g, '<br>');
  }

  function itemHtml(it, idx) {
    var unitNote = it.unit && it.unit !== '每堂'
      ? '<div class="pdf-unit">/ ' + esc(it.unit) + '</div>' : '';
    return '<div class="pdf-item">' +
      '<div class="pdf-item-main"><div class="pdf-item-name">' + (idx + 1) + '. ' +
        esc(it.name) + '</div>' +
        (it.remarks ? '<div class="pdf-item-remarks">' + escMultiline(it.remarks) + '</div>' : '') +
      '</div>' +
      '<div class="pdf-col-fee">' + L.fmtMoney(it.feeCents) + unitNote + '</div>' +
      '<div class="pdf-col-qty">' + L.fmtQty(it.quantity) + '</div>' +
      '<div class="pdf-col-amt">' + L.fmtMoney(L.itemAmountCents(it)) + '</div>' +
      '</div>';
  }

  function allocRowHtml(a) {
    return '<div class="pdf-item">' +
      '<div class="pdf-item-main"><div class="pdf-item-name">' + esc(a.numberLabel) + '</div>' +
        '<div class="pdf-item-remarks">' + esc(L.fmtDateLong(a.docDate)) +
        ' · Invoice Total ' + L.fmtMoney(a.totalCents) + '</div></div>' +
      '<div class="pdf-col-fee">' + L.fmtMoney(a.amountCents) + '</div>' +
      '<div class="pdf-col-qty"></div>' +
      '<div class="pdf-col-amt">' + L.fmtMoney(a.outstandingAfterCents) + '</div>' +
      '</div>';
  }

  function clauseHtml(clause, idx, continued) {
    return '<div class="pdf-clause">' +
      '<div class="pdf-clause-title">' + (idx + 1) + '. ' + esc(clause.title) +
        (continued ? ' (continued)' : '') + '</div>' +
      '<div class="pdf-clause-body">' + escMultiline(clause.body) + '</div></div>';
  }

  function paymentBlockHtml(view) {
    var lines = [];
    var method = view.paymentMethod || 'bank_transfer';
    lines.push('Payment method: ' + (L.PAYMENT_LABELS[method] || method));
    if (method === 'cheque') {
      lines.push('Cheque No.: ' + (view.chequeNo || ''));
      lines.push('Bank: ' + (view.chequeBank || ''));
    }
    if (view.referenceNo && method !== 'cheque') {
      lines.push('Reference No.: ' + view.referenceNo);
    }
    var html = '<div class="pdf-payment">' +
      lines.map(function (s) { return '<div>' + esc(s) + '</div>'; }).join('') +
      '<div class="pdf-received">Received with thanks the sum of<br>' +
        esc(L.amountInWords(view.totalCents)) +
        ' (HK' + L.fmtMoney(view.totalCents) + ').</div>';
    if (view.outstandingAfterCents != null) {
      if (view.outstandingAfterCents > 0) {
        html += '<div>This is a part payment. Outstanding balance: ' +
          L.fmtMoney(view.outstandingAfterCents) + '.</div>';
      } else {
        html += '<div>Settled in full.</div>';
      }
    }
    if (method === 'cheque') {
      html += '<div>This receipt is issued subject to cheque clearance.</div>';
    }
    return html + '</div>';
  }

  function signatureHtml(view, scale) {
    var c = view.company || {};
    scale = scale || 1;
    // 簽名空白跟縮放縮，但有下限，唔好細到簽唔到名
    var baseMm = view.docType === 'quotation' ? 40 : 30;
    var minMm = view.docType === 'quotation' ? 30 : 22;
    var blankMm = Math.max(minMm, Math.round(baseMm * scale * 10) / 10);
    var imgs = '';
    if (c.stampUrl) imgs += '<img class="pdf-stamp" src="' + esc(c.stampUrl) + '" alt="">';
    if (c.signatureUrl) imgs += '<img class="pdf-signature-img" src="' + esc(c.signatureUrl) + '" alt="">';
    return '<div class="pdf-signature">' +
      '<div class="pdf-signature-blank" style="height:' + blankMm + 'mm">' + imgs + '</div>' +
      '<div class="pdf-signature-line"></div>' +
      '<div class="pdf-owner-name">' + esc(c.ownerName || '') + '</div>' +
      '<div class="pdf-owner-title">' + esc(c.ownerTitle || 'Owner') + '</div></div>';
  }

  function totalHtml(view) {
    if (view.docType === 'receipt' && view.receiptSummary) {
      var s = view.receiptSummary;
      return '<div class="pdf-total-block">' +
        '<div class="pdf-total-row"><span>Invoice Total</span><strong>' + L.fmtMoney(s.invoiceTotalCents) + '</strong></div>' +
        '<div class="pdf-total-row small"><span>Previously Paid</span><span>' + L.fmtMoney(s.previouslyPaidCents) + '</span></div>' +
        '<div class="pdf-total-row"><span>Received This Time</span><strong>' + L.fmtMoney(s.receivedCents) + '</strong></div>' +
        '<div class="pdf-total-row"><span>Outstanding Balance</span><strong>' + L.fmtMoney(s.outstandingCents) + '</strong></div>' +
        '</div>';
    }
    var label = view.docType === 'receipt' ? 'Received This Time' : '總數';
    return '<div class="pdf-total-block"><div class="pdf-total-row">' +
      '<span>' + label + '</span><strong>' + L.fmtMoney(view.totalCents) + '</strong></div></div>';
  }

  // 將 view 拆成 blocks（未量度高度）
  function buildBlocks(view, scale) {
    var blocks = [];
    var multiAlloc = view.docType === 'receipt' && view.allocations && view.allocations.length > 1;
    if (multiAlloc) {
      view.allocations.forEach(function (a, i) {
        blocks.push({ id: 'alloc-' + i, kind: 'item', html: allocRowHtml(a) });
      });
    } else {
      (view.items || []).forEach(function (it, i) {
        blocks.push({ id: 'item-' + i, kind: 'item', html: itemHtml(it, i),
                      itemIndex: i, item: it });
      });
    }
    blocks.push({ id: 'total', kind: 'total', html: totalHtml(view) });
    if (view.docType === 'quotation') {
      (view.clauses || []).forEach(function (c, i) {
        blocks.push({ id: 'clause-' + i, kind: 'clause', html: clauseHtml(c, i),
                      clauseIndex: i, clause: c });
      });
    } else if (view.docType === 'invoice') {
      if (view.paymentTerms) {
        blocks.push({ id: 'payment', kind: 'payment',
          html: '<div class="pdf-payment"><div class="pdf-payment-title">Payment Terms:</div>' +
            '<div>' + escMultiline(view.paymentTerms) + '</div></div>' });
      }
    } else if (view.docType === 'receipt') {
      blocks.push({ id: 'payment', kind: 'payment', html: paymentBlockHtml(view) });
    }
    blocks.push({ id: 'signature', kind: 'signature', html: signatureHtml(view, scale) });
    return blocks;
  }

  function makeProbe(scale) {
    var probe = document.createElement('div');
    probe.className = 'pdf-measure';
    probe.style.width = CONTENT_W + 'mm';
    probe.style.fontSize = (BASE_FONT_PT * (scale || 1)) + 'pt';
    document.body.appendChild(probe);
    return probe;
  }

  function measureHeights(blocks, scale) {
    var probe = makeProbe(scale);
    var pxPerMm = 96 / 25.4;
    blocks.forEach(function (b) {
      probe.innerHTML = b.html;
      var el = probe.firstElementChild;
      if (!el) { b.height = 10; return; }
      // rect 唔計 margin，要加返，唔好低估 clause/payment/signature 間距
      var cs = window.getComputedStyle(el);
      var margins = (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
      b.height = (el.getBoundingClientRect().height + margins) / pxPerMm;
    });
    document.body.removeChild(probe);
    return blocks;
  }

  // 超高 block（長過一頁）按行拆細，唔截斷內容
  function splitTallBlocks(blocks, scale, contCap) {
    var out = [];
    blocks.forEach(function (b) {
      if (b.height <= contCap - 5 || b.kind === 'signature' || b.kind === 'total') {
        out.push(b); return;
      }
      if (b.kind === 'clause' && b.clause) {
        var lines = String(b.clause.body || '').split('\n');
        var chunk = [], part = 0;
        function flush() {
          if (!chunk.length) return;
          out.push({ id: b.id + '-' + part, kind: 'clause',
            html: clauseHtml({ title: b.clause.title, body: chunk.join('\n') },
                             b.clauseIndex, part > 0),
            clauseIndex: b.clauseIndex });
          chunk = []; part++;
        }
        lines.forEach(function (line) {
          // 一行本身超長：按字數再斬（量度時會自動換行，呢度粗略估）
          var pieces = [];
          var rest = line;
          while (rest.length > 220) { pieces.push(rest.slice(0, 220)); rest = rest.slice(220); }
          pieces.push(rest);
          pieces.forEach(function (piece) {
            chunk.push(piece);
            var trial = [{ html: clauseHtml({ title: b.clause.title, body: chunk.join('\n') }, b.clauseIndex) }];
            measureHeights(trial, scale);
            if (trial[0].height > contCap - 10 && chunk.length > 1) {
              chunk.pop(); flush(); chunk.push(piece);
            }
          });
        });
        flush();
        return;
      }
      if (b.kind === 'item' && b.item) {
        var remarksLines = String(b.item.remarks || '').split('\n');
        var first = Object.assign({}, b.item, { remarks: remarksLines.slice(0, 6).join('\n') });
        out.push({ id: b.id, kind: 'item', html: itemHtml(first, b.itemIndex) });
        var restLines = remarksLines.slice(6);
        var p = 0;
        while (restLines.length) {
          var take = restLines.splice(0, 30);
          out.push({ id: b.id + '-cont-' + (p++), kind: 'item',
            html: '<div class="pdf-item"><div class="pdf-item-main">' +
              '<div class="pdf-item-remarks">' + escMultiline(take.join('\n')) +
              '</div></div></div>' });
        }
        return;
      }
      out.push(b);
    });
    return measureHeights(out, scale);
  }

  function firstHeaderHtml(view) {
    var c = view.company || {};
    var title = L.DOC_TYPES[view.docType].title;
    var right = '<div class="pdf-meta-label">NO.</div><div>' + esc(view.numberLabel || '（草稿）') + '</div>' +
      '<div class="pdf-meta-label">日期</div><div>' + esc(L.fmtDateLong(view.docDate)) + '</div>';
    if (view.docType === 'receipt' && view.correspondingLabel) {
      right += '<div class="pdf-meta-label">Corresponding Invoice NO.</div><div>' +
        esc(view.correspondingLabel) + '</div>';
    }
    if (view.docType === 'invoice' && view.printQuotationNumber && view.quotationNumberLabel) {
      right += '<div class="pdf-meta-label">Quotation NO.</div><div>' +
        esc(view.quotationNumberLabel) + '</div>';
    }
    var companyLines = [c.companyName || 'DL PRODUCTIONS', c.address, c.email, c.phone]
      .filter(function (s) { return s; })
      .map(function (s) { return '<div>' + escMultiline(s) + '</div>'; }).join('');
    return '<div class="pdf-first-header">' +
      '<div class="pdf-header-top">' +
        '<div class="pdf-logo-wrap">' +
          (c.logoUrl ? '<img class="pdf-logo" src="' + esc(c.logoUrl) + '" alt="">'
                     : '<div class="pdf-logo-fallback">DL<br>PRODUCTIONS</div>') +
        '</div>' +
        '<div class="pdf-company">' + companyLines + '</div>' +
        '<div class="pdf-meta">' + right + '</div>' +
      '</div>' +
      '<div class="pdf-title">' + title + '</div>' +
      '<div class="pdf-title-rule"></div>' +
      '<div class="pdf-customer">' +
        '<div class="pdf-customer-main"><div class="pdf-field-label">顧客</div>' +
          '<div class="pdf-customer-name">' + esc(view.customerName || '') + '</div>' +
          (view.customerAddress ? '<div class="pdf-customer-address">' +
            escMultiline(view.customerAddress) + '</div>' : '') +
        '</div>' +
        '<div class="pdf-contact"><div class="pdf-field-label">聯絡人</div>' +
          '<div>' + esc(view.contactName || '') + '</div></div>' +
      '</div></div>';
  }

  function contHeaderHtml(view) {
    var c = view.company || {};
    var title = L.DOC_TYPES[view.docType].title;
    return '<div class="pdf-cont-header">' +
      '<div><div class="pdf-cont-company">' + esc(c.companyName || 'DL PRODUCTIONS') + '</div>' +
      '<div>' + esc(view.customerName || '') + '</div></div>' +
      '<div class="pdf-cont-right"><div class="pdf-cont-title">' + title + ' ' +
        esc(view.numberLabel || '') + ' (continued)</div>' +
      '<div>' + esc(L.fmtDateLong(view.docDate)) + '</div></div></div>' +
      '<div class="pdf-title-rule"></div>';
  }

  function tableHeaderHtml(view) {
    var multiAlloc = view.docType === 'receipt' && view.allocations && view.allocations.length > 1;
    if (multiAlloc) {
      return '<div class="pdf-table-header"><div class="pdf-item-main">Invoice</div>' +
        '<div class="pdf-col-fee">Allocated</div><div class="pdf-col-qty"></div>' +
        '<div class="pdf-col-amt">Outstanding</div></div>';
    }
    var units = {};
    (view.items || []).forEach(function (it) { units[it.unit || '每堂'] = true; });
    var feeLabel = Object.keys(units).length === 1 && units['每堂'] ? '費用（每堂）' : '費用';
    return '<div class="pdf-table-header"><div class="pdf-item-main">產品 / 服務</div>' +
      '<div class="pdf-col-fee">' + feeLabel + '</div>' +
      '<div class="pdf-col-qty">數量</div><div class="pdf-col-amt">金額</div></div>';
  }

  /* render(container, view)
     view 見 app.js buildPdfView。回傳頁數。 */
  function measureHtmlHeight(html, scale) {
    var probe = makeProbe(scale);
    probe.innerHTML = html;
    var h = probe.getBoundingClientRect().height / (96 / 25.4);
    document.body.removeChild(probe);
    return h;
  }

  // 用某個縮放量度全部 block + 頁首，計分頁。回傳 {scale, blocks, plan}
  function planAtScale(view, scale) {
    var contHeaderH = measureHtmlHeight(contHeaderHtml(view), scale);
    var tableHeaderH = measureHtmlHeight(tableHeaderHtml(view), scale);
    var contCap = Math.max(40, CONTENT_H - contHeaderH - tableHeaderH - FOOTER_RESERVE);
    var blocks = splitTallBlocks(measureHeights(buildBlocks(view, scale), scale),
                                 scale, contCap);
    // Remarks 標題（margin 1em + 一行 1.4em）計入第一段 clause，避免低估
    var firstClause = blocks.find(function (b) { return b.kind === 'clause'; });
    if (firstClause) {
      firstClause.height += 2.4 * BASE_FONT_PT * scale * 25.4 / 72;
    }
    var firstHeaderH = measureHtmlHeight(firstHeaderHtml(view), scale);
    var firstCap = Math.max(40, CONTENT_H - firstHeaderH - tableHeaderH - FOOTER_RESERVE);
    var plan = L.planPages(
      blocks.map(function (b) { return { id: b.id, kind: b.kind, height: b.height }; }),
      firstCap, contCap);
    return { scale: scale, blocks: blocks, plan: plan };
  }

  function render(container, view) {
    // Auto-fit：由大至細試縮放，第一個入到一頁就用；全部唔得用最細分頁
    var chosen = null;
    for (var i = 0; i < FIT_SCALES.length; i++) {
      chosen = planAtScale(view, FIT_SCALES[i]);
      if (chosen.plan.length === 1) break;
    }
    var scale = chosen.scale;
    var blocks = chosen.blocks;
    var plan = chosen.plan;
    var byId = {};
    blocks.forEach(function (b) { byId[b.id] = b; });
    var totalPages = plan.length;
    var html = '';
    plan.forEach(function (pageIds, pageIdx) {
      var pageBlocks = pageIds.map(function (id) { return byId[id]; });
      var hasClause = pageBlocks.some(function (b) { return b.kind === 'clause'; });
      var clauseStartedBefore = plan.slice(0, pageIdx).some(function (ids) {
        return ids.some(function (id) { return byId[id].kind === 'clause'; });
      });
      html += '<section class="pdf-page" style="font-size:' +
        (BASE_FONT_PT * scale) + 'pt">';
      if (view.status === 'void') html += '<div class="pdf-void-watermark">VOID</div>';
      html += pageIdx === 0 ? firstHeaderHtml(view) : contHeaderHtml(view);
      var tableHeaderDone = false;
      var remarksHeadingDone = false;
      pageBlocks.forEach(function (b) {
        if (b.kind === 'item' && !tableHeaderDone) {
          html += tableHeaderHtml(view); tableHeaderDone = true;
        }
        if (b.kind === 'clause' && !remarksHeadingDone) {
          html += '<div class="pdf-remarks-heading">' +
            (clauseStartedBefore ? 'Remarks (continued):' : 'Remarks:') + '</div>';
          remarksHeadingDone = true;
        }
        html += b.html;
      });
      if (pageIdx < totalPages - 1) {
        html += '<div class="pdf-continued">Continued on next page →</div>';
      }
      var c = view.company || {};
      html += '<footer class="pdf-footer">' +
        '<div class="pdf-footer-br">' + esc(c.companyName || 'DL PRODUCTIONS') +
          (c.brNumber ? ' (Business Registration: ' + esc(c.brNumber) + ')' : '') + '</div>' +
        (totalPages > 1
          ? '<div class="pdf-footer-page">Page ' + (pageIdx + 1) + ' of ' + totalPages + '</div>'
          : '') +
        '</footer></section>';
    });
    container.innerHTML = '<div class="pdf-pages">' + html + '</div>';
    container.dataset.fitScale = String(scale);
    container.dataset.pages = String(totalPages);
    fitPreview(container);
    return totalPages;
  }

  // 預覽縮放到容器闊度（列印時 CSS 會還原 100%）
  function fitPreview(container) {
    var pages = container.querySelector('.pdf-pages');
    if (!pages) return;
    var available = container.clientWidth || window.innerWidth;
    var pagePx = PAGE_W * 96 / 25.4;
    var scale = Math.min(1, (available - 8) / pagePx);
    pages.style.transform = scale < 1 ? 'scale(' + scale + ')' : '';
    pages.style.transformOrigin = 'top left';
    var pageCount = pages.querySelectorAll('.pdf-page').length;
    pages.style.height = scale < 1
      ? (pageCount * PAGE_H * 96 / 25.4 * scale + pageCount * 16) + 'px' : '';
    pages.style.width = scale < 1 ? (pagePx * scale) + 'px' : '';
  }

  root.DLPdf = { render: render, fitPreview: fitPreview, _buildBlocks: buildBlocks };
})(typeof self !== 'undefined' ? self : this);
