// Public API URL only. Student dashboards are identified by username.
// No Supabase Auth keys are needed in the browser.
const API_BASE_URL = "https://iot-house-dashboard.onrender.com";

const $ = id => document.getElementById(id);
let studentUsername = "", blocks = [], editingId = null, toastTimer;
const typeHints = {
  toggle: "Publishes the ON value when switched on and OFF value when switched off.",
  button: "Publishes the ON / press value each time the button is pressed.",
  slider: "Publishes a numeric value within the selected minimum and maximum.",
  gauge: "Reads the latest numeric value from the feed and displays it as a gauge.",
  indicator: "Reads the latest feed value and shows its status.",
  value: "Displays the latest value received from the feed.",
  chart: "Displays recent numeric values from the feed as a simple line chart."
};
function toast(msg){const el=$("toast");el.textContent=msg;el.classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove("show"),3500)}
function showAuth(message=""){ $("authScreen").hidden=false;$("appShell").hidden=true;$("authMessage").textContent=message; }
function showApp(){ $("authScreen").hidden=true;$("appShell").hidden=false; }
$("authForm").onsubmit=async e=>{
  e.preventDefault();
  const username=$("authUsername").value.trim().toLowerCase();
  $("authSubmit").disabled=true;
  try{
    if(!/^[a-z0-9_-]{3,30}$/.test(username)) throw new Error("Use 3–30 characters: letters, numbers, _ or -.");
    const res=await fetch(API_BASE_URL+"/students",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username})});
    const data=await res.json();
    if(!res.ok) throw new Error(data.detail||"Could not open dashboard.");
    studentUsername=username;
    await startApp();
  }catch(err){$("authMessage").textContent=err.message||"Could not open dashboard."}
  finally{$("authSubmit").disabled=false}
};
$("signOutBtn").onclick=()=>{studentUsername="";blocks=[];showAuth("You have left this dashboard.")};
async function api(path,options={}){
  if(!API_BASE_URL.startsWith("https://")||API_BASE_URL.includes("YOUR-RENDER"))throw new Error("Set the Render backend URL in script.js.");
  if(!studentUsername)throw new Error("Enter your student username.");
  const res=await fetch(API_BASE_URL+`/students/${encodeURIComponent(studentUsername)}`+path,{...options,headers:{...(options.headers||{})}});
  const raw=await res.text();let data={};try{data=raw?JSON.parse(raw):{}}catch{}
  if(!res.ok)throw new Error(data.detail||raw||`HTTP ${res.status}`);return data
}
function updateAioState(data){
  const connected=Boolean(data.adafruit_connected);
  $("connectCard").hidden=connected;
  $("connectedCard").hidden=!connected;
  $("connectedUsername").textContent=data.adafruit_username||"";
}
async function startApp(){
  if(!studentUsername)return;
  showApp();
  try{const data=await api("/dashboard");blocks=data.blocks||[];updateAioState(data);render()}
  catch(e){toast(e.message);showAuth(e.message)}
}
$("adafruitForm").onsubmit=async e=>{
  e.preventDefault();
  const username=$("aioUsername").value.trim();
  const key=$("aioKey").value.trim();
  const button=$("adafruitForm").querySelector('button[type="submit"]');
  button.disabled=true;$("aioMessage").textContent="Connecting...";
  try{
    const data=await api("/adafruit/connect",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,key})});
    updateAioState({adafruit_connected:true,adafruit_username:data.username||username});
    $("aioKey").value="";$("aioMessage").textContent="Adafruit IO connected successfully.";
    toast("Adafruit IO connected");
  }catch(err){$("aioMessage").textContent=err.message;toast(err.message)}
  finally{button.disabled=false}
};
$("changeAioBtn").onclick=async()=>{
  try{await api("/adafruit/connect",{method:"DELETE"});
    updateAioState({adafruit_connected:false});
    $("aioMessage").textContent="";$("aioUsername").value="";$("aioKey").value="";
    toast("Adafruit IO disconnected");
  }catch(err){toast(err.message)}
};
async function saveBlocks(){await api("/dashboard",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({blocks})})}
function openModal(block=null){editingId=block?.id||null;$("modalTitle").textContent=block?"Edit block":"Add a block";$("blockType").value=block?.type||"toggle";$("blockTitle").value=block?.title||"";$("feedKey").value=block?.feed||"";$("minValue").value=block?.min??0;$("maxValue").value=block?.max??100;$("onValue").value=block?.onValue??"ON";$("offValue").value=block?.offValue??"OFF";updateFormFields();$("modalBackdrop").hidden=false}
function closeModal(){$("modalBackdrop").hidden=true}
function updateFormFields(){const type=$("blockType").value;$("typeHint").textContent=typeHints[type];$("rangeFields").style.display=["slider","gauge","chart"].includes(type)?"grid":"none";$("buttonFields").style.display=["toggle","button"].includes(type)?"grid":"none"}
$("blockType").onchange=updateFormFields;$("addBlockBtn").onclick=()=>openModal();$("closeModal").onclick=closeModal;$("cancelModal").onclick=closeModal;$("modalBackdrop").onclick=e=>{if(e.target===$("modalBackdrop"))closeModal()};
$("blockForm").onsubmit=async e=>{e.preventDefault();const block={id:editingId||("b"+Date.now()),type:$("blockType").value,title:$("blockTitle").value.trim(),feed:$("feedKey").value.trim(),min:Number($("minValue").value),max:Number($("maxValue").value),onValue:$("onValue").value,offValue:$("offValue").value};if(!block.title||!block.feed)return;if(block.max<=block.min&&["slider","gauge","chart"].includes(block.type)){toast("Maximum must be greater than minimum.");return}const previous=blocks;blocks=editingId?blocks.map(b=>b.id===editingId?block:b):[...blocks,block];try{await saveBlocks();closeModal();render();toast("Dashboard saved to your account")}catch(err){blocks=previous;toast("Could not save: "+err.message)}};
async function publish(feed,value){return api(`/feeds/${encodeURIComponent(feed)}/data`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({value:String(value)})})}
async function latest(feed){const rows=await api(`/feeds/${encodeURIComponent(feed)}/data?limit=30`);return Array.isArray(rows)?rows[rows.length-1]:rows}
async function history(feed,limit=30){return api(`/feeds/${encodeURIComponent(feed)}/data?limit=${limit}`)}
function widgetBase(b){const el=document.createElement("article");el.className="widget";const head=document.createElement("div");head.className="widget-head";const title=document.createElement("h3");title.className="widget-title";title.textContent=b.title;const tag=document.createElement("span");tag.className="feed-tag";tag.textContent=b.feed;const actions=document.createElement("div");actions.className="widget-actions";const edit=document.createElement("button");edit.className="icon-btn";edit.title="Edit block";edit.textContent="✎";edit.onclick=()=>openModal(b);const del=document.createElement("button");del.className="icon-btn";del.title="Remove block";del.textContent="×";del.onclick=async()=>{const old=blocks;blocks=blocks.filter(x=>x.id!==b.id);try{await saveBlocks();render();toast("Block removed")}catch(e){blocks=old;toast(e.message)}};actions.append(edit,del);head.append(title,tag,actions);el.append(head);const body=document.createElement("div");body.className="widget-body";el.append(body);const foot=document.createElement("div");foot.className="widget-foot";foot.innerHTML="<span>ADAFRUIT IO FEED</span><span class='status'>Ready</span>";el.append(foot);return{el,body,status:foot.querySelector(".status")}}
function setStatus(w,msg,ok=true){w.status.textContent=msg;w.status.className=ok?"status ok":"status"}
function makeToggle(b,w){const line=document.createElement("div");line.className="toggle-line";const left=document.createElement("div"),state=document.createElement("strong"),sub=document.createElement("div");state.className="state-label";state.textContent="Ready";sub.className="subtext";sub.textContent="Tap to publish a command";left.append(state,sub);const btn=document.createElement("button");btn.className="switch";btn.innerHTML="<span></span>";let on=false;btn.onclick=async()=>{btn.disabled=true;try{await publish(b.feed,on?b.offValue:b.onValue);on=!on;btn.classList.toggle("on",on);state.textContent=on?"ON":"OFF";setStatus(w,"Command sent")}catch(e){setStatus(w,e.message,false);toast(e.message)}finally{btn.disabled=false}};line.append(left,btn);w.body.append(line)}
function makeButton(b,w){const btn=document.createElement("button");btn.className="action-btn";btn.textContent="↗  "+b.onValue+" · Press to send";btn.onclick=async()=>{btn.disabled=true;try{await publish(b.feed,b.onValue);setStatus(w,"Value published");toast(`${b.title}: ${b.onValue}`)}catch(e){setStatus(w,e.message,false);toast(e.message)}finally{btn.disabled=false}};w.body.append(btn)}
function makeSlider(b,w){const value=document.createElement("strong");value.className="state-label";value.textContent=b.min;const range=document.createElement("input");range.type="range";range.className="range";range.min=b.min;range.max=b.max;range.value=b.min;let timer;range.oninput=()=>{value.textContent=range.value;clearTimeout(timer);timer=setTimeout(async()=>{try{await publish(b.feed,range.value);setStatus(w,"Value published")}catch(e){setStatus(w,e.message,false)}},350)};const meta=document.createElement("div");meta.className="range-meta";meta.innerHTML=`<span>${b.min}</span><span>${b.max}</span>`;w.body.append(value,range,meta)}
function makeValue(b,w){const val=document.createElement("div");val.className="big-value";val.textContent="—";if(b.type==="gauge"){const track=document.createElement("div"),fill=document.createElement("div");track.className="gauge-track";fill.className="gauge-fill";track.append(fill);w.body.append(val,track);return{val,fill}}if(b.type==="indicator"){const line=document.createElement("div"),dot=document.createElement("i"),text=document.createElement("strong");line.className="indicator";dot.className="indicator-dot";text.className="state-label";text.textContent="Waiting for data";line.append(dot,text);w.body.append(line);return{val:text,dot}}w.body.append(val);return{val}}
function makeChart(b,w){const canvas=document.createElement("canvas");canvas.className="chart";canvas.width=520;canvas.height=130;w.body.append(canvas);const ctx=canvas.getContext("2d");return async()=>{const rows=await history(b.feed,30),nums=rows.map(x=>Number(x.value)).filter(Number.isFinite);ctx.clearRect(0,0,canvas.width,canvas.height);if(nums.length<2){ctx.fillStyle="#98a3b2";ctx.font="12px sans-serif";ctx.fillText("Waiting for numeric feed history",10,60);return}const min=Math.min(...nums),max=Math.max(...nums),span=(max-min)||1;ctx.beginPath();nums.forEach((n,i)=>{const x=8+i*(canvas.width-16)/(nums.length-1),y=canvas.height-12-((n-min)/span)*(canvas.height-24);if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y)});ctx.strokeStyle="#5878f5";ctx.lineWidth=3;ctx.stroke()}}
async function refreshReadWidget(b,w,parts){try{const row=await latest(b.feed),value=row?.value??"—";setStatus(w,"Updated");if(b.type==="gauge"){const n=Number(value);parts.val.textContent=Number.isFinite(n)?String(n):"—";const pct=Math.max(0,Math.min(100,(n-b.min)/(b.max-b.min)*100));parts.fill.style.width=pct+"%"}else if(b.type==="indicator"){parts.val.textContent=String(value);parts.dot.classList.toggle("active",!["0","off","false",""].includes(String(value).toLowerCase()))}else parts.val.textContent=String(value)}catch(e){setStatus(w,"Could not read feed",false);if(parts.val)parts.val.textContent="—"}}
function render(){const root=$("blocks");root.innerHTML="";$("blockCount").textContent=`${blocks.length} BLOCK${blocks.length===1?"":"S"}`;if(!blocks.length){const empty=document.createElement("div");empty.className="empty";empty.innerHTML='<div class="empty-icon">▦</div><h3>Your dashboard is empty</h3><p>Add a toggle, button, slider, gauge, indicator, value or chart.</p><button class="primary" id="emptyAdd">＋ Add your first block</button>';root.append(empty);$("emptyAdd").onclick=()=>openModal();return}blocks.forEach(b=>{const w=widgetBase(b);root.append(w.el);if(b.type==="toggle")makeToggle(b,w);else if(b.type==="button")makeButton(b,w);else if(b.type==="slider")makeSlider(b,w);else if(b.type==="chart"){const refresh=makeChart(b,w);refresh().catch(e=>setStatus(w,e.message,false));setInterval(()=>refresh().catch(()=>{}),15000)}else{const parts=makeValue(b,w);refreshReadWidget(b,w,parts);setInterval(()=>refreshReadWidget(b,w,parts),10000)}})}
showAuth();
