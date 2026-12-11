// ============================================================================
// AquaTrack: Shared Utilities & Reusable UI Helpers (assets/js/utilities.js)
// ============================================================================

let _currencySymbol = '₱';

export function setCurrencySymbol(symbol) {
    if (symbol) _currencySymbol = symbol;
}

export function getCurrencySymbol() {
    return _currencySymbol;
}

export function getBasePath() {
    return window.location.pathname.includes('/pages/') ? '../' : './';
}

export function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function formatCurrency(amount) {
    const num = Number(amount || 0);
    return `${_currencySymbol}${num.toLocaleString('en-PH', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    })}`;
}

export function formatNumber(value) {
    return Number(value || 0).toLocaleString('en-US');
}

export function formatDate(dateStr) {
    if (!dateStr) return '—';
    const d = new Date(dateStr);
    if (Number.isNaN(d.getTime())) return String(dateStr);
    return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatDateTime(dateStr) {
    if (!dateStr) return '—';
    const d = new Date(dateStr);
    if (Number.isNaN(d.getTime())) return String(dateStr);
    return d.toLocaleString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    });
}

export function toISODateLocal(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

export function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
        window.lucide.createIcons();
    }
}

export function showToast(title, message = '', type = 'info') {
    let container = document.getElementById('toastContainer');
    if (!container) {
        container = document.createElement('div');
        container.id = 'toastContainer';
        container.className = 'toast-container';
        document.body.appendChild(container);
    }

    const iconMap = {
        success: 'check-circle',
        error: 'alert-circle',
        warning: 'alert-triangle',
        info: 'info'
    };

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.innerHTML = `
        <i data-lucide="${iconMap[type] || 'info'}" style="width:18px;height:18px;flex-shrink:0;margin-top:2px;"></i>
        <div style="flex:1;min-width:0;">
            <div class="toast-title">${escapeHtml(title)}</div>
            ${message ? `<div class="toast-msg">${escapeHtml(message)}</div>` : ''}
        </div>
    `;
    container.appendChild(toast);
    refreshIcons();

    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(20px)';
        toast.style.transition = 'all 0.2s ease';
        setTimeout(() => toast.remove(), 220);
    }, 4200);
}

export function showLoading(container, message = 'Loading records...') {
    if (!container) return;
    container.innerHTML = `
        <div class="loading-state">
            <div class="spinner"></div>
            <span>${escapeHtml(message)}</span>
        </div>
    `;
}

export function showEmptyState(container, title, subtitle = '', icon = 'inbox') {
    if (!container) return;
    container.innerHTML = `
        <div class="empty-state">
            <div class="empty-state-icon">
                <i data-lucide="${escapeHtml(icon)}"></i>
            </div>
            <h4>${escapeHtml(title)}</h4>
            ${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ''}
        </div>
    `;
    refreshIcons();
}

export function openModal(modalId) {
    const el = document.getElementById(modalId);
    if (el) {
        el.classList.add('open');
        refreshIcons();
    }
}

export function closeModal(modalId) {
    const el = document.getElementById(modalId);
    if (el) {
        el.classList.remove('open');
    }
}

export function confirmAction({
    title = 'Confirm Action',
    message = 'Are you sure you want to proceed?',
    confirmText = 'Confirm',
    confirmClass = 'btn-primary'
} = {}) {
    return new Promise((resolve) => {
        let backdrop = document.getElementById('globalConfirmModal');
        if (!backdrop) {
            backdrop = document.createElement('div');
            backdrop.id = 'globalConfirmModal';
            backdrop.className = 'modal-backdrop';
            backdrop.innerHTML = `
                <div class="modal modal-sm">
                    <div class="modal-header">
                        <h3 class="modal-title" id="confirmModalTitle"></h3>
                        <button type="button" class="btn-icon" id="confirmModalClose" aria-label="Close">
                            <i data-lucide="x" style="width:16px;height:16px;"></i>
                        </button>
                    </div>
                    <div class="modal-body">
                        <p id="confirmModalMessage" style="color:var(--text-muted);line-height:1.6;"></p>
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-outline" id="confirmModalCancel">Cancel</button>
                        <button type="button" class="btn" id="confirmModalOk"></button>
                    </div>
                </div>
            `;
            document.body.appendChild(backdrop);
        }

        const titleEl = backdrop.querySelector('#confirmModalTitle');
        const msgEl = backdrop.querySelector('#confirmModalMessage');
        const okBtn = backdrop.querySelector('#confirmModalOk');
        const cancelBtn = backdrop.querySelector('#confirmModalCancel');
        const closeBtn = backdrop.querySelector('#confirmModalClose');

        titleEl.textContent = title;
        msgEl.textContent = message;
        okBtn.textContent = confirmText;
        okBtn.className = `btn ${confirmClass}`;

        const cleanup = (result) => {
            backdrop.classList.remove('open');
            okBtn.onclick = null;
            cancelBtn.onclick = null;
            closeBtn.onclick = null;
            resolve(result);
        };

        okBtn.onclick = () => cleanup(true);
        cancelBtn.onclick = () => cleanup(false);
        closeBtn.onclick = () => cleanup(false);

        backdrop.classList.add('open');
        refreshIcons();
    });
}

export function statusBadge(status) {
    if (!status) return '<span class="badge badge-neutral">—</span>';
    const normalized = String(status).toLowerCase();

    let variant = 'badge-neutral';
    if ([
        'active', 'completed', 'delivered', 'paid', 'returned', 'deposit refunded'
    ].includes(normalized)) {
        variant = 'badge-success';
    } else if ([
        'pending', 'pending assignment', 'preparing', 'partially paid',
        'rescheduled', 'adjustment', 'deposit received'
    ].includes(normalized)) {
        variant = 'badge-warning';
    } else if ([
        'cancelled', 'failed', 'inactive', 'unpaid', 'refunded', 'lost/damaged'
    ].includes(normalized)) {
        variant = 'badge-danger';
    } else if ([
        'confirmed', 'ready for pickup', 'assigned for delivery', 'assigned',
        'out for delivery', 'issued'
    ].includes(normalized)) {
        variant = 'badge-info';
    }

    return `<span class="badge ${variant}">${escapeHtml(status)}</span>`;
}

export function exportToCSV(filename, headers, rows) {
    const csvEscape = (val) => {
        const str = val === null || val === undefined ? '' : String(val);
        if (/[",\n\r]/.test(str)) {
            return `"${str.replace(/"/g, '""')}"`;
        }
        return str;
    };

    const lines = [
        headers.map(csvEscape).join(','),
        ...rows.map((r) => r.map(csvEscape).join(','))
    ];

    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
}

export function debounce(fn, wait = 250) {
    let timer;
    return (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), wait);
    };
}

export function generateIdempotencyKey() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        return window.crypto.randomUUID();
    }
    return `at-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function wireModalClosers() {
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
        btn.addEventListener('click', () => {
            closeModal(btn.getAttribute('data-close-modal'));
        });
    });
}
