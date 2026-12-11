// ============================================================================
// AquaTrack: Management Reports & Analytics (assets/js/reports.js)
// ============================================================================

import { fetchAccessibleStations, requireAuth } from './auth.js';
import { renderNavigation } from './navigation.js';
import {
    debounce,
    escapeHtml,
    exportToCSV,
    formatCurrency,
    formatDate,
    formatDateTime,
    refreshIcons,
    showEmptyState,
    showLoading,
    showToast,
    statusBadge,
    toISODateLocal
} from './utilities.js';

let ctx = null;
let stationsList = [];
let currentHeaders = [];
let currentRows = [];
let currentTitle = 'Report';

async function init() {
    ctx = await requireAuth(['owner', 'manager']);
    if (!ctx) return;

    renderNavigation({
        activeKey: 'reports',
        pageTitle: 'Reports & Analytics',
        pageSubtitle: 'Generate operational, sales, delivery, and container accountability reports',
        profile: ctx.profile
    });

    stationsList = await fetchAccessibleStations(ctx.supabase);
    document.getElementById('reportStationFilter').innerHTML =
        (ctx.profile.role === 'owner' || stationsList.length > 1 ? '<option value="">All Accessible Stations</option>' : '') +
        stationsList.map((s) => `<option value="${s.id}">${escapeHtml(s.station_name)}</option>`).join('');

    const todayStr = toISODateLocal(new Date());
    document.getElementById('reportFromDate').value = `${todayStr.slice(0, 7)}-01`;
    document.getElementById('reportToDate').value = todayStr;

    document.getElementById('reportTypeSelect').addEventListener('change', generateReport);
    document.getElementById('reportStationFilter').addEventListener('change', generateReport);
    document.getElementById('reportFromDate').addEventListener('change', generateReport);
    document.getElementById('reportToDate').addEventListener('change', generateReport);
    document.getElementById('reportSearchInput').addEventListener('input', debounce(renderReportTable, 200));

    document.getElementById('exportCsvBtn').addEventListener('click', () => {
        if (currentRows.length === 0) {
            showToast('No Data', 'There are no rows to export.', 'warning');
            return;
        }
        const safeName = currentTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-');
        exportToCSV(`${safeName}-${toISODateLocal()}.csv`, currentHeaders, currentRows.map((r) => r.raw));
        showToast('Export Complete', 'CSV file downloaded.', 'success');
    });

    await generateReport();
}

function getFilters() {
    return {
        type: document.getElementById('reportTypeSelect').value,
        stationId: document.getElementById('reportStationFilter').value,
        from: document.getElementById('reportFromDate').value,
        to: document.getElementById('reportToDate').value
    };
}

function inDateRange(isoStr, from, to) {
    if (!isoStr) return false;
    const d = toISODateLocal(new Date(isoStr));
    if (from && d < from) return false;
    if (to && d > to) return false;
    return true;
}

