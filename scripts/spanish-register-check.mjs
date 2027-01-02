#!/usr/bin/env node
// One way of speaking to people in Spanish (the owner's choice): "tú" in the
// app, the help guides, the SOPs and the everyday e-mails; "usted" for
// payments, receipts, accounting, and the letters and pages about money or
// admission. Words that several screens share say neither ("Hay que ...").
// Never both in one text. `node scripts/spanish-register-check.mjs`
//
// It reads every Spanish text next to its English: commands ("Elija"/"Elige"),
// "usted"/"tú", and "su" where the English says "your". What it can't know, a
// person decided: scripts/spanish-register-allow.txt.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB = "artifacts/solomonquest/src/i18n/locales";
const HELP = "artifacts/solomonquest/src/help/locales/es";
const API = "artifacts/api-server/src";

/** Where people are spoken to with "usted" (file name, or file:start of the key). The rest is "tú". */
const USTED = [
  "web/accounting", "web/zelle", "web/receipts", "web/giving", "web/schoolSite", "web/admissionPayments", "web/waitlist",
  "web/student:tuition.", "web/parent:tuition.",
  "api:email.application.", "api:email.apply_code.", "api:email.application_received.", "api:email.enroll_code.", "api:email.enrollment_",
  "api:email.course_enrolled.", "api:email.sponsor_", "api:email.donation_thanks.", "api:email.admission_payment.",
  "api:tuition.", "api:admission.", "api:waitlist.", "api:zelle.", "api:disputes.",
  ...["payment_received", "tuition_", "application_", "payout_changed", "enrollment_", "course_enrolled", "stray_card", "admissions_", "admission_", "donation_", "payment_dispute", "stripe_account"].map((n) => `api:notifications.${n}`),
];
/** Parts of those files that are shown inside a "tú" screen. */
const TU = ["web/admissionPayments:admin.", "web/admissionPayments:refunds.", "web/zelle:fee.admin", "web/giving:ask.", "web/waitlist:admin.", "web/waitlist:schedule."];
/** The server's error texts are shown on both kinds of page: each only has to be one or the other. */
const EITHER = ["errors"];

