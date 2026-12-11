// ============================================================================
// AquaTrack: Delivery Management Module (assets/js/deliveries.js)
// ============================================================================

import { fetchAccessibleStations, requireAuth } from './auth.js';
import { renderNavigation } from './navigation.js';
import {
    closeModal,
    debounce,
    escapeHtml,
    formatDate,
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
let driversList = [];
let deliveriesList = [];

async function init() {
    ctx = await requireAuth(['owner', 'manager', 'cashier', 'driver']);
    if (!ctx) return;

    const isDriver = ctx.profile.role === 'driver';
    renderNavigation({
        activeKey: 'deliveries',
        pageTitle: isDriver ? 'My Assigned Deliveries' : 'Delivery Management',
        pageSubtitle: isDriver
            ? 'View assigned customer deliveries and record empty containers collected'
            : 'Assign drivers, set schedules/routes, and track delivery completion',
        profile: ctx.profile
    });

    wireModalClosers();

    const canManageDispatch = ['owner', 'manager'].includes(ctx.profile.role);
    if (canManageDispatch) {
        document.getElementById('manageDriversBtn').style.display = 'inline-flex';
        document.getElementById('manageDriversBtn').addEventListener('click', openDriversModal);
        document.getElementById('addDriverForm').addEventListener('submit', handleAddDriver);
    }

    if (isDriver) {
        document.getElementById('delStationFilter').style.display = 'none';
    }

    document.getElementById('assignDeliveryForm').addEventListener('submit', handleAssignDelivery);
    document.getElementById('updateDeliveryForm').addEventListener('submit', handleUpdateProgress);
    document.getElementById('updDeliveryStatus').addEventListener('change', syncProgressFields);
    document.getElementById('gallonStatusForm').addEventListener('submit', handleGallonUpdate);
    document.getElementById('galActionType').addEventListener('change', syncGallonFields);

    document.getElementById('delSearchInput').addEventListener('input', debounce(renderTable, 200));
    document.getElementById('delStationFilter').addEventListener('change', renderTable);
    document.getElementById('delStatusFilter').addEventListener('change', renderTable);
    document.getElementById('delDateFilter').addEventListener('change', renderTable);

    await loadReferenceData();
    await loadDeliveries();
}

async function loadReferenceData() {
    if (ctx.profile.role !== 'driver') {
        stationsList = await fetchAccessibleStations(ctx.supabase);
        document.getElementById('delStationFilter').innerHTML = '<option value="">All Stations</option>' +
            stationsList.map((s) => `<option value="${s.id}">${escapeHtml(s.station_name)}</option>`).join('');

        const activeStations = stationsList.filter((s) => s.status === 'active');
        const sharedOpt = ctx.profile.role === 'owner' ? '<option value="">All Stations (Shared)</option>' : '';
        document.getElementById('newDriverStation').innerHTML = sharedOpt +
            activeStations.map((s) => `<option value="${s.id}">${escapeHtml(s.station_name)}</option>`).join('');
    }

    // Ensure any staff profile with role='driver' has a synced drivers row (Owner/Manager)
    if (['owner', 'manager'].includes(ctx.profile.role)) {
        const { data: driverProfiles } = await ctx.supabase
            .from('profiles')
            .select('id, full_name, station_id, is_active')
            .eq('role', 'driver')
            .eq('is_active', true);

        if (driverProfiles && driverProfiles.length > 0) {
            const { data: existingDrivers } = await ctx.supabase
                .from('drivers')
                .select('profile_id')
                .not('profile_id', 'is', null);
            const existingIds = new Set((existingDrivers || []).map((d) => d.profile_id));
            const missing = driverProfiles.filter((p) => !existingIds.has(p.id));
            if (missing.length > 0) {
                await ctx.supabase.from('drivers').insert(
                    missing.map((p) => ({
                        profile_id: p.id,
                        station_id: p.station_id,
                        driver_name: p.full_name,
                        status: 'Active'
                    }))
                );
            }
        }
    }

    const { data: drivers } = await ctx.supabase
        .from('drivers')
        .select('id, driver_name, contact_number, station_id, status')
        .order('driver_name');

    driversList = drivers || [];
}

async function loadDeliveries() {
    const container = document.getElementById('deliveriesTableContainer');
    showLoading(container, 'Loading deliveries...');

    try {
        const { data, error } = await ctx.supabase
            .from('deliveries')
            .select(`
                *,
                stations ( station_name ),
                drivers ( id, driver_name, contact_number ),
                orders (
                    id, order_number, total_amount, order_status, remarks,
                    customers ( id, full_name, contact_number, address, service_area )
                )
            `)
            .order('scheduled_date', { ascending: false })
            .order('created_at', { ascending: false })
            .limit(300);

        if (error) throw error;
        deliveriesList = data || [];

        const pendingAssign = deliveriesList.filter((d) => d.delivery_status === 'Pending Assignment').length;
        const active = deliveriesList.filter((d) => ['Assigned', 'Out for Delivery'].includes(d.delivery_status)).length;
        const delivered = deliveriesList.filter((d) => d.delivery_status === 'Delivered').length;
        const failed = deliveriesList.filter((d) => ['Failed', 'Rescheduled'].includes(d.delivery_status)).length;

        document.getElementById('kpiDelPendingAssign').textContent = pendingAssign;
        document.getElementById('kpiDelActive').textContent = active;
        document.getElementById('kpiDelDelivered').textContent = delivered;
        document.getElementById('kpiDelFailed').textContent = failed;

        renderTable();
    } catch (err) {
        showToast('Load Error', err.message, 'error');
        showEmptyState(container, 'Unable to load deliveries', err.message, 'alert-triangle');
    }
}

function renderTable() {
    const container = document.getElementById('deliveriesTableContainer');
    const search = document.getElementById('delSearchInput').value.trim().toLowerCase();
    const stn = document.getElementById('delStationFilter').value;
    const status = document.getElementById('delStatusFilter').value;
    const dateVal = document.getElementById('delDateFilter').value;

    const filtered = deliveriesList.filter((d) => {
        if (stn && d.station_id !== stn) return false;
        if (status && d.delivery_status !== status) return false;
        if (dateVal && d.scheduled_date !== dateVal) return false;
        if (search) {
            const cust = d.orders?.customers;
            const hay = `${d.delivery_number} ${d.orders?.order_number || ''} ${cust?.full_name || ''} ${d.service_area} ${d.drivers?.driver_name || ''}`.toLowerCase();
            if (!hay.includes(search)) return false;
        }
        return true;
    });

    if (filtered.length === 0) {
        showEmptyState(container, 'No deliveries found', 'No delivery orders match your current filters.', 'truck');
        return;
    }

    const canAssign = ['owner', 'manager'].includes(ctx.profile.role);
    const canUpdateProgress = ['owner', 'manager', 'driver'].includes(ctx.profile.role);

    container.innerHTML = `
        <div class="table-responsive">
            <table class="data-table">
                <thead>
                    <tr>
                        <th>Delivery # / Order #</th>
                        <th>Customer &amp; Address</th>
                        <th>Route / Area</th>
                        <th>Schedule</th>
                        <th>Driver</th>
                        <th class="text-center">Gallons (Out / Empties)</th>
                        <th>Status</th>
                        <th class="text-right">Actions</th>
                    </tr>
                </thead>
                <tbody>
                    ${filtered.map((d) => {
                        const cust = d.orders?.customers;
                        const isDone = d.delivery_status === 'Delivered';
                        return `
                            <tr>
                                <td>
                                    <div class="fw-600">${escapeHtml(d.delivery_number)}</div>
                                    <div class="text-muted" style="font-size:11.5px;">${escapeHtml(d.orders?.order_number || '—')} &bull; ${escapeHtml(d.stations?.station_name || '')}</div>
                                </td>
                                <td>
                                    <div class="fw-600">${escapeHtml(cust?.full_name || '—')}</div>
                                    <div class="text-muted" style="font-size:12px;">${escapeHtml(cust?.contact_number || '')}</div>
                                    <div class="text-muted" style="font-size:11.5px;">${escapeHtml(cust?.address || '')}</div>
                                </td>
                                <td>${escapeHtml(d.service_area)}</td>
                                <td>
                                    <div>${formatDate(d.scheduled_date)}</div>
                                    ${d.delivered_at ? `<div class="text-muted" style="font-size:11px;">Done: ${formatDateTime(d.delivered_at)}</div>` : ''}
                                </td>
                                <td>${escapeHtml(d.drivers?.driver_name || 'Unassigned')}</td>
                                <td class="text-center fw-600">${d.containers_to_deliver} / ${d.empty_containers_collected}</td>
                                <td>
                                    ${statusBadge(d.delivery_status)}
                                    ${d.failure_reason ? `<div class="text-muted" style="font-size:11px;margin-top:3px;color:var(--danger);">${escapeHtml(d.failure_reason)}</div>` : ''}
                                </td>
                                <td class="text-right">
                                    <div style="display:inline-flex;gap:5px;">
                                        ${canAssign && !isDone ? `
                                            <button type="button" class="btn btn-sm btn-outline" data-assign-del="${d.id}">
                                                ${d.driver_id ? 'Reassign' : 'Assign'}
                                            </button>
                                        ` : ''}
                                        ${canUpdateProgress && !isDone ? `
                                            <button type="button" class="btn btn-sm btn-primary" data-upd-del="${d.id}">
                                                Update
                                            </button>
                                        ` : ''}
                                        ${canUpdateProgress ? `
                                            <button type="button" class="btn btn-sm btn-outline" data-gallon-del="${d.id}" title="Update Gallon Pickup / Return Status">
                                                Gallons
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

    container.querySelectorAll('[data-assign-del]').forEach((btn) => {
        btn.addEventListener('click', () => openAssignModal(btn.getAttribute('data-assign-del')));
    });
    container.querySelectorAll('[data-upd-del]').forEach((btn) => {
        btn.addEventListener('click', () => openUpdateProgressModal(btn.getAttribute('data-upd-del')));
    });
    container.querySelectorAll('[data-gallon-del]').forEach((btn) => {
        btn.addEventListener('click', () => openGallonModal(btn.getAttribute('data-gallon-del')));
    });

    refreshIcons();
}

function openAssignModal(deliveryId) {
    const del = deliveriesList.find((d) => d.id === deliveryId);
    if (!del) return;

    const allActiveDrivers = driversList.filter((dr) => dr.status === 'Active');
    if (allActiveDrivers.length === 0) {
        showToast('No Drivers Available', 'Add an active driver first via Manage Drivers.', 'warning');
        openDriversModal();
        return;
    }

    const stationDrivers = allActiveDrivers.filter((dr) => !dr.station_id || dr.station_id === del.station_id);
    const selectableDrivers = stationDrivers.length > 0 ? stationDrivers : allActiveDrivers;

    document.getElementById('assignModalTitle').textContent = `Assign ${del.delivery_number}`;
    document.getElementById('assignDeliveryId').value = del.id;
    document.getElementById('assignDriverSelect').innerHTML = selectableDrivers
        .map((dr) => {
            const stn = stationsList.find((s) => s.id === dr.station_id);
            const stnLabel = stn ? stn.station_name : 'All Stations';
            return `<option value="${dr.id}">${escapeHtml(dr.driver_name)} (${escapeHtml(stnLabel)}${dr.contact_number ? ' • ' + escapeHtml(dr.contact_number) : ''})</option>`;
        })
        .join('');
    if (del.driver_id && selectableDrivers.some((dr) => dr.id === del.driver_id)) {
        document.getElementById('assignDriverSelect').value = del.driver_id;
    }

    document.getElementById('assignDate').value = del.scheduled_date || toISODateLocal(new Date());
    document.getElementById('assignServiceArea').value = del.service_area || '';
    document.getElementById('assignContainersCount').value = del.containers_to_deliver ?? 0;
    document.getElementById('assignRemarks').value = del.remarks || '';
    openModal('assignDeliveryModal');
}

async function handleAssignDelivery(e) {
    e.preventDefault();
    const btn = document.getElementById('confirmAssignBtn');
    btn.disabled = true;

    try {
        const { error } = await ctx.supabase.rpc('assign_delivery', {
            p_delivery_id: document.getElementById('assignDeliveryId').value,
            p_driver_id: document.getElementById('assignDriverSelect').value,
            p_scheduled_date: document.getElementById('assignDate').value,
            p_service_area: document.getElementById('assignServiceArea').value.trim(),
            p_containers_to_deliver: parseInt(document.getElementById('assignContainersCount').value, 10),
            p_remarks: document.getElementById('assignRemarks').value.trim() || null
        });

        if (error) throw error;
        showToast('Delivery Assigned', 'Driver and schedule assigned successfully.', 'success');
        closeModal('assignDeliveryModal');
        await loadDeliveries();
    } catch (err) {
        showToast('Assignment Failed', err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

function openUpdateProgressModal(deliveryId) {
    const del = deliveriesList.find((d) => d.id === deliveryId);
    if (!del) return;

    const cust = del.orders?.customers;
    document.getElementById('updateDelModalTitle').textContent = `Update ${del.delivery_number}`;
    document.getElementById('updDeliveryId').value = del.id;
    document.getElementById('updDeliverySummary').innerHTML = `
        <div>
            <strong>${escapeHtml(cust?.full_name || 'Customer')}</strong> &bull; ${escapeHtml(cust?.address || '')}<br>
            <span>Gallons to Deliver: <strong>${del.containers_to_deliver}</strong></span>
        </div>
    `;

    const defaultStatus = del.delivery_status === 'Out for Delivery' ? 'Delivered' : 'Out for Delivery';
    document.getElementById('updDeliveryStatus').value = defaultStatus;
    document.getElementById('updEmptyCollected').value = del.containers_to_deliver || 0;
    document.getElementById('updFailureReason').value = '';
    document.getElementById('updDelRemarks').value = del.remarks || '';
    syncProgressFields();
    openModal('updateDeliveryModal');
}

function syncProgressFields() {
    const status = document.getElementById('updDeliveryStatus').value;
    document.getElementById('updEmptiesGroup').style.display = status === 'Delivered' ? 'flex' : 'none';
    document.getElementById('updFailureGroup').style.display = status === 'Failed' ? 'flex' : 'none';
    document.getElementById('updFailureReason').required = status === 'Failed';
}

async function handleUpdateProgress(e) {
    e.preventDefault();
    const btn = document.getElementById('saveDelProgressBtn');
    btn.disabled = true;

    try {
        const status = document.getElementById('updDeliveryStatus').value;
        const empties = status === 'Delivered' ? parseInt(document.getElementById('updEmptyCollected').value || '0', 10) : 0;
        const failReason = status === 'Failed' ? document.getElementById('updFailureReason').value.trim() : null;

        const { error } = await ctx.supabase.rpc('update_delivery_progress', {
            p_delivery_id: document.getElementById('updDeliveryId').value,
            p_new_status: status,
            p_empty_collected: empties,
            p_failure_reason: failReason,
            p_remarks: document.getElementById('updDelRemarks').value.trim() || null
        });

        if (error) throw error;
        showToast('Delivery Updated', `Status set to ${status}.`, 'success');
        closeModal('updateDeliveryModal');
        await loadDeliveries();
    } catch (err) {
        showToast('Update Error', err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

async function openGallonModal(deliveryId) {
    const del = deliveriesList.find((d) => d.id === deliveryId);
    if (!del) return;

    const cust = del.orders?.customers;
    document.getElementById('gallonModalTitle').textContent = `Gallon Status – ${del.delivery_number}`;
    document.getElementById('galDeliveryId').value = del.id;
    document.getElementById('galSummaryBanner').innerHTML = `
        <div>
            <strong>${escapeHtml(cust?.full_name || 'Customer')}</strong> (${escapeHtml(del.orders?.order_number || '—')})<br>
            <span>Delivery Status: <strong>${escapeHtml(del.delivery_status)}</strong> &bull; Scheduled Gallons: <strong>${del.containers_to_deliver}</strong> &bull; Empties Collected: <strong>${del.empty_containers_collected}</strong></span>
        </div>
    `;

    document.getElementById('galActionType').value = 'Returned';
    document.getElementById('galIssuedQty').value = 0;
    document.getElementById('galReturnedQty').value = Math.max(1, Number(del.containers_to_deliver || 1) - Number(del.empty_containers_collected || 0));
    document.getElementById('galRemarks').value = '';
    syncGallonFields();

    const histEl = document.getElementById('galOrderHistory');
    histEl.innerHTML = '<div class="form-help">Loading order gallon history...</div>';
    openModal('gallonStatusModal');

    if (del.order_id) {
        const { data: txList } = await ctx.supabase
            .from('container_transactions')
            .select('transaction_code, transaction_type, quantity, transaction_date, remarks')
            .eq('order_id', del.order_id)
            .order('transaction_date', { ascending: false });

        if (txList && txList.length > 0) {
            histEl.innerHTML = `
                <div style="font-weight:600;font-size:12.5px;margin-bottom:6px;">Recorded Gallon Movements for This Order</div>
                <div class="table-responsive">
                    <table class="data-table">
                        <thead><tr><th>Code</th><th>Type</th><th class="text-right">Qty</th><th>Date</th><th>Remarks</th></tr></thead>
                        <tbody>
                            ${txList.map((t) => `
                                <tr>
                                    <td class="fw-600">${escapeHtml(t.transaction_code)}</td>
                                    <td>${statusBadge(t.transaction_type)}</td>
                                    <td class="text-right fw-600">${t.quantity}</td>
                                    <td>${formatDateTime(t.transaction_date)}</td>
                                    <td>${escapeHtml(t.remarks || '—')}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
            `;
        } else {
            histEl.innerHTML = '<div class="form-help">No container movements recorded on this order yet.</div>';
        }
    } else {
        histEl.innerHTML = '';
    }
}

function syncGallonFields() {
    const action = document.getElementById('galActionType').value;
    const showIssued = action === 'Issued' || action === 'Swap';
    const showReturned = action === 'Returned' || action === 'Swap';

    document.getElementById('galIssuedGroup').style.display = showIssued ? 'flex' : 'none';
    document.getElementById('galReturnedGroup').style.display = showReturned ? 'flex' : 'none';
    document.getElementById('galIssuedQty').required = showIssued;
    document.getElementById('galReturnedQty').required = showReturned;
}

async function handleGallonUpdate(e) {
    e.preventDefault();
    const btn = document.getElementById('saveGallonStatusBtn');
    btn.disabled = true;

    try {
        const action = document.getElementById('galActionType').value;
        const issuedQty = (action === 'Issued' || action === 'Swap')
            ? parseInt(document.getElementById('galIssuedQty').value || '0', 10)
            : 0;
        const returnedQty = (action === 'Returned' || action === 'Swap')
            ? parseInt(document.getElementById('galReturnedQty').value || '0', 10)
            : 0;

        const { error } = await ctx.supabase.rpc('driver_update_gallon_status', {
            p_delivery_id: document.getElementById('galDeliveryId').value,
            p_gallon_action: action,
            p_issued_qty: issuedQty,
            p_returned_qty: returnedQty,
            p_remarks: document.getElementById('galRemarks').value.trim() || null
        });

        if (error) throw error;

        showToast('Gallon Status Updated', 'Container movement and delivery record synced.', 'success');
        closeModal('gallonStatusModal');
        await loadDeliveries();
    } catch (err) {
        showToast('Gallon Update Error', err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

function openDriversModal() {
    renderDriversList();
    openModal('driversModal');
}

function renderDriversList() {
    const container = document.getElementById('driversListContainer');
    if (driversList.length === 0) {
        showEmptyState(container, 'No drivers registered', 'Add a delivery driver above or assign the Delivery Personnel role in Users.', 'truck');
        return;
    }

    container.innerHTML = `
        <div class="table-responsive">
            <table class="data-table">
                <thead><tr><th>Driver Name</th><th>Contact</th><th>Station</th><th>Status</th><th class="text-right">Action</th></tr></thead>
                <tbody>
                    ${driversList.map((dr) => {
                        const stn = stationsList.find((s) => s.id === dr.station_id);
                        return `
                            <tr>
                                <td>
                                    <div class="fw-600">${escapeHtml(dr.driver_name)}</div>
                                    ${dr.profile_id ? '<div class="text-muted" style="font-size:11px;">Linked to Staff Login</div>' : ''}
                                </td>
                                <td>${escapeHtml(dr.contact_number || '—')}</td>
                                <td>${escapeHtml(stn?.station_name || 'All Stations')}</td>
                                <td>${statusBadge(dr.status)}</td>
                                <td class="text-right">
                                    <button type="button" class="btn btn-sm btn-outline" data-toggle-driver="${dr.id}">
                                        ${dr.status === 'Active' ? 'Deactivate' : 'Activate'}
                                    </button>
                                </td>
                            </tr>
                        `;
                    }).join('')}
                </tbody>
            </table>
        </div>
    `;

    container.querySelectorAll('[data-toggle-driver]').forEach((btn) => {
        btn.addEventListener('click', () => toggleDriverStatus(btn.getAttribute('data-toggle-driver')));
    });
}

async function toggleDriverStatus(driverId) {
    const dr = driversList.find((d) => d.id === driverId);
    if (!dr) return;
    const nextStatus = dr.status === 'Active' ? 'Inactive' : 'Active';
    try {
        const { error } = await ctx.supabase
            .from('drivers')
            .update({ status: nextStatus })
            .eq('id', driverId);
        if (error) throw error;
        showToast('Driver Updated', `${dr.driver_name} is now ${nextStatus}.`, 'success');
        await loadReferenceData();
        renderDriversList();
    } catch (err) {
        showToast('Update Failed', err.message, 'error');
    }
}

async function handleAddDriver(e) {
    e.preventDefault();
    const btn = document.getElementById('addDriverBtn');
    btn.disabled = true;

    try {
        const payload = {
            driver_name: document.getElementById('newDriverName').value.trim(),
            contact_number: document.getElementById('newDriverContact').value.trim() || null,
            station_id: document.getElementById('newDriverStation').value || null,
            status: 'Active'
        };
        const { error } = await ctx.supabase.from('drivers').insert(payload);
        if (error) throw error;

        showToast('Driver Added', `${payload.driver_name} added to delivery roster.`, 'success');
        document.getElementById('addDriverForm').reset();
        await loadReferenceData();
        renderDriversList();
    } catch (err) {
        showToast('Save Failed', err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

init();
