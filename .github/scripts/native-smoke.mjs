import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {createReactNativeA2UIComponent,NativeComponentRegistry,APP_MIXER_CATALOG} from '../../packages/native/dist/index.js';
if(!process.env.REACT_SMOKE_DEPS)throw Error('REACT_SMOKE_DEPS is required');
const require=createRequire(resolve(process.env.REACT_SMOKE_DEPS,'package.json'));
const {JSDOM}=require('jsdom');const dom=new JSDOM('<!doctype html><div id="app"></div>',{url:'http://localhost/'});
globalThis.window=dom.window;globalThis.document=dom.window.document;
Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const React=require('react');const {createRoot}=require('react-dom/client');
const View=({children,style})=>React.createElement('div',{style},children);
const Text=({children,accessibilityRole,accessible,style,testID,'aria-level':level})=>React.createElement('span',{'data-role':accessibilityRole,'data-accessible':accessible,'data-level':level,'data-testid':testID,style},children);
let change;const TextInput=props=>{change=props.onChangeText;return React.createElement('input',{value:props.value,readOnly:true});};
const Pressable=({children,onPress,disabled,style,testID})=>React.createElement('button',{onClick:onPress,disabled,'data-testid':testID,style},children);
const Component=createReactNativeA2UIComponent(React,{View,Text,TextInput,Pressable,Platform:{OS:'android'}});const root=createRoot(document.getElementById('app'));
let receive,unsubscribed=0;const errors=[],actions=[];
const subscribe=callback=>{receive=callback;return ()=>{unsubscribed++;};};
try{
 await React.act(()=>root.render(React.createElement(React.StrictMode,null,React.createElement(Component,{subscribe,onError:error=>errors.push(error)}))));
 await React.act(()=>{
  receive({version:'v0.9.1',createSurface:{surfaceId:'main',catalogId:APP_MIXER_CATALOG}});
  receive({version:'v0.9.1',updateDataModel:{surfaceId:'main',value:{name:'Native hello'}}});
  receive({version:'v0.9.1',updateComponents:{surfaceId:'main',components:[{id:'root',component:'Column',children:['title','field','button']},{id:'title',component:'Text',text:{path:'/name'},variant:'h1'},{id:'field',component:'TextField',label:'Name',value:{path:'/name'}},{id:'button',component:'Button',child:'label',action:{event:{name:'save',context:{name:{path:'/name'}}}}},{id:'label',component:'Text',text:'Save'}]}});
 });
 assert.equal(document.querySelector('span').textContent,'Native hello');assert.equal(document.querySelector('span').dataset.role,'header');
 assert.equal(document.querySelector('span').style.fontSize,'32px');assert.equal(document.querySelector('span').style.fontWeight,'bold');
 assert.equal(document.querySelector('button').disabled,true);
 assert.equal(document.querySelector('span').dataset.testid,'title');assert.equal(document.querySelector('button').dataset.testid,'button','components expose their ID as testID');
 await React.act(()=>root.render(React.createElement(React.StrictMode,null,React.createElement(Component,{subscribe,onError:error=>errors.push(error),onAction:event=>actions.push(event)}))));
 await React.act(()=>change('Updated'));assert.equal(document.querySelector('span').textContent,'Updated');
 await React.act(()=>document.querySelector('button').click());assert.equal(actions[0].action.name,'save');assert.deepEqual(actions[0].action.context,{name:'Updated'});const stale=change;
 await React.act(()=>receive({version:'v0.9.1',updateComponents:{surfaceId:'main',components:[{id:'field',component:'TextField',label:'Name',value:{path:'/other'}}]}}));
 await React.act(()=>stale('stale'));assert.equal(errors.length,1);assert.equal(document.querySelector('span').textContent,'Updated');
 await React.act(()=>receive({version:'v0.9.1',updateComponents:{surfaceId:'main',components:[{id:'root',component:'Button'}]}}));
 assert.equal(errors.length,2);assert.equal(document.querySelector('span').textContent,'Updated');
 const oldReceive=receive;let newReceive;
 const newSubscribe=callback=>{newReceive=callback;return ()=>{unsubscribed++;};};
 await React.act(()=>root.render(React.createElement(React.StrictMode,null,React.createElement(Component,{subscribe:newSubscribe,onError:error=>errors.push(error),onAction:event=>actions.push(event)}))));
 assert.equal(unsubscribed,2);assert.equal(document.querySelector('span'),null);oldReceive({version:'invalid'});stale('late');assert.equal(errors.length,2);
 await React.act(()=>{newReceive({version:'v0.9.1',createSurface:{surfaceId:'new',catalogId:APP_MIXER_CATALOG}});newReceive({version:'v0.9.1',updateComponents:{surfaceId:'new',components:[{id:'root',component:'Text',text:'New source'}]}});});
 assert.equal(document.querySelector('span').textContent,'New source');
 await React.act(()=>newReceive({version:'v0.9.1',updateComponents:{surfaceId:'new',components:[
  {id:'root',component:'Column',children:['one','two','three','four','five','caption','body','default']},
  ...['h1','h2','h3','h4','h5','caption','body'].map((variant,i)=>({id:['one','two','three','four','five','caption','body'][i],component:'Text',text:variant,variant})),
  {id:'default',component:'Text',text:'default'}
 ]}}));
 const variants=[...document.querySelectorAll('span')];
 assert.deepEqual(variants.map(node=>node.style.fontSize),['32px','24px','18.72px','16px','13.28px','13.33px','16px','16px']);
 assert.deepEqual(variants.map(node=>node.dataset.role??''),['header','header','header','header','header','','','']);
 assert.deepEqual(variants.map(node=>node.dataset.level??''),['','','','','','','','']);
 assert.deepEqual(variants.map(node=>node.dataset.accessible??''),['true','true','true','true','true','','','']);
 await React.act(()=>newReceive({version:'v0.9.1',updateComponents:{surfaceId:'new',components:[{id:'root',component:'Row',children:['direct','column']},{id:'direct',component:'Text',text:'A long row label',variant:'h2'},{id:'column',component:'Column',children:['nestedText']},{id:'nestedText',component:'Text',text:'Column text'}]}}));
 // In a row, the child with less to give besides its longest word shrinks less, but it does shrink, and no minimum holds it.
 const shrinksLess=style=>assert.ok(Number(style.flexShrink)>0&&Number(style.flexShrink)<1&&style.minWidth===''&&style.maxWidth==='',style.cssText);
 const [rowLabel,columnText]=document.querySelectorAll('span');assert.equal(rowLabel.style.flexShrink,'1');assert.equal(rowLabel.style.fontSize,'24px');assert.equal(rowLabel.dataset.role,'header');assert.equal(columnText.style.flexShrink,'');shrinksLess(columnText.parentElement.style);
 await React.act(()=>newReceive({version:'v0.9.1',updateComponents:{surfaceId:'new',components:[{id:'root',component:'Row',children:['card']},{id:'card',component:'Card',child:'cardText'},{id:'cardText',component:'Text',text:'Card text'}]}}));
 const cardText=[...document.querySelectorAll('span')].find(node=>node.textContent==='Card text');assert.equal(cardText.parentElement.style.flexShrink,'1');assert.equal(cardText.parentElement.style.minWidth,'');
 await React.act(()=>newReceive({version:'v0.9.1',updateComponents:{surfaceId:'new',components:[{id:'root',component:'Row',children:['field','rowButton']},{id:'field',component:'TextField',label:'Row field',value:{path:'/row'}},{id:'rowButton',component:'Button',child:'rowLabel',action:{event:{name:'row'}}},{id:'rowLabel',component:'Text',text:'A long button label'}]}}));
 const rowInput=document.querySelector('input'),rowButton=document.querySelector('button');shrinksLess(rowInput.parentElement.style);assert.equal(rowInput.parentElement.style.flexGrow,'1');assert.equal(rowButton.style.flexShrink,'1');assert.equal(rowButton.style.minWidth,'');

 await React.act(()=>newReceive({version:'v0.9.1',updateComponents:{surfaceId:'new',components:[{id:'root',component:'Button',child:'nested',action:{event:{name:'save'}}},{id:'nested',component:'Column',children:['nestedHeading']},{id:'nestedHeading',component:'Text',text:'Button heading',variant:'h2'}]}}));
 assert.equal(document.querySelector('button span').dataset.accessible,undefined);assert.equal(document.querySelector('button span').dataset.role,undefined);assert.equal(document.querySelector('button span').style.fontSize,'24px');assert.equal(document.querySelector('button').textContent,'Button heading');
 await React.act(()=>root.unmount());assert.equal(unsubscribed,3);newReceive({version:'invalid'});assert.equal(errors.length,2);
 const root2=createRoot(document.getElementById('app'));let next;const failures=[];
 const broken=()=>()=>{throw Error('cleanup failed');},replacement=callback=>{next=callback;};
 await React.act(()=>root2.render(React.createElement(Component,{subscribe:broken,onError:error=>failures.push(error.message)})));
 await React.act(()=>root2.render(React.createElement(Component,{subscribe:replacement,onError:error=>failures.push(error.message)})));
 assert.deepEqual(failures,['cleanup failed']);
 await React.act(()=>{next({version:'v0.9.1',createSurface:{surfaceId:'after',catalogId:APP_MIXER_CATALOG}});next({version:'v0.9.1',updateComponents:{surfaceId:'after',components:[{id:'root',component:'Text',text:'Connected'}]}});});
 assert.match(document.getElementById('app').textContent,/Connected/);await React.act(()=>root2.unmount());
 const extensions=new NativeComponentRegistry();
 extensions.register('chart',({label})=>React.createElement(Text,null,label),component=>typeof component.label==='string');
 const ExtensionComponent=createReactNativeA2UIComponent(React,{View,Text,TextInput,Pressable},extensions);
 const root3=createRoot(document.getElementById('app'));let extensionReceive;const extensionErrors=[];
 await React.act(()=>root3.render(React.createElement(ExtensionComponent,{subscribe:callback=>{extensionReceive=callback;},onError:error=>extensionErrors.push(error)})));
 await React.act(()=>{extensionReceive({version:'v0.9.1',createSurface:{surfaceId:'ext',catalogId:APP_MIXER_CATALOG}});extensionReceive({version:'v0.9.1',updateComponents:{surfaceId:'ext',components:[{id:'root',component:'chart',label:'Extension chart'}]}});});
 assert.match(document.getElementById('app').textContent,/Extension chart/);
 await React.act(()=>extensionReceive({version:'v0.9.1',updateComponents:{surfaceId:'ext',components:[{id:'root',component:'chart',label:42}]}}));
 assert.equal(extensionErrors.length,1);assert.match(document.getElementById('app').textContent,/Extension chart/);
 await React.act(()=>root3.unmount());
 // On iOS a field gets a value only when something other than typing has changed its text (packages/native/test/field.test.mjs). Here with React's own hooks.
 const fields=[],given=()=>fields.map(({value,defaultValue})=>value===undefined?`given ${defaultValue}`:`value ${value}`).filter((text,at,all)=>text!==all[at-1]);
 const IosComponent=createReactNativeA2UIComponent(React,{View,Text,TextInput:props=>{fields.push(props);return null;},Pressable,Platform:{OS:'ios'}});
 const root4=createRoot(document.getElementById('app'));let iosReceive;const iosErrors=[];
 await React.act(()=>root4.render(React.createElement(React.StrictMode,null,React.createElement(IosComponent,{subscribe:callback=>{iosReceive=callback;},onError:error=>iosErrors.push(error)}))));
 await React.act(()=>{iosReceive({version:'v0.9.1',createSurface:{surfaceId:'ios',catalogId:APP_MIXER_CATALOG}});iosReceive({version:'v0.9.1',updateDataModel:{surfaceId:'ios',value:{code:'A'}}});iosReceive({version:'v0.9.1',updateComponents:{surfaceId:'ios',components:[{id:'root',component:'Column',children:['code','echo']},{id:'code',component:'TextField',label:'Code',value:{path:'/code'}},{id:'echo',component:'Text',text:{path:'/code'}}]}});});
 for(const typed of ['A1','A12','A123'])await React.act(()=>fields.at(-1).onChangeText(typed));
 assert.match(document.getElementById('app').textContent,/A123/);assert.deepEqual(given(),['given A']);
 await React.act(()=>new Promise(resolve=>setTimeout(resolve,1100)));assert.deepEqual(given(),['given A','given A123']);
 await React.act(()=>iosReceive({version:'v0.9.1',updateDataModel:{surfaceId:'ios',path:'/code',value:'B'}}));assert.deepEqual(given(),['given A','given A123','value B','given B']);
 assert.deepEqual(iosErrors,[]);await React.act(()=>root4.unmount());
}finally{dom.window.close();}
