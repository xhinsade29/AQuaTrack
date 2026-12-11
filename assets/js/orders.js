// ============================================================================
// AquaTrack: Order Management Module (assets/js/orders.js)
// ============================================================================

import { fetchAccessibleStations, requireAuth } from './auth.js';
import { renderNavigation } from './navigation.js';
import {
    closeModal,
    debounce,
    escapeHtml,
    formatCurrency,
    formatDateTime,
    generateIdempotencyKey,
    openModal,
    refreshIcons,
    showEmptyState,
    showLoading,
    showToast,
    statusBadge,
    wireModalClosers
} from './utilities.js';

let ctx = null;
let stationsList = [];
let customersList = [];
let productsList = [];
let ordersList = [];
let currentIdempotencyKey = '';

async function init() {
    ctx = await requireAuth(['owner', 'manager', 'cashier']);
    if (!ctx) return;

    renderNavigation({
        activeKey: 'orders',
        pageTitle: 'Order Management',
        pageSubtitle: 'Create, edit, track, and fulfil customer water orders across stations',
        profile: ctx.profile
    });

    wireModalClosers();

    document.getElementById('newOrderBtn').addEventListener('click', () => openOrderModal());
    document.getElementById('addOrderItemBtn').addEventListener('click', () => appendOrderItemRow());
    document.getElementById('orderDiscount').addEventListener('input', recalculateOrderTotals);
    document.getElementById('orderForm').addEventListener('submit', handleSaveOrder);
    document.getElementById('orderStatusForm').addEventListener('submit', handleStatusUpdate);
    document.getElementById('nextOrderStatus').addEventListener('change', (e) => {
        const isCancel = e.target.value === 'Cancelled';
        document.getElementById('cancelReasonGroup').style.display = isCancel ? 'flex' : 'none';
        document.getElementById('cancelReasonInput').required = isCancel;
    });

    document.getElementById('orderSearchInput').addEventListener('input', debounce(renderOrdersTable, 200));
    document.getElementById('orderStationFilter').addEventListener('change', renderOrdersTable);
    document.getElementById('orderStatusFilter').addEventListener('change', renderOrdersTable);
    document.getElementById('orderFulfilmentFilter').addEventListener('change', renderOrdersTable);

    await loadReferenceData();
    await loadOrders();
}

async function loadReferenceData() {
    const [stations, custRes, prodRes] = await Promise.all([
        fetchAccessibleStations(ctx.supabase),
        ctx.supabase.from('customers').select('id, customer_code, full_name, service_area, station_id, status').eq('status', 'Active').order('full_name'),
        ctx.supabase.from('products').select('id, product_name, unit_price, requires_container').eq('is_active', true).order('product_name')
    ]);

    stationsList = stations;
    customersList = custRes.data || [];
    productsList = prodRes.data || [];

    document.getElementById('orderStationFilter').innerHTML = '<option value="">All Stations</option>' +
        stationsList.map((s) => `<option value="${s.id}">${escapeHtml(s.station_name)}</option>`).join('');

    const activeStations = stationsList.filter((s) => s.status === 'active');
    document.getElementById('orderStation').innerHTML =
        activeStations.map((s) => `<option value="${s.id}">${escapeHtml(s.station_name)}</option>`).join('');

    document.getElementById('orderCustomer').innerHTML = '<option value="">Select customer...</option>' +
        customersList.map((c) => `<option value="${c.id}">${escapeHtml(c.full_name)} (${escapeHtml(c.customer_code)}) - ${escapeHtml(c.service_area)}</option>`).join('');
}

