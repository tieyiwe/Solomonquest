// A stand-in for Stripe for the browser journeys: the API runs in this process,
// so its calls to api.stripe.com are answered here (no network), and a signed
// "checkout.session.completed" can be delivered to the real webhook route.
// (The realstack money suite has the fuller one; this is the part a pay screen needs.)
import http from "node:http";
import https from "node:https";
import crypto from "node:crypto";

const WHSEC = "whsec_ui_test";
export const stripe = { calls: [], sessions: new Map(), refunds: [], refuseRefunds: false };
let seq = 0;
let port = 0;

async function start() {
  if (port) return;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const params = Object.fromEntries(new URLSearchParams(body));
      stripe.calls.push({ method: req.method, path: req.url, account: req.headers["stripe-account"], params });
      seq += 1;
      let out = { id: `obj_${seq}`, object: "unknown" };
      if (req.method === "POST" && req.url === "/v1/checkout/sessions") {
        const metadata = Object.fromEntries(Object.entries(params).filter(([k]) => /^metadata\[/.test(k)).map(([k, v]) => [k.slice(9, -1), v]));
        out = { id: `cs_test_stand_in_${seq}`, object: "checkout.session", status: "open", payment_status: "unpaid", url: `https://checkout.stripe.test/cs_test_stand_in_${seq}`,
          amount_total: Object.entries(params).filter(([k]) => /\[unit_amount\]$/.test(k)).reduce((t, [, v]) => t + Number(v), 0), currency: params["line_items[0][price_data][currency]"], metadata,
          success_url: params.success_url, cancel_url: params.cancel_url, account: req.headers["stripe-account"] };
        stripe.sessions.set(out.id, out);
      } else if (req.url.startsWith("/v1/checkout/sessions/")) out = stripe.sessions.get(req.url.split("/")[4].split("?")[0]) ?? { id: req.url.split("/")[4], object: "checkout.session", status: "open" };
      else if (req.url.startsWith("/v1/payment_intents/")) out = { id: req.url.split("/")[3].split("?")[0], object: "payment_intent", status: "succeeded" };
      else if (req.method === "POST" && req.url === "/v1/refunds") {
        if (stripe.refuseRefunds) { res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: { type: "invalid_request_error", message: "Insufficient funds" } })); return; }
        out = { id: `re_ui${seq}`, object: "refund", amount: Number(params.amount), currency: "usd", status: "succeeded", payment_intent: params.payment_intent, account: req.headers["stripe-account"] };
        stripe.refunds.push(out);
      } else if (req.url.startsWith("/v1/refunds")) out = { object: "list", data: stripe.refunds.filter((r) => r.payment_intent === new URL(req.url, "http://x").searchParams.get("payment_intent")), has_more: false, url: "/v1/refunds" };
      else if (req.url.startsWith("/v1/accounts/")) out = { id: req.url.split("/")[3], object: "account", details_submitted: true, charges_enabled: true, requirements: { currently_due: [] } };
      res.writeHead(200, { "Content-Type": "application/json", "Request-Id": `req_${seq}` });
      res.end(JSON.stringify(out));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  server.unref();
  port = server.address().port;
  const realHttpsRequest = https.request;
  https.request = function (opts, ...rest) {
    if (opts && typeof opts === "object" && !(opts instanceof URL) && opts.host === "api.stripe.com") {
      const req = http.request({ host: "127.0.0.1", port, path: opts.path, method: opts.method, headers: opts.headers }, ...rest);
      req.once("socket", (sock) => (sock.connecting ? sock.once("connect", () => sock.emit("secureConnect")) : setImmediate(() => sock.emit("secureConnect"))));
      return req;
    }
    return realHttpsRequest.call(this, opts, ...rest);
  };
}

/** Card payments exist on the platform from now on (a school still has to be connected). */
export async function stripeOn() {
  await start();
  stripe.calls.length = 0;
  process.env.STRIPE_SECRET_KEY = "sk_test_ui";
  process.env.STRIPE_WEBHOOK_SECRET = WHSEC;
}
export function stripeOff() {
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
}
/** Stripe tells the platform the session was paid, the way it really does (signed). */
export async function paid(apiBase, session) {
  seq += 1;
  const pi = `pi_ui${seq}`;
  const payload = JSON.stringify({ id: `evt_ui${seq}`, object: "event", type: "checkout.session.completed", account: session.account,
    data: { object: { id: session.id, object: "checkout.session", payment_status: "paid", status: "complete", amount_total: session.amount_total, currency: session.currency, payment_intent: pi, metadata: session.metadata } } });
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", WHSEC).update(`${ts}.${payload}`).digest("hex");
  const r = await fetch(`${apiBase}/stripe/webhook`, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": `t=${ts},v1=${sig}` }, body: payload });
  session.status = "complete"; session.payment_status = "paid"; session.payment_intent = pi;
  return r.status;
}
