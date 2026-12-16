(() => {
    'use strict';
    function performanceSlipDocument(report, rangeLabel, { escapeHtml, money, formatDateTime }) {
      if (!report) return '';
      const totals = report.totals || {};
      const shiftSummary = report.shift_summary || {};
      const payments = Array.isArray(report.payment_totals) ? report.payment_totals : [];
      const rows = payments.filter(row => String(row.method || '').toLowerCase() !== 'store credit').map(row => {
        const method = escapeHtml(row.method || 'Unknown');
        const refunded = Math.abs(Number(row.refunded || 0));
        return `
          <div class="method">
            <div class="row"><span>${method} received</span><span>${money(row.received || 0)}</span></div>
            <div class="row refund"><span>${method} refunds</span><span>${money(-refunded)}</span></div>
            <div class="row method-net"><span>${method} net</span><span>${money(row.net || 0)}</span></div>
          </div>
        `;
      }).join('');
      const refundedTotal = Math.abs(Number(totals.refunded || 0));
      return `<!doctype html><html><head><meta charset="utf-8"><title>Takings ${escapeHtml(rangeLabel)}</title>
        <style>
          @page { size: 58mm auto; margin: 3mm; }
          body { font-family: "Segoe UI", Arial, sans-serif; width: 52mm; margin: 0; color: #000; }
          h1 { font-size: 13px; margin: 0 0 2px; text-align: center; }
          .meta { font-size: 10px; text-align: center; margin-bottom: 8px; }
          .row { display: flex; justify-content: space-between; font-size: 12px; padding: 3px 0; }
          .method { border-bottom: 1px dotted #777; padding: 3px 0; }
          .refund { color: #333; }
          .method-net { font-weight: 700; }
          .summary { margin-top: 7px; padding-top: 4px; }
          .net-total { border-top: 1px solid #000; border-bottom: 1px solid #000; margin-top: 3px; padding: 6px 0; font-size: 13px; font-weight: 700; }
          .note { margin: 3px 0 7px; font-size: 9px; line-height: 1.25; }
          .foot { margin-top: 10px; font-size: 9px; text-align: center; }
        </style></head><body>
        <h1>Takings</h1>
        <div class="meta">${escapeHtml(report.store_name || '')}<br>${escapeHtml(rangeLabel)}</div>
        ${rows || '<div class="row"><span>No payments</span><span>$0.00</span></div>'}
        <div class="summary">
          <div class="row"><span>Gross received</span><span>${money(totals.received || 0)}</span></div>
          <div class="row refund"><span>Refunds</span><span>${money(-refundedTotal)}</span></div>
          <div class="row net-total"><span>NET TAKINGS</span><span>${money(totals.net || 0)}</span></div>
        </div>
        ${(Number(totals.store_credit_issued || 0) || Number(totals.store_credit_redeemed || 0)) ? `
          <div class="row"><span>Store Credit issued</span><span>${money(totals.store_credit_issued || 0)}</span></div>
          <div class="row"><span>Store Credit redeemed</span><span>${money(totals.store_credit_redeemed || 0)}</span></div>
          <div class="note">Store Credit is not a cash or card movement.</div>
        ` : ''}
        <div class="row"><span>Returned items</span><span>${Number(totals.returned_units || 0)}</span></div>
        <div class="row"><span>Cash variance</span><span>${shiftSummary.cash_difference_recorded ? money(shiftSummary.cash_difference || 0) : 'Not counted'}</span></div>
        ${shiftSummary.cash_difference_recorded ? '<div class="note">Cash variance is an end-shift drawer check and is not deducted from net takings.</div>' : ''}
        <div class="row"><span>Handover staff</span><span>${escapeHtml(shiftSummary.handover_staff || 'Not closed')}</span></div>
        <div class="row"><span>Invoices</span><span>${Number(totals.order_count || 0)}</span></div>
        <div class="foot">Printed ${escapeHtml(formatDateTime(new Date().toISOString()))}</div>
        </body></html>`;
    }

    function printTakings(documentHtml) {
      const printWindow = window.open('', '_blank', 'width=380,height=640');
      if (!printWindow) return false;
      printWindow.document.open();
      printWindow.document.write(documentHtml);
      printWindow.document.close();
      printWindow.focus();
      setTimeout(() => {
        if (!printWindow.closed) printWindow.print();
      }, 250);
      return true;
    }

    window.Techm8Takings = { render: performanceSlipDocument, print: printTakings };
})();