async function loadOrders() {
    const container = document.getElementById('ordersTableContainer');
    showLoading(container, 'Loading orders...');

    try {
        const { data, error } = await ctx.supabase
            .from('orders')
            .select(`
                *,
                customers ( id, customer_code, full_name, contact_number, address, service_area ),
                stations ( id, station_name, station_code ),
                order_items ( id, product_id, quantity, unit_price, subtotal, products ( product_name ) ),
                sales_transactions ( id, transaction_number, payment_status, amount_paid ),
                deliveries ( id, delivery_number, delivery_status )
            `)
            .order('order_date', { ascending: false })
            .limit(250);

        if (error) throw error;
        ordersList = data || [];

        const pendingCount = ordersList.filter((o) => !['Completed', 'Cancelled'].includes(o.order_status)).length;
        const completedCount = ordersList.filter((o) => o.order_status === 'Completed').length;
        const totalValue = ordersList
            .filter((o) => o.order_status !== 'Cancelled')
            .reduce((sum, o) => sum + Number(o.total_amount || 0), 0);

        document.getElementById('kpiTotalOrders').textContent = ordersList.length;
        document.getElementById('kpiPendingOrders').textContent = pendingCount;
        document.getElementById('kpiCompletedOrders').textContent = completedCount;
        document.getElementById('kpiOrdersAmount').textContent = formatCurrency(totalValue);

        renderOrdersTable();
    } catch (err) {
        showToast('Load Error', err.message, 'error');
        showEmptyState(container, 'Unable to load orders', err.message, 'alert-triangle');
    }
}

