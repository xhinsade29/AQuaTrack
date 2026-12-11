// ============================================================================
// AquaTrack: Sales & Transaction Management Module (assets/js/sales.js)
// ============================================================================

import { fetchAccessibleStations, requireAuth } from './auth.js';
import { renderNavigation } from './navigation.js';
import {
    closeModal,
    debounce,
    escapeHtml,
    formatCurrency,
    formatDateTime,
    openModal,
    refreshIcons,
    showEmptyState,
    showLoading,
    showToast,
    statusBadge,
    toISODateLocal,
    wireModalClosers
} from './utilities.js';

let ctx = null;
let stationsList = [];
let salesList = [];
let payableOrders = [];

async function init() {
    ctx = await requireAuth(['owner', 'manager', 'cashier']);
    if (!ctx) return;

    renderNavigation({
        activeKey: 'sales',
        pageTitle: 'Sales & Transactions',
        pageSubtitle: 'Record order payments, prevent duplicate billing, and issue printable receipts',
        profile: ctx.profile
    });

    wireModalClosers();

    document.getElementById('recordPaymentBtn').addEventListener('click', () => openPaymentModal());
    document.getElementById('payOrderSelect').addEventListener('change', updateSelectedOrderBalance);
    document.getElementById('payDiscount').addEventListener('input', updateSelectedOrderBalance);
    document.getElementById('paymentForm').addEventListener('submit', handleRecordPayment);
    document.getElementById('correctionForm').addEventListener('submit', handlePaymentCorrection);

    document.getElementById('salesSearchInput').addEventListener('input', debounce(renderTable, 200));
    document.getElementById('salesStationFilter').addEventListener('change', renderTable);
    document.getElementById('salesMethodFilter').addEventListener('change', renderTable);
    document.getElementById('salesStatusFilter').addEventListener('change', renderTable);
    document.getElementById('salesFromDate').addEventListener('change', renderTable);
    document.getElementById('salesToDate').addEventListener('change', renderTable);

    await loadStations();
    await loadData();

    const params = new URLSearchParams(window.location.search);
    const targetOrderId = params.get('order_id');
    if (targetOrderId) {
        openPaymentModal(targetOrderId);
    }
}

async function loadStations() {
    stationsList = await fetchAccessibleStations(ctx.supabase);
    document.getElementById('salesStationFilter').innerHTML = '<option value="">All Stations</option>' +
        stationsList.map((s) => `<option value="${s.id}">${escapeHtml(s.station_name)}</option>`).join('');
}

async function loadData() {
    const container = document.getElementById('salesTableContainer');
    showLoading(container, 'Loading sales transactions...');

    try {
        const [salesRes, ordersRes] = await Promise.all([
            ctx.supabase
                .from('sales_transactions')
                .select(`
                    *,
                    orders ( id, order_number, order_items ( quantity, unit_price, subtotal, products ( product_name ) ) ),
                    customers ( customer_code, full_name, address, contact_number ),
                    stations ( station_name, address, contact_number ),
                    profiles:cashier_id ( full_name ),
                    payment_records ( id, record_type, amount, payment_method, payment_date, reference_number, notes )
                `)
                .order('transaction_date', { ascending: false })
                .limit(300),
            ctx.supabase
                .from('orders')
                .select(`
                    id, order_number, subtotal, discount, total_amount, order_status,
                    customers ( full_name ),
                    sales_transactions ( id, amount_paid, payment_status )
                `)
                .neq('order_status', 'Cancelled')
                .order('order_date', { ascending: false })
                .limit(200)
        ]);

        if (salesRes.error) throw salesRes.error;
        if (ordersRes.error) throw ordersRes.error;

        salesList = salesRes.data || [];
        payableOrders = (ordersRes.data || []).filter((o) => {
            const st = Array.isArray(o.sales_transactions) ? o.sales_transactions[0] : o.sales_transactions;
            return !st || st.payment_status !== 'Paid';
        });

        const todayStr = toISODateLocal(new Date());
        const monthPrefix = todayStr.slice(0, 7);

        let todayTotal = 0;
        let monthTotal = 0;
        for (const s of salesList) {
            const txDate = toISODateLocal(new Date(s.transaction_date));
            const paid = Number(s.amount_paid || 0);
            if (txDate === todayStr) todayTotal += paid;
            if (txDate.startsWith(monthPrefix)) monthTotal += paid;
        }

        document.getElementById('kpiSalesToday').textContent = formatCurrency(todayTotal);
        document.getElementById('kpiSalesMonth').textContent = formatCurrency(monthTotal);
        document.getElementById('kpiTxCount').textContent = salesList.length;
        document.getElementById('kpiPendingPaymentCount').textContent = payableOrders.length;

        renderTable();
    } catch (err) {
        showToast('Load Error', err.message, 'error');
        showEmptyState(container, 'Unable to load sales transactions', err.message, 'alert-triangle');
    }
}

