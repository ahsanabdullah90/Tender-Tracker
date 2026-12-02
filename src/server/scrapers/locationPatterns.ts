const PUNJAB_LOCATION_PATTERNS: Array<[RegExp, string]> = [
  // Multi-word and abbreviated forms first
  [/\b(?:d\.?\s*g\.?\s*khan|dera\s+ghazi\s+khan)\b/i, 'Dera Ghazi Khan'],
  [/\b(?:r\.?\s*y\.?\s*khan|rahim\s+yar\s+khan)\b/i, 'Rahim Yar Khan'],
  [/\b(?:t\.?\s*t\.?\s*singh|toba\s+tek\s+singh)\b/i, 'Toba Tek Singh'],
  [/\b(?:m\.?\s*b\.?\s*din|mandi\s+(?:bahauddin|baha\s*-?\s*ud\s*-?\s*din))\b/i, 'Mandi Bahauddin'],
  [/\bnankana(?:\s+sahib)?\b/i, 'Nankana Sahib'],
  [/\bkot\s+addu\b/i, 'Kot Addu'],
  [/\bpind\s+dadan\s+khan\b/i, 'Pind Dadan Khan'],
  [/\bkallar\s+kahar\b/i, 'Kallar Kahar'],
  [/\bfort\s+abbas\b/i, 'Fort Abbas'],
  [/\bahm[ae]d\s*pur\s+east\b/i, 'Ahmadpur East'],
  [/\bkahror\s+pacc?a\b/i, 'Kahror Pacca'],
  [/\bwah\s+cantt\b/i, 'Wah Cantt'],
  // All 41 Punjab districts & major cities/tehsils
  [/\blahore\b/i, 'Lahore'],
  [/\brawalpindi\b/i, 'Rawalpindi'],
  [/\bfaisal\s*abad\b/i, 'Faisalabad'],
  [/\bmultan\b/i, 'Multan'],
  [/\bgujran\s*wala\b/i, 'Gujranwala'],
  [/\bsialkot\b/i, 'Sialkot'],
  [/\bbahawal\s*pur\b/i, 'Bahawalpur'],
  [/\bsargodha\b/i, 'Sargodha'],
  [/\bsheikhu\s*pura\b/i, 'Sheikhupura'],
  [/\bjhang\b/i, 'Jhang'],
  [/\bgujrat\b/i, 'Gujrat'],
  [/\bsahiwal\b/i, 'Sahiwal'],
  [/\bkasur\b/i, 'Kasur'],
  [/\bokara\b/i, 'Okara'],
  [/\bchiniot\b/i, 'Chiniot'],
  [/\bhafizabad\b/i, 'Hafizabad'],
  [/\bkhanewal\b/i, 'Khanewal'],
  [/\bmuzaffar\s*garh\b/i, 'Muzaffargarh'],
  [/\bjhelum\b/i, 'Jhelum'],
  [/\bpakpattan\b/i, 'Pakpattan'],
  [/\bvehari\b/i, 'Vehari'],
  [/\bbahawal\s*nagar\b/i, 'Bahawalnagar'],
  [/\bnarowal\b/i, 'Narowal'],
  [/\bchakwal\b/i, 'Chakwal'],
  [/\bkhushab\b/i, 'Khushab'],
  [/\bmianwali\b/i, 'Mianwali'],
  [/\battock\b/i, 'Attock'],
  [/\blodhran\b/i, 'Lodhran'],
  [/\blayyah\b/i, 'Layyah'],
  [/\bbhakkar\b/i, 'Bhakkar'],
  [/\brajanpur\b/i, 'Rajanpur'],
  [/\bmurree\b/i, 'Murree'],
  [/\btalagang\b/i, 'Talagang'],
  [/\btaunsa\b/i, 'Taunsa'],
  [/\bwazirabad\b/i, 'Wazirabad'],
  [/\btaxila\b/i, 'Taxila'],
  [/\bsadiqabad\b/i, 'Sadiqabad'],
  [/\bburewala\b/i, 'Burewala'],
  [/\bkamalia\b/i, 'Kamalia'],
  [/\bkhanpur\b/i, 'Khanpur'],
  [/\bchishtian\b/i, 'Chishtian'],
  [/\bhasilpur\b/i, 'Hasilpur'],
  [/\barifwala\b/i, 'Arifwala'],
  [/\bpattoki\b/i, 'Pattoki'],
  [/\bgojra\b/i, 'Gojra'],
  [/\bsamundri\b/i, 'Samundri'],
  [/\bjaranwala\b/i, 'Jaranwala'],
  [/\bshakargarh\b/i, 'Shakargarh'],
  [/\bdaska\b/i, 'Daska'],
  [/\bkamoke\b/i, 'Kamoke'],
  [/\bbhalwal\b/i, 'Bhalwal'],
  [/\bshorkot\b/i, 'Shorkot'],
  [/\bmailsi\b/i, 'Mailsi'],
  [/\bkabirwala\b/i, 'Kabirwala'],
  [/\bsohawa\b/i, 'Sohawa'],
  [/\bharoonabad\b/i, 'Haroonabad'],
  [/\balipur\b/i, 'Alipur'],
  [/\bjatoi\b/i, 'Jatoi'],
  [/\bliaquatpur\b/i, 'Liaquatpur'],
  [/\bdunyapur\b/i, 'Dunyapur'],
  [/\byazman\b/i, 'Yazman'],
  [/\bbhera\b/i, 'Bhera'],
  [/\bjauharabad\b/i, 'Jauharabad']
];

