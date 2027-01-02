import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {sheetLayout,sheetPages} from '../src/lib/voucher-sheet.ts';
import {parseCardDesign} from '../src/lib/voucher-design-file.ts';
test('Bundled PDF and web sheet + design contracts remain identical',()=>{
  for(const file of ['voucher-sheet','voucher-design-file']){
    const source=root=>readFileSync(new URL('../../'+root+'/src/lib/'+file+'.ts',import.meta.url),'utf8');
    assert.equal(source('frontend'),source('backend'));
  }
});
for(const [i,[w,h,marginMm,gapMm,columns,rows,capacity,maximum,distribution='manual']] of [
  [60,19,1,0,3,7,21,45],[60,19,1,0,3,7,45,45,'auto'],[50,19,5,0,4,15,60,60],[52.5,19.8,0,0,4,15,60,60],
  [50,20,5,0,4,14,56,56],[50,19,5,1,3,14,42,42],[52.35,19,0,.2,4,15,60,60],[60,19,1,0,4,7,0,45],
  [50,19,5,0,4,9,36,60]
].entries())test('G0'+(i+1)+' A4 geometry, last row and RTL positions',()=>{
 const g=sheetLayout(w,h,{columns,rows,marginMm,gapMm,distribution});
 assert.equal(g.capacity,capacity);assert.equal(g.maxCapacity,maximum);
 assert.equal(g.valid,capacity>0);
 for(let p=0;p<capacity;p++){
   const {x,y}=g.position(p);
   assert.ok(x>=marginMm-1e-8&&x+w<=210-marginMm+1e-8&&y>=marginMm-1e-8&&y+h<=297-marginMm+1e-8);
   if(p%g.cols)assert.ok(Math.abs(g.position(p-1).x-x-w-gapMm)<1e-8);
   if(p>=g.cols)assert.ok(Math.abs(y-g.position(p-g.cols).y-h-gapMm)<1e-8);
 }
 assert.throws(()=>g.position(capacity));
});
test('G10 H05 H06 exact chunk counts reject invalid measurements',()=>{
 for(const gapMm of [-1,NaN,0.001,Infinity,'2'])assert.equal(sheetLayout(50,19,{gapMm}),null);
 assert.deepEqual(sheetPages(1000,60),{pages:17,files:1,last:40,suggested:480});
 assert.deepEqual(sheetPages(1000,45),{pages:23,files:1,last:10,suggested:495});
 assert.deepEqual(sheetPages(1000,60,500),{pages:18,files:2,last:20,suggested:480});
 for(const n of [-1,0,NaN,0.5,Infinity])assert.equal(sheetPages(n,60),null);
});
test('J09 J10 v1 stays manual, v2 keeps zero margins, fill and no imported grants',()=>{
 const data={version:1,name:'تجربة',size:{width:52.5,height:19.8},fit:'fill',items:[],background:null,mode:'same'};
 assert.deepEqual(parseCardDesign(data),data);
 for(const distribution of ['manual','auto']){
  const d={...data,version:2,a4:{distribution,columns:4,rows:15,gapMm:0,marginMm:0}};
  assert.deepEqual(parseCardDesign(JSON.parse(JSON.stringify(d))),d);
  assert.throws(()=>parseCardDesign({...d,organizationId:'foreign'}));
  assert.throws(()=>parseCardDesign({...d,a4:{...d.a4,routerId:'foreign'}}));
 }
});

test('M43 M44 independent enumeration of 20000 A4 layouts, asymmetric margins, RTL extremes',()=>{
  let seed=42;
  const integer=n=>(seed=(Math.imul(1664525,seed)+1013904223)>>>0)%n;
  for(let i=0;i<20000;i++){
    const w=2000+integer(19001),h=1000+integer(28701);
    const left=integer(3001),right=integer(3001),top=integer(3001),bottom=integer(3001);
    const gx=integer(2001),gy=integer(2001);
    const cols=1+integer(12),rows=1+integer(30);
    const advanced={left:left/100,right:right/100,top:top/100,bottom:bottom/100,gapX:gx/100,gapY:gy/100};
    const g=sheetLayout(w/100,h/100,{columns:cols,rows,distribution:i%2?'auto':'manual',advanced});
    let x=left+w,y=top+h,c=0,r=0;
    while(x<=21000-right){c++;x+=gx+w}
    while(y<=29700-bottom){r++;y+=gy+h}
    assert.equal(g.maxCapacity,c*r);
    assert.equal(g.capacity,i%2?c*r:c>=cols&&r>=rows?cols*rows:0);
    if(g.valid){
      const first=g.position(0),last=g.position(g.capacity-1);
      assert.ok(first.x>=last.x&&first.y===top/100&&first.x*100+w<=21000-right+1e-6&&last.x*100>=left-1e-6&&last.y*100+h<=29700-bottom+1e-6);
    }
    assert.equal(sheetLayout(w/100,h/100,{advanced:{...advanced,gapY:-1}}),null);
  }
  assert.equal([480,480,40].reduce((s,q)=>s+sheetPages(q,60).pages,0),17);
});

import {compileVisualDesignToHtml, recoverLegacyLayout, sampleCardElement} from '../src/lib/voucher-visual-layout.ts';
test('J10 recover only the legacy A4 compiler grammar, retaining content, alignment, fill and zero gaps',()=>{
  const size={width:52.5,height:19.8};
  const items=[sampleCardElement('username','u',size),{
    ...sampleCardElement('custom','c',size),y:11,text:'نسخة & "تجريبية" <أ>'
  }];
  const params={size,items,mode:'username-only',fit:'fill',backgroundDataUrl:'placeholder',backgroundPlaceholder:true,
    a4:{columns:4,rows:15,marginMm:0,gapMm:0,distribution:'manual'}};
  const html=compileVisualDesignToHtml(params);
  const layout=recoverLegacyLayout(html);
  assert.ok(layout);
  const recovered=parseCardDesign({...layout,version:2,name:'تجريبي',background:null});
  assert.deepEqual(recovered.size,size);
  assert.deepEqual(recovered.a4,params.a4);
  assert.equal(recovered.items[1].text,items[1].text);
  assert.equal(recovered.fit,'fill');
  assert.equal(compileVisualDesignToHtml({...params,...recovered}),html);
  for(const invalid of [html.replace('{{username}}','{{untrusted}}'),html.replace('monospace','unknown'),
    html.replace('src=', 'onerror="alert(1)" src='),html+'<script></script>',html.replace('{{backgroundImage}}','https://example.invalid/x'),
    '<table><tr></tr></table>'])assert.equal(recoverLegacyLayout(invalid),null);
});