function renderTable() {
    const container = document.getElementById('salesTableContainer');
    const search = document.getElementById('salesSearchInput').value.trim().toLowerCase();
    const stn = document.getElementById('salesStationFilter').value;
    const method = document.getElementById('salesMethodFilter').value;
    const status = document.getElementById('salesStatusFilter').value;
    const fromDate = document.getElementById('salesFromDate').value;
    const toDate = document.getElementById('salesToDate').value;

    const filtered = salesList.filter((s) => {
        if (stn && s.station_id !== stn) return false;
        if (method && s.payment_method !== method) return false;
        if (status && s.payment_status !== status) return false;
        const dStr = toISODateLocal(new Date(s.transaction_date));
        if (fromDate && dStr < fromDate) return false;
        if (toDate && dStr > toDate) return false;
        if (search) {
            const hay = `${s.transaction_number} ${s.orders?.order_number || ''} ${s.customers?.full_name || ''}`.toLowerCase();
            if (!hay.includes(search)) return false;
        }
        return true;
    });

    if (filtered.length === 0) {
        showEmptyState(container, 'No sales transactions found', 'Adjust filters or record payment for an order.', 'receipt');
        return;
    }

    const canAdjust = ['owner', 'manager'].includes(ctx.profile.role);

    container.innerHTML = `
        <div class="table-responsive">
            <table class="data-table">
                <thead>
                    <tr>
                        <th>TXN #</th>
                        <th>Date</th>
                        <th>Order #</th>
                        <th>Customer</th>
                        <th>Station</th>
                        <th>Method</th>
                        <th class="text-right">Total</th>
                        <th class="text-right">Paid</th>
                        <th>Status</th>
                        <th class="text-right">Actions</th>
                    </tr>
                </thead>
                <tbody>
                    ${filtered.map((s) => {
                        const balance = Math.max(0, Number(s.total_amount) - Number(s.amount_paid));
                        return `
                            <tr>
                                <td class="fw-600">${escapeHtml(s.transaction_number)}</td>
                                <td>${formatDateTime(s.transaction_date)}</td>
                                <td>${escapeHtml(s.orders?.order_number || '—')}</td>
                                <td>${escapeHtml(s.customers?.full_name || '—')}</td>
                                <td>${escapeHtml(s.stations?.station_name || '—')}</td>
                                <td>${escapeHtml(s.payment_method)}</td>
                                <td class="text-right">${formatCurrency(s.total_amount)}</td>
                                <td class="text-right fw-600">${formatCurrency(s.amount_paid)}</td>
                                <td>${statusBadge(s.payment_status)}</td>
                                <td class="text-right">
                                    <div style="display:inline-flex;gap:5px;">
                                        <button type="button" class="btn-icon" title="View Receipt &amp; Records" data-view-sale="${s.id}">
                                            <i data-lucide="printer" style="width:15px;height:15px;"></i>
                                        </button>
                                        ${balance > 0 ? `
                                            <button type="button" class="btn-icon" title="Collect Remaining Balance" data-pay-order="${s.order_id}">
                                                <i data-lucide="plus-circle" style="width:15px;height:15px;color:var(--success);"></i>
                                            </button>
                                        ` : ''}
                                        ${canAdjust ? `
                                            <button type="button" class="btn-icon" title="Refund / Payment Correction" data-corr-sale="${s.id}">
                                                <i data-lucide="rotate-ccw" style="width:15px;height:15px;color:var(--danger);"></i>
                                            </button>
                                        ` : ''}
                                    </div>
                                </td>
                            </tr>
                        `;
                    }).join('')}
                </tbody>
            </table>
        </div>
    `;

    container.querySelectorAll('[data-view-sale]').forEach((btn) => {
        btn.addEventListener('click', () => viewReceipt(btn.getAttribute('data-view-sale')));
    });
    container.querySelectorAll('[data-pay-order]').forEach((btn) => {
        btn.addEventListener('click', () => openPaymentModal(btn.getAttribute('data-pay-order')));
    });
    container.querySelectorAll('[data-corr-sale]').forEach((btn) => {
        btn.addEventListener('click', () => openCorrectionModal(btn.getAttribute('data-corr-sale')));
    });

    refreshIcons();
}

