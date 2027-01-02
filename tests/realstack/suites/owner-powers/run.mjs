// Owner's powers suite: three things are the school OWNER's (and the super
// admin's), and the owner can allow each one separately to another admin of
// the school (lib/ownerPowers.ts, owner-powers.sql):
//   payouts      Zelle recipient, Stripe account, payment instructions
//   web_address  the school's web address (slug) and its own domain
//   deletion     asking for the school to be deleted
// Every check failed before the feature: any admin could do all three.
//
// Cast (plus seed-core's): Alpha (sA) is owned by adminA; adminA2 and adminA3
// are its other admins; stA staff. adminA (Alpha's owner) and adminA3 are
// also plain admins of Beta (sB), owned by adminB. Gamma (sC) is an empty
// school owned by ownC with admins adC2 and adC3 (for deletion requests).
// sup a platform supervisor with every permission; super; nos an admin
// account with no school.
//
//   node suites/owner-powers/run.mjs [filter]
import { makeCtx } from "../../realctx.mjs";
import { alias, tokenFor, ANON_KEY } from "../../harness.mjs";
import { PGRST } from "../../config.mjs";
import { seedObject as coreSeed } from "../seed-core.mjs";

function seedObject() {
  const S = coreSeed();
  S.schools.push({ id: "sC", name: "Gamma", slug: "gamma", is_active: true });
  S.profiles.push(
    { id: "adminA2", role: "admin", school_id: "sA", first_name: "Abe", last_name: "Second", email: "admina2@x.test" },
    { id: "adminA3", role: "admin", school_id: "sA", first_name: "Cat", last_name: "Third", email: "admina3@x.test" },
    { id: "stA", role: "staff", school_id: "sA", first_name: "Stu", last_name: "Staff", email: "sta@x.test" },
    { id: "ownC", role: "admin", school_id: "sC", first_name: "Gia", last_name: "Owner", email: "ownc@x.test" },
    { id: "adC2", role: "admin", school_id: "sC", first_name: "Gus", last_name: "Second", email: "adc2@x.test" },
    { id: "adC3", role: "admin", school_id: "sC", first_name: "Gil", last_name: "Third", email: "adc3@x.test" },
    { id: "sup", role: "platform_supervisor", school_id: null, first_name: "Sal", last_name: "Sup", email: "sup@x.test" },
    { id: "super", role: "super_admin", school_id: null, first_name: "Sue", last_name: "Per", email: "super@x.test" },
    { id: "nos", role: "admin", school_id: null, first_name: "Nia", last_name: "Nowhere", email: "nos@x.test" },
  );
  return S;
}

const ctx = await makeCtx({
  name: "owner-powers",
  seedObject,
  afterSeed: () => {
    const q = (a) => ctx.A.toU.get(a);
    ctx.sql(`delete from school_owner_power_grants;
             update schools set owner_id = '${q("adminA")}' where id = '${q("sA")}';
             update profiles p set email_verified_at = now(), email_verified_address = lower(au.email) from auth.users au where au.id = p.id and p.role = 'admin';
             update schools set owner_id = '${q("adminB")}' where id = '${q("sB")}';
             update schools set owner_id = '${q("ownC")}' where id = '${q("sC")}';
             update schools set enabled_features = coalesce(enabled_features, '{}'::jsonb) || '{"custom_domain": true}'::jsonb;
             insert into school_memberships (user_id, school_id, role) values ('${q("adminA")}', '${q("sB")}', 'admin'), ('${q("adminA3")}', '${q("sB")}', 'admin')
               on conflict (user_id, school_id) do update set role = excluded.role;
             insert into platform_supervisor_permissions (user_id, permissions)
               select '${q("sup")}', array_agg(distinct p) from (select unnest(permissions) p from platform_supervisor_permissions union select 'schools.view' union select 'users.view') x
               on conflict (user_id) do update set permissions = excluded.permissions;`);
  },
});
const { call, check, expect, ok, show, sql, A, emails } = ctx;
const u = (a) => A.toU.get(a) ?? alias(a);
const one = (q) => sql(q).trim();

const POWERS = ["payouts", "web_address", "deletion"];
const REFUSED = (r) => r.status === 403 && r.json?.code === "owner_power_required";
/** Giving settings with everything but the donation instructions as they are by default. */
const givingBody = (donationInstructions, extra = {}) => ({ sponsorshipEnabled: false, minPercent: 50, sponsorshipMessage: null, donationsEnabled: true, donationMessage: null, donationInstructions, amounts: [2500], currency: "usd", programMinimums: [], ...extra });
const zelleBody = (handle) => ({ enabled: true, recipientName: "School Office", handle, instructions: null });

