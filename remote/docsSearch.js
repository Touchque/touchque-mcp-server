// Search over the public Touchque docs (https://support.touchque.com), in
// English and Turkish, and over the bundled SDK READMEs.
//
// The docs site prerenders every page in both languages (sitemap.xml lists
// /<section> and /<section>?lang=tr). Each page is cut into sections at its
// headings; the page chrome (language tabs, Copy and Try it buttons, code line
// numbers, the table of contents, the pager) is dropped. Sections are ranked
// with BM25: words that are everywhere ("touchque", "api") count little,
// titles and headings count more, exact identifiers (SEND_MONEY,
// x-signature) count most. A Turkish question is also searched with English
// words (a small dictionary), and Turkish pages win for it. Answers are
// short: the best three sections, cut at a paragraph, with a handle to read
// a whole page or section. Fetched once an hour; if the site cannot be read,
// /llms-full.txt (English, pages only) stands in.

const { sections: readmeSections, readme } = require("./sdks");

const TTL_MS = 3600 * 1000;
const RESULT_CHARS = 2600;
const HIT_CHARS = 900;
const PAGE_CHARS = 8000;
let cache = { index: null, until: 0, base: null, loading: null };

// ── HTML → sections ────────────────────────────────────────────────────────

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rarr: "→", larr: "←", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©" };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === "#") {
    const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : m;
  }
  return ENTITIES[e.toLowerCase()] ?? m;
});

// Elements whose whole subtree is page chrome, by class.
const NOISE = /\b(docs-code-header|docs-code-tabs|docs-code-actions|docs-copy-btn|docs-code-lines|docs-try-btn|docs-toc-nav|docs-toc-item|docs-breadcrumb|docs-pager|docs-main-right|docs-right-card|alert-icon)\b/;
const HEADING = /\b(docs-hero-title|docs-guide-h2|docs-section-title|docs-params-title|docs-faq-q)\b/;
const BLOCK = new Set(["p", "div", "table", "ul", "ol", "section", "details", "summary", "dl", "dt", "dd", "h5", "h6", "figcaption", "blockquote", "label"]);
// Inline elements that end a word when they close (a link or code next to text).
const INLINE_GAP = new Set(["a", "code", "strong", "em", "b", "i", "small"]);
const VOID = new Set(["br", "hr", "img", "input", "meta", "link", "path", "circle", "rect", "line", "polyline", "source"]);

