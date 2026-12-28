// Crave platform API: customer login (phone + WhatsApp OTP), table booking with floor map, event tickets,
// Crave points across all outlets, wallet with scan-to-pay QR, staff admin (door scan, billing, redeem, wallet),
// and owner / finance reports. One endpoint: POST { action, ...data } with optional Authorization: Bearer <session>.
// WhatsApp goes from Crave's number via Meta Cloud API once WA_TOKEN + WA_PHONE_ID secrets are set.
// Until then (and until Razorpay is connected) the platform runs in TEST MODE: OTP is shown on screen, payments are simulated.
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const out = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const fail = (error: string, s = 400) => out({ ok: false, error }, s);
const clean = (v: unknown, n = 80) => String(v ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, n);
const phoneOf = (v: unknown) => { const p = String(v ?? "").replace(/\D/g, "").slice(-10); return /^[6-9]\d{9}$/.test(p) ? p : null; };
const int = (v: unknown) => Math.floor(Number(v));
const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const fmt = (d: string) => new Date(d + "T00:00:00+05:30").toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
const ABC = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const rand = (n: number) => { const b = crypto.getRandomValues(new Uint8Array(n)); return Array.from(b, (x) => ABC[x % ABC.length]).join(""); };
const token = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (x) => x.toString(16).padStart(2, "0")).join("");
async function sha(s: string) { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return Array.from(new Uint8Array(h), (x) => x.toString(16).padStart(2, "0")).join(""); }

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const FN = Deno.env.get("SUPABASE_URL")! + "/functions/v1";
const WA_ON = () => !!(Deno.env.get("WA_TOKEN") && Deno.env.get("WA_PHONE_ID"));
// Login codes go on WhatsApp only once the crave_login_otp template is approved (needs Business Verification): set OTP_VIA_WA=1 then.
const OTP_WA = () => WA_ON() && Deno.env.get("OTP_VIA_WA") === "1";
const PAY_ON = () => !!(Deno.env.get("RAZORPAY_KEY_ID") && Deno.env.get("RAZORPAY_KEY_SECRET"));
const SLOTS = ["7 PM", "8 PM", "9 PM", "10 PM", "11 PM", "12 AM", "1 AM"];
// Per-guest table pricing on special nights (₹ per person, paid online). A table booked on these nights is held for the whole night.
const PER_HEAD: Record<string, number> = { "2026-12-31": 4999 };
const LIVE = () => Deno.env.get("CRAVE_LIVE") === "1"; // launch gate: no test OTPs, no simulated payments
// Simulated (free) payments only when TEST_PAY=1 is set on purpose. Otherwise a paid item is refused until Razorpay is connected:
// no QR / booking code is ever issued for money that was not actually received.
const testPayOk = () => !PAY_ON() && !LIVE() && Deno.env.get("TEST_PAY") === "1";
const POINTS_PER_100 = 5, MIN_REDEEM = 250;

// ---------- Razorpay ----------
// Flow: paid action -> payGate creates a Razorpay order and returns {pay} -> customer pays in Razorpay Checkout ->
// pay_verify (signature check) or the payment.captured webhook calls fulfil() -> the original action runs once, marked as paid.
// If it can no longer be fulfilled (e.g. sold out meanwhile) the payment is refunded in full automatically.
const TRUSTED = new WeakSet<object>();
const FEE_PCT = () => Math.max(0, Math.min(5, Number(Deno.env.get("CONV_FEE_PCT") ?? "0") || 0));
const rzpAuth = () => "Basic " + btoa(`${Deno.env.get("RAZORPAY_KEY_ID")}:${Deno.env.get("RAZORPAY_KEY_SECRET")}`);
async function hmacHex(key: string, msg: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg))), (x) => x.toString(16).padStart(2, "0")).join("");
}
const safeEq = (a: string, b: string) => a.length === b.length && [...a].reduce((x, c, i) => x | (c.charCodeAt(0) ^ b.charCodeAt(i)), 0) === 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function payGate(action: string, b: any, phone: string, amount: number, label: string): Promise<Response | null> {
  if (!(amount > 0) || TRUSTED.has(b)) return null;
  if (!PAY_ON()) return testPayOk() ? null : fail("Online payment is being switched on. Please try again shortly", 503);
  { const { data: ce } = await db.from("crave_customers").select("email").eq("phone", phone).maybeSingle();
    if (!ce?.email) return out({ ok: false, need_email: true, error: "Enter your email. Your ticket and receipt are sent there" }, 400); }
  const base = amount * 100, fee = Math.round(base * FEE_PCT() / 100), total = base + fee;
  const id = "PY-" + rand(10);
  const { action: _a, ...rest } = b;
  const r = await fetch("https://api.razorpay.com/v1/orders", { method: "POST", headers: { Authorization: rzpAuth(), "Content-Type": "application/json" },
    body: JSON.stringify({ amount: total, currency: "INR", receipt: id, notes: { action, phone, item: label.slice(0, 200) } }) }).catch(() => null);
  const o = r ? await r.json().catch(() => ({})) : {};
  if (!r || !r.ok || !o.id) { await alert("payment", `Razorpay order failed: ${String(o?.error?.description ?? r?.status ?? "unreachable").slice(0, 160)}`); return fail("Could not start the payment. Try again", 502); }
  const { error } = await db.from("crave_payments").insert({ id, action, phone, amount: base, fee, total, label, body: rest, status: "created", rzp_order_id: o.id });
  if (error) return fail("Could not start the payment. Try again", 500);
  const { data: c } = await db.from("crave_customers").select("name,email").eq("phone", phone).maybeSingle();
  return out({ ok: true, pay: { key: Deno.env.get("RAZORPAY_KEY_ID"), order_id: o.id, amount: total, fee, label, name: c?.name ?? "", email: c?.email ?? "", contact: "+91" + phone } });
}
// Asks Razorpay directly whether an order was paid, and completes it if so. Safe to run any number of times.
async function reconcile(p: any): Promise<string> {
  if (!PAY_ON() || p.status !== "created") return p.status;
  const r = await fetch(`https://api.razorpay.com/v1/orders/${p.rzp_order_id}/payments`, { headers: { Authorization: rzpAuth() } }).catch(() => null);
  const j = r ? await r.json().catch(() => ({})) : {};
  const items = (j.items ?? []) as any[];
  let pay = items.find((x) => x.status === "captured");
  if (!pay) { const au = items.find((x) => x.status === "authorized" && Number(x.amount) === Number(p.total));
    if (au) { const c = await fetch(`https://api.razorpay.com/v1/payments/${au.id}/capture`, { method: "POST", headers: { Authorization: rzpAuth(), "Content-Type": "application/json" }, body: JSON.stringify({ amount: au.amount, currency: "INR" }) }).catch(() => null);
      if (c?.ok) pay = au; } }
  if (!pay) return items.length ? "not_paid" : "no_payment";
  const res = await fulfil(p.rzp_order_id, pay.id);
  return res?.ok ? "fulfilled" : "failed";
}
async function fulfil(orderId: string, paymentId: string): Promise<any> {
  const { data: p } = await db.from("crave_payments").select("*").eq("rzp_order_id", orderId).maybeSingle();
  if (!p) return { ok: false, error: "Payment not found" };
  const { data: lock } = await db.from("crave_payments").update({ status: "processing", payment_id: paymentId, updated_at: new Date().toISOString() }).eq("id", p.id).eq("status", "created").select("id");
  if (!lock?.length) {
    for (let i = 0; i < 12; i++) {
      const { data: q } = await db.from("crave_payments").select("status,result").eq("id", p.id).single();
      if (q && q.status !== "processing") return q.result ?? { ok: q.status === "paid" };
      await sleep(500);
    }
    return { ok: false, error: "Payment received. We're confirming it now, check My Crave in a minute" };
  }
  const body = { ...p.body, _payment_id: paymentId }; TRUSTED.add(body);
  let res: any;
  try { res = await (await customer[p.action](body, p.phone)).json(); } catch (_e) { res = { ok: false, error: "Something went wrong" }; }
  if (res.ok) { await db.from("crave_payments").update({ status: "paid", result: res, updated_at: new Date().toISOString() }).eq("id", p.id);
    // payment receipt on WhatsApp (bookings, tickets, vouchers and memberships also get their own confirmation)
    await wa(p.phone, "crave_payment_received", [body(inr(p.total ?? p.amount), String(p.label ?? p.action).slice(0, 60), paymentId)]);
    return res; }
  const rf = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}/refund`, { method: "POST", headers: { Authorization: rzpAuth(), "Content-Type": "application/json" },
    body: JSON.stringify({ amount: p.total, notes: { reason: String(res.error ?? "").slice(0, 200) } }) }).catch(() => null);
  const refunded = !!rf?.ok;
  const r2 = { ok: false, refunded, error: `${res.error ?? "Could not complete"}. Your ₹${(p.total / 100).toLocaleString("en-IN")} ${refunded ? "has been refunded and reaches your account in 5–7 working days" : "will be refunded. Crave has been alerted"}` };
  await db.from("crave_payments").update({ status: refunded ? "refunded" : "refund_failed", result: r2, updated_at: new Date().toISOString() }).eq("id", p.id);
  await alert("payment", `Auto-refund ${refunded ? "done" : "FAILED, refund manually in Razorpay"} for ${p.id} (${p.action}, ₹${p.total / 100}): ${res.error}`);
  return r2;
}

// ---------- WhatsApp ----------
async function wa(phone: string, name: string, components: unknown[], tries = 2): Promise<{ status: string; response: any }> {
  if (!WA_ON()) return { status: "queued_not_connected", response: null };
  let r: Response;
  try { r = await fetch(`https://graph.facebook.com/v21.0/${Deno.env.get("WA_PHONE_ID")}/messages`, {
    method: "POST", headers: { Authorization: `Bearer ${Deno.env.get("WA_TOKEN")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: "91" + phone, type: "template",
      template: { name, language: { code: Deno.env.get("WA_LANG") ?? "en" }, components } }),
  }); } catch (_e) { if (tries > 1) return wa(phone, name, components, tries - 1); await alert("whatsapp", `WhatsApp unreachable while sending ${name}`); return { status: "failed", response: null }; }
  const body = await r.json().catch(() => ({}));
  if (!r.ok && r.status >= 500 && tries > 1) return wa(phone, name, components, tries - 1);
  if (!r.ok) await alert("whatsapp", `WhatsApp ${name} failed: ${String(body?.error?.message ?? r.status).slice(0, 160)}`);
  if (r.ok) { const txt = (components as any[]).flatMap((c: any) => (c.parameters ?? []).filter((x: any) => x.type === "text").map((x: any) => x.text)).join(" · "); const hv = (components as any[]).find((c: any) => c.type === "header")?.parameters?.[0]; await trackWa(body, phone, "template", name, txt || `[${name}]`, hv?.type ?? null, hv?.[hv?.type]?.link ?? null); }
  return { status: r.ok ? "sent" : "failed", response: body };
}
async function trackWa(body: any, phone: string, kind: string, template: string | null, text = "", mtype: string | null = null, murl: string | null = null, staffId: string | null = null) {
  const id = body?.messages?.[0]?.id; if (!id) return;
  try {
    await db.from("crave_wa_msgs").upsert({ wamid: id, phone, kind, template, status: "sent" });
    await db.from("crave_wa_chat").insert({ phone, dir: "out", body: text.slice(0, 2000), media_type: mtype, media_url: murl, wamid: id, staff_id: staffId });
    await db.from("crave_wa_inbox").upsert({ phone, last_at: new Date().toISOString() }, { onConflict: "phone" });
  } catch (_e) { /* tracking never blocks a send */ }
}
// Free-form message, only allowed inside the 24-hour window after the guest last messaged Crave.
async function waFree(phone: string, text: string, img: string, vid: string, staffId: string | null = null): Promise<{ status: string; response: any }> {
  if (!WA_ON()) return { status: "queued_not_connected", response: null };
  const msg: any = { messaging_product: "whatsapp", to: "91" + phone };
  if (vid) { msg.type = "video"; msg.video = { link: vid, caption: text }; }
  else if (img) { msg.type = "image"; msg.image = { link: img, caption: text }; }
  else { msg.type = "text"; msg.text = { body: text, preview_url: true }; }
  let r: Response;
  try { r = await fetch(`https://graph.facebook.com/v21.0/${Deno.env.get("WA_PHONE_ID")}/messages`, { method: "POST", headers: { Authorization: `Bearer ${Deno.env.get("WA_TOKEN")}`, "Content-Type": "application/json" }, body: JSON.stringify(msg) }); }
  catch (_e) { return { status: "failed", response: null }; }
  const body = await r.json().catch(() => ({}));
  if (r.ok) await trackWa(body, phone, "chat", null, text, vid ? "video" : img ? "image" : null, vid || img || null, staffId);
  return { status: r.ok ? "sent" : "failed", response: body };
}
// Copies a photo/video/voice note/document a guest sent into Crave's storage so staff can see it in the inbox.
async function saveWaMedia(id: string, mime: string): Promise<string | null> {
  try {
    const tok = Deno.env.get("WA_TOKEN")!;
    const meta = await (await fetch(`https://graph.facebook.com/v21.0/${id}`, { headers: { Authorization: `Bearer ${tok}` } })).json();
    if (!meta?.url || Number(meta.file_size ?? 0) > 16 * 1024 * 1024) return null;
    const r = await fetch(meta.url, { headers: { Authorization: `Bearer ${tok}` } }); if (!r.ok) return null;
    const bytes = new Uint8Array(await r.arrayBuffer());
    const type = String(meta.mime_type ?? mime ?? "application/octet-stream").split(";")[0];
    const ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "video/mp4": "mp4", "audio/ogg": "ogg", "audio/mpeg": "mp3", "application/pdf": "pdf" } as Record<string, string>)[type] ?? "bin";
    const path = `inbox/${today()}-${rand(10)}.${ext}`;
    const { error } = await db.storage.from("crave-media").upload(path, bytes, { contentType: type, upsert: false });
    if (error) return null;
    return Deno.env.get("SUPABASE_URL") + "/storage/v1/object/public/crave-media/" + path;
  } catch (_e) { return null; }
}
const WA_RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };
function waReason(code: number, title: string) {
  const m: Record<number, string> = {
    131049: "Meta held it back: this person got too many marketing messages recently. Try again after 24 hours.",
    131050: "This person turned off marketing messages from Crave.",
    131026: "Could not reach this number on WhatsApp (not on WhatsApp, old app, or blocked Crave).",
    131047: "Chat window closed: more than 24 hours since they last messaged Crave.",
    131053: "The photo or video could not be loaded.",
    130472: "Meta held it back for this person (experiment group). Try again later.",
    131048: "Meta limited sending: too many people blocked or reported recent messages.",
  };
  return m[code] ?? `${title || "Failed"} (${code})`;
}
async function alert(kind: string, message: string) {
  try {
    const since = new Date(Date.now() - 10 * 60e3).toISOString();
    const { count } = await db.from("crave_alerts").select("id", { count: "exact", head: true }).eq("kind", kind).eq("message", message).gte("created_at", since);
    if (count) return;
    await db.from("crave_alerts").insert({ kind, message });
    const to = Deno.env.get("OWNER_EMAIL");
    if (to && EMAIL_ON()) await sendEmail(to, `Crave alert: ${kind}`, "System alert", [message, "Open the admin panel → Alerts for details."]);
  } catch (_e) { /* never break a request because of an alert */ }
}
const ipOf = (req: Request) => (req.headers.get("cf-connecting-ip") ?? req.headers.get("x-real-ip") ?? (req.headers.get("x-forwarded-for") ?? "?").split(",")[0]).trim().slice(0, 64);
async function hmac(msg: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")! + ":crave-pow"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg))), (x) => x.toString(16).padStart(2, "0")).join("");
}
const POW_BITS = 16;
const zeroBits = (hex: string) => { let n = 0; for (const ch of hex) { const v = parseInt(ch, 16); if (v === 0) { n += 4; continue; } n += Math.clz32(v) - 28; break; } return n; };
async function expireInactive(phone: string) {
  const { data } = await db.from("crave_points").select("created_at").eq("phone", phone).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!data || Date.now() - new Date(data.created_at).getTime() < 365 * 864e5) return;
  const { data: bal } = await db.rpc("crave_points_balance", { p: phone });
  if ((bal ?? 0) > 0) await db.from("crave_points").insert({ phone, outlet: "crave", kind: "expire", points: -bal, bill_ref: "12 months inactive" });
}
const inr = (n: number) => "₹" + Number(n || 0).toLocaleString("en-IN");
const body = (...v: string[]) => ({ type: "body", parameters: v.map((text) => ({ type: "text", text })) });
const qrHeader = (o: any) => ({ type: "header", parameters: [{ type: "image", image: { link: `${FN}/crave-qr?c=${o.id}&s=${o.secret}` } }] });
async function confirmOrder(o: any) {
  // crave_table_booked (Utility, image header): Hi {{1}}, your table at The Crave Restobar is booked for {{2}} at {{3}}. Table: {{4}}, guests: {{5}}. Booking ID: {{6}}. Please show the QR above at the entrance.
  // OLD crave_table_booked: Hi {{1}}, welcome to Crave! Your table is booked for {{2}} at {{3}}. Table no: {{4}} ({{5}} guests). Booking code: {{6}}. Show this QR at the entrance.
  // crave_ticket_confirmed (Utility, image header): ... Ticket ID: {{5}} ...
  // OLD crave_ticket_confirmed: Hi {{1}}, your {{2}} for {{3}} on {{4}} are confirmed. Ticket code: {{5}}. Show this QR at the entrance. See you on the dance floor!
  const to = phoneOf(o.details?.wa_to) ?? o.phone;
  if (o.kind !== "booking" && Number(o.qty) > 1) return await confirmGroup(o, to);
  const res = o.kind === "booking"
    ? await wa(to, "crave_table_booked", [qrHeader(o), body(o.name, fmt(o.event_date), o.slot, o.table_no, String(o.qty), o.id)])
    : await wa(to, "crave_ticket_confirmed", [qrHeader(o), body(o.name, `${o.qty} ${o.qty > 1 ? "passes" : "pass"}`, o.event, fmt(o.event_date), o.id)]);
  await db.from("crave_orders").update({ wa_status: res.status, wa_response: res.response }).eq("id", o.id);
  await emailOrder(o).catch(() => null);
  return res.status;
}

