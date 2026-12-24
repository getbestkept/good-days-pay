// Good Day's Pay server: records invoice opens, sends phone notifications, and sends payment reminders once a day.
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const APP = "https://getbestkept.github.io/good-days-pay/";
const env = (k: string) => Deno.env.get(k) ?? "";
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, authorization, apikey, x-client-info", "access-control-allow-methods": "GET, POST, OPTIONS" };
const out = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "content-type": "application/json", "cache-control": "no-store" } });
const must = <T>({ data, error }: { data: T; error: unknown }) => { if (error) throw error; return data; };
const mailReady = () => !!(env("RESEND_API_KEY") && env("MAIL_FROM"));
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const money = (c: number) => "$" + (c / 100).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const longD = (s: string) => new Date(s + "T00:00:00Z").toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
export const sydney = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" });
export const addDays = (s: string, n: number) => new Date(Date.parse(s + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

// The notification keys are made here once and never leave the server.
async function vapid() {
  const read = async () => must(await db.from("app_secrets").select("value").eq("name", "vapid").maybeSingle()) as { value: string } | null;
  let r = await read();
  if (!r) { await db.from("app_secrets").insert({ name: "vapid", value: JSON.stringify(webpush.generateVAPIDKeys()) }); r = await read(); }
  return JSON.parse(r!.value) as { publicKey: string; privateKey: string };
}
async function push(user: string, title: string, body: string, invoice: string) {
  const subs = must(await db.from("push_subs").select("endpoint,keys").eq("user_id", user).limit(20)) as { endpoint: string; keys: { p256dh: string; auth: string } }[];
  if (!subs.length) return;
  const k = await vapid();
  await Promise.all(subs.map(async (s) => {
    try {
      const q = webpush.generateRequestDetails(s, JSON.stringify({ title, body, invoice }), { vapidDetails: { subject: APP, ...k }, TTL: 86400 });
      const r = await fetch(q.endpoint, { method: "POST", headers: q.headers as Record<string, string>, body: q.body as BodyInit, signal: AbortSignal.timeout(8000) });
      await r.body?.cancel();
      if (r.status === 404 || r.status === 410) await db.from("push_subs").delete().eq("endpoint", s.endpoint);
    } catch (e) { console.error("push", (e as Error).message); }
  }));
}

type Rem = { user_id: string; invoice_id: string; dates: string[]; sent: string[]; data: { client: string; to: string; name: string; from: string; reply: string; number: string; amount: number; due: string; payKey: string; pay: [string, string][]; link?: string } };
export function letter(d: Rem["data"], today: string) {
  const late = Math.round((Date.parse(today) - Date.parse(d.due)) / 864e5);
  const when = late > 0 ? `was due on ${longD(d.due)}` : late === 0 ? "is due today" : `is due on ${longD(d.due)}`;
  const line = `This is a friendly reminder that invoice ${d.number} for ${money(d.amount)} ${when}.`, paid = "If you have already paid, thank you, and please ignore this message.";
  const link = d.link && /^[0-9a-f-]{36}$/.test(d.link) ? `${APP}i/?i=${d.link}` : "";
  const text = [`Hi ${d.name},`, line, ...(link ? [`See the invoice: ${link}`] : []), ...(d.pay.length ? ["How to pay:\n" + d.pay.map(([a, b]) => `${a}: ${b}`).join("\n")] : []), paid, `Thank you,\n${d.from}`].join("\n\n");
  const p = (s: string) => `<p style="margin:0 0 16px">${s}</p>`;
  const html = `<div style="font:16px/1.5 Arial,sans-serif;color:#16243c;max-width:520px">${p(`Hi ${esc(d.name)},`)}${p(esc(line))}${link ? p(`<a href="${link}" style="display:inline-block;background:#2857a4;color:#fff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:12px">See the invoice</a>`) : ""}${d.pay.length ? `<table style="background:#e9f1fa;border-radius:12px;padding:12px 16px;margin:0 0 16px">${d.pay.map(([a, b]) => `<tr><td style="padding:2px 16px 2px 0;color:#52637d">${esc(a)}</td><td style="font-weight:bold">${esc(b)}</td></tr>`).join("")}</table>` : ""}${p(paid)}${p(`Thank you,<br>${esc(d.from)}`)}</div>`;
  return { subject: `Reminder: invoice ${d.number} from ${d.from}`.replace(/[\r\n]+/g, " "), text, html };
}
async function mail(r: Rem, today: string) {
  const l = letter(r.data, today), from = `${r.data.from.replace(/["<>\r\n\\]/g, "")} via Good Day's Pay`;
  const q = await fetch("https://api.resend.com/emails", { method: "POST", signal: AbortSignal.timeout(15000), headers: { authorization: `Bearer ${env("RESEND_API_KEY")}`, "content-type": "application/json", "idempotency-key": `${r.invoice_id}-${today}` },
    body: JSON.stringify({ from: `"${from}" <${env("MAIL_FROM")}>`, to: [r.data.to], ...(r.data.reply ? { reply_to: r.data.reply } : {}), ...l }) });
  if (!q.ok) throw new Error(`mail ${q.status} ${(await q.text()).slice(0, 200)}`);
  await q.body?.cancel();
}
const PER_USER = 20, PER_DAY = 80;
async function daily() {
  const today = sydney(), tomorrow = addDays(today, 1), done = { sent: 0, skipped: 0, failed: 0, soon: 0 };
  if (!mailReady()) return { ...done, mail: false };
  const rows = must(await db.from("reminders").select("user_id,invoice_id,dates,sent,data").eq("active", true).overlaps("dates", [today, tomorrow]).limit(1000)) as Rem[];
  for (const r of rows) {
    const d = r.data;
    // never chase someone who has paid: any payment the reminder does not know about stops it
    const { data: key, error } = await db.rpc("pay_key", { u: r.user_id, c: d.client });
    if (error || key !== d.payKey || !(d.amount > 0)) { done.skipped++; continue; }
    if (!r.dates.includes(today)) { await push(r.user_id, `Reminder to ${d.name} tomorrow`, `Invoice ${d.number}, ${money(d.amount)}. If they have paid, record it today and the reminder stops.`, r.invoice_id); done.soon++; continue; }
    if (r.sent.includes(today) || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(d.to)) { done.skipped++; continue; }
    const since = new Date(Date.now() - 864e5).toISOString();
    const mine = await db.from("mail_log").select("id", { count: "exact", head: true }).eq("user_id", r.user_id).gte("at", since), all = await db.from("mail_log").select("id", { count: "exact", head: true }).gte("at", since);
    if ((mine.count ?? PER_USER) >= PER_USER || (all.count ?? PER_DAY) >= PER_DAY) { done.skipped++; continue; }
    // mark it first, so a second run on the same day can never send it twice
    const claim = must(await db.from("reminders").update({ sent: [...r.sent, today] }).eq("user_id", r.user_id).eq("invoice_id", r.invoice_id).eq("active", true).not("sent", "cs", `{${today}}`).select("invoice_id")) as unknown[];
    if (!claim.length) { done.skipped++; continue; }
    try { await mail(r, today); await db.from("mail_log").insert({ user_id: r.user_id, invoice_id: r.invoice_id }); done.sent++; await push(r.user_id, `Reminder sent to ${d.name}`, `Invoice ${d.number}, ${money(d.amount)}`, r.invoice_id); }
    catch (e) { console.error((e as Error).message); await db.from("reminders").update({ sent: r.sent }).eq("user_id", r.user_id).eq("invoice_id", r.invoice_id); await db.from("mail_log").insert({ user_id: r.user_id, invoice_id: r.invoice_id, ok: false }); done.failed++; await push(r.user_id, `Reminder to ${d.name} was not sent`, `Open the app to send it yourself. Invoice ${d.number}`, r.invoice_id); }
  }
  return done;
}

export async function handle(req: Request) {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  try {
    if (req.method === "GET") return out({ mail: mailReady(), key: (await vapid()).publicKey });
    if (req.method !== "POST") return out({ error: "method" }, 405);
    const b = await req.json().catch(() => ({}));
    if (b.act === "daily") {
      const s = must(await db.from("app_secrets").select("value").eq("name", "cron").single()) as { value: string };
      return req.headers.get("x-cron") === s.value ? out(await daily()) : out({ error: "no" }, 403);
    }
    if (b.act === "open" || b.act === "look") {
      if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(b.token ?? "")) return out({ error: "gone" }, 404);
      const l = must(await db.from("invoice_links").select("user_id,invoice_id,path,data").eq("token", b.token).maybeSingle()) as { user_id: string; invoice_id: string; path: string; data: Record<string, unknown> } | null;
      if (!l) return out({ error: "gone" }, 404);
      if (b.act === "open" && must(await db.rpc("record_open", { t: b.token }))) await push(l.user_id, `${l.data.to ?? "Your client"} opened your ${l.data.kind === "quote" ? "quote" : "invoice"}`, `${l.data.number ?? ""}, ${money(Number(l.data.total) || 0)}`, l.invoice_id);
      return out({ ...l.data, pdf: db.storage.from("invoices").getPublicUrl(l.path).data.publicUrl });
    }
    return out({ error: "act" }, 400);
  } catch (e) { console.error((e as Error)?.message ?? e); return out({ error: "server" }, 500); }
}
if (import.meta.main) Deno.serve(handle);