async function generateReport() {
    const container = document.getElementById('reportTableContainer');
    const summaryEl = document.getElementById('reportSummaryBanner');
    showLoading(container, 'Generating report from database...');
    summaryEl.innerHTML = '';

    const { type, stationId, from, to } = getFilters();
    const sel = document.getElementById('reportTypeSelect');
    currentTitle = sel.options[sel.selectedIndex].textContent;

    try {
        if (['daily_sales', 'weekly_sales', 'monthly_sales', 'sales_by_station'].includes(type)) {
            let q = ctx.supabase.from('sales_transactions').select('*, stations(station_name), customers(full_name)');
            if (stationId) q = q.eq('station_id', stationId);
            const { data, error } = await q;
            if (error) throw error;

            const filtered = (data || []).filter((s) => inDateRange(s.transaction_date, from, to));
            buildSalesAggregationReport(type, filtered);
        } else if (type === 'sales_by_product') {
            let q = ctx.supabase.from('orders').select('id, station_id, order_date, order_status, order_items(quantity, subtotal, products(product_name))').neq('order_status', 'Cancelled');
            if (stationId) q = q.eq('station_id', stationId);
            const { data, error } = await q;
            if (error) throw error;

            const filtered = (data || []).filter((o) => inDateRange(o.order_date, from, to));
            const map = {};
            for (const o of filtered) {
                for (const it of o.order_items || []) {
                    const name = it.products?.product_name || 'Product';
                    if (!map[name]) map[name] = { qty: 0, rev: 0, orders: 0 };
                    map[name].qty += Number(it.quantity || 0);
                    map[name].rev += Number(it.subtotal || 0);
                    map[name].orders += 1;
                }
            }
            currentHeaders = ['Product Name', 'Line Orders', 'Units Sold', 'Gross Revenue'];
            currentRows = Object.entries(map).sort((a, b) => b[1].rev - a[1].rev).map(([name, m]) => ({
                raw: [name, m.orders, m.qty, m.rev.toFixed(2)],
                cells: [`<td class="fw-600">${escapeHtml(name)}</td>`, `<td>${m.orders}</td>`, `<td>${m.qty}</td>`, `<td class="text-right fw-600">${formatCurrency(m.rev)}</td>`]
            }));
            const totalUnits = Object.values(map).reduce((s, m) => s + m.qty, 0);
            const totalRev = Object.values(map).reduce((s, m) => s + m.rev, 0);
            renderSummary([
                { label: 'Products Sold', value: currentRows.length },
                { label: 'Total Units', value: totalUnits },
                { label: 'Total Product Revenue', value: formatCurrency(totalRev) }
            ]);
        } else if (['customer_orders', 'pending_orders'].includes(type)) {
            let q = ctx.supabase.from('orders').select('order_number, order_date, order_source, fulfilment_type, order_status, total_amount, customers(full_name, customer_code), stations(station_name)').order('order_date', { ascending: false });
            if (stationId) q = q.eq('station_id', stationId);
            const { data, error } = await q;
            if (error) throw error;

            let rows = (data || []).filter((o) => inDateRange(o.order_date, from, to));
            if (type === 'pending_orders') {
                rows = rows.filter((o) => !['Completed', 'Cancelled'].includes(o.order_status));
            }
            currentHeaders = ['Order #', 'Date', 'Customer', 'Station', 'Source', 'Fulfilment', 'Status', 'Total Amount'];
            currentRows = rows.map((o) => ({
                raw: [o.order_number, formatDateTime(o.order_date), o.customers?.full_name || '', o.stations?.station_name || '', o.order_source, o.fulfilment_type, o.order_status, Number(o.total_amount).toFixed(2)],
                cells: [
                    `<td class="fw-600">${escapeHtml(o.order_number)}</td>`,
                    `<td>${formatDateTime(o.order_date)}</td>`,
                    `<td>${escapeHtml(o.customers?.full_name || '—')}</td>`,
                    `<td>${escapeHtml(o.stations?.station_name || '—')}</td>`,
                    `<td>${escapeHtml(o.order_source)}</td>`,
                    `<td>${escapeHtml(o.fulfilment_type)}</td>`,
                    `<td>${statusBadge(o.order_status)}</td>`,
                    `<td class="text-right fw-600">${formatCurrency(o.total_amount)}</td>`
                ]
            }));
            const totalAmt = rows.filter((r) => r.order_status !== 'Cancelled').reduce((s, r) => s + Number(r.total_amount || 0), 0);
            renderSummary([
                { label: 'Orders Count', value: rows.length },
                { label: 'Total Order Value', value: formatCurrency(totalAmt) }
            ]);
        } else if (type === 'delivery_performance') {
            let q = ctx.supabase.from('deliveries').select('*, stations(station_name), drivers(driver_name), orders(order_number, customers(full_name))').order('scheduled_date', { ascending: false });
            if (stationId) q = q.eq('station_id', stationId);
            const { data, error } = await q;
            if (error) throw error;

            const rows = (data || []).filter((d) => (!from || d.scheduled_date >= from) && (!to || d.scheduled_date <= to));
            currentHeaders = ['Delivery #', 'Order #', 'Customer', 'Station', 'Driver', 'Area', 'Scheduled', 'Status', 'Delivered Qty', 'Empties Collected'];
            currentRows = rows.map((d) => ({
                raw: [d.delivery_number, d.orders?.order_number || '', d.orders?.customers?.full_name || '', d.stations?.station_name || '', d.drivers?.driver_name || 'Unassigned', d.service_area, d.scheduled_date, d.delivery_status, d.containers_to_deliver, d.empty_containers_collected],
                cells: [
                    `<td class="fw-600">${escapeHtml(d.delivery_number)}</td>`,
                    `<td>${escapeHtml(d.orders?.order_number || '—')}</td>`,
                    `<td>${escapeHtml(d.orders?.customers?.full_name || '—')}</td>`,
                    `<td>${escapeHtml(d.stations?.station_name || '—')}</td>`,
                    `<td>${escapeHtml(d.drivers?.driver_name || 'Unassigned')}</td>`,
                    `<td>${escapeHtml(d.service_area)}</td>`,
                    `<td>${formatDate(d.scheduled_date)}</td>`,
                    `<td>${statusBadge(d.delivery_status)}</td>`,
                    `<td class="text-right">${d.containers_to_deliver}</td>`,
                    `<td class="text-right">${d.empty_containers_collected}</td>`
                ]
            }));
            const delivered = rows.filter((d) => d.delivery_status === 'Delivered').length;
            const failed = rows.filter((d) => d.delivery_status === 'Failed').length;
            const rate = rows.length ? ((delivered / rows.length) * 100).toFixed(1) : '0.0';
            renderSummary([
                { label: 'Total Deliveries', value: rows.length },
                { label: 'Delivered', value: `${delivered} (${rate}%)` },
                { label: 'Failed', value: failed }
            ]);
        } else if (type === 'container_movements') {
            let q = ctx.supabase.from('container_transactions').select('*, customers(full_name), stations(station_name), orders(order_number)').order('transaction_date', { ascending: false });
            if (stationId) q = q.eq('station_id', stationId);
            const { data, error } = await q;
            if (error) throw error;

            const rows = (data || []).filter((t) => inDateRange(t.transaction_date, from, to));
            currentHeaders = ['Code', 'Date', 'Customer', 'Station', 'Order #', 'Type', 'Quantity', 'Deposit Amount', 'Remarks'];
            currentRows = rows.map((t) => ({
                raw: [t.transaction_code, formatDateTime(t.transaction_date), t.customers?.full_name || '', t.stations?.station_name || '', t.orders?.order_number || '', t.transaction_type, t.quantity, Number(t.deposit_amount).toFixed(2), t.remarks || ''],
                cells: [
                    `<td class="fw-600">${escapeHtml(t.transaction_code)}</td>`,
                    `<td>${formatDateTime(t.transaction_date)}</td>`,
                    `<td>${escapeHtml(t.customers?.full_name || '—')}</td>`,
                    `<td>${escapeHtml(t.stations?.station_name || '—')}</td>`,
                    `<td>${escapeHtml(t.orders?.order_number || '—')}</td>`,
                    `<td>${statusBadge(t.transaction_type)}</td>`,
                    `<td class="text-right">${t.quantity}</td>`,
                    `<td class="text-right">${formatCurrency(t.deposit_amount)}</td>`,
                    `<td>${escapeHtml(t.remarks || '—')}</td>`
                ]
            }));
            const issued = rows.filter((r) => r.transaction_type === 'Issued').reduce((s, r) => s + r.quantity, 0);
            const returned = rows.filter((r) => r.transaction_type === 'Returned').reduce((s, r) => s + r.quantity, 0);
            renderSummary([
                { label: 'Transactions', value: rows.length },
                { label: 'Total Issued', value: issued },
                { label: 'Total Returned', value: returned }
            ]);
        } else if (type === 'outstanding_containers' || type === 'customer_deposits') {
            let q = ctx.supabase.from('customer_container_balances').select('*').order('outstanding_containers', { ascending: false });
            if (stationId) q = q.eq('station_id', stationId);
            const { data, error } = await q;
            if (error) throw error;

            let rows = data || [];
            if (type === 'outstanding_containers') {
                rows = rows.filter((r) => Number(r.outstanding_containers) > 0);
                currentHeaders = ['Customer Code', 'Customer Name', 'Contact', 'Service Area', 'Issued', 'Returned', 'Outstanding Gallons'];
                currentRows = rows.map((r) => ({
                    raw: [r.customer_code, r.full_name, r.contact_number, r.service_area, r.total_issued, r.total_returned, r.outstanding_containers],
                    cells: [
                        `<td class="fw-600">${escapeHtml(r.customer_code)}</td>`,
                        `<td class="fw-600">${escapeHtml(r.full_name)}</td>`,
                        `<td>${escapeHtml(r.contact_number)}</td>`,
                        `<td>${escapeHtml(r.service_area)}</td>`,
                        `<td class="text-right">${r.total_issued}</td>`,
                        `<td class="text-right">${r.total_returned}</td>`,
                        `<td class="text-right fw-600" style="color:var(--warning);">${r.outstanding_containers}</td>`
                    ]
                }));
                const totalOut = rows.reduce((s, r) => s + Number(r.outstanding_containers || 0), 0);
                renderSummary([
                    { label: 'Customers with Unreturned Gallons', value: rows.length },
                    { label: 'Total Outstanding Gallons', value: totalOut }
                ]);
            } else {
                rows = rows.filter((r) => Number(r.total_deposits_received) > 0 || Number(r.total_deposits_refunded) > 0);
                currentHeaders = ['Customer Code', 'Customer Name', 'Service Area', 'Deposits Received', 'Deposits Refunded', 'Net Deposit Held'];
                currentRows = rows.map((r) => ({
                    raw: [r.customer_code, r.full_name, r.service_area, Number(r.total_deposits_received).toFixed(2), Number(r.total_deposits_refunded).toFixed(2), Number(r.net_deposit_balance).toFixed(2)],
                    cells: [
                        `<td class="fw-600">${escapeHtml(r.customer_code)}</td>`,
                        `<td class="fw-600">${escapeHtml(r.full_name)}</td>`,
                        `<td>${escapeHtml(r.service_area)}</td>`,
                        `<td class="text-right">${formatCurrency(r.total_deposits_received)}</td>`,
                        `<td class="text-right">${formatCurrency(r.total_deposits_refunded)}</td>`,
                        `<td class="text-right fw-600">${formatCurrency(r.net_deposit_balance)}</td>`
                    ]
                }));
                const rec = rows.reduce((s, r) => s + Number(r.total_deposits_received || 0), 0);
                const ref = rows.reduce((s, r) => s + Number(r.total_deposits_refunded || 0), 0);
                renderSummary([
                    { label: 'Total Received', value: formatCurrency(rec) },
                    { label: 'Total Refunded', value: formatCurrency(ref) },
                    { label: 'Net Deposits Held', value: formatCurrency(rec - ref) }
                ]);
            }
        }

        renderReportTable();
    } catch (err) {
        showToast('Report Error', err.message, 'error');
        showEmptyState(container, 'Unable to generate report', err.message, 'alert-triangle');
    }
}