// Group tickets: every guest gets their own QR + code; each admits exactly one person, once.
async function makePasses(o: any) {
  const { data: have } = await db.from("crave_passes").select("*").eq("order_id", o.id).order("n");
  if ((have ?? []).length >= o.qty) return have!;
  const rows = []; for (let n = (have ?? []).length + 1; n <= o.qty; n++) rows.push({ id: "PS-" + rand(8), order_id: o.id, n, secret: rand(10) });
  await db.from("crave_passes").insert(rows);
  const { data } = await db.from("crave_passes").select("*").eq("order_id", o.id).order("n");
  return data ?? [];
}
async function confirmGroup(o: any, to: string) {
  const passes = await makePasses(o);
  const st: string[] = [];
  for (const p of passes) {
    if (p.wa_status === "sent" || p.wa_status === "delivered" || p.wa_status === "read") { st.push(p.wa_status); continue; }
    const r = await wa(to, "crave_ticket_confirmed", [qrHeader(p), body(o.name, `Guest ${p.n} of ${o.qty} pass (1 person)`, o.event, fmt(o.event_date), p.id)]);
    await db.from("crave_passes").update({ wa_status: r.status }).eq("id", p.id); st.push(r.status);
  }
  const all = st.every((x) => x !== "failed") ? "sent" : st.some((x) => x !== "failed") ? "partial" : "failed";
  await db.from("crave_orders").update({ wa_status: all }).eq("id", o.id);
  await emailOrder(o, passes).catch(() => null);
  return all;
}

// ---------- email (Resend) ----------
const EMAIL_ON = () => !!(Deno.env.get("RESEND_API_KEY") && Deno.env.get("EMAIL_FROM"));
const emailOk = (e: unknown) => typeof e === "string" && /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(e.trim()) ? e.trim().toLowerCase() : null;
const he = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
async function sendEmail(to: string, subject: string, title: string, lines: string[], code?: string, secret?: string, passes?: any[]) {
  if (!EMAIL_ON()) return "not_configured";
  const qr = passes?.length ? passes.map((p) => `<div style="border-top:1px solid #2e271d;margin-top:18px;padding-top:14px;text-align:center"><p style="margin:0;color:#c9a65e;letter-spacing:2px;font-size:12px">GUEST ${p.n} OF ${passes.length} · ADMITS 1</p><img src="${FN}/crave-qr?c=${p.id}&s=${p.secret}" width="200" height="200" alt="QR ${he(p.id)}" style="display:block;margin:10px auto;background:#fff;padding:8px"><p style="font-family:Georgia,serif;font-size:20px;letter-spacing:3px;color:#ecd39b;margin:0">${he(p.id)}</p></div>`).join("")
    : code ? `<img src="${FN}/crave-qr?c=${code}${secret ? "&s=" + secret : ""}" width="220" height="220" alt="QR code ${he(code)}" style="display:block;margin:18px auto;background:#fff;padding:8px">` : "";
  if (passes?.length) code = undefined;
  const html = `<div style="background:#000;padding:30px 16px;font-family:Arial,sans-serif"><div style="max-width:480px;margin:0 auto;background:#0b0907;border:1px solid #2e271d;padding:28px;color:#f1ebe0">
<p style="margin:0;color:#c9a65e;letter-spacing:3px;font-size:12px">THE CRAVE RESTOBAR</p><h1 style="font-family:Georgia,serif;font-weight:400;color:#ecd39b;margin:10px 0 14px;font-size:26px">${he(title)}</h1>
${lines.map((l) => `<p style="margin:6px 0;font-size:15px;line-height:1.5">${he(l)}</p>`).join("")}${qr}${code ? `<p style="text-align:center;font-family:Georgia,serif;font-size:22px;letter-spacing:3px;color:#ecd39b;margin:0">${he(code)}</p>` : ""}
<p style="margin:22px 0 0;font-size:12px;color:#857a68">Opp. Radisson Blu, Sagar Nagar, Visakhapatnam · Reservations 96769 66574</p></div></div>`;
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: Deno.env.get("EMAIL_FROM"), to: [to], subject, html }) });
  return r.ok ? "sent" : "failed";
}
async function customerEmail(phone: string) { const { data } = await db.from("crave_customers").select("email").eq("phone", phone).maybeSingle(); return data?.email as string | null; }
async function emailOrder(o: any, passes?: any[]) {
  const to = await customerEmail(o.phone); if (!to) return null;
  const st = o.kind === "booking"
    ? await sendEmail(to, `Table ${o.table_no} booked · ${fmt(o.event_date)}`, `Table ${o.table_no} is yours`, [`Hi ${o.name}, welcome to Crave!`, `${fmt(o.event_date)} at ${o.slot} · ${o.qty} guests`, `Booking code: ${o.id}`, "Show this QR at the entrance."], o.id, o.secret)
    : passes?.length
    ? await sendEmail(to, `Your ${o.qty} passes · ${o.event}`, o.event, [`Hi ${o.name}, your ${o.qty} passes are confirmed.`, `${fmt(o.event_date)} · ${o.slot ?? ""}`, `Booking: ${o.id}`, "Each guest has their own QR below. Every QR lets in one person, one time. Forward each guest their own pass."], undefined, undefined, passes)
    : await sendEmail(to, `Your tickets · ${o.event}`, o.event, [`Hi ${o.name}, your ${o.qty} ${o.qty > 1 ? "passes are" : "pass is"} confirmed.`, `${fmt(o.event_date)} · ${o.slot ?? ""}`, `Ticket code: ${o.id}`, "Show this QR at the entrance. See you on the dance floor!"], o.id, o.secret);
  await db.from("crave_orders").update({ email_status: st }).eq("id", o.id);
  return st;
}
async function activeTier(phone: string) {
  const { data } = await db.from("crave_memberships").select("id,tier,ends,crave_tiers(name,points_per_100,cover_free)").eq("phone", phone).gte("ends", today()).order("ends", { ascending: false });
  if (!data?.length) return null;
  return (data as any[]).sort((a, b) => b.crave_tiers.points_per_100 - a.crave_tiers.points_per_100)[0];
}
const addDays = (d: string, n: number) => new Date(new Date(d + "T00:00:00Z").getTime() + n * 864e5).toISOString().slice(0, 10);

// ---------- sessions ----------
async function session(req: Request) {
  const t = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!/^[0-9a-f]{48}$/.test(t)) return null;
  const { data } = await db.from("crave_sessions").select("*").eq("token", t).gt("expires_at", new Date().toISOString()).maybeSingle();
  if (!data) return null;
  if (data.kind === "staff") {
    const { data: s } = await db.from("crave_staff").select("id,name,outlet,role,active").eq("id", data.staff_id).maybeSingle();
    if (!s?.active) return null;
    return { kind: "staff", staff: s };
  }
  return { kind: "customer", phone: data.phone as string };
}
async function tooMany(key: string, max: number, mins: number) {
  const since = new Date(Date.now() - mins * 60e3).toISOString();
  const { count } = await db.from("crave_login_fails").select("id", { count: "exact", head: true }).eq("key", key).gte("at", since);
  return (count ?? 0) >= max;
}

async function balances(phone: string) {
  const [{ data: p }, { data: w }] = await Promise.all([
    db.rpc("crave_points_balance", { p: phone }), db.rpc("crave_wallet_balance", { p: phone })]);
  return { points: p ?? 0, wallet: w ?? 0 };
}
async function ensureCustomer(phone: string, name?: string) {
  const { data } = await db.from("crave_customers").select("phone,name").eq("phone", phone).maybeSingle();
  if (!data) await db.from("crave_customers").insert({ phone, name: name || null });
  else if (name && !data.name) await db.from("crave_customers").update({ name }).eq("phone", phone);
}

