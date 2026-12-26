// Round 5 (C): the two pairing pages. On the computer: the QR code, the six digits, the address behind
// "Trouble?". In a browser elsewhere on the local network: six digits to type.
import { strings } from "../strings.js";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const page = (title: string, body: string, script: string) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{color-scheme:light dark;--surface:#fff;--line:#e3e3e8;--text:#1c1c1e;--dim:#6c6c70;--accent:#0a7cff;--warn:#d70015}
@media (prefers-color-scheme:dark){:root{--surface:#000;--line:#2c2c2e;--text:#f2f2f7;--dim:#8d8d93;--accent:#0a84ff;--warn:#ff453a}}
*{box-sizing:border-box}
body{font:16px/1.45 system-ui,-apple-system,sans-serif;margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:24px;padding:24px;text-align:center;color:var(--text);background:var(--surface)}
p{margin:0}
.qr{width:min(280px,80vw);padding:12px;background:#fff;border-radius:14px;border:1px solid var(--line);line-height:0}.qr svg{width:100%;height:auto}
.code{font-size:40px;line-height:1;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:.04em}
.code span{margin-left:.3em}
input{font:600 40px/1 system-ui,sans-serif;font-variant-numeric:tabular-nums;letter-spacing:.18em;width:6.6em;padding:12px 0 12px .18em;text-align:center;color:var(--text);background:none;border:1px solid var(--line);border-radius:14px}
input:focus{outline:2px solid var(--accent);outline-offset:1px}
.small{font-size:14px;color:var(--dim)}.warn{color:var(--warn)}
summary,button{font:500 14px/1 system-ui,sans-serif;color:var(--dim);background:none;border:0;padding:12px;cursor:pointer;list-style:none}
summary::-webkit-details-marker{display:none}
details p{user-select:text}
button{color:var(--accent)}[hidden]{display:none}
</style></head><body>${body}<script>${script}</script></body></html>`;

const spaced = (code: string) => `${code.slice(0, 3)}<span>${code.slice(3)}</span>`;

/** The key is in the page for its script only (and for the checks in web/e2e); it is never shown. */
export function pairPage(p: { qr: string; code: string; address: string; token: string }): string {
  return page(
    strings.pairTitle,
    `<div class="qr" id="qr" role="img" aria-label="${esc(strings.pairQr)}">${p.qr}</div>
<p id="say">${esc(strings.pairScan)}</p>
<p class="code" id="code">${spaced(p.code)}</p>
<details class="small"><summary>${esc(strings.pairTrouble)}</summary><p>${esc(strings.pairAddress(p.address))}</p></details>
<button id="open" type="button">${esc(strings.pairWeb)}</button>
<script type="text/plain" id="token">${esc(p.token)}</script>`,
    `const $=i=>document.getElementById(i),k=$("token").textContent;let was,qr;
if(navigator.userAgent.includes("Electron"))$("open").hidden=true;
$("open").onclick=()=>location.assign("/#token="+k);
setInterval(async()=>{try{const r=await fetch("/api/pair",{headers:{authorization:"Bearer "+k}});if(r.status===401)return location.reload();const p=await r.json();
$("code").innerHTML=p.code.slice(0,3)+"<span>"+p.code.slice(3)+"</span>";if(p.qr!==qr)$("qr").innerHTML=qr=p.qr;
if(was!==undefined&&p.phones>was)$("say").textContent=${JSON.stringify(strings.pairDone)};was=p.phones}catch{}},2000);`,
  );
}

export function enterPage(computer: string): string {
  return page(
    strings.pairBrowserTitle,
    `<label for="code">${esc(strings.pairBrowser(computer))}</label>
<input id="code" inputmode="numeric" autocomplete="off" maxlength="6" autofocus>
<p class="small" id="say" role="status">&nbsp;</p>`,
    `const c=document.getElementById("code"),say=document.getElementById("say"),T=${JSON.stringify({ wrong: strings.pairWrong, wait: strings.pairWait("{s}"), away: strings.pairAway })};
const tell=t=>{say.className="small warn";say.textContent=t;c.value="";c.disabled=false;c.focus()};
c.oninput=async()=>{c.value=c.value.replace(/\\D/g,"");if(c.value.length<6)return;c.disabled=true;
try{const r=await fetch("/api/pair",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({code:c.value,deviceName:"Browser"})}),a=await r.json();
if(r.ok)return location.replace("/#token="+a.token);tell(r.status===429?T.wait.replace("{s}",a.waitS):T.wrong)}catch{tell(T.away)}};`,
  );
}