// Every route that uses one of the three powers. `school` is the school the
// caller is working in (Alpha unless said). Stripe is not configured here, so
// the two Stripe routes answer 503 once the caller is let through.
function actions(school = "sA", tag = "x") {
  const low = (who) => String(who ?? "anon").toLowerCase();
  return {
    payouts: [
      ["Zelle recipient", (who) => call("PUT", "/accounting/zelle/settings", who, zelleBody(`${tag}.${low(who)}@pay.example`))],
      ["payment instructions", (who) => call("PUT", "/accounting/payment-instructions", who, { paymentInstructions: `Pay ${who} (${tag})` })],
      ["Stripe connect", (who) => call("POST", `/schools/${school}/stripe/connect`, who, {})],
      ["Stripe dashboard", (who) => call("POST", `/schools/${school}/stripe/dashboard-link`, who, {})],
      ["donation instructions", (who) => call("PUT", "/giving/settings", who, givingBody(`Give to ${who} (${tag})`))],
    ],
    web_address: [
      ["web address", (who) => call("PUT", `/schools/${school}/branding`, who, { slug: `${tag}-${low(who)}`, tagline: "t" })],
      ["domain request", (who) => call("POST", `/schools/${school}/custom-domain/request`, who, { domain: `${tag}-${low(who)}.example.org` })],
      ["domain verify", (who) => call("POST", `/schools/${school}/custom-domain/verify`, who, {})],
      ["domain remove", (who) => call("DELETE", `/schools/${school}/custom-domain`, who)],
    ],
    deletion: [["deletion request", (who) => call("POST", `/schools/${school}/request-deletion`, who, { reason: "test" })]],
  };
}
// What the routes protect, as one string: nothing here may move when a call is refused.
const state = (school = "sA") =>
  one(`select concat_ws('|', s.slug, coalesce(s.custom_domain, '-'), coalesce(s.custom_domain_status, '-'), coalesce(s.payment_instructions, '-'), coalesce(s.stripe_connect_account_id, '-'),
        coalesce((select zelle_handle from school_payment_methods m where m.school_id = s.id), '-'),
        coalesce((select donation_instructions from school_giving_settings g where g.school_id = s.id), '-'),
        (select count(*) from school_deletion_requests d where d.school_id = s.id))
       from schools s where s.id = '${u(school)}'`);

/** `who` is refused everything in `powers` (and nothing moves); returns the problems found. */
async function refusedAll(who, powers = POWERS, school = "sA", tag = "no") {
  const before = state(school);
  const bad = [];
  for (const p of powers) for (const [name, run] of actions(school, tag)[p]) {
    const r = await run(who);
    if (!(r.status >= 400 && r.status < 500 && r.status !== 404 && r.status !== 409)) bad.push(`${who} ${name}: ${show(r)}`);
  }
  if (state(school) !== before) bad.push(`${who} changed something: ${before} -> ${state(school)}`);
  return bad;
}
/** `who` is let through everything in `powers`; returns the problems found. */
async function allowedAll(who, powers = POWERS, school = "sA", tag = "yes") {
  const bad = [];
  for (const p of powers) for (const [name, run] of actions(school, tag)[p]) {
    const r = await run(who);
    if (r.status === 401 || r.status === 403) bad.push(`${who} ${name}: ${show(r)}`);
  }
  return bad;
}
const grant = (by, school, who, power, allowed = true) => call("PUT", `/schools/${school}/owner-powers/${who}`, by, { power, allowed });
const grantsOf = (who, school = "sA") => one(`select coalesce(string_agg(power, ',' order by power), '-') from school_owner_power_grants where user_id = '${u(who)}' and school_id = '${u(school)}'`);
const none = (bad, what) => expect(bad.length === 0, `${what}: ${bad.join(" || ")}`);

await check("default: the owner and the super admin can, an admin who was not allowed can't do any of the three (and their other settings still save)", async () => {
  expect(one(`select count(*) from school_owner_power_grants`) === "0", "somebody holds a grant by default");
  none(await refusedAll("adminA2"), "admin without a grant");
  none(await refusedAll("adminA3"), "another admin without a grant");
  // Refusals say what is missing.
  const r = await call("PUT", "/accounting/zelle/settings", "adminA2", zelleBody("abe@pay.example"));
  expect(REFUSED(r) && r.json?.power === "payouts", `refusal shape: ${show(r)}`);
  // The same pages still save everything else: branding with the web address unchanged, the school's details.
  const same = await call("PUT", "/schools/sA/branding", "adminA2", { slug: "alpha", tagline: "Learn well" });
  expect(same.status === 200 && same.json?.slug === "alpha" && same.json?.tagline === "Learn well", `branding with the same web address: ${show(same)}`);
  ok(await call("PUT", "/schools/sA/branding", "adminA2", { tagline: "Learn better" }), "branding without a web address");
  ok(await call("PATCH", "/schools/sA", "adminA2", { name: "Alpha", description: "A school", slug: "stolen", custom_domain: "stolen.example.org", payment_instructions: "Pay Abe" }), "school details");
  expect(state().startsWith("alpha|-|"), `PATCH /schools moved an owner's field: ${state()}`);
  ok(await call("GET", "/accounting/zelle/settings", "adminA2"), "admin still reads the Zelle settings");
  ok(await call("GET", "/accounting/payment-instructions", "adminA2"), "admin still reads the payment instructions");
  ok(await call("GET", "/schools/sA/deletion-status", "adminA2"), "admin still reads the deletion status");
  // The owner can.
  none(await allowedAll("adminA", ["payouts", "web_address"]), "owner");
  expect(state().startsWith("yes-admina|"), `owner's web address wasn't saved: ${state()}`);
  expect(/Pay adminA/.test(state()) && /yes\.admina@pay\.example/.test(state()), `owner's payment details weren't saved: ${state()}`);
  // The super admin can (school routes that take the school's id).
  for (const [name, run] of [...actions("sA", "su").web_address, ...actions("sA", "su").payouts.slice(2, 4)]) {
    const s = await run("super");
    expect(s.status !== 401 && s.status !== 403, `super admin ${name}: ${show(s)}`);
  }
  // Deletion, in the empty school: its owner can, its other admins can't.
  none(await refusedAll("adC2", ["deletion"], "sC"), "Gamma admin without a grant");
  const del = await call("POST", "/schools/sC/request-deletion", "ownC", { reason: "closing" });
  expect(del.status === 201, `owner asks for deletion: ${show(del)}`);
});

