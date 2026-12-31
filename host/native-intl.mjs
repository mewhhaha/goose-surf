import { canonicalLocale, localeData } from './locale.mjs';
import { durationText, durationUnits } from './duration.mjs';

// The page owns Intl objects. Normalize common options here and send only
// the primitive operation to ICU. Report unsupported operations explicitly.
const units = 'acre bit byte celsius centimeter day degree fahrenheit fluid-ounce foot gallon gigabit gigabyte gram hectare hour inch kilobit kilobyte kilogram kilometer liter megabit megabyte meter microsecond mile mile-scandinavian milliliter millimeter millisecond minute month nanosecond ounce percent petabyte pound second stone terabit terabyte week yard year'.split(' ');
const valueLists = new Map();
// Simple decimal systems added between ICU 74 and 78. Each alphabet
// contains ten consecutive code points, starting at its zero digit.
const decimalZeros = {gara:0x10d40, gukh:0x16130, krai:0x16d70, mymrepka:0x116da,
  mymrpao:0x116d0, onao:0x1e5f1, outlined:0x1ccf0, sunu:0x11bf0, tols:0x11de0};
const missingDigits = new Map();
function availableValues(name, call) {
  if (name === 'unit') return units;
  if (!valueLists.has(name)) {
    if (!['calendar','collation','currency','numberingSystem','timeZone'].includes(name)) throw new RangeError('Invalid key');
    const entries = call('supportedValues', 'und', {}, name);
    if (name === 'numberingSystem') {
      for (const [id, zero] of Object.entries(decimalZeros)) {
        if (entries.includes(id)) continue;
        missingDigits.set(id, zero);
        entries.push(id);
      }
    }
    valueLists.set(name,[...new Set(entries)].sort());
  }
  return valueLists.get(name);
}

// On older ICU, let the locale choose its own grouping, rounding and
// range boundaries. Substitute digits only in the fields that own them.
function localizeFields(parts, zero, compact, keepParts) {
  for (const part of parts) {
    if (compact && part.type === 'compact') {
      // Indian English abbreviates thousand with K in newer CLDR data.
      if (part.value === 'T' || part.value === 'TCr') part.value = 'K' + part.value.slice(1);
    } else if (zero && part.type !== 'literal' && part.type !== 'timeZoneName') {
      part.value = part.value.replace(/[0-9]/g, d => String.fromCodePoint(zero + Number(d)));
    }
  }
  return keepParts ? parts : parts.map(p => p.value).join('');
}

// One precision plan drives both resolvedOptions and ICU. Combining
// significant and fraction precision is different from rounding twice.
function numberPlan(o, options, call, locale, plural, resolved) {
  const notation = options.notation ?? 'standard', compact = notation === 'compact';
  const display = options.compactDisplay ?? 'short';
  const requested = options.roundingPriority ?? 'auto';
  const increment = options.roundingIncrement ?? 1;
  let min = 0, max = 3;
  if (plural) {
    o.type = options.type ?? 'cardinal';
    o.notation = notation;
    if (compact) o.compactDisplay = display;
  } else {
    if (resolved) o.numberingSystem = call('digits', locale);
    o.style = options.style ?? 'decimal';
    if (o.style === 'currency') {
      o.currency = options.currency;
      o.currencyDisplay = options.currencyDisplay ?? 'symbol';
      o.currencySign = options.currencySign ?? 'standard';
      if (notation === 'standard') min = max = call('currencyDigits', locale, o, o.currency);
    } else if (o.style === 'unit') {
      o.unit = options.unit;
      o.unitDisplay = options.unitDisplay ?? 'short';
    } else if (o.style === 'percent') max = 0;
  }
  if (increment !== 1) max = min;
  const fraction = options.minimumFractionDigits !== undefined || options.maximumFractionDigits !== undefined;
  const significant = options.minimumSignificantDigits !== undefined || options.maximumSignificantDigits !== undefined;
  const implicit = compact && requested === 'auto' && !fraction && !significant;
  const priority = implicit ? 'morePrecision' : requested;
  o.minimumIntegerDigits = options.minimumIntegerDigits ?? 1;
  if (implicit) {
    if (!plural) { o.minimumFractionDigits = 0; o.maximumFractionDigits = 0; }
    o.minimumSignificantDigits = 1;
    o.maximumSignificantDigits = 2;
  } else {
    if (priority !== 'auto' || !significant) {
      min = options.minimumFractionDigits ?? Math.min(min, options.maximumFractionDigits ?? min);
      max = options.maximumFractionDigits ?? Math.max(max, min);
      if (min > max || (increment !== 1 && min !== max)) throw new RangeError('Invalid fraction digits');
      o.minimumFractionDigits = min;
      o.maximumFractionDigits = max;
    }
    if (priority !== 'auto' || significant) {
      o.minimumSignificantDigits = options.minimumSignificantDigits ?? 1;
      o.maximumSignificantDigits = options.maximumSignificantDigits ?? 21;
    }
  }
  if (plural) {
    if (resolved) {
      const categories = call('pluralCategories', locale, o);
      o.pluralCategories = ['zero','one','two','few','many','other'].filter(s => categories.includes(s));
    }
  } else {
    o.useGrouping = options.useGrouping ?? (compact ? 'min2' : 'auto');
    o.notation = notation;
    if (compact) o.compactDisplay = display;
    o.signDisplay = options.signDisplay ?? 'auto';
  }
  o.roundingIncrement = increment;
  o.roundingMode = options.roundingMode ?? 'halfExpand';
  o.roundingPriority = priority;
  o.trailingZeroDisplay = options.trailingZeroDisplay ?? 'auto';
}

function numberSkeleton(o) {
  const stems = [];
  if (o.notation === 'compact') stems.push('compact-' + o.compactDisplay);
  else if (o.notation !== 'standard') stems.push(o.notation);
  if (o.unit) {
    stems.push('unit/' + o.unit, 'unit-width-' + (o.unitDisplay === 'long' ? 'full-name' : o.unitDisplay));
  } else if (o.currency) {
    const width = {symbol:'short', narrowSymbol:'narrow', code:'iso-code', name:'full-name'};
    stems.push('currency/' + o.currency, 'unit-width-' + width[o.currencyDisplay]);
  } else if (o.style === 'percent') stems.push('percent', 'scale/100');
  if (o.useGrouping === false) stems.push('group-off');
  if (o.useGrouping === 'always') stems.push('group-on-aligned');
  if (o.useGrouping === 'min2') stems.push('group-min2');
  if (o.signDisplay) {
    const sign = {auto:'',never:'never',always:'always',exceptZero:'except-zero',negative:'negative'}[o.signDisplay];
    const accounting = o.currencySign === 'accounting' && sign !== 'never';
    if (accounting || sign) stems.push(['sign',accounting ? 'accounting' : '',sign].filter(Boolean).join('-'));
  }
  if (o.minimumIntegerDigits > 1) stems.push('integer-width/+' + '0'.repeat(o.minimumIntegerDigits));
  const mode = {ceil:'ceiling', floor:'floor', expand:'up', trunc:'down', halfCeil:'half-ceiling',
    halfFloor:'half-floor', halfExpand:'half-up', halfTrunc:'half-down', halfEven:'half-even'};
  stems.push('rounding-mode-' + mode[o.roundingMode]);
  const min = o.minimumFractionDigits ?? 0, max = o.maximumFractionDigits ?? 0;
  let precision;
  if (o.roundingIncrement !== 1) {
    const digits = String(o.roundingIncrement).padStart(min + 1, '0');
    precision = 'precision-increment/' + (min ? digits.slice(0,-min) + '.' + digits.slice(-min) : digits);
  } else {
    precision = max ? '.' + '0'.repeat(min) + '#'.repeat(max-min) : 'precision-integer';
    if (o.maximumSignificantDigits !== undefined) {
      const sig = '@'.repeat(o.minimumSignificantDigits) + '#'.repeat(o.maximumSignificantDigits-o.minimumSignificantDigits);
      precision = o.roundingPriority === 'auto' ? sig : precision + '/' + sig + (o.roundingPriority === 'morePrecision' ? 'r' : 's');
    }
  }
  if (o.trailingZeroDisplay === 'stripIfInteger') precision += '/w';
  stems.push(precision);
  return stems.join(' ');
}

