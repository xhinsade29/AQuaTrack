// ============================================================================
// AquaTrack: System Settings & Product Catalog (assets/js/settings.js)
// ============================================================================

import { loadSystemSettings, requireAuth } from './auth.js';
import { renderNavigation } from './navigation.js';
import {
    closeModal,
    escapeHtml,
    formatCurrency,
    openModal,
    refreshIcons,
    showEmptyState,
    showLoading,
    showToast,
    statusBadge,
    wireModalClosers
} from './utilities.js';

let ctx = null;
let productsList = [];

async function init() {
    ctx = await requireAuth(['owner']);
    if (!ctx) return;

    renderNavigation({
        activeKey: 'settings',
        pageTitle: 'System Settings',
        pageSubtitle: 'Configure deposit policies, business info, operational alerts, and products',
        profile: ctx.profile
    });

    wireModalClosers();
    populateSettingsForms(ctx.settings || {});

    document.getElementById('depositPolicyForm').addEventListener('submit', saveDepositPolicy);
    document.getElementById('businessInfoForm').addEventListener('submit', saveBusinessSettings);
    document.getElementById('addProductBtn').addEventListener('click', () => openProductModal());
    document.getElementById('productForm').addEventListener('submit', saveProduct);

    await loadProducts();
}

function populateSettingsForms(settings) {
    const dep = settings.container_deposit_policy || {};
    document.getElementById('policyRequireDefault').value = String(Boolean(dep.require_deposit_by_default));
    document.getElementById('policyDefaultDeposit').value = dep.default_deposit_per_gallon ?? 150;
    document.getElementById('policyAllowWaiver').value = String(dep.allow_deposit_waiver !== false);

    const biz = settings.business_info || {};
    const thresh = settings.operational_thresholds || {};
    document.getElementById('bizName').value = biz.business_name || 'AquaTrack Water Refilling';
    document.getElementById('bizCurrencySymbol').value = biz.currency_symbol || '₱';
    document.getElementById('bizFooter').value = biz.receipt_footer || '';
    document.getElementById('threshOutstanding').value = thresh.high_outstanding_containers_threshold ?? 10;
}

async function upsertSetting(key, value) {
    const { error } = await ctx.supabase
        .from('system_settings')
        .upsert({
            setting_key: key,
            setting_value: value,
            updated_by: ctx.profile.id,
            updated_at: new Date().toISOString()
        }, { onConflict: 'setting_key' });
    if (error) throw error;
}

async function saveDepositPolicy(e) {
    e.preventDefault();
    const btn = document.getElementById('savePolicyBtn');
    btn.disabled = true;
    try {
        await upsertSetting('container_deposit_policy', {
            require_deposit_by_default: document.getElementById('policyRequireDefault').value === 'true',
            default_deposit_per_gallon: Number(document.getElementById('policyDefaultDeposit').value || 0),
            allow_deposit_waiver: document.getElementById('policyAllowWaiver').value === 'true',
            deposit_required_for_new_customers: document.getElementById('policyRequireDefault').value === 'true'
        });
        ctx.settings = await loadSystemSettings(ctx.supabase);
        showToast('Policy Saved', 'Container deposit policy updated.', 'success');
    } catch (err) {
        showToast('Save Failed', err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

async function saveBusinessSettings(e) {
    e.preventDefault();
    const btn = document.getElementById('saveBizBtn');
    btn.disabled = true;
    try {
        await upsertSetting('business_info', {
            business_name: document.getElementById('bizName').value.trim(),
            currency: 'PHP',
            currency_symbol: document.getElementById('bizCurrencySymbol').value.trim() || '₱',
            receipt_footer: document.getElementById('bizFooter').value.trim()
        });
        await upsertSetting('operational_thresholds', {
            max_unreturned_days_warning: 14,
            high_outstanding_containers_threshold: Number(document.getElementById('threshOutstanding').value || 10)
        });
        ctx.settings = await loadSystemSettings(ctx.supabase);
        showToast('Settings Saved', 'Business and alert settings updated.', 'success');
        await loadProducts();
    } catch (err) {
        showToast('Save Failed', err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

async function loadProducts() {
    const container = document.getElementById('productsTableContainer');
    showLoading(container, 'Loading products...');
    try {
        const { data, error } = await ctx.supabase
            .from('products')
            .select('*')
            .order('product_name');
        if (error) throw error;
        productsList = data || [];

        if (productsList.length === 0) {
            showEmptyState(container, 'No products configured', 'Add water refill or container products.', 'droplets');
            return;
        }

        container.innerHTML = `
            <div class="table-responsive">
                <table class="data-table">
                    <thead>
                        <tr>
                            <th>Product Name</th>
                            <th>Description</th>
                            <th class="text-right">Unit Price</th>
                            <th>Requires Container</th>
                            <th>Status</th>
                            <th class="text-right">Action</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${productsList.map((p) => `
                            <tr>
                                <td class="fw-600">${escapeHtml(p.product_name)}</td>
                                <td class="text-muted">${escapeHtml(p.description || '—')}</td>
                                <td class="text-right fw-600">${formatCurrency(p.unit_price)}</td>
                                <td>${p.requires_container ? 'Yes (Gallon)' : 'No'}</td>
                                <td>${statusBadge(p.is_active ? 'Active' : 'Inactive')}</td>
                                <td class="text-right">
                                    <button type="button" class="btn-icon" title="Edit Product" data-edit-prod="${p.id}">
                                        <i data-lucide="pencil" style="width:15px;height:15px;"></i>
                                    </button>
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>
        `;

        container.querySelectorAll('[data-edit-prod]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const prod = productsList.find((p) => p.id === btn.getAttribute('data-edit-prod'));
                if (prod) openProductModal(prod);
            });
        });

        refreshIcons();
    } catch (err) {
        showToast('Load Error', err.message, 'error');
    }
}

function openProductModal(prod = null) {
    document.getElementById('productModalTitle').textContent = prod ? 'Edit Product' : 'Add Product';
    document.getElementById('productId').value = prod ? prod.id : '';
    document.getElementById('prodName').value = prod ? prod.product_name : '';
    document.getElementById('prodDesc').value = prod ? (prod.description || '') : '';
    document.getElementById('prodPrice').value = prod ? prod.unit_price : '';
    document.getElementById('prodRequiresContainer').value = prod ? String(prod.requires_container) : 'true';
    document.getElementById('prodActive').value = prod ? String(prod.is_active) : 'true';
    openModal('productModal');
}

async function saveProduct(e) {
    e.preventDefault();
    const btn = document.getElementById('saveProdBtn');
    btn.disabled = true;
    try {
        const id = document.getElementById('productId').value;
        const payload = {
            product_name: document.getElementById('prodName').value.trim(),
            description: document.getElementById('prodDesc').value.trim() || null,
            unit_price: Number(document.getElementById('prodPrice').value),
            requires_container: document.getElementById('prodRequiresContainer').value === 'true',
            is_active: document.getElementById('prodActive').value === 'true'
        };

        if (id) {
            const { error } = await ctx.supabase.from('products').update(payload).eq('id', id);
            if (error) throw error;
            showToast('Product Updated', `${payload.product_name} saved.`, 'success');
        } else {
            const { error } = await ctx.supabase.from('products').insert(payload);
            if (error) throw error;
            showToast('Product Added', `${payload.product_name} added to catalog.`, 'success');
        }
        closeModal('productModal');
        await loadProducts();
    } catch (err) {
        showToast('Save Failed', err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

init();