function buildSalesAggregationReport(type, sales) {
    const groups = {};
    for (const s of sales) {
        const d = new Date(s.transaction_date);
        let key;
        if (type === 'daily_sales') {
            key = toISODateLocal(d);
        } else if (type === 'weekly_sales') {
            const copy = new Date(d);
            const day = copy.getDay();
            copy.setDate(copy.getDate() - day + (day === 0 ? -6 : 1));
            key = `Week of ${toISODateLocal(copy)}`;
        } else if (type === 'monthly_sales') {
            key = toISODateLocal(d).slice(0, 7);
        } else {
            key = s.stations?.station_name || 'Unknown Station';
        }

        if (!groups[key]) groups[key] = { count: 0, billed: 0, paid: 0 };
        groups[key].count += 1;
        groups[key].billed += Number(s.total_amount || 0);
        groups[key].paid += Number(s.amount_paid || 0);
    }

    const keys = Object.keys(groups).sort();
    currentHeaders = [type === 'sales_by_station' ? 'Station' : 'Period', 'Transactions', 'Total Billed', 'Total Collected'];
    currentRows = keys.map((k) => {
        const g = groups[k];
        return {
            raw: [k, g.count, g.billed.toFixed(2), g.paid.toFixed(2)],
            cells: [
                `<td class="fw-600">${escapeHtml(k)}</td>`,
                `<td>${g.count}</td>`,
                `<td class="text-right">${formatCurrency(g.billed)}</td>`,
                `<td class="text-right fw-600">${formatCurrency(g.paid)}</td>`
            ]
        };
    });

    const sumPaid = Object.values(groups).reduce((s, g) => s + g.paid, 0);
    const sumBilled = Object.values(groups).reduce((s, g) => s + g.billed, 0);
    renderSummary([
        { label: 'Total Transactions', value: sales.length },
        { label: 'Total Billed', value: formatCurrency(sumBilled) },
        { label: 'Total Collected', value: formatCurrency(sumPaid) }
    ]);
}

