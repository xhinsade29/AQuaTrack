// ============================================================================
// AquaTrack: Business Intelligence Dashboard (assets/js/dashboard.js)
// ============================================================================

import { fetchAccessibleStations, requireAuth } from './auth.js';
import { renderNavigation } from './navigation.js';
import {
    escapeHtml,
    formatCurrency,
    formatDate,
    refreshIcons,
    showEmptyState,
    showLoading,
    showToast,
    statusBadge,
    toISODateLocal
} from './utilities.js';

let ctx = null;
let stationsList = [];
let trendMode = 'daily';
let cachedSalesData = [];
const chartInstances = {};

const COLORS = {
    teal: '#168A8A',
    navy: '#15324B',
    success: '#22A06B',
    warning: '#E6A23C',
    danger: '#DC5454',
    blue: '#2B7DE9',
    slate: '#64748B'
};

async function init() {
    ctx = await requireAuth(['owner', 'manager', 'cashier']);
    if (!ctx) return;

    const isOwner = ctx.profile.role === 'owner';
    renderNavigation({
        activeKey: 'dashboard',
        pageTitle: isOwner ? 'Business Intelligence Dashboard' : 'Station Operations Dashboard',
        pageSubtitle: 'Real-time sales, orders, deliveries, and container accountability',
        profile: ctx.profile
    });

    stationsList = await fetchAccessibleStations(ctx.supabase);
    const stnFilter = document.getElementById('dashStationFilter');
    stnFilter.innerHTML = (isOwner || stationsList.length > 1 ? '<option value="">All Accessible Stations</option>' : '') +
        stationsList.map((s) => `<option value="${s.id}">${escapeHtml(s.station_name)}</option>`).join('');

    const todayStr = toISODateLocal(new Date());
    document.getElementById('dashFromDate').value = todayStr.slice(0, 8) + '01';
    document.getElementById('dashToDate').value = todayStr;

    document.getElementById('dashDatePreset').addEventListener('change', (e) => {
        document.getElementById('customRangeInputs').style.display = e.target.value === 'custom' ? 'flex' : 'none';
        loadDashboard();
    });
    document.getElementById('dashStationFilter').addEventListener('change', loadDashboard);
    document.getElementById('dashFromDate').addEventListener('change', loadDashboard);
    document.getElementById('dashToDate').addEventListener('change', loadDashboard);
    document.getElementById('refreshDashBtn').addEventListener('click', loadDashboard);

    document.querySelectorAll('[data-trend-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('[data-trend-mode]').forEach((b) => {
                b.className = 'btn btn-sm btn-outline';
            });
            btn.className = 'btn btn-sm btn-primary';
            trendMode = btn.getAttribute('data-trend-mode');
            renderSalesTrendChart();
        });
    });

    await loadDashboard();
}

function getSelectedDateRange() {
    const preset = document.getElementById('dashDatePreset').value;
    const now = new Date();
    const todayStr = toISODateLocal(now);

    if (preset === 'today') {
        return { from: todayStr, to: todayStr };
    }
    if (preset === 'week') {
        const d = new Date(now);
        const day = d.getDay();
        const diff = d.getDate() - day + (day === 0 ? -6 : 1);
        const monday = new Date(d.setDate(diff));
        return { from: toISODateLocal(monday), to: todayStr };
    }
    if (preset === 'month') {
        return { from: `${todayStr.slice(0, 7)}-01`, to: todayStr };
    }
    return {
        from: document.getElementById('dashFromDate').value || todayStr,
        to: document.getElementById('dashToDate').value || todayStr
    };
}

function renderChartOrEmpty(wrapId, canvasId, hasData, emptyTitle, buildConfig) {
    const wrap = document.getElementById(wrapId);
    if (chartInstances[canvasId]) {
        chartInstances[canvasId].destroy();
        delete chartInstances[canvasId];
    }

    if (!hasData) {
        showEmptyState(wrap, emptyTitle, 'No matching records in the selected station and date range.', 'bar-chart-2');
        return;
    }

    wrap.innerHTML = `<canvas id="${canvasId}"></canvas>`;
    const canvas = document.getElementById(canvasId);
    chartInstances[canvasId] = new window.Chart(canvas, buildConfig());
}

