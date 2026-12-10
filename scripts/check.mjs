import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root=fileURLToPath(new URL('../',import.meta.url));
const docs=resolve(root,'docs');
const config=JSON.parse(await readFile(resolve(root,'site.config.json'),'utf8'));
const base=new URL(config.baseUrl);
const verification=config.verification === undefined ? {} : config.verification;
const verificationNames={google:'google-site-verification',yandex:'yandex-verification'};
const invalidVerificationChars={google:/[^A-Za-z0-9_-]/,yandex:/[^A-Fa-f0-9]/};
assert.ok(verification && typeof verification==='object' && !Array.isArray(verification),'verification must be an object');
for(const [provider,value] of Object.entries(verification)){
  assert.ok(Object.hasOwn(verificationNames,provider),'Unsupported verification provider');
  assert.ok(typeof value==='string' && value.length>0 && value.length<=256 && !invalidVerificationChars[provider].test(value),'Invalid verification token format');
}
async function walk(dir){return (await Promise.all((await readdir(dir,{withFileTypes:true})).map(x=>x.isDirectory()?walk(join(dir,x.name)):join(dir,x.name)))).flat();}
const files=await walk(docs);
const pages=files.filter(f=>f.endsWith('.html'));
const titles=new Set(), descriptions=new Set();
const toFile=u=>{assert.equal(u.origin,base.origin);assert.ok(u.pathname.startsWith(base.pathname));const path=decodeURIComponent(u.pathname.slice(base.pathname.length));return resolve(docs,path.endsWith('/')?path+'index.html':path||'index.html');};
for(const file of pages){
  const html=await readFile(file,'utf8');
  assert.match(html,/^<!doctype html>/i);
  const head=html.match(/<head>([\s\S]*?)<\/head>/i)?.[1];
  assert.ok(head,`${file}: head element`);
  const verificationTags=[...html.matchAll(/<meta\b[^>]*\bname=["'](?:google-site-verification|yandex-verification)["'][^>]*>/gi)].map(([tag])=>tag);
  const expectedVerificationTags=file===join(docs,'index.html') ? Object.entries(verification).map(([provider,value])=>`<meta name="${verificationNames[provider]}" content="${value}">`) : [];
  assert.ok(verificationTags.length===expectedVerificationTags.length && verificationTags.every((tag,i)=>tag===expectedVerificationTags[i]),`${file}: exact verification tags only on root page`);
  for(const tag of verificationTags) assert.ok(head.includes(tag),`${file}: verification tag must be inside head`);
  assert.equal((html.match(/<h1(?:\s|>)/g)||[]).length,1,`${file}: one H1`);
  assert.equal((html.match(/<main(?:\s|>)/g)||[]).length,1,`${file}: one main`);
  assert.doesNotMatch(html,/<(?:iframe|form)\b|\son\w+=|<script(?! type="application\/ld\+json")/i,`${file}: static surface only`);
  const title=html.match(/<title>(.*?)<\/title>/s)?.[1];
  const desc=html.match(/name="description" content="([^"]+)"/)?.[1];
  assert.ok(title && desc); assert.ok(!titles.has(title),'Unique title'); assert.ok(!descriptions.has(desc),'Unique description');titles.add(title);descriptions.add(desc);
  const canonical=html.match(/rel="canonical" href="([^"]+)"/)?.[1];
  assert.equal(toFile(new URL(canonical)),file,'Self-referencing canonical');
  assert.ok(html.includes('Content-Security-Policy'));
  const data=JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
  assert.equal(data['@context'],'https://schema.org');
  for(const [,target] of html.matchAll(/(?:href|src)="([^"]+)"/g)){
    const u=new URL(target,new URL(canonical));
    if(u.origin!==base.origin || !u.pathname.startsWith(base.pathname)) continue;
    const dest=toFile(u); assert.ok((await stat(dest)).isFile(),`Missing ${target}`);
    if(u.hash){const targetHtml=await readFile(dest,'utf8');assert.ok(targetHtml.includes(`id="${u.hash.slice(1)}"`),`Missing anchor ${target}`);}
  }
  if(file.endsWith('404.html')){assert.match(html,/noindex, follow/);continue;}
  const alternates=[...html.matchAll(/<link rel="alternate" hreflang="(ru|en|x-default)" href="([^"]+)"/g)];
  assert.equal(alternates.length,/\/(?:approach|investors)\/$/.test(canonical)?2:3,'Complete hreflang set');
  for(const [,code,target] of alternates){
    const other=await readFile(toFile(new URL(target)),'utf8');
    if(code!=='x-default' && !canonical.endsWith(base.pathname)) assert.ok(other.includes(`href="${canonical}"`),'Reciprocal language link');
  }
}
const sitemap=await readFile(join(docs,'sitemap.xml'),'utf8');
const locations=[...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(x=>x[1]);
assert.equal(locations.length,7);assert.equal(new Set(locations).size,7);
for(const loc of locations) assert.ok((await stat(toFile(new URL(loc)))).isFile());
assert.equal(pages.length,8);
for(const file of files) assert.ok(/(?:\.html|\.css|\.svg|\.xml|\.nojekyll)$/.test(file),'Unexpected published artifact');
const allowed = new Set(['.gitignore','.gitattributes','.githooks/pre-commit','.githooks/pre-push','README.md','SECURITY.md','package.json','site.config.json','content.json','scripts/build.mjs','scripts/check.mjs','assets/site.css','assets/mark.svg','docs/.nojekyll','docs/index.html','docs/404.html','docs/sitemap.xml','docs/assets/site.css','docs/assets/mark.svg',...['ru','en'].flatMap(lang=>['home','approach','investors'].map(key=>`docs/${lang}/${key==='home'?'':key+'/'}index.html`))]);
let tracked;
try { tracked=execFileSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']}).split('\0').filter(Boolean); } catch { tracked=[]; }
for(const file of tracked) assert.ok(allowed.has(file),`Unreviewed tracked file: ${file}`);
console.log(`PASS: ${pages.length} pages, 7 sitemap entries, internal links/anchors, unique metadata, language alternates, structured data and static surface.`);
if(!config.contact) console.log('OPEN: public investor contact has not been configured.');
