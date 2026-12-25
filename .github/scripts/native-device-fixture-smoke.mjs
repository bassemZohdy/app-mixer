import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import * as adapter from '../../packages/native/dist/index.js';
if(!process.env.REACT_SMOKE_DEPS)throw Error('REACT_SMOKE_DEPS is required');
const require=createRequire(resolve(process.env.REACT_SMOKE_DEPS,'package.json'));
const {JSDOM}=require('jsdom'),dom=new JSDOM('<!doctype html><div id="app"></div>',{url:'http://localhost/',pretendToBeVisual:true});
globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.HTMLElement=dom.window.HTMLElement;
globalThis.Node=dom.window.Node;globalThis.ShadowRoot=dom.window.ShadowRoot;globalThis.getComputedStyle=dom.window.getComputedStyle;
Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const React=require('react'),{createRoot}=require('react-dom/client'),native=require('react-native-web');
const reference=JSON.parse(await readFile('adapters/flutter/test/fixtures/dimensions.json','utf8')),signedPlan=JSON.parse(await readFile('packages/native/device-test/signed-plan.json','utf8'));
const load=async(file,modules)=>{
  const {code}=require('esbuild').transformSync(await readFile(`packages/native/device-test/${file}`,'utf8'),{loader:'jsx',format:'cjs'}),module={exports:{}};
  new Function('require','module','exports',code)(name=>name in modules?modules[name]:require(name),module,module.exports);return module.exports;
};
const modules={react:React,'react-native':native,'./app-mixer':adapter,'./signed-plan.json':signedPlan,'./dimensions.json':reference};
const Checks=await load('Checks.js',{...modules,'./layout-parity':await load('layout-parity.js',{})}),App=await load('App.js',{...modules,'./Checks':Checks});
const root=createRoot(document.getElementById('app'));
const button=name=>[...document.querySelectorAll('[role="button"]')].find(node=>node.textContent===name);
const text=value=>[...document.querySelectorAll('*')].some(node=>node.children.length===0&&node.textContent===value);
const click=async name=>{const found=button(name);assert.ok(found,`Missing button: ${name}`);await React.act(()=>found.click());};
try{
 await React.act(()=>root.render(React.createElement(App.default)));
 assert.equal(document.querySelector('[aria-label="Name"]').value,'Ada');
 await click('Update data');assert.equal(document.querySelector('[aria-label="Name"]').value,'Lin');
 await click('Reject invalid');assert.ok(text('Rejected safely'));assert.ok(text('Device heading'));
 const input=document.querySelector('[aria-label="Name"]');
 await React.act(()=>{Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(input,'Grace');input.dispatchEvent(new window.Event('input',{bubbles:true}));});
 assert.equal(document.querySelector('[aria-label="Name copy"]').value,'Grace');await click('Save');assert.ok(text('Saved Grace'));
 await click('Advance surface');assert.ok(text('Secondary Ada'));
 await click('Advance surface');assert.ok(!text('Secondary Ada'));
 await click('Advance surface');assert.ok(text('Secondary Grace'));
 await click('Check narrow layout');
 for(const label of ['A long nested column label needs to wrap','A long nested card label needs to wrap','A long nested row label needs to wrap'])assert.ok(text(label),`Missing layout label: ${label}`);
 await click('Check surface identity');assert.ok(text('Mount 1'));
 await click('Replace test surface');assert.ok(text('Mount 2'));assert.ok(!text('Mount 1'));
 await click('Check multiline input');const note=document.querySelector('textarea[aria-label="Notes"]');assert.ok(note,'Missing accessible multiline field');
 await React.act(()=>{Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set.call(note,'First\nSecond');note.dispatchEvent(new window.Event('input',{bubbles:true}));});
 await click('Save note');assert.ok(text('Saved multiline note'));
 await click('Check repeated fields');let repeated=[...document.querySelectorAll('input[aria-label="Repeated"]')];assert.equal(repeated.length,2);assert.deepEqual(repeated.map(field=>field.value),['Ada','Ada']);
 await React.act(()=>{Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(repeated[0],'Grace');repeated[0].dispatchEvent(new window.Event('input',{bubbles:true}));});assert.deepEqual(repeated.map(field=>field.value),['Grace','Grace']);
 await click('Reorder fields');const reordered=[...document.querySelectorAll('input[aria-label="Repeated"]')];assert.deepEqual(reordered,repeated);await React.act(()=>{Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(reordered[1],'Lin');reordered[1].dispatchEvent(new window.Event('input',{bubbles:true}));});assert.deepEqual(reordered.map(field=>field.value),['Lin','Lin']);
 await click('Check signed extension');await React.act(async()=>{});assert.ok(text('Verified signed extension'));assert.ok(text('Tampered plan rejected'));
 await click('Check incremental layout');await React.act(async()=>{});assert.ok(text('LTR Left'));assert.ok(text('LTR Right'));assert.ok(text('RTL Left'));assert.ok(text('RTL Right'));assert.ok(!text('LTR Middle'));assert.ok(!text('RTL Middle'));
 await click('Resolve missing child');assert.ok(text('LTR Middle'));assert.ok(text('RTL Middle'));
 assert.ok(!text('FAIL renderer'));
 await React.act(()=>root.unmount());
 // The screen behind "More checks". This page has no layout, so every component is said to be where the reference has it, once with one of them moved.
 for(const moved of [5,0]){
  dom.window.HTMLElement.prototype.getBoundingClientRect=function(){
   let host=this;while(host&&host.parentElement?.children.length!==reference.cases.length)host=host.parentElement;if(!host)return {left:0,top:0,width:0,height:0};
   const index=[...host.parentElement.children].indexOf(host),{rects,name}=reference.cases[index],[left,top,width,height]=rects[this.dataset.testid]??[0,0,reference.width,0];
   return {left:7+left+(name==='row in a card'&&this.dataset.testid==='b'?moved:0),top:100*index+top,width,height};
  };
  const checks=createRoot(document.getElementById('app'));await React.act(()=>checks.render(React.createElement(App.default)));await click('More checks');
  const parity=()=>[...document.querySelectorAll('*')].filter(node=>!node.children.length&&node.textContent.includes('layout parity')).map(node=>node.textContent);
  for(let tries=0;tries<50&&!parity().length;tries++)await React.act(()=>new Promise(resolve=>setTimeout(resolve,50)));
  assert.deepEqual(parity(),[`${moved?'FAIL ':''}layout parity: 235 components, ${moved?38:39} of 39 layouts as in the browser, 0 known differences`]);
  if(moved)assert.ok([...document.querySelectorAll('*')].some(node=>node.textContent.startsWith('FAIL row in a card: b is at [')),'The moved component is not named');
  const code=document.querySelector('[aria-label="Code"]');await React.act(()=>{Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(code,'A-17');code.dispatchEvent(new window.Event('input',{bubbles:true}));});
  await click('Send');assert.ok(text('Sent A-17'));assert.equal(document.querySelector('[role="progressbar"]').getAttribute('aria-label'),'Upload');assert.ok(!text('FAIL renderer'));
  await React.act(()=>checks.unmount());
 }
}finally{dom.window.close();}