const GB_LOCATION_PATTERNS: Array<[RegExp, string]> = [
  [/\bskardu\b/i, 'Skardu'],
  [/\bchilas\b/i, 'Chilas'],
  [/\bnagar\b/i, 'Nagar'],
  [/\bhunza\b/i, 'Hunza'],
  [/\bghizer\b/i, 'Ghizer'],
  [/\bshigar\b/i, 'Shigar'],
  [/\bkharmang\b/i, 'Kharmang'],
  [/\bghanchee?\b/i, 'Ghanche'],
  [/\bastore?\b/i, 'Astore'],
  [/\bdiamer\b/i, 'Diamer'],
  [/\bdarel\b/i, 'Darel'],
  [/\btangir\b/i, 'Tangir'],
  [/\broun?du\b/i, 'Roundu'],
  [/\bkhaplu\b/i, 'Khaplu'],
  [/\bgupis\b/i, 'Gupis'],
  [/\byasin\b/i, 'Yasin'],
  [/\bgilgit\b(?!\s*[-–—]\s*baltistan)/i, 'Gilgit']
];

const AJK_LOCATION_PATTERNS: Array<[RegExp, string]> = [
  [/\b(?:muzaffar\s*abad|mzd)\b/i, 'Muzaffarabad'],
  [/\bmirpur\b/i, 'Mirpur'],
  [/\bbagh\b/i, 'Bagh'],
  [/\bneel[au]m\b/i, 'Neelum'],
  [/\b(?:rawalakot|poonch)\b/i, 'Rawalakot'],
  [/\b(?:sudhan[ao]ti|pallandri)\b/i, 'Sudhanoti'],
  [/\bbhimbe?r\b/i, 'Bhimber'],
  [/\bkotli\b/i, 'Kotli'],
  [/\b(?:hattian(?:\s+bala)?|jhelum\s+valley)\b/i, 'Hattian'],
  [/\bhaveli\b/i, 'Haveli']
];

export function extractLocationFromPatterns(
  patterns: Array<[RegExp, string]>,
  provinceLabel: string,
  fallbackLocation: string,
  deptText: string,
  title?: string
): string {
  const candidates = title ? [deptText, title] : [deptText];
  for (const source of candidates) {
    if (!source) continue;
    for (const [pattern, city] of patterns) {
      if (pattern.test(source)) {
        return `${city}, ${provinceLabel}`;
      }
    }
  }
  return fallbackLocation;
}

/**
 * Extracts a canonical Punjab city/district location from department text (or title fallback).
 */
export function extractPunjabLocation(deptText: string, title?: string): string {
  return extractLocationFromPatterns(PUNJAB_LOCATION_PATTERNS, 'Punjab', 'Punjab, Pakistan', deptText, title);
}

/**
 * Extracts a canonical Gilgit-Baltistan district/city location from department text (or title fallback).
 */
export function extractGbLocation(deptText: string, title?: string): string {
  return extractLocationFromPatterns(
    GB_LOCATION_PATTERNS,
    'Gilgit-Baltistan',
    'Gilgit-Baltistan, Pakistan',
    deptText,
    title
  );
}

/**
 * Extracts a canonical Azad Jammu & Kashmir district location from department text (or title fallback).
 */
export function extractAjkLocation(deptText: string, title?: string): string {
  return extractLocationFromPatterns(AJK_LOCATION_PATTERNS, 'Azad Kashmir', 'Azad Kashmir, Pakistan', deptText, title);
}