// ---------- handlers ----------
const pub: Record<string, (b: any, req: Request) => Promise<Response>> = {
  async config() {
    return out({ ok: true, live: LIVE(), pow_bits: POW_BITS, test_mode: !WA_ON() || !PAY_ON(), whatsapp: WA_ON(), payments: PAY_ON(), fee_pct: FEE_PCT(), email: EMAIL_ON(), reviews: !!Deno.env.get("GOOGLE_PLACES_KEY"), slots: SLOTS, points_per_100: POINTS_PER_100, min_redeem: MIN_REDEEM });
  },
  async events() {
    const { data: ev } = await db.from("crave_events").select("*").eq("active", true).gte("event_date", today()).order("event_date");
    const { data: sold } = await db.from("crave_orders").select("event_ref:details->>event_id,qty").eq("kind", "pass").neq("status", "cancelled");
    const s: Record<string, number> = {}; (sold ?? []).forEach((r: any) => s[r.event_ref] = (s[r.event_ref] ?? 0) + r.qty);
    return out({ ok: true, events: (ev ?? []).map((e: any) => ({ ...e, left: Math.max(0, e.capacity - (s[e.id] ?? 0)) })) });
  },
  async tables(b) {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : today();
    const slot = SLOTS.includes(b.slot) ? b.slot : SLOTS[2];
    await db.rpc("crave_release_noshows");
    const [{ data: t }, { data: taken }] = await Promise.all([
      db.from("crave_tables").select("no,area,seats,x,y,min_spend").order("y").order("x"),
      PER_HEAD[date]
        ? db.from("crave_orders").select("table_no").eq("kind", "booking").eq("event_date", date).not("status", "in", "(cancelled,no_show)")
        : db.from("crave_orders").select("table_no").eq("kind", "booking").eq("event_date", date).eq("slot", slot).not("status", "in", "(cancelled,no_show)")]);
    const tk = new Set((taken ?? []).map((r: any) => r.table_no));
    return out({ ok: true, date, slot, per_head: PER_HEAD[date] ?? 0, tables: (t ?? []).map((x: any) => ({ ...x, taken: tk.has(x.no) })) });
  },
  async otp_challenge() {
    const c = Date.now().toString(36) + "." + rand(10);
    return out({ ok: true, c, sig: await hmac(c), bits: POW_BITS });
  },
  async otp_send(b, req) {
    const phone = phoneOf(b.phone); if (!phone) return fail("Enter a valid 10-digit mobile number");
    if (b.website) return out({ ok: true, sent: true }); // honeypot field: bots fill it, people never see it
    // 1. proof of work: the browser solves a small puzzle (about a second), which makes mass OTP requests expensive for bots
    const c = clean(b.c, 40), nonce = clean(b.nonce, 20);
    const ts = parseInt(c.split(".")[0], 36);
    if (!c || !ts || Date.now() - ts > 5 * 60e3 || b.sig !== await hmac(c) || zeroBits(await sha(c + ":" + nonce)) < POW_BITS) return fail("Security check failed. Refresh the page and try again", 400);
    const { error: used } = await db.from("crave_otp_pow").insert({ c });
    if (used) return fail("Security check expired. Try again", 400);
    const ip = ipOf(req), now = Date.now();
    const cnt = async (col: string, val: string, mins: number) => { const { count } = await db.from("crave_otps").select("id", { count: "exact", head: true }).eq(col, val).gte("created_at", new Date(now - mins * 60e3).toISOString()); return count ?? 0; };
    // 2. per number, per device/network, and site-wide limits
    if (await cnt("phone", phone, 10) >= 3) return fail("Too many OTP requests. Try again in 10 minutes", 429);
    if (await cnt("phone", phone, 1440) >= 8) return fail("Too many OTP requests for this number today. Try tomorrow or call 96769 66574", 429);
    if (await cnt("ip", ip, 60) >= 12) { await alert("otp_abuse", `Many OTP requests from one network (${ip})`); return fail("Too many OTP requests from this network. Try again later", 429); }
    if (await cnt("ip", ip, 1440) >= 40) return fail("Too many OTP requests from this network today", 429);
    const { count: hour } = await db.from("crave_otps").select("id", { count: "exact", head: true }).gte("created_at", new Date(now - 3600e3).toISOString());
    if ((hour ?? 0) >= 400) { await alert("otp_abuse", "Site-wide OTP limit hit (400 in an hour). Logins paused for a few minutes; possible bot attack"); return fail("Logins are busy right now. Please try again in a few minutes", 429); }
    // The OTP goes by email. If this number already has an email on file, it always goes there, so nobody can take over someone else's account by typing their number.
    const onFile = await customerEmail(phone);
    const sendTo = onFile ?? emailOk(b.email);
    if (!sendTo) return fail("Enter your email. Your login code is sent there");
    if (!EMAIL_ON() && LIVE()) return fail("Login is being switched on. Please try again shortly", 503);
    const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
    await db.from("crave_otps").insert({ phone, ip, code_hash: await sha("otp:" + phone + ":" + code), expires_at: new Date(now + 10 * 60e3).toISOString() });
    // crave_login_otp (Authentication category, copy-code button): {{1}} is your Crave login code.
    const st = EMAIL_ON() ? await sendEmail(sendTo, `${code} is your Crave login code`, "Your login code", ["Use this code to log in to The Crave Restobar. It works for 10 minutes.", `Code: ${code}`, "If you didn't ask for this, you can ignore this email."]) : "not_configured";
    if (EMAIL_ON() && st !== "sent") return fail("Could not send the code to your email. Check the address, or call 96769 66574", 502);
    const masked = sendTo.replace(/^(.)(.*)(.@.*)$/, (_m, a, mid, z) => a + "*".repeat(Math.min(6, mid.length)) + z);
    return out({ ok: true, sent: st === "sent", email: masked, on_file: !!onFile, ...(!EMAIL_ON() && !LIVE() ? { test_otp: code } : {}) });
  },
  async otp_verify(b) {
    const phone = phoneOf(b.phone); if (!phone) return fail("Enter a valid mobile number");
    const { data: o } = await db.from("crave_otps").select("*").eq("phone", phone).eq("used", false).gt("expires_at", new Date().toISOString()).order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (!o) return fail("OTP expired. Request a new one");
    if (o.attempts >= 5) return fail("Too many wrong tries. Request a new OTP", 429);
    if (o.code_hash !== await sha("otp:" + phone + ":" + clean(b.code, 6))) {
      await db.from("crave_otps").update({ attempts: o.attempts + 1 }).eq("id", o.id); return fail("Wrong OTP");
    }
    await db.from("crave_otps").update({ used: true }).eq("id", o.id);
    await ensureCustomer(phone, clean(b.name, 40));
    if (b.wa_optin) await db.from("crave_customers").update({ wa_optin: true }).eq("phone", phone);
    { const e = emailOk(b.email); if (e) await db.from("crave_customers").update({ email: e }).eq("phone", phone); }
    const t = token();
    await db.from("crave_sessions").insert({ token: t, kind: "customer", phone, expires_at: new Date(Date.now() + 30 * 864e5).toISOString() });
    const { data: c } = await db.from("crave_customers").select("name").eq("phone", phone).single();
    return out({ ok: true, token: t, phone, name: c?.name ?? "" });
  },
  async staff_login(b, req) {
    const ip = ipOf(req);
    if (await tooMany("staff:" + ip, 8, 15)) { await alert("staff_pin", `Repeated wrong staff PINs from ${ip}`); return fail("Too many wrong PINs. Wait 15 minutes", 429); }
    const pin = clean(b.pin, 8);
    const { data: s } = await db.from("crave_staff").select("id,name,outlet,role,active").eq("pin_hash", await sha("crave-staff:" + pin)).maybeSingle();
    if (!s?.active) { await db.from("crave_login_fails").insert({ key: "staff:" + ip }); return fail("Wrong PIN", 401); }
    const t = token();
    await db.from("crave_sessions").insert({ token: t, kind: "staff", staff_id: s.id, expires_at: new Date(Date.now() + 14 * 3600e3).toISOString() });
    const { data: outlet } = await db.from("crave_outlets").select("name").eq("id", s.outlet).single();
    return out({ ok: true, token: t, staff: { ...s, outlet_name: outlet?.name } });
  },
  async catalog() {
    const [{ data: tiers }, { data: vt }, { data: offers }, { data: outlets }] = await Promise.all([
      db.from("crave_tiers").select("*").order("sort"), db.from("crave_voucher_types").select("*").eq("active", true).order("sort"),
      db.from("crave_offers").select("*").eq("active", true).order("sort"), db.from("crave_outlets").select("*")]);
    const on: Record<string, string> = {}; (outlets ?? []).forEach((o: any) => on[o.id] = o.name);
    return out({ ok: true, tiers, voucher_types: vt, offers: (offers ?? []).map((o: any) => ({ ...o, outlet_name: on[o.outlet] })), outlets });
  },
  async menu(b) {
    const { data: t } = await db.from("crave_tables").select("no,area,qr_secret").eq("no", clean(b.t, 4).toUpperCase()).maybeSingle();
    if (!t || t.qr_secret !== clean(b.k, 16)) return fail("Scan the QR on your table to order", 403);
    const { data: items } = await db.from("crave_menu").select("id,section,name,description,price,veg").eq("available", true).order("sort");
    return out({ ok: true, table: t.no, area: t.area, items });
  },
  async table_order(b) {
    const { data: t } = await db.from("crave_tables").select("no,qr_secret").eq("no", clean(b.t, 4).toUpperCase()).maybeSingle();
    if (!t || t.qr_secret !== clean(b.k, 16)) return fail("Scan the QR on your table to order", 403);
    const since = new Date(Date.now() - 10 * 60e3).toISOString();
    const { count } = await db.from("crave_table_orders").select("id", { count: "exact", head: true }).eq("table_no", t.no).gte("created_at", since);
    if ((count ?? 0) >= 6) return fail("Lots of orders from this table just now. Please call your server", 429);
    const want = Array.isArray(b.items) ? b.items.slice(0, 40) : [];
    const ids = want.map((x: any) => clean(x?.id, 30));
    const { data: menu } = await db.from("crave_menu").select("id,name,price").in("id", ids.length ? ids : ["-"]).eq("available", true);
    const items = want.map((x: any) => { const m = (menu ?? []).find((y: any) => y.id === clean(x?.id, 30)); const q = int(x?.qty); return m && q >= 1 && q <= 20 ? { id: m.id, name: m.name, price: m.price, qty: q } : null; }).filter(Boolean) as any[];
    if (!items.length) return fail("Add something from the menu first");
    const name = clean(b.name, 40); if (!name) return fail("Enter your name");
    const phone = b.phone ? phoneOf(b.phone) : null; if (b.phone && !phone) return fail("Enter a valid mobile number, or leave it empty");
    const o = { id: "OR-" + rand(5), table_no: t.no, name, phone, items, total: items.reduce((a, i) => a + i.price * i.qty, 0), note: clean(b.note, 140) || null };
    const { error } = await db.from("crave_table_orders").insert(o);
    if (error) return fail("Could not send the order. Please call your server", 500);
    return out({ ok: true, order: o });
  },
  async table_order_status(b) {
    const { data } = await db.from("crave_table_orders").select("id,status,table_no,total,items,created_at").eq("id", clean(b.id, 10).toUpperCase()).eq("table_no", clean(b.t, 4).toUpperCase()).maybeSingle();
    return data ? out({ ok: true, order: data }) : fail("Order not found", 404);
  },
  async reviews() {
    const key = Deno.env.get("GOOGLE_PLACES_KEY");
    const maps = "https://www.google.com/maps/search/?api=1&query=The+Crave+Restobar+Sagar+Nagar+Visakhapatnam";
    if (!key) return out({ ok: true, configured: false, maps });
    const { data: c } = await db.from("crave_cache").select("*").eq("key", "reviews").maybeSingle();
    if (c && Date.now() - new Date(c.updated_at).getTime() < 6 * 3600e3) return out({ ok: true, configured: true, ...c.value });
    let placeId = Deno.env.get("GOOGLE_PLACE_ID");
    if (!placeId) {
      const r = await fetch("https://places.googleapis.com/v1/places:searchText", { method: "POST", headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": "places.id" },
        body: JSON.stringify({ textQuery: "The Crave Restobar, Sagar Nagar, Visakhapatnam" }) });
      placeId = (await r.json().catch(() => ({})))?.places?.[0]?.id;
      if (!placeId) return out({ ok: true, configured: true, error: "Place not found", maps });
    }
    const r = await fetch(`https://places.googleapis.com/v1/places/${placeId}`, { headers: { "X-Goog-Api-Key": key, "X-Goog-FieldMask": "rating,userRatingCount,reviews,googleMapsUri" } });
    const p = await r.json().catch(() => ({}));
    if (!r.ok) return out({ ok: true, configured: true, error: "Google did not answer", maps });
    const value = { rating: p.rating ?? null, count: p.userRatingCount ?? 0, maps: p.googleMapsUri ?? maps,
      write: `https://search.google.com/local/writereview?placeid=${placeId}`,
      reviews: (p.reviews ?? []).map((x: any) => ({ author: x.authorAttribution?.displayName, photo: x.authorAttribution?.photoUri, rating: x.rating, text: x.text?.text ?? x.originalText?.text ?? "", when: x.relativePublishTimeDescription })) };
    await db.from("crave_cache").upsert({ key: "reviews", value, updated_at: new Date().toISOString() });
    return out({ ok: true, configured: true, ...value });
  },
};

