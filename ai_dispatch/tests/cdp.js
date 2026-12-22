// 用 CDP 连接 Electron 渲染进程，执行 JS / 截图
const http=require('http');
function getTargets(){
  return new Promise((res,rej)=>{
    http.get('http://127.0.0.1:19230/json',r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>res(JSON.parse(d)));}).on('error',rej);
  });
}
async function evalJS(expr){
  const ts=await getTargets();
  const page=ts.find(t=>t.type==='page'&&t.url.includes('index.html'))||ts.find(t=>t.type==='page');
  if(!page) throw new Error('no page target');
  const ws=new WebSocket(page.webSocketDebuggerUrl);
  let id=0; const pend=new Map();
  const ready=new Promise((rs,rj)=>{ws.onopen=rs;ws.onerror=rj;});
  ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id);}};
  await ready;
  const send=(method,params)=>new Promise(rs=>{const i=++id;pend.set(i,rs);ws.send(JSON.stringify({id:i,method,params:params||{}}));});
  const r=await send('Runtime.evaluate',{expression:expr,awaitPromise:true,returnByValue:true});
  ws.close();
  if(r.result&&r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
  return r.result&&r.result.result?r.result.result.value:undefined;
}
module.exports={evalJS,getTargets};
if(require.main===module){
  const cmd=process.argv[2]||'location.href';
  evalJS(cmd).then(v=>{console.log('OK',JSON.stringify(v));process.exit(0);}).catch(e=>{console.error('ERR',e.message);process.exit(1);});
}