/** usted/tú: the same command, both ways. */
const PAIRS = `
  abra/abre acceda/accede acepte/acepta active/activa actualice/actualiza actualícelo/actualízalo actívelo/actívalo actívelos/actívalos
  administre/administra agregue/agrega agrupe/agrupa agréguelo/agrégalo ajuste/ajusta ajústelos/ajústalos anote/anota anule/anula anúlelo/anúlalo
  aprenda/aprende apruebe/aprueba apruébela/apruébala apunte/apunta archive/archiva arrastre/arrastra asegure/asegura asegúrese/asegúrate asigne/asigna
  autorice/autoriza avise/avisa avísele/avísale añada/añade añádala/añádela añádalo/añádelo borre/borra busque/busca búsquela/búscala búsquelo/búscalo
  búsquelos/búscalos califique/califica cambie/cambia cancele/cancela comience/comienza compare/compara comparta/comparte complete/completa
  comprima/comprime compruebe/comprueba compártala/compártela compártalo/compártelo comuníquese/comunícate conecte/conecta configure/configura
  configúrela/configúrala confirme/confirma confíe/confía confírmelo/confírmalo conozca/conoce conserve/conserva consiga/consigue construya/construye
  consulte/consulta consúltelo/consúltalo contacte/contacta contáctenos/contáctanos copie/copia corrija/corrige cree/crea créela/créala créelo/créalo
  cuéntenos/cuéntanos cámbielo/cámbialo cópielo/cópialo decida/decide defina/define deje/deja desactive/desactiva descargue/descarga
  descríbalo/descríbelo descubra/descubre descárguelo/descárgalo desmarque/desmarca detenga/detén devuélvalo/devuélvelo diga/di dirija/dirige
  diseñe/diseña divida/divide divídalo/divídelo déjelo/déjalo déselo/dáselo dígale/dile dígales/diles edite/edita edítelo/edítalo ejecute/ejecuta
  elija/elige elimine/elimina elimínelo/elimínalo elíjala/elígela elíjalo/elígelo emita/emite empiece/empieza enseñe/enseña envíe/envía
  envíelas/envíalas envíese/envíate escanee/escanea escriba/escribe escríbala/escríbela escríbale/escríbele escríbalo/escríbelo escríbanos/escríbenos
  espere/espera evalúe/evalúa evite/evita explique/explica explore/explora exporte/exporta filtre/filtra fórmese/fórmate gestione/gestiona guarde/guarda
  guárdela/guárdala hable/habla haga/haz hágala/hazla hágalo/hazlo imagine/imagina imprima/imprime incluya/incluye inclúyalo/inclúyelo indique/indica
  ingrese/ingresa ingréselo/ingrésalo inicie/inicia inscriba/inscribe inscríbase/inscríbete instale/instala intente/intenta introduzca/introduce
  inténtelo/inténtalo invierta/invierte invite/invita invítelo/invítalo lance/lanza lea/lee levante/levanta llame/llama lleve/lleva léalo/léelo
  mantenga/mantén manténgase/mantente marque/marca matricule/matricula mencione/menciona mire/mira mueva/mueve muéstrelo/muéstralo márquela/márcala
  márquelo/márcalo navegue/navega notifique/notifica ofrezca/ofrece olvide/olvida omita/omite ordene/ordena organice/organiza pague/paga
  participe/participa pase/pasa pegue/pega permita/permite personalice/personaliza pida/pide ponga/pon postúlese/postúlate prefiera/prefiere
  pregunte/pregunta presione/presiona preséntese/preséntate proceda/procede programe/programa pruebe/prueba pruébelo/pruébalo publique/publica
  pulse/pulsa péguelo/pégalo pídala/pídela pídale/pídele pídales/pídeles pídalo/pídelo póngala/ponla póngale/ponle póngalo/ponlo póngase/ponte
  quite/quita quédese/quédate quítela/quítala quítelo/quítalo recargue/recarga rechace/rechaza recuerde/recuerda redacte/redacta reduzca/reduce
  reembolse/reembolsa reembólsela/reembólsala reembólselo/reembólsalo reemplace/reemplaza registre/registra regrese/regresa regístrelo/regístralo
  regístrelos/regístralos regístrese/regístrate reintente/reintenta rellene/rellena rellénela/rellénala renueve/renueva repita/repite
  repórtelo/repórtalo reserve/reserva responda/responde restablezca/restablece restaure/restaura resuelva/resuelve resuélvalo/resuélvelo
  retire/retira retírela/retírala revise/revisa revoque/revoca revíselas/revísalas revíselo/revísalo revóquelo/revócalo
  reúna/reúne salga/sal seleccione/selecciona selecciónelo/selecciónalo siga/sigue siéntase/siéntete solicite/solicita suba/sube supervise/supervisa
  sustituya/sustituye tenga/ten termine/termina termínelo/termínalo toque/toca traiga/trae transfiera/transfiere tóquela/tócala tóquelo/tócalo use/usa
  utilice/utiliza vaya/ve verifique/verifica vincule/vincula visite/visita vuelva/vuelve ábrala/ábrela ábralo/ábrelo únase/únete
  úsela/úsala úselo/úsalo
`.trim().split(/\s+/).map((p) => p.split("/"));
const L = "A-Za-zÁÉÍÓÚÜÑáéíóúüñ";
const word = (list) => new RegExp(`(?<![${L}])(?:${list.join("|")})(?![${L}])`, "iu");
/** A command stands at the start of a sentence, or after "y", "o", "luego" ... */
const command = (list) => new RegExp(`(?:^|[.:;!?)(¿¡"“”«>*]\\s*|, ?(?:y |o )?|\\n|(?<![${L}])(?:y|o|e|luego|después|primero|aquí|solo|mejor)\\s+)(${list.join("|")})(?![${L}])`, "iu");
const accented = (w) => /[áéíóú]/.test(w);
const strong = { usted: PAIRS.map((p) => p[0]).filter((w) => accented(w) && w !== "envíe"), tu: PAIRS.map((p) => p[1]).filter((w) => accented(w) && !["envía", "continúa", "evalúa", "reúne"].includes(w)) };
/** Forms that are also "he/she does" ("Paga tras la aprobación") prove nothing about tú. */
const ONLY_TU = "haz pon ten sal ve di".split(" ");
const USTED_WORDS = word(["usted", "ustedes", "verle", "póngase en contacto", ...strong.usted]);
const TU_WORDS = word(["tú", "tus?", "ti", "te", "contigo", "tuy[oa]s?", "puedes", "tienes", "debes", "quieres", "necesitas", "eres", "estás", "podrás", "verás", "recibirás", "tendrás", "quieras", "puedas", "tengas", "olvidaste", ...strong.tu]);
const USTED_COMMAND = command(PAIRS.map((p) => p[0]));
const TU_COMMAND = command(ONLY_TU);
const PLAIN_TU_COMMAND = new RegExp(`(?:^|[.!?] )(${PAIRS.map((p) => p[1]).filter((w) => !accented(w)).join("|")}) (?:el|la|los|las|un|una|su|sus|al|aquí|de nuevo)(?![${L}])`, "u");
const USTED_ASKS = /¿(?:ya |no |aún no )?(?:tiene|quiere|desea|necesita|prefiere|olvidó|recordó|recibió|es nuevo|está seguro|puede usted)(?![a-záéíóúñ])/iu;
/** "Puede ..." where the English says "You can ...". */
const USTED_DOES = /(?:^|[.:;!?] )(?:(?:ya|no|aún no|aquí|ahora|también) )?(?:puede|tiene|debe|necesita|está|podrá|verá|recibirá|tendrá|perderá|recibe|es) (?!que\b|haber|ser\b|tardar)/iu;
const YOU_DO = /(?:^|[.:;!?—-] )(?:you|now you|here you|you're|you'll|you've)\b/i;
const YOU = /\b(?:you|your|yours|yourself|you're|you've|you'll)\b/i;
const SU = word(["sus?", "suy[oa]s?"]);
const YOUR = /\byours?\b/i;
const OTHERS = /\b(?:their|theirs|its|his|her)\b/i;

function look(es, en) {
  const usted = [], tu = [];
  const text = es.replace(/<\/?\w[^>]*>/g, "").replace(/\{\{[^}]*\}\}/g, "X");
  let m;
  if ((m = text.match(USTED_WORDS))) usted.push(m[0]);
  if ((m = text.match(USTED_COMMAND))) usted.push(m[1]);
  if ((m = text.match(USTED_ASKS)) && YOU.test(en)) usted.push(m[0]);
  if (YOU_DO.test(en) && (m = text.match(USTED_DOES))) usted.push(m[0].trim());
  if (YOUR.test(en) && !OTHERS.test(en) && (m = text.match(SU))) usted.push(m[0]);
  if ((m = text.match(TU_WORDS))) tu.push(m[0]);
  if ((m = text.match(TU_COMMAND))) tu.push(m[1]);
  if ((m = text.match(PLAIN_TU_COMMAND))) tu.push(m[1]);
  return { usted, tu };
}

function* flat(o, pre = "") {
  if (typeof o === "string") yield [pre, o];
  else if (Array.isArray(o)) for (const [i, v] of o.entries()) yield* flat(v, `${pre}[${i}]`);
  else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) yield* flat(v, pre ? `${pre}.${k}` : k);
}
const read = (p) => JSON.parse(readFileSync(path.join(ROOT, p), "utf8"));
const files = [
  ...readdirSync(path.join(ROOT, WEB, "es")).filter((f) => f.endsWith(".json") && f !== "_same.json").map((f) => [`web/${f.slice(0, -5)}`, read(`${WEB}/es/${f}`), read(`${WEB}/en/${f}`)]),
  ...readdirSync(path.join(ROOT, HELP)).filter((f) => f.endsWith(".json") && f !== "_same.json").map((f) => [`help/${f.slice(0, -5)}`, read(`${HELP}/${f}`), null]),
  ["api", read(`${API}/i18n/locales/es.json`), read(`${API}/i18n/locales/en.json`)],
  ["errors", read(`${API}/i18n/errors/es.json`), null],
  ["sops", read(`${API}/sops/content/es.json`), { sops: Object.fromEntries(read(`${API}/sops/content/en.json`).sops.map((s) => [s.id, s])) }],
];

