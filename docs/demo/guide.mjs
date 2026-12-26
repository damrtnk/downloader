// Renders docs/demo/guide.html (needs record.mjs light, voice.py and ffmpeg) into .proof/demo/:
//   node docs/demo/guide.mjs guide-vertical 1080 1920     TikTok, Instagram      (add "test" for a contact sheet)
//   node docs/demo/guide.mjs guide-x 1080 1350            X
// The film's clips, 60 fps JPEGs in .proof/demo/rec/film/<name>/%03d.jpg, from the 1080p file (CC BY 4.0) at video.blender.org:
//   for each name:start:seconds of open:230.2:3.6 page:64.9:4 file:248.25:1.4 dog:386:5
//   ffmpeg -ss <start> -t <seconds> -i <url> -vf fps=60 -q:v 2 rec/film/<name>/%03d.jpg
import {chromium} from 'playwright';import fs from 'fs';import http from 'http';import {spawnSync} from 'child_process'
const here=new URL('.',import.meta.url).pathname;process.chdir(new URL('../../.proof/demo/',import.meta.url).pathname)
const [,,name,W,H,test]=process.argv,FPS=60,type={html:'text/html',json:'application/json',jpg:'image/jpeg',png:'image/png',woff2:'font/woff2'}
const srv=http.createServer((q,r)=>{try{const f=q.url.startsWith('/rec')?'.'+q.url:here+q.url.slice(1);r.setHeader('content-type',type[f.split('.').at(-1)]);r.setHeader('cache-control','max-age=999');r.end(fs.readFileSync(f))}catch{r.statusCode=404;r.end()}}).listen(0)
const b=await chromium.launch(),mk=async()=>{const p=await b.newPage({viewport:{width:+W,height:+H}});p.on('pageerror',e=>console.log(e.message));await p.goto(`http://localhost:${srv.address().port}/guide.html`);await p.evaluate(()=>document.fonts.load('700 20px I'));p.total=await p.evaluate(()=>boot());return p}
const D='fr-'+name,p0=await mk(),N=Math.round(p0.total*FPS);fs.rmSync(D,{recursive:true,force:true});fs.mkdirSync(D)
const shot=async(p,i)=>{await p.evaluate(t=>render(t),i/FPS);await p.screenshot({path:`${D}/${String(i).padStart(4,'0')}.jpg`,type:'jpeg',quality:95})}
if(test){const l=(process.argv[6]?.split(',').map(Number)??[0,1.2,1.85,1.98,2.15,2.6,3.6,3.85,4.1,4.4,4.8,5.3,5.7,6.6,7.5,8.0,8.5,8.75,9,9.3,10,10.8,11.3,11.8,12.1,12.4,13.2,14.8,15.5,15.7,15.9,16.3]).map(t=>Math.round(t*FPS));for(const i of l)await shot(p0,i);spawnSync('magick',['montage',...l.map(i=>`${D}/${String(i).padStart(4,'0')}.jpg`),'-tile','8x2','-geometry','290x+6+6','-background','#222',name+'-sheet.png'])}
else{const K=6;await Promise.all(Array.from({length:K},async(_,k)=>{const p=k?await mk():p0;for(let i=Math.floor(N*k/K);i<Math.floor(N*(k+1)/K);i++)await shot(p,i)}))
 const r=spawnSync('ffmpeg',['-v','error','-y','-framerate',FPS,'-i',D+'/%04d.jpg','-i','rec/voice.wav','-map','0:v','-map','1:a','-c:v','libx264','-preset','medium','-crf','18','-vf','scale=out_color_matrix=bt709:out_range=tv,format=yuv420p','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-c:a','aac','-b:a','192k','-shortest','-movflags','+faststart',name+'.mp4']);console.log(N/FPS+' s',String(r.stderr))}
await b.close();srv.close()
