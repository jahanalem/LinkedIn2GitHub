// Documentation renderer: Mermaid 12.2.0; official ELK loader 1.0.1; Puppeteer 25.16.0.
// Use an isolated directory containing only these documentation inputs and node_modules.
// argv: input.mmd output.svg renderer-options.json; BROWSER_EXECUTABLE may select local Chrome.
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import puppeteer from 'puppeteer';
const root=path.dirname(fileURLToPath(import.meta.url));
const input=process.argv[2]||'complete-purchase-master.mmd';
const output=process.argv[3]||'complete-purchase-master.svg';
const configPath=process.argv[4]||'render-light.json';
const source=await fs.readFile(path.resolve(root,input),'utf8');
const config=JSON.parse(await fs.readFile(path.resolve(root,configPath),'utf8'));
config.layout='elk';config.elk={mergeEdges:false,nodePlacementStrategy:'NETWORK_SIMPLEX',cycleBreakingStrategy:'GREEDY',forceNodeModelOrder:false,considerModelOrder:'NODES_AND_EDGES',...config.elk};
const types={'.mjs':'text/javascript','.js':'text/javascript','.html':'text/html','.json':'application/json'};
const server=http.createServer(async(req,res)=>{
  try{
    if(req.method!=='GET'){res.writeHead(405).end();return;}
    if(req.url==='/'){res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:white}</style></head><body><div id="canvas"></div></body></html>');return;}
    const file=path.resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
    if(!file.startsWith(path.join(root,'node_modules')+path.sep)){res.writeHead(403).end();return;}
    const bytes=await fs.readFile(file);res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream'}).end(bytes);
  }catch{res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
  browser=await puppeteer.launch({...(process.env.BROWSER_EXECUTABLE?{executablePath:process.env.BROWSER_EXECUTABLE}:{}),headless:true,protocolTimeout:240000});
  const page=await browser.newPage();await page.goto('http://127.0.0.1:'+server.address().port);
  const result=await page.evaluate(async({source,config})=>{
    const {default:mermaid}=await import('/node_modules/mermaid/dist/mermaid.esm.min.mjs');
    const {default:elk}=await import('/node_modules/@mermaid-js/layout-elk/dist/mermaid-layout-elk.esm.min.mjs');
    mermaid.registerLayoutLoaders(elk);mermaid.initialize(config);
    const {svg}=await mermaid.render('purchase_master',source);document.getElementById('canvas').innerHTML=svg;
    const root=document.querySelector('svg');
    // Mermaid emits a nested tspan for each word. Flatten each already-laid-out
    // row to one native SVG text run so print engines preserve inter-word spaces.
    for(const row of root.querySelectorAll('tspan.text-outer-tspan.row'))row.textContent=row.textContent;
    function box(e){const b=e.getBBox();const m=e.getCTM();return{id:e.id,x:m.e+b.x,y:m.f+b.y,width:b.width,height:b.height};}
    const nodes=[...root.querySelectorAll('g.node')].map(box);
    const labels=[...root.querySelectorAll('.edgeLabels > .edgeLabel')].map(e=>({...box(e),text:e.textContent}));
    const clusters=[...root.querySelectorAll('g.cluster')].map(e=>({...box(e.querySelector('rect')),id:e.id}));
    const [x,y,w,h]=root.getAttribute('viewBox').split(/\s+/);
    const bg=document.createElementNS('http://www.w3.org/2000/svg','rect');
    for(const [k,v] of Object.entries({x,y,width:w,height:h,fill:config.themeVariables?.background||'#ffffff','data-document-background':'true'}))bg.setAttribute(k,v);
    root.insertBefore(bg,root.firstChild);
    return {svg:root.outerHTML,viewBox:root.getAttribute('viewBox'),nodes,labels,clusters,foreignObjects:root.querySelectorAll('foreignObject').length};
  },{source,config});
  await fs.writeFile(path.resolve(root,output),result.svg);
  await fs.writeFile(path.resolve(root,output+'.layout.json'),JSON.stringify({...result,svg:undefined},null,2));
  console.log(JSON.stringify({output,viewBox:result.viewBox,nodes:result.nodes.length,foreignObjects:result.foreignObjects}));
}finally{if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));}
