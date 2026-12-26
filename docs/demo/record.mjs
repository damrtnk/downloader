// Records the real window on a real page (needs the internet): node docs/demo/record.mjs light|dark
// Frames and event times go to .proof/demo/rec (light) or rec2 (dark). The panel's text shows ~/Downloads for the scratch folder.
// Traps: --force-device-scale-factor=2 shrinks the window on a small screen, so 2x is emulated per target;
// the screencast ignores that scale, so a 2x still of the page lies under the video's frames;
// ?start= in the address keeps the thumbnail off the film's black opening.
// The film: Spring by Blender Studio, marked Attribution (CC BY) on video.blender.org.
// The agent scene in video.html is the prompt and the tool result of a real `claude -p` run (2026-12-26).
import {launch,pageSession} from '../../test/gui.test.mjs'
import fs from 'fs'
const S=new URL('../../.proof/demo',import.meta.url).pathname, theme=process.argv[2], O=S+'/'+(theme==='dark'?'rec2':'rec'), U='https://video.blender.org/w/3d95fb3d-c866-42c8-9db1-fe82f48ccb95?start=1m5s'
fs.rmSync(O,{recursive:true,force:true});for(const d of ['ui','page','prof','dl'])fs.mkdirSync(O+'/'+d,{recursive:true})
fs.writeFileSync(O+'/prof/settings.json',JSON.stringify({theme}))
const sleep=t=>new Promise(r=>setTimeout(r,t))
const start=()=>launch({DOWNLOADER_DIR:O+'/dl',DOWNLOADER_PROFILE:O+'/prof'})
let app,cdp
const open=async()=>{app=await start();await app.ui.emulateMedia({colorScheme:theme});const c=cdp=await app.ui.context().newCDPSession(app.ui);await c.send('Emulation.setDeviceMetricsOverride',{width:1280,height:763,deviceScaleFactor:2,mobile:false});await app.ui.waitForSelector('#start:not([hidden])')}
const go=async()=>{await app.ui.press('#url','Enter');for(let i=0;i<60;i++){try{const s=await pageSession(app.port,'https://video.blender.org');return s}catch{await sleep(100)}}}
try{
 await open(); await app.ui.fill('#url',U); let s=await go(); await sleep(5000)
 console.log(await s.evaluate("(()=>{const b=[...document.querySelectorAll('button')].filter(x=>x.textContent.trim()==='OK');b.forEach(x=>x.click());return b.length})()"))
 await sleep(500); s.close(); await app.browser.close().catch(()=>{}); app.proc.kill(); await sleep(1500)
 await open(); const p=app.ui; await p.evaluate(d=>{const fix=()=>{const w=document.createTreeWalker(document.querySelector('#panel'),4);for(let n;n=w.nextNode();)if(n.data.includes(d))n.data=n.data.replaceAll(d,'~/Downloads')};new MutationObserver(fix).observe(document.querySelector('#panel'),{subtree:true,childList:true,characterData:true})},O+'/dl'); const t0=Date.now(), ev={}, mark=k=>ev[k]=(Date.now()-t0)/1000
 let on=true; const ui=[]; const loop=(async()=>{while(on){const t=(Date.now()-t0)/1000;const b=await cdp.send('Page.captureScreenshot',{format:'png'}).then(r=>Buffer.from(r.data,'base64')).catch(()=>null);if(b){const f='ui/'+String(ui.length).padStart(4,'0')+'.png';fs.writeFileSync(O+'/'+f,b);ui.push([t,f])}await sleep(30)}})()
 console.log(await p.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio]))
 const box=async q=>{const b=await p.locator(q).first().boundingBox();return b}
 ev.logo=await box('#start svg'); await sleep(1500); ev.url=await box('#url'); await p.click('#url'); mark('focus'); await sleep(700); await p.fill('#url',U); mark('paste'); await sleep(900)
 mark('enter'); s=await go(); const pg=[]
 s.on(m=>{if(m.method==='Page.screencastFrame'){const f='page/'+String(pg.length).padStart(4,'0')+'.jpg';fs.writeFileSync(O+'/'+f,Buffer.from(m.params.data,'base64'));pg.push([(Date.now()-t0)/1000,f]);s.send('Page.screencastFrameAck',{sessionId:m.params.sessionId}).catch(()=>{})}})
 await s.send('Page.enable'); await s.send('Page.startScreencast',{format:'jpeg',quality:90,everyNthFrame:1})
 await s.waitFor("(()=>{const v=document.querySelector('video');if(!v||v.readyState<2)return 0;v.muted=true;return 1})()",20000); mark('playing')
 await p.waitForSelector('#list .item button.download'); mark('found'); await sleep(3500); await s.send('Emulation.setDeviceMetricsOverride',{width:920,height:679,deviceScaleFactor:2,mobile:false}); await sleep(400)
 fs.writeFileSync(O+'/page.png',Buffer.from((await s.send('Page.captureScreenshot',{format:'png'})).data,'base64'))
 ev.video=await s.evaluate("(()=>{const r=document.querySelector('video').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()")
 ev.btn=await box('#list .item button.download'); await p.click('#list .item button.download'); mark('click')
 await p.waitForSelector('#list .dl.ok',{timeout:60000}); mark('saved'); await sleep(2500); on=false; await loop
 ev.card=await box('#list .item'); ev.thumb=await box('#list .item .thumb'); ev.dl=await p.locator('#list .dl').first().innerText()
 fs.writeFileSync(O+'/rec.json',JSON.stringify({ev,ui,pg})); console.log(ev,ui.length,pg.length)
}catch(e){console.log(e)}finally{await app.browser.close().catch(()=>{});app.proc.kill()}
process.exit()
