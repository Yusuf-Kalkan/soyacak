import {chromium} from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
const root=path.resolve('dist'), out=path.resolve('../portfolio-evidence');
fs.mkdirSync(out,{recursive:true});
const server=http.createServer((req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1'), rel=u.pathname==='/'?'index.html':decodeURIComponent(u.pathname.slice(1));
 const f=path.resolve(root,rel);
 if(!f.startsWith(root+path.sep)||!fs.existsSync(f)){res.writeHead(404);return res.end()}
 const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.csv':'text/csv'}[path.extname(f)]||'application/octet-stream';
 res.setHeader('Content-Type',mime);res.end(fs.readFileSync(f));
}).listen(0,'127.0.0.1');
await new Promise(r=>server.once('listening',r));
const base='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--disable-background-networking','--disable-extensions']});
let errors=[], external=[];
try {
 for(const [width,height,name] of [[1440,1050,'desktop'],[390,844,'mobile']]){
  const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:1,acceptDownloads:true});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>{const url=r.request().url();if(url.startsWith(base)||url.startsWith('blob:'))return r.continue();external.push(new URL(url).hostname);return r.abort()});
  await page.goto(base+'/',{waitUntil:'networkidle'});
  assert(await page.getByRole('heading',{name:/Inspect your dataset/}).isVisible());
  assert(await page.locator('#sign-in').isHidden());
  await page.screenshot({path:path.join(out,name+'-landing.png'),fullPage:true});
  await page.locator('#demo-button').focus();await page.keyboard.press('Enter');
  await page.locator('#result-data').waitFor({state:'visible'});
  assert(await page.locator('#sign-in').isHidden());
  assert(await page.getByText('sample-operations.csv',{exact:true}).count()>0);
  assert(await page.evaluate(()=>document.body.scrollWidth<=window.innerWidth+1));
  assert((await page.locator('#finding-title').innerText()).includes('2 fields'));
  await page.getByRole('button',{name:'Inspect flagged field daily_sessions'}).focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#column-search').inputValue(),'daily_sessions');
  assert.equal(await page.locator('#numeric-select').inputValue(),'daily_sessions');
  assert.equal(await page.locator('#stats tr').count(),1);
  await page.locator('#clear-column').click();assert.equal(await page.locator('#stats tr').count(),6);
  if(name==='mobile') await page.locator('#result-data').scrollIntoViewIfNeeded(); await page.screenshot({path:path.join(out,name+'-csv.png'),fullPage:name==='desktop'});
  await page.locator('#pin-report').click();
  await page.locator('#history button').filter({hasText:'sample-operations-cleaned.csv'}).first().click();
  assert((await page.locator('#comparison').innerText()).includes('+1.32 pp'));
  await page.locator('#result-data').waitFor({state:'visible'});
  if(name==='mobile') await page.locator('#result-data').scrollIntoViewIfNeeded(); await page.screenshot({path:path.join(out,name+'-comparison.png'),fullPage:name==='desktop'});
  await page.locator('#history button').filter({hasText:'sample-latency.json'}).first().click();
  assert((await page.locator('#report-version').innerText()).includes('JSON'));
  const download=page.waitForEvent('download');await page.locator('#download-report').click();assert.equal((await download).suggestedFilename(),'soyacak-quality-report.json');
  await page.screenshot({path:path.join(out,name+'-json.png'),fullPage:name==='desktop'});
  await page.close();
 }
 assert.equal(errors.length,0);assert.equal(external.length,0);
 console.log('PASS desktop/mobile CSV and JSON, baseline comparison, export, no horizontal overflow, zero external app requests, zero page errors. Eight screenshots; keyboard findings/evidence interaction verified.');
}finally{await browser.close();server.close();}



