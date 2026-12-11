// ============================================================================
// AquaTrack: Station Management Module (assets/js/stations.js)
// ============================================================================

import { requireAuth } from './auth.js';
import { renderNavigation } from './navigation.js';
import {
    closeModal,
    confirmAction,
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
let managersList = [];
let stationMetrics = {};

async function init() {
    ctx = await requireAuth(['owner', 'manager']);
    if (!ctx) return;

    renderNavigation({
        activeKey: 'stations',
        pageTitle: 'Station Management',
        pageSubtitle: 'Manage refilling branches, assigned managers, and station performance',
        profile: ctx.profile
    });

    wireModalClosers();

    const isOwner = ctx.profile.role === 'owner';
    if (isOwner) {
        document.getElementById('addStationBtn').style.display = 'inline-flex';
    }

    document.getElementById('addStationBtn').addEventListener('click', () => openStationForm());
    document.getElementById('stationForm').addEventListener('submit', handleSaveStation);
    document.getElementById('stationSearchInput').addEventListener('input', debounce(renderTable, 200));
    document.getElementById('stationStatusFilter').addEventListener('change', renderTable);

    await Promise.all([loadManagers(), loadStationsAndMetrics()]);
}

async function loadManagers() {
    const { data, error } = await ctx.supabase
        .from('profiles')
        .select('id, full_name, role, is_active')
        .in('role', ['owner', 'manager'])
        .eq('is_active', true)
        .order('full_name');

    if (error) {
        console.warn('Could not load managers:', error.message);
        managersList = [];
    } else {
        managersList = data || [];
    }

    const select = document.getElementById('stationManager');
    select.innerHTML = '<option value="">Unassigned</option>' +
        managersList.map((m) => `<option value="${m.id}">${escapeHtml(m.full_name)} (${escapeHtml(m.role)})</option>`).join('');
}

async function loadStationsAndMetrics() {
    const container = document.getElementById('stationsTableContainer');
    showLoading(container, 'Loading stations and performance metrics...');

    try {
        const [stnRes, ordersRes, salesRes, contRes] = await Promise.all([
            ctx.supabase.from('stations').select('*').order('station_code', { ascending: true }),
            ctx.supabase.from('orders').select('id, station_id, order_status'),
            ctx.supabase.from('sales_transactions').select('station_id, amount_paid, payment_status'),
            ctx.supabase.from('container_transactions').select('station_id, balance_effect')
        ]);

        if (stnRes.error) throw stnRes.error;
        stationsList = stnRes.data || [];

        stationMetrics = {};
        for (const s of stationsList) {
            stationMetrics[s.id] = { totalOrders: 0, pendingOrders: 0, totalSales: 0, netContainers: 0 };
        }

        for (const o of ordersRes.data || []) {
            if (!stationMetrics[o.station_id]) continue;
            stationMetrics[o.station_id].totalOrders += 1;
            if (!['Completed', 'Cancelled'].includes(o.order_status)) {
                stationMetrics[o.station_id].pendingOrders += 1;
            }
        }

        let grandSales = 0;
        for (const t of salesRes.data || []) {
            if (!stationMetrics[t.station_id]) continue;
            const paid = Number(t.amount_paid || 0);
            stationMetrics[t.station_id].totalSales += paid;
            grandSales += paid;
        }

        for (const c of contRes.data || []) {
            if (!stationMetrics[c.station_id]) continue;
            stationMetrics[c.station_id].netContainers += Number(c.balance_effect || 0);
        }

        document.getElementById('kpiTotalStations').textContent = stationsList.length;
        document.getElementById('kpiActiveStations').textContent = stationsList.filter((s) => s.status === 'active').length;
        document.getElementById('kpiInactiveStations').textContent = stationsList.filter((s) => s.status === 'inactive').length;
        document.getElementById('kpiStationSalesTotal').textContent = formatCurrency(grandSales);

        renderTable();
    } catch (err) {
        showToast('Load Error', err.message, 'error');
        showEmptyState(container, 'Unable to load stations', err.message, 'alert-triangle');
    }
}

function getManagerName(managerId) {
    if (!managerId) return 'Unassigned';
    const mgr = managersList.find((m) => m.id === managerId);
    return mgr ? mgr.full_name : 'Assigned Manager';
}

function renderTable() {
    const container = document.getElementById('stationsTableContainer');
    const search = document.getElementById('stationSearchInput').value.trim().toLowerCase();
    const statusFilter = document.getElementById('stationStatusFilter').value;

    const filtered = stationsList.filter((s) => {
        const matchesStatus = !statusFilter || s.status === statusFilter;
        const text = `${s.station_code} ${s.station_name} ${s.address} ${s.contact_number || ''}`.toLowerCase();
        return matchesStatus && (!search || text.includes(search));
    });

    if (filtered.length === 0) {
        showEmptyState(container, 'No stations found', 'Adjust filters or add a new refilling station.', 'building-2');
        return;
    }

    const isOwner = ctx.profile.role === 'owner';

    container.innerHTML = `
        <div class="table-responsive">
            <table class="data-table">
                <thead>
                    <tr>
                        <th>Station Code</th>
                        <th>Station Name</th>
                        <th>Address &amp; Contact</th>
                        <th>Manager</th>
                        <th class="text-right">Orders</th>
                        <th class="text-right">Collected Sales</th>
                        <th>Status</th>
                        <th>Created</th>
                        <th class="text-right">Actions</th>
                    </tr>
                </thead>
                <tbody>
                    ${filtered.map((s) => {
                        const m = stationMetrics[s.id] || { totalOrders: 0, totalSales: 0 };
                        return `
                            <tr>
                                <td class="fw-600">${escapeHtml(s.station_code)}</td>
                                <td class="fw-600">${escapeHtml(s.station_name)}</td>
                                <td>
                                    <div>${escapeHtml(s.address)}</div>
                                    <div class="text-muted" style="font-size:12px;">${escapeHtml(s.contact_number || 'No contact')}</div>
                                </td>
                                <td>${escapeHtml(getManagerName(s.manager_id))}</td>
                                <td class="text-right">${m.totalOrders}</td>
                                <td class="text-right fw-600">${formatCurrency(m.totalSales)}</td>
                                <td>${statusBadge(s.status === 'active' ? 'Active' : 'Inactive')}</td>
                                <td>${formatDate(s.created_at)}</td>
                                <td class="text-right">
                                    <div style="display:inline-flex;gap:6px;">
                                        <button type="button" class="btn-icon" title="View Station Performance" data-view-station="${s.id}">
                                            <i data-lucide="bar-chart-2" style="width:15px;height:15px;"></i>
                                        </button>
                                        ${isOwner ? `
                                            <button type="button" class="btn-icon" title="Edit Station" data-edit-station="${s.id}">
                                                <i data-lucide="pencil" style="width:15px;height:15px;"></i>
                                            </button>
                                            <button type="button" class="btn-icon" title="${s.status === 'active' ? 'Deactivate' : 'Activate'} Station" data-toggle-station="${s.id}">
                                                <i data-lucide="${s.status === 'active' ? 'power-off' : 'power'}" style="width:15px;height:15px;"></i>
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

    container.querySelectorAll('[data-view-station]').forEach((btn) => {
        btn.addEventListener('click', () => viewStationPerformance(btn.getAttribute('data-view-station')));
    });
    container.querySelectorAll('[data-edit-station]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const stn = stationsList.find((s) => s.id === btn.getAttribute('data-edit-station'));
            if (stn) openStationForm(stn);
        });
    });
    container.querySelectorAll('[data-toggle-station]').forEach((btn) => {
        btn.addEventListener('click', () => toggleStationStatus(btn.getAttribute('data-toggle-station')));
    });

    refreshIcons();
}

function openStationForm(station = null) {
    document.getElementById('stationModalTitle').textContent = station ? 'Edit Station' : 'Add New Station';
    document.getElementById('stationId').value = station ? station.id : '';
    document.getElementById('stationCode').value = station ? station.station_code : '';
    document.getElementById('stationCode').readOnly = Boolean(station);
    document.getElementById('stationName').value = station ? station.station_name : '';
    document.getElementById('stationAddress').value = station ? station.address : '';
    document.getElementById('stationContact').value = station ? (station.contact_number || '') : '';
    document.getElementById('stationManager').value = station ? (station.manager_id || '') : '';
    document.getElementById('stationStatus').value = station ? station.status : 'active';
    openModal('stationFormModal');
}

async function handleSaveStation(e) {
    e.preventDefault();
    const btn = document.getElementById('saveStationBtn');
    btn.disabled = true;

    try {
        const id = document.getElementById('stationId').value;
        const code = document.getElementById('stationCode').value.trim();
        const payload = {
            station_name: document.getElementById('stationName').value.trim(),
            address: document.getElementById('stationAddress').value.trim(),
            contact_number: document.getElementById('stationContact').value.trim() || null,
            manager_id: document.getElementById('stationManager').value || null,
            status: document.getElementById('stationStatus').value
        };

        if (!id && code) {
            payload.station_code = code;
        }

        let savedStationId = id;
        if (id) {
            const { error } = await ctx.supabase.from('stations').update(payload).eq('id', id);
            if (error) throw error;
            showToast('Station Updated', `${payload.station_name} has been updated.`, 'success');
        } else {
            const { data: inserted, error } = await ctx.supabase.from('stations').insert(payload).select('id').single();
            if (error) throw error;
            savedStationId = inserted?.id;
            showToast('Station Added', `${payload.station_name} is now registered.`, 'success');
        }

        if (savedStationId && payload.manager_id) {
            await ctx.supabase
                .from('station_managers')
                .upsert({ station_id: savedStationId, profile_id: payload.manager_id }, { onConflict: 'station_id,profile_id' });

            await ctx.supabase
                .from('profiles')
                .update({ station_id: savedStationId })
                .eq('id', payload.manager_id)
                .eq('role', 'manager')
                .is('station_id', null);
        }

        closeModal('stationFormModal');
        await loadStationsAndMetrics();
    } catch (err) {
        showToast('Save Failed', err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

async function toggleStationStatus(stationId) {
    const stn = stationsList.find((s) => s.id === stationId);
    if (!stn) return;

    const nextStatus = stn.status === 'active' ? 'inactive' : 'active';
    const actionLabel = nextStatus === 'active' ? 'Activate' : 'Deactivate';

    const confirmed = await confirmAction({
        title: `${actionLabel} Station`,
        message: `Are you sure you want to ${actionLabel.toLowerCase()} "${stn.station_name}"?`,
        confirmText: actionLabel,
        confirmClass: nextStatus === 'active' ? 'btn-success' : 'btn-danger'
    });
    if (!confirmed) return;

    try {
        const { error } = await ctx.supabase.from('stations').update({ status: nextStatus }).eq('id', stationId);
        if (error) throw error;
        showToast('Status Updated', `${stn.station_name} is now ${nextStatus}.`, 'success');
        await loadStationsAndMetrics();
    } catch (err) {
        showToast('Update Failed', err.message, 'error');
    }
}

async function viewStationPerformance(stationId) {
    const stn = stationsList.find((s) => s.id === stationId);
    if (!stn) return;

    const body = document.getElementById('stationDetailBody');
    document.getElementById('stationDetailTitle').textContent = `${stn.station_name} (${stn.station_code})`;
    showLoading(body, 'Loading station performance...');
    openModal('stationDetailModal');

    try {
        const [ordersRes, delivRes, custRes] = await Promise.all([
            ctx.supabase
                .from('orders')
                .select('order_number, order_date, total_amount, order_status, fulfilment_type')
                .eq('station_id', stationId)
                .order('order_date', { ascending: false })
                .limit(8),
            ctx.supabase
                .from('deliveries')
                .select('id, delivery_status')
                .eq('station_id', stationId),
            ctx.supabase
                .from('customers')
                .select('id', { count: 'exact', head: true })
                .eq('station_id', stationId)
        ]);

        const m = stationMetrics[stationId] || { totalOrders: 0, pendingOrders: 0, totalSales: 0, netContainers: 0 };
        const deliveries = delivRes.data || [];
        const deliveredCount = deliveries.filter((d) => d.delivery_status === 'Delivered').length;
        const pendingDeliveries = deliveries.filter((d) => !['Delivered', 'Failed'].includes(d.delivery_status)).length;
        const recentOrders = ordersRes.data || [];

        body.innerHTML = `
            <div style="margin-bottom:16px;padding:14px;background:var(--bg);border-radius:var(--radius-sm);display:flex;justify-content:space-between;flex-wrap:wrap;gap:12px;">
                <div>
                    <div><strong>Address:</strong> ${escapeHtml(stn.address)}</div>
                    <div><strong>Contact:</strong> ${escapeHtml(stn.contact_number || '—')} | <strong>Manager:</strong> ${escapeHtml(getManagerName(stn.manager_id))}</div>
                </div>
                <div>${statusBadge(stn.status === 'active' ? 'Active' : 'Inactive')}</div>
            </div>

            <div class="kpi-grid" style="margin-bottom:18px;">
                <div class="kpi-card">
                    <div><div class="kpi-label">Total Sales</div><div class="kpi-value" style="font-size:20px;">${formatCurrency(m.totalSales)}</div></div>
                </div>
                <div class="kpi-card">
                    <div><div class="kpi-label">Total Orders</div><div class="kpi-value" style="font-size:20px;">${m.totalOrders}</div><div class="kpi-sub">${m.pendingOrders} active/pending</div></div>
                </div>
                <div class="kpi-card">
                    <div><div class="kpi-label">Deliveries</div><div class="kpi-value" style="font-size:20px;">${deliveredCount}</div><div class="kpi-sub">${pendingDeliveries} pending</div></div>
                </div>
                <div class="kpi-card">
                    <div><div class="kpi-label">Net Containers</div><div class="kpi-value" style="font-size:20px;">${m.netContainers}</div><div class="kpi-sub">${custRes.count || 0} registered customers</div></div>
                </div>
            </div>

            <h4 style="margin-bottom:10px;color:var(--secondary);">Recent Station Orders</h4>
            ${recentOrders.length === 0 ? '<p class="text-muted">No orders recorded for this station yet.</p>' : `
                <div class="table-responsive">
                    <table class="data-table">
                        <thead><tr><th>Order #</th><th>Date</th><th>Fulfilment</th><th class="text-right">Total</th><th>Status</th></tr></thead>
                        <tbody>
                            ${recentOrders.map((o) => `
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
        `;
    } catch (err) {
        body.innerHTML = `<p style="color:var(--danger);">${escapeHtml(err.message)}</p>`;
    }
}

init();
