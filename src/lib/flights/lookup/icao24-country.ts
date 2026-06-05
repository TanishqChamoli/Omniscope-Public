// AUTO-GENERATED — do not edit by hand.
// ICAO 24-bit address -> country, from ICAO Annex 10 Vol III allocations
// (source: vradarserver/standing-data code-blocks, Doc 8643 schema-01).
// 190 non-overlapping national allocation ranges, sorted by start.
// The unallocated catch-all block is intentionally excluded so unassigned
// addresses resolve to `null`.

/** A single contiguous ICAO 24-bit allocation: [startHex, endHex, ISO2, name, flag]. */
export type Icao24CountryRange = readonly [
  startHex: string,
  endHex: string,
  code: string,
  name: string,
  flag: string,
];

/** Country resolved from an ICAO 24-bit (Mode S) address. */
export interface CountryInfo {
  /** ISO 3166-1 alpha-2 code (e.g. `US`), or a pseudo code for special allocations. */
  code: string;
  /** Human-readable country name (e.g. `United States`). */
  name: string;
  /** Flag emoji derived from the ISO code (globe for non-country allocations). */
  flag: string;
}

/**
 * National ICAO 24-bit address allocations, sorted ascending by start address.
 * Ranges are inclusive on both ends and guaranteed non-overlapping.
 */