// Keep a decimal argument exact, including integers wider than 53 bits.
// Numeric strings follow JavaScript syntax, which also allows hex, binary,
// octal, whitespace and an empty string.
function decimalArgument(arg) {
  if (typeof arg !== 'string') return arg.n ?? arg.b;
  const text = arg.trim();
  if (/^0(?:x[0-9a-f]+|b[01]+|o[0-7]+)$/i.test(text)) return String(BigInt(text));
  const n = Number(text);
  if (!Number.isFinite(n)) return String(n);
  if (n === 0) return Object.is(n, -0) ? '-0' : '0';
  return text;
}

const numberLocales = new Map();
function numericLocale(tag, plural, call) {
  const base = tag.split(/-[a-z0-9]-/i)[0], key = (plural ? 'p' : 'n') + base;
  if (!numberLocales.has(key)) {
    if (numberLocales.size >= 128) numberLocales.clear();
    numberLocales.set(key,call(plural ? 'pluralLocale' : 'numberLocale', base));
  }
  return numberLocales.get(key);
}
let zoneNames;
function namedZone(tz, call) {
  if (/^[+-]\d\d:\d\d$/.test(tz)) return tz;
  if (/^utc$/i.test(tz)) return 'UTC';
  if (!zoneNames) zoneNames = new Map(call('zoneNames','und').map(id => [id.toLowerCase(), id]));
  const name = zoneNames.get(tz.toLowerCase());
  if (!name) throw new RangeError('Invalid time zone');
  return name;
}