function openPaymentModal(preselectOrderId = '') {
    const select = document.getElementById('payOrderSelect');
    if (payableOrders.length === 0) {
        showToast('No Payable Orders', 'All active orders are already paid.', 'info');
        return;
    }

    select.innerHTML = payableOrders.map((o) => {
        const st = Array.isArray(o.sales_transactions) ? o.sales_transactions[0] : o.sales_transactions;
        const paid = st ? Number(st.amount_paid) : 0;
        const bal = Math.max(0, Number(o.total_amount) - paid);
        return `<option value="${o.id}">${escapeHtml(o.order_number)} – ${escapeHtml(o.customers?.full_name || '')} (Bal: ${formatCurrency(bal)})</option>`;
    }).join('');

    if (preselectOrderId && payableOrders.some((o) => o.id === preselectOrderId)) {
        select.value = preselectOrderId;
    }

    document.getElementById('payReference').value = '';
    document.getElementById('payNotes').value = '';
    updateSelectedOrderBalance(true);
    openModal('paymentModal');
}

function updateSelectedOrderBalance(resetDefaults = false) {
    const orderId = document.getElementById('payOrderSelect').value;
    const ord = payableOrders.find((o) => o.id === orderId);
    if (!ord) return;

    const st = Array.isArray(ord.sales_transactions) ? ord.sales_transactions[0] : ord.sales_transactions;
    const discountInput = document.getElementById('payDiscount');
    const amountInput = document.getElementById('payAmount');

    if (st) {
        discountInput.value = ord.discount || 0;
        discountInput.readOnly = true;
        const remaining = Math.max(0, Number(ord.total_amount) - Number(st.amount_paid));
        if (resetDefaults === true) amountInput.value = remaining.toFixed(2);
        document.getElementById('payOrderBalanceHelp').textContent =
            `Subtotal: ${formatCurrency(ord.subtotal)} | Already Paid: ${formatCurrency(st.amount_paid)} | Remaining: ${formatCurrency(remaining)}`;
    } else {
        discountInput.readOnly = false;
        if (resetDefaults === true) {
            discountInput.value = Number(ord.discount || 0).toFixed(2);
        }
        const disc = Math.max(0, Number(discountInput.value || 0));
        const netTotal = Math.max(0, Number(ord.subtotal) - disc);
        if (resetDefaults === true || !amountInput.value) {
            amountInput.value = netTotal.toFixed(2);
        }
        document.getElementById('payOrderBalanceHelp').textContent =
            `Order Subtotal: ${formatCurrency(ord.subtotal)} | Net Payable: ${formatCurrency(netTotal)}`;
    }
}

