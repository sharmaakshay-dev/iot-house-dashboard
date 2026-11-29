// Set this to your deployed backend URL, without a trailing slash.
const API_BASE_URL = "https://iot-house-dashboard.onrender.com";
const STORAGE_KEY = "iot-house-dashboard-blocks-v2";
let blocks = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
let editingId = null;
let toastTimer;

const $ = id => document.getElementById(id);
const typeHints = {
  toggle: "Publishes the ON value when switched on and OFF value when switched off.",
  button: "Publishes the ON / press value each time the button is pressed.",
  slider: "Publishes a numeric value within the selected minimum and maximum.",
  gauge: "Reads the latest numeric value from the feed and displays it as a gauge.",
  indicator: "Reads the latest feed value and shows its status.",
  value: "Displays the latest value received from the feed.",
  chart: "Displays recent numeric values from the feed as a simple line chart."
};
function toast(msg){const el=$("toast");el.textContent=msg;el.classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove("show"),3000)}
function apiReady(){return API_BASE_URL && !API_BASE_URL.includes("YOUR-CLOUD-RUN-URL")}
function save(){localStorage.setItem(STORAGE_KEY,JSON.stringify(blocks))}
function openModal(block=null){
  editingId=block?.id||null;
  $("modalTitle").textContent=block?"Edit block":"Add a block";
  $("blockType").value=block?.type||"toggle";
  $("blockTitle").value=block?.title||"";
  $("feedKey").value=block?.feed||"";
  $("minValue").value=block?.min??0;
  $("maxValue").value=block?.max??100;
  $("onValue").value=block?.onValue??"ON";
  $("offValue").value=block?.offValue??"OFF";
  updateFormFields();$("modalBackdrop").hidden=false;
}
function closeModal(){$("modalBackdrop").hidden=true}
function updateFormFields(){
  const type=$("blockType").value;
  $("typeHint").textContent=typeHints[type];
  $("rangeFields").style.display=["slider","gauge","chart"].includes(type)?"grid":"none";
  $("buttonFields").style.display=["toggle","button"].includes(type)?"grid":"none";
}
$("blockType").addEventListener("change",updateFormFields);
$("addBlockBtn").onclick=()=>openModal();$("emptyAdd").onclick=()=>openModal();
$("closeModal").onclick=closeModal;$("cancelModal").onclick=closeModal;
$("modalBackdrop").addEventListener("click",e=>{if(e.target===$("modalBackdrop"))closeModal()});

$("blockForm").addEventListener("submit",e=>{
  e.preventDefault();
  const block={
    id:editingId||("b"+Date.now()),
    type:$("blockType").value,
    title:$("blockTitle").value.trim(),
    feed:$("feedKey").value.trim(),
    min:Number($("minValue").value),
    max:Number($("maxValue").value),
    onValue:$("onValue").value,
    offValue:$("offValue").value
  };
  if(!block.title||!block.feed)return;
  if(block.max<=block.min && ["slider","gauge","chart"].includes(block.type)){toast("Maximum must be greater than minimum.");return}
  if(editingId)blocks=blocks.map(b=>b.id===editingId?block:b);else blocks.push(block);
  save();closeModal();render();toast(editingId?"Block updated":"Block added");
});