const customer: Record<string, (b: any, phone: string) => Promise<Response>> = {
  async me(_b, phone) {
    { const { data: ps } = await db.from("crave_payments").select("*").eq("phone", phone).eq("status", "created").gte("created_at", new Date(Date.now() - 3 * 864e5).toISOString()).limit(5);
      for (const p of ps ?? []) await reconcile(p).catch(() => null); }
    await expireInactive(phone);
    const [{ data: c }, bal, { data: orders }, { data: pts }, { data: wal }] = await Promise.all([
      db.from("crave_customers").select("*").eq("phone", phone).single(),
      balances(phone),
      db.from("crave_orders").select("id,kind,event,event_date,slot,qty,total,table_no,status,secret,checked_in_at,wa_status,created_at").eq("phone", phone).order("created_at", { ascending: false }).limit(30),
      db.from("crave_points").select("kind,points,bill_amount,outlet,created_at").eq("phone", phone).order("created_at", { ascending: false }).limit(30),
      db.from("crave_wallet").select("kind,amount,method,note,outlet,created_at").eq("phone", phone).order("created_at", { ascending: false }).limit(30)]);
    const [{ data: vouchers }, { data: claims }, tier] = await Promise.all([
      db.from("crave_vouchers").select("id,secret,kind,value,remaining,valid_until,status,is_gift,owner_name,gift_message,buyer_phone,type_id,crave_voucher_types(title,note)").eq("owner_phone", phone).order("created_at", { ascending: false }).limit(30),
      db.from("crave_offer_claims").select("id,secret,valid_until,redeemed_at,crave_offers(title,detail,terms,outlet)").eq("phone", phone).order("created_at", { ascending: false }).limit(30),
      db.from("crave_memberships").select("id,secret,tier,ends,crave_tiers(name,points_per_100,cover_free,perks)").eq("phone", phone).gte("ends", today()).order("ends", { ascending: false }).limit(1).maybeSingle()]);
    { const ids = (orders ?? []).filter((o: any) => o.kind !== "booking" && o.qty > 1).map((o: any) => o.id);
      if (ids.length) { const { data: pz } = await db.from("crave_passes").select("id,order_id,n,secret,checked_in_at").in("order_id", ids).order("n");
        for (const o of orders as any[]) o.passes = (pz ?? []).filter((p: any) => p.order_id === o.id); } }
    return out({ ok: true, customer: c, ...bal, can_redeem: bal.points >= MIN_REDEEM, orders, points_history: pts, wallet_history: wal, vouchers, offer_claims: claims, membership: tier.data ?? null });
  },
  async book(b, phone) {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : null;
    if (!date || date < today()) return fail("Pick a valid date");
    if (!SLOTS.includes(b.slot)) return fail("Pick a time");
    const guests = int(b.guests); if (!(guests >= 1 && guests <= 20)) return fail("Guests must be 1–20");
    const { data: t } = await db.from("crave_tables").select("*").eq("no", clean(b.table_no, 4)).maybeSingle();
    if (!t) return fail("Pick a table on the floor map");
    if (guests > t.seats) return fail(`Table ${t.no} seats ${t.seats}. Pick a bigger table`);
    const name = clean(b.name, 40); if (!name) return fail("Enter your name");
    await db.rpc("crave_release_noshows");
    const ph = PER_HEAD[date] ?? 0;
    if (ph) {
      const { data: busy } = await db.from("crave_orders").select("id").eq("kind", "booking").eq("event_date", date).eq("table_no", t.no).not("status", "in", "(cancelled,no_show)").limit(1);
      if (busy?.length) return fail(`Table ${t.no} is already booked for that night. Pick another`, 409);
    }
    const { data: mine } = await db.from("crave_orders").select("event_date").eq("phone", phone).eq("kind", "booking").eq("status", "confirmed").gte("event_date", today());
    if ((mine ?? []).filter((r: any) => r.event_date === date).length >= 2) return fail("You already have 2 tables booked that night. Call 96769 66574 for bigger groups");
    if ((mine ?? []).length >= 4) return fail("You have 4 upcoming bookings already. Cancel one in My Crave first");
    const em = emailOk(b.email); if (!em) return fail("Enter your email. Your ticket and receipt are sent there too");
    await ensureCustomer(phone, name); await db.from("crave_customers").update({ email: em }).eq("phone", phone);
    const gate = ph ? await payGate("book", b, phone, ph * guests, `Table ${t.no} · ${guests} × NYE Inside VIP ₹${ph} (${fmt(date)})`) : null; if (gate) return gate;
    await ensureCustomer(phone, name);
    if (b.email) { const e = emailOk(b.email); if (e) await db.from("crave_customers").update({ email: e }).eq("phone", phone); }
    const o = { id: "TB-" + rand(6), secret: rand(8), kind: "booking", name, phone, event: ph ? `NYE Inside VIP · ${t.area}` : `${t.area} table`, event_date: date, slot: b.slot,
      qty: guests, total: ph * guests, table_no: t.no, paid: !!ph, status: "confirmed",
      details: { min_spend: t.min_spend, area: t.area, ...(phoneOf(b.wa_phone) && phoneOf(b.wa_phone) !== phone ? { wa_to: phoneOf(b.wa_phone) } : {}), ...(ph ? { per_head: ph, payment: TRUSTED.has(b) ? b._payment_id : "test_mode" } : {}) } };
    const { error } = await db.from("crave_orders").insert(o);
    if (error) return fail(error.code === "23505" ? `Table ${t.no} was just booked for ${b.slot}. Pick another` : "Could not book. Try again", error.code === "23505" ? 409 : 500);
    const whatsapp = await confirmOrder(o);
    return out({ ok: true, order: o, whatsapp, qr: `${FN}/crave-qr?c=${o.id}&s=${o.secret}` });
  },
  async tickets(b, phone) {
    const { data: e } = await db.from("crave_events").select("*").eq("id", clean(b.event_id, 40)).eq("active", true).maybeSingle();
    if (!e || e.event_date < today()) return fail("Event not available");
    const qty = int(b.qty); if (!(qty >= 1 && qty <= 10)) return fail("1–10 tickets per order");
    const { data: sold } = await db.from("crave_orders").select("qty").eq("kind", "pass").neq("status", "cancelled").eq("details->>event_id", e.id);
    const left = e.capacity - (sold ?? []).reduce((a: number, r: any) => a + r.qty, 0);
    if (qty > left) return fail(left ? `Only ${left} left` : "Sold out");
    const name = clean(b.name, 40); if (!name) return fail("Enter your name");
    const em = emailOk(b.email); if (!em) return fail("Enter your email. Your tickets and receipt are sent there too");
    await ensureCustomer(phone, name); await db.from("crave_customers").update({ email: em }).eq("phone", phone);
    const gate = await payGate("tickets", b, phone, e.price * qty, `${qty} × ${e.title} (${fmt(e.event_date)})`); if (gate) return gate;
    await ensureCustomer(phone, name);
    if (b.email) { const e = emailOk(b.email); if (!e) return fail("Enter a valid email, or leave it empty"); await db.from("crave_customers").update({ email: e }).eq("phone", phone); }
    const o = { id: "PS-" + rand(6), secret: rand(8), kind: "pass", name, phone, event: e.title, event_date: e.event_date, slot: e.starts,
      qty, total: e.price * qty, paid: true, status: "confirmed", details: { event_id: e.id, unit_price: e.price, ...(phoneOf(b.wa_phone) && phoneOf(b.wa_phone) !== phone ? { wa_to: phoneOf(b.wa_phone) } : {}), payment: e.price ? (TRUSTED.has(b) ? b._payment_id : "test_mode") : "free" } };
    const { error } = await db.from("crave_orders").insert(o);
    if (error) { const m = String(error.message ?? ""); if (m.includes("SOLD_OUT")) { const n = parseInt(m.replace(/\D+/g, " ").trim()) || 0; return fail(n ? `Only ${n} left` : "Sold out", 409); } return fail("Could not issue tickets. Try again", 500); }
    const whatsapp = await confirmOrder(o);
    return out({ ok: true, order: o, whatsapp, qr: `${FN}/crave-qr?c=${o.id}&s=${o.secret}` });
  },
  async wallet_qr(_b, phone) {
    const t = "W" + rand(15);
    await db.from("crave_wallet_qr").insert({ token: t, phone, expires_at: new Date(Date.now() + 5 * 60e3).toISOString() });
    return out({ ok: true, token: t, payload: "CRAVEPAY|" + t, expires_in: 300, ...(await balances(phone)) });
  },
  async wallet_topup(b, phone) {
    const amt = int(b.amount); if (!(amt >= 100 && amt <= 50000)) return fail("Add ₹100 to ₹50,000");
    const gate = await payGate("wallet_topup", b, phone, amt, `Crave wallet top-up ₹${amt}`); if (gate) return gate;
    const paid = TRUSTED.has(b);
    await db.from("crave_wallet").insert({ phone, outlet: "crave", kind: "topup", amount: amt, method: paid ? "razorpay" : "test_mode", note: paid ? `Website top-up · ${b._payment_id}` : "Website top-up (test mode)" });
    return out({ ok: true, ...(await balances(phone)) });
  },
  async profile(b, phone) {
    const upd: Record<string, unknown> = {};
    if ("email" in b) { const e = b.email ? emailOk(b.email) : null; if (b.email && !e) return fail("Enter a valid email"); upd.email = e; }
    if ("wa_optin" in b) upd.wa_optin = !!b.wa_optin;
    if (b.name) upd.name = clean(b.name, 40);
    await db.from("crave_customers").update(upd).eq("phone", phone);
    return out({ ok: true });
  },
  async buy_voucher(b, phone) {
    const { data: t } = await db.from("crave_voucher_types").select("*").eq("id", clean(b.type_id, 30)).eq("active", true).maybeSingle();
    if (!t) return fail("Pick a voucher");
    const { data: me } = await db.from("crave_customers").select("name").eq("phone", phone).single();
    let owner = phone, ownerName = me?.name ?? "", gift = false, msg = null as string | null;
    if (b.gift) {
      const gp = phoneOf(b.gift_phone); if (!gp) return fail("Enter the friend's mobile number");
      ownerName = clean(b.gift_name, 40); if (!ownerName) return fail("Enter the friend's name");
      owner = gp; gift = gp !== phone; msg = clean(b.gift_message, 140) || null;
    }
    const gate = await payGate("buy_voucher", b, phone, t.price, t.title); if (gate) return gate;
    if (gift) await ensureCustomer(owner, ownerName);
    const v = { id: "CV-" + rand(6), secret: rand(8), type_id: t.id, kind: t.kind, buyer_phone: phone, owner_phone: owner, owner_name: ownerName, gift_message: msg, is_gift: gift,
      value: t.value, remaining: t.value, paid: t.price, valid_until: addDays(today(), t.kind === "cover" ? 60 : 180) };
    const { error } = await db.from("crave_vouchers").insert(v);
    if (error) return fail("Could not issue the voucher. Try again", 500);
    // crave_voucher_ready (Marketing, image header): Hi {{1}}, your voucher purchase is confirmed. {{2}}: {{3}} worth {{4}} at The Crave Restobar. Voucher no: {{5}}, valid till {{6}}.
    // OLD crave_voucher_ready: Hi {{1}}, {{2}} for you at The Crave Restobar: {{3}} worth {{4}}. Code: {{5}}. Valid till {{6}}. Show this QR at Crave.
    const from = gift ? `a gift from ${me?.name || "a friend"}${msg ? ` ("${msg}")` : ""}` : "here is your voucher";
    const wa1 = await wa(owner, "crave_voucher_ready", [{ type: "header", parameters: [{ type: "image", image: { link: `${FN}/crave-qr?c=${v.id}&s=${v.secret}` } }] },
      body(ownerName || "there", from, t.title, "₹" + t.value.toLocaleString("en-IN"), v.id, fmt(v.valid_until))]);
    const to = await customerEmail(owner);
    const em = to ? await sendEmail(to, gift ? `A Crave gift for you` : `Your ${t.title}`, t.title, [`Hi ${ownerName || "there"}, ${from}.`, `Worth ₹${t.value.toLocaleString("en-IN")} at The Crave Restobar. Valid till ${fmt(v.valid_until)}.`, t.note ?? "", `Code: ${v.id}`], v.id, v.secret) : null;
    await db.from("crave_vouchers").update({ wa_status: wa1.status, email_status: em }).eq("id", v.id);
    return out({ ok: true, voucher: { ...v, title: t.title }, whatsapp: wa1.status });
  },
  async buy_membership(b, phone) {
    const { data: t } = await db.from("crave_tiers").select("*").eq("id", clean(b.tier, 20)).maybeSingle();
    if (!t) return fail("Pick a membership");
    const cur = await activeTier(phone);
    if (cur && cur.crave_tiers.points_per_100 >= t.points_per_100) return fail(`You're already a ${cur.crave_tiers.name} member till ${fmt(cur.ends)}`);
    const gate = await payGate("buy_membership", b, phone, t.price, `Crave ${t.name} membership (1 year)`); if (gate) return gate;
    const m = { id: "CM-" + rand(6), secret: rand(8), phone, tier: t.id, starts: today(), ends: addDays(today(), 365), amount: t.price };
    const { error } = await db.from("crave_memberships").insert(m);
    if (error) return fail("Could not start the membership. Try again", 500);
    const { data: c } = await db.from("crave_customers").select("name").eq("phone", phone).single();
    // crave_member_welcome (Utility, image header): Hi {{2}}, your {{1}} membership ... Membership no: {{3}} ...
    // OLD crave_member_welcome: Welcome to Crave {{1}}, {{2}}! Your member ID is {{3}}. Show this QR at the door.
    const w = await wa(phone, "crave_member_welcome", [{ type: "header", parameters: [{ type: "image", image: { link: `${FN}/crave-qr?c=${m.id}&s=${m.secret}` } }] }, body(t.name, c?.name || "there", m.id)]);
    const to = await customerEmail(phone);
    if (to) await sendEmail(to, `Welcome to Crave ${t.name}`, `Crave ${t.name}`, [`Welcome, ${c?.name || "there"}!`, ...t.perks, `Member till ${fmt(m.ends)}.`, `Member ID: ${m.id}`], m.id, m.secret);
    return out({ ok: true, membership: { ...m, name: t.name }, whatsapp: w.status });
  },
  async pay_verify(b, phone) {
    if (!PAY_ON()) return fail("Payments are not connected");
    const oid = clean(b.razorpay_order_id, 40), pid = clean(b.razorpay_payment_id, 40), sig = clean(b.razorpay_signature, 128);
    const want = await hmacHex(Deno.env.get("RAZORPAY_KEY_SECRET")!, `${oid}|${pid}`);
    if (!sig || !safeEq(want, sig)) { await alert("payment", `Payment signature check failed for ${oid}`); return fail("Payment could not be verified. If money was taken, it is refunded automatically", 400); }
    const { data: p } = await db.from("crave_payments").select("phone").eq("rzp_order_id", oid).maybeSingle();
    if (!p || p.phone !== phone) return fail("Payment not found", 404);
    return out(await fulfil(oid, pid));
  },
  async claim_offer(b, phone) {
    const { data: f } = await db.from("crave_offers").select("*").eq("id", clean(b.offer_id, 30)).eq("active", true).maybeSingle();
    if (!f) return fail("Offer not available");
    const { data: open } = await db.from("crave_offer_claims").select("*").eq("offer_id", f.id).eq("phone", phone).is("redeemed_at", null).maybeSingle();
    if (open) return out({ ok: true, claim: open });
    const c = { id: "OF-" + rand(6), secret: rand(8), offer_id: f.id, phone, valid_until: addDays(today(), 30) };
    const { error } = await db.from("crave_offer_claims").insert(c);
    if (error) return fail("Could not claim. Try again", 500);
    return out({ ok: true, claim: c });
  },
  async cancel_order(b, phone) {
    const { data: o } = await db.from("crave_orders").select("*").eq("id", clean(b.id, 12).toUpperCase()).eq("phone", phone).maybeSingle();
    if (!o) return fail("Booking not found", 404);
    if (o.status !== "confirmed" || o.checked_in_at) return fail("This can't be cancelled any more");
    if (o.kind === "pass" && o.total > 0) return fail("For paid tickets, call 96769 66574 to cancel and get your refund");
    if (o.event_date < today()) return fail("This date has passed");
    await db.from("crave_orders").update({ status: "cancelled" }).eq("id", o.id);
    return out({ ok: true });
  },
};