await check("each power is allowed separately: an admin with one can do that one and neither of the other two", async () => {
  for (const p of ["payouts", "web_address"]) {
    sql(`delete from school_owner_power_grants`);
    ok(await grant("adminA", "sA", "adminA3", p), `owner allows ${p}`);
    expect(grantsOf("adminA3") === p, `grants after allowing ${p}: ${grantsOf("adminA3")}`);
    none(await allowedAll("adminA3", [p], "sA", `g${p[0]}`), `with ${p}`);
    none(await refusedAll("adminA3", POWERS.filter((x) => x !== p), "sA", `r${p[0]}`), `with ${p} only`);
    none(await refusedAll("adminA2", POWERS, "sA", `o${p[0]}`), `the admin who wasn't allowed, while another holds ${p}`);
  }
  expect(/^gw-admina3\|/.test(state()), `the allowed web address wasn't saved: ${state()}`);
  // Deletion, in Gamma.
  ok(await grant("ownC", "sC", "adC2", "deletion"), "owner allows deletion");
  none(await refusedAll("adC2", ["payouts", "web_address"], "sC", "gd"), "with deletion only");
  none(await refusedAll("adC3", POWERS, "sC", "gd3"), "the other Gamma admin");
  const del = await call("POST", "/schools/sC/request-deletion", "adC2", { reason: "closing" });
  expect(del.status === 201, `allowed admin asks for deletion: ${show(del)}`);
  // Withdrawn: gone on the very next request.
  ok(await grant("adminA", "sA", "adminA3", "web_address", false), "owner withdraws");
  none(await refusedAll("adminA3", POWERS, "sA", "after"), "after the owner withdrew it");
});

await check("who can allow: only that school's owner or the super admin; nobody for themselves, nobody passes it on, only a current admin of the school", async () => {
  ok(await grant("adminA", "sA", "adminA3", "payouts"), "owner allows payouts");
  const tries = [
    ["plain admin for another admin", await grant("adminA2", "sA", "adminA3", "deletion")],
    ["plain admin for themselves", await grant("adminA2", "sA", "adminA2", "payouts")],
    ["holder passes it on", await grant("adminA3", "sA", "adminA2", "payouts")],
    ["holder takes another for themselves", await grant("adminA3", "sA", "adminA3", "web_address")],
    ["holder withdraws someone's", await grant("adminA3", "sA", "adminA3", "payouts", false)],
    ["another school's owner", await grant("ownC", "sA", "adminA2", "payouts")],
    ["another school's owner (Beta)", await grant("adminB", "sA", "adminA2", "payouts")],
    ["supervisor", await grant("sup", "sA", "adminA2", "payouts")],
    ["teacher", await grant("tA", "sA", "adminA2", "payouts")],
    ["staff", await grant("stA", "sA", "adminA2", "payouts")],
    ["student", await grant("s1", "sA", "adminA2", "payouts")],
    ["parent", await grant("p1", "sA", "adminA2", "payouts")],
    ["no-school account", await grant("nos", "sA", "adminA2", "payouts")],
    ["signed out", await grant(null, "sA", "adminA2", "payouts")],
  ];
  for (const [what, r] of tries) expect(r.status === 403 || r.status === 401, `${what}: ${show(r)}`);
  expect(grantsOf("adminA2") === "-" && grantsOf("adminA3") === "payouts", `grants moved: A2 ${grantsOf("adminA2")} A3 ${grantsOf("adminA3")}`);
  // The owner: not for themselves, not for someone who isn't an admin here.
  for (const [what, r] of [
    ["owner for themselves", await grant("adminA", "sA", "adminA", "payouts")],
    ["a teacher", await grant("adminA", "sA", "tA", "payouts")],
    ["a staff member", await grant("adminA", "sA", "stA", "web_address")],
    ["an admin of another school", await grant("adminA", "sA", "adC2", "payouts")],
    ["a supervisor", await grant("adminA", "sA", "sup", "payouts")],
    ["nobody", await grant("adminA", "sA", "00000000-0000-4000-8000-000000000000", "payouts")],
    ["an unknown power", await grant("adminA", "sA", "adminA2", "everything")],
    ["no yes or no", await call("PUT", "/schools/sA/owner-powers/adminA2", "adminA", { power: "payouts" })],
  ]) expect(r.status === 400, `${what}: ${show(r)}`);
  sql(`update profiles set is_suspended = true where id = '${u("adminA2")}'`);
  const susp = await grant("adminA", "sA", "adminA2", "payouts");
  expect(susp.status === 400, `a suspended admin: ${show(susp)}`);
  sql(`update profiles set is_suspended = false where id = '${u("adminA2")}'`);
  expect(one(`select count(*) from school_owner_power_grants`) === "1", `grants now: ${one(`select count(*) from school_owner_power_grants`)}`);
  // The owner of Alpha working in Beta (a plain admin there) can't allow anything in either school.
  ok(await call("POST", "/me/active-school", "adminA", { schoolId: "sB" }), "Alpha's owner switches to Beta");
  for (const [what, r] of [["in Beta", await grant("adminA", "sB", "adminA3", "payouts")], ["in Alpha from Beta", await grant("adminA", "sA", "adminA2", "payouts")]])
    expect(r.status === 403, `Alpha's owner while working in Beta, ${what}: ${show(r)}`);
  ok(await call("POST", "/me/active-school", "adminA", { schoolId: "sA" }), "back to Alpha");
  // The super admin can; the database itself refuses a row for someone who isn't an admin of the school.
  ok(await grant("super", "sA", "adminA2", "deletion"), "super admin allows");
  expect(grantsOf("adminA2") === "deletion", `after the super admin: ${grantsOf("adminA2")}`);
  let refused = false;
  try { sql(`insert into school_owner_power_grants (school_id, user_id, power) values ('${u("sA")}', '${u("tA")}', 'payouts')`); } catch { refused = true; }
  expect(refused && grantsOf("tA") === "-", "the database stored a grant for a teacher");
});

