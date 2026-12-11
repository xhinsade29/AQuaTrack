// ============================================================================
// AquaTrack: Container & Deposit Tracking Module (assets/js/containers.js)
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
    wireModalClosers
} from './utilities.js';

let ctx = null;
let stationsList = [];
let balancesList = [];
let txHistory = [];
let ordersLookup = [];
let activeTab = 'balances';

async function init() {
    ctx = await requireAuth(['owner', 'manager', 'cashier']);
    if (!ctx) return;

    renderNavigation({
        activeKey: 'containers',
        pageTitle: 'Container Tracking',
        pageSubtitle: 'Monitor reusable gallon issuance, returns, deposits, and accountability',
        profile: ctx.profile
    });

    wireModalClosers();
    renderDepositPolicyBanner();

    // Hide authorized-only options from cashiers
    const isAuthorizer = ['owner', 'manager'].includes(ctx.profile.role);
    if (!isAuthorizer) {
        document.querySelectorAll('#ctType option[data-auth-only="true"]').forEach((opt) => {
            opt.disabled = true;
            opt.textContent += ' (Manager/Owner Only)';
        });
    }

    document.querySelectorAll('[data-cont-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('[data-cont-tab]').forEach((b) => b.classList.remove('active'));
            btn.classList.add('active');
            activeTab = btn.getAttribute('data-cont-tab');
            document.getElementById('contBalanceFilter').style.display = activeTab === 'balances' ? 'block' : 'none';
            document.getElementById('contTypeFilter').style.display = activeTab === 'history' ? 'block' : 'none';
            renderActiveView();
        });
    });

    document.getElementById('recordContTxBtn').addEventListener('click', () => openTxModal());
    document.getElementById('ctType').addEventListener('change', syncModalFields);
    document.getElementById('ctCustomer').addEventListener('change', syncCustomerOrdersAndBalance);
    document.getElementById('containerTxForm').addEventListener('submit', handleRecordTx);

    document.getElementById('contSearchInput').addEventListener('input', debounce(renderActiveView, 200));
    document.getElementById('contStationFilter').addEventListener('change', renderActiveView);
    document.getElementById('contBalanceFilter').addEventListener('change', renderActiveView);
    document.getElementById('contTypeFilter').addEventListener('change', renderActiveView);

    await loadStationsAndOrders();
    await loadContainerData();

    const params = new URLSearchParams(window.location.search);
    const paramCust = params.get('customer_id');
    const paramOrder = params.get('order_id');
    if (paramCust) {
        openTxModal({ customerId: paramCust, orderId: paramOrder || '' });
    }
}

function renderDepositPolicyBanner() {
    const dep = ctx.settings?.container_deposit_policy || {};
    const banner = document.getElementById('depositPolicyText');
    const requiredText = dep.require_deposit_by_default
        ? `Deposit Policy: Security deposit recommended (${formatCurrency(dep.default_deposit_per_gallon ?? 150)}/gallon)`
        : `Deposit Policy: Flexible (gallons do not require a mandatory deposit; default rate if collected: ${formatCurrency(dep.default_deposit_per_gallon ?? 150)}/gallon)`;
    const waiverText = dep.allow_deposit_waiver !== false ? 'Waivers permitted.' : 'Strict deposit collection enabled.';
    banner.innerHTML = `<strong>${escapeHtml(requiredText)}</strong> &bull; ${escapeHtml(waiverText)}`;
}

async function loadStationsAndOrders() {
    const [stations, ordersRes] = await Promise.all([
        fetchAccessibleStations(ctx.supabase),
        ctx.supabase
            .from('orders')
            .select('id, order_number, customer_id, station_id, order_status')
            .neq('order_status', 'Cancelled')
            .order('order_date', { ascending: false })
            .limit(200)
    ]);

    stationsList = stations;
    ordersLookup = ordersRes.data || [];

    document.getElementById('contStationFilter').innerHTML = '<option value="">All Stations</option>' +
        stationsList.map((s) => `<option value="${s.id}">${escapeHtml(s.station_name)}</option>`).join('');

    const activeStations = stationsList.filter((s) => s.status === 'active');
    document.getElementById('ctStation').innerHTML =
        activeStations.map((s) => `<option value="${s.id}">${escapeHtml(s.station_name)}</option>`).join('');
}

