"use client";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { PaymentMethodSettings } from "@/components/settings/PaymentMethodSettings";
import { TaxIncludedBanner } from "@/components/settings/TaxIncludedBanner";
import {
  useOrders, useProducts, useCustomers, useCustomerSpendByStaff, useStaff,
  useStore, useUpdateStore,
  useSetMyPin, useChangeMyPassword, getOrderStaffName,
} from "@/lib/hooks";
import { leaveApi, WEEKDAYS } from "@/lib/api";
import { branchesApi } from "@/lib/api/branches";
import { useCan } from "@/lib/auth/can";
import { useAuthStore } from "@/store/authStore";
import { SectionBar, formLabelCls } from "@/components/shared/SectionBar";
import { PasswordField } from "@/components/shared/PasswordField";
import { downloadCsv, datedCsvName, type CsvCell } from "@/lib/utils/csv";
import { formatMoney } from "@/lib/utils/currency";

/** Accounting lives in its own screen file; re-exported here so the dashboard routes it like Reports/Settings. */
export { AccountingScreen } from "@/components/accounting/AccountingScreen";


interface ReportDef {
  id: string;
  name: string;
  desc: string;
  icon: string;
  headers: string[];
  rows: CsvCell[][];
  unavailable?: string;
  /** Extra content rendered under the table when the report is open. */
  extra?: ReactNode;
}

/**
 * Reports computed in the browser from already-fetched orders/products/
 * customers. Each card states its data range; the cash-drawer report has no
 * session data behind it, so it says so instead of pretending.
 *
 * Scoping (enforced server-side in reportScope.service.js — the UI only
 * offers what the server will honour, it never decides access itself):
 * - Super admin / manager / admin with `pos:any-branch`: any branch, any
 *   staff, or all of either. "Staff reports" and "Branch reports" are
 *   filter choices for them; compare branch vs branch / staff vs staff
 *   wherever the report supports it.
 * - Manager/admin WITHOUT `pos:any-branch`: own branch only, staff filter
 *   limited to that branch — the permission decides, not the role name.
 * - Branch login: branch forced to its branch; staff filter picks staff
 *   of that branch only (or all of them). Default view: "Branch report".
 * - Staff without `pos:any-branch` (cashier and scoped custom roles):
 *   branch forced to their branch AND staff forced to themselves.
 *   Default view is "My report"; the staff filter is disabled for them.
 * Inventory Valuation is branch-level only: stock rows
 * (product+branch+size) carry no seller, so it cannot be split by
 * staff — the UI says so rather than inventing a staff split.
 * Customer Analytics DOES split by staff (orders carry a seller), via
 * GET /api/customers/analytics/spend-by-staff, rendered under the
 * top-customers table. CSV downloads export the rows of
 * the open report, which are computed from the same scoped fetches, so
 * an export can never contain more than the report shows.
 */
const REPORT_SELECT_CLS =
  "h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[13px] outline-none focus:border-[var(--primary)] transition-all appearance-none disabled:opacity-50";