await check("two schools: a grant in Alpha is worth nothing in Beta, Alpha's owner is a plain admin in Beta, and neither reaches Alpha from Beta", async () => {
  for (const p of POWERS) ok(await grant("adminA", "sA", "adminA3", p), `owner allows ${p}`);
  ok(await call("POST", "/me/active-school", "adminA3", { schoolId: "sB" }), "holder switches to Beta");
  ok(await call("POST", "/me/active-school", "adminA", { schoolId: "sB" }), "Alpha's owner switches to Beta");
  none(await refusedAll("adminA3", POWERS, "sB", "b3"), "Alpha's holder, in Beta");
  none(await refusedAll("adminA", POWERS, "sB", "ba"), "Alpha's owner, in Beta");
  // Alpha's routes by id, while working in Beta.
  const beforeA = state("sA");
  for (const who of ["adminA3", "adminA"]) for (const p of ["web_address", "deletion"]) for (const [name, run] of actions("sA", "x")[p]) {
    const r = await run(who);
    expect(r.status === 403, `${who} ${name} on Alpha while in Beta: ${show(r)}`);
  }
  for (const who of ["adminA3", "adminA"]) for (const [name, run] of actions("sA", "x").payouts.slice(2)) {
    const r = await run(who);
    expect(r.status === 403, `${who} ${name} on Alpha while in Beta: ${show(r)}`);
  }
  expect(state("sA") === beforeA, `Alpha moved: ${beforeA} -> ${state("sA")}`);
  const mineB = ok(await call("GET", "/schools/sB/owner-powers", "adminA"), "Alpha's owner reads their powers in Beta");
  expect(mineB.canGrant === false && !mineB.admins && POWERS.every((p) => mineB.powers[p] === false), `Alpha's owner in Beta: ${JSON.stringify(mineB)}`);
  // Beta's own owner can; back in Alpha both can again.
  none(await allowedAll("adminB", ["payouts", "web_address"], "sB", "bo"), "Beta's owner");
  ok(await call("POST", "/me/active-school", "adminA3", { schoolId: "sA" }), "holder back to Alpha");
  ok(await call("POST", "/me/active-school", "adminA", { schoolId: "sA" }), "owner back to Alpha");
  none(await allowedAll("adminA3", ["payouts", "web_address"], "sA", "h"), "holder back in Alpha");
  none(await allowedAll("adminA", ["payouts", "web_address"], "sA", "o"), "owner back in Alpha");
});

await check("a grant ends for good when the admin is demoted, removed, suspended or made platform staff: made admin again, they have nothing", async () => {
  const all = async (who, school, by) => { for (const p of POWERS) ok(await grant(by, school, who, p), `allow ${p}`); };
  // Demoted by the owner, then promoted again.
  await all("adminA3", "sA", "adminA");
  ok(await call("PATCH", "/users/adminA3/role", "adminA", { role: "teacher" }), "demote");
  expect(grantsOf("adminA3") === "-", `after the demotion: ${grantsOf("adminA3")}`);
  none(await refusedAll("adminA3", POWERS, "sA", "dem"), "demoted");
  ok(await call("PATCH", "/users/adminA3/role", "adminA", { role: "admin" }), "promote again");
  expect(grantsOf("adminA3") === "-", `after the promotion: ${grantsOf("adminA3")}`);
  none(await refusedAll("adminA3", POWERS, "sA", "pro"), "admin again");
  // Demoted in a school they aren't working in (membership only).
  await all("adminA3", "sA", "adminA");
  ok(await call("POST", "/me/active-school", "adminA3", { schoolId: "sB" }), "switch to Beta");
  expect(grantsOf("adminA3") === "deletion,payouts,web_address", `switching schools dropped the grants: ${grantsOf("adminA3")}`);
  sql(`update school_memberships set role = 'staff' where user_id = '${u("adminA3")}' and school_id = '${u("sA")}'`);
  expect(grantsOf("adminA3") === "-", `after the membership demotion: ${grantsOf("adminA3")}`);
  sql(`update school_memberships set role = 'admin' where user_id = '${u("adminA3")}' and school_id = '${u("sA")}'`);
  ok(await call("POST", "/me/active-school", "adminA3", { schoolId: "sA" }), "back to Alpha");
  none(await refusedAll("adminA3", POWERS, "sA", "mem"), "admin again by membership");
  // Removed from the school, then added back.
  await all("adminA2", "sA", "adminA");
  sql(`delete from school_memberships where user_id = '${u("adminA2")}' and school_id = '${u("sA")}'`);
  expect(grantsOf("adminA2") === "-", `after the removal: ${grantsOf("adminA2")}`);
  sql(`update profiles set school_id = '${u("sA")}', role = 'admin' where id = '${u("adminA2")}'`);
  none(await refusedAll("adminA2", POWERS, "sA", "rem"), "added back as admin");
  // Suspended, then reinstated.
  await all("adminA2", "sA", "adminA");
  sql(`update profiles set is_suspended = true where id = '${u("adminA2")}'`);
  expect(grantsOf("adminA2") === "-", `after the suspension: ${grantsOf("adminA2")}`);
  sql(`update profiles set is_suspended = false where id = '${u("adminA2")}'`);
  await new Promise((r) => setTimeout(r, 100));
  expect(grantsOf("adminA2") === "-", "the grants came back with the account");
  // Made platform staff.
  await all("adC2", "sC", "ownC");
  sql(`update profiles set role = 'platform_supervisor' where id = '${u("adC2")}'`);
  expect(grantsOf("adC2", "sC") === "-", `after becoming platform staff: ${grantsOf("adC2", "sC")}`);
});