export const ICAO24_COUNTRY_RANGES: readonly Icao24CountryRange[] = [
  ['004000', '0043FF', "ZW", "Zimbabwe", "🇿🇼"],
  ['006000', '006FFF', "MZ", "Mozambique", "🇲🇿"],
  ['008000', '00FFFF', "ZA", "South Africa", "🇿🇦"],
  ['010000', '017FFF', "EG", "Egypt", "🇪🇬"],
  ['018000', '01FFFF', "LY", "Libya", "🇱🇾"],
  ['020000', '027FFF', "MA", "Morocco", "🇲🇦"],
  ['028000', '02FFFF', "TN", "Tunisia", "🇹🇳"],
  ['030000', '0303FF', "BW", "Botswana", "🇧🇼"],
  ['032000', '032FFF', "BI", "Burundi", "🇧🇮"],
  ['034000', '034FFF', "CM", "Cameroon", "🇨🇲"],
  ['035000', '0353FF', "KM", "Comoros", "🇰🇲"],
  ['036000', '036FFF', "CG", "Congo (Brazzaville)", "🇨🇬"],
  ['038000', '038FFF', "CI", "Côte d'Ivoire", "🇨🇮"],
  ['03E000', '03EFFF', "GA", "Gabon", "🇬🇦"],
  ['040000', '040FFF', "ET", "Ethiopia", "🇪🇹"],
  ['042000', '042FFF', "GQ", "Equatorial Guinea", "🇬🇶"],
  ['044000', '044FFF', "GH", "Ghana", "🇬🇭"],
  ['046000', '046FFF', "GN", "Guinea", "🇬🇳"],
  ['048000', '0483FF', "GW", "Guinea-Bissau", "🇬🇼"],
  ['04A000', '04A3FF', "LS", "Lesotho", "🇱🇸"],
  ['04C000', '04CFFF', "KE", "Kenya", "🇰🇪"],
  ['050000', '050FFF', "LR", "Liberia", "🇱🇷"],
  ['054000', '054FFF', "MG", "Madagascar", "🇲🇬"],
  ['058000', '058FFF', "MW", "Malawi", "🇲🇼"],
  ['05A000', '05A3FF', "MV", "Maldives", "🇲🇻"],
  ['05C000', '05CFFF', "ML", "Mali", "🇲🇱"],
  ['05E000', '05E3FF', "MR", "Mauritania", "🇲🇷"],
  ['060000', '0603FF', "MU", "Mauritius", "🇲🇺"],
  ['062000', '062FFF', "NE", "Niger", "🇳🇪"],
  ['064000', '064FFF', "NG", "Nigeria", "🇳🇬"],
  ['068000', '068FFF', "UG", "Uganda", "🇺🇬"],
  ['06A000', '06A3FF', "QA", "Qatar", "🇶🇦"],
  ['06C000', '06CFFF', "CF", "Central African Republic", "🇨🇫"],
  ['06E000', '06EFFF', "RW", "Rwanda", "🇷🇼"],
  ['070000', '070FFF', "SN", "Senegal", "🇸🇳"],
  ['074000', '0743FF', "SC", "Seychelles", "🇸🇨"],
  ['076000', '0763FF', "SL", "Sierra Leone", "🇸🇱"],
  ['078000', '078FFF', "SO", "Somalia", "🇸🇴"],
  ['07A000', '07A3FF', "SZ", "Swaziland", "🇸🇿"],
  ['07C000', '07CFFF', "SD", "Sudan", "🇸🇩"],
  ['080000', '080FFF', "TZ", "Tanzania", "🇹🇿"],
  ['084000', '084FFF', "TD", "Chad", "🇹🇩"],
  ['088000', '088FFF', "TG", "Togo", "🇹🇬"],
  ['08A000', '08AFFF', "ZM", "Zambia", "🇿🇲"],
  ['08C000', '08CFFF', "CD", "Congo (Kinshasa)", "🇨🇩"],
  ['090000', '090FFF', "AO", "Angola", "🇦🇴"],
  ['094000', '0943FF', "BJ", "Benin", "🇧🇯"],
  ['096000', '0963FF', "CV", "Cape Verde", "🇨🇻"],
  ['098000', '0983FF', "DJ", "Djibouti", "🇩🇯"],
  ['09A000', '09AFFF', "GM", "Gambia", "🇬🇲"],
  ['09C000', '09CFFF', "BF", "Burkina Faso", "🇧🇫"],
  ['09E000', '09E3FF', "ST", "São Tomé and Principe", "🇸🇹"],
  ['0A0000', '0A7FFF', "DZ", "Algeria", "🇩🇿"],
  ['0A8000', '0A8FFF', "BS", "Bahamas", "🇧🇸"],
  ['0AA000', '0AA3FF', "BB", "Barbados", "🇧🇧"],
  ['0AB000', '0AB3FF', "BZ", "Belize", "🇧🇿"],
  ['0AC000', '0ACFFF', "CO", "Colombia", "🇨🇴"],
  ['0AE000', '0AEFFF', "CR", "Costa Rica", "🇨🇷"],
  ['0B0000', '0B0FFF', "CU", "Cuba", "🇨🇺"],
  ['0B2000', '0B2FFF', "SV", "El Salvador", "🇸🇻"],
  ['0B4000', '0B4FFF', "GT", "Guatemala", "🇬🇹"],
  ['0B6000', '0B6FFF', "GY", "Guyana", "🇬🇾"],
  ['0B8000', '0B8FFF', "HT", "Haiti", "🇭🇹"],
  ['0BA000', '0BAFFF', "HN", "Honduras", "🇭🇳"],
  ['0BC000', '0BC3FF', "VC", "Saint Vincent and the Grenadines", "🇻🇨"],
  ['0BE000', '0BEFFF', "JM", "Jamaica", "🇯🇲"],
  ['0C0000', '0C0FFF', "NI", "Nicaragua", "🇳🇮"],
  ['0C2000', '0C2FFF', "PA", "Panama", "🇵🇦"],
  ['0C4000', '0C4FFF', "DO", "Dominican Republic", "🇩🇴"],
  ['0C6000', '0C6FFF', "TT", "Trinidad and Tobago", "🇹🇹"],
  ['0C8000', '0C8FFF', "SR", "Suriname", "🇸🇷"],
  ['0CA000', '0CA3FF', "AG", "Antigua and Barbuda", "🇦🇬"],
  ['0CC000', '0CC3FF', "GD", "Grenada", "🇬🇩"],
  ['0D0000', '0D7FFF', "MX", "Mexico", "🇲🇽"],
  ['0D8000', '0DFFFF', "VE", "Venezuela", "🇻🇪"],
  ['100000', '1FFFFF', "RU", "Russia", "🇷🇺"],
  ['201000', '2013FF', "NA", "Namibia", "🇳🇦"],
  ['202000', '2023FF', "ER", "Eritrea", "🇪🇷"],
  ['300000', '33FFFF', "IT", "Italy", "🇮🇹"],
  ['340000', '37FFFF', "ES", "Spain", "🇪🇸"],
  ['380000', '3BFFFF', "FR", "France", "🇫🇷"],
  ['3C0000', '3FFFFF', "DE", "Germany", "🇩🇪"],
  ['400000', '43FFFF', "GB", "United Kingdom", "🇬🇧"],
  ['440000', '447FFF', "AT", "Austria", "🇦🇹"],
  ['448000', '44FFFF', "BE", "Belgium", "🇧🇪"],
  ['450000', '457FFF', "BG", "Bulgaria", "🇧🇬"],
  ['458000', '45FFFF', "DK", "Denmark", "🇩🇰"],
  ['460000', '467FFF', "FI", "Finland", "🇫🇮"],
  ['468000', '46FFFF', "GR", "Greece", "🇬🇷"],
  ['470000', '477FFF', "HU", "Hungary", "🇭🇺"],
  ['478000', '47FFFF', "NO", "Norway", "🇳🇴"],
  ['480000', '487FFF', "NL", "Netherlands", "🇳🇱"],
  ['488000', '48FFFF', "PL", "Poland", "🇵🇱"],
  ['490000', '497FFF', "PT", "Portugal", "🇵🇹"],
  ['498000', '49FFFF', "CZ", "Czech Republic", "🇨🇿"],
  ['4A0000', '4A7FFF', "RO", "Romania", "🇷🇴"],
  ['4A8000', '4AFFFF', "SE", "Sweden", "🇸🇪"],
  ['4B0000', '4B7FFF', "CH", "Switzerland", "🇨🇭"],
  ['4B8000', '4BFFFF', "TR", "Turkey", "🇹🇷"],
  ['4C0000', '4C7FFF', "RS", "Serbia", "🇷🇸"],
  ['4C8000', '4C83FF', "CY", "Cyprus", "🇨🇾"],
  ['4CA000', '4CAFFF', "IE", "Ireland", "🇮🇪"],
  ['4CC000', '4CCFFF', "IS", "Iceland", "🇮🇸"],
  ['4D0000', '4D03FF', "LU", "Luxembourg", "🇱🇺"],
  ['4D2000', '4D2FFF', "MT", "Malta", "🇲🇹"],
  ['4D4000', '4D43FF', "MC", "Monaco", "🇲🇨"],
  ['500000', '5004FF', "SM", "San Marino", "🇸🇲"],
  ['501000', '5013FF', "AL", "Albania", "🇦🇱"],
  ['501C00', '501FFF', "HR", "Croatia", "🇭🇷"],
  ['502C00', '502FFF', "LV", "Latvia", "🇱🇻"],
  ['503C00', '503FFF', "LT", "Lithuania", "🇱🇹"],
  ['504C00', '504FFF', "MD", "Moldova", "🇲🇩"],
  ['505C00', '505FFF', "SK", "Slovakia", "🇸🇰"],
  ['506C00', '506FFF', "SI", "Slovenia", "🇸🇮"],
  ['507C00', '507FFF', "UZ", "Uzbekistan", "🇺🇿"],
  ['508000', '50FFFF', "UA", "Ukraine", "🇺🇦"],
  ['510000', '5103FF', "BY", "Belarus", "🇧🇾"],
  ['511000', '5113FF', "EE", "Estonia", "🇪🇪"],
  ['512000', '5123FF', "MK", "Macedonia", "🇲🇰"],
  ['513000', '5133FF', "BA", "Bosnia and Herzegovina", "🇧🇦"],
  ['514000', '5143FF', "GE", "Georgia", "🇬🇪"],
  ['515000', '5153FF', "TJ", "Tajikistan", "🇹🇯"],
  ['516000', '5163FF', "ME", "Montenegro", "🇲🇪"],
  ['600000', '6003FF', "AM", "Armenia", "🇦🇲"],
  ['600800', '600BFF', "AZ", "Azerbaijan", "🇦🇿"],
  ['601000', '6013FF', "KG", "Kyrgyzstan", "🇰🇬"],
  ['601800', '601BFF', "TM", "Turkmenistan", "🇹🇲"],
  ['680000', '6803FF', "BT", "Bhutan", "🇧🇹"],
  ['681000', '6813FF', "FM", "Micronesia", "🇫🇲"],
  ['682000', '6824FF', "MN", "Mongolia", "🇲🇳"],
  ['683000', '6833FF', "KZ", "Kazakhstan", "🇰🇿"],
  ['684000', '6843FF', "PW", "Palau", "🇵🇼"],
  ['700000', '700FFF', "AF", "Afghanistan", "🇦🇫"],
  ['702000', '702FFF', "BD", "Bangladesh", "🇧🇩"],
  ['704000', '704FFF', "MM", "Myanmar", "🇲🇲"],
  ['706000', '706FFF', "KW", "Kuwait", "🇰🇼"],
  ['708000', '708FFF', "LA", "Laos", "🇱🇦"],
  ['70A000', '70AFFF', "NP", "Nepal", "🇳🇵"],
  ['70C000', '70C3FF', "OM", "Oman", "🇴🇲"],
  ['70E000', '70EFFF', "KH", "Cambodia", "🇰🇭"],
  ['710000', '717FFF', "SA", "Saudi Arabia", "🇸🇦"],
  ['718000', '71FFFF', "KR", "South Korea", "🇰🇷"],
  ['720000', '727FFF', "KP", "North Korea", "🇰🇵"],
  ['728000', '72FFFF', "IQ", "Iraq", "🇮🇶"],
  ['730000', '737FFF', "IR", "Iran", "🇮🇷"],
  ['738000', '73FFFF', "IL", "Israel", "🇮🇱"],
  ['740000', '747FFF', "JO", "Jordan", "🇯🇴"],
  ['748000', '74FFFF', "LB", "Lebanon", "🇱🇧"],
  ['750000', '757FFF', "MY", "Malaysia", "🇲🇾"],
  ['758000', '75FFFF', "PH", "Philippines", "🇵🇭"],
  ['760000', '767FFF', "PK", "Pakistan", "🇵🇰"],
  ['768000', '76FFFF', "SG", "Singapore", "🇸🇬"],
  ['770000', '777FFF', "LK", "Sri Lanka", "🇱🇰"],
  ['778000', '77FFFF', "SY", "Syria", "🇸🇾"],
  ['780000', '7BFFFF', "CN", "China", "🇨🇳"],
  ['7C0000', '7FFFFF', "AU", "Australia", "🇦🇺"],
  ['800000', '83FFFF', "IN", "India", "🇮🇳"],
  ['840000', '87FFFF', "JP", "Japan", "🇯🇵"],
  ['880000', '887FFF', "TH", "Thailand", "🇹🇭"],
  ['888000', '88FFFF', "VN", "Viet Nam", "🇻🇳"],
  ['890000', '890FFF', "YE", "Yemen", "🇾🇪"],
  ['894000', '894FFF', "BH", "Bahrain", "🇧🇭"],
  ['895000', '8953FF', "BN", "Brunei", "🇧🇳"],
  ['896000', '896FFF', "AE", "United Arab Emirates", "🇦🇪"],
  ['897000', '8973FF', "SB", "Solomon Islands", "🇸🇧"],
  ['898000', '898FFF', "PG", "Papua New Guinea", "🇵🇬"],
  ['899000', '8993FF', "TW", "Taiwan", "🇹🇼"],
  ['8A0000', '8A7FFF', "ID", "Indonesia", "🇮🇩"],
  ['900000', '9003FF', "MH", "Marshall Islands", "🇲🇭"],
  ['901000', '9013FF', "CK", "Cook Islands", "🇨🇰"],
  ['902000', '9023FF', "WS", "Samoa", "🇼🇸"],
  ['A00000', 'AFFFFF', "US", "United States", "🇺🇸"],
  ['C00000', 'C3FFFF', "CA", "Canada", "🇨🇦"],
  ['C80000', 'C87FFF', "NZ", "New Zealand", "🇳🇿"],
  ['C88000', 'C88FFF', "FJ", "Fiji", "🇫🇯"],
  ['C8A000', 'C8A3FF', "NR", "Nauru", "🇳🇷"],
  ['C8C000', 'C8C3FF', "LC", "Saint Lucia", "🇱🇨"],
  ['C8D000', 'C8D3FF', "TO", "Tonga", "🇹🇴"],
  ['C8E000', 'C8E3FF', "KI", "Kiribati", "🇰🇮"],
  ['C90000', 'C903FF', "VU", "Vanuatu", "🇻🇺"],
  ['E00000', 'E3FFFF', "AR", "Argentina", "🇦🇷"],
  ['E40000', 'E7FFFF', "BR", "Brazil", "🇧🇷"],
  ['E80000', 'E80FFF', "CL", "Chile", "🇨🇱"],
  ['E84000', 'E84FFF', "EC", "Ecuador", "🇪🇨"],
  ['E88000', 'E88FFF', "PY", "Paraguay", "🇵🇾"],
  ['E8C000', 'E8CFFF', "PE", "Perú", "🇵🇪"],
  ['E90000', 'E90FFF', "UY", "Uruguay", "🇺🇾"],
  ['E94000', 'E94FFF', "BO", "Bolivia", "🇧🇴"],
  ['F00000', 'F07FFF', "XA", "ICAO", "🌐"],
  ['F09000', 'F093FF', "XA", "ICAO", "🌐"],
];

