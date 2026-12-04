/**
 * The guests' page of self-ordering (RFC 0041 item 10): one self-contained document — no sign-in, no framework,
 * nothing loaded from elsewhere — opened by the QR code on a table. The menu by category with a stepper per dish,
 * a note for the kitchen, the order sent once whatever happens to the network, and what the table has ordered so
 * far. Keyboard and screen reader, light and dark, a phone, English and Bangla. The server prices every line again.
 */

const WORDS = {
  en: {
    table: 'Table',
    menu: 'Menu',
    other: 'Other',
    add: 'Add one',
    remove: 'Take one off',
    note: 'For the kitchen (optional)',
    yourOrder: 'Your order',
    nothing: 'Choose dishes from the menu.',
    total: 'Total',
    order: 'Order',
    ordering: 'Ordering…',
    toKitchen: 'Ordered. It is on its way to the kitchen.',
    toWaiter: 'Ordered. Your waiter will confirm it in a moment.',
    failed:
      'It could not be sent. Check your connection and try again: it will not be ordered twice.',
    tab: 'Ordered at this table',
    noTab: 'Nothing yet.',
    states: {
      new: 'Waiting for the waiter',
      sent: 'In the kitchen',
      ready: 'Ready',
      served: 'Served',
    },
    unknown: 'This code does not open a table. Ask the staff.',
    owed: 'Still to pay',
    pay: 'Pay at the table',
    paying: 'Opening the payment…',
    paid: 'Thank you: your payment is with your waiter, who closes the tab.',
  },
  bn: {
    table: 'টেবিল',
    menu: 'মেনু',
    other: 'অন্যান্য',
    add: 'একটি যোগ করুন',
    remove: 'একটি কমান',
    note: 'রান্নাঘরের জন্য (ঐচ্ছিক)',
    yourOrder: 'আপনার অর্ডার',
    nothing: 'মেনু থেকে খাবার বাছুন।',
    total: 'মোট',
    order: 'অর্ডার দিন',
    ordering: 'অর্ডার যাচ্ছে…',
    toKitchen: 'অর্ডার হয়েছে। এটি রান্নাঘরে যাচ্ছে।',
    toWaiter: 'অর্ডার হয়েছে। আপনার ওয়েটার এখনই এটি নিশ্চিত করবেন।',
    failed: 'পাঠানো যায়নি। সংযোগ দেখে আবার চেষ্টা করুন: দুবার অর্ডার হবে না।',
    tab: 'এই টেবিলে যা অর্ডার হয়েছে',
    noTab: 'এখনো কিছু নেই।',
    states: { new: 'ওয়েটারের অপেক্ষায়', sent: 'রান্নাঘরে', ready: 'তৈরি', served: 'পরিবেশিত' },
    unknown: 'এই কোড কোনো টেবিল খোলে না। কর্মীদের জিজ্ঞেস করুন।',
    owed: 'এখনো পরিশোধ বাকি',
    pay: 'টেবিলে পরিশোধ করুন',
    paying: 'পরিশোধ খোলা হচ্ছে…',
    paid: 'ধন্যবাদ: আপনার পরিশোধ ওয়েটারের কাছে আছে, তিনি ট্যাব বন্ধ করবেন।',
  },
} as const;

export type PageLanguage = keyof typeof WORDS;

/** The page's language: `?lang=`, else the browser's first choice when it is one we speak, else English. */
export function pageLanguage(query: unknown, acceptLanguage: unknown): PageLanguage {
  if (query === 'bn' || query === 'en') return query;
  return /^\s*bn\b/i.test(String(acceptLanguage ?? '')) ? 'bn' : 'en';
}