await check("how donors are told to give is a payment detail: the owner's say, a confirmed email, the owner told, on record; the rest of the donation settings stay any admin's", async () => {
  const save = (who, text, extra) => call("PUT", "/giving/settings", who, givingBody(text, extra));
  const stored = () => one(`select coalesce((select donation_instructions from school_giving_settings where school_id = '${u("sA")}'), '-')`);
  const notices = () => Number(one(`select count(*) from notifications where type = 'payout_details_changed' and user_id = '${u("adminA")}' and body like '%donors%'`));
  const audit = () => one(`select coalesce(string_agg(performed_by::text, ',' order by created_at), '') from platform_audit_log where action = 'donation_instructions_updated'`);
  sql(`delete from school_giving_settings; delete from school_owner_power_grants; delete from platform_audit_log where action = 'donation_instructions_updated'; delete from notifications where type = 'payout_details_changed'`);
  ok(await save("adminA", "Transfer to the school's account"), "the owner writes them");
  expect(REFUSED(await save("adminA2", "Transfer to Abe's account")), "an admin who was not allowed changed them");
  expect(REFUSED(await save("adminA2", "")), "an admin who was not allowed cleared them");
  expect(stored() === "Transfer to the school's account", "they changed: " + stored());
  ok(await save("adminA2", "Transfer to the school's account", { donationMessage: "Thank you", amounts: [5000] }), "the other donation settings, by any admin");
  expect(one(`select donation_message from school_giving_settings where school_id = '${u("sA")}'`) === "Thank you", "the message wasn't saved");
  await new Promise((r) => setTimeout(r, 300));
  expect(notices() === 0 && audit() === u("adminA"), `before anyone else changed them: ${notices()} notice(s), record ${audit()}`);
  ok(await grant("adminA", "sA", "adminA2", "payouts"), "allow adminA2");
  sql(`update profiles set email_verified_at = null, email_verified_address = null where id = '${u("adminA2")}'`);
  const r = await save("adminA2", "Transfer to our new account");
  expect(r.status === 403 && r.json?.code === "email_unverified", "with no confirmed email: " + show(r));
  sql(`update profiles p set email_verified_at = now(), email_verified_address = lower(au.email) from auth.users au where au.id = p.id and p.id = '${u("adminA2")}'`);
  ok(await save("adminA2", "Transfer to our new account"), "allowed and confirmed");
  await new Promise((r) => setTimeout(r, 300));
  expect(stored() === "Transfer to our new account" && notices() === 1 && audit() === [u("adminA"), u("adminA2")].join(","), `after: ${stored()}, ${notices()} notice(s), record ${audit()}`);
  ok(await grant("adminA", "sA", "adminA2", "payouts", false), "withdraw");
});

await check("both rules at once: payment details need the owner's say AND a confirmed email (the owner, and an admin they allowed)", async () => {
  ok(await grant("adminA", "sA", "adminA2", "payouts"), "allow adminA2");
  const instructions = (who, text) => call("PUT", "/accounting/payment-instructions", who, { paymentInstructions: text });
  const zelle = (who) => call("PUT", "/accounting/zelle/settings", who, { enabled: true, recipientName: "Alpha", handle: "both@alpha.test", instructions: "" });
  const stored = () => one(`select coalesce((select zelle_handle from school_payment_methods where school_id = '${u("sA")}'), '-')`);
  const before = stored();
  sql(`update profiles set email_verified_at = null, email_verified_address = null where id in ('${u("adminA")}', '${u("adminA2")}')`);
  for (const who of ["adminA", "adminA2"]) {
    for (const r of [await instructions(who, "QX_unconfirmed"), await zelle(who)]) expect(r.status === 403 && r.json?.code === "email_unverified", `${who} with no confirmed email: ${show(r)}`);
  }
  expect(stored() === before, "the Zelle recipient changed: " + stored());
  // A confirmed email alone isn't enough: adminA3 was never allowed.
  for (const r of [await instructions("adminA3", "QX_notallowed"), await zelle("adminA3")]) expect(r.status === 403 && r.json?.code !== "email_unverified", `adminA3 (confirmed, not allowed): ${show(r)}`);
  sql(`update profiles p set email_verified_at = now(), email_verified_address = lower(au.email) from auth.users au where au.id = p.id and p.id in ('${u("adminA")}', '${u("adminA2")}')`);
  for (const who of ["adminA", "adminA2"]) { ok(await instructions(who, `By ${who}`), `${who} instructions`); ok(await zelle(who), `${who} zelle`); }
});

