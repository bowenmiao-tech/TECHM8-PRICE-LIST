import fs from 'node:fs';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'..');
const read=name=>fs.readFileSync(path.join(root,name),'utf8');
const jsText=s=>JSON.stringify(s).replace(/</g,'\\u003c');
let page=read('pos.html');
// Never inherit production keys, network URLs, auth code or remotely loaded code.
page=page.replace(/<link[^>]*href="https:[^>]*>/g,'');
page=page.replace(/<script src="\.\/([^"?]+)[^"]*"><\/script>/g,(_,name)=>{
  if(name==='supabase-config.js')return '<script>window.__DEMO_SNAPSHOT__=__DEMO_SNAPSHOT_PAYLOAD__;</script><script>'+read('sandbox/runtime.js').replace(/<\/script/gi,'<\\/script')+'</script>';
  if(name==='staff-auth.js')return '';
  return '<script>'+read(name).replace(/<\/script/gi,'<\\/script')+'</script>';
});
page=page.replace(/<link rel="stylesheet" href="\.\/([^"?]+)[^"]*">/g,(_,name)=>'<style>'+read(name)+'</style>');
const font=fs.readFileSync(path.join(root,'sandbox/vendor/bootstrap-icons.woff2')).toString('base64');
const icons=read('sandbox/vendor/bootstrap-icons.min.css').replace(/@font-face\{[^}]*\}/,()=>`@font-face{font-display:swap;font-family:bootstrap-icons;src:url(data:font/woff2;base64,${font}) format("woff2")}`);
// Inlined receipt scripts contain their own </head>. Insert icons in the document itself.
page=page.replace('<meta name="viewport"',()=>'<style>'+icons+'</style><meta name="viewport"');
page=page.replaceAll('https://abkjbhmifswfexpjkval.supabase.co','https://demo.invalid').replaceAll('https://fwlronvmgqzkleofriis.supabase.co','https://demo.invalid');
page=page.replace('<meta charset="UTF-8">',`<meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">`);
page=page.replace('    const localDashboardTestMode =',read('sandbox/boot.js')+'\n    const localDashboardTestMode =');
page=page.replace('    if (localDashboardTestMode) {\n      initializeLocalDashboardUiTest();','    if (window.Techm8DemoSandbox) {\n      initializeDemoSandbox();\n    } else if (localDashboardTestMode) {\n      initializeLocalDashboardUiTest();');
page=page.replaceAll('Customer saved and shared across all stores.','Customer saved in this local DEMO only.');
if(!page.includes('initializeDemoSandbox();'))throw new Error('Sandbox boot anchor missing');
const template=jsText(page);
const html=`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self' about:; connect-src 'none'; img-src data: blob:; font-src data:; media-src data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'"><title>TECHM8 — Isolated local DEMO</title>
<style>*{box-sizing:border-box}html,body{margin:0;height:100%;font:14px system-ui;background:#073e35}body{display:flex;flex-direction:column}header{padding:10px 14px;color:white;display:flex;align-items:center;gap:12px;flex-wrap:wrap}header strong{font-size:16px}header span{flex:1;min-width:220px;font-size:12px}button,a{padding:8px 12px;border:1px solid #84b5a7;border-radius:8px;background:#fff;color:#075f4e;text-decoration:none;font:inherit;cursor:pointer}iframe{border:0;width:100%;flex:1;min-height:0;background:white}#status{color:#fff;font-size:12px}</style></head>
<body><header><strong>DEMO · LOCAL SANDBOX</strong><span>Test data only · No cloud access · No real payments, emails or SMS</span><label id="status" role="status">Loading local data…</label><button id="reset" type="button">Reset DEMO</button><a href="./pos.html">Exit to real POS</a></header>
<iframe id="demo" title="Isolated local DEMO POS" sandbox="allow-scripts allow-modals allow-forms"></iframe>
<script>
'use strict';
const KEY='techm8_demo_sandbox_v1';
const frame=document.getElementById('demo');
const status=document.getElementById('status');
const practice=new URLSearchParams(location.search).get('practice')==='1';
let snapshot={};
if(practice){
  document.querySelector('header a').remove();
  status.textContent='Practice only · Refresh to reset · Close this tab to return to training';
}else try{snapshot=JSON.parse(localStorage.getItem(KEY)||'{}');}catch{status.textContent='Local storage unavailable — session only';}
if(!snapshot||typeof snapshot!=='object'||Array.isArray(snapshot))snapshot={};
const template=${template};
function mount(){const data=JSON.stringify(snapshot).replace(/</g,'\\u003c');frame.srcdoc=template.replace('__DEMO_SNAPSHOT_PAYLOAD__',()=>data);}
window.addEventListener('message',event=>{
  if(practice||event.source!==frame.contentWindow||event.origin!=='null')return;
  if(event.data?.type==='techm8-demo-save'&&event.data.values&&typeof event.data.values==='object'&&!Array.isArray(event.data.values)){
    const encoded=JSON.stringify(event.data.values);if(encoded.length>5000000){status.textContent='DEMO data too large — changes are session only';return;}
    snapshot=event.data.values;try{localStorage.setItem(KEY,encoded);status.textContent='Saved on this browser only';}catch{status.textContent='Storage full/unavailable — session only';}
  }
});
document.getElementById('reset').onclick=()=>{if(practice){mount();return;}if(!confirm('Reset only this browser’s DEMO data? Real POS data stays unchanged.'))return;snapshot={};try{localStorage.removeItem(KEY);}catch{}mount();};
mount();
</script></body></html>`;
fs.writeFileSync(path.join(root,'demo.html'),html);
console.log('Built opaque-origin, offline DEMO from pos.html');