function renderSummary(items) {
    const el = document.getElementById('reportSummaryBanner');
    el.innerHTML = `
        <div class="kpi-grid-auto">
            ${items.map((it) => `
                <div class="kpi-card" style="padding:14px 16px;">
                    <div><div class="kpi-label">${escapeHtml(it.label)}</div><div class="kpi-value" style="font-size:20px;">${escapeHtml(String(it.value))}</div></div>
                </div>
            `).join('')}
        </div>
    `;
}

function renderReportTable() {
    const container = document.getElementById('reportTableContainer');
    const search = document.getElementById('reportSearchInput').value.trim().toLowerCase();

    const filtered = !search
        ? currentRows
        : currentRows.filter((r) => r.raw.join(' ').toLowerCase().includes(search));

    if (filtered.length === 0) {
        showEmptyState(container, 'No report rows found', 'Adjust date range, station filter, or search criteria.', 'file-text');
        return;
    }

    container.innerHTML = `
        <div class="table-responsive">
            <table class="data-table">
                <thead>
                    <tr>${currentHeaders.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr>
                </thead>
                <tbody>
                    ${filtered.map((r) => `<tr>${r.cells.join('')}</tr>`).join('')}
                </tbody>
            </table>
        </div>
    `;
    refreshIcons();
}

init();