await check("a new owner: everything the previous owner allowed ends, the previous owner is a plain admin, and a school with no owner is the super admin's only", async () => {
  for (const p of POWERS) ok(await grant("adminA", "sA", "adminA3", p), `allow ${p}`);
  ok(await grant("adminA", "sA", "adminA2", "payouts"), "allow the future owner");
  // The database step of a transfer (suites/ownership-transfer covers the routes).
  const moved = sql(`select public.override_ownership_transfer('${u("sA")}', '${u("adminA2")}', '${u("super")}')`);
  expect(/"ok": ?true/.test(moved), `transfer: ${moved}`);
  expect(one(`select count(*) from school_owner_power_grants where school_id = '${u("sA")}'`) === "0", `grants after the transfer: ${grantsOf("adminA3")} / ${grantsOf("adminA2")}`);
  none(await refusedAll("adminA3", POWERS, "sA", "t3"), "the previous owner's holder");
  none(await refusedAll("adminA", POWERS, "sA", "ta"), "the previous owner");
  const old = await grant("adminA", "sA", "adminA3", "payouts");
  expect(old.status === 403, `the previous owner still allows: ${show(old)}`);
  none(await allowedAll("adminA2", ["payouts", "web_address"], "sA", "new"), "the new owner");
  ok(await grant("adminA2", "sA", "adminA", "web_address"), "the new owner allows the previous one");
  // Any other path that changes the owner (the hand-over a helper is adding, the console, a purge).
  sql(`update schools set owner_id = '${u("adminA3")}' where id = '${u("sA")}'`);
  expect(grantsOf("adminA") === "-", `grants after a database owner change: ${grantsOf("adminA")}`);
  // No owner at all.
  ok(await grant("adminA3", "sA", "adminA2", "payouts"), "allow, then lose the owner");
  sql(`update schools set owner_id = null where id = '${u("sA")}'`);
  expect(one(`select count(*) from school_owner_power_grants where school_id = '${u("sA")}'`) === "0", "grants survived the owner going");
  for (const who of ["adminA", "adminA2", "adminA3"]) none(await refusedAll(who, POWERS, "sA", `n${who.slice(-1)}`), `${who} with no owner`);
  const g = await grant("adminA3", "sA", "adminA2", "payouts");
  expect(g.status === 403, `an admin allows in an ownerless school: ${show(g)}`);
  const sg = await grant("super", "sA", "adminA2", "payouts");
  expect(sg.status === 409 && sg.json?.code === "no_owner", `super admin allows in an ownerless school: ${show(sg)}`);
  const s = await call("PUT", "/schools/sA/branding", "super", { slug: "alpha-by-platform" });
  expect(s.status === 200 && state().startsWith("alpha-by-platform|"), `super admin in an ownerless school: ${show(s)}`);
});

await check("everyone else: supervisor, teacher, staff, student, parent, a no-school account, another school's owner and a signed-out visitor get none of the three", async () => {
  for (const p of POWERS) ok(await grant("adminA", "sA", "adminA3", p), `allow ${p}`);
  for (const who of ["sup", "tA", "stA", "s1", "p1", "nos", "adminB", "ownC", null]) {
    const before = state();
    for (const p of POWERS) for (const [name, run] of actions("sA", "e")[p]) {
      // Routes without the school in the path act on the caller's own school: only Alpha's people count here.
      if (!/Stripe|web address|domain|deletion/.test(name) && ["adminB", "ownC"].includes(who)) continue;
      const r = await run(who);
      expect(r.status >= 400 && r.status < 500 && r.status !== 404 && r.status !== 409, `${who ?? "signed out"} ${name}: ${show(r)}`);
    }
    expect(state() === before, `${who ?? "signed out"} changed Alpha: ${before} -> ${state()}`);
    const view = await call("GET", "/schools/sA/owner-powers", who);
    expect(view.status === 403 || view.status === 401, `${who ?? "signed out"} reads who holds what: ${show(view)}`);
  }
});

await check("who sees what: the owner gets each admin with three switches; an admin gets only their own three answers", async () => {
  ok(await grant("adminA", "sA", "adminA3", "web_address"), "allow");
  const o = ok(await call("GET", "/schools/sA/owner-powers", "adminA"), "owner");
  expect(o.canGrant === true && POWERS.every((p) => o.powers[p] === true), `owner's own: ${JSON.stringify(o)}`);
  expect(o.admins?.length === 2 && o.admins.every((a) => ![u("adminA"), "adminA"].includes(a.userId)), `owner's list: ${JSON.stringify(o.admins)}`);
  const a3 = o.admins.find((a) => [u("adminA3"), "adminA3"].includes(a.userId));
  expect(a3 && a3.powers.web_address === true && a3.powers.payouts === false && a3.powers.deletion === false, `the holder's row: ${JSON.stringify(a3)}`);
  const mine = ok(await call("GET", "/schools/sA/owner-powers", "adminA3"), "holder");
  expect(mine.canGrant === false && mine.admins === undefined && mine.powers.web_address === true && mine.powers.payouts === false && mine.powers.deletion === false, `holder's view: ${JSON.stringify(mine)}`);
  const plain = ok(await call("GET", "/schools/sA/owner-powers", "adminA2"), "plain admin");
  expect(plain.canGrant === false && plain.admins === undefined && POWERS.every((p) => plain.powers[p] === false), `plain admin's view: ${JSON.stringify(plain)}`);
  expect(!JSON.stringify(plain).includes(u("adminA3")) && !/adminA3|Cat|Third/.test(JSON.stringify(plain)), "a plain admin learns who holds what");
  const sup = ok(await call("GET", "/schools/sA/owner-powers", "super"), "super admin");
  expect(sup.canGrant === true && sup.admins?.length === 2, `super admin's view: ${JSON.stringify(sup)}`);
});