type Staff = { id: string; name: string; outlet: string; role: string };
const canManage = (s: Staff) => ["owner", "manager"].includes(s.role);
async function newPin() {
  for (let i = 0; i < 20; i++) {
    const pin = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
    const { count } = await db.from("crave_staff").select("id", { count: "exact", head: true }).eq("pin_hash", await sha("crave-staff:" + pin));
    if (!count) return pin;
  }
  throw new Error("pin");
}
const ENT: Record<string, any> = {
  menu: { table: "crave_menu", key: "id", order: "sort", soft: "available", fields: { section: { t: "text", label: "Section", req: 1, max: 40 }, name: { t: "text", label: "Name", req: 1, max: 60 }, description: { t: "text", label: "Description", max: 140 }, price: { t: "int", label: "Price ₹", min: 0, max: 100000, req: 1 }, veg: { t: "bool", label: "Veg" }, available: { t: "bool", label: "Available" }, sort: { t: "int", label: "Order", min: 0, max: 9999 } } },
  events: { table: "crave_events", key: "id", order: "event_date", soft: "active", fields: { title: { t: "text", label: "Title", req: 1, max: 60 }, event_date: { t: "date", label: "Date", req: 1 }, starts: { t: "text", label: "Starts", max: 12 }, price: { t: "int", label: "Ticket ₹", min: 0, max: 200000, req: 1 }, capacity: { t: "int", label: "Capacity", min: 1, max: 5000, req: 1 }, active: { t: "bool", label: "On sale" } } },
  tables: { table: "crave_tables", key: "no", order: "y", fields: { area: { t: "text", label: "Area", req: 1, max: 30 }, seats: { t: "int", label: "Seats", min: 1, max: 40, req: 1 }, min_spend: { t: "int", label: "Min spend ₹", min: 0, max: 500000 }, x: { t: "int", label: "Position in row", min: 0, max: 50 }, y: { t: "int", label: "Row", min: 0, max: 50 } } },
  vouchers: { table: "crave_voucher_types", key: "id", order: "sort", soft: "active", fields: { title: { t: "text", label: "Title", req: 1, max: 60 }, kind: { t: "enum", label: "Type", options: ["cover", "voucher"], req: 1 }, price: { t: "int", label: "Price ₹", min: 1, max: 200000, req: 1 }, value: { t: "int", label: "Worth ₹", min: 1, max: 200000, req: 1 }, note: { t: "text", label: "Note", max: 140 }, active: { t: "bool", label: "On sale" }, sort: { t: "int", label: "Order", min: 0, max: 9999 } } },
  offers: { table: "crave_offers", key: "id", order: "sort", soft: "active", fields: { outlet: { t: "enum", label: "Outlet", options: ["crave", "outlet-a", "outlet-b"], req: 1 }, title: { t: "text", label: "Title", req: 1, max: 60 }, detail: { t: "text", label: "Detail", req: 1, max: 140 }, terms: { t: "text", label: "Terms", max: 140 }, active: { t: "bool", label: "Live" }, sort: { t: "int", label: "Order", min: 0, max: 9999 } } },
  tiers: { table: "crave_tiers", key: "id", order: "sort", fields: { name: { t: "text", label: "Name", req: 1, max: 30 }, price: { t: "int", label: "Price ₹/year", min: 0, max: 500000, req: 1 }, points_per_100: { t: "int", label: "Points per ₹100", min: 0, max: 50, req: 1 }, cover_free: { t: "bool", label: "No cover charge" }, perks: { t: "list", label: "Perks (one per line)" }, sort: { t: "int", label: "Order", min: 0, max: 99 } } },
  outlets: { table: "crave_outlets", key: "id", fields: { name: { t: "text", label: "Name", req: 1, max: 60 } } },
};