function renderOrdersTable() {
    const container = document.getElementById('ordersTableContainer');
    const search = document.getElementById('orderSearchInput').value.trim().toLowerCase();
    const stn = document.getElementById('orderStationFilter').value;
    const status = document.getElementById('orderStatusFilter').value;
    const fulfil = document.getElementById('orderFulfilmentFilter').value;

    const filtered = ordersList.filter((o) => {
        if (stn && o.station_id !== stn) return false;
        if (status && o.order_status !== status) return false;
        if (fulfil && o.fulfilment_type !== fulfil) return false;
        if (search) {
            const custName = o.customers?.full_name || '';
            const custCode = o.customers?.customer_code || '';
            const hay = `${o.order_number} ${custName} ${custCode} ${o.order_source}`.toLowerCase();
            if (!hay.includes(search)) return false;
        }
        return true;
    });

    if (filtered.length === 0) {
        showEmptyState(container, 'No orders found', 'Adjust filters or create a new customer order.', 'shopping-bag');
        return;
    }

    container.innerHTML = `
        <div class="table-responsive">
            <table class="data-table">
                <thead>
                    <tr>
                        <th>Order #</th>
                        <th>Date &amp; Source</th>
                        <th>Customer</th>
                        <th>Station</th>
                        <th>Items</th>
                        <th>Fulfilment</th>
                        <th class="text-right">Total</th>
                        <th>Payment</th>
                        <th>Order Status</th>
                        <th class="text-right">Actions</th>
                    </tr>
                </thead>
                <tbody>
                    ${filtered.map((o) => {
                        const itemsSummary = (o.order_items || [])
                            .map((i) => `${i.quantity}x ${i.products?.product_name || 'Item'}`)
                            .join(', ');
                        const sale = Array.isArray(o.sales_transactions) ? o.sales_transactions[0] : o.sales_transactions;
                        const payBadge = sale ? statusBadge(sale.payment_status) : statusBadge('Unpaid');
                        const canEdit = !['Completed', 'Cancelled'].includes(o.order_status) && !(sale && Number(sale.amount_paid) > 0);

                        return `
                            <tr>
                                <td class="fw-600">${escapeHtml(o.order_number)}</td>
                                <td>
                                    <div>${formatDateTime(o.order_date)}</div>
                                    <div class="text-muted" style="font-size:11.5px;">${escapeHtml(o.order_source)}</div>
                                </td>
                                <td>
                                    <div class="fw-600">${escapeHtml(o.customers?.full_name || '—')}</div>
                                    <div class="text-muted" style="font-size:11.5px;">${escapeHtml(o.customers?.service_area || '')}</div>
                                </td>
                                <td>${escapeHtml(o.stations?.station_name || '—')}</td>
                                <td style="max-width:220px;font-size:12.5px;">${escapeHtml(itemsSummary || '—')}</td>
                                <td>${escapeHtml(o.fulfilment_type)}</td>
                                <td class="text-right fw-600">${formatCurrency(o.total_amount)}</td>
                                <td>${payBadge}</td>
                                <td>${statusBadge(o.order_status)}</td>
                                <td class="text-right">
                                    <div style="display:inline-flex;gap:5px;">
                                        <button type="button" class="btn-icon" title="View Order Details" data-view-order="${o.id}">
                                            <i data-lucide="eye" style="width:15px;height:15px;"></i>
                                        </button>
                                        ${canEdit ? `
                                            <button type="button" class="btn-icon" title="Edit Order" data-edit-order="${o.id}">
                                                <i data-lucide="pencil" style="width:15px;height:15px;"></i>
                                            </button>
                                        ` : ''}
                                        ${o.order_status !== 'Cancelled' ? `
                                            <button type="button" class="btn-icon" title="Update Order Status" data-status-order="${o.id}">
                                                <i data-lucide="refresh-cw" style="width:15px;height:15px;"></i>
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

    container.querySelectorAll('[data-view-order]').forEach((btn) => {
        btn.addEventListener('click', () => viewOrderDetail(btn.getAttribute('data-view-order')));
    });
    container.querySelectorAll('[data-edit-order]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const ord = ordersList.find((o) => o.id === btn.getAttribute('data-edit-order'));
            if (ord) openOrderModal(ord);
        });
    });
    container.querySelectorAll('[data-status-order]').forEach((btn) => {
        btn.addEventListener('click', () => openStatusModal(btn.getAttribute('data-status-order')));
    });

    refreshIcons();
}

function appendOrderItemRow(productId = '', quantity = 1) {
    const list = document.getElementById('orderItemsList');
    const row = document.createElement('div');
    row.className = 'order-item-row';

    const optionsHtml = productsList.map((p) =>
        `<option value="${p.id}" data-price="${p.unit_price}" ${p.id === productId ? 'selected' : ''}>${escapeHtml(p.product_name)} (${formatCurrency(p.unit_price)})</option>`
    ).join('');

    row.innerHTML = `
        <select class="form-control item-product" required>${optionsHtml}</select>
        <input type="number" class="form-control item-qty" min="1" step="1" value="${quantity}" required>
        <input type="text" class="form-control item-subtotal text-right" readonly value="₱0.00">
        <button type="button" class="btn-icon remove-item-btn" title="Remove Item">
            <i data-lucide="trash-2" style="width:15px;height:15px;color:var(--danger);"></i>
        </button>
    `;

    row.querySelector('.item-product').addEventListener('change', recalculateOrderTotals);
    row.querySelector('.item-qty').addEventListener('input', recalculateOrderTotals);
    row.querySelector('.remove-item-btn').addEventListener('click', () => {
        if (list.querySelectorAll('.order-item-row').length > 1) {
            row.remove();
            recalculateOrderTotals();
        } else {
            showToast('Item Required', 'An order must have at least one product line.', 'warning');
        }
    });

    list.appendChild(row);
    recalculateOrderTotals();
    refreshIcons();
}

function recalculateOrderTotals() {
    let subtotal = 0;
    document.querySelectorAll('.order-item-row').forEach((row) => {
        const select = row.querySelector('.item-product');
        const qty = Math.max(0, parseInt(row.querySelector('.item-qty').value || '0', 10));
        const selectedOpt = select.options[select.selectedIndex];
        const price = selectedOpt ? Number(selectedOpt.getAttribute('data-price') || 0) : 0;
        const lineTotal = price * qty;
        row.querySelector('.item-subtotal').value = formatCurrency(lineTotal);
        subtotal += lineTotal;
    });

    const discount = Math.max(0, Number(document.getElementById('orderDiscount').value || 0));
    const total = Math.max(0, subtotal - discount);

    document.getElementById('orderSubtotalDisplay').textContent = formatCurrency(subtotal);
    document.getElementById('orderTotalDisplay').textContent = formatCurrency(total);
}

function openOrderModal(order = null) {
    currentIdempotencyKey = generateIdempotencyKey();
    const isEdit = Boolean(order);

    document.getElementById('orderModalTitle').textContent = isEdit ? `Edit Order (${order.order_number})` : 'Create Customer Order';
    document.getElementById('editOrderId').value = isEdit ? order.id : '';

    const custSel = document.getElementById('orderCustomer');
    const stnSel = document.getElementById('orderStation');

    custSel.disabled = isEdit;
    stnSel.disabled = isEdit;

    if (isEdit) {
        custSel.value = order.customer_id;
        stnSel.value = order.station_id;
        document.getElementById('orderSource').value = order.order_source;
        document.getElementById('orderFulfilment').value = order.fulfilment_type;
        document.getElementById('orderDiscount').value = order.discount || 0;
        document.getElementById('orderRemarks').value = order.remarks || '';
    } else {
        custSel.value = '';
        if (ctx.profile.station_id) stnSel.value = ctx.profile.station_id;
        document.getElementById('orderSource').value = 'Walk-in';
        document.getElementById('orderFulfilment').value = 'Pickup';
        document.getElementById('orderDiscount').value = '0';
        document.getElementById('orderRemarks').value = '';
    }

    const itemsContainer = document.getElementById('orderItemsList');
    itemsContainer.innerHTML = '';

    if (isEdit && order.order_items?.length > 0) {
        order.order_items.forEach((item) => appendOrderItemRow(item.product_id, item.quantity));
    } else {
        appendOrderItemRow();
    }

    openModal('orderFormModal');
}

async function handleSaveOrder(e) {
    e.preventDefault();
    if (productsList.length === 0) {
        showToast('No Products', 'Please configure active products in System Settings first.', 'error');
        return;
    }

    const items = [];
    let invalidQty = false;
    document.querySelectorAll('.order-item-row').forEach((row) => {
        const productId = row.querySelector('.item-product').value;
        const qty = parseInt(row.querySelector('.item-qty').value, 10);
        if (!Number.isInteger(qty) || qty <= 0) invalidQty = true;
        items.push({ product_id: productId, quantity: qty });
    });

    if (invalidQty || items.length === 0) {
        showToast('Invalid Quantity', 'Every item must have a whole number quantity greater than 0.', 'error');
        return;
    }

    const btn = document.getElementById('saveOrderBtn');
    btn.disabled = true;

    try {
        const editId = document.getElementById('editOrderId').value;
        const orderSource = document.getElementById('orderSource').value;
        const fulfilment = document.getElementById('orderFulfilment').value;
        const discount = Number(document.getElementById('orderDiscount').value || 0);
        const remarks = document.getElementById('orderRemarks').value.trim();

        if (editId) {
            const { error } = await ctx.supabase.rpc('update_order_with_items', {
                p_order_id: editId,
                p_order_source: orderSource,
                p_fulfilment_type: fulfilment,
                p_discount: discount,
                p_remarks: remarks || null,
                p_items: items
            });
            if (error) throw error;
            showToast('Order Updated', 'Order details and items updated successfully.', 'success');
        } else {
            const customerId = document.getElementById('orderCustomer').value;
            const stationId = document.getElementById('orderStation').value;
            const { data, error } = await ctx.supabase.rpc('create_order_with_items', {
                p_customer_id: customerId,
                p_station_id: stationId,
                p_order_source: orderSource,
                p_fulfilment_type: fulfilment,
                p_discount: discount,
                p_remarks: remarks || null,
                p_items: items,
                p_idempotency_key: currentIdempotencyKey
            });
            if (error) throw error;
            showToast('Order Created', `Order ${data?.order_number || ''} has been placed.`, 'success');
        }

        closeModal('orderFormModal');
        await loadOrders();
    } catch (err) {
        showToast('Order Error', err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

function openStatusModal(orderId) {
    const ord = ordersList.find((o) => o.id === orderId);
    if (!ord) return;

    document.getElementById('statusOrderId').value = ord.id;
    document.getElementById('nextOrderStatus').value = ord.order_status;
    document.getElementById('cancelReasonInput').value = '';
    document.getElementById('cancelReasonGroup').style.display = 'none';
    document.getElementById('cancelReasonInput').required = false;
    openModal('orderStatusModal');
}

async function handleStatusUpdate(e) {
    e.preventDefault();
    const btn = document.getElementById('confirmStatusBtn');
    btn.disabled = true;

    try {
        const orderId = document.getElementById('statusOrderId').value;
        const nextStatus = document.getElementById('nextOrderStatus').value;
        const reason = document.getElementById('cancelReasonInput').value.trim();

        const { error } = await ctx.supabase.rpc('update_order_status', {
            p_order_id: orderId,
            p_new_status: nextStatus,
            p_cancellation_reason: nextStatus === 'Cancelled' ? reason : null
        });
        if (error) throw error;

        showToast('Status Updated', `Order status updated to ${nextStatus}.`, 'success');
        closeModal('orderStatusModal');
        await loadOrders();
    } catch (err) {
        showToast('Update Failed', err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

function viewOrderDetail(orderId) {
    const o = ordersList.find((item) => item.id === orderId);
    if (!o) return;

    const sale = Array.isArray(o.sales_transactions) ? o.sales_transactions[0] : o.sales_transactions;
    const delivery = Array.isArray(o.deliveries) ? o.deliveries[0] : o.deliveries;

    document.getElementById('orderDetailTitle').textContent = `Order ${o.order_number}`;
    document.getElementById('orderDetailBody').innerHTML = `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;background:var(--bg);padding:14px;border-radius:var(--radius-sm);margin-bottom:16px;">
            <div>
                <div class="text-muted" style="font-size:11.5px;">CUSTOMER</div>
                <div class="fw-600">${escapeHtml(o.customers?.full_name || '—')} (${escapeHtml(o.customers?.customer_code || '')})</div>
                <div style="font-size:12.5px;">${escapeHtml(o.customers?.contact_number || '')}</div>
                <div style="font-size:12.5px;">${escapeHtml(o.customers?.address || '')}</div>
            </div>
            <div>
                <div class="text-muted" style="font-size:11.5px;">ORDER INFO</div>
                <div><strong>Station:</strong> ${escapeHtml(o.stations?.station_name || '—')}</div>
                <div><strong>Date:</strong> ${formatDateTime(o.order_date)}</div>
                <div><strong>Source / Fulfilment:</strong> ${escapeHtml(o.order_source)} • ${escapeHtml(o.fulfilment_type)}</div>
            </div>
            <div>
                <div class="text-muted" style="font-size:11.5px;">STATUS</div>
                <div style="margin:4px 0;">${statusBadge(o.order_status)}</div>
                <div style="font-size:12.5px;"><strong>Payment:</strong> ${sale ? `${sale.payment_status} (${formatCurrency(sale.amount_paid)})` : 'Unpaid'}</div>
                ${delivery ? `<div style="font-size:12.5px;"><strong>Delivery:</strong> ${escapeHtml(delivery.delivery_number)} (${escapeHtml(delivery.delivery_status)})</div>` : ''}
            </div>
        </div>

        ${o.cancellation_reason ? `
            <div class="alert-banner warning" style="margin-bottom:14px;">
                <div><strong>Cancellation Reason:</strong> ${escapeHtml(o.cancellation_reason)}</div>
            </div>
        ` : ''}

        <div class="table-responsive" style="margin-bottom:16px;">
            <table class="data-table">
                <thead>
                    <tr><th>Product</th><th class="text-right">Qty</th><th class="text-right">Unit Price</th><th class="text-right">Subtotal</th></tr>
                </thead>
                <tbody>
                    ${(o.order_items || []).map((it) => `
                        <tr>
                            <td class="fw-600">${escapeHtml(it.products?.product_name || 'Product')}</td>
                            <td class="text-right">${it.quantity}</td>
                            <td class="text-right">${formatCurrency(it.unit_price)}</td>
                            <td class="text-right fw-600">${formatCurrency(it.subtotal)}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:12px;">
            <div class="text-muted" style="max-width:420px;">
                <strong>Remarks:</strong> ${escapeHtml(o.remarks || 'None')}
            </div>
            <div style="min-width:220px;text-align:right;">
                <div>Subtotal: <strong>${formatCurrency(o.subtotal)}</strong></div>
                <div>Discount: <strong>-${formatCurrency(o.discount)}</strong></div>
                <div style="font-size:16px;margin-top:4px;color:var(--secondary);">Total: <strong>${formatCurrency(o.total_amount)}</strong></div>
            </div>
        </div>
    `;

    const footer = document.getElementById('orderDetailFooter');
    const canPay = o.order_status !== 'Cancelled' && (!sale || sale.payment_status !== 'Paid');
    footer.innerHTML = `
        <a href="./containers.html?customer_id=${encodeURIComponent(o.customer_id)}&order_id=${encodeURIComponent(o.id)}" class="btn btn-outline">
            <i data-lucide="package-check" style="width:15px;height:15px;"></i> Record Containers
        </a>
        ${canPay ? `
            <a href="./sales.html?order_id=${encodeURIComponent(o.id)}" class="btn btn-primary">
                <i data-lucide="credit-card" style="width:15px;height:15px;"></i> Record Payment
            </a>
        ` : ''}
        <button type="button" class="btn btn-outline" data-close-modal="orderDetailModal">Close</button>
    `;
    wireModalClosers();
    openModal('orderDetailModal');
}

init();