// What Chromium calls the zones: standard and summer time, then the zones, each in the region of
// the one before unless it has its own or begins with a point. Those behind ~ are other names of
// the last zone without it. Zones that aren't here are called by their offset.
const ZONE_NAMES = `
Greenwich Mean Time=Africa/Abidjan Accra Bamako ~Timbuktu Banjul Bissau Conakry Dakar Freetown Lome Monrovia Nouakchott Ouagadougou Sao_Tome Atlantic/Reykjavik ~.Iceland St_Helena
East Africa Time=Africa/Addis_Ababa Asmera ~Asmara Dar_es_Salaam Djibouti Kampala Mogadishu Nairobi Indian/Antananarivo Comoro Mayotte
Central European Standard Time|Central European Summer Time=Africa/Algiers Ceuta Tunis Arctic/Longyearbyen ~Atlantic/Jan_Mayen Europe/Amsterdam Andorra Belgrade Berlin Bratislava Brussels ~.CET ~.MET Budapest Busingen Copenhagen Gibraltar Ljubljana Luxembourg Madrid Malta Monaco Oslo Paris Podgorica Prague Rome San_Marino Sarajevo Skopje Stockholm Tirane Vaduz Vatican Vienna Warsaw ~.Poland Zagreb Zurich
West Africa Time=Africa/Bangui Brazzaville Douala Kinshasa Lagos Libreville Luanda Malabo Niamey Porto-Novo
Central Africa Time=Africa/Blantyre Bujumbura Gaborone Harare Kigali Lubumbashi Lusaka Maputo
Eastern European Standard Time|Eastern European Summer Time=Africa/Cairo ~.Egypt Tripoli ~.Libya Asia/Beirut Famagusta Gaza Hebron Nicosia ~Europe/Nicosia Athens ~.EET Bucharest Chisinau ~Tiraspol Helsinki Kaliningrad Kiev ~Kyiv ~Uzhgorod ~Zaporozhye Mariehamn Riga Sofia Tallinn Vilnius
Western European Standard Time|Western European Summer Time=Africa/Casablanca El_Aaiun Atlantic/Canary Faeroe ~Faroe Madeira Europe/Lisbon ~.Portugal ~.WET
South Africa Standard Time=Africa/Johannesburg Maseru Mbabane
Central Africa Time|GMT+02:00=Africa/Juba Khartoum Windhoek
West Africa Time|GMT+01:00=Africa/Ndjamena
Hawaii-Aleutian Standard Time|Hawaii-Aleutian Daylight Time=America/Adak ~Atka ~US/Aleutian
Alaska Standard Time|Alaska Daylight Time=America/Anchorage ~US/Alaska America/Juneau Metlakatla Nome Sitka Yakutat
Atlantic Standard Time=America/Anguilla Antigua Aruba Blanc-Sablon Curacao Dominica Grenada Guadeloupe Kralendijk Lower_Princes Marigot Montserrat Port_of_Spain Puerto_Rico St_Barthelemy St_Kitts St_Lucia St_Thomas ~Virgin St_Vincent Tortola
Brasilia Standard Time|Brasilia Summer Time=America/Araguaina Bahia Belem Fortaleza Maceio Recife Santarem Sao_Paulo ~Brazil/East
Argentina Standard Time|Argentina Summer Time=America/Argentina/La_Rioja Rio_Gallegos Salta San_Juan San_Luis Tucuman Ushuaia America/Buenos_Aires ~America/Argentina/Buenos_Aires America/Catamarca ~America/Argentina/Catamarca ~ComodRivadavia America/Cordoba ~America/Argentina/Cordoba ~America/Rosario Jujuy ~America/Argentina/Jujuy America/Mendoza ~America/Argentina/Mendoza
Paraguay Standard Time|Paraguay Summer Time=America/Asuncion
Central Standard Time|Central Daylight Time=America/Bahia_Banderas Belize Chicago ~US/Central America/Chihuahua Costa_Rica El_Salvador Guatemala America/Indiana/Knox ~America/Knox_IN ~US/Indiana-Starke America/Indiana/Tell_City America/Managua Matamoros Menominee Merida Mexico_City ~Mexico/General America/Monterrey America/North_Dakota/Beulah Center New_Salem America/Ojinaga Rankin_Inlet Resolute Tegucigalpa Winnipeg ~Rainy_River ~Canada/Central
Atlantic Standard Time|Atlantic Daylight Time=America/Barbados Glace_Bay Goose_Bay Halifax ~Canada/Atlantic America/Martinique Moncton Santo_Domingo Thule Atlantic/Bermuda
Amazon Standard Time|Amazon Summer Time=America/Boa_Vista Campo_Grande Cuiaba Manaus ~Brazil/West America/Porto_Velho
Colombia Standard Time|Colombia Summer Time=America/Bogota
Mountain Standard Time|Mountain Daylight Time=America/Boise Cambridge_Bay Ciudad_Juarez Dawson_Creek Denver ~Shiprock ~.Navajo ~US/Mountain America/Edmonton ~Yellowknife ~Canada/Mountain America/Fort_Nelson Inuvik
Eastern Standard Time|Eastern Daylight Time=America/Cancun Detroit ~US/Michigan America/Grand_Turk America/Indiana/Marengo Petersburg Vevay Vincennes Winamac America/Indianapolis ~Fort_Wayne ~America/Indiana/Indianapolis ~US/East-Indiana America/Iqaluit ~Pangnirtung Jamaica ~.Jamaica America/Kentucky/Monticello America/Louisville ~America/Kentucky/Louisville America/Nassau New_York ~US/Eastern America/Port-au-Prince Toronto ~Montreal ~Nipigon ~Thunder_Bay ~Canada/Eastern
Venezuela Time=America/Caracas
French Guiana Time=America/Cayenne
Eastern Standard Time=America/Cayman Coral_Harbour ~Atikokan Panama ~.EST
Chile Standard Time|Chile Summer Time=America/Coyhaique Punta_Arenas Santiago ~Chile/Continental
Mountain Standard Time=America/Creston Phoenix ~.MST ~US/Arizona
Greenwich Mean Time|GMT+00:00=America/Danmarkshavn
Yukon Time|GMT-07:00=America/Dawson Whitehorse ~Canada/Yukon
Acre Standard Time|Acre Summer Time=America/Eirunepe Rio_Branco ~Porto_Acre ~Brazil/Acre
Greenland Standard Time|Greenland Summer Time=America/Godthab ~Nuuk Scoresbysund
Ecuador Time|GMT-05:00=America/Guayaquil
Guyana Time=America/Guyana
Cuba Standard Time|Cuba Daylight Time=America/Havana ~.Cuba
Mexican Pacific Standard Time|Mexican Pacific Daylight Time=America/Hermosillo Mazatlan ~Mexico/BajaSur
Bolivia Time=America/La_Paz
Peru Standard Time|Peru Summer Time=America/Lima
Pacific Standard Time|Pacific Daylight Time=America/Los_Angeles ~US/Pacific America/Tijuana ~Ensenada ~Santa_Isabel ~Mexico/BajaNorte America/Vancouver ~Canada/Pacific
St. Pierre & Miquelon Standard Time|St. Pierre & Miquelon Daylight Time=America/Miquelon
Uruguay Standard Time|Uruguay Summer Time=America/Montevideo
Fernando de Noronha Standard Time|Fernando de Noronha Summer Time=America/Noronha ~Brazil/DeNoronha
Suriname Time=America/Paramaribo
Central Standard Time=America/Regina ~Canada/Saskatchewan America/Swift_Current
Newfoundland Standard Time|Newfoundland Daylight Time=America/St_Johns ~Canada/Newfoundland
Australian Western Standard Time=Antarctica/Casey
Davis Time=Antarctica/Davis
Dumont d’Urville Time=Antarctica/DumontDUrville
Australian Eastern Standard Time|Australian Eastern Daylight Time=Antarctica/Macquarie Australia/Brisbane ~Queensland Hobart ~Currie ~Tasmania Lindeman Melbourne ~Victoria Sydney ~ACT ~Canberra ~NSW
Mawson Time=Antarctica/Mawson
New Zealand Standard Time|New Zealand Daylight Time=Antarctica/McMurdo ~South_Pole Pacific/Auckland ~.NZ
GMT-03:00=Antarctica/Palmer
Rothera Time=Antarctica/Rothera
Syowa Time=Antarctica/Syowa
Greenwich Mean Time|GMT+02:00=Antarctica/Troll
Vostok Time=Antarctica/Vostok
Arabian Standard Time=Asia/Aden Bahrain Kuwait Qatar Riyadh
Kazakhstan Time|GMT+05:00=Asia/Almaty Aqtau Aqtobe Atyrau Oral Qostanay Qyzylorda
GMT+03:00=Asia/Amman Damascus
Kamchatka Standard Time|Kamchatka Summer Time=Asia/Anadyr Kamchatka
Turkmenistan Standard Time|Turkmenistan Summer Time=Asia/Ashgabat ~Ashkhabad
Arabian Standard Time|Arabian Daylight Time=Asia/Baghdad
Azerbaijan Standard Time|Azerbaijan Summer Time=Asia/Baku
Indochina Time=Asia/Bangkok Phnom_Penh Saigon ~Ho_Chi_Minh Vientiane
Krasnoyarsk Standard Time|Krasnoyarsk Summer Time=Asia/Barnaul Krasnoyarsk Novokuznetsk Novosibirsk Tomsk
Kyrgyzstan Time|GMT+06:00=Asia/Bishkek
Brunei Time=Asia/Brunei
India Standard Time=Asia/Calcutta ~Kolkata Colombo
Yakutsk Standard Time|Yakutsk Summer Time=Asia/Chita Khandyga Yakutsk
Bangladesh Standard Time|Bangladesh Summer Time=Asia/Dhaka ~Dacca
Timor-Leste Time=Asia/Dili
Gulf Standard Time=Asia/Dubai Muscat
Tajikistan Time|GMT+05:00=Asia/Dushanbe
Hong Kong Standard Time|Hong Kong Summer Time=Asia/Hong_Kong ~.Hongkong
Khovd Standard Time|Khovd Summer Time=Asia/Hovd
Irkutsk Standard Time|Irkutsk Summer Time=Asia/Irkutsk
Western Indonesia Time=Asia/Jakarta Pontianak
Eastern Indonesia Time=Asia/Jayapura
Israel Standard Time|Israel Daylight Time=Asia/Jerusalem ~Tel_Aviv ~.Israel
Afghanistan Time=Asia/Kabul
Pakistan Standard Time|Pakistan Summer Time=Asia/Karachi
Nepal Time=Asia/Katmandu ~Kathmandu
Malaysia Time=Asia/Kuala_Lumpur Kuching
China Standard Time|China Daylight Time=Asia/Macau ~Macao Shanghai ~Chongqing ~Chungking ~Harbin ~.PRC
Magadan Standard Time|Magadan Summer Time=Asia/Magadan Sakhalin Srednekolymsk
Central Indonesia Time=Asia/Makassar ~Ujung_Pandang
Philippine Standard Time|Philippine Summer Time=Asia/Manila
Omsk Standard Time|Omsk Summer Time=Asia/Omsk
Korean Standard Time=Asia/Pyongyang
Myanmar Time=Asia/Rangoon ~Yangon
Uzbekistan Standard Time|Uzbekistan Summer Time=Asia/Samarkand Tashkent
Korean Standard Time|Korean Daylight Time=Asia/Seoul ~.ROK
Singapore Standard Time=Asia/Singapore ~.Singapore
Taiwan Standard Time|Taiwan Daylight Time=Asia/Taipei ~.ROC
Georgia Standard Time|Georgia Summer Time=Asia/Tbilisi
Iran Standard Time|Iran Daylight Time=Asia/Tehran ~.Iran
Bhutan Time=Asia/Thimphu ~Thimbu
Japan Standard Time=Asia/Tokyo ~.Japan
Ulaanbaatar Standard Time|Ulaanbaatar Summer Time=Asia/Ulaanbaatar ~Choibalsan ~Ulan_Bator
GMT+06:00=Asia/Urumqi ~Kashgar
Vladivostok Standard Time|Vladivostok Summer Time=Asia/Ust-Nera Vladivostok
Yekaterinburg Standard Time|Yekaterinburg Summer Time=Asia/Yekaterinburg
Armenia Standard Time|Armenia Summer Time=Asia/Yerevan
Azores Standard Time|Azores Summer Time=Atlantic/Azores
Cape Verde Standard Time=Atlantic/Cape_Verde
South Georgia Time=Atlantic/South_Georgia
Falkland Islands Standard Time|Falkland Islands Summer Time=Atlantic/Stanley
Australian Central Standard Time|Australian Central Daylight Time=Australia/Adelaide ~South Broken_Hill ~Yancowinna
Australian Central Standard Time=Australia/Darwin ~North
Australian Central Western Standard Time|Australian Central Western Daylight Time=Australia/Eucla
Lord Howe Standard Time|Lord Howe Daylight Time=Australia/Lord_Howe ~LHI
Australian Western Standard Time|Australian Western Daylight Time=Australia/Perth ~West
GMT-05:00=Etc/GMT+5
GMT+14:00=Etc/GMT-14
Samara Standard Time|Samara Summer Time=Europe/Astrakhan Samara Saratov Ulyanovsk
GMT+00:00|Irish Standard Time=Europe/Dublin ~.Eire
GMT+00:00|GMT+01:00=Europe/Guernsey Isle_of_Man Jersey
Türkiye Standard Time|Türkiye Summer Time=Europe/Istanbul ~Asia/Istanbul ~.Turkey
Moscow Standard Time|Moscow Summer Time=Europe/Kirov Minsk Moscow ~.W-SU Simferopol Volgograd
GMT+00:00|British Summer Time=Europe/London ~Belfast ~.GB ~.GB-Eire
Indian Ocean Time=Indian/Chagos
Christmas Island Time=Indian/Christmas
Cocos Islands Time=Indian/Cocos
French Southern & Antarctic Time=Indian/Kerguelen
Seychelles Time=Indian/Mahe
Maldives Time=Indian/Maldives
Mauritius Standard Time|Mauritius Summer Time=Indian/Mauritius
Réunion Time=Indian/Reunion
Samoa Standard Time|Samoa Daylight Time=Pacific/Apia
GMT+11:00=Pacific/Bougainville
Chatham Standard Time|Chatham Daylight Time=Pacific/Chatham ~.NZ-CHAT
Easter Island Standard Time|Easter Island Summer Time=Pacific/Easter ~Chile/EasterIsland
Vanuatu Standard Time|Vanuatu Summer Time=Pacific/Efate
Phoenix Islands Time=Pacific/Enderbury ~Kanton
Tokelau Time=Pacific/Fakaofo
Fiji Standard Time|Fiji Summer Time=Pacific/Fiji
Tuvalu Time=Pacific/Funafuti
Galapagos Time|GMT-06:00=Pacific/Galapagos
Gambier Time=Pacific/Gambier
Solomon Islands Time=Pacific/Guadalcanal
Chamorro Standard Time|GMT+10:00=Pacific/Guam Saipan
Hawaii-Aleutian Standard Time=Pacific/Honolulu ~.HST ~Johnston ~US/Hawaii
Line Islands Time=Pacific/Kiritimati
Kosrae Time=Pacific/Kosrae
Marshall Islands Time=Pacific/Kwajalein ~.Kwajalein Majuro
Marquesas Time=Pacific/Marquesas
American Samoa Standard Time=Pacific/Midway Pago_Pago ~Samoa ~US/Samoa
Nauru Time=Pacific/Nauru
Niue Time=Pacific/Niue
Norfolk Island Standard Time|Norfolk Island Daylight Time=Pacific/Norfolk
New Caledonia Standard Time|New Caledonia Summer Time=Pacific/Noumea
Palau Time=Pacific/Palau
Pitcairn Time=Pacific/Pitcairn
Pohnpei Time=Pacific/Ponape ~Pohnpei
Papua New Guinea Time=Pacific/Port_Moresby
Cook Islands Standard Time|Cook Islands Summer Time=Pacific/Rarotonga
Tahiti Time=Pacific/Tahiti
Gilbert Islands Time=Pacific/Tarawa
Tonga Standard Time|Tonga Summer Time=Pacific/Tongatapu
Chuuk Time=Pacific/Truk ~Chuuk ~Yap
Wake Island Time=Pacific/Wake
Wallis & Futuna Time=Pacific/Wallis
Coordinated Universal Time=.UTC ~Etc/GMT ~GMT+0 ~GMT-0 ~GMT0 ~Greenwich ~UCT ~UTC ~Universal ~Zulu ~.GMT ~.GMT+0 ~.GMT-0 ~.GMT0 ~.Greenwich ~.UCT ~.Universal ~.Zulu`;
// Summer time, in 1970 to 2037, that the offsets don't show, such as a year in which the standard
// time changed too: + where it is summer time, - where it isn't, from when, and for how long or for
// good, both in half hours since 1970 (base 36).
const SUMMER_TIMES = `
Africa/Algiers +2rc0.67y
Africa/Windhoek +hww2.1vu
Africa/Tripoli +a8pa.6ry +g8xc.7s0
America/Adak America/Nome +5022.6zy
America/Anchorage +5020.6zy
America/Argentina/Rio_Gallegos America/Argentina/Salta America/Argentina/La_Rioja America/Argentina/Tucuman America/Argentina/San_Juan America/Argentina/Ushuaia America/Buenos_Aires America/Catamarca America/Cordoba America/Jujuy America/Mendoza +b6hi.5mo
America/Argentina/San_Luis +b6hi.5mo +eaw0.1o6
America/Asuncion +kktk.by
America/Boa_Vista +bk88.9a
America/Cancun +a8sg.7im +aqtc.2z2
America/Cambridge_Bay +azr6.7ry -bl0e.ea +bqpu.7ry
America/Chihuahua +am9u.7im +jmv6.7ry
America/Ciudad_Juarez +am9u.7im -jun4.168
America/Coyhaique +gsg8.mta +kjs8
America/Dawson_Creek +vhw.4im
America/Dawson America/Whitehorse +iuv8.8t6
America/Edmonton America/Inuvik +l40i
America/Grand_Turk +i3we.8ta
America/Havana +cv5m.z00 +l40a.mk0
America/Indiana/Tell_City America/Indiana/Winamac +dmdq.7s0
America/Indiana/Petersburg +2qwg.6zy +dmdq.7s0 +dz34.8ta
America/Indiana/Knox +7zn4.7im +dmdq.7s0
America/Indiana/Marengo America/Louisville +1ib2.aw0
America/Indiana/Vincennes +dmdq.7s0 +dz34.8ta
America/Iqaluit America/Kentucky/Monticello +bd8g.7ry
America/Juneau +3vlw.6qo
America/Managua -89mo.a40
America/Metlakatla -icpw.2zg
America/Merida -4iao.beo
America/Menominee +18z2.6qo
America/Montevideo +1ks0.6c5
America/North_Dakota/Center +8d4i.7im
America/North_Dakota/Beulah +f3si.8ta
America/North_Dakota/New_Salem +chxu.7im
America/Noronha +bk84.9a
America/Ojinaga +am9u.7im +jm36.8jy
America/Recife +bk86.9a
America/Rankin_Inlet +bd8g.7ry +bqps.7ry
America/Punta_Arenas +gsg8.mta +himw
America/Santiago +gsg8.mta
America/Resolute +bd8g.7ry +bqps.7ry +dmds.7ry +dz34.8ta
America/Scoresbysund +kdte.7s0
America/Winnipeg +l40g
Antarctica/Macquarie +exsw.k80
America/Vancouver +l40k
Antarctica/Casey -eyhc.56o -fpyo.45c -ibtc.5yo -ipao.5pc -j2s0.5yo -jg9c.5yo -jtqo.5pc
Antarctica/Palmer -1iyo.3mo -4sxc.5pc -56eo.5pc -5k5c.5g0 -5xmo.5g0 -6b40.6qo -6olc.5pc -722o.5pc -7ftc.5g0 -7s9c.6hc -86s0.5pc -8k9c.5pc -8xqo.5pc -9b80.5pc -9oyo.5g0 -a2g0.680 -afxc.5pc -asw0.700 -b6w0.5pc -bkmo.5g0 -by40.5g0 -cblc.5g0 -cp2o.5pc -d2k0.5pc -dg1c.5pc -dts0.5g0 -e79c.680 -ekqo.5pc -ey80.6hc -fbpc.7s0 -fndc.9c0 -g1dc.8tc -gf40.8k0
Asia/Amman -1aeo.4eo -1mlc.5pc -202o.5pc -2dtc.6qo -2rao.5pc -34s0.5pc -5qdc.6qo -6440.6qo -6hlc.6qo -6v2o.700 -79uo.5pc -7n2o.5yo -801c.680 -8dio.6hc -8qqo.6qo -9480.680 -9hyo.5yo -9vg0.680 -a8xc.680 -ameo.680 -b300.3dc -bd40.700 -bqlc.700 -c4c0.6qo -chtc.7s0 -cvao.7io -d91c.6qo -dmio.7s0 -e000.7s0 -edhc.81c -eqyo.81c -f4g0.81c -fi6o.7s0 -gmmo.81c -h040.81c -hduo.7s0 -hrc0.7s0 -i4tc.7s0 -iiao.7s0 -ivs0.81c -j99c.81c
Asia/Almaty Asia/Omsk Asia/Tashkent +7zd4.6qq
Asia/Anadyr +4lna.6s0 +7zcs.6qq +f4a4.81e
Asia/Ashgabat Asia/Yekaterinburg +7zd6.6qq
Asia/Aqtobe +4852.6ry +4lno.6s0 +7zd6.6qq
Asia/Atyrau +4lno.6s0 +7zd6.6qq +azh6.81e +cv58.81c
Asia/Aqtau +4lno.6s0 +7zd6.6qq +cv58.81c
Asia/Baku +7zd8.6qq +8cum.6qo
Asia/Bishkek +7zd4.5o0 +d8mj.53t
Asia/Barnaul +7zd2.6qq +9js0.494
Asia/Colombo -9x9c.5pc
Asia/Chita Asia/Yakutsk +7zcy.6qq
Asia/Damascus -4o0.5g0 -i5c.5pc -vmo.5pc -1940.5pc -1mlc.5pc -202o.5pc -2dtc.5pc -2rao.4eo -34s0.4o0 -4zo0.6hc -5d5c.6hc -62ao.8k0 -6gao.92o -6uao.8k0 -78k0.6qo -7m1c.6qo -7zio.6qo -8d9c.6hc -8qhc.6qo -9480.6qo -9hpc.6qo -9v6o.6qo -a8o0.6qo -am5c.6qo -azmo.700 -bddc.6qo -bquo.6qo -c4c0.6qo -chtc.6qo -cvao.700 -d91c.6qo -dmio.6hc -e000.81c -edqo.7s0 -eqyo.81c -f4pc.7s0 -fi6o.7s0 -fvo0.7s0 -g95c.7s0 -gmmo.81c -h040.81c -hdlc.81c -hrc0.7s0 -i4tc.7s0 -iiao.7s0 -ivs0.81c -j99c.81c
Asia/Dushanbe +7zd4.602
Asia/Famagusta +hdg2.63s
Asia/Irkutsk +7zd0.6qq
Asia/Kamchatka +7zcs.6qq +f4a4.81e
Asia/Krasnoyarsk +7zd2.6qq
Asia/Khandyga +7zcy.6qq -fhxc.680
Asia/Magadan Asia/Srednekolymsk +7zcu.6qq
Asia/Novosibirsk +7zd2.6qq +8sk0.4ig
Asia/Oral +4852.6ry +4lno.6s0 +7856.6qq -8aeo.2fu +cv58.81c
Asia/Novokuznetsk +7zd2.6qq +f4ae.81e
Asia/Qyzylorda +4852.6ry +4lno.6s0 +7zd6.6qq -8aeo.2fs +cv56.81c
Asia/Qostanay +4852.6ry +4lno.6s0 +7zd6.6qq +cv56.81c
Asia/Samarkand +4852.6ry +4lno.6s0
Asia/Sakhalin +7zcu.6qq +a8i6.7s2
Asia/Tbilisi +7zd8.6qq +93t6.6qm +9v14.l9a +cyo0.4im
Asia/Tomsk +7zd2.6qq +c5dc.6l4
Asia/Vladivostok +7zcw.6qq
Asia/Ust-Nera +7zcu.6qq -fhxc.680
Atlantic/Azores +8tlc.3he
Asia/Yerevan +7zd8.6qq +9ham.6qo
Atlantic/Stanley +5wg6.81c
Europe/Astrakhan Europe/Kirov +7858.6qq +8cuk.6qq
Europe/Chisinau +7nc0.5ao
Europe/Istanbul +33lc.396 +hdg2.62g
Europe/Lisbon +8cuq.6qo +9v1e.7s0
Europe/Kaliningrad Europe/Riga Europe/Tallinn +785a.6qq
Europe/Kiev +7peo.gpc
Europe/Minsk Europe/Moscow +7zda.6qq
Europe/Samara +7858.6qq +7zda.6qq +f4ak.81e
Europe/Simferopol +93tc.1g0 +a8iq.7s0 -gmmo.7s0
Europe/Saratov Europe/Volgograd +6unw.6qq +8cuk.6qq
Europe/Ulyanovsk +7858.6qq +7zda.6qq
Europe/Vilnius +785a.6qq +am02.7s0 +azhe.81c
Pacific/Apia +foi4.3sk
Pacific/Easter +4faw.5pa +gsg8.mta`;