await check("View school (read only), View-as and Test Mode: none of them carries one of the three", async () => {
  for (const p of POWERS) ok(await grant("adminA", "sA", "adminA3", p), `allow ${p}`);
  // Read-only view of the school by the super admin: nothing can be changed, and the page shows it as not allowed.
  const started = await call("POST", "/super-admin/schools/sA/view", "super", {});
  const token = started.json?.token;
  expect(started.status < 300 && token, `view session: ${show(started)}`);
  const V = { "X-View-Session": token };
  const before = state();
  for (const [what, r] of [
    ["web address", await call("PUT", "/schools/sA/branding", "super", { slug: "viewed" }, V)],
    ["Zelle", await call("PUT", "/accounting/zelle/settings", "super", zelleBody("view@pay.example"), V)],
    ["instructions", await call("PUT", "/accounting/payment-instructions", "super", { paymentInstructions: "view" }, V)],
    ["Stripe", await call("POST", "/schools/sA/stripe/connect", "super", {}, V)],
    ["domain", await call("POST", "/schools/sA/custom-domain/request", "super", { domain: "viewed.example.org" }, V)],
    ["deletion", await call("POST", "/schools/sA/request-deletion", "super", {}, V)],
    ["allow", await call("PUT", "/schools/sA/owner-powers/adminA2", "super", { power: "payouts", allowed: true }, V)],
  ]) expect(r.status === 403, `in a read-only view, ${what}: ${show(r)}`);
  expect(state() === before && grantsOf("adminA2") === "-", `the read-only view changed something: ${state()}`);
  const seen = await call("GET", "/schools/sA/owner-powers", "super", undefined, V);
  expect(seen.status === 200 && seen.json?.canGrant === false && POWERS.every((p) => seen.json.powers[p] === false), `the read-only view's answer: ${show(seen)}`);
  // View-as / Test Mode: a tester with admin test access gets no session of an admin who holds a power.
  sql(`update profiles set test_mode_enabled = true, test_mode_admin_access = true where id = '${u("s2")}'`);
  ok(await grant("adminA", "sA", "adminA2", "deletion"), "allow one power to a one-school admin");
  const holder = await call("POST", "/admin/impersonate/adminA2", "s2", {});
  expect(holder.status === 403 && holder.json?.code === "owner_power_holder", `tester views as a holder: ${show(holder)}`);
  const owner = await call("POST", "/admin/impersonate/adminA", "s2", {});
  expect(owner.status === 403, `tester views as the owner: ${show(owner)}`);
  // ...and a plain admin's session (which the tester may have) carries none of them.
  ok(await grant("adminA", "sA", "adminA2", "deletion", false), "withdraw");
  const plainAdmin = await call("POST", "/admin/impersonate/adminA2", "s2", {});
  expect(plainAdmin.status !== 403, `control, tester views as a plain admin: ${show(plainAdmin)}`);
  none(await refusedAll("adminA2", POWERS, "sA", "tm"), "a plain admin's session");
  // Test Mode on the holder's own account changes nothing either way: the tester account itself has no power.
  none(await refusedAll("s2", POWERS, "sA", "ts"), "the tester's own session");
});

