// ============================================================================
// AquaTrack: Users & Role Management (assets/js/users.js)
// Database-backed CRUD via admin_create_staff_user / admin_update_staff_user /
// admin_delete_staff_user RPCs (no client auth.signUp() dependency).
// ============================================================================

import { fetchAccessibleStations, requireAuth, ROLE_LABELS } from './auth.js';
import { renderNavigation } from './navigation.js';
import {
    closeModal,
    confirmAction,
    debounce,
    escapeHtml,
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
let usersList = [];

async function init() {
    ctx = await requireAuth(['owner']);
    if (!ctx) return;

    renderNavigation({
        activeKey: 'users',
        pageTitle: 'Users & Roles',
        pageSubtitle: 'Create, edit, and manage staff accounts, roles, and station assignments',
        profile: ctx.profile
    });

    wireModalClosers();
    document.getElementById('addUserBtn').addEventListener('click', openCreateUserModal);
    document.getElementById('createUserForm').addEventListener('submit', handleCreateUser);
    document.getElementById('userForm').addEventListener('submit', handleSaveUser);
    document.getElementById('userSearchInput').addEventListener('input', debounce(renderTable, 200));
    document.getElementById('userRoleFilter').addEventListener('change', renderTable);

    const newPwInput = document.getElementById('newUserPassword');
    const toggleNewPwBtn = document.getElementById('toggleNewUserPwBtn');
    toggleNewPwBtn.addEventListener('click', () => {
        const isHidden = newPwInput.type === 'password';
        newPwInput.type = isHidden ? 'text' : 'password';
        toggleNewPwBtn.innerHTML = `<i data-lucide="${isHidden ? 'eye-off' : 'eye'}" style="width:16px;height:16px;"></i>`;
        refreshIcons();
    });

    await loadStations();
    await loadUsers();
}

async function loadStations() {
    stationsList = await fetchAccessibleStations(ctx.supabase);
    const optsHtml = '<option value="">None (All Stations for Owner)</option>' +
        stationsList.map((s) => `<option value="${s.id}">${escapeHtml(s.station_name)}</option>`).join('');
    document.getElementById('editUserStation').innerHTML = optsHtml;
    document.getElementById('newUserStation').innerHTML = optsHtml;
}

async function loadUsers() {
    const container = document.getElementById('usersTableContainer');
    showLoading(container, 'Loading staff accounts...');
    try {
        const { data, error } = await ctx.supabase
            .from('profiles')
            .select('*, stations:station_id ( station_name )')
            .order('created_at', { ascending: true });

        if (error) throw error;
        usersList = data || [];
        renderTable();
    } catch (err) {
        showToast('Load Error', err.message, 'error');
        showEmptyState(container, 'Unable to load users', err.message, 'alert-triangle');
    }
}

function renderTable() {
    const container = document.getElementById('usersTableContainer');
    const search = document.getElementById('userSearchInput').value.trim().toLowerCase();
    const roleFilter = document.getElementById('userRoleFilter').value;

    const filtered = usersList.filter((u) => {
        if (roleFilter && u.role !== roleFilter) return false;
        if (search) {
            const hay = `${u.full_name} ${u.email} ${u.role}`.toLowerCase();
            if (!hay.includes(search)) return false;
        }
        return true;
    });

    if (filtered.length === 0) {
        showEmptyState(container, 'No user accounts found', 'Adjust filters or create a new staff account.', 'users');
        return;
    }

    container.innerHTML = `
        <div class="table-responsive">
            <table class="data-table">
                <thead>
                    <tr>
                        <th>Staff Name</th>
                        <th>Email</th>
                        <th>Role</th>
                        <th>Assigned Station</th>
                        <th>Status</th>
                        <th>Joined</th>
                        <th class="text-right">Actions</th>
                    </tr>
                </thead>
                <tbody>
                    ${filtered.map((u) => {
                        const isSelf = u.id === ctx.profile.id;
                        return `
                            <tr>
                                <td class="fw-600">${escapeHtml(u.full_name)} ${isSelf ? '<span class="badge badge-neutral" style="margin-left:4px;">You</span>' : ''}</td>
                                <td>${escapeHtml(u.email)}</td>
                                <td><span class="badge badge-primary">${escapeHtml(ROLE_LABELS[u.role] || u.role)}</span></td>
                                <td>${escapeHtml(u.role === 'owner' ? 'All Stations' : (u.stations?.station_name || 'Unassigned'))}</td>
                                <td>${statusBadge(u.is_active ? 'Active' : 'Inactive')}</td>
                                <td>${formatDate(u.created_at)}</td>
                                <td class="text-right">
                                    <div style="display:inline-flex;gap:5px;">
                                        <button type="button" class="btn-icon" title="Edit Staff Account" data-edit-user="${u.id}">
                                            <i data-lucide="pencil" style="width:15px;height:15px;"></i>
                                        </button>
                                        ${!isSelf ? `
                                            <button type="button" class="btn-icon" title="Delete / Deactivate User" data-delete-user="${u.id}">
                                                <i data-lucide="trash-2" style="width:15px;height:15px;color:var(--danger);"></i>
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

    container.querySelectorAll('[data-edit-user]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const user = usersList.find((u) => u.id === btn.getAttribute('data-edit-user'));
            if (user) openUserModal(user);
        });
    });

    container.querySelectorAll('[data-delete-user]').forEach((btn) => {
        btn.addEventListener('click', () => handleDeleteUser(btn.getAttribute('data-delete-user')));
    });

    refreshIcons();
}

function openUserModal(user) {
    document.getElementById('editUserId').value = user.id;
    document.getElementById('editUserName').value = user.full_name;
    document.getElementById('editUserEmail').value = user.email;
    document.getElementById('editUserPassword').value = '';
    document.getElementById('editUserRole').value = user.role;
    document.getElementById('editUserStation').value = user.station_id || '';
    document.getElementById('editUserActive').value = String(user.is_active);
    openModal('userModal');
}

function openCreateUserModal() {
    document.getElementById('createUserForm').reset();
    document.getElementById('newUserRole').value = 'cashier';
    document.getElementById('newUserActive').value = 'true';
    document.getElementById('newUserPassword').type = 'password';
    document.getElementById('toggleNewUserPwBtn').innerHTML = '<i data-lucide="eye" style="width:16px;height:16px;"></i>';
    openModal('createUserModal');
}

async function syncLinkedRoleTables({ id, fullName, role, effectiveStationId, isActive }) {
    if (role === 'driver') {
        await ctx.supabase.from('drivers').upsert({
            profile_id: id,
            station_id: effectiveStationId,
            driver_name: fullName,
            status: isActive ? 'Active' : 'Inactive'
        }, { onConflict: 'profile_id' });
    } else {
        await ctx.supabase.from('drivers').update({ status: 'Inactive' }).eq('profile_id', id);
    }

    if (role === 'manager' && isActive && effectiveStationId) {
        await ctx.supabase
            .from('station_managers')
            .upsert({ station_id: effectiveStationId, profile_id: id }, { onConflict: 'station_id,profile_id' });

        await ctx.supabase
            .from('stations')
            .update({ manager_id: id })
            .eq('id', effectiveStationId)
            .is('manager_id', null);
    } else {
        await ctx.supabase.from('stations').update({ manager_id: null }).eq('manager_id', id);
        await ctx.supabase.from('station_managers').delete().eq('profile_id', id);
    }
}

async function handleCreateUser(e) {
    e.preventDefault();
    const btn = document.getElementById('createUserBtn');
    btn.disabled = true;

    try {
        const fullName = document.getElementById('newUserName').value.trim();
        const email = document.getElementById('newUserEmail').value.trim();
        const password = document.getElementById('newUserPassword').value;
        const role = document.getElementById('newUserRole').value;
        const stationId = document.getElementById('newUserStation').value || null;
        const isActive = document.getElementById('newUserActive').value === 'true';

        if (role !== 'owner' && !stationId) {
            showToast('Station Required', 'Managers, Cashiers, and Drivers must be assigned to a station.', 'warning');
            btn.disabled = false;
            return;
        }

        const effectiveStationId = role === 'owner' ? null : stationId;

        const { data: createdProfile, error } = await ctx.supabase.rpc('admin_create_staff_user', {
            p_full_name: fullName,
            p_email: email,
            p_password: password,
            p_role: role,
            p_station_id: effectiveStationId,
            p_is_active: isActive
        });

        if (error) throw error;

        if (createdProfile?.id) {
            await syncLinkedRoleTables({
                id: createdProfile.id,
                fullName,
                role,
                effectiveStationId,
                isActive
            });
        }

        showToast('Staff Account Created', `${fullName} (${role}) is created and ready to sign in.`, 'success');
        closeModal('createUserModal');
        await loadUsers();
    } catch (err) {
        showToast('Creation Failed', err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

async function handleSaveUser(e) {
    e.preventDefault();
    const btn = document.getElementById('saveUserBtn');
    btn.disabled = true;

    try {
        const id = document.getElementById('editUserId').value;
        const fullName = document.getElementById('editUserName').value.trim();
        const email = document.getElementById('editUserEmail').value.trim();
        const newPassword = document.getElementById('editUserPassword').value;
        const role = document.getElementById('editUserRole').value;
        const stationId = document.getElementById('editUserStation').value || null;
        const isActive = document.getElementById('editUserActive').value === 'true';

        if (role !== 'owner' && !stationId) {
            showToast('Station Required', 'Managers, Cashiers, and Drivers should be assigned to a station.', 'warning');
            btn.disabled = false;
            return;
        }

        const effectiveStationId = role === 'owner' ? null : stationId;

        const { error } = await ctx.supabase.rpc('admin_update_staff_user', {
            p_user_id: id,
            p_full_name: fullName,
            p_email: email,
            p_new_password: newPassword.trim() ? newPassword : null,
            p_role: role,
            p_station_id: effectiveStationId,
            p_is_active: isActive
        });

        if (error) throw error;

        await syncLinkedRoleTables({ id, fullName, role, effectiveStationId, isActive });

        showToast('User Updated', 'Staff account, credentials, and station assignments updated.', 'success');
        closeModal('userModal');
        await loadUsers();
    } catch (err) {
        showToast('Update Failed', err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

async function handleDeleteUser(userId) {
    const user = usersList.find((u) => u.id === userId);
    if (!user) return;

    const confirmed = await confirmAction({
        title: 'Delete Staff Account',
        message: `Remove "${user.full_name}" (${user.email})? If this user has recorded sales or container transactions, their account will be deactivated instead to preserve audit history.`,
        confirmText: 'Delete / Deactivate',
        confirmClass: 'btn-danger'
    });
    if (!confirmed) return;

    try {
        const { data, error } = await ctx.supabase.rpc('admin_delete_staff_user', {
            p_user_id: userId
        });
        if (error) throw error;

        showToast(
            data?.outcome === 'deactivated' ? 'Account Deactivated' : 'Account Deleted',
            data?.message || 'Staff user updated.',
            'success'
        );
        await loadUsers();
    } catch (err) {
        showToast('Delete Failed', err.message, 'error');
    }
}

init();