let zoneFacts;
const zoneFact = id => {
  if (!zoneFacts) {
    zoneFacts = new Map();
    for (const line of ZONE_NAMES.trim().split('\n')) {
      const [names, zones] = line.split('=');
      let region = '', main;
      for (const word of zones.split(' ')) {
        const other = word[0] === '~', name = other ? word.slice(1) : word, cut = name.lastIndexOf('/') + 1;
        if (cut) region = name.slice(0, cut);
        const id = name[0] === '.' ? name.slice(1) : region + name.slice(cut);
        if (!other) main = { id, names:names.split('|'), summers:[] };
        zoneFacts.set(id, main);
      }
    }
    for (const line of SUMMER_TIMES.trim().split('\n')) {
      const words = line.split(' ');
      const summers = words.filter(w => /^[+-]/.test(w)).map(w => {
        const [from, hours] = w.slice(1).split('.').map(n => parseInt(n, 36) * 18e5);
        return { from, to:hours === undefined ? Infinity : from + hours, summer:w[0] === '+' };
      });
      for (const id of words) if (!/^[+-]/.test(id)) zoneFacts.get(id).summers = summers;
    }
  }
  return zoneFacts.get(id);
};

const zoneTables = new Map();
// All that a page needs to work out local times itself. The changes of the zone are rows of when,
// and the offset from then on, both in milliseconds.
export function zoneTable(id, changes) {
  let table = zoneTables.get(id);
  if (table) return table;
  const fact = zoneFact(id), rows = changes().filter(([, offset], i, all) => !i || offset !== all[i - 1][1]);
  let spans = rows.map(([from, offset], i) => {
    const to = rows[i + 1]?.[0] ?? Infinity;
    return { from, to, offset, summer:i > 0 && to - from < 345 * 864e5 && offset > rows[i - 1][1] && offset > rows[i + 1][1] };
  });
  for (const known of fact?.summers ?? []) spans = spans.flatMap(span => {
    const from = Math.max(span.from, known.from), to = Math.min(span.to, known.to);
    if (from >= to || span.summer === known.summer) return [span];
    return [{ ...span, to:from }, { ...span, from, to, summer:known.summer }, { ...span, from:to }].filter(s => s.from < s.to);
  });
  const byOffset = summer => {
    const minutes = Math.trunc((spans.findLast(s => s.summer === summer)?.offset ?? 0) / 6e4), two = n => String(Math.trunc(n)).padStart(2, '0');
    return 'GMT' + (minutes < 0 ? '-' : '+') + two(Math.abs(minutes) / 60) + ':' + two(Math.abs(minutes) % 60);
  };
  table = { id:fact?.id ?? id, spans:spans.map(s => `${s.from},${s.offset},${+s.summer};`).join(''),
    standard:fact?.names[0] ?? byOffset(false), summer:fact?.names[1] ?? byOffset(true) };
  if (zoneTables.size >= 32) zoneTables.clear();
  zoneTables.set(id, table);
  return table;
}