async function request(path,options={}){
  if(!apiReady())throw new Error("Add your deployed backend URL in script.js.");
  const response=await fetch(API_BASE_URL+path,options);
  if(!response.ok){let msg=await response.text();throw new Error(msg||`HTTP ${response.status}`)}
  return response.json();
}
async function publish(feed,value){
  return request(`/feeds/${encodeURIComponent(feed)}/data`,{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({value:String(value)})
  });
}
async function latest(feed){
  const rows=await request(`/feeds/${encodeURIComponent(feed)}/data?limit=30`);
  return Array.isArray(rows)?rows[rows.length-1]:rows;
}
async function history(feed,limit=30){
  return request(`/feeds/${encodeURIComponent(feed)}/data?limit=${limit}`);
}
function safeText(el,text){el.textContent=text??"—"}
function widgetBase(b){
  const el=document.createElement("article");el.className="widget";el.dataset.id=b.id;
  const head=document.createElement("div");head.className="widget-head";
  const title=document.createElement("h3");title.className="widget-title";title.textContent=b.title;
  const tag=document.createElement("span");tag.className="feed-tag";tag.textContent=b.feed;
  const actions=document.createElement("div");actions.className="widget-actions";
  const edit=document.createElement("button");edit.className="icon-btn";edit.title="Edit block";edit.textContent="✎";edit.onclick=()=>openModal(b);
  const del=document.createElement("button");del.className="icon-btn";del.title="Remove block";del.textContent="×";del.onclick=()=>{blocks=blocks.filter(x=>x.id!==b.id);save();render();toast("Block removed")};
  actions.append(edit,del);head.append(title,tag,actions);el.append(head);
  const body=document.createElement("div");body.className="widget-body";el.append(body);
  const foot=document.createElement("div");foot.className="widget-foot";foot.innerHTML="<span>ADAFRUIT IO FEED</span><span class='status'>Ready</span>";el.append(foot);
  return {el,body,status:foot.querySelector(".status")};
}
function setStatus(w,msg,ok=true){w.status.textContent=msg;w.status.className=ok?"status ok":"status"}
function makeToggle(b,w){
  const line=document.createElement("div");line.className="toggle-line";
  const left=document.createElement("div");const state=document.createElement("strong");state.className="state-label";state.textContent="Ready";
  const sub=document.createElement("div");sub.className="subtext";sub.textContent="Tap to publish a command";left.append(state,sub);
  const btn=document.createElement("button");btn.className="switch";btn.innerHTML="<span></span>";btn.setAttribute("aria-label","Toggle "+b.title);
  let on=false;
  btn.onclick=async()=>{btn.disabled=true;try{await publish(b.feed,on?b.offValue:b.onValue);on=!on;btn.classList.toggle("on",on);state.textContent=on?"ON":"OFF";setStatus(w,"Command sent")}catch(e){setStatus(w,e.message,false);toast(e.message)}finally{btn.disabled=false}};
  line.append(left,btn);w.body.append(line);
}
function makeButton(b,w){
  const btn=document.createElement("button");btn.className="action-btn";btn.textContent="↗  "+b.onValue+" · Press to send";
  btn.onclick=async()=>{btn.disabled=true;try{await publish(b.feed,b.onValue);setStatus(w,"Value published");toast(`${b.title}: ${b.onValue}`)}catch(e){setStatus(w,e.message,false);toast(e.message)}finally{btn.disabled=false}};
  w.body.append(btn);
}
function makeSlider(b,w){
  const value=document.createElement("strong");value.className="state-label";value.textContent=b.min;
  const range=document.createElement("input");range.type="range";range.className="range";range.min=b.min;range.max=b.max;range.value=b.min;range.step="1";
  const meta=document.createElement("div");meta.className="range-meta";meta.innerHTML=`<span>${b.min}</span><span>${b.max}</span>`;
  let timer;
  range.oninput=()=>{value.textContent=range.value;clearTimeout(timer);timer=setTimeout(async()=>{try{await publish(b.feed,range.value);setStatus(w,"Value published")}catch(e){setStatus(w,e.message,false)}},350)};
  w.body.append(value,range,meta);
}
function makeValue(b,w,type){
  const val=document.createElement("div");val.className="big-value";val.textContent="—";
  if(type==="gauge"){const track=document.createElement("div");track.className="gauge-track";const fill=document.createElement("div");fill.className="gauge-fill";track.append(fill);w.body.append(val,track);return {val,fill}}
  if(type==="indicator"){const line=document.createElement("div");line.className="indicator";const dot=document.createElement("i");dot.className="indicator-dot";const text=document.createElement("strong");text.className="state-label";text.textContent="Waiting for data";line.append(dot,text);w.body.append(line);return {val:text,dot}}
  w.body.append(val);return {val};
}
function makeChart(b,w){
  const canvas=document.createElement("canvas");canvas.className="chart";canvas.width=520;canvas.height=130;w.body.append(canvas);
  const ctx=canvas.getContext("2d");
  return async()=>{const rows=await history(b.feed,30);const nums=rows.map(x=>Number(x.value)).filter(Number.isFinite);ctx.clearRect(0,0,canvas.width,canvas.height);if(nums.length<2){ctx.fillStyle="#98a3b2";ctx.font="12px sans-serif";ctx.fillText("Waiting for numeric feed history",10,60);return}
    const min=Math.min(...nums),max=Math.max(...nums),span=(max-min)||1;ctx.beginPath();nums.forEach((n,i)=>{const x=8+i*(canvas.width-16)/(nums.length-1);const y=canvas.height-12-((n-min)/span)*(canvas.height-24);if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y)});ctx.strokeStyle="#5878f5";ctx.lineWidth=3;ctx.stroke();};
}
async function refreshReadWidget(b,w,parts){
  try{
    const row=await latest(b.feed);const value=row?.value??"—";setStatus(w,"Updated");
    if(b.type==="gauge"){const n=Number(value);parts.val.textContent=Number.isFinite(n)?`${n}`:"—";const pct=Math.max(0,Math.min(100,(n-b.min)/(b.max-b.min)*100));parts.fill.style.width=pct+"%"}
    else if(b.type==="indicator"){parts.val.textContent=String(value);const active=!["0","off","false",""].includes(String(value).toLowerCase());parts.dot.classList.toggle("active",active)}
    else parts.val.textContent=String(value);
  }catch(e){setStatus(w,"Could not read feed",false);if(parts.val)parts.val.textContent="—"}
}
function render(){
  const root=$("blocks");root.innerHTML="";$("blockCount").textContent=`${blocks.length} BLOCK${blocks.length===1?"":"S"}`;
  if(!blocks.length){const empty=document.createElement("div");empty.className="empty";empty.innerHTML='<div class="empty-icon">▦</div><h3>Your dashboard is empty</h3><p>Add a toggle, button, slider, gauge, indicator, value or chart.</p><button class="primary" id="emptyAdd">＋ Add your first block</button>';root.append(empty);$("emptyAdd").onclick=()=>openModal();return}
  blocks.forEach(b=>{
    const w=widgetBase(b);root.append(w.el);
    if(b.type==="toggle")makeToggle(b,w);
    else if(b.type==="button")makeButton(b,w);
    else if(b.type==="slider")makeSlider(b,w);
    else if(b.type==="chart"){const refresh=makeChart(b,w);refresh().catch(()=>setStatus(w,"Could not read feed",false));setInterval(()=>refresh().catch(()=>{}),15000)}
    else {const parts=makeValue(b,w,b.type);refreshReadWidget(b,w,parts);setInterval(()=>refreshReadWidget(b,w,parts),10000)}
  });
}
render();
