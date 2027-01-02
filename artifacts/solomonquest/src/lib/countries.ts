/**
 * Countries for the country pickers. A country is stored as its English name
 * (what the free-text field always held, so schools and requests saved before
 * the picker keep working) and shown in the reader's language.
 */
const CODES = (
  "AF AX AL DZ AS AD AO AI AQ AG AR AM AW AU AT AZ BS BH BD BB BY BE BZ BJ BM BT BO BQ BA BW BV BR IO BN BG BF BI CV KH CM CA KY CF TD CL CN CX CC CO KM CG CD CK CR CI HR CU CW CY CZ DK DJ DM DO EC EG SV GQ ER EE SZ ET FK FO FJ FI FR GF PF TF GA GM GE DE GH GI GR GL GD GP GU GT GG GN GW GY HT HM VA HN HK HU IS IN ID IR IQ IE IM IL IT JM JP JE JO KZ KE KI KP KR XK KW KG LA LV LB LS LR LY LI LT LU MO MG MW MY MV ML MT MH MQ MR MU YT MX FM MD MC MN ME MS MA MZ MM NA NR NP NL NC NZ NI NE NG NU NF MK MP NO OM PK PW PS PA PG PY PE PH PN PL PT PR QA RE RO RU RW BL SH KN LC MF PM VC WS SM ST SA SN RS SC SL SG SX SK SI SB SO ZA GS SS ES LK SD SR SJ SE CH SY TW TJ TZ TH TL TG TK TO TT TN TR TM TC TV UG UA AE GB US UM UY UZ VU VE VN VG VI WF EH YE ZM ZW"
).split(" ");

function displayNames(locale: string): Intl.DisplayNames | null {
  try {
    return new Intl.DisplayNames([locale], { type: "region" });
  } catch {
    return null;
  }
}

export interface CountryOption {
  /** Stored value: the English name. */
  value: string;
  /** Shown: the name in the reader's language. */
  label: string;
}

const cache = new Map<string, CountryOption[]>();

/** Every country, sorted by its name in `locale`. */
export function countryOptions(locale: string): CountryOption[] {
  const hit = cache.get(locale);
  if (hit) return hit;
  const en = displayNames("en");
  const local = displayNames(locale) ?? en;
  const list = CODES.map((code) => {
    const value = en?.of(code) ?? code;
    return { value, label: local?.of(code) ?? value };
  }).sort((a, b) => a.label.localeCompare(b.label, locale));
  cache.set(locale, list);
  return list;
}

/** The stored value for what someone typed before ("kenya ", "Kenya"), or null when it isn't a known country. */
export function matchCountry(text: string | null | undefined, locale: string): string | null {
  const t = (text ?? "").trim().toLowerCase();
  if (!t) return null;
  const hit = countryOptions(locale).find((o) => o.value.toLowerCase() === t || o.label.toLowerCase() === t);
  return hit?.value ?? null;
}