async function loadContainerData() {
    const container = document.getElementById('containersTableContainer');
    showLoading(container, 'Loading container balances and ledger...');

    try {
        const [balRes, txRes] = await Promise.all([
            ctx.supabase.from('customer_container_balances').select('*').order('outstanding_containers', { ascending: false }),
            ctx.supabase
                .from('container_transactions')
                .select(`
                    *,
                    customers ( customer_code, full_name ),
                    orders ( order_number ),
                    stations ( station_name ),
                    recorder:recorded_by ( full_name ),
                    approver:approved_by ( full_name )
                `)
                .order('transaction_date', { ascending: false })
                .limit(300)
        ]);

        if (balRes.error) throw balRes.error;
        if (txRes.error) throw txRes.error;

        balancesList = balRes.data || [];
        txHistory = txRes.data || [];

        const totalIssued = balancesList.reduce((sum, r) => sum + Number(r.total_issued || 0), 0);
        const totalReturned = balancesList.reduce((sum, r) => sum + Number(r.total_returned || 0), 0);
        const totalOutstanding = balancesList.reduce((sum, r) => sum + Number(r.outstanding_containers || 0), 0);
        const totalDepRec = balancesList.reduce((sum, r) => sum + Number(r.total_deposits_received || 0), 0);
        const totalDepRef = balancesList.reduce((sum, r) => sum + Number(r.total_deposits_refunded || 0), 0);

        document.getElementById('kpiContIssued').textContent = totalIssued;
        document.getElementById('kpiContReturned').textContent = totalReturned;
        document.getElementById('kpiContOutstanding').textContent = totalOutstanding;
        document.getElementById('kpiDepReceived').textContent = formatCurrency(totalDepRec);
        document.getElementById('kpiDepRefunded').textContent = formatCurrency(totalDepRef);

        document.getElementById('ctCustomer').innerHTML = '<option value="">Select customer...</option>' +
            balancesList.map((c) => `<option value="${c.customer_id}">${escapeHtml(c.full_name)} (${escapeHtml(c.customer_code)}) – Out: ${c.outstanding_containers}</option>`).join('');

        renderActiveView();
    } catch (err) {
        showToast('Load Error', err.message, 'error');
        showEmptyState(container, 'Unable to load container data', err.message, 'alert-triangle');
    }
}

function getStationName(id) {
    const s = stationsList.find((item) => item.id === id);
    return s ? s.station_name : '—';
}

function renderActiveView() {
    if (activeTab === 'balances') {
        renderBalancesTable();
    } else {
        renderHistoryTable();
    }
}

