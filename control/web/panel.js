"use strict";
const $=id=>document.getElementById(id);
let secret="",current=null,edits={};
let loadedDevice=null,requestId=0,saving=false;
const selectedDevice=()=>$("device").value.trim()||"car-1";
const dirty=()=>Object.keys(edits).length>0;
const pretty={clock:"Clock & date",media:"Music player",map:"Map & GPS",
  vehicleArt:"Vehicle illustration",gauges:"Speed & RPM",metrics:"OBD quick tiles",
  home:"Home",navigation:"Navigation",vehicle:"Vehicle",diagnostics:"Diagnostics",settings:"Settings"};
function node(tag,cls,text){
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!==undefined)el.textContent=String(text);
  return el;
}
function input(kind,val,onChange){
  const x=document.createElement("input");
  x.type=kind;
  if(kind==="checkbox")x.checked=!!val;else x.value=String(val);
  x.addEventListener(kind==="checkbox"?"change":"input",()=>onChange(kind==="checkbox"?x.checked:kind==="number"?Number(x.value):x.value));
  return x;
}
function change(path,value){
  edits[path]=value;
  $("pendingEdits").textContent=Object.keys(edits).length+" unsaved field change(s)";
}
async function call(path,payload){
  const options={headers:{"Authorization":"Bearer "+secret,"Accept":"application/json"}};
  if(payload!==undefined){options.method="POST";options.headers["Content-Type"]="application/json";options.body=JSON.stringify(payload);}
  const response=await fetch(path,options);
  const result=await response.json();
  if(!response.ok)throw new Error(result.error || "HTTP "+response.status);
  return result;
}
function renderModules(){
  const container=$("moduleCards");container.replaceChildren();
  const captions={clock:"Time/date header",media:"Local music & playlists",map:"GNSS and offline tiles",
    vehicleArt:"Ford-themed artwork",gauges:"Read-only speed and engine RPM",metrics:"Coolant, voltage, fuel and load"};
  for(const [id,cfg] of Object.entries(current.home)){
    const card=node("div","panel module");
    const head=node("div","module-top");
    head.append(node("h3",null,pretty[id]),input("checkbox",cfg.visible,v=>change("home."+id+".visible",v)));
    card.append(head,node("p",null,captions[id]));
    const controls=node("div","module-bottom");
    controls.append(node("label",null,"Display order"),input("number",cfg.order,v=>change("home."+id+".order",v)));
    card.append(controls);container.append(card);
  }
}
function renderPrefs(){
  const prefs=$("preferences");prefs.replaceChildren();
  for(const [path,title,val,type,options] of [
    ["theme","Appearance",current.theme,"select",["night","day"]],
    ["units","Vehicle units",current.units,"select",["us","metric"]],
    ["labels.vehicle","Vehicle card heading",current.labels.vehicle,"text"],
    ["labels.dashboard","Dashboard brand",current.labels.dashboard,"text"],
    ["telemetry.pollSeconds","Telemetry refresh (seconds)",current.telemetry.pollSeconds,"number"]
  ]){
    const row=node("label","setting");
    row.append(node("strong",null,title));
    let control;
    if(type==="select"){
      control=node("select");
      for(const option of options){const item=node("option",null,option);item.value=option;item.selected=option===val;control.append(item);}
      control.addEventListener("change",()=>change(path,control.value));
    }else control=input(type,val,value=>change(path,value));
    row.append(control);prefs.append(row);
  }
  const nav=$("navPreferences");nav.replaceChildren();
  for(const [key,val] of Object.entries(current.nav)){
    const row=node("label","nav-setting");
    const cb=input("checkbox",val,v=>change("nav."+key,v));
    if(["home","settings"].includes(key)){cb.disabled=true;}
    row.append(cb,node("span",null,pretty[key]||key));
    nav.append(row);
  }
}
async function refresh(discard=false){
  if(saving)return;
  if(dirty()&&!discard){
    $("pendingEdits").textContent="Save or discard your edits before refreshing.";
    return;
  }
  const device=selectedDevice(),id=++requestId;
  const before=JSON.stringify(edits);
  const qs="?device="+encodeURIComponent(device);
  const [conf,queue]=await Promise.all([call("/api/config"+qs),call("/api/pending"+qs)]);
  // Ignore out-of-order replies and preserve edits made while loading.
  if(id!==requestId||device!==selectedDevice()||JSON.stringify(edits)!==before)return;
  loadedDevice=device;
  current=conf;edits={};
  $("configRevision").textContent="v"+conf.revision;
  $("pendingEdits").textContent="No unsaved changes";
  $("pendingCount").textContent=String(queue.items.length);
  renderModules();renderPrefs();
  const box=$("queueDetails");box.replaceChildren();
  if(!queue.items.length){box.append(node("div",null,"No pending changes. The car is up to date as far as acknowledgments are known."));return;}
  for(const item of queue.items){
    const row=node("div","queue-item");
    row.append(node("span",null,"Revision "+item.revision),node("span",null,item.fragments?item.queued+"/"+item.fragments+" radio frames queued":"Settings queued for Tailscale sync"),
      node("span",null,item.acked?"ACKNOWLEDGED":"Awaiting car acknowledgment"));
    box.append(row);
  }
}
async function save(){
  if(saving||!current||!dirty())return;
  if(selectedDevice()!==loadedDevice){
    $("pendingEdits").textContent="Select "+loadedDevice+" to save these edits.";
    return;
  }
  ++requestId;
  saving=true;
  const submitted={...edits};
  try{
    const result=await call("/api/change",{device:loadedDevice,baseRevision:current.revision,changes:submitted});
    current.revision=result.revision;
    $("configRevision").textContent="v"+result.revision;
    for(const [key,value] of Object.entries(submitted)){
      if(edits[key]===value)delete edits[key];
    }
    $("pendingEdits").textContent=dirty()?"New edits still unsaved":"Revision "+result.revision+" saved";
  }catch(error){
    $("pendingEdits").textContent="Error: "+error.message;
    return;
  }finally{saving=false;}
  if(!dirty())await refresh().catch(err=>$("pendingEdits").textContent="Saved. Refresh failed: "+err.message);
}
$("connect").addEventListener("click",async()=>{
  secret=$("adminToken").value.trim();
  if(!secret)return;
  try{await refresh();$("loginArea").hidden=true;$("editor").hidden=false;$("adminToken").value="";document.dispatchEvent(new Event("panel-connected"));}
  catch(error){$("authMessage").textContent=error.message;secret="";}
});
$("save").addEventListener("click",save);
$("refresh").addEventListener("click",()=>refresh().catch(err=>$("pendingEdits").textContent=err.message));
$("reset").addEventListener("click",()=>refresh(true).catch(err=>$("pendingEdits").textContent=err.message));
$("device").addEventListener("change",()=>{
  if(dirty()||saving){
    $("device").value=loadedDevice;
    $("pendingEdits").textContent="Save or discard edits before switching devices.";
    return;
  }
  document.dispatchEvent(new Event("panel-device"));
  return refresh().catch(err=>$("pendingEdits").textContent=err.message);});