/** The headers of a page: its own script by its nonce, nothing from elsewhere, not kept. */
export const pageSecurity = (nonce: string): Readonly<Record<string, string>> => ({
  'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
});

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
main{max-width:40rem;margin:0 auto;padding:1rem 1rem 16rem}h1{font-size:1.4rem;margin:.25rem 0}h2{font-size:1.05rem;margin:1.25rem 0 .5rem}
p{margin:.5rem 0}.hint{color:var(--muted);font-size:.9rem}.bad{color:var(--bad)}
ul{list-style:none;padding:0;margin:0}li.dish{display:grid;grid-template-columns:1fr auto;gap:.25rem .75rem;padding:.6rem 0;border-bottom:1px solid var(--line)}
.price{color:var(--muted);font-variant-numeric:tabular-nums}.step{display:flex;align-items:center;gap:.4rem}
.step output{min-width:1.5rem;text-align:center;font-variant-numeric:tabular-nums}
button{font:inherit;min-height:2.75rem;min-width:2.75rem;padding:.4rem .8rem;border-radius:.5rem;border:1px solid var(--line);background:transparent;color:inherit;cursor:pointer}
button.primary{background:var(--accent);color:var(--on);border-color:var(--accent);width:100%}
button:disabled{opacity:.5;cursor:default}
button:focus-visible,input:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
input{font:inherit;width:100%;min-height:2.5rem;padding:.4rem;border-radius:.5rem;border:1px solid var(--line);background:transparent;color:inherit;grid-column:1/-1}
footer{position:fixed;left:0;right:0;bottom:0;background:var(--bg);border-top:1px solid var(--line);padding:.75rem 1rem}
footer div{max-width:40rem;margin:0 auto;display:grid;gap:.5rem}.sum{display:flex;justify-content:space-between;font-weight:600}`;

const SCRIPT = `
var D=JSON.parse(document.getElementById('data').textContent),W=D.words,out=document.getElementById('out');
var cart={},notes={},key=null,busy=false;
function el(t,a,x){var e=document.createElement(t);for(var k in a||{})e.setAttribute(k,a[k]);if(x!=null)e.textContent=x;return e}
function say(text,bad){out.textContent=text;out.className=bad?'bad':'';}
function money(n){return Number(n).toLocaleString(D.language,{minimumFractionDigits:2,maximumFractionDigits:2})}
function newKey(){var a=new Uint8Array(18);crypto.getRandomValues(a);return Array.from(a,function(b){return('0'+b.toString(16)).slice(-2)}).join('')}
function call(method,url,body){return fetch(url,{method:method,headers:body?{'content-type':'application/json'}:{},body:body?JSON.stringify(body):undefined}).then(function(r){return r.json().then(function(j){return{ok:r.ok,json:j}})})}
function menu(){var box=document.getElementById('menu');box.textContent='';var groups={},order=[];
D.menu.forEach(function(m){var c=m.category||W.other;if(!groups[c]){groups[c]=[];order.push(c)}groups[c].push(m)});
order.forEach(function(c){box.appendChild(el('h2',null,c));var ul=el('ul');groups[c].forEach(function(m){ul.appendChild(dish(m))});box.appendChild(ul)})}
function dish(m){var li=el('li',{class:'dish'}),name=el('div');name.appendChild(el('div',null,m.name));name.appendChild(el('div',{class:'price'},money(m.price)));li.appendChild(name);
var step=el('div',{class:'step'}),minus=el('button',{type:'button','aria-label':W.remove+': '+m.name},'−'),n=el('output',{'aria-live':'polite'},String(cart[m.id]||0)),plus=el('button',{type:'button','aria-label':W.add+': '+m.name},'+');
var note=el('input',{type:'text',maxlength:'200','aria-label':W.note+': '+m.name,placeholder:W.note});note.hidden=!(cart[m.id]>0);note.value=notes[m.id]||'';
note.addEventListener('input',function(){notes[m.id]=note.value});
function set(q){if(q<0)q=0;if(q>99)q=99;if(q===0)delete cart[m.id];else cart[m.id]=q;n.textContent=String(q);note.hidden=q===0;summary()}
minus.addEventListener('click',function(){set((cart[m.id]||0)-1)});plus.addEventListener('click',function(){set((cart[m.id]||0)+1)});
step.appendChild(minus);step.appendChild(n);step.appendChild(plus);li.appendChild(step);li.appendChild(note);return li}
function summary(){var total=0,count=0;D.menu.forEach(function(m){var q=cart[m.id]||0;total+=q*Number(m.price);count+=q});
document.getElementById('total').textContent=money(total);document.getElementById('go').disabled=busy||count===0;document.getElementById('empty').hidden=count>0}
function tab(t){var box=document.getElementById('tab');box.textContent='';if(t.lines.length===0){box.appendChild(el('p',{class:'hint'},W.noTab));return}
var ul=el('ul');t.lines.forEach(function(l){ul.appendChild(el('li',null,l.quantity+' × '+l.name+' — '+(W.states[l.state]||l.state)))});box.appendChild(ul);
if(!t.pay||Number(t.owed)<=0)return;box.appendChild(el('p',null,W.owed+': '+money(t.owed)));
var p=el('button',{type:'button'},W.pay);p.addEventListener('click',function(){p.disabled=true;p.textContent=W.paying;
call('POST',D.payUrl,{}).then(function(r){if(!r.ok){p.disabled=false;p.textContent=W.pay;say(r.json.detail||W.failed,true);return}location.href=r.json.url})
.catch(function(){p.disabled=false;p.textContent=W.pay;say(W.failed,true)})});box.appendChild(p)}
function refresh(){call('GET',D.menuUrl).then(function(r){if(r.ok)tab(r.json.tab)}).catch(function(){})}
document.getElementById('go').addEventListener('click',function(){if(busy)return;var lines=D.menu.filter(function(m){return cart[m.id]>0}).map(function(m){return{product:m.id,quantity:cart[m.id],note:notes[m.id]||''}});
if(lines.length===0)return;if(key===null)key=newKey();busy=true;var go=document.getElementById('go');go.textContent=W.ordering;summary();
call('POST',D.orderUrl,{key:key,lines:lines}).then(function(r){busy=false;go.textContent=W.order;
if(!r.ok){say(r.json.detail||W.failed,true);summary();return}
key=null;cart={};notes={};menu();summary();say(r.json.sent?W.toKitchen:W.toWaiter);refresh()
}).catch(function(){busy=false;go.textContent=W.order;summary();say(W.failed,true)})});
menu();summary();tab(D.tab);if(D.paid)say(W.paid);setInterval(refresh,20000);
`;

export interface MenuPage {
  readonly table: string;
  readonly shop: string;
  readonly menu: readonly { id: number; name: string; category: string | null; price: string }[];
  readonly tab: { total: string; owed: string; pay: boolean; lines: readonly unknown[] };
}

/** The menu and order page of a table. */
export function renderMenu(
  page: MenuPage,
  options: {
    readonly base: string;
    readonly language: PageLanguage;
    readonly nonce: string;
    readonly paid?: boolean;
  },
): string {
  const w = WORDS[options.language];
  const data = {
    words: w,
    language: options.language === 'bn' ? 'bn-BD' : 'en-GB',
    menu: page.menu,
    tab: page.tab,
    menuUrl: `${options.base}/menu`,
    orderUrl: `${options.base}/orders`,
    payUrl: `${options.base}/pay`,
    paid: options.paid === true,
  };
  return `<!doctype html><html lang="${options.language}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(page.shop)} · ${escapeHtml(w.table)} ${escapeHtml(page.table)}</title>
<style>${STYLE}</style></head><body><main>
<p class="hint">${escapeHtml(page.shop)}</p><h1>${escapeHtml(w.table)} ${escapeHtml(page.table)}</h1>
<section aria-labelledby="m"><h2 id="m" hidden>${escapeHtml(w.menu)}</h2><div id="menu"></div></section>
<section aria-labelledby="t"><h2 id="t">${escapeHtml(w.tab)}</h2><div id="tab"></div></section>
</main><footer><div><p id="out" role="status" aria-live="polite"></p>
<p id="empty" class="hint">${escapeHtml(w.nothing)}</p>
<div class="sum"><span>${escapeHtml(w.total)}</span><span id="total"></span></div>
<button id="go" type="button" class="primary">${escapeHtml(w.order)}</button></div></footer>
<script id="data" type="application/json">${embed(data)}</script>
<script nonce="${options.nonce}">${SCRIPT}</script></body></html>`;
}

/** A page for a code that opens no table. */
export function renderNothing(language: PageLanguage): string {
  const w = WORDS[language];
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(w.table)}</title>
<style>${STYLE}</style></head><body><main><p>${escapeHtml(w.unknown)}</p></main></body></html>`;
}