// Unicode date fields are order-independent in a skeleton. The resolved
// widths are the ones actually chosen for the locale, including stand-alone
// month forms and a possible two-digit hour or minute.
const dateWidths = {numeric:1,'2-digit':2,short:3,long:4,narrow:5};
const dateZones = {short:'z',long:'zzzz',shortOffset:'O',longOffset:'OOOO',shortGeneric:'v',longGeneric:'vvvv'};
const hourCodes = {h11:'K', h12:'h', h23:'H', h24:'k'};
const datePatterns = new Map();
function datePlan(tag, options, call) {
  const key = JSON.stringify([tag, options]);
  if (datePatterns.has(key)) return datePatterns.get(key);
  const base = numericLocale(tag, false, call) || 'en-US';
  const ask = localeData(tag, null, {}, call);
  const localeKeys = [], formatKeys = [], styleKeys = [];
  const option = (k, name, test) => {
    const given = ask[name];
    const value = test(options[name]) ? options[name] : test(given) ? given : undefined;
    if (value) {
      formatKeys.push(k, value);
      if (k !== 'hc') styleKeys.push(k, value);
      if (value === given) localeKeys.push(k, value);
    }
    return value;
  };
  if (options.calendar === 'islamicc') options = {...options, calendar:'islamic-civil'};
  if (options.calendar === 'ethiopic-amete-alem') options = {...options, calendar:'ethioaa'};
  const calendar = option('ca','calendar', k => k && availableValues('calendar', call).includes(k));
  const cycles = Object.keys(hourCodes);
  let cycle = option('hc','hourCycle', k => options.hour12 === undefined && cycles.includes(k));
  if (options.hour12 !== undefined || !cycle && (options.hour || options.timeStyle)) {
    const preferred = call('getHourCycles', base)[0];
    const alt = options.hour12 ? (ask.language === 'ja' ? 'h11' : 'h12') : 'h23';
    cycle = options.hour12 === undefined || options.hour12 === preferred.startsWith('h1') ? preferred : alt;
    if (options.hour12 !== undefined) formatKeys.push('hc', cycle);
  }
  const system = option('nu','numberingSystem', k => k && availableValues('numberingSystem', call).includes(k));
  const extend = list => base + (list.length ? '-u-' + list.join('-') : '');
  const locale = extend(formatKeys);
  const defaultCal = call('calendar', locale);
  const resolved = {
    locale:extend(localeKeys), calendar:calendar || (defaultCal === 'islamic' || defaultCal === 'islamic-rgsa' ? 'islamic-tbla' : defaultCal),
    numberingSystem:system || call('digits', locale), timeZone:namedZone(options.timeZone || 'UTC', call)
  };
  const timeZone = /^[+-]/.test(resolved.timeZone) ? 'GMT' + resolved.timeZone : resolved.timeZone;
  const {dateStyle, timeStyle, _temporal} = options;
  const fields = {weekday:'E', era:'G', year:'y', month:'M', day:'d', dayPeriod:'B',
    hour:hourCodes[cycle] || 'j', minute:'m', second:'s'};
  let skeleton = '';
  for (const [k,ch] of Object.entries(fields))
    if (options[k] !== undefined) skeleton += ch.repeat(dateWidths[options[k]]);
  if (options.fractionalSecondDigits) skeleton += 'S'.repeat(options.fractionalSecondDigits);
  if (options.timeZoneName) skeleton += dateZones[options.timeZoneName];
  let chosen = call('datePattern', locale, {skeleton,dateStyle,timeStyle});
  if (_temporal && (dateStyle || timeStyle)) {
    let fskel = chosen.skeleton;
    if (_temporal === 'PlainYearMonth') fskel = fskel.replace(/[^GyYuUrML]/g, '');
    else if (_temporal === 'PlainMonthDay') fskel = fskel.replace(/[^MLd]/g, '');
    else if (_temporal === 'PlainTime' || _temporal === 'PlainDateTime') fskel = fskel.replace(/[zZvVOxX]/g, '');
    if (fskel && fskel !== chosen.skeleton) chosen = call('datePattern', locale, {skeleton:fskel});
  }
  let pattern = chosen.pattern;
  skeleton = chosen.skeleton;
  if (timeStyle && formatKeys.includes('hc')) {
    // When only the cycle changes within a 12/24 hour family, keep
    // localized punctuation and field widths from the original style.
    const original = call('datePattern', extend(styleKeys), {dateStyle, timeStyle});
    const oldHour = original.skeleton.match(/[hHkK]+/)?.[0];
    if (oldHour) {
      if (hourCodes[cycle] === oldHour[0]) {
        pattern = original.pattern;
        skeleton = original.skeleton;
      } else if (/[hK]/.test(oldHour) === cycle.startsWith('h1')) pattern = original.pattern;
      else {
        const requested = original.skeleton.replace(/[aBb]+/g, '').replace(/[hHkK]/g, hourCodes[cycle]);
        pattern = call('datePattern', locale, {skeleton:requested}).pattern;
      }
    }
  }
  const hour = skeleton.match(/[hHkK]/);
  if (hour) {
    cycle ||= cycles.find(k => hourCodes[k] === hour[0]);
    resolved.hourCycle = cycle;
    resolved.hour12 = cycle.startsWith('h1');
    // ICU sometimes normalizes the cycle within the 12/24 hour family.
    const ch = hourCodes[cycle];
    pattern = pattern.replace(/'[^']*'|[hHkK]/g, m => m[0] === "'" ? m : ch);
    skeleton = skeleton.replace(/[hHkK]/g, ch);
  }
  if (dateStyle || timeStyle) {
    if (dateStyle) resolved.dateStyle = dateStyle;
    if (timeStyle) resolved.timeStyle = timeStyle;
  } else {
    const numericWidth = n => n === 2 ? '2-digit' : 'numeric';
    const nameWidth = n => n >= 5 ? 'narrow' : n === 4 ? 'long' : 'short';
    const map = {weekday:/[Eec]+/,era:/G+/,year:/y+/,month:/[ML]+/,day:/d+/,
      dayPeriod:/[Bb]+/,hour:/[hHkK]+/,minute:/m+/,second:/s+/};
    for (const [k,re] of Object.entries(map)) {
      const n = skeleton.match(re)?.[0].length;
      if (!n || k === 'era' && n < 3 && !options.era) continue;
      resolved[k] = k === 'month' && n >= 3 || ['weekday','era','dayPeriod'].includes(k)
        ? nameWidth(n) : numericWidth(n);
    }
    if (options.fractionalSecondDigits) resolved.fractionalSecondDigits = options.fractionalSecondDigits;
    if (options.timeZoneName) resolved.timeZoneName = options.timeZoneName;
  }
  const plan = {resolved,locale,timeZone,pattern,skeleton};
  if (datePatterns.size >= 128) datePatterns.clear();
  datePatterns.set(key,plan);
  return plan;
}

