import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  adminAddAdminEmail,
  adminListAdminEmails,
  adminListOrders,
  adminRemoveAdminEmail,
  registerAdminPushToken,
  adminSaveMenuItem,
  adminUpdateOrderStatus,
  getAdminStatus,
} from "@/lib/admin.functions";
import { STATUS_LABEL, STATUS_ORDER, ZAR } from "@/lib/format";
import { MenuItemEditor, type EditableItem } from "@/components/MenuItemEditor";
import { SiteImagesEditor } from "@/components/SiteImagesEditor";
import { enableAdminPush } from "@/lib/push";
import { startAlarm, stopAlarm, unlockAudio } from "@/lib/order-alarm";

export const Route = createFileRoute("/_authenticated/admin")({
  head: () => ({
    meta: [
      { title: "Hotboxx Admin | Orders & Menu Management" },
      { name: "description", content: "Manage Hotboxx orders, menu prices, availability and store alerts." },
      { property: "og:title", content: "Hotboxx Admin | Orders & Menu Management" },
      { property: "og:description", content: "Manage Hotboxx orders, menu prices and availability." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Admin,
});

function Admin() {
  const qc = useQueryClient();
  const status = useServerFn(getAdminStatus);
  const listOrders = useServerFn(adminListOrders);
  const setStatus = useServerFn(adminUpdateOrderStatus);
  const saveItem = useServerFn(adminSaveMenuItem);
  const listAdmins = useServerFn(adminListAdminEmails);
  const addAdmin = useServerFn(adminAddAdminEmail);
  const removeAdmin = useServerFn(adminRemoveAdminEmail);
  const savePushToken = useServerFn(registerAdminPushToken);
  const [alertsBusy, setAlertsBusy] = useState(false);
  // Live order alerts: sound must be switched on with a tap, then rings until silenced.
  const [armed, setArmed] = useState(false);
  const [newOrders, setNewOrders] = useState<string[]>([]);
  const [live, setLive] = useState<"connecting" | "live" | "offline">("connecting");
  const knownOrderIds = useRef<Set<string> | null>(null);

  const turnOnAlerts = async () => {
    setAlertsBusy(true);
    try {
      const result = await enableAdminPush();
      if (result.status === "registered") {
        await savePushToken({ data: { token: result.token, label: navigator.userAgent.slice(0, 120) } });
        toast.success("Order alerts are on for this device");
      } else if (result.status === "open-in-new-tab") {
        toast.error("Open the site in its own browser tab, then turn alerts on");
      } else if (result.status === "denied") {
        toast.error("Notifications are blocked. Allow them for this site in your browser settings");
      } else if (result.status === "unsupported") {
        toast.error("This browser can't receive order alerts");
      } else {
        toast.error("Order alerts aren't set up yet");
      }
    } catch {
      toast.error("Could not turn on order alerts");
    } finally {
      setAlertsBusy(false);
    }
  };
  const [tab, setTab] = useState<"orders" | "menu" | "images" | "admins">("orders");
  const [newAdmin, setNewAdmin] = useState("");
  const [editing, setEditing] = useState<EditableItem | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const admin = useQuery({ queryKey: ["admin-status"], queryFn: () => status({}) });
  const orders = useQuery({
    queryKey: ["admin-orders"],
    queryFn: () => listOrders({}),
    enabled: admin.data?.isAdmin === true,
    // Realtime pushes new orders instantly; polling is the safety net if it drops.
    refetchInterval: live === "live" ? 30000 : 5000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  const menu = useQuery({
    queryKey: ["admin-menu"],
    enabled: admin.data?.isAdmin === true,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("menu_items")
        .select("id, name, price, available, category_id, description, categories(name)")
        .order("name");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  const cats = useQuery({
    queryKey: ["admin-categories"],
    enabled: admin.data?.isAdmin === true,
    queryFn: async () => {
      const { data, error } = await supabase.from("categories").select("id, name").order("sort_order");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const groups = (() => {
    const items = menu.data ?? [];
    const known = (cats.data ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      items: items.filter((i) => i.category_id === c.id),
    }));
    const orphan = items.filter((i) => !(cats.data ?? []).some((c) => c.id === i.category_id));
    return [
      ...known.filter((g) => g.items.length > 0),
      ...(orphan.length > 0 ? [{ id: "other", name: "Other", items: orphan }] : []),
    ];
  })();
  const admins = useQuery({
    queryKey: ["admin-emails"],
    queryFn: () => listAdmins({}),
    enabled: admin.data?.isAdmin === true,
  });

  // Instant updates: refetch the moment an order is inserted or changed.
  useEffect(() => {
    if (admin.data?.isAdmin !== true) return;
    const channel = supabase
      .channel("admin-orders")
      .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, () => {
        qc.invalidateQueries({ queryKey: ["admin-orders"] });
      })
      .subscribe((state) => {
        if (state === "SUBSCRIBED") {
          setLive("live");
          qc.invalidateQueries({ queryKey: ["admin-orders"] });
        } else setLive("offline");
      });
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [admin.data?.isAdmin, qc]);

  // Ring when an order shows up that this screen has not seen yet.
  useEffect(() => {
    const list = orders.data;
    if (!list) return;
    if (knownOrderIds.current === null) {
      knownOrderIds.current = new Set(list.map((o) => o.id));
      return;
    }
    const seen = knownOrderIds.current;
    const fresh = list.filter((o) => !seen.has(o.id));
    if (fresh.length === 0) return;
    fresh.forEach((o) => seen.add(o.id));
    setNewOrders((prev) => [...fresh.map((o) => o.order_number), ...prev]);
    startAlarm();
  }, [orders.data]);

  // Show the count in the browser tab so a background tab is noticeable.
  useEffect(() => {
    const base = "Hotboxx Admin";
    document.title = newOrders.length > 0 ? `(${newOrders.length}) NEW ORDER — ${base}` : base;
  }, [newOrders.length]);

  // Keep the screen awake while taking orders.
  useEffect(() => {
    if (!armed) return;
    type Lock = { release: () => Promise<void> };
    const wake = (navigator as unknown as { wakeLock?: { request: (t: "screen") => Promise<Lock> } })
      .wakeLock;
    if (!wake) return;
    let lock: Lock | null = null;
    const acquire = async () => {
      try {
        lock = await wake.request("screen");
      } catch {
        /* denied or unsupported — the alarm still works */
      }
    };
    void acquire();
    const onVisible = () => {
      if (document.visibilityState === "visible") void acquire();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release().catch(() => undefined);
    };
  }, [armed]);

  useEffect(() => () => stopAlarm(), []);

  const startTakingOrders = () => {
    if (unlockAudio()) {
      setArmed(true);
      toast.success("Sound is on. New orders will ring until you tap silence.");
    } else {
      toast.error("This browser can't play the order alarm");
    }
  };
  const silenceAlarm = () => {
    stopAlarm();
    setNewOrders([]);
  };

  if (admin.isLoading) return <p className="p-10 text-center text-muted-foreground">Loading…</p>;

  if (!admin.data?.isAdmin) {
    return (
      <div className="mx-auto max-w-md px-4 py-20 text-center">
        <h1 className="text-3xl">No admin access</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {admin.data?.email} is not on the admin list. Ask an existing admin to add you.
        </p>
        <button
          onClick={async () => {
            await supabase.auth.signOut();
            window.location.href = "/";
          }}
          className="mt-6 rounded-full border border-border px-6 py-2.5 text-sm font-bold"
        >
          Sign out
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-4xl">ADMIN <span className="flame-text">PANEL</span></h1>
        <div className="flex gap-2">
          <button
            onClick={turnOnAlerts}
            disabled={alertsBusy}
            className="rounded-full flame-bg px-4 py-2 text-xs font-bold text-primary-foreground disabled:opacity-60"
          >
            {alertsBusy ? "Turning on…" : "Turn on order alerts"}
          </button>
          <button
            onClick={async () => {
              await supabase.auth.signOut();
              window.location.href = "/";
            }}
            className="rounded-full border border-border px-4 py-2 text-xs font-bold"
          >
            Sign out
          </button>
        </div>
      </div>

      {!armed && (
        <div className="mt-5 rounded-2xl border border-accent bg-card p-4">
          <p className="text-sm font-bold">Sound is off on this device</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Tap once when you open for the day so new orders ring. Keep this screen open and plugged in.
          </p>
          <button
            onClick={startTakingOrders}
            className="mt-3 rounded-full flame-bg px-5 py-2.5 text-sm font-bold text-primary-foreground"
          >
            Start taking orders
          </button>
        </div>
      )}

      {newOrders.length > 0 && (
        <button
          onClick={silenceAlarm}
          className="mt-5 w-full animate-pulse rounded-2xl flame-bg px-4 py-4 text-left text-primary-foreground"
        >
          <span className="block font-display text-2xl">NEW ORDER {newOrders.join(", ")}</span>
          <span className="block text-xs font-bold uppercase tracking-wide">Tap to silence</span>
        </button>
      )}

      <p className="mt-3 text-xs text-muted-foreground">
        {live === "live"
          ? "● Live: new orders appear instantly"
          : live === "connecting"
            ? "○ Connecting…"
            : "○ Live link lost, checking every 5 seconds"}
      </p>

      <div className="mt-5 flex gap-2">
        {(["orders", "menu", "images", "admins"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`rounded-full px-4 py-2 text-xs font-bold capitalize ${
              tab === t ? "flame-bg text-primary-foreground" : "border border-border text-muted-foreground"
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === "orders" && (
        <div className="mt-6 space-y-3">
          {(orders.data ?? []).length === 0 && (
            <p className="text-sm text-muted-foreground">No orders yet.</p>
          )}
          {(orders.data ?? []).map((o) => (
            <div key={o.id} className="rounded-2xl border border-border bg-card p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-2xl">{o.order_number}</h2>
                  <p className="text-xs font-bold uppercase tracking-wide text-accent">{o.store}</p>
                  <p className="text-xs text-muted-foreground">
                    {new Date(o.created_at).toLocaleString("en-ZA")} • {o.customer_name} • {o.phone}
                  </p>
                </div>
                <select
                  value={o.status}
                  onChange={async (e) => {
                    try {
                      await setStatus({ data: { orderId: o.id, status: e.target.value as (typeof STATUS_ORDER)[number] } });
                      toast.success("Status updated");
                      qc.invalidateQueries({ queryKey: ["admin-orders"] });
                    } catch {
                      toast.error("Could not update status");
                    }
                  }}
                  className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
                >
                  {STATUS_ORDER.map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
              </div>
              <p className="mt-2 text-sm capitalize text-muted-foreground">
                {o.fulfillment}
                {o.address ? ` — ${o.address}` : ""}
                {o.note ? ` • Note: ${o.note}` : ""}
              </p>
              <ul className="mt-3 space-y-1 text-sm">
                {o.items.map((i, idx) => (
                  <li key={idx} className="flex justify-between">
                    <span className="text-muted-foreground">
                      {i.quantity}× {i.name}
                      {i.note ? ` (${i.note})` : ""}
                    </span>
                    <span>{ZAR(i.unit_price * i.quantity)}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-3 flex justify-between border-t border-border pt-2 font-display text-xl">
                <span>Total {o.delivery_fee ? `(incl. ${ZAR(o.delivery_fee)} delivery)` : ""}</span>
                <span className="text-accent">{ZAR(o.total)}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === "menu" && (
        <div className="mt-6 space-y-2">
          <button
            onClick={() =>
              setEditing({ name: "", description: "", price: 0, available: true, category_id: "" })
            }
            className="rounded-full flame-bg px-5 py-2.5 text-sm font-bold text-primary-foreground"
          >
            + New menu item
          </button>
          {editing && !editing.id && (
            <MenuItemEditor
              item={editing}
              categories={cats.data ?? []}
              onClose={() => setEditing(null)}
            />
          )}
          {groups.map((group) => (
            <section key={group.id} className="pt-4">
              <button
                onClick={() =>
                  setCollapsed((c) => ({ ...c, [group.id]: !c[group.id] }))
                }
                className="mb-2 flex w-full items-center justify-between rounded-2xl border border-accent/40 bg-accent/10 px-4 py-2.5 text-left"
              >
                <span className="font-display text-xl uppercase tracking-wide">{group.name}</span>
                <span className="text-xs font-bold text-muted-foreground">
                  {group.items.length} item{group.items.length === 1 ? "" : "s"} •{" "}
                  {collapsed[group.id] ? "Show" : "Hide"}
                </span>
              </button>
              {!collapsed[group.id] && (
                <div className="space-y-2">
          {group.items.map((item) => (
            <div key={item.id}>
            <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-border bg-card p-4">
              <div className="min-w-40 flex-1">
                <p className="font-semibold">{item.name}</p>
              </div>
              <input
                type="number"
                defaultValue={Number(item.price)}
                min={0}
                step="1"
                onBlur={async (e) => {
                  const price = Number(e.target.value);
                  if (Number.isNaN(price) || price === Number(item.price)) return;
                  try {
                    await saveItem({
                      data: {
                        id: item.id,
                        categoryId: item.category_id,
                        name: item.name,
                        description: item.description ?? "",
                        price,
                        available: item.available,
                      },
                    });
                    toast.success(`${item.name} price updated`);
                    qc.invalidateQueries({ queryKey: ["admin-menu"] });
                  } catch {
                    toast.error("Could not update price");
                  }
                }}
                className="w-28 rounded-xl border border-border bg-background px-3 py-2 text-sm"
              />
              <button
                onClick={async () => {
                  try {
                    await saveItem({
                      data: {
                        id: item.id,
                        categoryId: item.category_id,
                        name: item.name,
                        description: item.description ?? "",
                        price: Number(item.price),
                        available: !item.available,
                      },
                    });
                    qc.invalidateQueries({ queryKey: ["admin-menu"] });
                  } catch {
                    toast.error("Could not update item");
                  }
                }}
                className={`rounded-full px-4 py-2 text-xs font-bold ${
                  item.available ? "border border-border" : "flame-bg text-primary-foreground"
                }`}
              >
                {item.available ? "Available" : "Sold out"}
              </button>
              <button
                onClick={() =>
                  setEditing({
                    id: item.id,
                    name: item.name,
                    description: item.description ?? "",
                    price: Number(item.price),
                    available: item.available,
                    category_id: item.category_id,
                  })
                }
                className="rounded-full border border-accent px-4 py-2 text-xs font-bold text-accent"
              >
                Edit & photos
              </button>
            </div>
              {editing?.id === item.id && (
                <MenuItemEditor
                  item={editing}
                  categories={cats.data ?? []}
                  onClose={() => setEditing(null)}
                />
              )}
            </div>
          ))}
                </div>
              )}
            </section>
          ))}
        </div>
      )}

      {tab === "images" && <SiteImagesEditor />}

      {tab === "admins" && (
        <div className="mt-6 max-w-xl space-y-3">
          <div className="flex gap-2">
            <input
              value={newAdmin}
              onChange={(e) => setNewAdmin(e.target.value)}
              placeholder="new.admin@email.com"
              className="flex-1 rounded-xl border border-border bg-background px-3 py-2.5 text-sm"
            />
            <button
              onClick={async () => {
                try {
                  await addAdmin({ data: { email: newAdmin } });
                  setNewAdmin("");
                  toast.success("Admin added");
                  qc.invalidateQueries({ queryKey: ["admin-emails"] });
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Could not add admin");
                }
              }}
              className="rounded-full flame-bg px-5 py-2.5 text-sm font-bold text-primary-foreground"
            >
              Add
            </button>
          </div>
          {(admins.data ?? []).map((a) => (
            <div key={a.email} className="flex items-center justify-between rounded-2xl border border-border bg-card p-4 text-sm">
              <span>{a.email}</span>
              <button
                onClick={async () => {
                  try {
                    await removeAdmin({ data: { email: a.email } });
                    qc.invalidateQueries({ queryKey: ["admin-emails"] });
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : "Could not remove admin");
                  }
                }}
                className="text-xs font-bold text-muted-foreground hover:text-destructive"
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