const atCrave = (s: Staff) => s.outlet === "crave";
const boss = (s: Staff) => ["owner", "finance", "manager"].includes(s.role);
const staff: Record<string, (b: any, s: Staff) => Promise<Response>> = {
  async scan(b, s) {
    const raw = clean(b.payload, 120).toUpperCase();
    if (raw.startsWith("CRAVEPAY|")) return fail("This is a wallet QR. Use the Wallet tab");
    let id: string | null = null, sec: string | null = null;
    const m = raw.match(/^CRAVE\|((?:TB|PS|CM|CV|OF)-[A-Z0-9]{4,10})(?:\|([A-Z0-9]{4,16}))?$/);
    if (m) { id = m[1]; sec = m[2] ?? null; if (!sec) return fail("Old-format QR. Type the code instead"); }
    else if (/^(TB|PS|CM|CV|OF)-[A-Z0-9]{4,10}$/.test(raw)) id = raw;
    else return fail("Not a Crave QR or code");
    if (/^(CV|OF|CM)-/.test(id)) {
      const { data, error } = await db.rpc("crave_redeem_code", { oid: id, sec, s: s.id, o: s.outlet });
      if (error) return fail("Could not check this code", 500);
      return out(data);
    }
    if (!atCrave(s)) return fail("Door check-in is for Crave staff");
    if (id.startsWith("PS-")) {
      const { data: pd } = await db.rpc("crave_pass_checkin", { pid: id, sec, s: s.id });
      if (pd) { const r = pd as any; if (r.order) delete r.order.secret; return out({ ...r, type: "entry" }); }
      const { data: gs } = await db.rpc("crave_group_status", { oid: id });
      if (gs) { const g = gs as any; return fail(`Group ticket for ${g.total}: each guest must show their own pass QR (${g.entered} of ${g.total} entered). Nobody admitted`); }
    }
    const { data, error } = await db.rpc("crave_checkin", { oid: id, sec, s: s.id });
    if (error) return fail("Could not check in", 500);
    const r = data as any;
    if (r.order) { delete r.order.secret; const t = await activeTier(r.order.phone); if (t) r.member = { tier: t.crave_tiers.name, cover_free: t.crave_tiers.cover_free }; }
    return out({ ...r, type: "entry" });
  },
  async lookup(b) {
    const phone = phoneOf(b.phone); if (!phone) return fail("Enter a valid mobile number");
    await expireInactive(phone);
    const { data: c } = await db.from("crave_customers").select("*").eq("phone", phone).maybeSingle();
    const t = c ? await activeTier(phone) : null;
    return out({ ok: true, found: !!c, customer: c ?? { phone }, tier: t ? { name: t.crave_tiers.name, until: t.ends, cover_free: t.crave_tiers.cover_free } : null, ...(await balances(phone)), min_redeem: MIN_REDEEM });
  },
  async voucher_use(b, s) {
    const raw = clean(b.payload, 120).toUpperCase();
    const m = raw.match(/^(?:CRAVE\|)?(CV-[A-Z0-9]{4,10})(?:\|([A-Z0-9]{4,16}))?$/);
    if (!m) return fail("Not a voucher code");
    const { data } = await db.rpc("crave_voucher_use", { oid: m[1], sec: m[2] ?? null, amt: int(b.amount), s: s.id, o: s.outlet });
    return out(data);
  },
  async bill(b, s) {
    const phone = phoneOf(b.phone); if (!phone) return fail("Enter the customer's mobile number");
    const amt = int(b.amount); if (!(amt >= 1 && amt <= 500000)) return fail("Enter the bill amount");
    const ref = clean(b.bill_ref, 30) || null;
    if (!ref) return fail("Enter the bill number. It stops points being given twice");
    if (amt > 25000 && !["owner", "manager", "finance"].includes(s.role)) return fail("Bills above ₹25,000 need a manager to add points");
    const dayStart = new Date(today() + "T00:00:00+05:30").toISOString();
    const { count: todays } = await db.from("crave_points").select("id", { count: "exact", head: true }).eq("phone", phone).eq("outlet", s.outlet).eq("kind", "earn").gte("created_at", dayStart);
    if ((todays ?? 0) >= 3) { await alert("points", `${s.name} tried a 4th bill today for ${phone.slice(0, 2)}xxxxx${phone.slice(7)} at ${s.outlet}`); return fail("This number already got points on 3 bills here today. Ask a manager"); }
    { const { count } = await db.from("crave_points").select("id", { count: "exact", head: true }).eq("outlet", s.outlet).eq("bill_ref", ref).eq("kind", "earn"); if (count) return fail("Points already given for this bill number"); }
    await ensureCustomer(phone, clean(b.name, 40));
    const tier = await activeTier(phone);
    const rate = tier?.crave_tiers.points_per_100 ?? POINTS_PER_100;
    const pts = Math.floor(amt / 100) * rate;
    if (pts > 0) await db.from("crave_points").insert({ phone, outlet: s.outlet, kind: "earn", bill_amount: amt, points: pts, bill_ref: ref, staff_id: s.id });
    const bal = await balances(phone);
    if (s.outlet === "crave") { const { data: c } = await db.from("crave_customers").select("name").eq("phone", phone).maybeSingle();
      // "Thank you for dining with us" receipt, like a movie-ticket message
      await wa(phone, "crave_bill_thanks", [body(c?.name || "there", inr(amt), ref, String(pts), String(bal.points))]); }
    return out({ ok: true, earned: pts, rate, tier: tier?.crave_tiers.name ?? null, ...bal });
  },
  async reverse_bill(b, s) {
    if (!["owner", "manager", "finance"].includes(s.role)) return fail("Only a manager can reverse points", 403);
    const ref = clean(b.bill_ref, 30); if (!ref) return fail("Enter the bill number");
    const outlet = ["crave", "outlet-a", "outlet-b"].includes(b.outlet) ? b.outlet : s.outlet;
    const { data: e } = await db.from("crave_points").select("*").eq("outlet", outlet).eq("bill_ref", ref).eq("kind", "earn").maybeSingle();
    if (!e) return fail("No points found for that bill number at this outlet");
    const { count } = await db.from("crave_points").select("id", { count: "exact", head: true }).eq("outlet", outlet).eq("bill_ref", ref).eq("kind", "reverse");
    if (count) return fail("Already reversed");
    await db.from("crave_points").insert({ phone: e.phone, outlet, kind: "reverse", points: -e.points, bill_amount: e.bill_amount, bill_ref: ref, staff_id: s.id });
    return out({ ok: true, reversed: e.points, ...(await balances(e.phone)) });
  },
  async redeem(b, s) {
    if (!atCrave(s)) return fail("Points can be redeemed only at The Crave Restobar");
    const phone = phoneOf(b.phone); if (!phone) return fail("Enter the customer's mobile number");
    await expireInactive(phone);
    const { data } = await db.rpc("crave_redeem", { p: phone, pts: int(b.points), s: s.id, o: s.outlet, ref: clean(b.bill_ref, 30) || null });
    return out(data);
  },
  async wallet_scan(b) {
    const raw = clean(b.payload, 60).toUpperCase().replace(/^CRAVEPAY\|/, "");
    const { data: q } = await db.from("crave_wallet_qr").select("*").eq("token", raw).maybeSingle();
    if (!q) return fail("Not a valid wallet QR");
    if (q.used || new Date(q.expires_at) < new Date()) return fail("Wallet QR expired. Ask the guest to refresh it");
    const { data: c } = await db.from("crave_customers").select("name,phone").eq("phone", q.phone).single();
    return out({ ok: true, customer: c, ...(await balances(q.phone)) });
  },
  async wallet_deduct(b, s) {
    const raw = clean(b.payload, 60).toUpperCase().replace(/^CRAVEPAY\|/, "");
    const { data: q } = await db.from("crave_wallet_qr").select("*").eq("token", raw).maybeSingle();
    if (!q || q.used || new Date(q.expires_at) < new Date()) return fail("Wallet QR expired. Ask the guest to refresh it");
    const { data } = await db.rpc("crave_wallet_deduct", { p: q.phone, amt: int(b.amount), s: s.id, o: s.outlet, nt: clean(b.note, 60) || null });
    if ((data as any)?.ok) await db.from("crave_wallet_qr").update({ used: true }).eq("token", raw);
    return out(data);
  },
  async wallet_topup(b, s) {
    if (!atCrave(s)) return fail("Wallet top-up at the counter is for Crave staff");
    const phone = phoneOf(b.phone); if (!phone) return fail("Enter the customer's mobile number");
    const amt = int(b.amount); if (!(amt >= 1 && amt <= 100000)) return fail("Enter an amount");
    const method = ["cash", "upi", "card"].includes(b.method) ? b.method : "cash";
    await ensureCustomer(phone, clean(b.name, 40));
    await db.from("crave_wallet").insert({ phone, outlet: s.outlet, kind: "topup", amount: amt, method, note: "Counter top-up", staff_id: s.id });
    return out({ ok: true, ...(await balances(phone)) });
  },
  async orders(b, s) {
    if (!atCrave(s)) return fail("Table orders are for Crave staff");
    const since = new Date(Date.now() - 16 * 3600e3).toISOString();
    let q = db.from("crave_table_orders").select("*").gte("created_at", since).order("created_at", { ascending: false }).limit(150);
    if (b.open) q = q.in("status", ["new", "preparing"]);
    const { data } = await q;
    return out({ ok: true, orders: data ?? [] });
  },
  async order_status(b, s) {
    if (!atCrave(s)) return fail("Table orders are for Crave staff");
    const st = String(b.status); if (!["preparing", "served", "cancelled"].includes(st)) return fail("bad status");
    const { data } = await db.from("crave_table_orders").update({ status: st, updated_at: new Date().toISOString(), updated_by: s.id }).eq("id", clean(b.id, 10)).select("id,status").maybeSingle();
    return data ? out({ ok: true, order: data }) : fail("Order not found", 404);
  },
  async table_qrs(_b, s) {
    if (!["owner", "manager"].includes(s.role)) return fail("Only owner and manager can print table QR codes", 403);
    const { data } = await db.from("crave_tables").select("no,area,seats,qr_secret").order("y").order("x");
    return out({ ok: true, tables: data });
  },
  async broadcast(b, s) {
    if (!["owner", "manager"].includes(s.role)) return fail("Only owner and manager can send broadcasts", 403);
    const aud = ["all", "members", "visited30"].includes(b.audience) ? b.audience : "all";
    let phones: string[] = [];
    const { data: opted } = await db.from("crave_customers").select("phone,name").eq("wa_optin", true).limit(5000);
    const optedMap = new Map((opted ?? []).map((r: any) => [r.phone, r.name]));
    if (aud === "all") phones = [...optedMap.keys()];
    else if (aud === "members") { const { data } = await db.from("crave_memberships").select("phone").gte("ends", today()); phones = [...new Set((data ?? []).map((r: any) => r.phone))].filter((p) => optedMap.has(p)); }
    else { const since = new Date(Date.now() - 30 * 864e5).toISOString(); const { data } = await db.from("crave_orders").select("phone").not("checked_in_at", "is", null).gte("checked_in_at", since); const { data: p2 } = await db.from("crave_points").select("phone").gte("created_at", since); phones = [...new Set([...(data ?? []), ...(p2 ?? [])].map((r: any) => r.phone))].filter((p) => optedMap.has(p)); }
    if (b.dry_run) return out({ ok: true, count: phones.length, whatsapp: WA_ON() });
    const tpl = clean(b.template, 60).toLowerCase(); if (!/^[a-z0-9_]{3,60}$/.test(tpl)) return fail("Enter the approved template name");
    const var1 = clean(b.var1, 200);
    if (!WA_ON()) return fail("WhatsApp is not connected yet");
    if (phones.length > 1000) return fail("Over 1,000 people. Split the audience or ask RPS to run it in batches");
    let sent = 0, failed = 0;
    for (const p of phones) {
      const r = await wa(p, tpl, [body(optedMap.get(p) || "there", ...(var1 ? [var1] : []))]);
      r.status === "sent" ? sent++ : failed++;
    }
    await db.from("crave_broadcasts").insert({ template: tpl, audience: aud, var1, sent, failed, staff_id: s.id });
    return out({ ok: true, sent, failed });
  },
  async media_upload(b, s) {
    if (!["owner", "manager"].includes(s.role)) return fail("Only owner and manager can upload", 403);
    const type = String(b.type ?? ""); if (!["image/jpeg", "image/png", "video/mp4"].includes(type)) return fail("Use a JPG/PNG photo or an MP4 video");
    const isVid = type === "video/mp4";
    let bytes: Uint8Array; try { bytes = Uint8Array.from(atob(String(b.data ?? "")), (c) => c.charCodeAt(0)); } catch { return fail("Could not read the file"); }
    if (bytes.length < 100 || bytes.length > (isVid ? 16 : 5) * 1024 * 1024) return fail(isVid ? "Video must be under 16 MB" : "Photo must be under 5 MB");
    const path = `broadcast/${today()}-${rand(8)}.${isVid ? "mp4" : type === "image/png" ? "png" : "jpg"}`;
    const { error } = await db.storage.from("crave-media").upload(path, bytes, { contentType: type, upsert: false });
    if (error) return fail("Upload failed. Try again", 500);
    return out({ ok: true, url: db.storage.from("crave-media").getPublicUrl(path).data.publicUrl });
  },
  async broadcast_audience(b, s) {
    if (!["owner", "manager"].includes(s.role)) return fail("Only owner and manager can send broadcasts", 403);
    const aud = ["all", "members", "visited30"].includes(b.audience) ? b.audience : "all";
    const { data: opted } = await db.from("crave_customers").select("phone,name").eq("wa_optin", true).limit(5000);
    let rows = (opted ?? []) as any[];
    if (aud === "members") { const { data } = await db.from("crave_memberships").select("phone").gte("ends", today()); const m = new Set((data ?? []).map((r: any) => r.phone)); rows = rows.filter((r) => m.has(r.phone)); }
    if (aud === "visited30") { const since = new Date(Date.now() - 30 * 864e5).toISOString(); const { data } = await db.from("crave_orders").select("phone").not("checked_in_at", "is", null).gte("checked_in_at", since); const { data: p2 } = await db.from("crave_points").select("phone").gte("created_at", since); const v = new Set([...(data ?? []), ...(p2 ?? [])].map((r: any) => r.phone)); rows = rows.filter((r) => v.has(r.phone)); }
    return out({ ok: true, list: rows.map((r) => ({ phone: r.phone, name: r.name ?? "" })), whatsapp: WA_ON() });
  },
  async broadcast_send(b, s) {
    if (!["owner", "manager"].includes(s.role)) return fail("Only owner and manager can send broadcasts", 403);
    if (!WA_ON()) return fail("WhatsApp is not connected yet");
    const tpl = clean(b.template, 60).toLowerCase(); if (!/^[a-z0-9_]{3,60}$/.test(tpl)) return fail("Enter the approved template name");
    const text = clean(b.text, 900); if (!text) return fail("Write the message");
    const img = String(b.image_url ?? ""), vid = String(b.video_url ?? "");
    const MEDIA = Deno.env.get("SUPABASE_URL") + "/storage/v1/object/public/crave-media/";
    if (img && !img.startsWith(MEDIA)) return fail("Upload the photo again");
    if (vid && !vid.startsWith(MEDIA)) return fail("Upload the video again");
    const list = (Array.isArray(b.list) ? b.list : []).slice(0, 40).map((x: any) => ({ p: phoneOf(x?.phone), n: clean(x?.name, 40) }));
    const ps = list.map((x: any) => x.p).filter(Boolean) as string[];
    const { data: outs } = ps.length ? await db.from("crave_wa_optouts").select("phone").in("phone", ps) : { data: [] };
    const blocked = new Set((outs ?? []).map((r: any) => r.phone));
    let sent = 0, failed = 0, skipped = 0, chat = 0; const errors: string[] = [];
    let bcId = Number(b.broadcast_id) || 0;
    if (!bcId) { const { data: bc } = await db.from("crave_broadcasts").insert({ template: tpl, audience: clean(b.label, 60) || "list", var1: text.slice(0, 200), sent: 0, failed: 0, staff_id: s.id }).select("id").single(); bcId = bc?.id ?? 0; }
    const since = new Date(Date.now() - 23.5 * 3600e3).toISOString();
    const { data: inb } = ps.length ? await db.from("crave_wa_inbox").select("phone").in("phone", ps).gte("last_in_at", since) : { data: [] };
    const open = new Set((inb ?? []).map((r: any) => r.phone));
    for (const x of list) {
      if (!x.p || blocked.has(x.p)) { skipped++; continue; }
      const comps: unknown[] = [];
      if (vid) comps.push({ type: "header", parameters: [{ type: "video", video: { link: vid } }] });
      else if (img) comps.push({ type: "header", parameters: [{ type: "image", image: { link: img } }] });
      comps.push(body(x.n || "there", text));
      const r = open.has(x.p) ? await waFree(x.p, `Hi ${x.n || "there"}, ${text}`, img, vid) : await wa(x.p, tpl, comps, 1);
      if (open.has(x.p)) chat++;
      const mid = r.response?.messages?.[0]?.id; if (mid && bcId) await db.from("crave_wa_msgs").update({ broadcast_id: bcId }).eq("wamid", mid);
      if (r.status === "sent") sent++; else { failed++; if (errors.length < 3) errors.push(`${x.p}: ${String(r.response?.error?.message ?? "failed").slice(0, 120)}`); }
      await sleep(150);
    }
    if (bcId) { const { data: cur } = await db.from("crave_broadcasts").select("sent,failed").eq("id", bcId).single(); await db.from("crave_broadcasts").update({ sent: (cur?.sent ?? 0) + sent, failed: (cur?.failed ?? 0) + failed }).eq("id", bcId); }
    return out({ ok: true, sent, failed, skipped, chat, errors, broadcast_id: bcId });
  },
  async wa_profile_photo(b, s) {
    if (s.role !== "owner") return fail("Only the owner can change the WhatsApp picture", 403);
    if (!WA_ON()) return fail("WhatsApp is not connected yet");
    const url = String(b.url ?? "https://thecraverestobar.in/media/crave-wa-dp.jpg");
    if (!/^https:\/\/thecraverestobar\.in\/media\/[a-z0-9-]+\.jpg$/.test(url)) return fail("Use a picture from the Crave website");
    const img = await fetch(url); if (!img.ok) return fail("Could not load the picture");
    const bytes = new Uint8Array(await img.arrayBuffer());
    const tok = Deno.env.get("WA_TOKEN")!, app = Deno.env.get("WA_APP_ID") ?? "1160040487023409", G = "https://graph.facebook.com/v21.0";
    const s1 = await (await fetch(`${G}/${app}/uploads?file_name=crave-dp.jpg&file_length=${bytes.length}&file_type=image/jpeg`, { method: "POST", headers: { Authorization: `Bearer ${tok}` } })).json();
    if (!s1?.id) return fail("Upload start failed: " + String(s1?.error?.message ?? "unknown").slice(0, 160));
    const s2 = await (await fetch(`${G}/${s1.id}`, { method: "POST", headers: { Authorization: `OAuth ${tok}`, file_offset: "0" }, body: bytes })).json();
    if (!s2?.h) return fail("Upload failed: " + String(s2?.error?.message ?? "unknown").slice(0, 160));
    const s3 = await (await fetch(`${G}/${Deno.env.get("WA_PHONE_ID")}/whatsapp_business_profile`, { method: "POST", headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" }, body: JSON.stringify({ messaging_product: "whatsapp", profile_picture_handle: s2.h }) })).json();
    if (!s3?.success) return fail("Setting the picture failed: " + String(s3?.error?.message ?? "unknown").slice(0, 160));
    return out({ ok: true });
  },
  async wa_subscribe(_b, s) {
    if (s.role !== "owner") return fail("Only the owner can connect the WhatsApp inbox", 403);
    if (!WA_ON()) return fail("WhatsApp is not connected yet");
    const waba = Deno.env.get("WA_WABA_ID") ?? "2298859621042748", tok = Deno.env.get("WA_TOKEN")!, G = "https://graph.facebook.com/v21.0";
    const sub = await (await fetch(`${G}/${waba}/subscribed_apps`, { method: "POST", headers: { Authorization: `Bearer ${tok}` } })).json();
    const list = await (await fetch(`${G}/${waba}/subscribed_apps`, { headers: { Authorization: `Bearer ${tok}` } })).json();
    const apps = (list?.data ?? []).map((a: any) => a?.whatsapp_business_api_data?.name ?? a?.name ?? a?.id).filter(Boolean);
    if (!sub?.success) return fail("Meta refused: " + String(sub?.error?.message ?? "unknown").slice(0, 200));
    return out({ ok: true, apps });
  },
  async inbox_list(b, s) {
    if (!["owner", "manager"].includes(s.role)) return fail("Only owner and manager", 403);
    const cols = "phone,name,last_text,last_in_at,last_at,last_chat_at,last_dir,unread,fav";
    // Real conversations only. People who were only sent a broadcast are a separate list, so they never bury a reply.
    const { data: chats, error } = await db.from("crave_wa_inbox").select(cols).not("last_chat_at", "is", null).order("last_chat_at", { ascending: false }).limit(500);
    if (error) return fail("Could not load chats", 500);
    const { data: bc, count } = await db.from("crave_wa_inbox").select(cols, { count: "exact" }).is("last_chat_at", null).order("last_at", { ascending: false, nullsFirst: false }).limit(b.bc ? 1000 : 1);
    // Labels come from real bookings and payments, so nobody has to tag chats by hand.
    const ago = (d: number) => new Date(Date.now() - d * 864e5).toISOString();
    const [{ data: ords }, { data: pays }, { data: favs }] = await Promise.all([
      db.from("crave_orders").select("phone,name,kind,event,event_date,slot,qty,table_no,status,created_at").order("created_at", { ascending: false }).limit(1000),
      db.from("crave_payments").select("phone,total,label,status,created_at").gte("created_at", ago(3)).order("created_at", { ascending: false }).limit(500),
      db.from("crave_wa_inbox").select(cols).is("last_chat_at", null).eq("fav", true).limit(200)]);
    const everBooked = new Set((ords ?? []).map((o: any) => o.phone));
    const order = new Map<string, any>(), pend = new Map<string, any>(), nm = new Map<string, string>();
    for (const o of (ords ?? []) as any[]) { if (o.name && !nm.has(o.phone)) nm.set(o.phone, o.name); if (o.status === "confirmed" && o.created_at >= ago(7) && !order.has(o.phone)) order.set(o.phone, o); }
    for (const x of (pays ?? []) as any[]) if (!pend.has(x.phone)) pend.set(x.phone, x); // newest attempt per person
    for (const [ph, x] of pend) if (x.status !== "created" || (order.get(ph)?.created_at ?? "") > x.created_at) pend.delete(ph);
    const byPhone = new Map<string, any>();
    for (const r of [...(chats ?? []), ...(favs ?? []), ...(b.bc ? bc ?? [] : [])] as any[]) if (!byPhone.has(r.phone)) byPhone.set(r.phone, r);
    const miss = [...new Set([...order.keys(), ...pend.keys()])].filter((x) => !byPhone.has(x));
    for (let i = 0; i < miss.length; i += 150) { const { data: more } = await db.from("crave_wa_inbox").select(cols).in("phone", miss.slice(i, i + 150)); for (const r of more ?? []) byPhone.set(r.phone, r); }
    for (const ph of miss) if (!byPhone.has(ph)) byPhone.set(ph, { phone: ph, name: null, last_text: null, last_in_at: null, last_at: null, last_chat_at: null, last_dir: null, unread: 0, fav: false, none: true });
    const rows = [...byPhone.values()];
    const cn = new Map<string, string>();
    for (let i = 0; i < rows.length; i += 150) { const { data: cs } = await db.from("crave_customers").select("phone,name").in("phone", rows.slice(i, i + 150).map((r) => r.phone)); for (const c of cs ?? []) if (c.name) cn.set(c.phone, c.name); }
    return out({ ok: true, bc_count: count ?? 0, bc_loaded: !!b.bc, unread: rows.reduce((n, r) => n + (r.unread || 0), 0),
      threads: rows.map((r) => { const o = order.get(r.phone), y = pend.get(r.phone); return { ...r, name: cn.get(r.phone) || nm.get(r.phone) || r.name || "", bc: !r.last_chat_at,
        isnew: !!r.last_in_at && !everBooked.has(r.phone),
        order: o ? { at: o.created_at, text: o.kind === "booking" ? `Table ${o.table_no ?? ""} · ${o.qty} guests · ${fmt(o.event_date)}` : `${o.qty} × ${o.event}` } : null,
        pending: y ? { at: y.created_at, text: `${inr(Number(y.total) / 100)}${y.label ? " · " + y.label : ""}` } : null,
        open: !!r.last_in_at && Date.now() - new Date(r.last_in_at).getTime() < 24 * 3600e3 }; }) });
  },
  async inbox_mark(b, s) {
    if (!["owner", "manager"].includes(s.role)) return fail("Only owner and manager", 403);
    const p = phoneOf(b.phone); if (!p) return fail("Bad number");
    const up: Record<string, unknown> = {};
    if (typeof b.fav === "boolean") up.fav = b.fav;
    if (b.unread === true) up.unread = 1;
    if (!Object.keys(up).length) return fail("Nothing to change");
    const { error } = await db.from("crave_wa_inbox").upsert({ phone: p, ...up }, { onConflict: "phone" });
    return error ? fail("Could not save", 500) : out({ ok: true });
  },
  async inbox_thread(b, s) {
    if (!["owner", "manager"].includes(s.role)) return fail("Only owner and manager", 403);
    const p = phoneOf(b.phone); if (!p) return fail("Bad number");
    const { data } = await db.from("crave_wa_chat").select("id,dir,body,media_type,media_url,wamid,created_at").eq("phone", p).order("created_at", { ascending: false }).limit(100);
    const ids = (data ?? []).filter((m: any) => m.dir === "out" && m.wamid).map((m: any) => m.wamid);
    const { data: st } = ids.length ? await db.from("crave_wa_msgs").select("wamid,status,error").in("wamid", ids) : { data: [] };
    const sm = new Map((st ?? []).map((x: any) => [x.wamid, x]));
    await db.from("crave_wa_inbox").update({ unread: 0 }).eq("phone", p);
    const { data: th } = await db.from("crave_wa_inbox").select("last_in_at").eq("phone", p).maybeSingle();
    return out({ ok: true, open: !!th?.last_in_at && Date.now() - new Date(th.last_in_at).getTime() < 24 * 3600e3, msgs: (data ?? []).reverse().map((m: any) => ({ ...m, status: sm.get(m.wamid)?.status ?? null, error: sm.get(m.wamid)?.error ?? null })) });
  },
  async inbox_reply(b, s) {
    if (!["owner", "manager"].includes(s.role)) return fail("Only owner and manager", 403);
    if (!WA_ON()) return fail("WhatsApp is not connected yet");
    const p = phoneOf(b.phone); if (!p) return fail("Bad number");
    const text = clean(b.text, 2000); const img = String(b.image_url ?? ""), vid = String(b.video_url ?? "");
    const MEDIA = Deno.env.get("SUPABASE_URL") + "/storage/v1/object/public/crave-media/";
    if ((img && !img.startsWith(MEDIA)) || (vid && !vid.startsWith(MEDIA))) return fail("Upload the photo or video again");
    if (!text && !img && !vid) return fail("Write a message");
    const { data: th } = await db.from("crave_wa_inbox").select("last_in_at").eq("phone", p).maybeSingle();
    if (!th?.last_in_at || Date.now() - new Date(th.last_in_at).getTime() > 24 * 3600e3) return fail("More than 24 hours since they last messaged. WhatsApp only allows a broadcast template now (use the WhatsApp broadcast tab).");
    const r = await waFree(p, text, img, vid, s.id);
    if (r.status !== "sent") return fail(String(r.response?.error?.message ?? "Could not send").slice(0, 160));
    await db.from("crave_wa_inbox").update({ last_chat_at: new Date().toISOString(), last_dir: "out", last_text: (text || (vid ? "[video]" : "[image]")).slice(0, 200) }).eq("phone", p);
    return out({ ok: true });
  },
  async pay_reconcile(_b, s) {
    if (!["owner", "manager", "finance"].includes(s.role)) return fail("Only owner, manager and finance", 403);
    const { data: ps } = await db.from("crave_payments").select("*").eq("status", "created").gte("created_at", new Date(Date.now() - 3 * 864e5).toISOString()).order("created_at");
    const results: any[] = [];
    for (const p of ps ?? []) results.push({ id: p.id, phone: p.phone, label: p.label, total: p.total, result: await reconcile(p) });
    return out({ ok: true, checked: results.length, results });
  },
  async broadcast_report(b, s) {
    if (!["owner", "manager"].includes(s.role)) return fail("Only owner and manager", 403);
    let q = db.from("crave_broadcasts").select("id,audience,var1,sent,failed,created_at"); if (Number(b.id)) q = q.eq("id", Number(b.id));
    const { data: bcs } = await q.order("id", { ascending: false }).limit(8);
    const ids = (bcs ?? []).map((x: any) => x.id);
    const { data: msgs } = ids.length ? await db.from("crave_wa_msgs").select("broadcast_id,phone,kind,status,error,updated_at").in("broadcast_id", ids) : { data: [] };
    return out({ ok: true, broadcasts: (bcs ?? []).map((x: any) => ({ ...x, msgs: (msgs ?? []).filter((m: any) => m.broadcast_id === x.id) })) });
  },
  async resend(b, s) {
    if (!["owner", "manager"].includes(s.role)) return fail("Only owner and manager can resend", 403);
    const { data: o } = await db.from("crave_orders").select("*").eq("id", clean(b.id, 12).toUpperCase()).maybeSingle();
    if (!o) return fail("Not found", 404);
    const st = await confirmOrder(o);
    return out({ ok: true, whatsapp: st });
  },
  async event_cancel(b, s) {
    if (!["owner", "manager"].includes(s.role)) return fail("Only owner and manager can cancel events", 403);
    const { data: e } = await db.from("crave_events").select("*").eq("id", clean(b.event_id, 60)).maybeSingle();
    if (!e) return fail("Event not found", 404);
    const note = clean(b.message, 160) || "Sorry for the change of plans.";
    await db.from("crave_events").update({ active: false }).eq("id", e.id);
    const { data: os } = await db.from("crave_orders").select("*").eq("kind", "pass").eq("details->>event_id", e.id).eq("status", "confirmed");
    let n = 0;
    for (const o of os ?? []) {
      await db.from("crave_orders").update({ status: "cancelled", refund_due: o.total }).eq("id", o.id);
      // crave_event_update: Hi {{1}}, {{2}} on {{3}} has been cancelled. {{4}} Your ticket {{5}} is cancelled and any amount paid will be refunded.
      await wa(o.phone, "crave_event_update", [body(o.name, e.title, fmt(e.event_date), note, o.id)]);
      const to = await customerEmail(o.phone);
      if (to) await sendEmail(to, `Cancelled: ${e.title}`, `${e.title} is cancelled`, [`Hi ${o.name}, ${e.title} on ${fmt(e.event_date)} has been cancelled.`, note, `Your ticket ${o.id} is cancelled${o.total ? ` and ₹${o.total.toLocaleString("en-IN")} will be refunded` : ""}.`]);
      n++;
    }
    await alert("event", `${s.name} cancelled ${e.title} (${fmt(e.event_date)}); ${n} ticket orders notified`);
    return out({ ok: true, notified: n, refunds_due: (os ?? []).reduce((a: number, o: any) => a + o.total, 0) });
  },
  async alerts(b, s) {
    if (!["owner", "manager", "finance"].includes(s.role)) return fail("Not allowed", 403);
    if (b.seen) await db.from("crave_alerts").update({ seen: true }).eq("seen", false);
    const { data } = await db.from("crave_alerts").select("*").order("created_at", { ascending: false }).limit(100);
    return out({ ok: true, alerts: data ?? [] });
  },
  async manage_list(b, s) {
    const E = ENT[b.entity]; if (!E || !canManage(s)) return fail("Not allowed", 403);
    const { data } = await (db.from(E.table) as any).select("*").order(E.order ?? E.key);
    return out({ ok: true, rows: (data ?? []).map((r: any) => { delete r.qr_secret; return r; }), fields: E.fields, key: E.key });
  },
  async manage_save(b, s) {
    const E = ENT[b.entity]; if (!E || !canManage(s)) return fail("Not allowed", 403);
    const src = b.row ?? {}; const row: Record<string, unknown> = {};
    for (const [f, spec] of Object.entries(E.fields) as [string, any][]) {
      if (!(f in src)) continue;
      const v = src[f];
      if (spec.t === "text") { const x = clean(v, spec.max ?? 80); if (!x && spec.req) return fail(`${spec.label} is required`); row[f] = x || null; }
      else if (spec.t === "int") { const x = int(v); if (!(x >= (spec.min ?? 0) && x <= (spec.max ?? 1e7))) return fail(`${spec.label} must be ${spec.min ?? 0}–${spec.max ?? 1e7}`); row[f] = x; }
      else if (spec.t === "bool") row[f] = !!v;
      else if (spec.t === "date") { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return fail(`${spec.label}: pick a date`); row[f] = v; }
      else if (spec.t === "enum") { if (!spec.options.includes(v)) return fail(`${spec.label}: pick one`); row[f] = v; }
      else if (spec.t === "list") row[f] = String(v ?? "").split("\n").map((x) => clean(x, 120)).filter(Boolean).slice(0, 12);
    }
    let key = b.key ? String(b.key) : "";
    if (!key) {
      if (E.key === "no") { key = clean(src.no, 4).toUpperCase(); if (!/^[A-Z0-9]{1,4}$/.test(key)) return fail("Table number: up to 4 letters/numbers"); }
      else key = (clean(String(row.name ?? row.title ?? "item"), 30).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "item") + "-" + rand(3).toLowerCase();
      for (const [f, spec] of Object.entries(E.fields) as [string, any][]) if (spec.req && row[f] == null) return fail(`${spec.label} is required`);
      const { error } = await (db.from(E.table) as any).insert({ ...row, [E.key]: key });
      if (error) return fail(error.code === "23505" ? "That already exists" : "Could not save: " + error.message.slice(0, 80));
    } else {
      const { error } = await (db.from(E.table) as any).update(row).eq(E.key, key);
      if (error) return fail("Could not save: " + error.message.slice(0, 80));
    }
    return out({ ok: true, key });
  },
  async manage_delete(b, s) {
    const E = ENT[b.entity]; if (!E || !canManage(s)) return fail("Not allowed", 403);
    if (E.soft) { await (db.from(E.table) as any).update({ [E.soft]: false }).eq(E.key, b.key); return out({ ok: true, hidden: true }); }
    const { error } = await (db.from(E.table) as any).delete().eq(E.key, b.key);
    if (error) return fail(error.code === "23503" ? "It has bookings or orders, so it can't be deleted" : "Could not delete");
    return out({ ok: true });
  },
  async staff_list(_b, s) {
    if (s.role !== "owner") return fail("Only the owner can manage staff", 403);
    const { data } = await db.from("crave_staff").select("id,name,outlet,role,active,created_at").order("outlet").order("name");
    return out({ ok: true, staff: data ?? [] });
  },
  async staff_save(b, s) {
    if (s.role !== "owner") return fail("Only the owner can manage staff", 403);
    const name = clean(b.name, 40); if (!name) return fail("Enter a name");
    const outlet = ["crave", "outlet-a", "outlet-b"].includes(b.outlet) ? b.outlet : null; if (!outlet) return fail("Pick an outlet");
    const role = ["door", "staff", "manager", "finance", "owner"].includes(b.role) ? b.role : null; if (!role) return fail("Pick a role");
    if (b.id) {
      if (b.id === s.id && (b.active === false || role !== "owner")) return fail("You can't remove your own owner access");
      await db.from("crave_staff").update({ name, outlet, role, active: b.active !== false }).eq("id", b.id);
      if (b.active === false) await db.from("crave_sessions").delete().eq("staff_id", b.id);
      return out({ ok: true });
    }
    const pin = await newPin();
    const { data, error } = await db.from("crave_staff").insert({ name, outlet, role, pin_hash: await sha("crave-staff:" + pin) }).select("id").single();
    if (error) return fail("Could not add staff");
    return out({ ok: true, id: data.id, pin });
  },
  async staff_pin_reset(b, s) {
    if (s.role !== "owner") return fail("Only the owner can reset PINs", 403);
    const pin = await newPin();
    await db.from("crave_staff").update({ pin_hash: await sha("crave-staff:" + pin) }).eq("id", b.id);
    await db.from("crave_sessions").delete().eq("staff_id", b.id);
    return out({ ok: true, pin });
  },
  async today(b, s) {
    await db.rpc("crave_release_noshows");
    const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : today();
    const { data } = await db.from("crave_orders").select("id,kind,name,phone,event,event_date,slot,qty,total,table_no,status,checked_in_at,wa_status,email_status").eq("event_date", date).neq("status", "cancelled").order("slot");
    const rows = (data ?? []).map((r: any) => boss(s) ? r : { ...r, phone: r.phone.slice(0, 2) + "xxxxx" + r.phone.slice(7) });
    return out({ ok: true, date, orders: rows });
  },
  async report(b, s) {
    if (!["owner", "finance"].includes(s.role)) return fail("Only owner and finance can see reports", 403);
    const from = /^\d{4}-\d{2}-\d{2}$/.test(b.from) ? b.from : today().slice(0, 8) + "01";
    const to = /^\d{4}-\d{2}-\d{2}$/.test(b.to) ? b.to : today();
    const end = new Date(new Date(to + "T00:00:00+05:30").getTime() + 864e5).toISOString(), start = new Date(from + "T00:00:00+05:30").toISOString();
    const [{ data: pts }, { data: wal }, { data: ord }, { data: outlets }, { data: st }] = await Promise.all([
      db.from("crave_points").select("*").gte("created_at", start).lt("created_at", end).order("created_at", { ascending: false }),
      db.from("crave_wallet").select("*").gte("created_at", start).lt("created_at", end).order("created_at", { ascending: false }),
      db.from("crave_orders").select("id,kind,name,event,event_date,qty,total,status,checked_in_at,created_at").gte("created_at", start).lt("created_at", end),
      db.from("crave_outlets").select("*"), db.from("crave_staff").select("id,name")]);
    const sn: Record<string, string> = {}; (st ?? []).forEach((x: any) => sn[x.id] = x.name);
    const by = (outlets ?? []).map((o: any) => {
      const p = (pts ?? []).filter((r: any) => r.outlet === o.id), w = (wal ?? []).filter((r: any) => r.outlet === o.id);
      return { outlet: o.id, name: o.name, bills: p.filter((r: any) => r.kind === "earn").length,
        billed: p.filter((r: any) => r.kind === "earn").reduce((a: number, r: any) => a + (r.bill_amount ?? 0), 0),
        points_given: p.filter((r: any) => r.kind === "earn").reduce((a: number, r: any) => a + r.points, 0),
        points_redeemed: -p.filter((r: any) => r.kind === "redeem").reduce((a: number, r: any) => a + r.points, 0),
        wallet_in: w.filter((r: any) => r.kind === "topup").reduce((a: number, r: any) => a + r.amount, 0),
        wallet_out: w.filter((r: any) => r.kind === "deduct").reduce((a: number, r: any) => a + r.amount, 0) };
    });
    const { data: liab } = await db.from("crave_points").select("points");
    const { data: wliab } = await db.from("crave_wallet").select("kind,amount");
    const [{ data: vs }, { data: ms }] = await Promise.all([
      db.from("crave_vouchers").select("kind,paid,value,status,redeemed_at,created_at").gte("created_at", start).lt("created_at", end),
      db.from("crave_memberships").select("tier,amount").gte("created_at", start).lt("created_at", end)]);
    const { data: vopen } = await db.from("crave_vouchers").select("remaining").eq("status", "active").gte("valid_until", today());
    return out({ ok: true, from, to, by_outlet: by,
      vouchers: { sold: (vs ?? []).length, revenue: (vs ?? []).reduce((a: number, r: any) => a + r.paid, 0), cover: (vs ?? []).filter((r: any) => r.kind === "cover").length, outstanding: (vopen ?? []).reduce((a: number, r: any) => a + (r.remaining ?? 0), 0) },
      memberships: { sold: (ms ?? []).filter((r: any) => r.amount > 0).length, revenue: (ms ?? []).reduce((a: number, r: any) => a + r.amount, 0) },
      tickets: { orders: (ord ?? []).filter((r: any) => r.kind === "pass").length, sold: (ord ?? []).filter((r: any) => r.kind === "pass").reduce((a: number, r: any) => a + r.qty, 0), revenue: (ord ?? []).filter((r: any) => r.kind === "pass").reduce((a: number, r: any) => a + r.total, 0) },
      bookings: { made: (ord ?? []).filter((r: any) => r.kind === "booking").length, arrived: (ord ?? []).filter((r: any) => r.kind === "booking" && r.checked_in_at).length },
      points_outstanding: (liab ?? []).reduce((a: number, r: any) => a + r.points, 0),
      wallet_outstanding: (wliab ?? []).reduce((a: number, r: any) => a + (r.kind === "deduct" ? -r.amount : r.amount), 0),
      ledger: [...(pts ?? []).map((r: any) => ({ at: r.created_at, type: "points " + r.kind, outlet: r.outlet, phone: r.phone, amount: r.bill_amount, points: r.points, ref: r.bill_ref, staff: sn[r.staff_id] ?? "" })),
               ...(wal ?? []).map((r: any) => ({ at: r.created_at, type: "wallet " + r.kind, outlet: r.outlet, phone: r.phone, amount: r.amount, points: null, ref: r.method, staff: sn[r.staff_id] ?? "website" }))]
        .sort((a, b2) => b2.at.localeCompare(a.at)).slice(0, 300) });
  },
};

async function hooks(req: Request, hook: string): Promise<Response> {
  if (hook === "razorpay") {
    const sec = Deno.env.get("RAZORPAY_WEBHOOK_SECRET"); if (!sec || req.method !== "POST") return new Response("off", { status: 503 });
    const raw = await req.text();
    if (!safeEq(await hmacHex(sec, raw), req.headers.get("x-razorpay-signature") ?? "")) return new Response("bad signature", { status: 401 });
    const ev = JSON.parse(raw);
    const pm = ev?.payload?.payment?.entity;
    if ((ev.event === "payment.captured" || ev.event === "order.paid") && pm?.order_id) await fulfil(pm.order_id, pm.id);
    if (ev.event === "refund.failed") await alert("payment", `Razorpay refund failed: ${ev?.payload?.refund?.entity?.id ?? ""}`);
    return new Response("ok");
  }
  if (hook === "whatsapp") {
    const u = new URL(req.url);
    if (req.method === "GET") {
      const ok = u.searchParams.get("hub.mode") === "subscribe" && u.searchParams.get("hub.verify_token") === Deno.env.get("WA_VERIFY_TOKEN");
      return new Response(ok ? (u.searchParams.get("hub.challenge") ?? "") : "forbidden", { status: ok ? 200 : 403 });
    }
    const raw = await req.text();
    const appSecret = Deno.env.get("WA_APP_SECRET");
    if (appSecret && !safeEq("sha256=" + await hmacHex(appSecret, raw), req.headers.get("x-hub-signature-256") ?? "")) return new Response("bad signature", { status: 401 });
    const j = JSON.parse(raw || "{}");
    for (const en of j.entry ?? []) for (const ch of en.changes ?? []) for (const st of ch.value?.statuses ?? []) {
      const { data: cur } = await db.from("crave_wa_msgs").select("status").eq("wamid", st.id).maybeSingle();
      if (!cur) continue;
      if ((WA_RANK[st.status] ?? 0) < (WA_RANK[cur.status] ?? 0) && st.status !== "failed") continue;
      const e = st.errors?.[0];
      await db.from("crave_wa_msgs").update({ status: st.status, error: e ? waReason(Number(e.code), String(e.title ?? e.message ?? "")) : null, updated_at: new Date().toISOString() }).eq("wamid", st.id);
    }
    for (const en of j.entry ?? []) for (const ch of en.changes ?? []) for (const m of ch.value?.messages ?? []) {
      { const pi = phoneOf(m.from); if (pi) {
        const at = new Date(Number(m.timestamp) * 1000 || Date.now()).toISOString();
        const txt = String(m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? m[m.type]?.caption ?? "").slice(0, 2000);
        const nm = String((ch.value?.contacts ?? []).find((c: any) => phoneOf(c.wa_id) === pi)?.profile?.name ?? "").slice(0, 60);
        const { data: th } = await db.from("crave_wa_inbox").select("unread,name").eq("phone", pi).maybeSingle();
        await db.from("crave_wa_inbox").upsert({ phone: pi, last_in_at: at, last_at: at, last_chat_at: at, last_dir: "in", last_text: (txt || `[${m.type}]`).slice(0, 200), unread: (th?.unread ?? 0) + 1, name: nm || th?.name || null });
        const mt = ["image", "video", "audio", "document", "sticker", "location"].includes(m.type) ? m.type : null;
        let murl: string | null = null;
        if (mt && m[mt]?.id) murl = await saveWaMedia(String(m[mt].id), String(m[mt].mime_type ?? ""));
        await db.from("crave_wa_chat").insert({ phone: pi, dir: "in", body: txt || null, media_type: mt, media_url: murl, wamid: m.id, created_at: at });
      } }
      const p = phoneOf(m.from); const t = String(m.text?.body ?? m.button?.text ?? "").trim().toUpperCase();
      if (!p) continue;
      if (/^(STOP|UNSUBSCRIBE|STOP PROMOTIONS)$/.test(t)) { await db.from("crave_wa_optouts").upsert({ phone: p }); await db.from("crave_customers").update({ wa_optin: false }).eq("phone", p); }
      if (/^(START|SUBSCRIBE)$/.test(t)) { await db.from("crave_wa_optouts").delete().eq("phone", p); await db.from("crave_customers").update({ wa_optin: true }).eq("phone", p); }
    }
    return new Response("ok");
  }
  return new Response("not found", { status: 404 });
}

Deno.serve(async (req) => {
  const hook = new URL(req.url).searchParams.get("hook");
  if (hook) { try { return await hooks(req, hook); } catch (e) { console.error("hook", e); return new Response("error", { status: 500 }); } }
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return fail("POST only", 405);
  let b: any; try { b = await req.json(); } catch { return fail("bad json"); }
  const a = String(b?.action ?? "");
  try {
    if (pub[a]) return await pub[a](b, req);
    if (a === "logout") { const t = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, ""); if (/^[0-9a-f]{48}$/.test(t)) await db.from("crave_sessions").delete().eq("token", t); return out({ ok: true }); }
    const s = await session(req);
    if (s?.kind === "staff" && staff[a]) return await staff[a](b, s.staff as Staff);
    if (s?.kind === "customer" && customer[a]) return await customer[a](b, s.phone!);
    if (customer[a]) return fail("Please log in", 401);
    if (staff[a]) return fail("Staff login required", 401);
    if (a === "whoami") return out({ ok: true, session: s });
    return fail("unknown action", 404);
  } catch (e) {
    console.error(a, e);
    await alert("error", `Error in ${a}: ${String((e as Error)?.message ?? e).slice(0, 160)}`);
    return fail("Something went wrong", 500);
  }
});
