/**
 * The public pages of Appointments (RFC 0041 item 7, part 2): one self-contained document each — no sign-in, no
 * framework, nothing loaded from elsewhere. The **booking page** shows the days that have free starts, in the
 * visitor's own time zone, then asks who they are; the **manage page**, opened by the visitor's secret link,
 * cancels the appointment or moves it. Keyboard and screen reader, light and dark, a phone, English and Bangla.
 * The pages are for comfort: the server checks every slot again when it books.
 */

const WORDS = {
  en: {
    choose: 'Choose a time',
    loading: 'Looking for free times…',
    none: 'There is no free time in these days.',
    earlier: 'Earlier',
    later: 'Later days',
    times: 'Times are shown in your time zone:',
    with: 'Lasts {n} minutes',
    chosen: 'You chose',
    change: 'Choose another time',
    name: 'Your name',
    email: 'Your email',
    phone: 'Your phone number',
    note: 'Anything we should know (optional)',
    book: 'Book it',
    booking: 'Booking…',
    booked: 'It is booked. An invitation with a calendar file is on its way to your email.',
    manage: 'To cancel or move it, keep this link:',
    failed: 'It could not be sent. Check your connection and try again.',
    unknown: 'This link does not open a booking page.',
    closed: 'This page is not taking bookings.',
    noBooking: 'This link does not open an appointment.',
    yours: 'Your appointment',
    cancelled: 'This appointment is cancelled.',
    cancel: 'Cancel the appointment',
    cancelSure: 'Yes, cancel it',
    move: 'Move it to another time',
    moved: 'It is moved. An updated invitation is on its way.',
    keep: 'Keep it as it is',
  },
  bn: {
    choose: 'একটি সময় বেছে নিন',
    loading: 'ফাঁকা সময় খোঁজা হচ্ছে…',
    none: 'এই দিনগুলোতে কোনো ফাঁকা সময় নেই।',
    earlier: 'আগের দিন',
    later: 'পরের দিনগুলো',
    times: 'সময়গুলো আপনার টাইম জোনে দেখানো হচ্ছে:',
    with: 'সময় লাগবে {n} মিনিট',
    chosen: 'আপনি বেছেছেন',
    change: 'অন্য সময় বাছুন',
    name: 'আপনার নাম',
    email: 'আপনার ইমেইল',
    phone: 'আপনার ফোন নম্বর',
    note: 'আমাদের যা জানা দরকার (ঐচ্ছিক)',
    book: 'বুক করুন',
    booking: 'বুক করা হচ্ছে…',
    booked: 'বুক হয়ে গেছে। ক্যালেন্ডার ফাইলসহ একটি আমন্ত্রণ আপনার ইমেইলে যাচ্ছে।',
    manage: 'বাতিল করতে বা সময় বদলাতে এই লিংকটি রেখে দিন:',
    failed: 'পাঠানো যায়নি। সংযোগ দেখে আবার চেষ্টা করুন।',
    unknown: 'এই লিংকে কোনো বুকিং পাতা নেই।',
    closed: 'এই পাতায় এখন বুকিং নেওয়া হচ্ছে না।',
    noBooking: 'এই লিংকে কোনো অ্যাপয়েন্টমেন্ট নেই।',
    yours: 'আপনার অ্যাপয়েন্টমেন্ট',
    cancelled: 'এই অ্যাপয়েন্টমেন্ট বাতিল করা হয়েছে।',
    cancel: 'অ্যাপয়েন্টমেন্ট বাতিল করুন',
    cancelSure: 'হ্যাঁ, বাতিল করুন',
    move: 'অন্য সময়ে সরান',
    moved: 'সরানো হয়েছে। হালনাগাদ আমন্ত্রণ যাচ্ছে।',
    keep: 'যেমন আছে তেমন রাখুন',
  },
} as const;

export type PageLanguage = keyof typeof WORDS;

/** The page's language: `?lang=`, else the browser's first choice when it is one we speak, else English. */
export function pageLanguage(query: unknown, acceptLanguage: unknown): PageLanguage {
  if (query === 'bn' || query === 'en') return query;
  return /^\s*bn\b/i.test(String(acceptLanguage ?? '')) ? 'bn' : 'en';
}

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** JSON for a `<script type="application/json">`: nothing in it can end the element. */
const embed = (value: unknown): string =>
  JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(new RegExp(`[${String.fromCharCode(0x2028, 0x2029)}]`, 'g'), '');

