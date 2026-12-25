import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {generateKeyPairSync,verify as verifySignature} from 'node:crypto';
import {createReactNativeA2UIComponent,NativeComponentRegistry,APP_MIXER_CATALOG} from '../../packages/native/dist/index.js';
import {ExtensionRegistry,signNativeExtensionPlanFromRegistry} from '../../packages/core/dist/index.js';
if(!process.env.REACT_SMOKE_DEPS)throw Error('REACT_SMOKE_DEPS is required');
const require=createRequire(resolve(process.env.REACT_SMOKE_DEPS,'package.json'));
const {JSDOM}=require('jsdom');const dom=new JSDOM('<!doctype html><div id="app"></div>',{url:'http://localhost/',pretendToBeVisual:true});
globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.HTMLElement=dom.window.HTMLElement;
globalThis.Node=dom.window.Node;globalThis.ShadowRoot=dom.window.ShadowRoot;globalThis.getComputedStyle=dom.window.getComputedStyle;
Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const React=require('react');const {createRoot}=require('react-dom/client');
const {View,Text,TextInput,Pressable,Platform}=require('react-native-web');
const Component=createReactNativeA2UIComponent(React,{View,Text,TextInput,Pressable,Platform});const root=createRoot(document.getElementById('app'));
let receive;const errors=[],actions=[];const subscribe=callback=>{receive=callback;};
try{
 await React.act(()=>root.render(React.createElement(Component,{subscribe,onError:error=>errors.push(error),onAction:event=>actions.push(event)})));
 await React.act(()=>{
  receive({version:'v0.9.1',createSurface:{surfaceId:'main',catalogId:APP_MIXER_CATALOG}});
  receive({version:'v0.9.1',updateDataModel:{surfaceId:'main',value:{name:'Ada',secret:'private'}}});
  receive({version:'v0.9.1',updateComponents:{surfaceId:'main',components:[
   {id:'root',component:'Column',children:['title','field','button']},
   {id:'title',component:'Text',text:{path:'/name'}},
   {id:'field',component:'TextField',label:'Name',value:{path:'/name'}},
   {id:'button',component:'Button',child:'label',action:{event:{name:'save',context:{name:{path:'/name'}}}}},
   {id:'label',component:'Text',text:'Save'}
  ]}});
 });
 const input=document.querySelector('input');assert.ok(input);assert.equal(input.value,'Ada');assert.equal(input.getAttribute('aria-label'),'Name');
 const button=document.querySelector('[role="button"]');assert.ok(button);assert.equal(button.textContent,'Save');assert.notEqual(button.getAttribute('aria-disabled'),'true');
 await React.act(()=>{
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(input,'Grace');
  input.dispatchEvent(new window.Event('input',{bubbles:true}));
 });
 assert.equal(document.querySelector('input').value,'Grace');
 await React.act(()=>document.querySelector('[role="button"]').click());
 assert.equal(actions.length,1);assert.deepEqual(actions[0].action.context,{name:'Grace'});assert.deepEqual(errors,[]);
 const retainedInput=document.querySelector('input'),retainedButton=document.querySelector('[role="button"]');
 for(const invalid of [{id:'label',component:'Row',children:['field']},{id:'label',component:'Button',child:'title',action:{event:{name:'nested'}}}]){
  await React.act(()=>receive({version:'v0.9.1',updateComponents:{surfaceId:'main',components:[invalid]}}));
  assert.match(String(errors.at(-1)),/Interactive component inside button/);assert.equal(document.querySelector('input'),retainedInput);assert.equal(document.querySelector('[role="button"]'),retainedButton);assert.equal(retainedInput.value,'Grace');
 }
 assert.equal(errors.length,2);errors.length=0;await React.act(()=>retainedButton.click());assert.equal(actions.length,2);assert.deepEqual(actions[1].action.context,{name:'Grace'});actions.pop();
 await React.act(()=>root.render(React.createElement(Component,{subscribe,onError:error=>errors.push(error)})));
 const disabled=document.querySelector('[role="button"]');assert.equal(disabled.getAttribute('aria-disabled'),'true');
 await React.act(()=>disabled.click());assert.equal(actions.length,1);
 await React.act(()=>root.render(React.createElement(Component,{subscribe,onError:error=>errors.push(error),onAction:event=>actions.push(event)})));
 await React.act(()=>receive({version:'v0.9.1',updateComponents:{surfaceId:'main',components:[
  {id:'root',component:'Column',children:['long-field','long-display','long-button']},
  {id:'long-field',component:'TextField',label:'Notes',value:{path:'/notes'},variant:'longText'},
  {id:'long-display',component:'Text',text:{path:'/notes'}},
  {id:'long-button',component:'Button',child:'long-label',action:{event:{name:'saveNotes',context:{notes:{path:'/notes'}}}}},
  {id:'long-label',component:'Text',text:'Save notes'}
 ]}}));
 const textarea=document.querySelector('textarea');assert.ok(textarea);assert.equal(textarea.getAttribute('aria-label'),'Notes');
 await React.act(()=>{
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set.call(textarea,'First line\nSecond line');
  textarea.dispatchEvent(new window.Event('input',{bubbles:true}));
 });
 assert.equal(document.querySelector('textarea').value,'First line\nSecond line');
 assert.ok([...document.querySelectorAll('*')].some(element=>element.children.length===0&&element.textContent==='First line\nSecond line'));
 await React.act(()=>document.querySelector('[role="button"]').click());
 assert.equal(actions.length,2);assert.equal(actions[1].action.name,'saveNotes');assert.deepEqual(actions[1].action.context,{notes:'First line\nSecond line'});assert.deepEqual(errors,[]);
 await React.act(()=>{
  receive({version:'v0.9.1',createSurface:{surfaceId:'other',catalogId:APP_MIXER_CATALOG}});
  receive({version:'v0.9.1',updateDataModel:{surfaceId:'other',value:{notes:'Separate'}}});
  receive({version:'v0.9.1',updateComponents:{surfaceId:'other',components:[
   {id:'root',component:'Column',children:['field','display']},
   {id:'field',component:'TextField',label:'Other notes',value:{path:'/notes'},variant:'longText'},
   {id:'display',component:'Text',text:{path:'/notes'}}
  ]}});
 });
 assert.equal(document.querySelector('[aria-label="Notes"]').value,'First line\nSecond line');
 assert.equal(document.querySelector('[aria-label="Other notes"]').value,'Separate');
 await React.act(()=>receive({version:'v0.9.1',updateDataModel:{surfaceId:'other',path:'/notes',value:'Changed elsewhere'}}));
 assert.equal(document.querySelector('[aria-label="Notes"]').value,'First line\nSecond line');
 assert.equal(document.querySelector('[aria-label="Other notes"]').value,'Changed elsewhere');
 const removed=document.querySelector('[aria-label="Other notes"]');
 await React.act(()=>receive({version:'v0.9.1',deleteSurface:{surfaceId:'other'}}));
 assert.equal(document.querySelector('[aria-label="Other notes"]'),null);
 await React.act(()=>{
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set.call(removed,'Late input');
  removed.dispatchEvent(new window.Event('input',{bubbles:true}));
 });
 assert.equal(document.querySelector('[aria-label="Notes"]').value,'First line\nSecond line');
 await React.act(()=>{
  receive({version:'v0.9.1',createSurface:{surfaceId:'other',catalogId:APP_MIXER_CATALOG}});
  receive({version:'v0.9.1',updateDataModel:{surfaceId:'other',value:{notes:'Replacement'}}});
  receive({version:'v0.9.1',updateComponents:{surfaceId:'other',components:[{id:'root',component:'TextField',label:'Other notes',value:{path:'/notes'},variant:'longText'}]}});
 });
 await React.act(()=>{
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set.call(removed,'Stale after recreation');
  removed.dispatchEvent(new window.Event('input',{bubbles:true}));
 });
 assert.equal(document.querySelector('[aria-label="Other notes"]').value,'Replacement');
 await React.act(()=>receive({version:'v0.9.1',deleteSurface:{surfaceId:'other'}}));
 assert.equal(actions.length,2);assert.deepEqual(errors,[]);
 await React.act(()=>receive({version:'v0.9.1',updateComponents:{surfaceId:'main',components:[
  {id:'root',component:'Column',children:['heading','heading2','heading3','heading4','heading5','caption']},
  ...['h1','h2','h3','h4','h5'].map((variant,i)=>({id:i===0?'heading':`heading${i+1}`,component:'Text',text:i===0?'Heading':`Heading ${i+1}`,variant})),
  {id:'caption',component:'Text',text:'Caption',variant:'caption'}
 ]}}));
 const headings=[...document.querySelectorAll('[role="heading"]')];assert.deepEqual(headings.map(node=>node.tagName),['H1','H2','H3','H4','H5']);
 const heading=headings[0];assert.ok(heading);
 assert.equal(heading.style.fontSize,'32px');assert.equal(heading.style.fontWeight,'bold');assert.notEqual(heading.getAttribute('tabindex'),'0');
 const caption=[...document.querySelectorAll('*')].find(element=>element.textContent==='Caption' && element.children.length===0);
 assert.ok(caption);assert.equal(caption.style.fontSize,'13.33px');
 await React.act(()=>receive({version:'v0.9.1',updateComponents:{surfaceId:'main',components:[{id:'root',component:'Button',child:'nested',action:{event:{name:'nestedAction'}}},{id:'nested',component:'Column',children:['nestedHeading']},{id:'nestedHeading',component:'Text',text:'Button heading',variant:'h2'}]}}));
 const nestedButton=document.querySelector('[role="button"]'),nestedText=[...nestedButton.querySelectorAll('*')].find(node=>node.children.length===0&&node.textContent==='Button heading');assert.ok(nestedText);assert.equal(nestedButton.textContent,'Button heading');assert.equal(nestedText.style.fontSize,'24px');assert.equal(nestedButton.querySelector('[role="heading"]'),null);assert.equal(nestedText.getAttribute('aria-level'),null);await React.act(()=>nestedButton.click());assert.equal(actions.at(-1).action.name,'nestedAction');
 await React.act(()=>receive({version:'v0.9.1',updateComponents:{surfaceId:'main',components:[{id:'root',component:'Row',children:['rowField','rowButton']},{id:'rowField',component:'TextField',label:'Row field',value:{path:'/row'}},{id:'rowButton',component:'Button',child:'rowLabel',action:{event:{name:'rowAction'}}},{id:'rowLabel',component:'Text',text:'Long row button label'}]}}));
 const rowField=document.querySelector('[aria-label="Row field"]'),rowButton=document.querySelector('[role="button"]');assert.ok(rowField);assert.ok(rowButton);assert.equal(getComputedStyle(rowField.parentElement).flexShrink,'1');assert.equal(getComputedStyle(rowField.parentElement).flexGrow,'1');assert.equal(getComputedStyle(rowButton).flexShrink,'1');await React.act(()=>rowButton.click());assert.equal(actions.at(-1).action.name,'rowAction');
 await React.act(()=>receive({version:'v0.9.1',updateComponents:{surfaceId:'main',components:[{id:'root',component:'Row',children:['nestedColumn','nestedCard']},{id:'nestedColumn',component:'Column',align:'center',children:['columnText']},{id:'columnText',component:'Text',text:'Nested column text'},{id:'nestedCard',component:'Card',child:'cardText'},{id:'cardText',component:'Text',text:'Nested card text'}]}}));
 for(const label of ['Nested column text','Nested card text']){const text=[...document.querySelectorAll('*')].find(node=>node.children.length===0&&node.textContent===label);assert.ok(text);assert.equal(getComputedStyle(text.parentElement).flexShrink,'1');assert.equal(getComputedStyle(text.parentElement).minWidth,'auto');}
 const originalError=console.error,reactWarnings=[];console.error=(...args)=>reactWarnings.push(args);
 try{
  await React.act(()=>receive({version:'v0.9.1',updateComponents:{surfaceId:'main',components:[
   {id:'root',component:'Column',children:['repeated','other','repeated']},
   {id:'repeated',component:'TextField',label:'Repeated',value:{path:'/repeated'}},
   {id:'other',component:'Text',text:'Other'}
  ]}}));
  const fields=[...document.querySelectorAll('[aria-label="Repeated"]')];assert.equal(fields.length,2);
  await React.act(()=>{
   Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(fields[1],'Shared');
   fields[1].dispatchEvent(new window.Event('input',{bubbles:true}));
  });
  assert.deepEqual(fields.map(field=>field.value),['Shared','Shared']);
  await React.act(()=>receive({version:'v0.9.1',updateComponents:{surfaceId:'main',components:[{id:'root',component:'Column',children:['other','repeated','repeated']}]}}));
  assert.deepEqual([...document.querySelectorAll('[aria-label="Repeated"]')],fields);
  assert.deepEqual(reactWarnings,[]);assert.deepEqual(errors,[]);
 }finally{console.error=originalError;}
 const oldField=document.querySelector('[aria-label="Repeated"]');oldField.focus();
 await React.act(()=>{
  receive({version:'v0.9.1',deleteSurface:{surfaceId:'main'}});
  receive({version:'v0.9.1',createSurface:{surfaceId:'main',catalogId:APP_MIXER_CATALOG}});
  receive({version:'v0.9.1',updateDataModel:{surfaceId:'main',value:{repeated:'New'}}});
  receive({version:'v0.9.1',updateComponents:{surfaceId:'main',components:[
   {id:'root',component:'Column',children:['repeated']},
   {id:'repeated',component:'TextField',label:'Repeated',value:{path:'/repeated'}}
  ]}});
 });
 const replacementField=document.querySelector('[aria-label="Repeated"]');
 assert.notEqual(replacementField,oldField);assert.equal(replacementField.value,'New');assert.notEqual(document.activeElement,replacementField);assert.deepEqual(errors,[]);
 await React.act(()=>{
  receive({version:'v0.9.1',createSurface:{surfaceId:'incremental',catalogId:APP_MIXER_CATALOG}});
  receive({version:'v0.9.1',updateDataModel:{surfaceId:'incremental',value:{name:'Ada'}}});
  receive({version:'v0.9.1',updateComponents:{surfaceId:'incremental',components:[{id:'root',component:'Row',children:['left','middle','field']},{id:'left',component:'Text',text:'Left'},{id:'field',component:'TextField',label:'Incremental field',value:{path:'/name'}}]}});
 });
 const incrementalInput=document.querySelector('[aria-label="Incremental field"]');incrementalInput.focus();
 await React.act(()=>{
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(incrementalInput,'Grace');incrementalInput.dispatchEvent(new window.Event('input',{bubbles:true}));
 });
 assert.equal(incrementalInput.value,'Grace');
 await React.act(()=>receive({version:'v0.9.1',updateComponents:{surfaceId:'incremental',components:[{id:'middle',component:'Text',text:'Middle'}]}}));
 assert.equal(document.querySelector('[aria-label="Incremental field"]'),incrementalInput);assert.equal(incrementalInput.value,'Grace');assert.equal(document.activeElement,incrementalInput);assert.equal(document.getElementById('app').textContent.includes('Middle'),true);
 await React.act(()=>receive({version:'v0.9.1',deleteSurface:{surfaceId:'incremental'}}));
 await React.act(()=>root.unmount());
 const reference={id:'example.chart',version:'1.0.0',scope:'application'},manifest={manifestVersion:1,...reference,runtimeVersions:['0.1.0'],renderers:['react-native'],components:['chart'],tools:[],providers:[],permissions:[]},extension=props=>React.createElement(Text,null,props.label),validator=component=>typeof component.label==='string',extensions=new ExtensionRegistry({runtimeVersion:'0.1.0',renderer:'react-native',approved:[{...reference,permissions:[]}]});
 extensions.register(manifest,{components:{chart:extension},tools:{},providers:{}});const application={id:'demo',schemaVersion:1,revision:1,extensions:[reference],pages:[{id:'home',title:'Home',route:'/',components:[{id:'c',type:'Extension',extensionId:reference.id,name:'chart'}]}]},keys=generateKeyPairSync('ed25519'),plan=signNativeExtensionPlanFromRegistry(application,extensions,{tenantId:'tenant',environment:'test',keyId:'key',privateKey:keys.privateKey,issuedAt:100,expiresAt:200}),nativeRegistry=await NativeComponentRegistry.fromSignedPlan(plan,[{...reference,components:{chart:{render:extension,validate:validator}}}],{tenantId:'tenant',environment:'test',applicationId:'demo',revision:1,clock:()=>150},({keyId,signingInput,signature})=>keyId==='key'&&verifySignature(null,Buffer.from(signingInput,'utf8'),keys.publicKey,Buffer.from(signature,'base64url'))),NativeWithExtensions=createReactNativeA2UIComponent(React,{View,Text,TextInput,Pressable,Platform},nativeRegistry),extensionRoot=createRoot(document.getElementById('app')),extensionErrors=[];let receiveExtension;
 await React.act(()=>extensionRoot.render(React.createElement(NativeWithExtensions,{subscribe:callback=>{receiveExtension=callback;},onError:error=>extensionErrors.push(error)})));await React.act(()=>{receiveExtension({version:'v0.9.1',createSurface:{surfaceId:'extension',catalogId:APP_MIXER_CATALOG}});receiveExtension({version:'v0.9.1',updateComponents:{surfaceId:'extension',components:[{id:'root',component:'chart',label:'Native sales'}]}});});assert.match(document.getElementById('app').textContent,/Native sales/);await React.act(()=>receiveExtension({version:'v0.9.1',updateComponents:{surfaceId:'extension',components:[{id:'root',component:'chart',label:42}]}}));assert.equal(extensionErrors.length,1);assert.match(document.getElementById('app').textContent,/Native sales/);await React.act(()=>extensionRoot.unmount());
 // The shared accessibility and typography reference, also checked on the web renderer and on Flutter.
 const a11yReference=JSON.parse(readFileSync(new URL('../../adapters/flutter/test/fixtures/accessibility.json',import.meta.url),'utf8'));
 const a11yRoot=createRoot(document.getElementById('app'));let a11yReceive;const a11yErrors=[];
 await React.act(()=>a11yRoot.render(React.createElement(Component,{subscribe:callback=>{a11yReceive=callback;},onError:error=>a11yErrors.push(error),onAction:()=>{}})));
 await React.act(()=>{for(const message of a11yReference.messages)a11yReceive(message);});
 const app=document.getElementById('app'),leaf=text=>[...app.querySelectorAll('*')].find(element=>element.children.length===0&&element.textContent===text);
 for(const expected of a11yReference.semantics){
  if(expected.role==='heading'){const element=leaf(expected.name);assert.equal(element?.tagName,'H'+expected.level,expected.name);continue;}
  if(expected.role==='text'){const element=leaf(expected.name);assert.ok(element,expected.name);assert.equal(element.closest('h1,h2,h3,h4,h5,h6,button,[role="button"],[role="heading"]'),null,expected.name);continue;}
  if(expected.role==='textbox'){const element=app.querySelector(`[aria-label="${expected.name}"]`);assert.equal(element?.tagName,expected.multiline?'TEXTAREA':'INPUT',expected.name);assert.equal(element.value,expected.value,expected.name);continue;}
  if(expected.role==='button'){const element=[...app.querySelectorAll('[role="button"],button')].find(item=>item.textContent===expected.name);assert.ok(element,expected.name);assert.equal(element.getAttribute('aria-disabled')==='true'||element.disabled===true,!expected.enabled,expected.name);continue;}
  assert.fail('unknown role '+expected.role);
 }
 for(const expected of a11yReference.typography){const style=leaf(expected.text).getAttribute('style')??'',size=Number(/font-size: ([\d.]+)px/.exec(style)?.[1]);assert.ok(Math.abs(size-expected.fontSize)<0.01,`${expected.text} font size ${size}`);assert.equal(/font-weight: (bold|700)/.test(style),expected.bold,`${expected.text} weight`);}
 assert.deepEqual(a11yErrors,[]);await React.act(()=>a11yRoot.unmount());
}finally{dom.window.close();}