/** The page's <main> as text with "\n## " before every heading; code kept in fences. */
function htmlToText(html) {
  const m = /<main[^>]*>([\s\S]*)<\/main>/i.exec(html);
  const src = m ? m[1] : html;
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*?)(\/?)>|([^<]+)/g;
  let out = "";
  let skip = 0; // depth inside a noise element
  const stack = []; // { tag, noise, heading, pre }
  let pre = 0;
  for (let t = re.exec(src); t; t = re.exec(src)) {
    if (t[5] !== undefined) {
      if (!skip) out += pre ? decode(t[5]) : decode(t[5]).replace(/\s+/g, " ");
      continue;
    }
    const closing = t[1] === "/";
    const tag = t[2].toLowerCase();
    const attrs = t[3] || "";
    if (tag === "script" || tag === "style") {
      if (!closing) {
        const end = src.indexOf(`</${tag}`, re.lastIndex);
        re.lastIndex = end < 0 ? src.length : end;
      }
      continue;
    }
    if (VOID.has(tag) || t[4] === "/") {
      if (!skip && tag === "br") out += "\n";
      continue;
    }
    if (!closing) {
      const cls = (/class="([^"]*)"/.exec(attrs) || [])[1] || "";
      const noise = NOISE.test(cls) || tag === "button" || tag === "svg" || tag === "nav";
      const heading = HEADING.test(cls) || /^h[1-4]$/.test(tag);
      // A link to another docs page keeps its target: "see Offline sign (/offline-sign)".
      const href = tag === "a" ? (/href="([^"#][^"]*)"/.exec(attrs) || [])[1] : null;
      const target = href && (href.startsWith("/") || /^https:\/\/support\.touchque\.com\//.test(href)) ? href.replace(/^https:\/\/support\.touchque\.com/, "").replace(/\?lang=(en|tr)$/, "") : null;
      stack.push({ tag, noise, heading, target });
      if (noise) skip += 1;
      if (skip) continue;
      if (heading) out += "\n\n## ";
      else if (tag === "pre") { out += "\n```\n"; pre += 1; }
      else if (tag === "tr") out += "\n| ";
      else if (tag === "td" || tag === "th") out += " ";
      else if (tag === "li") out += "\n- ";
      else if (BLOCK.has(tag)) out += "\n";
      continue;
    }
    // closing: pop to the matching tag
    let idx = stack.length - 1;
    while (idx >= 0 && stack[idx].tag !== tag) idx -= 1;
    if (idx < 0) continue;
    const popped = stack.splice(idx);
    const wasSkipping = skip > 0;
    for (const p of popped) if (p.noise) skip -= 1;
    if (wasSkipping && skip >= 0 && popped.some((p) => p.noise)) continue;
    if (skip) continue;
    const el = popped[0];
    if (el.heading) out += "\n";
    else if (el.target && !pre && !el.heading) out += ` (${el.target}) `;
    else if (tag === "pre") { out += "\n```\n"; pre = Math.max(0, pre - 1); }
    else if (tag === "td" || tag === "th") out += " |";
    else if (BLOCK.has(tag)) out += "\n";
    else if (!pre && INLINE_GAP.has(tag)) out += " ";
  }
  return out
    .split("\n")
    .map((l) => l.replace(/[ \t]+$/g, ""))
    .filter((l) => !/^\s*(\d{1,3}|Copy|Try it|Kopyala|Dene|Next|Previous|Sonraki|Önceki)\s*$/.test(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** "## " text → [{ heading, text }] (the part before the first heading is the intro). */
function splitSections(text) {
  const out = [];
  let cur = { heading: "", lines: [] };
  let fenced = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("```")) fenced = !fenced;
    if (!fenced && line.startsWith("## ")) {
      if (cur.heading || cur.lines.join("").trim()) out.push(cur);
      cur = { heading: line.slice(3).trim(), lines: [] };
      continue;
    }
    cur.lines.push(line);
  }
  out.push(cur);
  return out.map((s) => ({ heading: s.heading, text: s.lines.join("\n").trim() })).filter((s) => s.text || s.heading);
}

// ── Words ──────────────────────────────────────────────────────────────────

const fold = (s) => String(s).replace(/İ/g, "i").replace(/I/g, "i").toLowerCase()
  .replace(/ı/g, "i").replace(/ğ/g, "g").replace(/ü/g, "u").replace(/ş/g, "s").replace(/ö/g, "o").replace(/ç/g, "c").replace(/â/g, "a").replace(/î/g, "i").replace(/û/g, "u");

const STOP = new Set(fold(`a an and are as at be by can do does for from has have how i if in into is it its me my of on or our so that the their them then there these this to use used uses using was we what when where which who why will with you your
acaba ama ancak bana ben benim bir biri bu bunu bunun da daha de diye en gibi hangi her icin ile ise kadar ki mi mu mı mü ne neden nasil nedir nerede o olan olarak olur sen senin siz sizin su ve veya ya yani yok var kac kac`).split(/\s+/));

// Turkish → English, so a Turkish question also finds the English words.
const SYNONYMS = {
  nedir: "overview introduction what", tanit: "overview introduction", anlat: "overview introduction",
  fiyat: "pricing price", ucret: "pricing price", ucretli: "pricing price", plan: "plan pricing", odeme: "billing payment", fatura: "billing invoice",
  internet: "offline network", cevrimdisi: "offline", baglanti: "connection offline network",
  imza: "signature hmac", imzala: "signature sign", gecersiz: "invalid", hata: "error", hatasi: "error",
  islem: "action", turu: "type", tur: "type", tanimla: "define create", tanim: "define",
  anahtar: "key api", gizli: "secret", sir: "secret",
  kurulum: "setup install", kur: "install setup", yukle: "install", ekle: "add integrate",
  telefon: "phone device", onay: "approval approve", onayla: "approve", reddet: "reject",
  kullanici: "user", giris: "login sign-in", cikis: "logout", sifre: "password", parola: "password",
  kayit: "register sign-up enroll", bagla: "link pair enroll", eslestir: "pair match",
  sayi: "number matching", eslesme: "matching", kod: "code", karekod: "qr", qr: "qr",
  gecis: "passkey", anahtarsiz: "passwordless", kimlik: "identity",
  bildirim: "push notification", geri: "callback", cagri: "callback webhook",
  yeni: "new", kayip: "lost", calindi: "lost stolen", kurtar: "recovery",
  musteri: "customer", calisan: "employee workforce", organizasyon: "organization", rol: "role",
  surum: "version", yayinda: "published release", destek: "support", sorun: "troubleshooting problem",
  zaman: "timeout expired", sure: "timeout expires", dolmus: "expired", asim: "timeout",
  guvenlik: "security", risk: "risk", cihaz: "device", tarayici: "browser",
  ajan: "agent", yapay: "ai", zeka: "ai",
  ekran: "screen dialog ui", goster: "show display", pencere: "dialog", bilesen: "component", komponent: "component", arayuz: "ui frontend", sayfa: "page",
  react: "react", tarayici: "browser frontend",
};

/** A crude stem: long words are cut to 6 letters, so tanımlarım ~ tanımlayın, signatures ~ signature. */
const stem = (w) => (w.length > 6 ? w.slice(0, 6) : w);

function tokens(text) {
  const out = [];
  for (const raw of String(text).split(/[^A-Za-z0-9_\-ğüşöçıİĞÜŞÖÇ.]+/)) {
    const w = raw.replace(/^[.\-]+|[.\-]+$/g, "");
    if (!w || w.length < 2) continue;
    const f = fold(w);
    if (STOP.has(f)) continue;
    const ident = /[A-Z].*[_]|^[A-Z0-9_]{3,}$|^x-[a-z-]+$|[a-z][A-Z]/.test(w);
    out.push({ t: stem(f), ident, full: f });
  }
  return out;
}

// Dictionary words that are also English words: never matched as a prefix.
const SHARED = new Set(["risk", "plan", "internet", "qr", "rol", "tur", "sure", "kod", "geri", "yeni", "kur", "tanim"]);

/** The English words for a Turkish word: exact, then the longest dictionary word it starts with. */
function synonymsOf(x) {
  if (SYNONYMS[x.full]) return SYNONYMS[x.full];
  if (SYNONYMS[x.t]) return SYNONYMS[x.t];
  let best = null;
  for (const k of Object.keys(SYNONYMS)) if (k.length >= 3 && !SHARED.has(k) && x.full.startsWith(k) && (!best || k.length > best.length)) best = k;
  return best ? SYNONYMS[best] : null;
}

// Turkish: its letters, or its question and function words (folded).
// Words only Turkish uses (no "var", "ne", "bu", "mu": English and code use them too).
const TR_WORDS = new Set(["nasil", "nedir", "neden", "nerede", "hangi", "mi", "miyim", "misin", "musun", "yok", "icin", "bende", "benim", "degil", "kac", "kadar", "bir", "ve", "ama", "gibi", "olur", "olarak", "yapar", "lazim", "gerek", "acik", "kapali", "nasil"]);
const looksTurkish = (q) => /[ğüşöçıİĞÜŞÖÇ]/.test(q) || String(q).split(/[^A-Za-z]+/).filter(Boolean).map(fold).filter((w) => TR_WORDS.has(w)).length >= 1;

// ── Index ──────────────────────────────────────────────────────────────────

function addDoc(index, doc) {
  const tf = new Map();
  const bump = (list, w) => { for (const x of list) tf.set(x.t, (tf.get(x.t) || 0) + w); };
  bump(tokens(`${doc.title} ${String(doc.slug || "").replace(/^sdk:/, "sdk ").replace(/[/-]/g, " ")}`), 3);
  bump(tokens(doc.heading), 2);
  const body = tokens(doc.text);
  bump(body, 1);
  doc.tf = tf;
  doc.len = Math.max(40, body.length + 1);
  doc.titleSet = new Set([...tokens(`${doc.title} ${String(doc.slug || "").replace(/[/:-]/g, " ")}`), ...tokens(doc.heading)].map((x) => x.t));
  index.docs.push(doc);
  const L = doc.lang === "tr" ? "tr" : "en";
  index.df[L] = index.df[L] || new Map();
  index.n[L] = (index.n[L] || 0) + 1;
  for (const t of tf.keys()) index.df[L].set(t, (index.df[L].get(t) || 0) + 1);
}

function finish(index) {
  for (const L of ["en", "tr"]) {
    const docs = index.docs.filter((d) => (d.lang === "tr" ? "tr" : "en") === L);
    index.avg[L] = docs.reduce((a, d) => a + d.len, 0) / Math.max(1, docs.length);
  }
  return index;
}

const slugOf = (url) => {
  const u = new URL(url);
  return u.pathname.replace(/\/+$/, "") || "/";
};

async function fetchText(url) {
  const res = await fetch(url, { headers: { "user-agent": "touchque-mcp-remote" }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.text();
}

/** Every docs page (en + tr) as sections, from the prerendered HTML. */
async function sitePages(docsUrl) {
  const xml = await fetchText(`${docsUrl}/sitemap.xml`);
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim()).filter((u) => u.startsWith(docsUrl));
  const pages = [];
  for (let i = 0; i < urls.length; i += 6) {
    const batch = await Promise.all(urls.slice(i, i + 6).map(async (url) => {
      try {
        const text = htmlToText(await fetchText(url));
        const secs = splitSections(text);
        const title = (secs.find((s) => s.heading) || {}).heading || slugOf(url);
        return { url, slug: slugOf(url), lang: /[?&]lang=tr\b/.test(url) ? "tr" : "en", title, sections: secs };
      } catch {
        return null;
      }
    }));
    pages.push(...batch.filter(Boolean));
  }
  if (pages.length < 5) throw new Error("too few docs pages");
  return pages;
}

/** Fallback: /llms-full.txt, one section per page. */
async function llmsPages(docsUrl) {
  const text = await fetchText(`${docsUrl}/llms-full.txt`);
  return parseLlms(text).map((p) => ({ ...p, slug: slugOf(p.url), lang: "en", sections: [{ heading: p.title, text: p.text }] }));
}

function parseLlms(text) {
  const pages = [];
  for (const block of text.split(/\n(?=# [^\n]+\n\nSource: )/)) {
    const m = /^# ([^\n]+)\n\nSource: (\S+)/.exec(block);
    if (!m) continue;
    const body = block.slice(m[0].length).split("\n").filter((l) => !/^\s*(\d{1,3}|Copy|Try it)\s*$/.test(l)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
    pages.push({ title: m[1].replace(/\s*·\s*Touchque Docs\s*$/, "").trim(), url: m[2], text: body });
  }
  return pages;
}

const SDK_LANGS = { node: "Node.js", python: "Python", php: "PHP", go: "Go", dotnet: ".NET", ruby: "Ruby", java: "Java", web: "@touchque/web", react: "@touchque/react", ios: "iOS Mobile SDK", android: "Android Mobile SDK", "react-native": "React Native Mobile SDK", flutter: "Flutter Mobile SDK", "device-risk-ios": "Device Risk iOS", "device-risk-android": "Device Risk Android" };
const FRONTEND_Q = /\b(react|vue|svelte|angular|frontend|front-end|browser|tarayici|on yuz|onyuz|web sdk|@touchque\/web|jsx|component|komponent|bilesen)\b/;

async function buildIndex(docsUrl) {
  let pages;
  try {
    pages = await sitePages(docsUrl);
  } catch {
    pages = await llmsPages(docsUrl);
  }
  const index = { docs: [], df: {}, n: {}, avg: {}, pages };
  for (const p of pages) {
    p.sections.forEach((s, i) => {
      if (!s.text && !s.heading) return;
      addDoc(index, { kind: "docs", url: p.url, slug: p.slug, lang: p.lang, title: p.title.replace(/\s*·\s*Touchque Docs\s*$/, ""), heading: s.heading === p.title ? "" : s.heading, text: s.text, pos: i });
    });
  }
  for (const [lang, label] of Object.entries(SDK_LANGS)) {
    try {
      for (const s of readmeSections(readme(lang))) {
        addDoc(index, { kind: "sdk", sdk: lang, url: `sdk:${lang}`, slug: `sdk:${lang}`, lang: "en", title: `SDK README (${label})`, heading: s.title, text: s.text.replace(/^## [^\n]*\n/, "") });
      }
    } catch { /* a missing bundle is skipped */ }
  }
  return finish(index);
}

/**
 * The index: built once, then refreshed in the background every hour while
 * the last good one keeps answering. A failed or much smaller rebuild is
 * dropped and tried again in five minutes.
 */
async function indexOf(docsUrl) {
  const fresh = cache.index && cache.base === docsUrl;
  if (fresh && cache.until > Date.now()) return cache.index;
  // A cold build that just failed is not retried for two minutes (the site is down): fail fast.
  if (!fresh && cache.failedAt && Date.now() - cache.failedAt < 120000) throw new Error("the docs site could not be read just now");
  if (!cache.loading || cache.base !== docsUrl) {
    cache.base = docsUrl;
    const previous = fresh ? cache.index : null;
    cache.loading = buildIndex(docsUrl)
      .then((index) => {
        if (previous && index.pages.length < previous.pages.length * 0.9) throw new Error(`docs index shrank from ${previous.pages.length} to ${index.pages.length} pages`);
        cache = { index, until: Date.now() + TTL_MS, base: docsUrl, loading: null };
        return index;
      })
      .catch((err) => {
        cache.loading = null;
        cache.failedAt = Date.now();
        if (previous) {
          cache.until = Date.now() + 5 * 60 * 1000;
          return previous;
        }
        throw err;
      });
  }
  return fresh ? cache.index : cache.loading;
}

/** Every docs page: "/slug  Title" (for an unknown page). */
async function pageList(docsUrl) {
  const index = await indexOf(docsUrl);
  return [...new Map(index.pages.filter((p) => p.lang === "en").map((p) => [p.slug, `${p.slug}  ${p.title.replace(/\s*·\s*Touchque Docs\s*$/, "")}`])).values()];
}

// ── Search ─────────────────────────────────────────────────────────────────

const PRICE = /\b(fiyat\w*|ucret\w*|price|prices|pricing|cost|costs|plans?|planlar\w*|abonelik\w*|subscription|billing|fatura\w*|odeme\w*|paket\w*)\b/;
// The same without "ödeme": a route about the payment an approval protects drops the price note only when ödeme
// was the one price word.
const PRICE_NOT_PAYMENT = /\b(fiyat\w*|ucret\w*|price|prices|pricing|cost|costs|plans?|planlar\w*|abonelik\w*|subscription|billing|fatura\w*|paket\w*)\b/;

// Questions whose plain words lead to the wrong pages: which sections to raise and which to
// lower. Matched on the folded question; a factor multiplies a section's score (slug and heading are regexes).
const ROUTES = [
  {
    // "How do I require phone approval for a payment?" — not billing, not a recovery code. Not when the question is
    // about paying Touchque (an invoice, a card, a plan, a payment the person made) or about a new phone.
    when: (f) => /(odeme|payment|\bpay\b|paying|money transfer|bank transfer|wire transfer|para transfer|send money|para gonder|havale|withdraw|para cek)/.test(f)
      && /(onay|approv|2fa|step.?up|guard|protect|koru|zorunlu|require (?:an? )?(?:phone|approval|2fa))/.test(f)
      && !/(fatura|invoice|billing|subscription|abonelik|\bcard\b|\bkart|\bplan\b|odeme yontem|payment method|odeme bilgi|refund|\biade|receipt|makbuz|odeme yapt|odemem|odememi|odedim|odedik|hesabim|onaylanmad|onay bekl|surer|ne zaman gel|we paid|i paid|paid by|my payment|pay with|pay by|ile odeme yap|activat|pending|to touchque|touchque a\b|\biban\b|how long|per approval|onay basina|her onay|do we pay|pay per|odeme yapiyor|odeme mi|odeme al|odeme yapmam|odeme gerek|gerek\w* mi|ucret|\bfree\b|have to pay|need to pay|\bcharge)/.test(f)
      && !PRICE_NOT_PAYMENT.test(f),
    raise: [[/^\/docs\/faq$/, /payment|odeme/i, 4], [/^\/docs\/api-reference$/, /requireTouchque/, 3], [/^\/docs\/(add-2fa|action-types)$/, null, 2.5]],
    lower: [[/^\/docs\/billing$/, null, 0.1], [null, /recovery|kurtarma/i, 0.3], [/^\/docs\/changelog$/, null, 0.3]],
    noPriceNote: true,
  },
  {
    // A Touchque Login app's redirect URIs are its Callback URLs (Login setup → Apps). Not when the question names a
    // social or other identity provider (then its own page is right), a webhook, employee SSO or a phone approval;
    // a bare "callback URL" only next to Touchque Login, OAuth or OIDC (otherwise it is often the webhook's).
    // The question must say it is about Touchque Login (or a customer sign-in app); a bare "redirect URI" is often
    // an employee SSO app's.
    when: (f) => ((/(?:redirect|yonlendirme)\w*\s+(?:uri|url|adres)|redirect_uri/.test(f) && /(touchque login|login app|login client|customer|musteri|sign.?up|kayit ol|client id|uygulamam|my app)/.test(f))
        || (/callback url/.test(f) && /(touchque login|login app|login client|oauth|oidc|openid|redirect)/.test(f)))
      && !/(push|accept|kabul|denied|reddet|result|sonuc|webhook|google|apple|microsoft|github|facebook|linkedin|social|sosyal|provider|saglayici|connection|baglanti|\bidp\b|saml|azure|entra|\bsso\b|single sign|intranet|internal|ic uygulama|employee|calisan|workforce|personel|staff|reject|\bred\b|kural|logout|sign.?out|cikis|onay|approv)/.test(f),
    raise: [[/^\/docs\/login-setup$/, /callback url|add an app|uygulama ekleyin|^apps$/i, 4]],
    lower: [[null, /social|sosyal|google|connections|baglanti/i, 0.3]],
  },
  {
    // Adding Device risk to the company's own iOS / Android app: its page and the two app SDK READMEs. Not for a web
    // app, a browser or a sign-in page, and not for reading results (visitors, confidence, alerts) on the dashboard.
    when: (f) => /(device.?risk|cihaz risk)/.test(f)
      && /(\bios\b|android|mobile app|mobil uygulama|native|swift|kotlin|flutter|app store|play store)/.test(f)
      && /(\bapp\b|apps\b|uygulama|\bsdk\b|install|\bkur|integrat|entegr|\bekle|\badd\b|swift|kotlin|flutter)/.test(f)
      && !/(server|backend|sunucu|\bapi\b|request.?id|verify|dogrula|webhook|result|sonuc|\bweb|browser|tarayici|sign.?in page|login page|giris sayfa|oturum acma sayfa|website|\bsite|script|\btag\b|safari|chrome|react app|visitor|ziyaretci|confidence|guven|alert|uyari|dashboard|rooted|jailbreak)/.test(f),
    raise: [[/^\/docs\/device-risk-apps$/, null, 4], [/^\/docs\/device-risk-settings$/, /phone apps|telefon uygulama/i, 4], [/^sdk:device-risk-(ios|android)$/, /^(use|install|before you start)/i, 1.5]],
    lower: [[/^\/docs\/login-setup$/, /mobile or desktop|mobil ya da masaustu|mobil ya da masaüstü/i, 0.2]],
    // The platform the question names; both when it names neither (a "mobile app", Flutter) or both.
    sdks: (f) => {
      const ios = /(\bios\b|swift|app store|cocoapods|\bspm\b|iphone)/.test(f);
      const android = /(android|kotlin|gradle|play store)/.test(f);
      return ios === android ? ["device-risk-ios", "device-risk-android"] : ios ? ["device-risk-ios"] : ["device-risk-android"];
    },
  },
];
const routeFactor = (routes, d) => {
  let x = 1;
  for (const r of routes) {
    for (const [slug, heading, k] of r.raise || []) if ((!slug || slug.test(d.slug || "")) && (!heading || heading.test(d.heading || ""))) x *= k;
    for (const [slug, heading, k] of r.lower || []) if ((!slug || slug.test(d.slug || "")) && (!heading || heading.test(d.heading || ""))) x *= k;
  }
  return x;
};

// Product and technical words: in a Turkish question they carry the meaning.
// "How do I set it up" words say what the person wants to do, not what about: they count little.
const INTENT = /^(kur|kuru|kurul|kurulu|kurulur|kurulum|ekle|eklen|eklene|ekleni|eklerim|ekleme|yukle|yap|yapar|yapil|olustu|ayarla|tanimla|kullan|setup|install|add|adding|create|configure|config|set|make|use|using|enable)/;

const TECH = /^(webhook|callback|passkey|webauthn|api|sdk|hmac|signature|oauth|oidc|openid|saml|scim|sso|login|radius|vpn|qr|push|token|jwt|dpop|mcp|redirect|tenant|express|next|nextjs|react|python|php|go|java|ruby|dotnet|node|laravel|django|flask|fastapi|spring|rails|curl|json|http|https|\d{3})$/;

/**
 * The question's words for each language: { tr, en }. The Turkish pages are
 * searched with the question's own words; the English pages with its English
 * and technical words plus the dictionary's English for its Turkish words.
 */
function queryTerms(q) {
  const base = tokens(q);
  const turkish = looksTurkish(q);
  const tr = new Map();
  const en = new Map();
  const put = (m, t, w) => m.set(t, Math.max(m.get(t) || 0, w));
  for (const x of base) {
    const intent = INTENT.test(x.full);
    const w = x.ident ? 3 : TECH.test(x.full) ? 1.5 : intent ? 0.3 : 1;
    put(tr, x.t, w);
    const syn = turkish ? synonymsOf(x) : null;
    if (syn) for (const y of tokens(syn)) put(en, y.t, intent || INTENT.test(y.full) ? 0.3 : 0.9);
    else put(en, x.t, w);
  }
  return { tr, en };
}

function score(index, doc, terms) {
  const k1 = 1.2;
  const b = 0.75;
  const L = doc.lang === "tr" ? "tr" : "en";
  const N = index.n[L] || 1;
  const dfs = index.df[L] || new Map();
  let s = 0;
  let hits = 0;
  let inTitle = 0;
  let weight = 0;
  for (const [t, w] of terms) {
    weight += w;
    const f = doc.tf.get(t);
    if (!f) continue;
    hits += 1;
    const df = dfs.get(t) || 0;
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    s += w * idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * doc.len) / (index.avg[L] || 1))));
    if (doc.titleSet.has(t)) inTitle += w;
  }
  if (!hits) return 0;
  // Sections that match more of the question's words, and in their title or heading, win.
  return s * (1 + 0.15 * (hits - 1)) * (1 + (weight ? inTitle / weight : 0));
}

/** At most `max` characters, cut at a paragraph (or line) boundary. */
function clip(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  let at = cut.lastIndexOf("\n\n");
  if (at < max * 0.4) at = cut.lastIndexOf("\n");
  if (at < max * 0.4) at = cut.lastIndexOf(". ") + 1;
  let out = cut.slice(0, at > 0 ? at : max).trimEnd();
  if ((out.match(/```/g) || []).length % 2) out += "\n```";
  return `${out}\n…`;
}

const handleOf = (d) => (d.kind === "sdk"
  ? `get_touchque_docs { language: "${d.sdk}", section: "${d.heading}" }`
  : `touchque_search_docs { page: "${d.slug}"${d.heading ? `, section: "${d.heading}"` : ""}${d.lang === "tr" ? ', lang: "tr"' : ""} }`);

/**
 * The best sections for a question: [{ title, section, url, lang, text, more }]
 * plus `note` (pricing) and `nearest` (titles, when nothing matched).
 */
async function search(docsUrl, query, { limit = 3, lang = null, sdk = null } = {}) {
  const index = await indexOf(docsUrl);
  const terms = queryTerms(query);
  const turkish = lang ? lang === "tr" : looksTurkish(query);
  const SDK_WORDS = { dotnet: /(?<![\w.])(\.net|dotnet|c#|asp\.net|aspnetcore)(?![\w])/i, python: /\b(python|flask|django|fastapi|pip)\b/i, php: /\b(php|laravel|composer)\b/i, go: /\b(golang|go\.mod|go module|net\/http|gin|echo)\b/i, ruby: /\b(ruby|rails|sinatra|gem)\b/i, java: /\b(java|spring|maven|gradle)\b/i, node: /\b(node|express|nextjs|next\.js|javascript|typescript|nestjs|fastify)\b/i };
  const wantSdk = sdk || Object.keys(SDK_WORDS).find((l) => SDK_WORDS[l].test(query)) || "node";
  const frontend = FRONTEND_Q.test(fold(query));
  const f = fold(query);
  const routes = ROUTES.filter((r) => r.when(f));
  const routeSdks = new Set(routes.flatMap((r) => (typeof r.sdks === "function" ? r.sdks(f) : r.sdks) || []));
  const notes = [];
  if (PRICE.test(f) && (!routes.some((r) => r.noPriceNote) || PRICE_NOT_PAYMENT.test(f))) notes.push("Touchque does not publish prices or plans in its docs. For a quote, ask Touchque through the support chat on https://support.touchque.com or your Touchque contact; an organization's features are in its dashboard (Settings → Modules).");
  if (/\b(401|403)\b/.test(f) || /(signature|imza|hmac)/.test(f) && /(invalid|gecersiz|fail|hata|reject|red|tutmuyor)/.test(f)) {
    notes.push("Touchque API (its auth middleware; the body's error names the case). 401 = something missing or stale: no x-api-key, SIGNATURE_REQUIRED, TIMESTAMP_REQUIRED, TIMESTAMP_EXPIRED (x-timestamp is Unix milliseconds, within ±5 minutes), NONCE_REQUIRED, NONCE_INVALID (x-nonce 16+ characters, new for every request). 403 = SIGNATURE_INVALID (the HMAC does not match), an unknown, revoked or expired key, or an IP that is not allowed. Signature = HMAC-SHA256(API_SECRET, METHOD:PATH:timestamp:nonce:sha256(body)), PATH with its query string, an empty body for GET; the SDKs sign for you. A 401 with 'Invalid signature' text often comes from the app's own webhook handler (the docs' example answers that), not from the Touchque API.");
  }
  const note = notes.length ? notes.join("\n") : null;
  // A section's score is the better of its English and its Turkish version; it is shown in the question's language.
  const best = new Map(); // key → { s, en, tr }
  for (const d of index.docs) {
    if (d.kind === "sdk" && d.sdk !== wantSdk && !routeSdks.has(d.sdk) && !(frontend && (d.sdk === "react" || d.sdk === "web"))) continue;
    const key = d.kind === "sdk" ? `${d.url}#${d.heading}` : `${d.slug}#${d.pos}`;
    const cur = best.get(key) || { s: 0 };
    cur[d.lang === "tr" ? "tr" : "en"] = d;
    const s = score(index, d, d.lang === "tr" ? terms.tr : terms.en) * (d.kind === "sdk" ? (routeSdks.has(d.sdk) ? 3 : 0.8) : 1) * routeFactor(routes, d);
    if (s > cur.s) cur.s = s;
    best.set(key, cur);
  }
  const hits = [...best.values()].filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, limit)
    .map((x) => (turkish ? x.tr || x.en : x.en || x.tr));
  const per = Math.max(500, Math.min(HIT_CHARS, Math.floor(RESULT_CHARS / Math.max(1, hits.length))));
  const out = hits.map((d) => ({
    title: d.title, section: d.heading || null, url: d.kind === "sdk" ? null : d.url, lang: d.lang, kind: d.kind,
    text: clip(d.text, per), more: handleOf(d),
  }));
  let nearest = null;
  if (!out.length) {
    const titles = [...new Set(index.pages.filter((p) => p.lang === (turkish ? "tr" : "en")).map((p) => `${p.title} (${p.url})`))];
    nearest = titles.slice(0, 8);
  }
  return { hits: out, note, nearest, turkish };
}

/** One page (or one of its sections), cleaned: { title, url, text } or null. */
async function page(docsUrl, slug, { section = null, lang = "en" } = {}) {
  const index = await indexOf(docsUrl);
  const want = String(slug || "").replace(/^https?:\/\/[^/]+/, "").replace(/\?.*$/, "").replace(/\/+$/, "") || "/";
  const pages = index.pages.filter((p) => p.slug === want || p.slug === `/${want.replace(/^\//, "")}`);
  const p = pages.find((x) => x.lang === lang) || pages[0];
  if (!p) return null;
  let secs = p.sections;
  if (section) {
    const f = fold(section);
    const i = secs.findIndex((s) => fold(s.heading).includes(f));
    if (i >= 0) secs = secs.slice(i, i + 1);
  }
  const text = secs.map((s) => (s.heading && s.heading !== p.title ? `## ${s.heading}\n${s.text}` : s.text)).join("\n\n");
  return { title: p.title, url: p.url, text: clip(text, PAGE_CHARS) };
}

/** For tests: build an index from given pages without the network. */
function indexFromPages(pages) {
  for (const p of pages) p.slug = p.slug || slugOf(p.url);
  const index = { docs: [], df: {}, n: {}, avg: {}, pages };
  for (const p of pages) p.sections.forEach((s, i) => addDoc(index, { kind: "docs", url: p.url, slug: slugOf(p.url), lang: p.lang, title: p.title, heading: s.heading === p.title ? "" : s.heading, text: s.text, pos: i }));
  return finish(index);
}

function _setIndex(index, base) {
  cache = { index, until: Date.now() + TTL_MS, base, loading: null };
}

module.exports = { search, page, pageList, htmlToText, splitSections, parseLlms, tokens, fold, looksTurkish, indexFromPages, _setIndex, clip };
// Legacy name kept for callers of 4.0.0.
module.exports.searchDocs = async (docsUrl, query, { limit = 3 } = {}) => (await search(docsUrl, query, { limit })).hits.map((h) => ({ title: h.title, url: h.url, excerpt: h.text }));
module.exports.parse = parseLlms;
