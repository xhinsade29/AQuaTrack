# AquaTrack – Multi-Station Water Refilling MIS & Decision-Support System

AquaTrack is a full-stack web-based Management Information System (MIS) built with **HTML5, CSS3, Vanilla JavaScript (ES6+)**, and **Supabase (PostgreSQL + Auth + Row Level Security)** for multi-station water refilling businesses.

---

## Project Structure

```text
AquaTrack/
├── index.html                    # Session bootstrap & role redirect
├── login.html                    # Auth login, staff registration & Supabase config UI
├── dashboard.html                # Dynamic BI dashboard (KPIs, 7 Chart.js visuals, alerts)
├── pages/
│   ├── stations.html             # Multi-station directory & branch performance
│   ├── customers.html            # Customer directory, order history & container balances
│   ├── orders.html               # Order creation, editing, status & cancellation
│   ├── containers.html           # Gallon issuance/returns, deposits, adjustments & ledger
│   ├── deliveries.html           # Driver assignment, schedule & delivery fulfilment
│   ├── sales.html                # Payment recording, refunds/corrections & printable receipts
│   ├── reports.html              # 11 management reports with CSV export & print layout
│   ├── users.html                # Staff role & station access management (Owner only)
│   └── settings.html             # Configurable deposit policy, business info & products
├── assets/
│   ├── css/
│   │   ├── style.css
│   │   ├── dashboard.css
│   │   └── responsive.css
│   └── js/
│       ├── supabase-config.js    # Supabase JS Client v2 setup (URL + Anon/Publishable key)
│       ├── utilities.js          # Formatters, toasts, modals, CSV export, badges
│       ├── auth.js               # Session guard, role guard & settings loader
│       ├── navigation.js         # Role-based sidebar & topbar navigation
│       ├── dashboard.js          # BI KPIs, Chart.js graphs & operational exceptions
│       ├── stations.js
│       ├── customers.js
│       ├── orders.js
│       ├── containers.js
│       ├── deliveries.js
│       ├── sales.js
│       ├── reports.js
│       ├── users.js
│       └── settings.js
├── database/
│   ├── schema.sql                # Tables, constraints, indexes, derived views & defaults
│   ├── functions.sql             # Auth triggers & transactional PostgreSQL RPCs
│   ├── rls-policies.sql          # Row Level Security policies for all 4 roles
│   └── seed-data.sql             # Optional demo stations, products, customers & orders
└── README.md
```

---

## 1. Supabase Backend Setup

1. Create a new project in [Supabase](https://supabase.com/).
2. Open the **SQL Editor** in your Supabase Dashboard and execute the scripts **in this exact order**:
   1. `database/schema.sql`
   2. `database/functions.sql`
   3. `database/rls-policies.sql`
   4. `database/seed-data.sql` *(optional demo stations, products, and customers)*
3. Retrieve your **Project URL** and **Publishable / Anon Key** from **Project Settings -> API**.
   > **Security Warning:** Never place your `service_role` key in frontend files.

---

## 2. Frontend Configuration

Edit `assets/js/supabase-config.js` locally and replace `YOUR_SUPABASE_URL` and `YOUR_SUPABASE_ANON_KEY` with your project's URL and public publishable/anon key.

Because the app uses ES6 JavaScript modules (`type="module"`), serve the project over HTTP rather than opening files via `file://`:

```bash
# Example using Node.js or Python:
npx serve .
# or
python -m http.server 8080
```

---

## 3. Creating Your First Users & Roles

1. Open your Supabase Dashboard → **Authentication → Users → Add user** and create your first account.
   - The database trigger `handle_new_user()` automatically assigns the **Business Owner (`owner`)** role to the very first user.
2. *(Optional)* If you ran `database/seed-data.sql` before creating your first user, re-run `database/seed-data.sql` once your Owner profile exists to populate sample orders, sales, deliveries, and container ledger records.
3. Additional staff accounts (`manager`, `cashier`, `driver`) can be created in **Supabase Auth → Users** and then assigned their **Role**, **Station**, and **Active Status** by the Owner in **Users & Roles (`pages/users.html`)**.

---

## 4. Database Security & RLS Overview

Row Level Security (`RLS`) is enabled on all tables (`stations`, `profiles`, `station_managers`, `system_settings`, `customers`, `products`, `orders`, `order_items`, `drivers`, `deliveries`, `container_transactions`, `sales_transactions`, `payment_records`, `audit_logs`):

- **Business Owner (`owner`)**: Full access across all stations, settings, users, and audit logs.
- **Station Manager (`manager`)**: Scoped to assigned station(s) via `profiles.station_id`, `stations.manager_id`, or `station_managers`. Can approve container adjustments/write-offs, assign drivers, and process payment corrections.
- **Cashier (`cashier`)**: Scoped to assigned station. Can register customers, create/update orders, record payments, and record standard container issuances/returns/deposits.
- **Delivery Personnel (`driver`)**: Restricted to deliveries assigned to their `drivers` profile and only the minimum customer details required to complete those deliveries.
- **Inactive Users (`is_active = false`)**: Denied access at both RLS and application levels.
- **Privilege Escalation Prevention**: Trigger `trg_prevent_profile_self_escalation` blocks non-owners from modifying their own `role`, `station_id`, or `is_active` fields.
- **Immutable Audit Logs**: `audit_logs` has no `UPDATE` or `DELETE` policies and is written via `SECURITY DEFINER` RPCs.
