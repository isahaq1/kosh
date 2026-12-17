/**
 * The careers pages (RFC 0021, Hiring step 2): self-contained documents — no sign-in, no framework, nothing loaded
 * from elsewhere. The **list** of openings and an **opening** with its application form, for a company whose site does
 * not draw them itself; and the **candidate's page**, opened by their secret link: where the application stands, the
 * interviews to come, the offer to accept or decline. Keyboard and screen reader, light and dark, a phone, English and
 * Bangla. The pages are for comfort: the server checks everything again.
 */
import type { PublicOpening } from './module.js';

export type PageLanguage = 'en' | 'bn';

const WORDS = {
  en: {
    openings: 'Work with us',
    none: 'There is no opening at the moment.',
    until: 'Applications until',
    all: 'All openings',
    apply: 'Apply',
    name: 'Your name',
    email: 'Your email',
    phone: 'Your phone number (optional)',
    cover: 'Why this work, and why you? (optional)',
    cv: 'Your CV: a PDF, Word, OpenDocument or text file, at most 5 MB (optional)',
    tooLarge: 'The file is larger than 5 MB.',
    send: 'Send my application',
    sending: 'Sending…',
    applied: 'Thank you — your application is in.',
    keep: 'Follow it here, and keep this link — it is yours alone:',
    badFile: 'The CV is a PDF, a Word or OpenDocument text, or plain text.',
    already:
      'An application from this email address is already in: its page is in the email we sent you.',
    over: 'This opening is no longer taking applications.',
    failed: 'It could not be sent. Check your connection and try again.',
    unknown: 'This link does not open anything.',
    yours: 'Your application',
    appliedOn: 'Applied on',
    stands: 'Where it stands',
    active: 'We are looking at your application.',
    hired: 'You are hired. Welcome!',
    closed: 'This application is closed. Thank you for your interest in us.',
    interviews: 'Your interviews',
    join: 'Join the video call',
    offer: 'Our offer to you',
    reference: 'Reference',
    salary: 'Monthly gross salary',
    joining: 'Joining date',
    validUntil: 'Answer by',
    terms: 'Terms',
    letter: 'Download the offer letter (PDF)',
    lapsed: 'The time to answer this offer has passed. Write to us if you are still interested.',
    accepted: 'You accepted this offer. We will be in touch about your first day.',
    declined: 'You declined this offer.',
    accept: 'Accept the offer',
    acceptName: 'Type your full name to accept',
    decline: 'Decline the offer',
    declineWhy: 'Please tell us why',
    write: 'Write to us',
    message: 'Your message',
    sendMessage: 'Send the message',
    sent: 'Your message is with us.',
    withdraw: 'Withdraw my application',
    withdrawWhy: 'Why? (optional)',
    withdrawSure: 'Yes, withdraw it',
  },
  bn: {
    openings: 'আমাদের সাথে কাজ করুন',
    none: 'এই মুহূর্তে কোনো পদ খালি নেই।',
    until: 'আবেদনের শেষ তারিখ',
    all: 'সব পদ',
    apply: 'আবেদন করুন',
    name: 'আপনার নাম',
    email: 'আপনার ইমেইল',
    phone: 'আপনার ফোন নম্বর (ঐচ্ছিক)',
    cover: 'কেন এই কাজ, আর কেন আপনি? (ঐচ্ছিক)',
    cv: 'আপনার জীবনবৃত্তান্ত: PDF, Word, OpenDocument বা টেক্সট ফাইল, সর্বোচ্চ ৫ MB (ঐচ্ছিক)',
    tooLarge: 'ফাইলটি ৫ MB-এর চেয়ে বড়।',
    send: 'আবেদন পাঠান',
    sending: 'পাঠানো হচ্ছে…',
    applied: 'ধন্যবাদ — আপনার আবেদন পৌঁছেছে।',
    keep: 'এখানে আবেদনটির খবর দেখুন, আর লিংকটি রেখে দিন — এটি শুধু আপনার:',
    badFile: 'জীবনবৃত্তান্ত হবে PDF, Word, OpenDocument বা সাধারণ টেক্সট ফাইল।',
    already: 'এই ইমেইল থেকে আবেদন আগেই এসেছে: সেটির পাতার লিংক আপনাকে পাঠানো ইমেইলে আছে।',
    over: 'এই পদে এখন আর আবেদন নেওয়া হচ্ছে না।',
    failed: 'পাঠানো যায়নি। সংযোগ দেখে আবার চেষ্টা করুন।',
    unknown: 'এই লিংকে কিছু নেই।',
    yours: 'আপনার আবেদন',
    appliedOn: 'আবেদনের তারিখ',
    stands: 'এখন কোন পর্যায়ে',
    active: 'আমরা আপনার আবেদনটি দেখছি।',
    hired: 'আপনি নিয়োগ পেয়েছেন। স্বাগতম!',
    closed: 'এই আবেদনটি বন্ধ হয়েছে। আমাদের প্রতি আগ্রহের জন্য ধন্যবাদ।',
    interviews: 'আপনার সাক্ষাৎকার',
    join: 'ভিডিও কলে যোগ দিন',
    offer: 'আপনার জন্য আমাদের প্রস্তাব',
    reference: 'সূত্র',
    salary: 'মাসিক মোট বেতন',
    joining: 'যোগদানের তারিখ',
    validUntil: 'উত্তর দেওয়ার শেষ দিন',
    terms: 'শর্তাবলি',
    letter: 'প্রস্তাবপত্র ডাউনলোড করুন (PDF)',
    lapsed: 'এই প্রস্তাবের উত্তর দেওয়ার সময় শেষ। এখনো আগ্রহী হলে আমাদের লিখুন।',
    accepted: 'আপনি প্রস্তাবটি গ্রহণ করেছেন। প্রথম দিনের বিষয়ে আমরা যোগাযোগ করব।',
    declined: 'আপনি প্রস্তাবটি ফিরিয়ে দিয়েছেন।',
    accept: 'প্রস্তাব গ্রহণ করুন',
    acceptName: 'গ্রহণ করতে আপনার পূর্ণ নাম লিখুন',
    decline: 'প্রস্তাব ফিরিয়ে দিন',
    declineWhy: 'কারণটি জানান',
    write: 'আমাদের লিখুন',
    message: 'আপনার বার্তা',
    sendMessage: 'বার্তা পাঠান',
    sent: 'আপনার বার্তা পৌঁছেছে।',
    withdraw: 'আবেদন প্রত্যাহার করুন',
    withdrawWhy: 'কেন? (ঐচ্ছিক)',
    withdrawSure: 'হ্যাঁ, প্রত্যাহার করুন',
  },
} as const;