function renderBalancesTable() {
    const container = document.getElementById('containersTableContainer');
    const search = document.getElementById('contSearchInput').value.trim().toLowerCase();
    const stn = document.getElementById('contStationFilter').value;
    const balMode = document.getElementById('contBalanceFilter').value;

    const filtered = balancesList.filter((c) => {
        if (stn && c.station_id !== stn) return false;
        if (balMode === 'unreturned' && Number(c.outstanding_containers) <= 0) return false;
        if (search) {
            const hay = `${c.customer_code} ${c.full_name} ${c.service_area} ${c.contact_number}`.toLowerCase();
            if (!hay.includes(search)) return false;
        }
        return true;
    });

    if (filtered.length === 0) {
        showEmptyState(container, 'No container balances match filters', 'All customers may have zero unreturned gallons.', 'package-check');
        return;
    }

    container.innerHTML = `
        <div class="table-responsive">
            <table class="data-table">
                <thead>
                    <tr>
                        <th>Customer</th>
                        <th>Service Area</th>
                        <th>Station</th>
                        <th class="text-right">Issued</th>
                        <th class="text-right">Returned</th>
                        <th class="text-right">Lost/Adj</th>
                        <th class="text-right">Outstanding</th>
                        <th class="text-right">Net Deposit</th>
                        <th class="text-right">Quick Actions</th>
                    </tr>
                </thead>
                <tbody>
                    ${filtered.map((c) => `
                        <tr>
                            <td>
                                <div class="fw-600">${escapeHtml(c.full_name)}</div>
                                <div class="text-muted" style="font-size:11.5px;">${escapeHtml(c.customer_code)} &bull; ${escapeHtml(c.contact_number)}</div>
                            </td>
                            <td>${escapeHtml(c.service_area)}</td>
                            <td>${escapeHtml(getStationName(c.station_id))}</td>
                            <td class="text-right">${c.total_issued}</td>
                            <td class="text-right">${c.total_returned}</td>
                            <td class="text-right text-muted">${Number(c.total_adjustments) - Number(c.total_lost_damaged)}</td>
                            <td class="text-right fw-600" style="color:${c.outstanding_containers > 0 ? 'var(--warning)' : 'var(--success)'};">
                                ${c.outstanding_containers}
                            </td>
                            <td class="text-right fw-600">${formatCurrency(c.net_deposit_balance)}</td>
                            <td class="text-right">
                                <div style="display:inline-flex;gap:5px;">
                                    <button type="button" class="btn btn-sm btn-outline" data-quick-tx="Issued" data-cust="${c.customer_id}">Issue</button>
                                    ${c.outstanding_containers > 0 ? `
                                        <button type="button" class="btn btn-sm btn-success" data-quick-tx="Returned" data-cust="${c.customer_id}">Return</button>
                                    ` : ''}
                                    <button type="button" class="btn btn-sm btn-outline" data-quick-tx="Deposit Received" data-cust="${c.customer_id}">Deposit</button>
                                </div>
                            </td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        </div>
    `;

    container.querySelectorAll('[data-quick-tx]').forEach((btn) => {
        btn.addEventListener('click', () => {
            openTxModal({
                customerId: btn.getAttribute('data-cust'),
                type: btn.getAttribute('data-quick-tx')
            });
        });
    });

    refreshIcons();
}

function renderHistoryTable() {
    const container = document.getElementById('containersTableContainer');
    const search = document.getElementById('contSearchInput').value.trim().toLowerCase();
    const stn = document.getElementById('contStationFilter').value;
    const typeFilter = document.getElementById('contTypeFilter').value;

    const filtered = txHistory.filter((t) => {
        if (stn && t.station_id !== stn) return false;
        if (typeFilter && t.transaction_type !== typeFilter) return false;
        if (search) {
            const hay = `${t.transaction_code} ${t.customers?.full_name || ''} ${t.orders?.order_number || ''} ${t.remarks || ''}`.toLowerCase();
            if (!hay.includes(search)) return false;
        }
        return true;
    });

    if (filtered.length === 0) {
        showEmptyState(container, 'No container transactions found', 'Record container issuance, returns, or deposits to populate this ledger.', 'history');
        return;
    }

    container.innerHTML = `
        <div class="table-responsive">
            <table class="data-table">
                <thead>
                    <tr>
                        <th>Code</th>
                        <th>Date</th>
                        <th>Customer</th>
                        <th>Station</th>
                        <th>Order #</th>
                        <th>Type</th>
                        <th class="text-right">Qty</th>
                        <th class="text-right">Deposit</th>
                        <th>Recorded By</th>
                        <th>Remarks</th>
                    </tr>
                </thead>
                <tbody>
                    ${filtered.map((t) => `
                        <tr>
                            <td class="fw-600">${escapeHtml(t.transaction_code)}</td>
                            <td>${formatDateTime(t.transaction_date)}</td>
                            <td class="fw-600">${escapeHtml(t.customers?.full_name || '—')}</td>
                            <td>${escapeHtml(t.stations?.station_name || '—')}</td>
                            <td>${escapeHtml(t.orders?.order_number || '—')}</td>
                            <td>${statusBadge(t.transaction_type)}</td>
                            <td class="text-right fw-600">${t.quantity > 0 ? (t.balance_effect >= 0 ? `+${t.quantity}` : `-${t.quantity}`) : '—'}</td>
                            <td class="text-right">${Number(t.deposit_amount) > 0 ? formatCurrency(t.deposit_amount) : '—'}</td>
                            <td>
                                <div>${escapeHtml(t.recorder?.full_name || '—')}</div>
                                ${t.approver?.full_name ? `<div class="text-muted" style="font-size:11px;">Approved: ${escapeHtml(t.approver.full_name)}</div>` : ''}
                            </td>
                            <td style="max-width:220px;">${escapeHtml(t.remarks || '—')}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        </div>
    `;

    refreshIcons();
}

function openTxModal({ customerId = '', orderId = '', type = 'Issued' } = {}) {
    document.getElementById('ctCustomer').value = customerId || '';
    document.getElementById('ctType').value = type || 'Issued';
    document.getElementById('ctQuantity').value = 1;
    document.getElementById('ctRemarks').value = '';

    const depPolicy = ctx.settings?.container_deposit_policy || {};
    document.getElementById('ctDepositAmount').value = depPolicy.default_deposit_per_gallon ?? 150;

    if (ctx.profile.station_id) {
        document.getElementById('ctStation').value = ctx.profile.station_id;
    }

    syncCustomerOrdersAndBalance(orderId);
    syncModalFields();
    openModal('containerTxModal');
}

function syncCustomerOrdersAndBalance(preselectOrderId = '') {
    const custId = document.getElementById('ctCustomer').value;
    const cust = balancesList.find((c) => c.customer_id === custId);
    const box = document.getElementById('customerLiveBalanceBox');

    if (cust) {
        box.style.display = 'flex';
        box.innerHTML = `
            <div>
                <strong>Current Outstanding:</strong> ${cust.outstanding_containers} gallon(s) &bull;
                <strong>Net Deposit Held:</strong> ${formatCurrency(cust.net_deposit_balance)}
            </div>
        `;
        if (cust.station_id) {
            const stnSel = document.getElementById('ctStation');
            if ([...stnSel.options].some((o) => o.value === cust.station_id)) {
                stnSel.value = cust.station_id;
            }
        }
    } else {
        box.style.display = 'none';
    }

    const orderSel = document.getElementById('ctOrder');
    const custOrders = ordersLookup.filter((o) => o.customer_id === custId);
    orderSel.innerHTML = '<option value="">None / Standalone</option>' +
        custOrders.map((o) => `<option value="${o.id}">${escapeHtml(o.order_number)} (${escapeHtml(o.order_status)})</option>`).join('');

    if (preselectOrderId && custOrders.some((o) => o.id === preselectOrderId)) {
        orderSel.value = preselectOrderId;
    }
}

function syncModalFields() {
    const type = document.getElementById('ctType').value;
    const isDeposit = type === 'Deposit Received' || type === 'Deposit Refunded';
    const isAdjustment = type === 'Adjustment';
    const requiresReason = type === 'Adjustment' || type === 'Lost/Damaged';

    document.getElementById('ctQtyGroup').style.display = isDeposit ? 'none' : 'flex';
    document.getElementById('ctQuantity').required = !isDeposit;

    document.getElementById('ctDepositGroup').style.display = isDeposit ? 'flex' : 'none';
    document.getElementById('ctDepositAmount').required = isDeposit;

    document.getElementById('ctDirectionGroup').style.display = isAdjustment ? 'flex' : 'none';
    document.getElementById('ctRemarksReq').style.display = requiresReason ? 'inline' : 'none';
    document.getElementById('ctRemarks').required = requiresReason;
}

async function handleRecordTx(e) {
    e.preventDefault();
    const btn = document.getElementById('saveContTxBtn');
    btn.disabled = true;

    try {
        const type = document.getElementById('ctType').value;
        const isDeposit = type === 'Deposit Received' || type === 'Deposit Refunded';
        const qty = isDeposit ? 0 : parseInt(document.getElementById('ctQuantity').value, 10);
        const deposit = isDeposit ? Number(document.getElementById('ctDepositAmount').value) : 0;

        const { data, error } = await ctx.supabase.rpc('record_container_transaction', {
            p_customer_id: document.getElementById('ctCustomer').value,
            p_station_id: document.getElementById('ctStation').value,
            p_transaction_type: type,
            p_quantity: qty,
            p_deposit_amount: deposit,
            p_order_id: document.getElementById('ctOrder').value || null,
            p_direction: document.getElementById('ctDirection').value,
            p_remarks: document.getElementById('ctRemarks').value.trim() || null
        });

        if (error) throw error;

        showToast('Recorded', `Container transaction ${data.transaction_code} (${type}) saved.`, 'success');
        closeModal('containerTxModal');
        await loadContainerData();
    } catch (err) {
        showToast('Validation / Save Error', err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

init();