const STYLE = `
:root{color-scheme:light dark;--fg:#16181d;--bg:#fff;--line:#d5d9e0;--muted:#5b6472;--accent:#1f5fd0;--on:#fff;--bad:#b3261e}
@media (prefers-color-scheme:dark){:root{--fg:#eceff4;--bg:#14161a;--line:#3a404b;--muted:#a3adbb;--accent:#8ab4ff;--on:#0b1220;--bad:#ffb4ab}}
*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui,sans-serif;color:var(--fg);background:var(--bg)}
main{max-width:40rem;margin:0 auto;padding:1.25rem 1rem 3rem}h1{font-size:1.5rem;margin:.5rem 0}h2{font-size:1rem;margin:1.25rem 0 .5rem}
p{margin:.5rem 0}.hint{color:var(--muted);font-size:.9rem}.bad{color:var(--bad)}
.slots{display:flex;flex-wrap:wrap;gap:.5rem;list-style:none;padding:0;margin:0}
button{font:inherit;min-height:2.75rem;padding:.5rem .9rem;border-radius:.5rem;border:1px solid var(--line);background:transparent;color:inherit;cursor:pointer}
button.primary{background:var(--accent);color:var(--on);border-color:var(--accent)}
button:focus-visible,input:focus-visible,textarea:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
label{display:block;margin-top:.75rem;font-weight:600}
input,textarea{font:inherit;width:100%;min-height:2.75rem;padding:.5rem;border-radius:.5rem;border:1px solid var(--line);background:transparent;color:inherit}
.row{display:flex;flex-wrap:wrap;gap:.5rem;margin-top:1rem}a{color:var(--accent);word-break:break-all}`;

const SCRIPT = `
var D=JSON.parse(document.getElementById('data').textContent),W=D.words,out=document.getElementById('out'),box=document.getElementById('box');
var tz=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC',from=new Date().toISOString().slice(0,10),chosen=null;
function el(t,a,x){var e=document.createElement(t);for(var k in a||{})e.setAttribute(k,a[k]);if(x!=null)e.textContent=x;return e}
function say(text,bad){out.textContent=text;out.className=bad?'bad':'';out.focus()}
function day(iso){return new Date(iso).toLocaleDateString(D.language,{weekday:'long',day:'numeric',month:'long'})}
function time(iso){return new Date(iso).toLocaleTimeString(D.language,{hour:'2-digit',minute:'2-digit'})}
function shift(n){var d=new Date(from+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);from=d.toISOString().slice(0,10);load()}
function call(method,url,body){return fetch(url,{method:method,headers:body?{'content-type':'application/json'}:{},body:body?JSON.stringify(body):undefined}).then(function(r){return r.json().then(function(j){return{ok:r.ok,json:j}})})}
function load(){box.textContent='';box.appendChild(el('p',{class:'hint'},W.loading));
call('GET',D.slots+'?from='+from+'&days=7').then(function(r){box.textContent='';
if(!r.ok){say(r.json.detail||W.failed,true);return}
box.appendChild(el('p',{class:'hint'},W.times+' '+tz));
var byDay={},order=[];r.json.slots.forEach(function(s){var k=new Date(s).toLocaleDateString('en-CA');if(!byDay[k]){byDay[k]=[];order.push(k)}byDay[k].push(s)});
if(order.length===0)box.appendChild(el('p',null,W.none));
order.forEach(function(k){box.appendChild(el('h2',null,day(byDay[k][0])));var ul=el('ul',{class:'slots'});
byDay[k].forEach(function(s){var li=el('li'),b=el('button',{type:'button'},time(s));b.addEventListener('click',function(){pick(s)});li.appendChild(b);ul.appendChild(li)});box.appendChild(ul)});
var row=el('div',{class:'row'});
if(from>new Date().toISOString().slice(0,10)){var e=el('button',{type:'button'},W.earlier);e.addEventListener('click',function(){shift(-7)});row.appendChild(e)}
var l=el('button',{type:'button'},W.later);l.addEventListener('click',function(){shift(7)});row.appendChild(l);box.appendChild(row)
}).catch(function(){say(W.failed,true)})}
function pick(s){chosen=s;if(D.mode==='manage'){move(s);return}
box.textContent='';box.appendChild(el('p',null,W.chosen+': '+day(s)+', '+time(s)));
var back=el('button',{type:'button'},W.change);back.addEventListener('click',load);box.appendChild(back);
var f=el('form',{novalidate:''});
function input(id,label,type,auto,max){f.appendChild(el('label',{for:id},label));var i=type==='textarea'?el('textarea',{id:id,rows:'3',maxlength:max}):el('input',{id:id,type:type,autocomplete:auto,maxlength:max});f.appendChild(i);return i}
var n=input('name',W.name,'text','name','120'),m=input('email',W.email,'email','email','200'),p=D.askPhone?input('phone',W.phone,'tel','tel','40'):null,t=input('note',W.note,'textarea','','1000');
var go=el('button',{type:'submit',class:'primary'},W.book),row=el('div',{class:'row'});row.appendChild(go);f.appendChild(row);
f.addEventListener('submit',function(ev){ev.preventDefault();go.disabled=true;go.textContent=W.booking;
call('POST',D.book,{start:chosen,name:n.value,email:m.value,phone:p?p.value:null,note:t.value,timezone:tz,language:D.language}).then(function(r){
if(!r.ok){go.disabled=false;go.textContent=W.book;say(r.json.detail||W.failed,true);if(r.json.type&&/taken/.test(r.json.type))load();return}
box.textContent='';box.appendChild(el('p',null,day(r.json.start)+', '+time(r.json.start)));say(W.booked);
box.appendChild(el('p',null,W.manage));box.appendChild(el('a',{href:r.json.manage},new URL(r.json.manage,location.href).href))
}).catch(function(){go.disabled=false;go.textContent=W.book;say(W.failed,true)})});
box.appendChild(f);n.focus()}
function manage(){box.textContent='';var b=D.booking;
box.appendChild(el('p',null,day(b.start)+', '+time(b.start)));
if(b.state!=='booked'){say(W.cancelled);return}
var row=el('div',{class:'row'}),c=el('button',{type:'button'},W.cancel),mv=el('button',{type:'button'},W.move);
c.addEventListener('click',function(){row.textContent='';var y=el('button',{type:'button',class:'primary'},W.cancelSure),k=el('button',{type:'button'},W.keep);
y.addEventListener('click',function(){call('POST',D.cancel,{}).then(function(r){if(!r.ok){say(r.json.detail||W.failed,true);return}D.booking.state='cancelled';manage()}).catch(function(){say(W.failed,true)})});
k.addEventListener('click',manage);row.appendChild(y);row.appendChild(k);y.focus()});
mv.addEventListener('click',load);row.appendChild(c);row.appendChild(mv);box.appendChild(row)}
function move(s){call('POST',D.move,{start:s}).then(function(r){if(!r.ok){say(r.json.detail||W.failed,true);load();return}D.booking.start=r.json.start;manage();say(W.moved)}).catch(function(){say(W.failed,true)})}
if(D.mode==='manage')manage();else load();`;

