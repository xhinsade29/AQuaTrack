// ============================================================================
// AquaTrack: Customer Management Module (assets/js/customers.js)
// ============================================================================

import { fetchAccessibleStations, requireAuth } from './auth.js';
import { renderNavigation } from './navigation.js';
import {
    closeModal,
    debounce,
    escapeHtml,
    formatCurrency,
    formatDate,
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
let customerRows = [];

async function init() {
    ctx = await requireAuth(['owner', 'manager', 'cashier']);
    if (!ctx) return;

    renderNavigation({
        activeKey: 'customers',
        pageTitle: 'Customer Management',
        pageSubtitle: 'Register customers, search service areas, and track container balances',
        profile: ctx.profile
    });

    wireModalClosers();

    document.getElementById('addCustomerBtn').addEventListener('click', () => openCustomerForm());
    document.getElementById('customerForm').addEventListener('submit', handleSaveCustomer);
    document.getElementById('custSearchInput').addEventListener('input', debounce(renderTable, 200));
    document.getElementById('custStationFilter').addEventListener('change', renderTable);
    document.getElementById('custTypeFilter').addEventListener('change', renderTable);
    document.getElementById('custStatusFilter').addEventListener('change', renderTable);

    await loadStations();
    await loadCustomers();
}

async function loadStations() {
    stationsList = await fetchAccessibleStations(ctx.supabase);

    const filterEl = document.getElementById('custStationFilter');
    filterEl.innerHTML = '<option value="">All Accessible Stations</option>' +
        stationsList.map((s) => `<option value="${s.id}">${escapeHtml(s.station_name)}</option>`).join('');

    const formEl = document.getElementById('custStation');
    const activeStations = stationsList.filter((s) => s.status === 'active');
    formEl.innerHTML = activeStations.map((s) => `<option value="${s.id}">${escapeHtml(s.station_name)}</option>`).join('');
}

async function loadCustomers() {
    const container = document.getElementById('customersTableContainer');
    showLoading(container, 'Loading customers and container balances...');

    try {
        const { data, error } = await ctx.supabase
            .from('customer_container_balances')
            .select('*')
            .order('full_name', { ascending: true });

        if (error) throw error;
        customerRows = data || [];

        const totalGallons = customerRows.reduce((acc, c) => acc + Number(c.outstanding_containers || 0), 0);
        document.getElementById('kpiTotalCustomers').textContent = customerRows.length;
        document.getElementById('kpiActiveCustomers').textContent = customerRows.filter((c) => c.status === 'Active').length;
        document.getElementById('kpiCommercialCustomers').textContent = customerRows.filter((c) => c.customer_type === 'Commercial').length;
        document.getElementById('kpiCustomerGallons').textContent = totalGallons;

        renderTable();
    } catch (err) {
        showToast('Load Error', err.message, 'error');
        showEmptyState(container, 'Unable to load customers', err.message, 'alert-triangle');
    }
}

function getStationName(stationId) {
    const stn = stationsList.find((s) => s.id === stationId);
    return stn ? stn.station_name : '—';
}

function renderTable() {
    const container = document.getElementById('customersTableContainer');
    const search = document.getElementById('custSearchInput').value.trim().toLowerCase();
    const stnFilter = document.getElementById('custStationFilter').value;
    const typeFilter = document.getElementById('custTypeFilter').value;
    const statusFilter = document.getElementById('custStatusFilter').value;

    const filtered = customerRows.filter((c) => {
        if (stnFilter && c.station_id !== stnFilter) return false;
        if (typeFilter && c.customer_type !== typeFilter) return false;
        if (statusFilter && c.status !== statusFilter) return false;
        if (search) {
            const hay = `${c.customer_code} ${c.full_name} ${c.contact_number} ${c.address} ${c.service_area}`.toLowerCase();
            if (!hay.includes(search)) return false;
        }
        return true;
    });

    if (filtered.length === 0) {
        showEmptyState(container, 'No customers match your filters', 'Try clearing filters or register a new customer.', 'users');
        return;
    }

    container.innerHTML = `
        <div class="table-responsive">
            <table class="data-table">
                <thead>
                    <tr>
                        <th>Code</th>
                        <th>Customer</th>
                        <th>Service Area &amp; Address</th>
                        <th>Station</th>
                        <th>Type</th>
                        <th class="text-right">Outstanding Gallons</th>
                        <th class="text-right">Net Deposit</th>
                        <th>Status</th>
                        <th class="text-right">Actions</th>
                    </tr>
                </thead>
                <tbody>
                    ${filtered.map((c) => `
                        <tr>
                            <td class="fw-600">${escapeHtml(c.customer_code)}</td>
                            <td>
                                <div class="fw-600">${escapeHtml(c.full_name)}</div>
                                <div class="text-muted" style="font-size:12px;">${escapeHtml(c.contact_number)}</div>
                            </td>
                            <td>
                                <div class="fw-600">${escapeHtml(c.service_area)}</div>
                                <div class="text-muted" style="font-size:12px;">${escapeHtml(c.address)}</div>
                            </td>
                            <td>${escapeHtml(getStationName(c.station_id))}</td>
                            <td><span class="badge ${c.customer_type === 'Commercial' ? 'badge-primary' : 'badge-neutral'}">${escapeHtml(c.customer_type)}</span></td>
                            <td class="text-right fw-600" style="color:${c.outstanding_containers > 0 ? 'var(--warning)' : 'var(--text-main)'};">
                                ${c.outstanding_containers}
                            </td>
                            <td class="text-right">${formatCurrency(c.net_deposit_balance)}</td>
                            <td>${statusBadge(c.status)}</td>
                            <td class="text-right">
                                <div style="display:inline-flex;gap:6px;">
                                    <button type="button" class="btn-icon" title="View Customer Profile &amp; History" data-view-cust="${c.customer_id}">
                                        <i data-lucide="eye" style="width:15px;height:15px;"></i>
                                    </button>
                                    <button type="button" class="btn-icon" title="Edit Customer" data-edit-cust="${c.customer_id}">
                                        <i data-lucide="pencil" style="width:15px;height:15px;"></i>
                                    </button>
                                </div>
                            </td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        </div>
    `;

    container.querySelectorAll('[data-view-cust]').forEach((btn) => {
        btn.addEventListener('click', () => viewCustomerProfile(btn.getAttribute('data-view-cust')));
    });
    container.querySelectorAll('[data-edit-cust]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const cust = customerRows.find((c) => c.customer_id === btn.getAttribute('data-edit-cust'));
            if (cust) openCustomerForm(cust);
        });
    });

    refreshIcons();
}

function openCustomerForm(customer = null) {
    document.getElementById('customerModalTitle').textContent = customer ? `Edit Customer (${customer.customer_code})` : 'Register New Customer';
    document.getElementById('customerId').value = customer ? customer.customer_id : '';
    document.getElementById('custFullName').value = customer ? customer.full_name : '';
    document.getElementById('custContact').value = customer ? customer.contact_number : '';
    document.getElementById('custAddress').value = customer ? customer.address : '';
    document.getElementById('custServiceArea').value = customer ? customer.service_area : '';
    document.getElementById('custType').value = customer ? customer.customer_type : 'Residential';
    document.getElementById('custStatus').value = customer ? customer.status : 'Active';

    const stnSelect = document.getElementById('custStation');
    if (customer?.station_id) {
        stnSelect.value = customer.station_id;
    } else if (ctx.profile.station_id) {
        stnSelect.value = ctx.profile.station_id;
    } else if (stnSelect.options.length > 0) {
        stnSelect.selectedIndex = 0;
    }

    openModal('customerFormModal');
}

async function handleSaveCustomer(e) {
    e.preventDefault();
    const btn = document.getElementById('saveCustomerBtn');
    btn.disabled = true;

    try {
        const id = document.getElementById('customerId').value;
        const payload = {
            full_name: document.getElementById('custFullName').value.trim(),
            contact_number: document.getElementById('custContact').value.trim(),
            address: document.getElementById('custAddress').value.trim(),
            service_area: document.getElementById('custServiceArea').value.trim(),
            station_id: document.getElementById('custStation').value || null,
            customer_type: document.getElementById('custType').value,
            status: document.getElementById('custStatus').value
        };

        if (id) {
            const { error } = await ctx.supabase.from('customers').update(payload).eq('id', id);
            if (error) throw error;
            showToast('Customer Updated', `${payload.full_name} saved successfully.`, 'success');
        } else {
            payload.created_by = ctx.profile.id;
            const { error } = await ctx.supabase.from('customers').insert(payload);
            if (error) throw error;
            showToast('Customer Registered', `${payload.full_name} has been added.`, 'success');
        }

        closeModal('customerFormModal');
        await loadCustomers();
    } catch (err) {
        showToast('Save Failed', err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

async function viewCustomerProfile(customerId) {
    const cust = customerRows.find((c) => c.customer_id === customerId);
    if (!cust) return;

    const body = document.getElementById('customerProfileBody');
    document.getElementById('customerProfileTitle').textContent = `${cust.full_name} (${cust.customer_code})`;
    showLoading(body, 'Loading customer orders and container ledger...');
    openModal('customerProfileModal');

    try {
        const [ordersRes, containerRes] = await Promise.all([
            ctx.supabase
                .from('orders')
                .select('order_number, order_date, fulfilment_type, total_amount, order_status')
                .eq('customer_id', customerId)
                .order('order_date', { ascending: false })
                .limit(12),
            ctx.supabase
                .from('container_transactions')
                .select('transaction_code, transaction_date, transaction_type, quantity, deposit_amount, remarks')
                .eq('customer_id', customerId)
                .order('transaction_date', { ascending: false })
                .limit(12)
        ]);

        const orders = ordersRes.data || [];
        const containerTx = containerRes.data || [];

        body.innerHTML = `
            <div style="background:var(--bg);padding:14px;border-radius:var(--radius-sm);margin-bottom:16px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:12px;">
                <div>
                    <div><strong>Contact:</strong> ${escapeHtml(cust.contact_number)} | <strong>Type:</strong> ${escapeHtml(cust.customer_type)}</div>
                    <div><strong>Address:</strong> ${escapeHtml(cust.address)} (${escapeHtml(cust.service_area)})</div>
                    <div><strong>Station:</strong> ${escapeHtml(getStationName(cust.station_id))}</div>
                </div>
                <div>${statusBadge(cust.status)}</div>
            </div>

            <div class="kpi-grid" style="margin-bottom:18px;">
                <div class="kpi-card">
                    <div><div class="kpi-label">Issued</div><div class="kpi-value" style="font-size:20px;">${cust.total_issued}</div></div>
                </div>
                <div class="kpi-card">
                    <div><div class="kpi-label">Returned</div><div class="kpi-value" style="font-size:20px;">${cust.total_returned}</div></div>
                </div>
                <div class="kpi-card">
                    <div><div class="kpi-label">Outstanding</div><div class="kpi-value" style="font-size:20px;color:var(--warning);">${cust.outstanding_containers}</div></div>
                </div>
                <div class="kpi-card">
                    <div><div class="kpi-label">Net Deposit</div><div class="kpi-value" style="font-size:20px;">${formatCurrency(cust.net_deposit_balance)}</div><div class="kpi-sub">Rec: ${formatCurrency(cust.total_deposits_received)}</div></div>
                </div>
            </div>

            <h4 style="margin-bottom:8px;color:var(--secondary);">Order History</h4>
            ${orders.length === 0 ? '<p class="text-muted" style="margin-bottom:16px;">No orders found for this customer.</p>' : `
                <div class="table-responsive" style="margin-bottom:18px;">
                    <table class="data-table">
                        <thead><tr><th>Order #</th><th>Date</th><th>Fulfilment</th><th class="text-right">Total</th><th>Status</th></tr></thead>
                        <tbody>
                            ${orders.map((o) => `
                                <tr>
                                    <td class="fw-600">${escapeHtml(o.order_number)}</td>
                                    <td>${formatDate(o.order_date)}</td>
                                    <td>${escapeHtml(o.fulfilment_type)}</td>
                                    <td class="text-right">${formatCurrency(o.total_amount)}</td>
                                    <td>${statusBadge(o.order_status)}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
            `}

            <h4 style="margin-bottom:8px;color:var(--secondary);">Container &amp; Deposit Ledger</h4>
            ${containerTx.length === 0 ? '<p class="text-muted">No container transactions recorded yet.</p>' : `
                <div class="table-responsive">
                    <table class="data-table">
                        <thead><tr><th>Code</th><th>Date</th><th>Type</th><th class="text-right">Qty</th><th class="text-right">Deposit</th><th>Remarks</th></tr></thead>
                        <tbody>
                            ${containerTx.map((t) => `
                                <tr>
                                    <td class="fw-600">${escapeHtml(t.transaction_code)}</td>
                                    <td>${formatDate(t.transaction_date)}</td>
                                    <td>${statusBadge(t.transaction_type)}</td>
                                    <td class="text-right">${t.quantity > 0 ? t.quantity : '—'}</td>
                                    <td class="text-right">${Number(t.deposit_amount) > 0 ? formatCurrency(t.deposit_amount) : '—'}</td>
                                    <td>${escapeHtml(t.remarks || '—')}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
            `}
        `;
    } catch (err) {
        body.innerHTML = `<p style="color:var(--danger);">${escapeHtml(err.message)}</p>`;
    }
}

init();