// Pre-parsed numeric start bounds enable a binary search without re-parsing hex.
const RANGE_STARTS: readonly number[] = ICAO24_COUNTRY_RANGES.map((r) => parseInt(r[0], 16));

/**
 * Resolve the registering country for an ICAO 24-bit (Mode S / ADS-B) address.
 *
 * @param hex - The 24-bit address as a hex string (case-insensitive, e.g. `a4f1e5`).
 * @returns The matching {@link CountryInfo}, or `null` when the address is empty,
 *          malformed, or falls in an unallocated range.
 *
 * @example
 * lookupCountry('a4f1e5'); // { code: 'US', name: 'United States', flag: '🇺🇸' }
 * lookupCountry('0000ff'); // null (unallocated)
 */
export function lookupCountry(hex: string | null | undefined): CountryInfo | null {
  if (!hex) return null;
  const value = parseInt(hex, 16);
  if (!Number.isFinite(value) || value < 0) return null;

  // Binary search for the rightmost range whose start <= value.
  let lo = 0;
  let hi = RANGE_STARTS.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = RANGE_STARTS[mid];
    if (start === undefined) break;
    if (start <= value) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (idx < 0) return null;

  const range = ICAO24_COUNTRY_RANGES[idx];
  if (!range) return null;
  if (value > parseInt(range[1], 16)) return null;

  return { code: range[2], name: range[3], flag: range[4] };
}