await check("straight to the database: no browser role reads or writes the grants, or the columns the three powers protect", async () => {
  ok(await grant("adminA", "sA", "adminA3", "payouts"), "allow");
  const rest = (who, method, p, body) =>
    fetch(`${PGRST}/${p}`, {
      method,
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${who ? tokenFor(u(who)) : ANON_KEY}`, "Content-Type": "application/json", Prefer: "return=representation" },
      body: body ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({ status: r.status, text: await r.text() }));
  const before = state();
  for (const who of ["adminA", "adminA2", "adminA3", "tA", "s1", "p1", "sup", "nos", null]) {
    const name = who ?? "anon";
    const read = await rest(who, "GET", "school_owner_power_grants?select=*");
    expect(read.status >= 400 || read.text.trim() === "[]", `${name} reads the grants: ${read.status} ${read.text.slice(0, 120)}`);
    for (const [what, r] of [
      ["inserts a grant", await rest(who, "POST", "school_owner_power_grants", { school_id: u("sA"), user_id: u("adminA2"), power: "deletion" })],
      ["updates a grant", await rest(who, "PATCH", `school_owner_power_grants?school_id=eq.${u("sA")}`, { user_id: u("adminA2") })],
      ["deletes a grant", await rest(who, "DELETE", `school_owner_power_grants?school_id=eq.${u("sA")}`)],
      ["sets the web address", await rest(who, "PATCH", `schools?id=eq.${u("sA")}`, { slug: "direct" })],
      ["sets the domain", await rest(who, "PATCH", `schools?id=eq.${u("sA")}`, { custom_domain: "direct.example.org", custom_domain_status: "verified" })],
      ["sets the Stripe account", await rest(who, "PATCH", `schools?id=eq.${u("sA")}`, { stripe_connect_account_id: "acct_direct" })],
      ["sets the payment instructions", await rest(who, "PATCH", `schools?id=eq.${u("sA")}`, { payment_instructions: "direct" })],
      ["takes the school", await rest(who, "PATCH", `schools?id=eq.${u("sA")}`, { owner_id: who ? u(who) : null })],
      ["sets the Zelle recipient", await rest(who, "POST", "school_payment_methods", { school_id: u("sA"), zelle_enabled: true, zelle_handle: "direct@pay.example" })],
      ["asks for deletion", await rest(who, "POST", "school_deletion_requests", { school_id: u("sA"), school_name: "Alpha", requested_by: who ? u(who) : null, status: "pending" })],
    ]) expect(r.status >= 400 || r.text.trim() === "[]", `${name} ${what}: ${r.status} ${r.text.slice(0, 120)}`);
  }
  expect(state() === before, `the database moved: ${before} -> ${state()}`);
  expect(grantsOf("adminA3") === "payouts" && grantsOf("adminA2") === "-" && one(`select owner_id from schools where id = '${u("sA")}'`) === u("adminA"), "grants or owner moved");
});

await check("on the record: every allow and withdrawal is in the audit log and the admin is told; the owner is told when an allowed admin uses a power", async () => {
  const audit = (action) => JSON.parse(one(`select coalesce(json_agg(json_build_object('by', performed_by, 'target', target_id, 'meta', metadata)), '[]') from platform_audit_log where action = '${action}'`));
  const notes = (type) => JSON.parse(one(`select coalesce(json_agg(json_build_object('to', user_id, 'title', title, 'body', body) order by created_at), '[]') from notifications where type = '${type}'`));
  emails.length = 0;
  ok(await grant("adminA", "sA", "adminA3", "web_address"), "allow");
  ok(await grant("adminA", "sA", "adminA3", "web_address"), "allow again (no second row)");
  expect(grantsOf("adminA3") === "web_address", `after allowing twice: ${grantsOf("adminA3")}`);
  const g = audit("owner_power_granted");
  expect(g.length >= 1 && g.every((x) => x.by === u("adminA") && x.target === u("adminA3") && x.meta?.power === "web_address" && x.meta?.schoolId === u("sA")), `audit of the grant: ${JSON.stringify(g)}`);
  const told = notes("owner_power_granted");
  expect(told.length >= 1 && told.every((n) => n.to === u("adminA3") && /Alpha/.test(n.title) && /web address/i.test(n.body)), `the admin was told: ${JSON.stringify(told)}`);
  // The allowed admin changes the web address and asks for a domain: the owner hears of both; their own changes are silent.
  ok(await call("PUT", "/schools/sA/branding", "adminA3", { slug: "alpha-moved" }), "holder changes the web address");
  await new Promise((r) => setTimeout(r, 300));
  let used = notes("school_web_address_changed");
  expect(used.length === 1 && used[0].to === u("adminA") && /Cat Third/.test(used[0].body) && /alpha-moved/.test(used[0].body), `owner told of the web address: ${JSON.stringify(used)}`);
  expect(audit("school_web_address_changed").some((x) => x.by === u("adminA3") && x.meta?.to === "alpha-moved" && x.meta?.from === "alpha"), `audit of the web address: ${JSON.stringify(audit("school_web_address_changed"))}`);
  expect(emails.some((e) => /admina@x\.test/i.test(String(e.to))), `owner e-mailed: ${JSON.stringify(emails.map((e) => e.to))}`);
  ok(await call("POST", "/schools/sA/custom-domain/request", "adminA3", { domain: "moved.example.org" }), "holder asks for a domain");
  await new Promise((r) => setTimeout(r, 300));
  used = notes("school_web_address_changed");
  expect(used.length === 2 && used[1].to === u("adminA") && /moved\.example\.org/.test(used[1].body), `owner told of the domain: ${JSON.stringify(used)}`);
  ok(await call("PUT", "/schools/sA/branding", "adminA", { slug: "alpha-mine" }), "owner changes the web address");
  ok(await call("PUT", "/schools/sA/branding", "adminA3", { slug: "alpha-mine", tagline: "same address" }), "holder saves with the same web address");
  await new Promise((r) => setTimeout(r, 300));
  expect(notes("school_web_address_changed").length === 2, `a notice for the owner's own change or an unchanged address: ${JSON.stringify(notes("school_web_address_changed"))}`);
  // Payouts by an allowed admin: the payout notice still goes out, for the instructions too.
  ok(await grant("adminA", "sA", "adminA3", "payouts"), "allow payouts");
  ok(await call("PUT", "/accounting/zelle/settings", "adminA3", zelleBody("cat@pay.example")), "holder sets the Zelle recipient");
  ok(await call("PUT", "/accounting/payment-instructions", "adminA3", { paymentInstructions: "Pay at the desk" }), "holder sets the instructions");
  await new Promise((r) => setTimeout(r, 300));
  const pay = notes("payout_details_changed");
  expect(pay.length === 2 && pay.every((n) => n.to === u("adminA")) && /cat@pay\.example/.test(pay[0].body) && /instructions/i.test(pay[1].body), `payout notices: ${JSON.stringify(pay)}`);
  // The QR code says where to pay too: changed alone, the owner hears of it, and so can the note (decided 2026-12-30). Saving the same again is silent.
  const scan = zelleBody("cat@pay.example");
  sql(`update school_payment_methods set zelle_qr_url = 'https://files.example/old.png' where school_id = '${u("sA")}'`);
  ok(await call("PUT", "/accounting/zelle/settings", "adminA3", { ...scan, qrUrl: null }), "holder takes the QR code off");
  await new Promise((r) => setTimeout(r, 300));
  ok(await call("PUT", "/accounting/zelle/settings", "adminA3", { ...scan, instructions: "Send it to my cousin" }), "holder changes the note");
  await new Promise((r) => setTimeout(r, 300));
  ok(await call("PUT", "/accounting/zelle/settings", "adminA3", { ...scan, instructions: "Send it to my cousin" }), "the same again");
  await new Promise((r) => setTimeout(r, 300));
  const shown = notes("payout_details_changed").slice(2);
  expect(shown.length === 2 && shown.every((n) => n.to === u("adminA")) && /QR code/.test(shown[0].body) && /changed the note/.test(shown[1].body), `notices of the QR code and the note: ${JSON.stringify(shown)}`);
  // A deletion request by an allowed admin (Gamma).
  ok(await grant("ownC", "sC", "adC2", "deletion"), "allow deletion");
  const del = await call("POST", "/schools/sC/request-deletion", "adC2", { reason: "closing" });
  expect(del.status === 201, `holder asks for deletion: ${show(del)}`);
  await new Promise((r) => setTimeout(r, 300));
  const dn = notes("school_deletion_requested_by_admin");
  expect(dn.length === 1 && dn[0].to === u("ownC") && /Gus Second/.test(dn[0].body) && /Gamma/.test(dn[0].body), `owner told of the deletion request: ${JSON.stringify(dn)}`);
  // Withdrawn: audited, and the admin is told.
  ok(await grant("adminA", "sA", "adminA3", "web_address", false), "withdraw");
  const rv = audit("owner_power_revoked");
  expect(rv.length === 1 && rv[0].by === u("adminA") && rv[0].target === u("adminA3") && rv[0].meta?.power === "web_address", `audit of the withdrawal: ${JSON.stringify(rv)}`);
  const rn = notes("owner_power_revoked");
  expect(rn.length === 1 && rn[0].to === u("adminA3"), `the admin was told of the withdrawal: ${JSON.stringify(rn)}`);
});

process.exit(ctx.finish() ? 1 : 0);