/** The page's language: `?lang=`, else the browser's first choice when it is one we speak, else English. */
export function pageLanguage(query: unknown, acceptLanguage: unknown): PageLanguage {
  if (query === 'bn' || query === 'en') return query;
  return /^\s*bn\b/i.test(String(acceptLanguage ?? '')) ? 'bn' : 'en';
}

const e = (text: string): string => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const prose = (text: string): string => `<p class="prose">${e(text)}</p>`;
const day = (language: PageLanguage, iso: string): string =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString(language === 'bn' ? 'bn-BD' : 'en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

const STYLE = `
:root{color-scheme:light dark;--fg:#16181d;--bg:#fff;--line:#8a93a1;--soft:#d5d9e0;--muted:#5b6472;--accent:#1f5fd0;--on:#fff;--bad:#b3261e}
@media (prefers-color-scheme:dark){:root{--fg:#eceff4;--bg:#14161a;--line:#7b8494;--soft:#3a404b;--muted:#a3adbb;--accent:#8ab4ff;--on:#0b1220;--bad:#ffb4ab}}
*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui,sans-serif;color:var(--fg);background:var(--bg)}
main{max-width:40rem;margin:0 auto;padding:1.25rem 1rem 3rem}h1{font-size:1.5rem;margin:.5rem 0}h2{font-size:1.1rem;margin:0 0 .5rem}
p{margin:.5rem 0}.hint{color:var(--muted);font-size:.9rem}.bad{color:var(--bad)}.prose{white-space:pre-line}
section,.card{border:1px solid var(--soft);border-radius:.75rem;padding:1rem;margin:1rem 0}ul{list-style:none;padding:0;margin:0}
dl{display:grid;grid-template-columns:auto 1fr;gap:.25rem 1rem;margin:.5rem 0}dt{color:var(--muted)}dd{margin:0;font-weight:600}
button{font:inherit;min-height:2.75rem;padding:.5rem .9rem;border-radius:.5rem;border:1px solid var(--line);background:transparent;color:inherit;cursor:pointer}
button.primary{background:var(--accent);color:var(--on);border-color:var(--accent)}button:disabled{opacity:.6}
:is(a,button,input,textarea,summary):focus-visible{outline:3px solid var(--accent);outline-offset:2px}
label{display:block;margin-top:.75rem;font-weight:600}summary{cursor:pointer;min-height:2.75rem;padding:.5rem 0}
input,textarea{font:inherit;width:100%;min-height:2.75rem;padding:.5rem;border-radius:.5rem;border:1px solid var(--line);background:transparent;color:inherit}
form button{margin-top:1rem}a{color:var(--accent);overflow-wrap:anywhere}.robot{position:absolute;left:-9999px}`;

/** One script for every form: its named fields are sent to `data-post`, then the page is read again or says so. */
const SCRIPT_WORDS = [
  'sending',
  'keep',
  'tooLarge',
  'badFile',
  'already',
  'over',
  'failed',
] as const;
const SCRIPT = `
var W=JSON.parse(document.getElementById('data').textContent);
document.querySelectorAll('time[data-local]').forEach(function(t){t.textContent=new Date(t.dateTime).toLocaleString(document.documentElement.lang,{weekday:'long',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'})});
function file(input){return new Promise(function(done,fail){var f=input&&input.files[0];if(!f){done(null);return}
if(f.size>5000000){fail(new Error(W.tooLarge));return}
if(!/\\.(pdf|docx?|odt|txt)$/i.test(f.name)){fail(new Error(W.badFile));return}
var r=new FileReader();r.onerror=function(){fail(new Error(W.failed))};r.onload=function(){done({name:f.name,mediaType:f.type||(/\\.txt$/i.test(f.name)?'text/plain':''),data:String(r.result).split(',')[1]||''})};r.readAsDataURL(f)})}
document.querySelectorAll('form[data-post]').forEach(function(form){
var out=form.querySelector('[role=status]'),go=form.querySelector('button'),label=go.textContent;
function say(text,bad){out.textContent=text;out.className=bad?'bad':'';out.focus()}
function ready(){go.disabled=false;go.textContent=label}
form.addEventListener('submit',function(ev){ev.preventDefault();go.disabled=true;go.textContent=W.sending;
file(form.querySelector('input[type=file]')).then(function(cv){var body={language:document.documentElement.lang};
form.querySelectorAll('[name]').forEach(function(i){if(i.type!=='file')body[i.name]=i.value});if(cv)body.cv=cv;
return fetch(form.dataset.post,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}).catch(function(){throw new Error(W.failed)})})
.then(function(r){return r.json().catch(function(){return{}}).then(function(j){
if(r.status===409&&form.dataset.then==='reload'){location.reload();return}
if(!r.ok)throw new Error(form.dataset.then==='follow'&&r.status===409?W.already:r.status===410?W.over:j.detail||W.failed);
if(form.dataset.then==='reload'){location.reload();return}
if(form.dataset.then==='follow'){form.textContent='';form.appendChild(out);say(form.dataset.done);
if(j.follow){var p=document.createElement('p'),a=document.createElement('a');p.textContent=W.keep;a.href=j.follow;a.textContent=new URL(j.follow,location.href).href;form.appendChild(p);form.appendChild(a)}return}
form.reset();ready();say(form.dataset.done)})}).catch(function(x){ready();say(x.message||W.failed,true)})})});`;

const shell = (
  language: PageLanguage,
  title: string,
  body: string,
  nonce: string,
): string => `<!doctype html><html lang="${language}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(title)}</title><style>${STYLE}</style></head><body><main>${body}</main>${
  nonce === ''
    ? ''
    : `<script type="application/json" id="data" nonce="${nonce}">${JSON.stringify(
        Object.fromEntries(SCRIPT_WORDS.map((key) => [key, WORDS[language][key]])),
      ).replace(/</g, '\\u003c')}</script>
<script nonce="${nonce}">${SCRIPT}</script>`
}</body></html>`;

const STATUS_LINE = '<p role="status" aria-live="polite" tabindex="-1"></p>';
const facts = (rows: readonly (readonly [string, string | null])[]): string =>
  `<dl>${rows
    .filter(([, value]) => value !== null && value !== '')
    .map(([label, value]) => `<dt>${e(label)}</dt><dd>${e(value as string)}</dd>`)
    .join('')}</dl>`;

const summary = (language: PageLanguage, o: PublicOpening): string =>
  [
    o.department,
    o.location,
    o.employment,
    o.closingDate === null ? null : `${WORDS[language].until} ${day(language, o.closingDate)}`,
  ]
    .filter((part) => part !== null && part !== '')
    .map((part) => e(part as string))
    .join(' · ');

/** The list of openings. `base` is the careers address of the site. */
export function renderOpenings(
  site: string,
  openings: readonly PublicOpening[],
  options: { readonly base: string; readonly language: PageLanguage },
): string {
  const w = WORDS[options.language];
  return shell(
    options.language,
    `${w.openings} — ${site}`,
    `<p class="hint">${e(site)}</p><h1>${e(w.openings)}</h1>${
      openings.length === 0
        ? `<p>${e(w.none)}</p>`
        : `<ul>${openings
            .map(
              (o) =>
                `<li class="card"><h2><a href="${e(`${options.base}/${o.id}/page?lang=${options.language}`)}">${e(o.name)}</a></h2><p class="hint">${summary(options.language, o)}</p></li>`,
            )
            .join('')}</ul>`
    }`,
    '',
  );
}

/** One opening with its application form. */
export function renderOpening(
  site: string,
  opening: PublicOpening,
  options: { readonly base: string; readonly language: PageLanguage; readonly nonce: string },
): string {
  const w = WORDS[options.language];
  return shell(
    options.language,
    `${opening.name} — ${site}`,
    `<p><a href="${e(`${options.base}/page?lang=${options.language}`)}">${e(w.all)}</a></p>
<h1>${e(opening.name)}</h1><p class="hint">${e(site)}${
      summary(options.language, opening) === '' ? '' : ` · ${summary(options.language, opening)}`
    }</p>${opening.description === null ? '' : prose(opening.description)}
<section aria-labelledby="apply"><h2 id="apply">${e(w.apply)}</h2>
<form data-post="${e(`${options.base}/${opening.id}/apply`)}" data-then="follow" data-done="${e(w.applied)}">
<label for="name">${e(w.name)}</label><input id="name" name="name" autocomplete="name" maxlength="120" required>
<label for="email">${e(w.email)}</label><input id="email" name="email" type="email" autocomplete="email" maxlength="200" required>
<label for="phone">${e(w.phone)}</label><input id="phone" name="phone" type="tel" autocomplete="tel" maxlength="40">
<label for="cover">${e(w.cover)}</label><textarea id="cover" name="cover" rows="6" maxlength="5000"></textarea>
<label for="cv">${e(w.cv)}</label><input id="cv" name="cv" type="file" accept=".pdf,.doc,.docx,.odt,.txt">
<div class="robot" aria-hidden="true"><label for="website">Website</label><input id="website" name="website" tabindex="-1" autocomplete="off"></div>
<button type="submit" class="primary">${e(w.send)}</button>${STATUS_LINE}</form></section>`,
    options.nonce,
  );
}

/** What the candidate's page shows: only what is theirs to know. */
export interface CandidateView {
  readonly company: string;
  readonly opening: string;
  readonly candidate: string;
  readonly appliedOn: string;
  readonly standing: 'active' | 'hired' | 'closed';
  /** What the stage tells candidates, if anything. */
  readonly step: string | null;
  readonly interviews: readonly {
    readonly start: string;
    readonly location: string | null;
    readonly videoUrl: string | null;
  }[];
  readonly offer: {
    readonly reference: string;
    readonly state: 'offered' | 'accepted' | 'declined';
    readonly salary: string;
    readonly joiningDate: string;
    readonly validUntil: string;
    readonly terms: string | null;
    readonly lapsed: boolean;
  } | null;
}

/** The candidate's page. `base` is their secret address. */
export function renderCandidate(
  view: CandidateView,
  options: { readonly base: string; readonly language: PageLanguage; readonly nonce: string },
): string {
  const { language } = options;
  const w = WORDS[language];
  const form = (path: string, then: string, done: string, inner: string): string =>
    `<form data-post="${e(`${options.base}/${path}`)}" data-then="${then}" data-done="${e(done)}">${inner}${STATUS_LINE}</form>`;
  const o = view.offer;
  const answer =
    o === null
      ? ''
      : o.state !== 'offered'
        ? `<p><strong>${e(o.state === 'accepted' ? w.accepted : w.declined)}</strong></p>`
        : o.lapsed
          ? `<p>${e(w.lapsed)}</p>`
          : `${form(
              'accept',
              'reload',
              '',
              `<label for="signed">${e(w.acceptName)}</label><input id="signed" name="name" autocomplete="name" maxlength="120" required><button type="submit" class="primary">${e(w.accept)}</button>`,
            )}<details><summary>${e(w.decline)}</summary>${form(
              'decline',
              'reload',
              '',
              `<label for="why">${e(w.declineWhy)}</label><textarea id="why" name="reason" rows="3" maxlength="500" required></textarea><button type="submit">${e(w.decline)}</button>`,
            )}</details>`;
  const offer =
    o === null
      ? ''
      : `<section aria-labelledby="offer"><h2 id="offer">${e(w.offer)}</h2>${facts([
          [w.reference, o.reference],
          [w.salary, o.salary],
          [w.joining, day(language, o.joiningDate)],
          [w.validUntil, day(language, o.validUntil)],
        ])}${o.terms === null ? '' : `<h3>${e(w.terms)}</h3>${prose(o.terms)}`}
<p><a href="${e(`${options.base}/offer.pdf`)}">${e(w.letter)}</a></p>${answer}</section>`;
  const interviews =
    view.interviews.length === 0
      ? ''
      : `<section aria-labelledby="meet"><h2 id="meet">${e(w.interviews)}</h2><ul>${view.interviews
          .map(
            (i) =>
              `<li><p><time data-local datetime="${e(i.start)}">${e(i.start)}</time>${
                i.location === null ? '' : `<br>${e(i.location)}`
              }${
                i.videoUrl === null || !/^https?:\/\//i.test(i.videoUrl)
                  ? ''
                  : `<br><a href="${e(i.videoUrl)}" rel="noopener noreferrer">${e(w.join)}</a>`
              }</p></li>`,
          )
          .join('')}</ul></section>`;
  const open = view.standing === 'active';
  return shell(
    language,
    `${w.yours} — ${view.company}`,
    `<p class="hint">${e(view.company)}</p><h1>${e(view.opening)}</h1>
<p>${e(view.candidate)} · ${e(w.appliedOn)} ${e(day(language, view.appliedOn))}</p>
<section aria-labelledby="stands"><h2 id="stands">${e(w.stands)}</h2><p>${e(
      view.standing === 'active' ? (view.step ?? w.active) : w[view.standing],
    )}</p></section>${offer}${interviews}
<section aria-labelledby="write"><h2 id="write">${e(w.write)}</h2>${form(
      'message',
      'say',
      w.sent,
      `<label for="text">${e(w.message)}</label><textarea id="text" name="text" rows="4" maxlength="5000" required></textarea><button type="submit">${e(w.sendMessage)}</button>`,
    )}</section>${
      open
        ? `<details><summary>${e(w.withdraw)}</summary>${form(
            'withdraw',
            'reload',
            '',
            `<label for="leave">${e(w.withdrawWhy)}</label><textarea id="leave" name="reason" rows="2" maxlength="500"></textarea><button type="submit">${e(w.withdrawSure)}</button>`,
          )}</details>`
        : ''
    }`,
    options.nonce,
  );
}

/** The document for a link that opens nothing. */
export const renderNothing = (language: PageLanguage): string =>
  shell(
    language,
    WORDS[language].unknown,
    `<p role="status">${e(WORDS[language].unknown)}</p>`,
    '',
  );

/** The headers of these pages: their own script and style only, never framed; a candidate's page never indexed. */
export const pageSecurity = (nonce: string, own: boolean): Readonly<Record<string, string>> => ({
  'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src ${
    nonce === '' ? "'none'" : `'nonce-${nonce}'`
  }; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
  // A page with a nonce is made for one reader: never shared by a cache.
  'cache-control': own || nonce !== '' ? 'no-store' : 'public, max-age=60',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  ...(own ? { 'x-robots-tag': 'noindex, nofollow' } : {}),
});