async function loadDashboard() {
    const stnId = document.getElementById('dashStationFilter').value;
    const { from, to } = getSelectedDateRange();
    const todayStr = toISODateLocal(new Date());

    const exceptionsEl = document.getElementById('exceptionsContainer');
    showLoading(exceptionsEl, 'Calculating BI metrics...');

    try {
        let salesQ = ctx.supabase.from('sales_transactions').select('id, station_id, amount_paid, total_amount, payment_status, transaction_date, stations ( station_name )');
        let ordersQ = ctx.supabase.from('orders').select('id, order_number, station_id, order_date, order_status, total_amount, order_items ( quantity, subtotal, products ( product_name ) )');
        let delivQ = ctx.supabase.from('deliveries').select('id, delivery_number, station_id, scheduled_date, service_area, delivery_status, failure_reason');
        let contQ = ctx.supabase.from('container_transactions').select('id, station_id, transaction_type, quantity, transaction_date');
        let balQ = ctx.supabase.from('customer_container_balances').select('customer_id, full_name, station_id, service_area, outstanding_containers, net_deposit_balance, status, last_transaction_date');

        if (stnId) {
            salesQ = salesQ.eq('station_id', stnId);
            ordersQ = ordersQ.eq('station_id', stnId);
            delivQ = delivQ.eq('station_id', stnId);
            contQ = contQ.eq('station_id', stnId);
            balQ = balQ.eq('station_id', stnId);
        }

        const [salesRes, ordersRes, delivRes, contRes, balRes] = await Promise.all([
            salesQ, ordersQ, delivQ, contQ, balQ
        ]);

        if (salesRes.error) throw salesRes.error;
        if (ordersRes.error) throw ordersRes.error;
        if (delivRes.error) throw delivRes.error;
        if (contRes.error) throw contRes.error;
        if (balRes.error) throw balRes.error;

        const allSales = salesRes.data || [];
        const allOrders = ordersRes.data || [];
        const allDeliveries = delivRes.data || [];
        const allContainers = contRes.data || [];
        const allBalances = balRes.data || [];

        const inRange = (isoDateStr) => {
            if (!isoDateStr) return false;
            const d = toISODateLocal(new Date(isoDateStr));
            return d >= from && d <= to;
        };

        const periodSales = allSales.filter((s) => inRange(s.transaction_date));
        const periodOrders = allOrders.filter((o) => inRange(o.order_date));
        const periodDeliveries = allDeliveries.filter((d) => d.scheduled_date >= from && d.scheduled_date <= to);
        const periodContainers = allContainers.filter((c) => inRange(c.transaction_date));

        // Today KPIs
        const salesToday = allSales
            .filter((s) => toISODateLocal(new Date(s.transaction_date)) === todayStr)
            .reduce((sum, s) => sum + Number(s.amount_paid || 0), 0);

        const salesPeriodTotal = periodSales.reduce((sum, s) => sum + Number(s.amount_paid || 0), 0);
        const ordersTodayCount = allOrders.filter((o) => toISODateLocal(new Date(o.order_date)) === todayStr).length;
        const pendingOrdersCount = allOrders.filter((o) => !['Completed', 'Cancelled'].includes(o.order_status)).length;
        const completedDelCount = periodDeliveries.filter((d) => d.delivery_status === 'Delivered').length;
        const pendingDelCount = allDeliveries.filter((d) => !['Delivered', 'Failed'].includes(d.delivery_status)).length;
        const outstandingContainers = allBalances.reduce((sum, b) => sum + Number(b.outstanding_containers || 0), 0);
        const activeCustomers = allBalances.filter((b) => b.status === 'Active').length;
        const activeStationsCount = stnId
            ? stationsList.filter((s) => s.id === stnId && s.status === 'active').length
            : stationsList.filter((s) => s.status === 'active').length;

        document.getElementById('kpiSalesToday').textContent = formatCurrency(salesToday);
        document.getElementById('kpiSalesPeriodSub').textContent = `Period: ${formatCurrency(salesPeriodTotal)}`;
        document.getElementById('kpiOrdersToday').textContent = ordersTodayCount;
        document.getElementById('kpiOrdersPeriodSub').textContent = `Period: ${periodOrders.length}`;
        document.getElementById('kpiPendingOrders').textContent = pendingOrdersCount;
        document.getElementById('kpiCompletedDel').textContent = completedDelCount;
        document.getElementById('kpiPendingDel').textContent = pendingDelCount;
        document.getElementById('kpiOutstandingCont').textContent = outstandingContainers;
        document.getElementById('kpiTotalCustomers').textContent = activeCustomers;
        document.getElementById('kpiActiveStations').textContent = activeStationsCount;

        // Cache sales for Daily/Weekly/Monthly toggle
        cachedSalesData = periodSales;
        renderSalesTrendChart();

        // Chart 2: Sales by Station
        const salesByStnMap = {};
        for (const s of periodSales) {
            const name = s.stations?.station_name || 'Unknown';
            salesByStnMap[name] = (salesByStnMap[name] || 0) + Number(s.amount_paid || 0);
        }
        const stnLabels = Object.keys(salesByStnMap);
        renderChartOrEmpty('chartWrapSalesStation', 'chartSalesStation', stnLabels.length > 0, 'No station sales in period', () => ({
            type: 'bar',
            data: {
                labels: stnLabels,
                datasets: [{ label: 'Collected Sales', data: Object.values(salesByStnMap), backgroundColor: COLORS.teal, borderRadius: 6 }]
            },
            options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
        }));

        // Chart 3: Orders by Status
        const statusMap = {};
        for (const o of periodOrders) {
            statusMap[o.order_status] = (statusMap[o.order_status] || 0) + 1;
        }
        const statusLabels = Object.keys(statusMap);
        renderChartOrEmpty('chartWrapOrdersStatus', 'chartOrdersStatus', statusLabels.length > 0, 'No orders in period', () => ({
            type: 'doughnut',
            data: {
                labels: statusLabels,
                datasets: [{
                    data: Object.values(statusMap),
                    backgroundColor: [COLORS.warning, COLORS.blue, COLORS.teal, COLORS.navy, COLORS.success, COLORS.danger, COLORS.slate]
                }]
            },
            options: { responsive: true, maintainAspectRatio: false }
        }));

        // Chart 4: Best-selling water products
        const prodQtyMap = {};
        for (const o of periodOrders) {
            if (o.order_status === 'Cancelled') continue;
            for (const it of o.order_items || []) {
                const pName = it.products?.product_name || 'Product';
                prodQtyMap[pName] = (prodQtyMap[pName] || 0) + Number(it.quantity || 0);
            }
        }
        const sortedProds = Object.entries(prodQtyMap).sort((a, b) => b[1] - a[1]).slice(0, 7);
        renderChartOrEmpty('chartWrapTopProducts', 'chartTopProducts', sortedProds.length > 0, 'No product sales in period', () => ({
            type: 'bar',
            data: {
                labels: sortedProds.map((p) => p[0]),
                datasets: [{ label: 'Units Sold', data: sortedProds.map((p) => p[1]), backgroundColor: COLORS.navy, borderRadius: 6 }]
            },
            options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
        }));

        // Chart 5: Delivery Volume by Service Area
        const areaMap = {};
        for (const d of periodDeliveries) {
            areaMap[d.service_area] = (areaMap[d.service_area] || 0) + 1;
        }
        const areaEntries = Object.entries(areaMap).sort((a, b) => b[1] - a[1]).slice(0, 8);
        renderChartOrEmpty('chartWrapDeliveryArea', 'chartDeliveryArea', areaEntries.length > 0, 'No deliveries in period', () => ({
            type: 'bar',
            data: {
                labels: areaEntries.map((a) => a[0]),
                datasets: [{ label: 'Deliveries', data: areaEntries.map((a) => a[1]), backgroundColor: COLORS.blue, borderRadius: 6 }]
            },
            options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
        }));

        // Chart 6: Container Issuance vs Return
        const contFlowMap = {};
        for (const c of periodContainers) {
            if (!['Issued', 'Returned'].includes(c.transaction_type)) continue;
            const dKey = toISODateLocal(new Date(c.transaction_date));
            if (!contFlowMap[dKey]) contFlowMap[dKey] = { issued: 0, returned: 0 };
            if (c.transaction_type === 'Issued') contFlowMap[dKey].issued += Number(c.quantity || 0);
            if (c.transaction_type === 'Returned') contFlowMap[dKey].returned += Number(c.quantity || 0);
        }
        const flowDates = Object.keys(contFlowMap).sort();
        renderChartOrEmpty('chartWrapContFlow', 'chartContFlow', flowDates.length > 0, 'No container movements in period', () => ({
            type: 'bar',
            data: {
                labels: flowDates,
                datasets: [
                    { label: 'Issued', data: flowDates.map((d) => contFlowMap[d].issued), backgroundColor: COLORS.warning, borderRadius: 4 },
                    { label: 'Returned', data: flowDates.map((d) => contFlowMap[d].returned), backgroundColor: COLORS.success, borderRadius: 4 }
                ]
            },
            options: { responsive: true, maintainAspectRatio: false }
        }));

        // Chart 7: Top Outstanding Container Balances
        const topUnreturned = allBalances
            .filter((b) => Number(b.outstanding_containers) > 0)
            .sort((a, b) => b.outstanding_containers - a.outstanding_containers)
            .slice(0, 8);
        renderChartOrEmpty('chartWrapOutstanding', 'chartOutstanding', topUnreturned.length > 0, 'No outstanding customer containers', () => ({
            type: 'bar',
            data: {
                labels: topUnreturned.map((b) => b.full_name),
                datasets: [{ label: 'Outstanding Gallons', data: topUnreturned.map((b) => b.outstanding_containers), backgroundColor: COLORS.danger, borderRadius: 6 }]
            },
            options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
        }));

        renderOperationalExceptions(allBalances, allDeliveries);
    } catch (err) {
        showToast('Dashboard Error', err.message, 'error');
        showEmptyState(exceptionsEl, 'Unable to load dashboard analytics', err.message, 'alert-triangle');
    }
}