async function handleRecordPayment(e) {
    e.preventDefault();
    const btn = document.getElementById('submitPaymentBtn');
    btn.disabled = true;

    try {
        const orderId = document.getElementById('payOrderSelect').value;
        const ord = payableOrders.find((o) => o.id === orderId);
        const st = ord && (Array.isArray(ord.sales_transactions) ? ord.sales_transactions[0] : ord.sales_transactions);

        const { data, error } = await ctx.supabase.rpc('record_order_payment', {
            p_order_id: orderId,
            p_amount: Number(document.getElementById('payAmount').value),
            p_discount: st ? null : Number(document.getElementById('payDiscount').value || 0),
            p_payment_method: document.getElementById('payMethod').value,
            p_reference_number: document.getElementById('payReference').value.trim() || null,
            p_notes: document.getElementById('payNotes').value.trim() || null
        });

        if (error) throw error;
        showToast('Payment Recorded', `Transaction ${data.transaction_number} saved (${data.payment_status}).`, 'success');
        closeModal('paymentModal');
        await loadData();
    } catch (err) {
        showToast('Payment Error', err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

function openCorrectionModal(saleId) {
    document.getElementById('corrSaleId').value = saleId;
    document.getElementById('corrType').value = 'Refund';
    document.getElementById('corrAmount').value = '';
    document.getElementById('corrReason').value = '';
    openModal('correctionModal');
}

async function handlePaymentCorrection(e) {
    e.preventDefault();
    const btn = document.getElementById('submitCorrBtn');
    btn.disabled = true;

    try {
        const { data, error } = await ctx.supabase.rpc('process_payment_correction', {
            p_sales_transaction_id: document.getElementById('corrSaleId').value,
            p_record_type: document.getElementById('corrType').value,
            p_amount: Number(document.getElementById('corrAmount').value),
            p_payment_method: document.getElementById('corrMethod').value,
            p_reference_number: null,
            p_reason: document.getElementById('corrReason').value.trim()
        });
        if (error) throw error;
        showToast('Adjustment Applied', `Transaction ${data.transaction_number} updated to ${data.payment_status}.`, 'success');
        closeModal('correctionModal');
        await loadData();
    } catch (err) {
        showToast('Adjustment Failed', err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

function viewReceipt(saleId) {
    const s = salesList.find((item) => item.id === saleId);
    if (!s) return;

    const biz = ctx.settings?.business_info || {};
    const items = s.orders?.order_items || [];
    const records = (s.payment_records || []).sort((a, b) => new Date(a.payment_date) - new Date(b.payment_date));

    document.getElementById('receiptModalTitle').textContent = `Receipt ${s.transaction_number}`;
    document.getElementById('receiptBody').innerHTML = `
        <div class="receipt-box">
            <div class="receipt-header">
                <h3 style="color:var(--secondary);margin-bottom:2px;">${escapeHtml(biz.business_name || 'AquaTrack Water Refilling')}</h3>
                <div style="font-size:12px;color:var(--text-muted);">${escapeHtml(s.stations?.station_name || '')}</div>
                <div style="font-size:11.5px;color:var(--text-muted);">${escapeHtml(s.stations?.address || '')}</div>
            </div>
            <div style="font-size:12px;margin-bottom:10px;">
                <div class="receipt-row"><span>TXN #:</span><strong>${escapeHtml(s.transaction_number)}</strong></div>
                <div class="receipt-row"><span>Order #:</span><span>${escapeHtml(s.orders?.order_number || '—')}</span></div>
                <div class="receipt-row"><span>Date:</span><span>${formatDateTime(s.transaction_date)}</span></div>
                <div class="receipt-row"><span>Customer:</span><span>${escapeHtml(s.customers?.full_name || '—')}</span></div>
                <div class="receipt-row"><span>Cashier:</span><span>${escapeHtml(s.profiles?.full_name || '—')}</span></div>
            </div>

            <div style="border-top:1px dashed var(--border-strong);border-bottom:1px dashed var(--border-strong);padding:8px 0;margin:8px 0;">
                ${items.map((it) => `
                    <div class="receipt-row">
                        <span>${it.quantity}x ${escapeHtml(it.products?.product_name || 'Item')}</span>
                        <span>${formatCurrency(it.subtotal)}</span>
                    </div>
                `).join('')}
            </div>

            <div class="receipt-row"><span>Subtotal</span><span>${formatCurrency(s.subtotal)}</span></div>
            <div class="receipt-row"><span>Discount</span><span>-${formatCurrency(s.discount)}</span></div>
            <div class="receipt-row receipt-total"><span>Total</span><span>${formatCurrency(s.total_amount)}</span></div>
            <div class="receipt-row"><span>Amount Paid (${escapeHtml(s.payment_method)})</span><strong>${formatCurrency(s.amount_paid)}</strong></div>
            <div class="receipt-row"><span>Status</span><span>${escapeHtml(s.payment_status)}</span></div>

            <div style="text-align:center;margin-top:14px;font-size:11.5px;color:var(--text-muted);">
                ${escapeHtml(biz.receipt_footer || 'Thank you for your business!')}
            </div>
        </div>

        ${records.length > 0 ? `
            <div style="margin-top:18px;" class="no-print">
                <h4 style="margin-bottom:8px;color:var(--secondary);">Payment &amp; Audit History</h4>
                <div class="table-responsive">
                    <table class="data-table">
                        <thead><tr><th>Date</th><th>Type</th><th>Method</th><th>Ref #</th><th class="text-right">Amount</th><th>Notes</th></tr></thead>
                        <tbody>
                            ${records.map((r) => `
                                <tr>
                                    <td>${formatDateTime(r.payment_date)}</td>
                                    <td>${statusBadge(r.record_type)}</td>
                                    <td>${escapeHtml(r.payment_method)}</td>
                                    <td>${escapeHtml(r.reference_number || '—')}</td>
                                    <td class="text-right fw-600">${formatCurrency(r.amount)}</td>
                                    <td>${escapeHtml(r.notes || '—')}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
            </div>
        ` : ''}
    `;

    openModal('receiptModal');
}

init();
