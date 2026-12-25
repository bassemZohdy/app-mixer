import React from 'react';
import {createRoot} from 'react-dom/client';
import {View, Text, TextInput, Pressable, Platform} from 'react-native-web';
import {createReactNativeA2UIComponent, APP_MIXER_CATALOG} from '../../packages/native/dist/index.js';
import {A2UIRenderer} from '../../packages/web/dist/index.js';
import missingChildFixture from '../../adapters/flutter/assets/incremental-missing-child.json' with {type:'json'};
import reference from '../../adapters/flutter/test/fixtures/dimensions.json' with {type:'json'};
import {compareLayouts} from '../../packages/native/device-test/layout-parity.js';

const Renderer=createReactNativeA2UIComponent(React,{View,Text,TextInput,Pressable,Platform});
const labels=['A long column label that needs to wrap','A long card label that needs to wrap','A long nested row label that needs to wrap'];
const subscribe=receive=>{
  receive({version:'v0.9.1',createSurface:{surfaceId:'main',catalogId:APP_MIXER_CATALOG}});
  receive({version:'v0.9.1',updateComponents:{surfaceId:'main',components:[
    {id:'root',component:'Row',children:['column','card','row']},
    {id:'column',component:'Column',children:['one']}, {id:'one',component:'Text',text:labels[0]},
    {id:'card',component:'Card',child:'two'}, {id:'two',component:'Text',text:labels[1]},
    {id:'row',component:'Row',children:['three']}, {id:'three',component:'Text',text:labels[2]}
  ]}});
};
const report=(result,detail='')=>{if(document.body.dataset.result)return;document.body.dataset.result=result;document.body.dataset.error=detail;void fetch('/result',{method:'POST',headers:{'content-type':'text/plain'},body:result+':'+detail});};
const fail=error=>report('fail',String(error?.stack??error));
try {
  createRoot(document.getElementById('host')).render(React.createElement(Renderer,{subscribe,onError:fail}));
  const modes=['start','center','end','spaceBetween','spaceAround','spaceEvenly'],comparisons=[];
  for(const [index,mode] of modes.entries()){
    const components=[{id:'root',component:'Row',align:'start',justify:mode,children:['left','right']},{id:'left',component:'Text',text:`Left ${index}`},{id:'right',component:'Text',text:`Right ${index}`}];
    const messages=[{version:'v0.9.1',createSurface:{surfaceId:'main',catalogId:APP_MIXER_CATALOG}},{version:'v0.9.1',updateComponents:{surfaceId:'main',components}}];
    const nativeHost=document.createElement('div'),webHost=document.createElement('div');nativeHost.style.width=webHost.style.width='240px';document.body.append(nativeHost,webHost);
    const nativeSubscribe=receive=>messages.forEach(receive);createRoot(nativeHost).render(React.createElement(Renderer,{subscribe:nativeSubscribe,onError:fail}));
    const web=new A2UIRenderer(webHost);messages.forEach(message=>web.apply(message));comparisons.push({mode,index,nativeHost,webHost});
  }
  const alignmentComparisons=[];
  for(const [index,align] of ['start','center','end','stretch'].entries()){
    const components=[{id:'root',component:'Row',align,children:['tall','short']},{id:'tall',component:'Text',variant:'h1',text:`Tall ${index}`},{id:'short',component:'Text',variant:'caption',text:`Short ${index}`}];
    const messages=[{version:'v0.9.1',createSurface:{surfaceId:'main',catalogId:APP_MIXER_CATALOG}},{version:'v0.9.1',updateComponents:{surfaceId:'main',components}}];
    const nativeHost=document.createElement('div'),webHost=document.createElement('div');nativeHost.style.width=webHost.style.width='240px';document.body.append(nativeHost,webHost);
    const nativeSubscribe=receive=>messages.forEach(receive);createRoot(nativeHost).render(React.createElement(Renderer,{subscribe:nativeSubscribe,onError:fail}));
    const web=new A2UIRenderer(webHost);messages.forEach(message=>web.apply(message));for(const text of webHost.querySelectorAll('h1,small'))text.style.margin='0';alignmentComparisons.push({align,index,nativeHost,webHost});
  }
  const columnComparisons=[];
  for(const [index,align] of ['start','center','end','stretch'].entries()){
    const components=[{id:'root',component:'Column',align,children:['first','second']},{id:'first',component:'Text',text:`First ${index}`},{id:'second',component:'Text',text:`Second ${index}`}];
    const messages=[{version:'v0.9.1',createSurface:{surfaceId:'main',catalogId:APP_MIXER_CATALOG}},{version:'v0.9.1',updateComponents:{surfaceId:'main',components}}];
    const nativeHost=document.createElement('div'),webHost=document.createElement('div');nativeHost.style.width=webHost.style.width='240px';document.body.append(nativeHost,webHost);
    const nativeSubscribe=receive=>messages.forEach(receive);createRoot(nativeHost).render(React.createElement(Renderer,{subscribe:nativeSubscribe,onError:fail}));
    const web=new A2UIRenderer(webHost);messages.forEach(message=>web.apply(message));columnComparisons.push({align,index,nativeHost,webHost});
  }
  const missingComparisons=[];
  for(const direction of ['ltr','rtl'])for(const mode of missingChildFixture.modes){
    const nativeHost=document.createElement('div'),webHost=document.createElement('div');nativeHost.style.width=webHost.style.width='240px';nativeHost.dir=webHost.dir=direction;document.body.append(nativeHost,webHost);
    const root={...missingChildFixture.root,justify:mode},messages=[missingChildFixture.create,{version:'v0.9.1',updateComponents:{surfaceId:'main',components:[...missingChildFixture.children,root]}}];let nativeReceive;
    const nativeSubscribe=receive=>{nativeReceive=receive;messages.forEach(receive);};createRoot(nativeHost).render(React.createElement(Renderer,{subscribe:nativeSubscribe,onError:fail}));
    const web=new A2UIRenderer(webHost);messages.forEach(message=>web.apply(message));
    missingComparisons.push({direction,mode,nativeHost,webHost,sendNative:message=>{if(!nativeReceive)throw Error('Native layout subscription is not ready');nativeReceive(message);},web,resolve:missingChildFixture.resolve});
  }
  // The shared layouts in the font of the reference, which has square characters, and a form whose fields and bar have no such reference.
  let fontsReady=false;
  Promise.all(Object.entries(reference.fonts).map(async([weight,data])=>document.fonts.add(await new FontFace('Box',Uint8Array.from(atob(data),char=>char.charCodeAt(0)),{weight}).load()))).then(()=>{fontsReady=true;},fail);
  const BoxText=({style,...props})=>React.createElement(Text,{...props,style:[style,{fontFamily:'Box',lineHeight:style.fontSize*1.5}]}),BoxRenderer=createReactNativeA2UIComponent(React,{View,Text:BoxText,Platform});
  const show=(renderer,components,width,direction='ltr')=>{
    const host=document.createElement('div');host.style.width=`${width}px`;host.dir=direction;document.body.append(host);
    const subscribe=receive=>{receive({version:'v0.9.1',createSurface:{surfaceId:'main',catalogId:APP_MIXER_CATALOG}});receive({version:'v0.9.1',updateDataModel:{surfaceId:'main',value:{code:'typed '.repeat(20),done:0.25}}});receive({version:'v0.9.1',updateComponents:{surfaceId:'main',components}});};
    createRoot(host).render(React.createElement(renderer,{subscribe,onError:fail}));
    return ()=>{const bounds=host.getBoundingClientRect();return Object.fromEntries([...host.querySelectorAll('[data-testid]')].map(node=>{const rect=node.getBoundingClientRect();return [node.dataset.testid,[rect.left-bounds.left,rect.top-bounds.top,rect.width,rect.height]];}));};
  };
  const layouts=reference.cases.map(({name,components,direction})=>[name,show(BoxRenderer,components,reference.width,direction)]);
  const form=show(Renderer,[
    {id:'root',component:'Column',children:['fields','upload','centre']},
    {id:'fields',component:'Row',children:['order','number']},{id:'order',component:'Text',text:'Order'},{id:'number',component:'TextField',label:'Order number',value:{path:'/code'}},
    {id:'upload',component:'Row',children:['photo','bar']},{id:'photo',component:'Text',text:'Photo'},{id:'bar',component:'Progress',label:'Upload',value:{path:'/done'},max:1},
    {id:'centre',component:'Column',align:'center',children:['code']},{id:'code',component:'TextField',label:'Code',value:{path:'/code'}}
  ],300);
  const checkShared=()=>{
    const {summary,problems}=compareLayouts(reference,Object.fromEntries(layouts.map(([name,measure])=>[name,measure()])),'web');if(problems.length)throw Error(`${summary}\n${problems.join('\n')}`);
    const {order,number,photo,bar,code}=form();
    for(const [label,control] of [[order,number],[photo,bar]])if(Math.abs(control[0]-label[2])>1||Math.abs(control[0]+control[2]-300)>1||control[2]<160)throw Error(`A field or bar does not take the room beside its label: ${JSON.stringify({label,control})}`);
    if(Math.abs(code[0]-70)>1||Math.abs(code[2]-160)>1)throw Error(`A centered field is not 160 pixels wide: ${JSON.stringify(code)}`);
    const announced=['min','max','now'].map(name=>document.querySelector('[role=progressbar]').getAttribute(`aria-value${name}`)).join(' ');if(announced!=='0 100 25')throw Error(`The progress bar announces ${announced}`);
  };
  const check=()=>{
    try {
      if(!fontsReady||layouts.some(([,measure])=>!Object.keys(measure()).length)||!form().code){requestAnimationFrame(check);return;}
      checkShared();
      const host=document.getElementById('host'), bounds=host.getBoundingClientRect();
      const texts=labels.map(label=>[...host.querySelectorAll('*')].find(element=>element.childElementCount===0&&element.textContent===label));
      if(texts.some(text=>!text)){requestAnimationFrame(check);return;}
      for(const text of texts){
        const child=text.parentElement.getBoundingClientRect(), box=text.getBoundingClientRect();
        if(child.left<bounds.left-1||child.right>bounds.right+1||box.left<bounds.left-1||box.right>bounds.right+1||child.width<=0||box.height<30)throw Error(`Nested row child is not contained and wrapped: ${JSON.stringify({child:child.toJSON(),box:box.toJSON(),host:bounds.toJSON()})}`);
      }
      for(const {mode,index,nativeHost,webHost} of comparisons){
        for(const [name,host] of [['native',nativeHost],['web',webHost]]){
          const leaf=label=>[...host.querySelectorAll('*')].find(element=>element.childElementCount===0&&element.textContent===label),leftNode=leaf(`Left ${index}`),rightNode=leaf(`Right ${index}`);
          if(!leftNode||!rightNode){requestAnimationFrame(check);return;}
          const bounds=host.getBoundingClientRect(),left=leftNode.getBoundingClientRect(),right=rightNode.getBoundingClientRect(),remaining=bounds.width-left.width-right.width;
          const expectedLeft=mode==='center'?remaining/2:mode==='end'?remaining:mode==='spaceAround'?remaining/4:mode==='spaceEvenly'?remaining/3:0;
          const expectedGap=mode==='spaceBetween'?remaining:mode==='spaceAround'?remaining/2:mode==='spaceEvenly'?remaining/3:0;
          if(Math.abs(left.left-bounds.left-expectedLeft)>1||Math.abs(right.left-left.right-expectedGap)>1)throw Error(`${name} ${mode} row spacing mismatch`);
        }
      }
      for(const {align,index,nativeHost,webHost} of alignmentComparisons){
        for(const [name,host] of [['native',nativeHost],['web',webHost]]){
          const leaf=label=>[...host.querySelectorAll('*')].find(element=>element.childElementCount===0&&element.textContent===label),tall=leaf(`Tall ${index}`),short=leaf(`Short ${index}`);
          if(!tall||!short){requestAnimationFrame(check);return;}
          const row=tall.parentElement.getBoundingClientRect(),small=short.getBoundingClientRect(),free=row.height-small.height;
          const expected=align==='center'?free/2:align==='end'?free:0;
          if(Math.abs(small.top-row.top-expected)>1||(align==='stretch'&&Math.abs(small.height-row.height)>1))throw Error(`${name} ${align} row alignment mismatch`);
        }
      }
      for(const {align,index,nativeHost,webHost} of columnComparisons){
        for(const [name,host] of [['native',nativeHost],['web',webHost]]){
          const child=[...host.querySelectorAll('*')].find(element=>element.childElementCount===0&&element.textContent===`First ${index}`);
          if(!child){requestAnimationFrame(check);return;}
          const column=child.parentElement.getBoundingClientRect(),box=child.getBoundingClientRect(),free=column.width-box.width;
          const expected=align==='center'?free/2:align==='end'?free:0;
          if(Math.abs(column.width-240)>1||box.width<=0||Math.abs(box.left-column.left-expected)>1||(align==='stretch'&&Math.abs(box.width-column.width)>1))throw Error(`${name} ${align} column alignment mismatch`);
        }
      }
      const checkMissingLayout=(host,direction,mode,unresolved=true)=>{
        const row=[...host.querySelectorAll('*')].find(element=>getComputedStyle(element).display==='flex'&&getComputedStyle(element).flexDirection==='row');
        if(!row||row.children.length!==3)return undefined;
        const children=[...row.children],rects=children.map(child=>child.getBoundingClientRect()),width=row.getBoundingClientRect().width,remaining=width-rects.reduce((sum,rect)=>sum+rect.width,0),count=children.length;
        const outer=mode==='spaceBetween'?0:mode==='spaceAround'?remaining/(2*count):remaining/(count+1),gap=mode==='spaceBetween'?remaining/(count-1):mode==='spaceAround'?remaining/count:remaining/(count+1);
        const offsets=rects.map(rect=>direction==='rtl'?row.getBoundingClientRect().right-rect.right:rect.left-row.getBoundingClientRect().left);
        let expected=outer;
        for(let index=0;index<count;index++){if(Math.abs(offsets[index]-expected)>1)throw Error(`${direction} ${mode} child ${index} spacing mismatch: ${offsets[index]} vs ${expected}`);expected+=rects[index].width+gap;}
        if(unresolved&&rects[1].width>1)throw Error(`${direction} ${mode} unresolved slot should have zero width: ${rects[1].width}`);
        return {row,rects};
      };
      const readyMissing=[];
      for(const item of missingComparisons){
        const {direction,mode,nativeHost,webHost}=item,nativeBefore=checkMissingLayout(nativeHost,direction,mode),webBefore=checkMissingLayout(webHost,direction,mode);
        if(!nativeBefore||!webBefore){requestAnimationFrame(check);return;}
        const nativeChildren=[...nativeBefore.row.children],webChildren=[...webBefore.row.children];
        if(nativeChildren[1].textContent!==''||webChildren[1].textContent!=='')throw Error(`${direction} ${mode} placeholder should be empty`);
        readyMissing.push(item);
      }
      const missingResolved=[];
      for(const {direction,mode,nativeHost,webHost,sendNative,web,resolve} of readyMissing){
        sendNative({version:'v0.9.1',updateComponents:{surfaceId:'main',components:[resolve]}});web.apply({version:'v0.9.1',updateComponents:{surfaceId:'main',components:[resolve]}});
        missingResolved.push({direction,mode,nativeHost,webHost});
      }
      const checkResolved=(attempt=0)=>requestAnimationFrame(()=>{
        try{
          let pending=false;
          for(const {direction,mode,nativeHost,webHost} of missingResolved){
            const nativeAfter=checkMissingLayout(nativeHost,direction,mode,false),webAfter=checkMissingLayout(webHost,direction,mode,false);
            if(!nativeAfter||!webAfter){pending=true;continue;}
            if(nativeAfter.row.children[1].textContent!=='Middle'||webAfter.row.children[1].textContent!=='Middle'){pending=true;continue;}
          }
          if(pending){if(attempt<30){checkResolved(attempt+1);return;}throw Error('Resolved child did not appear in its retained slot');}
          report('pass');
        }catch(error){fail(error);}
      });
      checkResolved();
    }catch(error){fail(error);}
  };
  requestAnimationFrame(check);
}catch(error){fail(error);}
