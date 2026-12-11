// ============================================================================
// AquaTrack: Role-Based Sidebar & Topbar Navigation (assets/js/navigation.js)
// ============================================================================

import { ROLE_LABELS, signOut } from './auth.js';
import { escapeHtml, getBasePath, refreshIcons } from './utilities.js';

const NAV_SECTIONS = [
    {
        label: 'Overview',
        items: [
            {
                key: 'dashboard',
                title: 'Dashboard',
                href: 'dashboard.html',
                icon: 'layout-dashboard',
                roles: ['owner', 'manager', 'cashier']
            }
        ]
    },
    {
        label: 'Operations',
        items: [
            {
                key: 'orders',
                title: 'Orders',
                href: 'pages/orders.html',
                icon: 'shopping-bag',
                roles: ['owner', 'manager', 'cashier']
            },
            {
                key: 'containers',
                title: 'Container Tracking',
                href: 'pages/containers.html',
                icon: 'package-check',
                roles: ['owner', 'manager', 'cashier']
            },
            {
                key: 'deliveries',
                title: 'Deliveries',
                href: 'pages/deliveries.html',
                icon: 'truck',
                roles: ['owner', 'manager', 'cashier', 'driver']
            },
            {
                key: 'sales',
                title: 'Sales & Payments',
                href: 'pages/sales.html',
                icon: 'receipt',
                roles: ['owner', 'manager', 'cashier']
            }
        ]
    },
    {
        label: 'Directory & Stations',
        items: [
            {
                key: 'customers',
                title: 'Customers',
                href: 'pages/customers.html',
                icon: 'users',
                roles: ['owner', 'manager', 'cashier']
            },
            {
                key: 'stations',
                title: 'Stations',
                href: 'pages/stations.html',
                icon: 'building-2',
                roles: ['owner', 'manager']
            }
        ]
    },
    {
        label: 'Intelligence & Admin',
        items: [
            {
                key: 'reports',
                title: 'Reports & Analytics',
                href: 'pages/reports.html',
                icon: 'bar-chart-3',
                roles: ['owner', 'manager']
            },
            {
                key: 'users',
                title: 'Users & Roles',
                href: 'pages/users.html',
                icon: 'shield-check',
                roles: ['owner']
            },
            {
                key: 'settings',
                title: 'System Settings',
                href: 'pages/settings.html',
                icon: 'settings',
                roles: ['owner']
            }
        ]
    }
];

function getInitials(name) {
    const parts = String(name || 'AT').trim().split(/\s+/);
    if (parts.length >= 2) {
        return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }
    return parts[0].slice(0, 2).toUpperCase();
}

export function renderNavigation({ activeKey, pageTitle, pageSubtitle, profile }) {
    const base = getBasePath();
    const sidebarEl = document.getElementById('appSidebar');
    const topbarEl = document.getElementById('appTopbar');

    if (sidebarEl) {
        let navHtml = '';
        for (const section of NAV_SECTIONS) {
            const visibleItems = section.items.filter((item) => item.roles.includes(profile.role));
            if (visibleItems.length === 0) continue;

            navHtml += `<div class="nav-section-label">${escapeHtml(section.label)}</div>`;
            for (const item of visibleItems) {
                const isActive = item.key === activeKey ? 'active' : '';
                navHtml += `
                    <a href="${base}${item.href}" class="nav-link ${isActive}">
                        <i data-lucide="${item.icon}"></i>
                        <span>${escapeHtml(item.title)}</span>
                    </a>
                `;
            }
        }

        sidebarEl.innerHTML = `
            <div class="sidebar-brand">
                <div class="brand-logo">
                    <i data-lucide="droplets" style="width:20px;height:20px;"></i>
                </div>
                <div class="brand-text">
                    <h1>AquaTrack</h1>
                    <span>Multi-Station MIS</span>
                </div>
            </div>
            <nav class="sidebar-nav">${navHtml}</nav>
            <div class="sidebar-footer">
                <div class="user-mini-card">
                    <div class="user-avatar">${escapeHtml(getInitials(profile.full_name))}</div>
                    <div class="user-meta">
                        <div class="name">${escapeHtml(profile.full_name)}</div>
                        <div class="role">${escapeHtml(ROLE_LABELS[profile.role] || profile.role)}</div>
                    </div>
                    <button type="button" class="btn-icon" id="logoutBtn" title="Sign Out" style="color:#CFE0EE;border-color:rgba(255,255,255,0.2);">
                        <i data-lucide="log-out" style="width:16px;height:16px;"></i>
                    </button>
                </div>
            </div>
        `;
    }

    if (topbarEl) {
        const stationText = profile.role === 'owner'
            ? 'All Stations Access'
            : (profile.station_name || 'Assigned Station');

        topbarEl.innerHTML = `
            <div class="topbar-left">
                <button type="button" class="mobile-menu-btn" id="mobileMenuBtn" aria-label="Toggle Menu">
                    <i data-lucide="menu" style="width:20px;height:20px;"></i>
                </button>
                <div class="page-heading">
                    <h2>${escapeHtml(pageTitle)}</h2>
                    ${pageSubtitle ? `<p>${escapeHtml(pageSubtitle)}</p>` : ''}
                </div>
            </div>
            <div class="topbar-right">
                <span class="station-pill">
                    <i data-lucide="map-pin" style="width:14px;height:14px;"></i>
                    ${escapeHtml(stationText)}
                </span>
            </div>
        `;
    }

    let overlay = document.getElementById('sidebarOverlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'sidebarOverlay';
        overlay.className = 'sidebar-overlay';
        document.body.appendChild(overlay);
    }

    const menuBtn = document.getElementById('mobileMenuBtn');
    const toggleSidebar = (open) => {
        if (sidebarEl) sidebarEl.classList.toggle('open', open);
        overlay.classList.toggle('open', open);
    };

    if (menuBtn) {
        menuBtn.addEventListener('click', () => {
            const isOpen = sidebarEl?.classList.contains('open');
            toggleSidebar(!isOpen);
        });
    }

    overlay.addEventListener('click', () => toggleSidebar(false));

    const logoutBtn = document.getElementById('logoutBtn');
    if (logoutBtn) {
        logoutBtn.addEventListener('click', async () => {
            logoutBtn.disabled = true;
            await signOut();
        });
    }

    refreshIcons();
}