let lastNumberPlan;
export function nativeIntl({cls, method, locales = [], options = {}, args = []}, request) {
  const call = (method, locale, options, a, b) => {
    // Both numericLocale and datePlan place nu last in the formatter tag.
    const system = missingDigits.size && locale?.split('-nu-')[1];
    const zero = system && missingDigits.get(system);
    if (zero && method === 'digits') return system;
    const compact = (locale === 'en-IN' || locale?.startsWith('en-IN-u-')) &&
      options?.skeleton?.includes('compact-short');
    const adapt = (zero || compact) && /^(number|numbers|numberRange|relative|date|dateRange)$/.test(method);
    const keepParts = options?.parts;
    if (zero && (adapt || method === 'datePattern')) locale = locale.slice(0, -system.length) + 'latn';
    if (adapt && !keepParts) options = {...options, parts:true};
    const json = request(JSON.stringify({method, locale, options, a, b}));
    if (!json) throw new RangeError('Invalid locale or unsupported Intl operation');
    const result = JSON.parse(json);
    if (!adapt || result === false) return result;
    const format = parts => localizeFields(parts, zero, compact, keepParts);
    return method === 'numbers' ? result.map(format) : format(result);
  };
  const unsupported = {error:'Unsupported native Intl operation', name:'TypeError'};
  try {
    // Layout needs ICU's dictionary line boundaries, independent of
    // the language declared by the page. Keep them out of Intl.Segmenter.
    if (cls === 'TextLayout') return call('segment', 'und', {granularity:'line'}, args[0]);
    if (cls === 'Temporal') return {value:call(method, 'en', options)};
    const tags = [...new Set(locales.map(l => canonicalLocale(l, call)))];
    if (method === 'supportedValuesOf') return {value:availableValues(args[0],call)};
    if (method === 'getCanonicalLocales') return {value:tags};
    if (method === 'lower' || method === 'upper') return {value:call(method,tags[0],{},args[0])};
    if (method === 'validateTimeZone') return {value:namedZone(args[0],call)};
    if (method === 'zoneTable') {
      const id = namedZone(args[0], call);
      return {value:zoneTable(id, () => {
        const rows = [];
        for (let at = -8.64e15; at < 8.64e15;) {
          const [from, to, offset] = call('zoneSpan', 'und', {timeZone:id}, String(at));
          rows.push([from, offset]);
          at = to;
        }
        return rows;
      })};
    }
    if (cls === 'Locale') return {value:localeData(tags[0], method, options, call)};
    const numeric = cls === 'NumberFormat' || cls === 'PluralRules' ||
      cls === 'DurationFormat' || cls === 'RelativeTimeFormat';
    const accepts = tag => numeric ? !!numericLocale(tag, cls === 'PluralRules', call)
      : call(cls === 'Collator' ? 'collatorLocale' : 'supportedLocale', tag);
    if (method === 'supportedLocalesOf') {
      if (options.localeMatcher !== undefined && !['lookup','best fit'].includes(options.localeMatcher))
        throw new RangeError('Invalid localeMatcher');
      return {value:tags.filter(accepts)};
    }
    let locale = (tags.length > 1 ? tags.find(accepts) : tags[0]) || 'en-US';
    const o = {locale};
    const dateFormat = cls === 'DateTimeFormat' || cls === 'Date';
    if (numeric) {
      // Only a supported nu keyword participates in number formatting.
      // An option can override the digits without changing the locale tag.
      const plural = cls === 'PluralRules';
      const base = numericLocale(locale, plural, call) || numericLocale('en-US', plural, call) || 'en-US';
      const nu = locale.split('-x-')[0].match(/-u-(?:[a-z0-9]{2,8}-)*?nu-([a-z0-9]{3,8})(?=-|$)/i)?.[1];
      const valid = value => value && availableValues('numberingSystem', call).includes(value);
      const preferred = !plural && valid(nu) ? nu : '';
      const digits = valid(options.numberingSystem) ? options.numberingSystem : preferred;
      o.locale = base + (preferred && preferred === digits ? '-u-nu-' + preferred : '');
      locale = base + (digits ? '-u-nu-' + digits : '');
    }
    const resolved = method === 'resolvedOptions';
    const arg = args[0];
    const value = arg && typeof arg === 'object' ? arg.n ?? arg.b : arg;
    const range = method === 'formatRange' || method === 'formatRangeToParts';
    if (method === 'formatToParts' || method === 'formatRangeToParts') o.parts = true;
    const interval = name => {
      const end = args[1]?.n ?? args[1]?.b ?? args[1];
      if (Number.isNaN(Number(value)) || Number.isNaN(Number(end))) throw new RangeError('Invalid range');
      return {value:call(name, locale, o, String(value), String(end))};
    };
    const run = name => ({value:call(name, locale, o, String(value), args[1])});
    const choice = (key, values, fallback) => {
      const v = options[key] ?? fallback;
      if (!values.includes(v)) throw new RangeError('Invalid option ' + key);
      return v;
    };
    if (cls === 'DurationFormat') {
      if (resolved) {
        o.numberingSystem = call('digits', locale);
        o.style = options.style;
        for (const name of durationUnits) {
          o[name + 's'] = options[name + 's'];
          o[name + 'sDisplay'] = options[name + 'sDisplay'];
        }
        if (options.fractionalDigits !== undefined) o.fractionalDigits = options.fractionalDigits;
        return {value:o};
      }
      return {value:durationText(options, arg, o.parts, {
        number(settings, decimal) {
          const plan = {};
          numberPlan(plan, settings, call, locale, false, false);
          const request = {skeleton:numberSkeleton(plan), parts:true};
          const result = call('number', locale, request, decimal);
          return result === false ? call('number', locale, {...plan, ...request}, decimal) : result;
        },
        separator() {
          const pattern = call('datePattern', locale, {skeleton:'HHmmss'}).pattern;
          return /[HhKk]\.m/.test(pattern) ? '.' : ':';
        },
        list: (opts, texts) => call('list', locale, opts, texts),
      })};
    }
    if (cls === 'DisplayNames') {
      if (options.type === undefined) throw new TypeError('Missing type');
      o.style = choice('style',['long','short','narrow'],'long');
      o.type = choice('type',['language','region','script','currency','calendar','dateTimeField']);
      o.fallback = choice('fallback',['code','none'],'code');
      const display = choice('languageDisplay',['dialect','standard'],'dialect');
      if (o.type === 'language') o.languageDisplay = display;
      if (method === 'of') {
        const original = String(value);
        let code = original;
        const invalid = () => { throw new RangeError('Invalid display name code'); };
        if (o.type === 'language') {
          if (!/^(?:[a-z]{2,3}|[a-z]{5,8})(?:-[a-z]{4})?(?:-[a-z]{2}|-\d{3})?(?:-[\da-z]{5,8}|-\d[\da-z]{3})*$/i.test(code)) invalid();
          code = call('canonical',code);
        } else if (o.type === 'region' || o.type === 'currency') {
          if (!(o.type === 'region' ? /^([a-z]{2}|\d{3})$/i : /^[a-z]{3}$/i).test(code)) invalid();
          if (o.type === 'currency') {
            code = code.toUpperCase();
            // The display-name repertoire is the same one exposed through
            // supportedValuesOf. ICU can also name withdrawn currency codes.
            if (!availableValues('currency',call).includes(code)) return {value:o.fallback === 'code' ? code : null};
          }
        } else if (o.type === 'script') {
          if (!/^[a-z]{4}$/i.test(code)) invalid();
        } else if (o.type === 'calendar') {
          if (!/^[a-z\d]{3,8}(-[a-z\d]{3,8})*$/i.test(code)) invalid();
          if (code !== code.toLowerCase()) return {value:o.fallback === 'code' ? original : null};
        }
        const label = call('displayName',locale,o,code);
        return {value:label || (o.fallback === 'code' ? original : null)};
      }
    } else if (cls === 'NumberFormat' || cls === 'PluralRules') {
      const plural = cls === 'PluralRules';
      if (resolved) {
        numberPlan(o, options, call, locale, plural, true);
        return {value:o};
      }
      const key = JSON.stringify([cls,locale,options]);
      if (key !== lastNumberPlan?.key) {
        const settings = {};
        numberPlan(settings, options, call, locale, plural, false);
        lastNumberPlan = {key, skeleton:numberSkeleton(settings), settings};
      }
      const {skeleton, settings} = lastNumberPlan;
      o.skeleton = skeleton;
      if (plural) o.type = settings.type;
      if (!plural && method === 'formatMany') return {value:call('numbers', locale, o, args[0])};
      const a = decimalArgument(args[0]);
      const pair = range || method === 'selectRange';
      const b = pair ? decimalArgument(args[1]) : undefined;
      if (pair && (a === 'NaN' || b === 'NaN')) throw new RangeError('Invalid range');
      const name = plural ? (pair ? 'pluralRange' : 'select') : (pair ? 'numberRange' : 'number');
      let result = call(name, locale, o, a, b);
      if (result === false && name === 'number') {
        result = call(name, locale, {...settings, ...o}, a);
      }
      if (o.parts) {
        for (const part of result) {
          if (settings.unit === 'percent' && part.type === 'percentSign') part.type = 'unit';
          if (part.type !== 'integer') continue;
          const input = part.source === 'endRange' ? b : a;
          if (input === 'NaN') part.type = 'nan';
          if (input === 'Infinity' || input === '-Infinity') part.type = 'infinity';
        }
      }
      return {value:result};
    } else if (dateFormat) {
      const plan = datePlan(locale, options, call);
      if (resolved) return {value:plan.resolved};
      if (method === 'zoneSpan') return {value:call(method, 'und', plan, String(value))};
      locale = plan.locale;
      o.timeZone = plan.timeZone;
      o.skeleton = plan.skeleton;
      o.pattern = plan.pattern;
      if (range || method === 'format' || o.parts || cls === 'Date') {
        const r = range ? interval('dateRange') : run('date');
        // Normalize CLDR's thin spaces around range separators and
        // narrow no-break spaces before day periods, also in literals.
        const spaces = s => s.replace(/[\u2009\u202f]/g, ' ');
        if (!o.parts) r.value = spaces(r.value);
        else for (const part of r.value) part.value = spaces(part.value);
        return r;
      }
    } else if (cls === 'ListFormat') {
      o.type = choice('type', ['conjunction','disjunction','unit'], 'conjunction');
      o.style = choice('style', ['long','short','narrow'], 'long');
      if (method === 'format' || o.parts) {
        const parts = arg.length ? call('list', locale, o, arg) : [];
        return {value:o.parts ? parts : parts.map(p => p.value).join('')};
      }
    } else if (cls === 'RelativeTimeFormat') {
      o.style = choice('style', ['long','short','narrow'], 'long');
      o.numeric = choice('numeric', ['always','auto'], 'always');
      if (resolved) o.numberingSystem = call('digits', locale);
      else {
        if (!Number.isFinite(Number(value))) throw new RangeError('Invalid relative time');
        const unit = args[1].replace(/s$/, '');
        return {value:call('relative', locale, o, String(value), unit)};
      }
    } else if (cls === 'Collator') {
      choice('localeMatcher', ['lookup','best fit'], 'best fit');
      o.usage = choice('usage', ['sort','search'], 'sort');
      if (options.collation !== undefined) {
        const co = String(options.collation);
        if (!/^[a-z0-9]{3,8}(?:-[a-z0-9]{3,8})*$/i.test(co)) throw new RangeError('Invalid collation');
        o.collation = co;
      }
      if (options.numeric !== undefined) o.numeric = !!options.numeric;
      if (options.caseFirst !== undefined)
        o.caseFirst = choice('caseFirst', ['upper','lower','false']);
      o.sensitivity = choice('sensitivity', ['base','accent','case','variant'], 'variant');
      if (options.ignorePunctuation !== undefined) o.ignorePunctuation = !!options.ignorePunctuation;
      if (resolved) return {value:call('collatorOptions', locale, o)};
      if (method === 'order' || method === 'weigh') return {value:call(method, locale, o, arg)};
      if (method === 'compare') return run('compare');
    } else if (cls === 'Segmenter') {
      o.granularity = choice('granularity',['grapheme','word','sentence'],'grapheme');
      if (method === 'segment' || method === 'segmentAt') return run(method);
    } else return unsupported;
    return resolved ? {value:o} : unsupported;
  } catch (e) {
    return {name:e.name, error:e.message};
  }
}