let coverageCursor=0,coverageCount=0;
$('loadCoverage').onclick=async()=>{
  try{
    const result=await call('/api/coverage?after='+coverageCursor);
    for(const point of result.items){
      if(!point.eligible)continue;
      const cellSize=.001; // Display cells (~111 m latitude); not a claimed RF radius.
      const cell=document.createElementNS('http://www.w3.org/2000/svg','rect');
      cell.setAttribute('x',Math.floor(point.lon/cellSize)*cellSize);cell.setAttribute('y',Math.floor(-point.lat/cellSize)*cellSize);
      cell.setAttribute('width',cellSize);cell.setAttribute('height',cellSize);cell.setAttribute('fill','#58e8be');cell.setAttribute('opacity','.15');
      $('coverageMap').append(cell);
      const dot=document.createElementNS('http://www.w3.org/2000/svg','circle');
      dot.setAttribute('cx',point.lon);dot.setAttribute('cy',-point.lat);dot.setAttribute('r','.3');dot.setAttribute('fill','#58e8be');
      const title=document.createElementNS('http://www.w3.org/2000/svg','title');title.textContent=point.gateway+' · '+new Date(point.received*1000).toLocaleString()+' · RSSI '+point.rssi+' · SNR '+point.snr;dot.append(title);$('coverageMap').append(dot);coverageCount++;
    }
    coverageCursor=result.next;
    const dots=[...$('coverageMap').querySelectorAll('circle')];
    if(dots.length){let x=Infinity,y=Infinity,maxX=-Infinity,maxY=-Infinity;for(const dot of dots){const a=Number(dot.getAttribute('cx')),b=Number(dot.getAttribute('cy'));x=Math.min(x,a);y=Math.min(y,b);maxX=Math.max(maxX,a);maxY=Math.max(maxY,b);}const w=Math.max(.01,maxX-x),h=Math.max(.01,maxY-y);$('coverageMap').setAttribute('viewBox',[x-w*.1,y-h*.1,w*1.2,h*1.2].join(' '));for(const dot of dots)dot.setAttribute('r',Math.max(w,h)/150);}
    $('coverageStatus').textContent=coverageCount+' eligible receptions loaded'+(result.hasMore?' · more available':'')+'\n'+JSON.stringify(result.totals,null,2)+'\n'+result.meaning;
  }catch(error){$('coverageStatus').textContent=error.message;}
};

$('loadCameraCatalog').onclick=async()=>{try{const data=await call('/api/dashcam');$('cameraCatalog').textContent=JSON.stringify(data,null,2);}catch(error){$('cameraCatalog').textContent=error.message;}};

$('loadGpsRelay').onclick=async()=>{try{$('relayedGps').textContent=JSON.stringify(await call('/api/gps-relay'),null,2);}catch(error){$('relayedGps').textContent=error.message;}};