function renderSalesTrendChart() {
    const grouped = {};
    for (const s of cachedSalesData) {
        const d = new Date(s.transaction_date);
        let key;
        if (trendMode === 'monthly') {
            key = toISODateLocal(d).slice(0, 7);
        } else if (trendMode === 'weekly') {
            const copy = new Date(d);
            const day = copy.getDay();
            copy.setDate(copy.getDate() - day + (day === 0 ? -6 : 1));
            key = `Wk ${toISODateLocal(copy)}`;
        } else {
            key = toISODateLocal(d);
        }
        grouped[key] = (grouped[key] || 0) + Number(s.amount_paid || 0);
    }

    const labels = Object.keys(grouped).sort();
    renderChartOrEmpty('chartWrapSalesTrend', 'chartSalesTrend', labels.length > 0, 'No sales recorded for selected range', () => ({
        type: 'line',
        data: {
            labels,
            datasets: [{
                label: 'Sales Revenue',
                data: labels.map((l) => grouped[l]),
                borderColor: COLORS.teal,
                backgroundColor: 'rgba(22, 138, 138, 0.14)',
                fill: true,
                tension: 0.3,
                pointRadius: 4
            }]
        },
        options: { responsive: true, maintainAspectRatio: false }
    }));
}

function renderOperationalExceptions(balances, deliveries) {
    const container = document.getElementById('exceptionsContainer');
    const thresh = ctx.settings?.operational_thresholds?.high_outstanding_containers_threshold ?? 10;

    const exceptions = [];
    for (const b of balances) {
        if (Number(b.outstanding_containers) >= thresh) {
            exceptions.push({
                severity: 'High Unreturned Gallons',
                subject: b.full_name,
                detail: `${b.outstanding_containers} gallons unreturned (threshold: ${thresh})`,
                date: b.last_transaction_date ? formatDate(b.last_transaction_date) : '—'
            });
        }
    }
    for (const d of deliveries) {
        if (d.delivery_status === 'Failed') {
            exceptions.push({
                severity: 'Failed Delivery',
                subject: `${d.delivery_number} (${d.service_area})`,
                detail: d.failure_reason || 'Delivery failed',
                date: formatDate(d.scheduled_date)
            });
        }
    }

    if (exceptions.length === 0) {
        showEmptyState(container, 'No operational exceptions', 'All stations, deliveries, and container balances are within normal thresholds.', 'check-circle-2');
        return;
    }

    container.innerHTML = `
        <div class="table-responsive">
            <table class="data-table">
                <thead><tr><th>Alert Type</th><th>Subject</th><th>Details</th><th>Date</th></tr></thead>
                <tbody>
                    ${exceptions.slice(0, 12).map((ex) => `
                        <tr>
                            <td>${statusBadge(ex.severity === 'Failed Delivery' ? 'Failed' : 'Pending')} <span style="margin-left:6px;">${escapeHtml(ex.severity)}</span></td>
                            <td class="fw-600">${escapeHtml(ex.subject)}</td>
                            <td>${escapeHtml(ex.detail)}</td>
                            <td>${escapeHtml(ex.date)}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        </div>
    `;
    refreshIcons();
}

init();