const starts = (list, file, key) => list.some((x) => { const [f, k = ""] = x.split(":"); return f === file && key.startsWith(k); });
const allow = new Map(readFileSync(path.join(ROOT, "scripts/spanish-register-allow.txt"), "utf8").split("\n").filter((l) => l.trim() && !l.startsWith("#")).map((l) => { const [at, why] = l.split(" | "); return [at.trim(), why?.trim()]; }));
const used = new Set();
const bad = [];
let seen = 0;
for (const [file, es, enFile] of files) {
  const en = enFile ? new Map(flat(enFile)) : null;
  for (const [key, text] of flat(es)) {
    seen++;
    const english = en ? en.get(key) ?? en.get(key.replace(/_many$/, "_other")) ?? "" : key;
    const { usted, tu } = look(text, english);
    const want = EITHER.includes(file) ? "one" : starts(USTED, file, key) && !starts(TU, file, key) ? "usted" : "tú";
    const wrong = want === "one" ? (usted.length && tu.length ? "both" : "") : want === "usted" ? (tu.length ? "tú" : "") : usted.length ? "usted" : "";
    if (!wrong) continue;
    const at = `${file}:${key.length > 90 ? key.slice(0, 90) : key}`;
    if (allow.has(at)) { used.add(at); continue; }
    bad.push(`${at}\n    says ${wrong} (${[...(wrong === "tú" ? tu : wrong === "usted" ? usted : [...usted, ...tu])].join(", ")}), wanted ${want === "one" ? "one of them" : want}: ${text.slice(0, 200)}`);
  }
}
for (const [at, why] of allow) {
  if (!why) bad.push(`scripts/spanish-register-allow.txt: "${at}" has no reason ("place | reason")`);
  else if (!used.has(at)) bad.push(`scripts/spanish-register-allow.txt: "${at}" is no longer needed, delete the line`);
}
if (bad.length) {
  console.error(`Spanish: tú and usted are mixed in ${bad.length} place(s).\n  ${bad.join("\n  ")}\n\nIn the app: tú. Payments, accounting, and pages and letters about admission or money: usted. A text both show: neither ("Hay que ...").`);
  process.exit(1);
}
console.log(`Spanish: ${seen} texts, tú in the app and usted for money and admission, never both (${allow.size} reviewed exceptions)`);
