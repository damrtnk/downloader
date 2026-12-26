// Renders docs/demo/video.html over the recording, frame by frame (needs ffmpeg and magick), into .proof/demo/:
//   node docs/demo/render.mjs downloader-x 1920 1080            the X video      (add "test" for a contact sheet)
//   node docs/demo/render.mjs downloader-vertical 1080 1920     Instagram, TikTok
//   node docs/demo/render.mjs demo-light 1200 715 readmelight   the README's demo (demo-dark ... readmedark)
import {createRequire} from 'module';import fs from 'fs';import http from 'http';import {spawnSync} from 'child_process'
const {chromium}=createRequire(import.meta.url)('playwright')
const here=new URL('.',import.meta.url).pathname,out=new URL('../../.proof/demo/',import.meta.url).pathname;process.chdir(out)
const [,,name,W,H,mode]=process.argv,FPS=30
const srv=http.createServer((q,r)=>{try{const u=q.url.split('?')[0],f=/^\/rec/.test(u)?'.'+u:here+u.slice(1);r.setHeader('content-type',f.endsWith('html')?'text/html':f.endsWith('json')?'application/json':f.endsWith('jpg')?'image/jpeg':f.endsWith('png')?'image/png':'font/woff2');r.setHeader('cache-control','max-age=999');r.end(fs.readFileSync(f))}catch{r.statusCode=404;r.end()}}).listen(0)
const b=await chromium.launch(),url=`http://localhost:${srv.address().port}/video.html${mode?.startsWith('readme')?'?readme='+mode.slice(6):''}`
const mk=async()=>{const p=await b.newPage({viewport:{width:+W,height:+H}});p.on('pageerror',e=>console.log(e));await p.goto(url);await p.evaluate(()=>document.fonts.load('700 20px I'));return p}
const D='fr-'+name;fs.rmSync(D,{recursive:true,force:true});fs.mkdirSync(D)
if(mode==='test'){const p=await mk();let i=0;for(const t of[1,3.5,4.5,6.6,9,11.5,14.2,18.5,22]){await p.evaluate(t=>render(t),t);await p.screenshot({path:`${D}/${i++}.png`})}
 spawnSync('magick',['montage',...Array.from({length:9},(_,i)=>`${D}/${i}.png`),'-tile',+W>+H?'2x5':'5x2','-geometry',(+W>+H?'700x':'380x')+'+8+8',name+'-sheet.png'])}
else if(mode?.startsWith('readme')){const F=15,N=Math.round(12.2*F),K=3;await Promise.all(Array.from({length:K},async(_,k)=>{const p=await mk();for(let i=Math.floor(N*k/K);i<Math.floor(N*(k+1)/K);i++){await p.evaluate(t=>render(t),2.21+i/F);await p.screenshot({path:`${D}/${String(i).padStart(4,'0')}.png`})}}));console.log(spawnSync('ffmpeg',['-v','error','-y','-framerate',F,'-i',D+'/%04d.png','-c:v','libwebp_anim','-lossless','0','-q:v','72','-compression_level','5','-loop','0',name+'.webp']).stderr.toString())}
else{const N=Math.round(24.5*FPS),K=5;await Promise.all(Array.from({length:K},async(_,k)=>{const p=await mk();for(let i=Math.floor(N*k/K);i<Math.floor(N*(k+1)/K);i++){await p.evaluate(t=>render(t),i/FPS);await p.screenshot({path:`${D}/${String(i).padStart(4,'0')}.jpg`,type:'jpeg',quality:95})}}))
 console.log(spawnSync('ffmpeg',['-v','error','-y','-framerate',FPS,'-i',D+'/%04d.jpg','-f','lavfi','-i','anullsrc=r=48000:cl=stereo','-shortest','-c:v','libx264','-preset','slow','-crf','17','-vf','scale=out_color_matrix=bt709:out_range=tv,format=yuv420p','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-c:a','aac','-b:a','128k','-movflags','+faststart',name+'.mp4']).stderr.toString())}
await b.close();srv.close()