const shell = (
  language: PageLanguage,
  title: string,
  body: string,
  data: unknown | null,
  nonce: string,
): string => `<!doctype html><html lang="${language}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body><main>${body}</main>${
  data === null
    ? ''
    : `<script type="application/json" id="data" nonce="${nonce}">${embed(data)}</script>
<script nonce="${nonce}">${SCRIPT}</script>`
}</body></html>`;

/** What the booking page shows of a type. */
export interface TypePage {
  readonly name: string;
  readonly description: string | null;
  readonly location: string | null;
  readonly duration: number;
  readonly askPhone: boolean;
}

/** The booking page of a published type. */
export function renderBooking(
  page: TypePage,
  options: { readonly base: string; readonly language: PageLanguage; readonly nonce: string },
): string {
  const words = WORDS[options.language];
  return shell(
    options.language,
    page.name,
    `<h1>${escapeHtml(page.name)}</h1>
${page.description === null ? '' : `<p>${escapeHtml(page.description).replace(/\n/g, '<br>')}</p>`}
<p class="hint">${escapeHtml(words.with.replace('{n}', String(page.duration)))}${
      page.location === null ? '' : ` · ${escapeHtml(page.location)}`
    }</p>
<h2>${escapeHtml(words.choose)}</h2><div id="box"></div>
<p id="out" role="status" aria-live="polite" tabindex="-1"></p>`,
    {
      mode: 'book',
      words,
      language: options.language,
      askPhone: page.askPhone,
      slots: `${options.base}/slots`,
      book: `${options.base}/book`,
    },
    options.nonce,
  );
}

/** The page a visitor's secret link opens: their appointment, to cancel or move. */
export function renderManage(
  page: TypePage,
  booking: { readonly start: string; readonly state: string },
  options: {
    readonly typeBase: string;
    readonly base: string;
    readonly language: PageLanguage;
    readonly nonce: string;
  },
): string {
  const words = WORDS[options.language];
  return shell(
    options.language,
    page.name,
    `<h1>${escapeHtml(words.yours)}</h1><p>${escapeHtml(page.name)}${
      page.location === null ? '' : ` · ${escapeHtml(page.location)}`
    }</p><div id="box"></div>
<p id="out" role="status" aria-live="polite" tabindex="-1"></p>`,
    {
      mode: 'manage',
      words,
      language: options.language,
      askPhone: false,
      booking,
      slots: `${options.base}/slots`,
      cancel: `${options.base}/cancel`,
      move: `${options.base}/move`,
    },
    options.nonce,
  );
}

/** The document for a link that opens nothing. */
export function renderNothing(
  why: 'unknown' | 'closed' | 'noBooking',
  language: PageLanguage,
): string {
  return shell(
    language,
    WORDS[language][why],
    `<p role="status">${escapeHtml(WORDS[language][why])}</p>`,
    null,
    '',
  );
}

/** The headers of a public page: its own script and style only, never framed, never cached. */
export const pageSecurity = (nonce: string): Readonly<Record<string, string>> => ({
  'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
});