export function ReportsScreen() {
  const { has, user } = useCan();
  const canViewCost = has("products:cost");
  const canSeeAllBranches = has("pos:any-branch");
  const isBranchLogin = user?.role === "branch";
  // Cashier or any scoped custom role: no `pos:any-branch`, not a branch
  // login. Branch AND staff are both forced for them (see below).
  const isScopedStaff = !canSeeAllBranches && !isBranchLogin;
  const ownBranchId = user?.branchId ?? null;

  // Filter state. 'all' = every branch / every staff; 'me' = the
  // signed-in staff member. For scoped callers these are only wishes:
  // the effective values below (and the server) force them.
  const [branchF, setBranchF] = useState<string>("all");
  const [staffF, setStaffF] = useState<string>("all");

  // Branch list for the filter, gated on branches:view so a custom role
  // holding only reports:view does not eat a 403 toast for the dropdown.
  const { data: branches = [] } = useQuery({
    queryKey: ["branches"],
    queryFn: () => branchesApi.getAll(),
    staleTime: 60 * 1000,
    enabled: has("branches:view"),
  });
  const ownBranchName = branches.find((b) => b.id === ownBranchId)?.name;

  // Effective scope actually sent to the API. Scoped staff: own branch +
  // self, whatever the (disabled) controls say. Branch login: own branch
  // + chosen staff of that branch. Any-branch: chosen branch/staff or all.
  const effectiveBranchId = canSeeAllBranches
    ? branchF === "all"
      ? undefined
      : branchF
    : ownBranchId ?? undefined;
  const effectiveStaffId = isScopedStaff
    ? "me"
    : staffF === "all"
      ? undefined
      : staffF;

  // Staff picker options: staff of the branch being reported on. The
  // server scopes this list to the caller's branch anyway (a branch
  // login can never enumerate another branch's staff), so the options
  // shown are always a subset of what the server allows. Scoped staff
  // never pick — their filter is forced to themselves — so skip the fetch.
  const { data: pickerStaff = [] } = useStaff({
    branchId: effectiveBranchId,
    limit: 1000,
    enabled: !isScopedStaff,
  });

  const { data: orders = [], isLoading: ordersLoading } = useOrders({
    limit: 1000,
    branchId: effectiveBranchId,
    staffId: effectiveStaffId,
  });
  const { data: products = [] } = useProducts({ limit: 1000, branchId: effectiveBranchId });
  const { data: customers = [] } = useCustomers({ limit: 1000, branchId: effectiveBranchId });
  const [openReport, setOpenReport] = useState<string | null>(null);
  // Customer Analytics staff split: same effective branch/staff filters
  // as the orders fetch, so the breakdown follows the report's scope and
  // staff filter. Only fetched while the Customer Analytics report is open.
  const { data: spendByStaff, isLoading: spendByStaffLoading } = useCustomerSpendByStaff({
    branchId: effectiveBranchId,
    staffId: effectiveStaffId,
    enabled: openReport === "customers",
  });
  // Per-seller breakdown under the Customer Analytics table: each
  // customer's spend split by the staff member who sold to them. The
  // per-seller figures sum to the customer's lifetime spend in scope.
  const spendBreakdown = useMemo(() => {
    const rows = (spendByStaff?.rows ?? []).filter((r) => r.byStaff.length > 0);
    if (spendByStaffLoading) {
      return <p className="px-4 pb-4 text-[12px] text-muted">Loading spend by staff…</p>;
    }
    if (rows.length === 0) return null;
    return (
      <div className="px-4 pb-4">
        <div className="text-[12px] font-bold text-[var(--text)]">Spend by staff</div>
        <p className="text-[11px] text-subtle">
          Each customer&apos;s spend split by who sold to them — the figures add up to the
          lifetime spend above.
        </p>
        <div className="mt-2 flex flex-col gap-1.5">
          {rows.map((row) => (
            <div key={row.customerId} className="rounded-lg bg-[var(--surface-2)] px-3 py-2 text-[12.5px]">
              <span className="font-semibold text-[var(--text)]">{row.customerName}</span>
              <span className="text-muted"> — {formatMoney(row.totalSpent)} in total</span>
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5">
                {row.byStaff.map((s) => (
                  <span key={s.staffId ?? "unknown"} className="text-muted">
                    {s.staffName}: {s.sales} sale{s.sales === 1 ? "" : "s"}, {formatMoney(s.revenue)}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }, [spendByStaff, spendByStaffLoading]);
  const panelRef = useRef<HTMLDivElement | null>(null);

  // The staff list belongs to the selected branch: switching branch drops
  // a staff choice from the old branch instead of sending a branch+staff
  // pair the server rejects (that seller does not work at this branch).
  const handleBranchChange = (value: string) => {
    setBranchF(value);
    setStaffF("all");
  };

  const branchLabel = canSeeAllBranches
    ? branchF === "all"
      ? "All branches"
      : branches.find((b) => b.id === branchF)?.name ?? "Selected branch"
    : ownBranchName ?? "Your branch";
  const staffLabel = isScopedStaff
    ? `My sales (${user?.name ?? "me"})`
    : staffF === "all"
      ? "All staff"
      : staffF === "me"
        ? `My sales (${user?.name ?? "me"})`
        : pickerStaff.find((s) => s.id === staffF)?.name ?? "Selected staff";
  const scopeLabel = `Showing: ${branchLabel} · ${staffLabel}`;

  // The open report expands in place under its card's row. If that puts it
  // mostly below the fold, scroll it into view so the click visibly does
  // something; if it is already on screen, leave the scroll position alone.
  useEffect(() => {
    if (!openReport) return;
    const raf = requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (panel && panel.getBoundingClientRect().top > window.innerHeight - 180) {
        panel.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [openReport]);

  const completed = useMemo(() => orders.filter((o) => o.status === "completed"), [orders]);
  const rangeLabel = useMemo(() => {
    if (!orders.length) return `${scopeLabel} — no orders fetched yet`;
    const dates = orders.map((o) => new Date(o.createdAt).getTime()).filter((n) => !Number.isNaN(n));
    const fmt = (n: number) => new Date(n).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
    return `${scopeLabel} — based on the most recent ${orders.length} orders (${fmt(Math.min(...dates))} – ${fmt(Math.max(...dates))})`;
  }, [orders, scopeLabel]);

  const reports: ReportDef[] = useMemo(() => {
    // Daily sales, trailing 14 days.
    const byDay = new Map<string, { revenue: number; count: number }>();
    completed.forEach((o) => {
      const key = new Date(o.createdAt).toISOString().slice(0, 10);
      const entry = byDay.get(key) ?? { revenue: 0, count: 0 };
      entry.revenue += o.total;
      entry.count += 1;
      byDay.set(key, entry);
    });
    const dailyRows = [...byDay.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .slice(0, 14)
      .map(([day, v]) => [day, v.count, v.revenue.toFixed(2), (v.count ? v.revenue / v.count : 0).toFixed(2)]);

    // Grouped by product + size: a sized product's sizes sell at
    // different rates, and folding them together hides which size moves.
    // Unsized items keep one row with a blank size.
    const byProduct = new Map<
      string,
      { name: string; size: string; qty: number; revenue: number }
    >();
    completed.forEach((o) =>
      o.items?.forEach((item) => {
        const size = item.size
          ? `${item.sex ? `${item.sex[0].toUpperCase()}${item.sex.slice(1)} · ` : ""}Size ${item.size}`
          : "";
        const key = `${item.productId || item.productName}::${item.size ?? ""}`;
        const entry = byProduct.get(key) ?? { name: item.productName, size, qty: 0, revenue: 0 };
        entry.qty += item.quantity;
        entry.revenue += item.totalPrice;
        byProduct.set(key, entry);
      }),
    );
    const productRows = [...byProduct.values()]
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 20)
      .map((v) => [v.name, v.size || "—", v.qty, v.revenue.toFixed(2)]);

    const byStaff = new Map<string, { count: number; revenue: number }>();
    completed.forEach((o) => {
      const name = getOrderStaffName(o) ?? "Unknown";
      const entry = byStaff.get(name) ?? { count: 0, revenue: 0 };
      entry.count += 1;
      entry.revenue += o.total;
      byStaff.set(name, entry);
    });
    const staffRows = [...byStaff.entries()]
      .sort((a, b) => b[1].revenue - a[1].revenue)
      .map(([name, v]) => [name, v.count, v.revenue.toFixed(2), (v.count ? v.revenue / v.count : 0).toFixed(2)]);

    // Sized products are split into one row per size (quantities are the
    // per-size totals for the branch in scope), so the valuation still
    // sums to the product total while showing where the value sits.
    // Unsized products keep a single row. Stock carries no seller, so
    // this report is branch-level only and never splits by staff.
    const inventoryRows = products
      .flatMap((p) =>
        p.sizeStocks?.length
          ? p.sizeStocks.map((entry) => ({
              name: p.name,
              sku: p.sku ?? "",
              size: `${p.sex ? `${p.sex[0].toUpperCase()}${p.sex.slice(1)} · ` : ""}Size ${entry.size}`,
              qty: entry.quantity || 0,
              price: p.price,
              costPrice: p.costPrice ?? 0,
            }))
          : [
              {
                name: p.name,
                sku: p.sku ?? "",
                size: "—",
                qty: p.stock,
                price: p.price,
                costPrice: p.costPrice ?? 0,
              },
            ],
      )
      .sort((a, b) => b.qty * b.price - a.qty * a.price)
      .slice(0, 50)
      .map((row) => [
        row.name,
        row.sku,
        row.size,
        row.qty,
        row.price.toFixed(2),
        (row.qty * row.price).toFixed(2),
        ...(canViewCost ? [(row.costPrice * row.qty).toFixed(2)] : []),
      ]);

    const customerRows = [...customers]
      .sort((a, b) => (b.totalSpent || 0) - (a.totalSpent || 0))
      .slice(0, 20)
      .map((c) => [c.name, c.tier, c.visitCount || 0, (c.totalSpent || 0).toFixed(2), c.lastVisit ?? ""]);

    return [
      {
        id: "daily",
        name: "Daily Sales Summary",
        desc: "Revenue, transactions and average basket by day (last 14 selling days)",
        icon: "📊",
        headers: ["Day", "Transactions", "Revenue (NGN)", "Avg basket (NGN)"],
        rows: dailyRows,
      },
      {
        id: "products",
        name: "Product Performance",
        desc: "Top sellers by revenue from completed orders, grouped by product and size",
        icon: "📦",
        headers: ["Product", "Size", "Units sold", "Revenue (NGN)"],
        rows: productRows,
      },
      {
        id: "staff",
        name: "Staff Performance",
        desc: "Completed sales and revenue per cashier",
        icon: "👥",
        headers: ["Cashier", "Sales", "Revenue (NGN)", "Avg basket (NGN)"],
        rows: staffRows,
      },
      {
        id: "inventory",
        name: "Inventory Valuation",
        desc: canViewCost
          ? "Stock value at retail and at cost, highest first; sized products split by size. Branch level — stock has no seller."
          : "Stock value at retail price, highest first; sized products split by size. Branch level — stock has no seller.",
        icon: "🏪",
        headers: ["Product", "SKU", "Size", "On hand", "Price (NGN)", "Retail value (NGN)", ...(canViewCost ? ["Cost value (NGN)"] : [])],
        rows: inventoryRows,
      },
      {
        id: "cash-drawer",
        name: "Cash Drawer Report",
        desc: "Opening/closing balances per session",
        icon: "💰",
        headers: [],
        rows: [],
        unavailable:
          "Not available yet — the till does not record drawer sessions (opening float, close-out, Z-report), so there is nothing honest to report here.",
      },
      {
        id: "customers",
        name: "Customer Analytics",
        desc: "Top customers by lifetime spend, with visits and last visit — plus each customer's spend split by staff below",
        icon: "📈",
        headers: ["Customer", "Tier", "Visits", "Lifetime spend (NGN)", "Last visit"],
        rows: customerRows,
        extra: spendBreakdown,
      },
    ];
  }, [completed, products, customers, canViewCost, spendBreakdown]);

  return (
    <div className="flex flex-col gap-4">
      <SectionBar title="Reports" />
      <p className="text-[12px] text-subtle">
        {ordersLoading ? "Loading orders…" : rangeLabel}. Product and customer figures use the
        current catalogue and customer list (up to 1,000 rows each). Select a report card to
        open it; select it again to close it.
      </p>
      {/* Branch + staff scope. The server enforces the same scope, so a
          disabled control here is never the only thing standing between a
          scoped caller and another branch's or colleague's sales. */}
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className={formLabelCls} htmlFor="report-branch">Branch</label>
          <select
            id="report-branch"
            value={canSeeAllBranches ? branchF : ownBranchId ?? "own"}
            onChange={(e) => handleBranchChange(e.target.value)}
            disabled={!canSeeAllBranches}
            title={
              canSeeAllBranches
                ? "Super admin / manager: pick a branch, or all branches"
                : `Locked to your branch${ownBranchName ? ` (${ownBranchName})` : ""} — reports never show another branch`
            }
            className={REPORT_SELECT_CLS}
          >
            {canSeeAllBranches ? (
              <>
                <option value="all">All branches</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </>
            ) : (
              <option value={ownBranchId ?? "own"}>
                {ownBranchName ?? "Your branch"}
              </option>
            )}
          </select>
        </div>
        <div>
          <label className={formLabelCls} htmlFor="report-staff">Staff</label>
          <select
            id="report-staff"
            value={isScopedStaff ? "me" : staffF}
            onChange={(e) => setStaffF(e.target.value)}
            disabled={isScopedStaff}
            title={
              isScopedStaff
                ? "Your report shows only your own sales — you cannot select another member of staff"
                : isBranchLogin
                  ? "Staff of your branch, or all of them"
                  : "Super admin / manager: pick a member of staff, yourself, or all staff"
            }
            className={REPORT_SELECT_CLS}
          >
            {isScopedStaff ? (
              <option value="me">My report — {user?.name ?? "me"}</option>
            ) : (
              <>
                <option value="all">All staff</option>
                <option value="me">My report — {user?.name ?? "me"}</option>
                {pickerStaff.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </>
            )}
          </select>
        </div>
        {/* Shortcuts: "My report" for anyone who sells, "Branch report"
            for a branch login (its whole branch, all staff). Scoped staff
            already see only themselves, so no shortcut is needed for them. */}
        {!isScopedStaff && !isBranchLogin && (
          <button type="button" onClick={() => setStaffF("me")} className="btn btn-secondary btn-sm">
            My report
          </button>
        )}
        {isBranchLogin && (
          <button
            type="button"
            onClick={() => setStaffF("all")}
            className="btn btn-secondary btn-sm"
            title="Your whole branch — every member of staff who sold there"
          >
            Branch report
          </button>
        )}
        {canSeeAllBranches && (
          <button
            type="button"
            onClick={() => { setBranchF("all"); setStaffF("all"); }}
            className="btn btn-secondary btn-sm"
            title="Every branch and every member of staff"
          >
            All branches / All staff
          </button>
        )}
      </div>
      <p className="text-[11px] text-subtle">
        {isScopedStaff
          ? "Your report is locked to your branch and your own sales."
          : isBranchLogin
            ? "Your report is locked to your branch. Pick a member of staff to see only their sales, or all staff for the whole branch."
            : "Inventory Valuation is branch-level only — stock has no seller, so it cannot be split by staff. Customer Analytics splits by staff below its table."}
      </p>
      {/* grid-flow-dense lets the full-width open panel sit directly under the
          clicked card's row while the remaining cards fill that row. */}
      <div className="grid grid-flow-dense grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {reports.map((r) => {
          const isOpen = openReport === r.id;
          return (
            <Fragment key={r.id}>
              {/* The whole card is the button: native <button> gives focus,
                  Enter/Space activation and aria-expanded for free. */}
              <button
                type="button"
                onClick={() => setOpenReport((prev) => (prev === r.id ? null : r.id))}
                aria-expanded={isOpen}
                aria-controls={`report-panel-${r.id}`}
                className={`card card-interactive flex cursor-pointer flex-col p-5 text-left ${
                  isOpen
                    ? "border-[var(--primary)] bg-[var(--primary-soft)] shadow-[var(--ring)]"
                    : ""
                }`}
              >
                <span className="mb-3 block text-[32px]" aria-hidden="true">{r.icon}</span>
                <span className="mb-1.5 block text-[13px] font-bold text-[var(--text)]">{r.name}</span>
                <span className="mb-3.5 block flex-1 text-[11px] leading-relaxed text-muted">{r.desc}</span>
                <span
                  className={`btn btn-sm self-start ${isOpen ? "btn-primary" : "btn-secondary"}`}
                  aria-hidden="true"
                >
                  {r.unavailable
                    ? isOpen
                      ? "Hide explanation ↑"
                      : "Not available yet — why?"
                    : isOpen
                      ? "Hide report ↑"
                      : "Generate Report →"}
                </span>
              </button>

              {isOpen && (
                <div
                  ref={panelRef}
                  id={`report-panel-${r.id}`}
                  role="region"
                  aria-label={r.name}
                  className="card animate-fade-up col-span-full scroll-mt-4 overflow-hidden"
                >
                  {r.unavailable ? (
                    <>
                      <SectionBar title={r.name} className="rounded-none" />
                      <p className="p-4 text-[13px] leading-relaxed text-muted">{r.unavailable}</p>
                    </>
                  ) : (
                    <>
                      <SectionBar
                        title={r.name}
                        className="rounded-none"
                        action={
                          <button
                            type="button"
                            onClick={() => downloadCsv(datedCsvName(`report-${r.id}`), r.headers, r.rows)}
                            disabled={r.rows.length === 0}
                            title={r.rows.length === 0 ? "Nothing to download yet" : undefined}
                            className="btn btn-secondary btn-sm disabled:opacity-40"
                          >
                            Download CSV
                          </button>
                        }
                      />
                      <p className="px-4 pt-3 text-[11px] text-subtle">{rangeLabel}</p>
                      {r.rows.length === 0 ? (
                        <p className="p-4 text-[13px] text-muted">
                          No data for this report yet — there is nothing to show or download
                          until matching records exist.
                        </p>
                      ) : (
                        <div className="scroll-area overflow-x-auto p-2">
                          <table className="table">
                            <thead>
                              <tr>
                                {r.headers.map((h, i) => (
                                  <th key={h} className={i > 0 ? "text-right" : undefined}>{h}</th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {r.rows.map((row, i) => (
                                <tr key={i}>
                                  {row.map((cell, j) => (
                                    <td key={j} className={j > 0 ? "text-right tabular-nums" : "font-medium"}>
                                      {typeof cell === "string" && /^\d+\.\d{2}$/.test(cell)
                                        ? formatMoney(Number(cell))
                                        : String(cell ?? "")}
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                      {r.extra}
                    </>
                  )}
                </div>
              )}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

function SecuritySettings() {
  const user = useAuthStore((state) => state.user);
  const setMyPin = useSetMyPin();
  const changeMyPassword = useChangeMyPassword();
  // Manager passcode resets (admin only): the store toggle behind it.
  // `settings:manage` is what the Admin role holds; managers do not, so
  // they never see this section — only an admin can switch it on.
  const { data: store } = useStore();
  const updateStore = useUpdateStore();
  const { has } = useCan();
  const canManageSettings = has("settings:manage");
  const [managersMayResetOverride, setManagersMayResetOverride] = useState<boolean | null>(null);
  const managersMayResetPasscodes =
    managersMayResetOverride ?? store?.settings?.security?.managersMayResetPasscodes ?? false;
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [pinError, setPinError] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const hasPin = user?.hasPin === true;

  const inputCls = "w-full h-9 px-3 rounded-lg text-[13px] outline-none transition-all";
  const pinInputCls = `${inputCls} tracking-widest`;
  const inputStyle = {
    backgroundColor: "var(--input-bg)",
    border: "1px solid var(--border)",
    color: "var(--text)",
  };
  const labelCls = formLabelCls;
  const labelStyle = undefined;
  const hintCls = "rounded-lg p-3 mb-5 text-[11px] border max-w-sm";
  const hintStyle = {
    color: "var(--text-muted)",
    backgroundColor: "var(--surface-2)",
    borderColor: "var(--border)",
  };
  const saveBtnCls =
    "h-9 px-4 text-white rounded-lg text-[13px] font-semibold shadow-sm disabled:opacity-40 disabled:cursor-not-allowed";
  const saveBtnStyle = (pending: boolean) => ({
    backgroundColor: pending ? "color-mix(in srgb, var(--primary) 50%, transparent)" : "var(--primary)",
  });
  const errorOf = (err: unknown, fallback: string) =>
    (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? fallback;
  const digitsOnly = (value: string) => value.replace(/\D/g, "").slice(0, 6);

  const handleSavePassword = async () => {
    setPasswordError("");
    if (newPassword.length < 6) {
      setPasswordError("New password must be at least 6 characters");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("Passwords do not match");
      return;
    }
    if (!currentPassword) {
      setPasswordError("Enter your current password");
      return;
    }
    try {
      await changeMyPassword.mutateAsync({ currentPassword, newPassword, confirmPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (err) {
      setPasswordError(errorOf(err, "Failed to update password"));
    }
  };

  const handleSavePin = async () => {
    setPinError("");
    if (!/^\d{4,6}$/.test(newPin)) {
      setPinError("New passcode must be 4 to 6 digits");
      return;
    }
    if (newPin !== confirmPin) {
      setPinError("Passcodes do not match");
      return;
    }
    if (hasPin && !currentPin) {
      setPinError("Enter your current passcode");
      return;
    }
    try {
      await setMyPin.mutateAsync({ pin: newPin, currentPin: hasPin ? currentPin : undefined, confirmPin });
      setCurrentPin("");
      setNewPin("");
      setConfirmPin("");
    } catch (err) {
      setPinError(errorOf(err, "Failed to update passcode"));
    }
  };

  return (
    <>
      <div className="font-extrabold text-base mb-0.5" style={{ color: "var(--text)" }}>
        Security
      </div>
      <div className="text-xs mb-5" style={{ color: "var(--text-muted)" }}>
        Manage your login password and the passcode used to verify sales at the POS
      </div>

      <SectionBar title="Login Password" className="mb-4" />
      <div className="grid grid-cols-1 gap-3.5 mb-5 max-w-sm">
        <div>
          <label className={labelCls} style={labelStyle}>
            Current Password
          </label>
          <PasswordField
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className={inputCls}
            style={inputStyle}
          />
        </div>
        <div>
          <label className={labelCls} style={labelStyle}>
            New Password
          </label>
          <PasswordField
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="At least 6 characters"
            className={inputCls}
            style={inputStyle}
          />
        </div>
        <div>
          <label className={labelCls} style={labelStyle}>
            Confirm New Password
          </label>
          <PasswordField
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="Re-enter new password"
            className={inputCls}
            style={inputStyle}
          />
        </div>
      </div>
      <div className={hintCls} style={hintStyle}>
        This is the password you use to sign in. You&apos;ll keep using it until
        you change it again.
      </div>
      {passwordError && (
        <div className="text-[12px] text-[var(--danger)] font-medium mb-4">{passwordError}</div>
      )}
      <div
        className="pt-4 border-b pb-6 mb-6 flex justify-end"
        style={{ borderColor: "var(--border)" }}
      >
        <button
          onClick={handleSavePassword}
          disabled={changeMyPassword.isPending}
          className={saveBtnCls}
          style={saveBtnStyle(changeMyPassword.isPending)}
        >
          {changeMyPassword.isPending ? "Saving..." : "Update Password"}
        </button>
      </div>

      <SectionBar title="POS Passcode" className="mb-4" />
      {user?.role === 'branch' ? (
        <div className={hintCls} style={hintStyle}>
          Branch logins have no POS passcode. Only staff assigned to this branch
          can sell, using their own passcode at the till.
        </div>
      ) : (
      <>
      <div className="grid grid-cols-1 gap-3.5 mb-5 max-w-sm">
        {hasPin && (
          <div>
            <label className={labelCls} style={labelStyle}>
              Current Passcode
            </label>
            <PasswordField
              toggleLabel="passcode"
              inputMode="numeric"
              autoComplete="off"
              value={currentPin}
              onChange={(e) => setCurrentPin(digitsOnly(e.target.value))}
              className={pinInputCls}
              style={inputStyle}
            />
          </div>
        )}
        <div>
          <label className={labelCls} style={labelStyle}>
            {hasPin ? "New Passcode" : "Create Passcode"}
          </label>
          <PasswordField
            toggleLabel="passcode"
            inputMode="numeric"
            autoComplete="off"
            value={newPin}
            onChange={(e) => setNewPin(digitsOnly(e.target.value))}
            placeholder="4 to 6 digits"
            className={pinInputCls}
            style={inputStyle}
          />
        </div>
        <div>
          <label className={labelCls} style={labelStyle}>
            Confirm Passcode
          </label>
          <PasswordField
            toggleLabel="passcode"
            inputMode="numeric"
            autoComplete="off"
            value={confirmPin}
            onChange={(e) => setConfirmPin(digitsOnly(e.target.value))}
            placeholder="Re-enter passcode"
            className={pinInputCls}
            style={inputStyle}
          />
        </div>
      </div>
      <div className={hintCls} style={hintStyle}>
        This passcode is personal to you and required to complete a sale at the
        POS. Choose 4 to 6 digits you will remember.
        {hasPin
          ? " Changing it here needs your current passcode — if you have forgotten it, ask someone who manages staff to reset it for you from Staff management (Reset passcode)."
          : " You have not set one yet, so you cannot complete a sale until you create it here or someone who manages staff sets one for you from Staff management."}
      </div>
      {pinError && (
        <div className="text-[12px] text-[var(--danger)] font-medium mb-4">{pinError}</div>
      )}
      <div className="pt-4 border-t flex justify-end" style={{ borderColor: "var(--border)" }}>
        <button
          onClick={handleSavePin}
          disabled={setMyPin.isPending}
          className={saveBtnCls}
          style={saveBtnStyle(setMyPin.isPending)}
        >
          {setMyPin.isPending ? "Saving..." : hasPin ? "Update Passcode" : "Create Passcode"}
        </button>
      </div>
      </>
      )}
      {/* Manager passcode resets — admin only. Off by default: only staff
          managers (staff:manage) can reset passcodes. Switching it on lets
          a manager reset passcodes for staff in their OWN branch only, never
          for admins and never cross-branch (enforced server-side). The
          Manager role's permissions do not change either way. */}
      {canManageSettings && (
        <>
          <SectionBar title="Manager Passcode Resets" className="mt-6 mb-4" />
          <label className="flex items-start gap-3 cursor-pointer max-w-xl">
            <input
              type="checkbox"
              checked={managersMayResetPasscodes}
              onChange={(e) => setManagersMayResetOverride(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[var(--primary)]"
            />
            <span>
              <span className="block text-[13px] font-semibold" style={{ color: "var(--text)" }}>
                Managers may reset staff passcodes
              </span>
              <span className="block text-[12px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
                When on, a manager can reset the POS passcode of staff in their own branch
                only — never for admins or super admins, and never for staff in another
                branch. When off, only staff managers can reset passcodes.
              </span>
            </span>
          </label>
          <div className="pt-4 mt-5 border-t flex justify-end" style={{ borderColor: "var(--border)" }}>
            <button
              onClick={() =>
                updateStore.mutate({
                  settings: {
                    ...store?.settings,
                    security: { managersMayResetPasscodes },
                  },
                })
              }
              disabled={updateStore.isPending}
              className={saveBtnCls}
              style={saveBtnStyle(updateStore.isPending)}
            >
              {updateStore.isPending ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </>
      )}
    </>
  );
}

export function SettingsScreen({ initialTab }: { initialTab?: string } = {}) {
  const [activeTab, setActiveTab] = useState(initialTab ?? "store");
  const { data: store, isLoading: storeLoading } = useStore();
  const updateStore = useUpdateStore();
  const { has, isSuperAdmin } = useCan();
  const canManageSettings = has("settings:manage");
  // Leave rules live here, not in the Leave panel — and only for super
  // admin / admin holding `leave:manage`. Everyone else never sees the
  // tab at all; the server enforces the same rule on the API.
  const canManageLeave = has("leave:manage") || isSuperAdmin;
  // Uncontrolled-with-seed: `null` means "still showing the server value".
  // The old useEffect-to-setState pair caused an extra render on every load.
  const [storeNameOverride, setStoreNameOverride] = useState<string | null>(null);
  const [storeDescOverride, setStoreDescOverride] = useState<string | null>(null);
  const [taxRateOverride, setTaxRateOverride] = useState<number | string | null>(null);
  const [taxNumberOverride, setTaxNumberOverride] = useState<string | null>(null);
  const [taxIncludedOverride, setTaxIncludedOverride] = useState<boolean | null>(null);
  const [taxShowOverride, setTaxShowOverride] = useState<boolean | null>(null);
  const [discountRateOverride, setDiscountRateOverride] = useState<number | string | null>(null);
  const storeName = storeNameOverride ?? store?.name ?? "";
  const storeDesc = storeDescOverride ?? store?.description ?? "";
  const taxRate = taxRateOverride ?? store?.settings?.tax?.rate ?? 8.25;
  const taxNumber = taxNumberOverride ?? store?.settings?.tax?.number ?? "";
  const taxIncludedInPrice =
    taxIncludedOverride ?? store?.settings?.tax?.includedInPrice ?? false;
  // "Show tax on the receipt and checkout": true shows tax as today.
  // Stores saved before this setting existed read as true, so nobody
  // is flipped to hidden by the update.
  const taxShowOnReceipt =
    taxShowOverride ?? store?.settings?.tax?.showOnReceiptAndCheckout ?? true;
  const discountRate = discountRateOverride ?? store?.settings?.discount?.rate ?? 0;

  const handleSaveStore = () => {
    updateStore.mutate({
      name: storeName,
      description: storeDesc,
      settings: {
        ...store?.settings,
        tax: {
          rate: Number(taxRate) || 0,
          number: String(taxNumber ?? ''),
          includedInPrice: Boolean(taxIncludedInPrice),
          showOnReceiptAndCheckout: Boolean(taxShowOnReceipt),
        },
      },
    });
  };

  const handleSaveDiscount = () => {
    updateStore.mutate({
      settings: {
        ...store?.settings,
        discount: { rate: Number(discountRate) || 0 },
      },
    });
  };

  const inputCls =
    "w-full h-9 px-3 rounded-lg text-[13px] outline-none transition-all";
  const inputStyle = {
    backgroundColor: "var(--input-bg)",
    border: "1px solid var(--border)",
    color: "var(--text)",
  };
  const selectStyle = { ...inputStyle, appearance: "none" as const };

  const tabs = [
    { id: "store", label: "Store Info" },
    { id: "tax", label: "Tax Settings" },
    { id: "discount", label: "Discount" },
    ...(canManageLeave ? [{ id: "leave", label: "Leave" }] : []),
    { id: "payment", label: "Payment Methods" },
    { id: "receipts", label: "Receipts" },
    { id: "integrations", label: "Integrations" },
    { id: "backup", label: "Backup & Export" },
    { id: "security", label: "Security" },
  ];

  return (
    <div className="flex flex-col gap-4">
      {/* One-time warning when the saved tax setting has "selling prices
          include tax" OFF — never flips the setting, just points at the
          toggle. Dismissal is per user (localStorage, in the banner). */}
      <TaxIncludedBanner onReviewTaxSettings={() => setActiveTab("tax")} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[220px_1fr]">
      {/* Sidebar nav */}
      <div
        className="rounded-xl p-2 h-fit border"
        style={{
          backgroundColor: "var(--card)",
          borderColor: "var(--border)",
        }}
      >
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className="w-full flex items-center gap-2.5 px-3.5 py-2 my-0.5 rounded-lg text-xs font-semibold transition-all text-left border"
            style={{
              color:
                activeTab === tab.id
                  ? "var(--primary)"
                  : "var(--text-muted)",
              backgroundColor:
                activeTab === tab.id ? "color-mix(in srgb, var(--primary) 10%, transparent)" : "transparent",
              borderColor:
                activeTab === tab.id ? "color-mix(in srgb, var(--primary) 20%, transparent)" : "transparent",
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Content panel */}
      <div
        className="rounded-xl p-6 border"
        style={{
          backgroundColor: "var(--card)",
          borderColor: "var(--border)",
        }}
      >
        {activeTab === "store" && (
          <>
            <div
              className="font-extrabold text-base mb-0.5"
              style={{ color: "var(--text)" }}
            >
              Store Information
            </div>
            <div
              className="text-xs mb-5"
              style={{ color: "var(--text-muted)" }}
            >
              Configure your store details and operating information. Prices are in Nigerian naira (₦).
            </div>
            <SectionBar title="Store details" className="mb-4" />
            {storeLoading ? (
              <div
                className="text-sm"
                style={{ color: "var(--text-muted)" }}
              >
                Loading...
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3.5 mb-5">
                  <div>
                    <label
                      className={formLabelCls}
                      style={{ color: "var(--text-subtle)" }}
                    >
                      Store Name
                    </label>
                    <input
                      value={storeName}
                      onChange={(e) => setStoreNameOverride(e.target.value)}
                      className={inputCls}
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label
                      className={formLabelCls}
                      style={{ color: "var(--text-subtle)" }}
                    >
                      Description
                    </label>
                    <input
                      value={storeDesc}
                      onChange={(e) => setStoreDescOverride(e.target.value)}
                      className={inputCls}
                      style={inputStyle}
                    />
                  </div>
                </div>
                <div
                  className="pt-4 border-t flex justify-end"
                  style={{ borderColor: "var(--border)" }}
                >
                  <button
                    onClick={handleSaveStore}
                    disabled={updateStore.isPending || !canManageSettings}
                    className="h-9 px-4 text-white rounded-lg text-[13px] font-semibold transition-all shadow-sm disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{
                      backgroundColor: updateStore.isPending
                        ? "color-mix(in srgb, var(--primary) 50%, transparent)"
                        : "var(--primary)",
                    }}
                    title={canManageSettings ? undefined : "Your role doesn't include permission to edit store settings"}
                  >
                    {updateStore.isPending ? "Saving..." : "Save Changes"}
                  </button>
                </div>
              </>
            )}
          </>
        )}

        {activeTab === "tax" && (
          <>
            <div
              className="font-extrabold text-base mb-0.5"
              style={{ color: "var(--text)" }}
            >
              Tax Settings
            </div>
            <div
              className="text-xs mb-5"
              style={{ color: "var(--text-muted)" }}
            >
              Set the tax rate and whether your selling prices already
              include tax — and whether the tax line shows on the receipt
              and at checkout.
            </div>
            <SectionBar title="Tax" className="mb-4" />
            <div className="grid grid-cols-2 gap-3.5 mb-5">
              <div>
                <label
                  className={formLabelCls}
                  style={{ color: "var(--text-subtle)" }}
                >
                  Tax Rate (%)
                </label>
                <input
                  type="number"
                  value={taxRate}
                  onChange={(e) => setTaxRateOverride(e.target.value === '' ? '' : parseFloat(e.target.value))}
                  step="0.01"
                  min="0"
                  max="100"
                  className={inputCls}
                  style={inputStyle}
                />
              </div>
              <div>
                <label
                  className={formLabelCls}
                  style={{ color: "var(--text-subtle)" }}
                >
                  Tax Number
                </label>
                <input
                  type="text"
                  value={taxNumber}
                  onChange={(e) => setTaxNumberOverride(e.target.value)}
                  className={inputCls}
                  style={inputStyle}
                />
              </div>
              <div>
                <label
                  className={formLabelCls}
                  style={{ color: "var(--text-subtle)" }}
                >
                  Selling Prices Include Tax
                </label>
                <select
                  value={taxIncludedInPrice ? 'Yes' : 'No'}
                  onChange={(e) => setTaxIncludedOverride(e.target.value === 'Yes')}
                  className={inputCls}
                  style={selectStyle}
                >
                  <option value="Yes">Yes — tax is already in the selling price</option>
                  <option value="No">No — tax is added at the POS when switched on</option>
                </select>
              </div>
              <div>
                <label
                  className={formLabelCls}
                  style={{ color: "var(--text-subtle)" }}
                >
                  Show tax on the receipt and checkout
                </label>
                <select
                  value={taxShowOnReceipt ? 'Yes' : 'No'}
                  onChange={(e) => setTaxShowOverride(e.target.value === 'Yes')}
                  className={inputCls}
                  style={selectStyle}
                >
                  <option value="Yes">Yes — show the tax line as usual</option>
                  <option value="No">No — hide the tax line from customers</option>
                </select>
              </div>
            </div>
            <div
              className="text-xs mb-5 leading-relaxed"
              style={{ color: "var(--text-muted)" }}
            >
              {taxIncludedInPrice
                ? taxShowOnReceipt
                  ? "Customers pay the selling price — tax is never added on top. The tax portion inside the price is worked out for you and shown on the receipt as “Tax (rate% included)”, and the POS tax toggle is disabled."
                  : "Customers pay the selling price — tax is never added on top. The tax portion inside the price is worked out for you, but the tax line is hidden from the receipt and checkout (see below); the POS tax toggle is disabled."
                : taxShowOnReceipt
                  ? "Selling prices exclude tax. The POS tax toggle starts off, so a normal sale charges no tax; switching it on (manager permission: pos:discount) adds tax on top at the rate above, and the receipt shows the amount."
                  : "Selling prices exclude tax. The POS tax toggle starts off, so a normal sale charges no tax; switching it on (manager permission: pos:discount) adds tax on top at the rate above, but the tax line is hidden from the receipt and checkout (see below)."}
              {!taxShowOnReceipt &&
                " Turning off “Show tax on the receipt and checkout” hides the tax line from what the customer sees — the checkout totals and the receipt (printed, on screen and emailed). Tax is still worked out and recorded on every order, and it still appears in Accounting and tax reports; only the customer-facing line is hidden."}
            </div>
            <div
              className="pt-4 border-t flex justify-end"
              style={{ borderColor: "var(--border)" }}
            >
              <button
                onClick={handleSaveStore}
                disabled={updateStore.isPending || !canManageSettings}
                className="h-9 px-4 text-white rounded-lg text-[13px] font-semibold shadow-sm disabled:opacity-40 disabled:cursor-not-allowed"
                style={{
                  backgroundColor: updateStore.isPending
                    ? "color-mix(in srgb, var(--primary) 50%, transparent)"
                    : "var(--primary)",
                }}
                title={canManageSettings ? undefined : "Your role doesn't include permission to edit store settings"}
              >
                {updateStore.isPending ? "Saving..." : "Save Changes"}
              </button>
            </div>
          </>
        )}

        {activeTab === "discount" && (
          <>
            <div
              className="font-extrabold text-base mb-0.5"
              style={{ color: "var(--text)" }}
            >
              Discount Settings
            </div>
            <div
              className="text-xs mb-5"
              style={{ color: "var(--text-muted)" }}
            >
              Set the suggested discount rate prefilled when the till asks
              for a discount. Every discount still needs a super admin or
              admin to approve it for that sale — nothing here lets the
              till discount on its own.
            </div>
            <SectionBar title="Discount" className="mb-4" />
            <div className="grid grid-cols-2 gap-3.5 mb-5">
              <div>
                <label
                  className={formLabelCls}
                  style={{ color: "var(--text-subtle)" }}
                >
                  Discount Rate (%)
                </label>
                <input
                  type="number"
                  value={discountRate}
                  onChange={(e) => setDiscountRateOverride(e.target.value === '' ? '' : parseFloat(e.target.value))}
                  step="0.01"
                  min="0"
                  max="100"
                  className={inputCls}
                  style={inputStyle}
                />
              </div>
            </div>
            <div
              className="rounded-lg p-3 mb-5 text-[11px] border"
              style={{
                color: "var(--text-muted)",
                backgroundColor: "var(--surface-2)",
                borderColor: "var(--border)",
              }}
            >
              Discounts are by request: at checkout the till asks for a
              percentage (this rate is prefilled as the suggestion) and a
              super admin or admin approves or rejects it on Sales →
              Discount requests. An approval is good for that sale only,
              for one hour. Set to 0 and the request form simply opens
              empty — the till still has to ask, and approval is still
              required.
            </div>
            <div
              className="pt-4 border-t flex justify-end"
              style={{ borderColor: "var(--border)" }}
            >
              <button
                onClick={handleSaveDiscount}
                disabled={updateStore.isPending || !canManageSettings}
                className="h-9 px-4 text-white rounded-lg text-[13px] font-semibold shadow-sm disabled:opacity-40 disabled:cursor-not-allowed"
                style={{
                  backgroundColor: updateStore.isPending
                    ? "color-mix(in srgb, var(--primary) 50%, transparent)"
                    : "var(--primary)",
                }}
                title={canManageSettings ? undefined : "Your role doesn't include permission to edit store settings"}
              >
                {updateStore.isPending ? "Saving..." : "Save Changes"}
              </button>
            </div>
          </>
        )}

        {activeTab === "leave" && canManageLeave && <LeaveSettings />}

        {activeTab === "payment" && <PaymentMethodSettings />}

        {activeTab === "receipts" && (
          <>
            <div className="font-extrabold text-base mb-0.5" style={{ color: "var(--text)" }}>
              Receipt Settings
            </div>
            <div className="text-xs mb-5" style={{ color: "var(--text-muted)" }}>
              Receipt printing at the till
            </div>
            <SectionBar title="Receipts" className="mb-4" />
            <div
              className="rounded-lg p-4 text-[12.5px] border"
              style={{
                color: "var(--text-muted)",
                backgroundColor: "var(--surface-2)",
                borderColor: "var(--border)",
              }}
            >
              Receipts print from the POS terminal and the Orders screen using
              your store name. Custom receipt headers, footers and email
              receipts are not available yet — there are no settings to save
              here, so nothing on this tab pretends otherwise.
            </div>
            <button
              disabled
              title="Receipt customisation is not available yet"
              className="btn btn-secondary mt-4 cursor-not-allowed opacity-50"
            >
              Not available yet
            </button>
          </>
        )}

        {activeTab === "integrations" && (
          <>
            <div className="font-extrabold text-base mb-0.5" style={{ color: "var(--text)" }}>
              Integrations
            </div>
            <div className="text-xs mb-5" style={{ color: "var(--text-muted)" }}>
              Connect with third-party services
            </div>
            <SectionBar title="Integrations" className="mb-4" />
            <div
              className="rounded-lg p-4 text-[12.5px] border"
              style={{
                color: "var(--text-muted)",
                backgroundColor: "var(--surface-2)",
                borderColor: "var(--border)",
              }}
            >
              No integrations are available yet. Accounting, e-commerce and
              payment-processor connections have not been built, so there is
              nothing to connect here.
            </div>
            <button
              disabled
              title="Integrations are not available yet"
              className="btn btn-secondary mt-4 cursor-not-allowed opacity-50"
            >
              Not available yet
            </button>
          </>
        )}

        {activeTab === "backup" && (
          <>
            <div className="font-extrabold text-base mb-0.5" style={{ color: "var(--text)" }}>
              Backup &amp; Export
            </div>
            <div className="text-xs mb-5" style={{ color: "var(--text-muted)" }}>
              How your data is backed up
            </div>
            <SectionBar title="Backup" className="mb-4" />
            <div
              className="rounded-lg p-4 text-[12.5px] border"
              style={{
                color: "var(--text-muted)",
                backgroundColor: "var(--surface-2)",
                borderColor: "var(--border)",
              }}
            >
              There is no in-app backup button. Backups are taken at the
              database level — see the backup approach documented in the
              backend README (<span className="font-mono">backend/README.md</span>).
              For day-to-day exports, use the CSV downloads on the Orders,
              Products, Categories and Reports screens.
            </div>
            <button
              disabled
              title="In-app backup is not available yet — see backend/README.md"
              className="btn btn-secondary mt-4 cursor-not-allowed opacity-50"
            >
              Not available yet
            </button>
          </>
        )}

        {activeTab === "security" && <SecuritySettings />}
      </div>
      </div>
    </div>
  );
}
function leaveErrorMessage(error: unknown, fallback: string): string {
  const data = (error as { response?: { data?: { error?: string } } })?.response?.data;
  return data?.error || fallback;
}

/**
 * Leave rules (Settings → Leave). The store default and per-staff
 * overrides for annual and sick leave days and weekly off days. Unpaid
 * leave has no limit — approval still required. Super admin /
 * admin with `leave:manage` only — the tab itself is hidden for
 * everyone else, and the server enforces the permission on GET/PUT
 * /api/leave/settings.
 *
 * Approvals are NOT here: they stay in the Leave panel's Requests tab.
 * What is set here takes effect immediately: the next balance, clock-in
 * gate and calendar read all use the effective rules.
 */
function LeaveSettings() {
  const queryClient = useQueryClient();
  const [storeAnnual, setStoreAnnual] = useState(21);
  const [storeSick, setStoreSick] = useState(10);
  const [storeOffDays, setStoreOffDays] = useState<number[]>([]);
  const [overrideStaffId, setOverrideStaffId] = useState("");
  const [overrideAnnual, setOverrideAnnual] = useState(21);
  const [overrideSick, setOverrideSick] = useState(10);
  const [overrideOffDays, setOverrideOffDays] = useState<number[]>([]);
  const [initialised, setInitialised] = useState(false);

  const settingsQuery = useQuery({
    queryKey: ["leave-settings"],
    queryFn: () => leaveApi.getSettings(),
  });
  const { data: staff = [] } = useStaff({ status: "active", limit: 500 });

  const settings = settingsQuery.data;

  // Seed the store-default form once, from the server.
  if (settings && !initialised) {
    setInitialised(true);
    setStoreAnnual(settings.storeDefault.allowances?.annual ?? settings.storeDefault.annualDaysAllowed);
    setStoreSick(settings.storeDefault.allowances?.sick ?? 10);
    setStoreOffDays(settings.storeDefault.offDays);
  }

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["leave-settings"] });
    queryClient.invalidateQueries({ queryKey: ["leave-balance"] });
    queryClient.invalidateQueries({ queryKey: ["leave-calendar"] });
    queryClient.invalidateQueries({ queryKey: ["attendance-today"] });
    queryClient.invalidateQueries({ queryKey: ["staff"] });
  };

  const saveStoreDefault = useMutation({
    mutationFn: () =>
      leaveApi.setSetting({
        annualDaysAllowed: storeAnnual,
        allowances: { annual: storeAnnual, sick: storeSick },
        offDays: storeOffDays,
      }),
    onSuccess: (setting) => {
      const annual = setting.allowances?.annual ?? setting.annualDaysAllowed;
      const sick = setting.allowances?.sick;
      toast.success(
        `Store leave default saved: ${annual} annual, ${sick ?? "—"} sick days/year` +
          (setting.offDays.length
            ? `, off ${setting.offDayNames.join(", ")}`
            : ", no weekly off days")
      );
      invalidate();
    },
    onError: (error) => toast.error(leaveErrorMessage(error, "Could not save leave settings")),
  });

  const saveOverride = useMutation({
    mutationFn: () =>
      leaveApi.setSetting({
        staffId: overrideStaffId,
        annualDaysAllowed: overrideAnnual,
        allowances: { annual: overrideAnnual, sick: overrideSick },
        offDays: overrideOffDays,
      }),
    onSuccess: (setting) => {
      const annual = setting.allowances?.annual ?? setting.annualDaysAllowed;
      const sick = setting.allowances?.sick;
      toast.success(
        `Leave rules saved for ${setting.staffName}: ${annual} annual, ${sick ?? "—"} sick days/year` +
          (setting.offDays.length ? `, off ${setting.offDayNames.join(", ")}` : "")
      );
      invalidate();
    },
    onError: (error) => toast.error(leaveErrorMessage(error, "Could not save leave rules")),
  });

  const toggleDay = (days: number[], day: number, set: (next: number[]) => void) =>
    set(days.includes(day) ? days.filter((d) => d !== day) : [...days, day].sort());

  const overrides = useMemo(() => settings?.overrides ?? [], [settings]);

  return (
    <>
      <div
        className="font-extrabold text-base mb-0.5"
        style={{ color: "var(--text)" }}
      >
        Leave
      </div>
      <div className="text-xs mb-5" style={{ color: "var(--text-muted)" }}>
        How many leave days staff get each year, per type, and which weekdays are their
        regular off days. Staff without their own rules follow the store default.
        Unpaid leave has no limit — approval still required. Cancelling one off day
        never changes these rules — it only affects that date.
      </div>

      {settingsQuery.isLoading ? (
        <div className="text-sm" style={{ color: "var(--text-muted)" }}>
          Loading…
        </div>
      ) : (
        <>
          <SectionBar title="Store default" className="mb-4" />
          <div className="flex flex-col gap-2 mb-6">
            <label className="flex flex-wrap items-center gap-2 text-[12.5px] text-muted">
              Annual leave days allowed
              <input
                type="number"
                className="input w-20"
                min={0}
                max={365}
                value={storeAnnual}
                onChange={(e) => setStoreAnnual(Number(e.target.value))}
                aria-label="Store default annual leave days"
              />
            </label>
            <label className="flex flex-wrap items-center gap-2 text-[12.5px] text-muted">
              Sick leave days allowed
              <input
                type="number"
                className="input w-20"
                min={0}
                max={365}
                value={storeSick}
                onChange={(e) => setStoreSick(Number(e.target.value))}
                aria-label="Store default sick leave days"
              />
            </label>
            <p className="text-[12.5px] text-muted">
              Unpaid leave: No limit — approval still required.
            </p>
            <div className="flex flex-wrap gap-1.5">
              {WEEKDAYS.map((day) => (
                <button
                  key={day.value}
                  type="button"
                  onClick={() => toggleDay(storeOffDays, day.value, setStoreOffDays)}
                  aria-pressed={storeOffDays.includes(day.value)}
                  className={`rounded-full px-2.5 py-1 text-[11.5px] font-semibold transition-colors ${
                    storeOffDays.includes(day.value)
                      ? "bg-[var(--primary)] text-white"
                      : "bg-[var(--surface-2)] text-muted"
                  }`}
                >
                  {day.label.slice(0, 3)}
                </button>
              ))}
              <span className="self-center text-[11.5px] text-subtle">weekly off day(s)</span>
            </div>
            <div>
              <button
                className="btn btn-secondary btn-sm"
                disabled={saveStoreDefault.isPending}
                onClick={() => saveStoreDefault.mutate()}
              >
                {saveStoreDefault.isPending ? "Saving…" : "Save store default"}
              </button>
            </div>
            {settings?.storeDefault.setByName && (
              <p className="text-[11.5px] text-subtle">
                Last set by {settings.storeDefault.setByName}
                {settings.storeDefault.setAt
                  ? ` on ${new Date(settings.storeDefault.setAt).toLocaleDateString()}`
                  : ""}
                .
              </p>
            )}
          </div>

          <SectionBar title="Per-staff override" className="mb-4" />
          <div className="flex flex-col gap-2">
            <div className="grid gap-2 sm:grid-cols-3">
              <select
                className="input"
                value={overrideStaffId}
                onChange={(e) => setOverrideStaffId(e.target.value)}
                aria-label="Staff member for leave override"
              >
                <option value="">Select staff…</option>
                {staff.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-2 text-[12.5px] text-muted">
                Annual
                <input
                  type="number"
                  className="input w-20"
                  min={0}
                  max={365}
                  value={overrideAnnual}
                  onChange={(e) => setOverrideAnnual(Number(e.target.value))}
                  aria-label="Override annual leave days"
                />
              </label>
              <label className="flex items-center gap-2 text-[12.5px] text-muted">
                Sick
                <input
                  type="number"
                  className="input w-20"
                  min={0}
                  max={365}
                  value={overrideSick}
                  onChange={(e) => setOverrideSick(Number(e.target.value))}
                  aria-label="Override sick leave days"
                />
              </label>
            </div>
            <p className="text-[12.5px] text-muted">
              Unpaid leave: No limit — approval still required.
            </p>
            <div className="flex flex-wrap gap-1.5">
              {WEEKDAYS.map((day) => (
                <button
                  key={day.value}
                  type="button"
                  onClick={() => toggleDay(overrideOffDays, day.value, setOverrideOffDays)}
                  aria-pressed={overrideOffDays.includes(day.value)}
                  className={`rounded-full px-2.5 py-1 text-[11.5px] font-semibold transition-colors ${
                    overrideOffDays.includes(day.value)
                      ? "bg-[var(--primary)] text-white"
                      : "bg-[var(--surface-2)] text-muted"
                  }`}
                >
                  {day.label.slice(0, 3)}
                </button>
              ))}
              <span className="self-center text-[11.5px] text-subtle">weekly off day(s)</span>
            </div>
            <div>
              <button
                className="btn btn-secondary btn-sm"
                disabled={!overrideStaffId || saveOverride.isPending}
                onClick={() => saveOverride.mutate()}
              >
                {saveOverride.isPending ? "Saving…" : "Save override"}
              </button>
            </div>
            {overrides.length > 0 && (
              <div className="flex flex-col gap-1 text-[12.5px] text-muted">
                {overrides.map((override) => (
                  <div key={override.id}>
                    <span className="font-semibold text-[var(--text)]">{override.staffName}</span> —{" "}
                    {override.allowances?.annual ?? override.annualDaysAllowed} annual
                    {override.allowances?.sick !== undefined && `, ${override.allowances.sick} sick`} days/year
                    {override.offDays.length > 0 && `, off ${override.offDayNames.join(", ")}`}
                    {override.setByName && ` (set by ${override.setByName})`}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
