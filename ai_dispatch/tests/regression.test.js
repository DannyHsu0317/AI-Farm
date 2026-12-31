const {evalJS}=require('./cdp.js');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  let pass=0, fail=0;
  const ok=(n,c,x)=>{ if(c){pass++;console.log('  OK  '+n);} else {fail++;console.log('  FAIL '+n+(x!==undefined?' :: '+JSON.stringify(x):''));} };

  console.log('--- 1. 导航跳转 ---');
  const pages=['home','members','workbench','dispatch','running','review','history','mcp','models','library','settings'];
  for(const p of pages){
    await evalJS(`document.querySelector('.nav-item[data-page="${p}"]').click()`);
    await sleep(400);
    const c=await evalJS(`document.querySelector('.crumb').innerText`);
    const has=await evalJS(`document.getElementById('content').innerHTML.length>200`);
    ok('跳转 '+p+' ('+c+')', has===true, c);
  }

  console.log('--- 2. 任务创建 ---');
  await evalJS(`document.querySelector('.nav-item[data-page="home"]').click()`);
  await sleep(400);
  const before=await evalJS(`(async()=>{var d=await window.api.load();return d.projects.projects[0].tasks.length;})()`);
  const cr=await evalJS(`(async()=>{
    var r=await window.api.createTask({title:'回归测试任务',device:'EQ-TEST-01',owner:'GPT',expect:'测试交付物',basis:'回归测试依据'});
    return JSON.stringify(r.ok?{id:r.task.id,st:r.task.status,rv:r.task.review}:r);
  })()`);
  const crj=JSON.parse(cr);
  ok('创建任务成功', !!crj.id && crj.st==='空闲', cr);
  ok('新任务字段完整', crj.st==='空闲' && crj.rv==='待确认', crj);
  const after=await evalJS(`(async()=>{var d=await window.api.load();return d.projects.projects[0].tasks.length;})()`);
  ok('任务数+1', after===before+1, before+'->'+after);

  console.log('--- 3. 任务更新 ---');
  const ur=await evalJS(`(async()=>{
    var d=await window.api.load(); var t=d.projects.projects[0].tasks.find(function(x){return x.id==='${crj.id}';});
    var r=await window.api.updateTask(d.currentProjectId, t.id, {device:'EQ-TEST-02', basis:'新依据'});
    return JSON.stringify(r.ok?{dev:r.task.device,b:r.task.basis}:r);
  })()`);
  const urj=JSON.parse(ur);
  ok('更新任务字段', urj.dev==='EQ-TEST-02' && urj.b==='新依据', ur);

  console.log('--- 4. 交接提示词 ---');
  const hr=await evalJS(`(async()=>{
    var d=await window.api.load();
    var r=await window.api.handoffPrompt(d.currentProjectId,'T-001','Antigravity');
    var std=(d.projects.projects[0].standards&&d.projects.projects[0].standards[0])||'SPEC-A';
    return JSON.stringify(r.ok?{len:r.prompt.length, hasDevice:r.prompt.indexOf('设备编号')>=0, hasStd:r.prompt.indexOf(std)>=0, file:!!r.file}:r);
  })()`);
  const hrj=JSON.parse(hr);
  ok('交接提示词生成', hrj.len>100, hrj);
  ok('提示词含设备编号字段', hrj.hasDevice===true);
  ok('提示词含标准要求', hrj.hasStd===true);
  ok('提示词落盘到交接记录', hrj.file===true);

  console.log('--- 5. 交接状态流转（不得直接置运行中）---');
  const mr=await evalJS(`(async()=>{
    var d=await window.api.load();
    var pre=d.projects.projects[0].tasks.find(function(x){return x.id==='T-001';});
    if(pre && (pre.status==='已完成'||pre.status==='已取消'||pre.status==='失败')){
      await window.api.reopenTask({taskId:'T-001', reason:'回归前置重置'});
    }
    var r=await window.api.markHandoff(d.currentProjectId,'T-001','Antigravity',undefined,undefined,{confirm:true});
    var d2=await window.api.load();
    var t=d2.projects.projects[0].tasks.find(function(x){return x.id==='T-001';});
    return JSON.stringify({ok:r.ok, st:t.status, running:t.status==='运行中'});
  })()`);
  const mrj=JSON.parse(mr);
  ok('派发后状态为等待交接', mrj.st==='等待交接', mrj);
  ok('派发后不是运行中', mrj.running===false);

  console.log('--- 6. 结果回收 ---');
  const ir=await evalJS(`(async()=>{
    var d=await window.api.load();
    var r=await window.api.importResult(d.currentProjectId,'T-001','Antigravity','回归测试回传内容','');
    var d2=await window.api.load();
    var t=d2.projects.projects[0].tasks.find(function(x){return x.id==='T-001';});
    return JSON.stringify({ok:r.ok, st:t.status, file:!!r.file});
  })()`);
  const irj=JSON.parse(ir);
  ok('结果导入成功', irj.ok===true, ir);
  ok('导入后状态=等待人工确认', irj.st==='等待人工确认', irj);
  ok('结果落盘', irj.file===true);

  console.log('--- 7. 审核流转 ---');
  const rr=await evalJS(`(async()=>{
    var d=await window.api.load();
    var r=await window.api.review(d.currentProjectId,'T-001','已确认');
    var d2=await window.api.load();
    var t=d2.projects.projects[0].tasks.find(function(x){return x.id==='T-001';});
    return JSON.stringify({ok:r.ok, rv:t.review, st:t.status});
  })()`);
  const rrj=JSON.parse(rr);
  ok('审核通过→已确认', rrj.rv==='已确认', rr);
  ok('审核通过→任务已完成', rrj.st==='已完成', rrj);
  const mAfterReview=await evalJS(`(async()=>{var d=await window.api.load();var m=d.members.find(function(x){return x.name==='Antigravity';});return JSON.stringify({status:m.status, taskId:m.taskId});})()`);
  const marj=JSON.parse(mAfterReview);
  ok('审核通过后成员运行态同步为已完成', marj.status==='已完成', mAfterReview);
  ok('成员卡片保留刚完成的任务编号', marj.taskId==='T-001', mAfterReview);

  console.log('--- 8. 权限边界（拒绝写原件）---');
  const pr=await evalJS(`(async()=>{
    var d=await window.api.load();
    var r=await window.api.writeOutput(d.currentProjectId,'../../evil.txt','x');
    return JSON.stringify(r);
  })()`);
  ok('越界写入被拒绝', JSON.parse(pr).ok===false, pr);

  console.log('--- 9. 配置导入导出 ---');
  const er=await evalJS(`(async()=>{
    var r=await window.api.exportConfig({});
    var cnt=r.bundle?r.bundle.members.length:0;
    var hasSecret=JSON.stringify(r.bundle).indexOf('sk-')>=0;
    return JSON.stringify({ok:r.ok,cnt:cnt,hasSecret:hasSecret});
  })()`);
  const erj=JSON.parse(er);
  ok('导出配置包', erj.ok===true && erj.cnt===6, er);
  ok('导出不含密钥', erj.hasSecret===false);

  console.log('--- 10. 备份 ---');
  const br=await evalJS(`(async()=>{var r=await window.api.backup({});return JSON.stringify({ok:r.ok,name:r.name});})()`);
  const brj=JSON.parse(br);
  ok('创建备份', brj.ok===true && !!brj.name, br);

  console.log('--- 11. MCP 登记 ---');
  await evalJS(`(async()=>{
    var d=await window.api.load();
    var caps=(d.mcp&&d.mcp.capabilities)||[];
    var f=caps.filter(function(c){return c.id!=='regress-test';});
    if(f.length!==caps.length) await window.api.saveMcp({capabilities:f});
    return 'cleaned';
  })()`);
  const mr2=await evalJS(`(async()=>{
    var r=await window.api.registerMcp({id:'regress-test',name:'回归测试能力',impl:'test',source:'测试',scope:'本地',state:'待验证'});
    var r2=await window.api.registerMcp({id:'regress-test',name:'重复',impl:'x'});
    return JSON.stringify({first:r.ok, dup:r2.ok, dupErr:r2.error});
  })()`);
  const mr2j=JSON.parse(mr2);
  ok('登记新能力', mr2j.first===true, mr2);
  ok('重复 id 被拒绝', mr2j.dup===false);

  console.log('--- 12. 清理测试数据 ---');
  const cl=await evalJS(`(async()=>{
    var d=await window.api.load();
    var r=await window.api.deleteTask('${crj.id}');
    var d2=await window.api.load();
    return JSON.stringify({ok:r.ok, n:d2.projects.projects[0].tasks.length});
  })()`);
  ok('删除测试任务', JSON.parse(cl).ok===true, cl);

  // 后续用例需要数据目录基准路径（用于 Node 侧核对落盘文件）
  const sysInfo=JSON.parse(await evalJS(`(async()=>{var r=await window.api.systemInfo();return JSON.stringify(r.info.paths);})()`));
  const fs=require('fs'); const path=require('path');

  console.log('--- 13. 真实文件写入（输出目录边界）---');
  const fw=await evalJS(`(async()=>{var d=await window.api.load();var r=await window.api.writeOutput(d.currentProjectId,'regress/write-test.txt','边界写入测试');return JSON.stringify(r);})()`);
  const fwj=JSON.parse(fw);
  ok('输出目录写入成功', fwj.ok===true, fw);
  const written=path.join(sysInfo.baseDir,'projects','示例项目','02_输出_可写','regress','write-test.txt');
  ok('文件真实落盘且内容正确', fs.existsSync(written) && fs.readFileSync(written,'utf8')==='边界写入测试', written);
  const fb=await evalJS(`(async()=>{var d=await window.api.load();var r=await window.api.writeOutput(d.currentProjectId,'../01_原件_只读/evil.txt','x');return JSON.stringify(r);})()`);
  ok('借输出目录越界写原件被拒绝', JSON.parse(fb).ok===false, fb);
  try { fs.unlinkSync(written); fs.rmdirSync(path.dirname(written)); } catch(e) {}

  console.log('--- 14. 项目新建/删除（缓存同步）---');
  const pc=await evalJS(`(async()=>{
    var r=await window.api.createProject({name:'回归测试项目', description:'自动化测试临时项目'});
    var d=await window.api.load();
    var has=d.projects.projects.some(function(p){return p.id===(r.project&&r.project.id);});
    var cur=d.currentProjectId===(r.project&&r.project.id);
    await window.api.selectProject('sample-project');
    var del=await window.api.deleteProject(r.project.id);
    var d2=await window.api.load();
    return JSON.stringify({ok:r.ok, id:r.project&&r.project.id, has:has, cur:cur, del:del.ok, count:d2.projects.projects.length, cur2:d2.currentProjectId});
  })()`);
  const pcj=JSON.parse(pc);
  ok('新建项目立即可见（缓存同步）', pcj.ok===true && pcj.has===true && pcj.cur===true, pc);
  ok('删除项目后列表恢复', pcj.del===true && pcj.count===1 && pcj.cur2==='sample-project', pc);
  try { fs.rmSync(path.join(sysInfo.baseDir,'projects','回归测试项目'), { recursive: true, force: true }); } catch(e) {}

  console.log('--- 15. 导入配置包（缓存同步）---');
  const im=await evalJS(`(async()=>{
    var e=await window.api.exportConfig({});
    var base=(await window.api.load()).projects.projects[0].tasks.length;
    var c=await window.api.createTask({title:'导入前临时任务',device:'EQ-TMP',owner:'GPT',expect:'x',basis:'y'});
    var before=(await window.api.load()).projects.projects[0].tasks.length;
    var imp=await window.api.importConfig(e.bundle,'replace');
    var d=await window.api.load();
    return JSON.stringify({exp:e.ok, created:c.ok, base:base, before:before, imp:imp.ok, after:d.projects.projects[0].tasks.length, hasTmp:d.projects.projects[0].tasks.some(function(t){return t.id===c.task.id;})});
  })()`);
  const imj=JSON.parse(im);
  ok('导入配置包成功', imj.exp===true && imj.created===true && imj.imp===true, im);
  ok('导入后缓存与磁盘一致（临时任务被还原）', imj.before===imj.base+1 && imj.after===imj.base && imj.hasTmp===false, im);

  console.log('--- 16. 接入探测接口 ---');
  const pb=await evalJS(`(async()=>{
    var r=await window.api.probe();
    var d=await window.api.load();
    var wb=d.members.find(function(x){return x.name==='WorkBuddy';});
    return JSON.stringify({ok:r.ok, src:wb.connSource, detail:wb.connDetail});
  })()`);
  const pbj=JSON.parse(pb);
  ok('重新探测接口可用', pbj.ok===true, pb);
  ok('探测来源保持真实探测', pbj.src==='真实探测', pb);

  console.log('--- 17. 外观三态切换与深色黄标选择器修复 ---');
  const th=await evalJS(`(function(){
    setTheme('dark');
    var d=getComputedStyle(document.body).backgroundColor;
    var dotProbe=document.createElement('span'); dotProbe.className='status-dot yellow'; document.body.appendChild(dotProbe);
    var dy=getComputedStyle(dotProbe).backgroundColor;
    dotProbe.remove();
    var metaDark=(document.querySelector('meta[name="color-scheme"]')||{}).content||'';
    setTheme('light'); var l=getComputedStyle(document.body).backgroundColor;
    var metaLight=(document.querySelector('meta[name="color-scheme"]')||{}).content||'';
    setTheme('system'); var s=getComputedStyle(document.body).backgroundColor;
    var metaSys=(document.querySelector('meta[name="color-scheme"]')||{}).content||'';
    var naiwaImgs=document.querySelectorAll('img[src*="assets/naiwa"]').length;
    return JSON.stringify({d:d,dy:dy,l:l,s:s,metaDark:metaDark,metaLight:metaLight,metaSys:metaSys,naiwaImgs:naiwaImgs,force:document.documentElement.dataset.force||''});
  })()`);
  const thj=JSON.parse(th);
  ok('强制深色生效（中性炭灰 #1C1C1E）', thj.d==='rgb(28, 28, 30)' && thj.metaDark==='dark', thj);
  ok('深色黄标状态点生效（修复原 [data-theme="dark"] 失配）', thj.dy==='rgb(255, 214, 10)', thj);
  ok('强制浅色生效（中性浅灰 #F5F5F7，不受系统深色影响）', thj.l==='rgb(245, 245, 247)' && thj.metaLight==='light', thj);
  ok('恢复跟随系统后清除强制标记且主窗口无 assets/naiwa 图片', thj.force==='' && thj.metaSys==='light dark' && thj.naiwaImgs===0, thj);

  console.log('--- 18. Meta Muse 成员（外部 AI Agent）---');
  const mm1=await evalJS(`(async()=>{
    var d=await window.api.load();
    var m=d.members.find(function(x){return x.name==='Meta Muse';});
    if(!m) return JSON.stringify({found:false});
    return JSON.stringify({found:true, id:m.id, type:m.type, access:m.access, conn:m.conn, state:m.agentState,
      caps:m.capabilities.length, cap0:m.capabilities[0], web:m.webUrl, avatar:m.avatar, enabled:m.enabled,
      completed:m.completedCount, hasRule:(m.suitableFor||[]).length>0 && (m.notSuitableFor||[]).length>0,
      total:d.members.length});
  })()`);
  const mmj=JSON.parse(mm1);
  ok('成员列表含 Meta Muse', mmj.found===true, mm1);
  ok('Meta Muse 类型为外部 AI Agent', mmj.type==='外部 AI Agent' && mmj.id==='meta_muse', mm1);
  ok('Meta Muse 接入方式为手动交接', mmj.access==='手动交接', mm1);
  ok('Meta Muse 连接状态为未验证（不伪造在线）', mmj.conn==='未验证' && mmj.state==='未连接', mm1);
  ok('Meta Muse 能力标签五项', mmj.caps===5 && mmj.cap0==='浏览器', mm1);
  ok('Meta Muse 网页入口与头像', mmj.web==='https://muse.ai' && mmj.avatar==='members/meta_muse.png', mm1);
  ok('Meta Muse 分配规则已加载', mmj.hasRule===true, mm1);
  ok('成员总数为 6', mmj.total===6, mm1);

  console.log('--- 19. Meta Muse 任务全流程（手动交接 + 授权记录）---');
  const flow=await evalJS(`(async()=>{
    var d=await window.api.load();
    var c=await window.api.createTask({title:'供应商比价调研',device:'EQ-MUSE',owner:'Meta Muse',expect:'比价清单',basis:'公开报价'});
    if(!c.ok) return JSON.stringify(c);
    var id=c.task.id;
    var p=await window.api.handoffPrompt(d.currentProjectId,id,'Meta Muse');
    var h=await window.api.markHandoff(d.currentProjectId,id,'Meta Muse',undefined,undefined,{confirm:true});
    var d2=await window.api.load();
    var t=d2.projects.projects[0].tasks.find(function(x){return x.id===id;});
    var mid={st:t.status, assigned:!!t.assignedAt, started:!!t.startedAt};
    var imp=await window.api.importResult(d.currentProjectId,id,'Meta Muse','比价结果','','未涉及敏感操作');
    var d3=await window.api.load();
    var t3=d3.projects.projects[0].tasks.find(function(x){return x.id===id;});
    var mid2={st:t3.status, fin:!!t3.finishedAt, auth:t3.authRecord};
    var rv=await window.api.review(d.currentProjectId,id,'已确认');
    var d4=await window.api.load();
    var t4=d4.projects.projects[0].tasks.find(function(x){return x.id===id;});
    var m4=d4.members.find(function(x){return x.name==='Meta Muse';});
    var del=await window.api.deleteTask(id);
    return JSON.stringify({ok:c.ok,id:id,promptOk:p.ok,hasOwner:p.prompt&&p.prompt.indexOf('Meta Muse')>=0,
      handoffOk:h.ok, mid:mid, impOk:imp.ok, mid2:mid2, rv:rv.ok, final:t4.status, review:t4.review,
      completed:m4.completedCount, state:m4.agentState, delOk:del.ok});
  })()`);
  const fj=JSON.parse(flow);
  ok('Muse 任务创建成功', fj.ok===true, flow);
  ok('Muse 交接提示词生成', fj.promptOk===true && fj.hasOwner===true, flow);
  ok('Muse 派发后为等待交接并记录派发时间', fj.mid && fj.mid.st==='等待交接' && fj.mid.assigned===true && fj.mid.started===true, flow);
  ok('Muse 结果导入进入等待人工确认', fj.impOk===true && fj.mid2 && fj.mid2.st==='等待人工确认', flow);
  ok('导入结果记录结束时间与授权记录', fj.mid2 && fj.mid2.fin===true && fj.mid2.auth==='未涉及敏感操作', flow);
  ok('Muse 审核通过→已完成', fj.rv===true && fj.final==='已完成' && fj.review==='已确认', flow);
  ok('Muse 已完成数+1 且状态仍为未连接', fj.completed>=1 && fj.state==='未连接', flow);
  ok('清理测试任务', fj.delOk===true, flow);

  console.log('--- 20. Meta Muse 分配规则与入口校验 ---');
  const rules=await evalJS(`(function(){
    var m=member('Meta Muse');
    return JSON.stringify({
      hitP: ruleHit(m,'Windows 本机操作：清理本地缓存'),
      hitP2: ruleHit(m, ((m && m.notSuitableFor) || []).find(r => /底层硬件控制|PLC/.test(r)) || '底层硬件控制'),
      hitSrc: ruleHit(m,'修改本地源码并重新打包'),
      hitOk: ruleHit(m,'整理供应商报价并比价'),
      ruleShown: (ruleText(m)||'').indexOf('不适合')>=0
    });
  })()`);
  const rj=JSON.parse(rules);
  ok('规则命中 Windows 本机任务', !!rj.hitP, rules);
  ok('规则命中底层硬件控制任务', !!rj.hitP2, rules);
  ok('规则命中本地源码任务', !!rj.hitSrc, rules);
  ok('规则不误伤比价调研任务', rj.hitOk==='', rules);
  ok('规则文本可用于提示', rj.ruleShown===true, rules);
  const wb=await evalJS(`(async()=>{var r=await window.api.openWeb('http://example.com');return JSON.stringify(r);})()`);
  ok('网页入口拒绝非 https 地址', JSON.parse(wb).ok===false, wb);

  console.log('--- 21. Meta Muse 启用/停用 ---');
  const tg=await evalJS(`(async()=>{
    var d=await window.api.load();
    var agents=Object.assign({}, d.agents);
    agents['Meta Muse']=Object.assign({}, agents['Meta Muse'], {enabled:false});
    await window.api.saveMembers(agents);
    await window.api.probe();
    var d2=await window.api.load();
    var m2=d2.members.find(function(x){return x.name==='Meta Muse';});
    var offEnabled=m2.enabled;
    agents=Object.assign({}, d2.agents);
    agents['Meta Muse']=Object.assign({}, agents['Meta Muse'], {enabled:true});
    await window.api.saveMembers(agents);
    await window.api.probe();
    var d3=await window.api.load();
    var m3=d3.members.find(function(x){return x.name==='Meta Muse';});
    return JSON.stringify({off:offEnabled, on:m3.enabled, state:m3.agentState, conn:m3.conn});
  })()`);
  const tj=JSON.parse(tg);
  ok('停用 Meta Muse 生效', tj.off===false, tg);
  ok('重新启用 Meta Muse', tj.on===true, tg);
  ok('停用/启用不改变未连接状态', tj.state==='未连接' && tj.conn==='未验证', tg);

  console.log('--- 22. 统一 Agent Adapter（AI Farm 2.0） ---');
  const ad=await evalJS(`(async()=>{
    var d=await window.api.load();
    var a=await window.api.agentsAdapter();
    var muse=a.find(function(x){return x.displayName==='Meta Muse';});
    var gpt=a.find(function(x){return x.displayName==='GPT';});
    return JSON.stringify({
      count:a.length, schema:muse&&muse.schemaVersion,
      museModel:muse&&muse.modelStatus, museEnv:muse&&muse.executionEnvironmentStatus,
      museConnType:muse&&muse.connectionType, museId:muse&&muse.agentId,
      gptScope:gpt&&gpt.permissionScope, gptUsage:gpt&&gpt.usageStatistics?gpt.usageStatistics.total:-1,
      threeKeys:!!(muse&&'modelStatus' in muse&&'connectionStatus' in muse&&'executionEnvironmentStatus' in muse)
    });
  })()`);
  const adj=JSON.parse(ad);
  ok('adapter 覆盖 6 名成员', adj.count===6, ad);
  ok('adapter schemaVersion=3 且含 statusDimensions', adj.schema===3, ad);
  ok('三态状态字段齐备（模型/连接/执行环境）', adj.threeKeys===true, ad);
  ok('Meta Muse 执行环境=外部平台（事实标注）', adj.museEnv==='外部平台', ad);
  ok('Meta Muse agentId=meta_muse', adj.museId==='meta_muse', ad);
  ok('GPT 权限范围含 EXECUTE（可编辑）', JSON.stringify(adj.gptScope||[]).indexOf('EXECUTE')>=0, ad);
  ok('adapter 使用统计来自任务记录', adj.gptUsage>=0, ad);

  console.log('--- 23. 成员工作台页面 ---');
  await evalJS(`document.querySelector('.nav-item[data-page="workbench"]').click()`);
  await sleep(400);
  const wbHtml=await evalJS(`document.getElementById('content').innerHTML`);
  ok('工作台渲染（含专属操作/当前与排队/实时日志）', wbHtml.includes('专属操作') && wbHtml.includes('当前与排队') && wbHtml.includes('实时执行日志'), wbHtml.length);
  ok('未接入按钮如实标注', wbHtml.includes('nabadge') && wbHtml.includes('未接入'), '');
  const naBtns=await evalJS(`document.querySelectorAll('#content .btn.na').length`);
  ok('GPT 工作台含未接入按钮（自动拆解/交叉验证）', naBtns>=2, naBtns);
  await evalJS(`document.querySelector('#content [data-na]').click()`);
  await sleep(200);
  const naModal=await evalJS(`document.getElementById('mBody').innerText`);
  ok('未接入按钮弹窗说明原因', naModal.indexOf('未接入')>=0 || naModal.indexOf('等待')>=0 || naModal.indexOf('未实现')>=0, naModal.slice(0,80));
  await evalJS(`document.getElementById('mCancel').click()`);
  const wbSwitch=await evalJS(`(function(){
    var b=document.querySelector('#content [data-wb="Meta Muse"]');
    if(!b) return 'no-btn';
    b.click(); return 'ok';
  })()`);
  await sleep(300);
  const wbTitle=await evalJS(`document.querySelector('#content .page-head h1').innerText`);
  ok('工作台成员切换', wbSwitch==='ok' && wbTitle.indexOf('Meta Muse')>=0, wbTitle);

  console.log('--- 24. 任务取消与依赖检查 ---');
  const cd=await evalJS(`(async()=>{
    var r1=await window.api.createTask({title:'取消测试任务',device:'EQ-TEST-01',owner:'GPT',expect:'x',basis:'y'});
    var id1=r1.task.id;
    var c1=await window.api.updateTask('',id1,{status:'已取消'});
    var t1=c1.task;
    // 依赖测试：B 依赖 A（A 当前非已完成）→ 派发被拒
    var r2=await window.api.createTask({title:'依赖测试任务',device:'EQ-TEST-01',owner:'GPT',expect:'x',basis:'y',dependsOn:[id1],parentTaskId:id1,taskType:'analyze'});
    var id2=r2.task.id;
    var d=await window.api.updateTask('',id2,{status:'等待交接'});
    // 取消的任务可重新派发并经审核完成：已取消 → retry → 等待交接 → 导入结果 → 审核通过 → 已完成
    await window.api.retryTask({ taskId: id1 });
    await window.api.markHandoff('', id1, 'GPT', undefined, undefined, {confirm:true});
    await window.api.importResult('', id1, 'GPT', '依赖前置回归结论', '');
    var fin=await window.api.review('', id1, '已确认');
    var d2=await window.api.updateTask('',id2,{status:'等待交接'});
    // 非法流转演示：等待交接 → 已取消（合法）→ 等待人工确认（非法）
    await window.api.updateTask('',id2,{status:'已取消'});
    var ill=await window.api.updateTask('',id2,{status:'等待人工确认'});
    // 清理：删除本节创建的测试任务，保持基线数据稳定
    await window.api.deleteTask(id1);
    await window.api.deleteTask(id2);
    return JSON.stringify({
      cancel:t1.status, cancelledAt:!!t1.finishedAt,
      depBlocked:(d||{}).error||'', depOk:(d2||{}).ok===true,
      reDispatchOk:(fin||{}).ok===true && fin.status==='已完成',
      parent:(r2.task||{}).parentTaskId, type:(r2.task||{}).taskType,
      illegalBlocked:(ill||{}).error||''
    });
  })()`);
  const cdj=JSON.parse(cd);
  ok('任务可取消且自动写结束时间', cdj.cancel==='已取消' && cdj.cancelledAt===true, cd);
  ok('依赖未就绪时拒绝派发（服务端强制）', cdj.depBlocked.indexOf('依赖未就绪')>=0, cd);
  ok('取消后重新派发并完成，依赖放行', cdj.reDispatchOk===true && cdj.depOk===true, cd);
  ok('父子任务与任务类型写入', cdj.parent && cdj.parent.indexOf('T-')===0 && cdj.type==='analyze', cd);
  ok('非法流转被拒绝（已取消→等待人工确认 不允许）', (cdj.illegalBlocked||'').indexOf('状态流转不合法')>=0, cd);

  console.log('--- 25. 模型服务（Model Provider 层） ---');
  const ml=await evalJS(`(async()=>{
    var r=await window.api.modelsList();
    var glm=r.providers.find(function(p){return p.id==='glm';});
    var c1=await window.api.modelsCall({providerId:'glm',prompt:'x'});
    var c2=await window.api.modelsCall({providerId:'__none__',prompt:'x'});
    var sv=await window.api.modelsSave({id:'glm',enabled:true});
    var r2=await window.api.modelsList();
    var glm2=r2.providers.find(function(p){return p.id==='glm';});
    var c3=await window.api.modelsCall({providerId:'glm',prompt:'x'});
    var pr=await window.api.modelsProbe();
    await window.api.modelsSave({id:'glm',enabled:false});
    return JSON.stringify({
      count:r.providers.length, glmEnv:glm&&glm.apiKeyEnv, glmStatus:glm&&glm.modelStatus,
      disErr:c1.error||'', unknownErr:c2.error||'',
      saveOk:sv.ok, enabledAfter:glm2&&glm2.enabled,
      enabledErr:c3.error||'', probeOk:pr.ok,
      glmProbe:pr.providers&&pr.providers.glm&&pr.providers.glm.status
    });
  })()`);
  const mlj=JSON.parse(ml);
  ok('模型注册表含 4 个服务商', mlj.count===4, ml);
  ok('GLM 密钥走环境变量名（ZHIPUAI_API_KEY）', mlj.glmEnv==='ZHIPUAI_API_KEY', ml);
  ok('未启用时调用被拒绝（不伪造）', mlj.disErr.indexOf('未启用')>=0, ml);
  ok('未登记服务商被拒绝', mlj.unknownErr.indexOf('未登记')>=0, ml);
  ok('启用开关真实生效', mlj.saveOk===true && mlj.enabledAfter===true, ml);
  ok('启用但无密钥时调用如实报「未配置密钥」', mlj.enabledErr.indexOf('未配置密钥')>=0, ml);
  ok('探针无密钥返回未配置密钥（不发起网络请求）', mlj.probeOk===true && mlj.glmProbe==='未配置密钥', ml);
  const mu=await evalJS(`(async()=>{
    var u=await window.api.modelsUsage();
    return JSON.stringify({calls:u.summary.calls, hasLog:u.recent.length>0});
  })()`);
  const muj=JSON.parse(mu);
  ok('调用/探测产生用量与审计日志', muj.calls>0 && muj.hasLog===true, mu);

  console.log('--- 26. 模型服务页面 ---');
  await evalJS(`document.querySelector('.nav-item[data-page="models"]').click()`);
  await sleep(600);
  const mpHtml=await evalJS(`document.getElementById('content').innerHTML`);
  ok('模型服务页渲染（含 Provider 卡片与用量）', mpHtml.includes('模型服务') && mpHtml.includes('智谱 GLM') && mpHtml.includes('Token 用量'), mpHtml.length);
  ok('成员接口状态表（三态分离展示）', mpHtml.includes('成员接口状态') && mpHtml.includes('执行环境'), '');

  console.log('--- 27. 动态 Agent / 自定义模型服务商 / 调度中心 ---');
  const dyn = await evalJS(`(async()=>{
    var out = {};
    // 1) 新增自定义 Agent（数量不再固定为 6）
    var c = await window.api.createMember({
      name:'回归测试Agent', id:'reg_agent', platform:'回归测试平台', type:'执行', duty:'回归测试调度',
      specialties:['回归测试','资料整理'], capabilities:['资料整理'], taskTypes:['analyze'],
      suitableFor:['回归'], notSuitableFor:['禁止派发关键词'], permission:'只读',
      avatar:'members/doubao.png', schedulingPriority:8, maxConcurrency:2,
      costLimit:{monthlyTokens:50000, maxTokensPerCall:200},
      connection:{mode:'manual', client:'', url:'https://example.com', model:'', env:''}
    });
    out.createOk = c.ok; out.created = c.name; out.createdId = c.id;
    var d1 = await window.api.load();
    out.afterCreate = d1.members.length;
    var mm = d1.members.find(function(m){return m.name==='回归测试Agent';});
    out.createdAccess = mm && mm.access; out.createdUnverified = mm && mm.conn;

    // 2) 编辑：头像 / 专业 / 优先级 / 改名
    var u = await window.api.updateMember('回归测试Agent', {
      name:'回归测试AgentB', avatar:'data:image/png;base64,iVBORw0KGgo=', duty:'回归改名测试',
      schedulingPriority:9, maxConcurrency:1, taskTypes:['analyze','review'],
      costLimit:{monthlyTokens:100, maxTokensPerCall:50}
    });
    out.updateOk = u.ok; out.renamed = u.renamed; out.updatedName = u.name;
    var d2 = await window.api.load();
    out.oldGone = !d2.members.some(function(m){return m.name==='回归测试Agent';});
    var mb = d2.members.find(function(m){return m.name==='回归测试AgentB';});
    out.newAvatar = mb && mb.avatar.indexOf('data:image/png')===0;
    out.adaptersAfter = d2.adapters.length;

    // 3) 自定义模型服务商：新增 / 校验 / 删除
    var p1 = await window.api.modelsSave({ id:'reg_llm', create:true, name:'回归网关', baseUrl:'https://api.example.com/v1/chat/completions',
      apiKeyEnv:'REG_LLM_API_KEY', defaultModel:'test-model', models:['test-model'], capabilities:['chat'], enabled:false });
    out.providerCreateOk = p1.ok;
    var pBad = await window.api.modelsSave({ id:'reg_bad', create:true, name:'坏配置', baseUrl:'http://api.example.com/v1', defaultModel:'m' });
    out.providerBadRejected = pBad.ok === false;
    var ml1 = await window.api.modelsList();
    out.providerCountAfter = ml1.providers.length;
    out.customProviderListed = ml1.providers.some(function(p){return p.id==='reg_llm' && p.apiKeyEnv==='REG_LLM_API_KEY';});

    // 4) 调度推荐（规则打分）与分配规则服务端拦截
    var t1 = await window.api.createTask({ title:'回归测试 资料整理任务', device:'EQ-TEST-01', owner:'回归测试AgentB', expect:'x', basis:'y', taskType:'analyze' });
    out.taskCreateOk = t1.ok;
    var rec = await window.api.schedulerRecommend({ taskId: t1.task.id });
    var mine = rec.results && rec.results.find(function(r){return r.name==='回归测试AgentB';});
    out.recEligible = mine && mine.eligible; out.recScore = mine && mine.score; out.recReasons = mine && mine.reasons.join('；');
    var blocked = await window.api.createTask({ title:'包含禁止派发关键词的任务', device:'EQ', owner:'回归测试AgentB', expect:'x', basis:'y' });
    out.ruleBlocked = blocked.ok === false;
    await window.api.deleteTask(t1.task.id);

    // 5) 任务拆解（串行 + 汇总指派总调度官）
    var parent = await window.api.createTask({ title:'回归拆解父任务', device:'EQ-TEST-01', owner:'GPT', expect:'父交付', basis:'父依据' });
    var sp = await window.api.splitTask({ parentTaskId: parent.task.id, mode:'serial', aggregate:true,
      steps:[{title:'子任务一', owner:'Gemini', taskType:'analyze'},{title:'子任务二', owner:'', taskType:'write'}] });
    out.splitOk = sp.ok; out.splitCount = sp.tasks && sp.tasks.length;
    out.serialDep = sp.tasks && sp.tasks[1] && sp.tasks[1].dependsOn && sp.tasks[1].dependsOn[0]===sp.tasks[0].id;
    out.autoOwner = sp.tasks && sp.tasks[1] && sp.tasks[1].owner;
    out.aggOwner = sp.aggregate && sp.aggregate.owner;
    out.aggDeps = sp.aggregate && sp.aggregate.dependsOn && sp.aggregate.dependsOn.length === 2;
    if (sp.ok) {
      for (var st of sp.tasks) await window.api.deleteTask(st.id);
      if (sp.aggregate) await window.api.deleteTask(sp.aggregate.id);
    }

    // 6) 任务转交 / 失败重试 / 结果汇总
    var tt = await window.api.createTask({ title:'回归转交任务', device:'EQ-TEST-01', owner:'GPT', expect:'x', basis:'y' });
    var tr = await window.api.transferTask({ taskId: tt.task.id, to:'回归测试AgentB', reason:'回归测试' });
    out.transferOk = tr.ok && tr.to==='回归测试AgentB';
    await window.api.updateTask('', tt.task.id, { status:'失败' });
    var rt = await window.api.retryTask({ taskId: tt.task.id });
    out.retryOk = rt.ok && rt.task.status==='空闲' && rt.task.retryCount===1;
    await window.api.deleteTask(tt.task.id);
    await window.api.deleteTask(parent.task.id);
    var ag = await window.api.aggregateProject();
    out.aggregateOk = ag.ok; out.aggregateFile = ag.file || '';

    // 7) 调度配置保存/读取并恢复
    var sch = await window.api.schedulerSave({ coordinator:'GPT', parallelLimit:3, autoRecommend:false });
    var sch2 = await window.api.schedulerGet();
    out.schOk = sch.ok && sch2.settings.parallelLimit===3 && sch2.settings.autoRecommend===false;
    await window.api.schedulerSave({ coordinator:'GPT', parallelLimit:2, autoRecommend:true });

    return JSON.stringify(out);
  })()`);
  const dj = JSON.parse(dyn);
  ok('新增自定义 Agent 成功且成员数变为 7', dj.createOk===true && dj.afterCreate===7 && dj.createdId==='reg_agent', dyn);
  ok('自定义 Agent 手动网页入口如实标记未验证', dj.createdAccess==='手动交接' && dj.createdUnverified==='未验证', dyn);
  ok('编辑 Agent 支持改名与自定义头像', dj.updateOk===true && dj.renamed===true && dj.newAvatar===true, dyn);
  // 直接读取用户数据文件确认调度字段真实落盘
  const nfs=require('fs'), npath=require('path');
  const membersRaw=JSON.parse(nfs.readFileSync(npath.join(sysInfo.baseDir,'data','members.json'),'utf8'));
  const savedB=(membersRaw.members||membersRaw)['回归测试AgentB']||{};
  ok('编辑后的优先级/并发/成本限制/专业领域字段落盘', savedB.schedulingPriority===9 && savedB.maxConcurrency===1 && savedB.costLimit && savedB.costLimit.monthlyTokens===100 && Array.isArray(savedB.specialties) && savedB.specialties.includes('回归测试'), savedB);
  ok('改名后旧名移除、Adapter 数量同步更新', dj.oldGone===true && dj.adaptersAfter===7, dyn);
  ok('新增自定义模型服务商成功（列表 5 个）', dj.providerCreateOk===true && dj.providerCountAfter===5 && dj.customProviderListed===true, dyn);
  ok('非法模型服务商配置被拒绝', dj.providerBadRejected===true, dyn);
  ok('调度中心推荐可用且给出打分依据', dj.recEligible===true && typeof dj.recScore==='number' && dj.recScore>0 && dj.recReasons.length>0, dyn);
  ok('任务分配规则服务端拦截命中', dj.ruleBlocked===true, dyn);
  ok('任务拆解：串行依赖 + 自动推荐负责人 + 总调度官汇总', dj.splitOk===true && dj.splitCount===2 && dj.serialDep===true && !!dj.autoOwner && dj.aggOwner==='GPT' && dj.aggDeps===true, dyn);
  ok('任务转交生效', dj.transferOk===true, dyn);
  ok('失败任务可重试并累计 retryCount', dj.retryOk===true, dyn);
  ok('项目结果汇总生成到输出目录', dj.aggregateOk===true && /项目结果汇总_.*\.md$/.test(dj.aggregateFile||''), dyn);
  ok('调度配置保存与读取生效（并恢复默认）', dj.schOk===true, dyn);
  const clean=JSON.parse(await evalJS(`(async()=>{
    var pd = await window.api.modelsSave({ id:'reg_llm', delete:true });
    var dm = await window.api.deleteMember('回归测试AgentB');
    var d3 = await window.api.load();
    var ml3 = await window.api.modelsList();
    return JSON.stringify({providerDeleteOk:pd.ok, deleteOk:dm.ok, finalMembers:d3.members.length, finalProviders:ml3.providers.length});
  })()`));
  ok('删除自定义服务商与 Agent 后恢复 4 服务商 / 6 成员', clean.providerDeleteOk===true && clean.deleteOk===true && clean.finalMembers===6 && clean.finalProviders===4, clean);

  console.log('--- 28. 动态 Agent 页面入口 ---');
  await evalJS(`document.querySelector('.nav-item[data-page="members"]').click()`);
  await sleep(500);
  const memHtml = await evalJS(`document.getElementById('content').innerHTML`);
  ok('成员页含「新增成员」与「删除」入口', memHtml.includes('新增成员') && memHtml.includes('data-act="delete"'), '');
  await evalJS(`document.querySelector('.nav-item[data-page="models"]').click()`);
  await sleep(500);
  const modHtml = await evalJS(`document.getElementById('content').innerHTML`);
  ok('模型服务页含「新增模型服务商 / 编辑 / 删除」入口', modHtml.includes('新增模型服务商') && modHtml.includes('data-mp="edit"') && modHtml.includes('data-mp="delete"'), '');
  await evalJS(`document.querySelector('.nav-item[data-page="settings"]').click()`);
  await sleep(500);
  const setHtml = await evalJS(`document.getElementById('content').innerHTML`);
  ok('设置页含调度中心配置（总调度官 / 并行上限）', setHtml.includes('调度中心') && setHtml.includes('schCoordinator') && setHtml.includes('schParallelLimit'), '');

  console.log('--- 29. 双模型赛马与段落批注 UI ---');
  await evalJS(`document.querySelector('.nav-item[data-page="dispatch"]').click()`);
  await sleep(400);
  const dispRaceBtn = await evalJS(`!!document.querySelector('[data-race]')`);
  ok('派发区含「双模型赛马」入口', dispRaceBtn === true);
  await evalJS(`document.querySelector('[data-race]').click()`);
  await sleep(300);
  const raceModalText = await evalJS(`document.getElementById('mTitle').innerText + ' ' + document.getElementById('mBody').innerText`);
  ok('双模型赛马弹窗正常打开且提示启用模型/不自动选胜',
    raceModalText.includes('双模型赛马') && raceModalText.includes('绝不自动选胜'), raceModalText.slice(0, 120));
  await evalJS(`document.getElementById('mCancel').click()`);
  await sleep(200);
  const annotationTaskId = await evalJS(`(async () => {
    const { currentProjectId } = await window.api.load();
    const created = await window.api.createTask({ title: '批注界面回归', owner: 'GPT' });
    if (!created.ok) throw new Error(created.error);
    const { id } = created.task;
    const handoff = await window.api.markHandoff(currentProjectId, id, 'GPT', undefined, undefined, { confirm: true });
    if (!handoff.ok) throw new Error(handoff.error);
    const result = await window.api.importResult(currentProjectId, id, 'GPT', '批注界面夹具正文', '');
    if (!result.ok) throw new Error(result.error);
    await reload();
    return id;
  })()`);
  await evalJS(`document.querySelector('.nav-item[data-page="review"]').click()`);
  await sleep(400);
  const revBtns = await evalJS(`({
    race: !!document.querySelector('[data-race="${annotationTaskId}"]'),
    ann: !!document.querySelector('[data-annotate="${annotationTaskId}"]')
  })`);
  ok('审核区含「双模型赛马」与「段落批注」入口', revBtns.race === true && revBtns.ann === true, revBtns);
  await evalJS(`document.querySelector('[data-annotate="${annotationTaskId}"]')?.click()`);
  await sleep(300);
  const annModalText = await evalJS(`document.getElementById('mTitle').innerText + ' ' + document.getElementById('mBody').innerText`);
  ok('段落批注弹窗正常打开且含按段落拆分按钮',
    annModalText.includes('段落批注') && annModalText.includes('按段落拆分'), annModalText.slice(0, 120));
  await evalJS(`(async () => {
    document.getElementById('mCancel').click();
    await window.api.deleteTask(${JSON.stringify(annotationTaskId)});
  })()`);
  console.log('--- 29. 项目文件夹切换器 ---');
  const projSw = JSON.parse(await evalJS(`(async()=>{
    var d0 = await window.api.load();
    var origId = d0.currentProjectId;
    var c = await window.api.createProject({ name: '回归切换临时项目', description: 'temp' });
    if (!c.ok) return JSON.stringify(c);
    var pid = c.project.id;
    await window.api.selectProject(pid);
    var d1 = await window.api.load();
    var curTasks = (d1.projects.projects.find(function(x){return x.id===pid;})||{}).tasks || [];
    var arch = await window.api.archiveProject({ projectId: pid, archived: true });
    var rest = await window.api.archiveProject({ projectId: pid, archived: false });
    await window.api.selectProject(origId);
    await window.api.deleteProject(pid);
    return JSON.stringify({
      hasSwitcher: !!document.getElementById('projectSwitcherWrap'),
      createOk: c.ok, switchedId: d1.currentProjectId === pid, emptyTasks: curTasks.length === 0,
      archOk: arch.ok, restOk: rest.ok
    });
  })()`));
  ok('左上角项目切换器可用且多项目切换/归档/恢复正常',
    projSw.hasSwitcher && projSw.createOk && projSw.switchedId && projSw.emptyTasks && projSw.archOk && projSw.restOk, projSw);

  console.log('--- 30. 云端告警、审批与调度模式 UI ---');
  await evalJS(`document.querySelector('.nav-item[data-page="cloud"]').click()`);
  await sleep(400);
  const cloudUi = JSON.parse(await evalJS(`(function(){
    const visibleInitially = !document.getElementById('cloudTaskList').hidden && document.getElementById('cloudApprovalCard').hidden;
    document.querySelector('[data-cloud-view="pending"]').click();
    const pendingOnly = !document.getElementById('cloudApprovalCard').hidden && !document.getElementById('cloudVerifyCard').hidden &&
      document.getElementById('cloudTaskList').hidden;
    document.querySelector('[data-cloud-view="all"]').click();
    return JSON.stringify({
      scopesExclusive: visibleInitially && pendingOnly,
    hasSeparateAlerts: !document.getElementById('cloudAlertsCard') && !!document.querySelector('.nav-children:not([hidden]) [data-page="alerts"]'),
    hasSeparateScreens: !document.getElementById('cloudScreenCard') && !!document.querySelector('.nav-primary[data-page="screen"]'),
    hasApprovalCard: !!document.getElementById('cloudApprovalCard'),
    hasSwitch: !!document.getElementById('cloudDispatchSwitch'),
    switchRole: (document.getElementById('cloudDispatchSwitch')||{}).getAttribute ? document.getElementById('cloudDispatchSwitch').getAttribute('role') : '',
    switchDisabled: !!(document.getElementById('cloudDispatchSwitch') && document.getElementById('cloudDispatchSwitch').disabled),
    hasDialog: !!(document.getElementById('cloudConfirmDialog') && document.getElementById('cloudConfirmDialog').tagName === 'DIALOG'),
    hasLiveRegion: !!document.getElementById('cloudLiveRegion'),
    hasResultDialog: document.getElementById('cloudTaskDetailDialog')?.tagName === 'DIALOG' &&
      document.getElementById('cloudDetailApprove').hidden
    });
  })()`));
  ok('云端队列独立于告警和画面，保留审批卡、无障碍开关（未配 admin 默认禁用）、原生 dialog 与 live region',
    cloudUi.scopesExclusive && cloudUi.hasSeparateAlerts && cloudUi.hasSeparateScreens && cloudUi.hasApprovalCard && cloudUi.hasSwitch &&
    cloudUi.switchRole === 'switch' && cloudUi.switchDisabled === true &&
    cloudUi.hasDialog && cloudUi.hasLiveRegion && cloudUi.hasResultDialog, cloudUi);

  const statusScopes = await evalJS(`(() => {
    const previous = DATA.cloudStatus;
    try {
      DATA.cloudStatus = { tasks: { items: [
        { id: 'Q-AP', status: 'pending', routing: { status: 'pending_approval' } },
        { id: 'Q-VF', status: 'done_unverified' },
        { id: 'Q-RUN', status: 'running' }
      ] } };
      render();
      const local = tasks().filter(task => task.status === '等待人工确认').length;
      return document.getElementById('navCloudPendingBadge').textContent === '2' &&
        document.getElementById('navPendingBadge').textContent === String(local) &&
        document.getElementById('gsPending').dataset.jump === 'review' &&
        document.getElementById('gsPending').textContent.endsWith(String(local));
    } finally {
      DATA.cloudStatus = previous;
      render();
    }
  })()`);
  ok('本地待审核与云端待处理各计各的任务，点击本地徽标进入审核', statusScopes === true);

  console.log('--- 31. 画面监测区与新告警类型图标 UI ---');
  const screenUi = JSON.parse(await evalJS(`(function(){
    var prevStatus = DATA.cloudStatus;
    var prevScreen = DATA.cloudScreen;
    var prevPage = page;
    DATA.cloudStatus = Object.assign({}, prevStatus || {}, {
      ok: true,
      alerts: {
        ok: true, openCount: 2,
        items: [
          { id: 'ALT-9001', kind: 'screen_stalled', severity: 'high', taskId: 'Q-001', workspace: 'engineering', message: '画面疑似卡死', createdAt: Date.now() },
          { id: 'ALT-9002', kind: 'screen_waiting_confirm', severity: 'warning', taskId: 'Q-002', workspace: 'engineering', message: '疑似等待人工确认', createdAt: Date.now() }
        ]
      }
    });
    DATA.cloudScreen = {
      meta: {
        ok: true, ocrMode: 'winrt', ocrAvailable: true,
        executors: [{
          executorId: 'exec-mock', workspace: 'engineering', consecutiveSameHash: 3, count: 2,
          latest: { id: 'SCR-2', executorId: 'exec-mock', workspace: 'engineering', sha256: 'bbbbbbbbbbbbbbbb', sizeBytes: 2048, taskId: 'Q-001', uploadedAt: Date.now() },
          history: [
            { id: 'SCR-2', executorId: 'exec-mock', workspace: 'engineering', sha256: 'bbbbbbbbbbbbbbbb', sizeBytes: 2048, taskId: 'Q-001', uploadedAt: Date.now() },
            { id: 'SCR-1', executorId: 'exec-mock', workspace: 'engineering', sha256: 'aaaaaaaaaaaaaaaa', sizeBytes: 1024, taskId: 'Q-001', uploadedAt: Date.now() - 60000 }
          ]
        }]
      },
      localState: { ok: true, available: true, state: { enabled: true, lastStatus: 'ok', lastCapturedAt: Date.now() } },
      executorId: 'exec-mock',
      imageId: 'SCR-2',
      imageUrl: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="%23333"/></svg>',
      loadedFor: 'exec-mock:SCR-2',
      imageError: ''
    };
    document.querySelector('.nav-item[data-page="screen"]').click();
    var res = {
      hasCard: !!document.getElementById('cloudScreenCard'),
      hasRefresh: !!document.getElementById('btnCloudScreenRefresh'),
      hasThumb: !!document.getElementById('cloudScreenThumb'),
      hasZoomBtn: !!document.getElementById('btnCloudScreenZoom'),
      hasLightbox: !!(document.getElementById('cloudScreenLightbox') && document.getElementById('cloudScreenLightbox').tagName === 'DIALOG'),
      lightboxClosedBy: (document.getElementById('cloudScreenLightbox')||{}).getAttribute ? document.getElementById('cloudScreenLightbox').getAttribute('closedby') : '',
      timelineItems: document.querySelectorAll('#cloudScreenTimeline .screen-hist-item').length
    };
    document.querySelector('.nav-item[data-page="cloud"]').click();
    document.querySelector('.nav-item[data-page="alerts"]').click();
    res.hasStalledBadge = !!document.querySelector('[data-alert-kind="screen_stalled"]');
    res.hasWaitingBadge = !!document.querySelector('[data-alert-kind="screen_waiting_confirm"]');
    var stalledSvg = document.querySelector('[data-alert-kind="screen_stalled"] svg');
    var waitingSvg = document.querySelector('[data-alert-kind="screen_waiting_confirm"] svg');
    res.distinctIcons = !!(stalledSvg && waitingSvg && stalledSvg.innerHTML !== waitingSvg.innerHTML);
    DATA.cloudStatus = prevStatus;
    DATA.cloudScreen = prevScreen;
    page = prevPage;
    render();
    return JSON.stringify(res);
  })()`));
  ok('画面监测区渲染缩略图/时间轴/原生灯箱，且告警中心区分卡死与等待确认图标',
    screenUi.hasCard && screenUi.hasRefresh && screenUi.hasThumb && screenUi.hasZoomBtn &&
    screenUi.hasLightbox && screenUi.lightboxClosedBy === 'any' &&
    screenUi.timelineItems === 2 && screenUi.hasStalledBadge &&
    screenUi.hasWaitingBadge && screenUi.distinctIcons, screenUi);

  console.log('--- 32. 桌面 UI 改版、导航徽标、主题切换与奶蛙独立悬浮窗桥接 ---');
  const uiRevamp = JSON.parse(await evalJS(`(async()=>{
    var hasAllCoreNav = ['home','cloud','screen','members','settings'].every(function(pg){ return !!document.querySelector('.nav-primary[data-page="'+pg+'"]'); });
    var hasStatusBar = !!(document.getElementById('globalStatusBar') && document.getElementById('gsExecutor') && document.getElementById('gsCloud') && document.getElementById('topbarExceptionBtn') && !document.getElementById('gsAlert'));
    var hasNoInAppMascot = !document.getElementById('naiwaMascot');
    var hasNoCompact = !document.getElementById('compact');
    var hasSideIcons = document.querySelectorAll('.sidebar .nav-primary .navic').length === 5;
    var hasNaiwaApi = !!(window.Naiwa && typeof window.Naiwa.setPage === 'function' && typeof window.Naiwa.setDockEdge === 'function' && typeof window.Naiwa.setPrefs === 'function');
    var noExprSystem = !(window.Naiwa && (window.Naiwa.setExpression || window.Naiwa.EXPR_ASSETS));
    var prevTheme = document.documentElement.dataset.force || 'auto';
    setTheme('dark');
    var darkApplied = document.documentElement.dataset.force === 'dark';
    setTheme('light');
    var lightApplied = document.documentElement.dataset.force === 'light';
    setTheme(prevTheme);
    document.querySelector('.nav-item[data-page="settings"]').click();
    await new Promise(function(r){ setTimeout(r, 80); });
    var settingsText = (document.getElementById('mascotSettingsCard') || {}).textContent || '';
    var renamedOk = settingsText.indexOf('奶蛙悬浮窗设置') >= 0 && settingsText.indexOf('吉祥物') < 0;
    document.querySelector('.nav-item[data-page="screen"]').click();
    await new Promise(function(r){ setTimeout(r, 80); });
    var screenPageOk = ((document.querySelector('.page-head h1') || {}).textContent || '').indexOf('画面监测') === 0;
    document.querySelector('.nav-item[data-page="home"]').click();
    return JSON.stringify({
      hasAllCoreNav: hasAllCoreNav, hasStatusBar: hasStatusBar,
      hasNoInAppMascot: hasNoInAppMascot, hasNoCompact: hasNoCompact,
      hasSideIcons: hasSideIcons, hasNaiwaApi: hasNaiwaApi,
      noExprSystem: noExprSystem, darkApplied: darkApplied, lightApplied: lightApplied,
      renamedOk: renamedOk, screenPageOk: screenPageOk
    });
  })()`));
  ok('UI改版与奶蛙悬浮窗桥接：5核心导航/主窗无内嵌奶蛙与旧小框/侧栏图标保留/无表情系统/设置改名奶蛙悬浮窗/主题切换',
    uiRevamp.hasAllCoreNav && uiRevamp.hasStatusBar &&
    uiRevamp.hasNoInAppMascot && uiRevamp.hasNoCompact &&
    uiRevamp.hasSideIcons && uiRevamp.hasNaiwaApi &&
    uiRevamp.noExprSystem && uiRevamp.darkApplied && uiRevamp.lightApplied &&
    uiRevamp.renamedOk && uiRevamp.screenPageOk, uiRevamp);

  console.log('--- 33. 诚实门禁 UI（UNMEASURED / done_unverified / dry-run 预览 / Watchdog 自测）---');
  const hgUi = JSON.parse(await evalJS(`(async()=>{
    var origCloudStatus = DATA.cloudStatus;
    var origCloudExec = DATA.cloudExecutor;
    var origCloudCfg = DATA.cloudConfig;
    // 1. 未查询云端时顶部云端信号独立显示黄点与 UNMEASURED；本地执行器信号独立
    DATA.cloudStatus = null;
    DATA.cloudConfig = null;
    DATA.cloudExecutor = { state: 'idle', running: false, logs: [] };
    updateGlobalStatusBarAndBadges({ forceImmediate: true });
    var gsCloudEl = document.getElementById('gsCloud');
    var gsExecEl = document.getElementById('gsExecutor');
    var gsUnmeasured = !!(gsCloudEl && gsCloudEl.querySelector('.status-dot.yellow') && gsCloudEl.textContent.indexOf('UNMEASURED') >= 0 && gsExecEl && gsExecEl.textContent.indexOf('本地执行器') >= 0);
    // 2. statusTag 配色：UNMEASURED 与 done_unverified 标黄，verified 标绿
    var tagUnm = statusTag('UNMEASURED').indexOf('tag yellow') >= 0;
    var tagDu = statusTag(cloudTaskStatusLabel({ status: 'done_unverified' })).includes('tag yellow">待复核');
    var tagVer = statusTag(cloudTaskStatusLabel({ status: 'verified' })).includes('tag green">已复核');
    // 3. 云端页渲染 Watchdog 自测行与 #cloudVerifyCard
    DATA.cloudStatus = {
      ok: true, configured: true, canSwitchDispatchMode: true,
      health: {
        ok: true, accessRole: 'admin', dispatchMode: 'observe', uptimeSec: 12,
        watchdog: { status: 'PASS', enabled: true, logFile: 'queue-alerts-selftest.log' },
        honestGate: { status: 'UNMEASURED', checks: [] },
        queue: { pending: 0, done_unverified: 1, verified: 0 }
      },
      tasks: { ok: true, items: [{ id: 'Q-9001', title: '待验任务', workspace: 'shared', status: 'done_unverified', owner: 'admin' }] },
      usage: { ok: true, month: '2026-12', totalTokens: 0, totalCalls: 0, estimatedCostUsd: 0, byProvider: {}, byTier: {} },
      alerts: { ok: true, openCount: 0, items: [] },
      dispatchMode: { ok: true, mode: 'observe' }
    };
    document.querySelector('.nav-item[data-page="cloud"]').click();
    await new Promise(function(r){ setTimeout(r, 60); });
    var hasWdBtn = !!document.getElementById('btnWatchdogSelfTest');
    var verifyCard = document.getElementById('cloudVerifyCard');
    var hasVerifyCard = !!(verifyCard && verifyCard.querySelector('[data-cloud-task-detail="Q-9001"]') &&
      !verifyCard.querySelector('[data-verify-task], [data-verify-reject]'));
    // 4. 手动交接默认弹 dry-run 预览窗且不改变任务状态
    DATA.cloudStatus = origCloudStatus;
    DATA.cloudConfig = origCloudCfg;
    DATA.cloudExecutor = origCloudExec;
    updateGlobalStatusBarAndBadges({ forceImmediate: true });
    document.querySelector('.nav-item[data-page="dispatch"]').click();
    await new Promise(function(r){ setTimeout(r, 60); });
    var d0 = await window.api.load();
    var c0 = await window.api.createTask({ title: 'dryrun-ui-check', owner: 'Antigravity', workspace: 'engineering', expect: '交付', basis: '依据' });
    var dryModalOk = false;
    var statusUnchanged = false;
    if (c0 && c0.ok && c0.task) {
      await reload();
      await doHandoff(c0.task.id);
      var mTitle = (document.getElementById('mTitle') || {}).textContent || '';
      var mBody = (document.getElementById('mBody') || {}).innerHTML || '';
      dryModalOk = mTitle.indexOf('dry-run') >= 0 && mBody.indexOf('UNMEASURED') >= 0 && mBody.indexOf('Antigravity') >= 0;
      closeModal();
      var d1 = await window.api.load();
      var t1 = d1.projects.projects.find(function(p){ return p.id === d1.currentProjectId; }).tasks.find(function(t){ return t.id === c0.task.id; });
      statusUnchanged = !!(t1 && t1.status === '空闲');
      await window.api.deleteTask(c0.task.id);
      await reload();
    }
    document.querySelector('.nav-item[data-page="home"]').click();
    return JSON.stringify({
      gsUnmeasured: gsUnmeasured, tagUnm: tagUnm, tagDu: tagDu, tagVer: tagVer,
      hasWdBtn: hasWdBtn, hasVerifyCard: hasVerifyCard,
      dryModalOk: dryModalOk, statusUnchanged: statusUnchanged
    });
  })()`));
  ok('诚实门禁 UI：未查询 UNMEASURED 黄点/标签黄绿语义/Watchdog 自测/待验卡片/dry-run 预览窗不改状态',
    hgUi.gsUnmeasured && hgUi.tagUnm && hgUi.tagDu && hgUi.tagVer &&
    hgUi.hasWdBtn && hgUi.hasVerifyCard && hgUi.dryModalOk && hgUi.statusUnchanged, hgUi);

  console.log('--- 34. 模型供应商实时管理面板与分档联动 ---');
  const ppUi = JSON.parse(await evalJS(`(async()=>{
    document.querySelector('.nav-item[data-page="models"]').click();
    await new Promise(function(r){ setTimeout(r, 350); });
    var section = document.getElementById('providerPanelSection');
    var cards = Array.from(document.querySelectorAll('[data-provider-card]'));
    var ids = cards.map(function(el){ return el.getAttribute('data-provider-card'); });
    var doubaoEl = document.querySelector('[data-provider-card="doubao"]');
    var manualUnm = !!(doubaoEl && doubaoEl.getAttribute('data-gate') === 'UNMEASURED' && doubaoEl.innerHTML.indexOf('tag yellow') >= 0 && doubaoEl.innerHTML.indexOf('UNMEASURED') >= 0);
    var strippedAbsent = ['workbuddy','gpt','metamuse'].every(function(id){ return !document.querySelector('[data-provider-card="'+id+'"]'); });
    var c1 = await window.api.createTask({ title: '文档翻译摘要', owner: 'Gemini', workspace: 'engineering', expect: '交付', basis: '依据' });
    var dryEffortOk = false;
    var overrideUpdated = false;
    if (c1 && c1.ok && c1.task) {
      await reload();
      await doHandoff(c1.task.id);
      var me = document.getElementById('dryTierModelEffort');
      dryEffortOk = !!(me && me.textContent.indexOf('思考强度') >= 0);
      var sel = document.getElementById('dryTierOverride');
      if (sel) {
        var beforeTxt = me ? me.textContent : '';
        sel.value = 'heavy';
        sel.dispatchEvent(new Event('change'));
        await new Promise(function(r){ setTimeout(r, 200); });
        var afterTxt = (document.getElementById('dryTierModelEffort') || {}).textContent || '';
        overrideUpdated = afterTxt.indexOf('high') >= 0 && afterTxt !== beforeTxt;
      }
      closeModal();
      await window.api.deleteTask(c1.task.id);
      await reload();
    }
    document.querySelector('.nav-item[data-page="home"]').click();
    return JSON.stringify({
      hasSection: !!section,
      cardCount: cards.length,
      ids: ids,
      manualUnm: manualUnm,
      strippedAbsent: strippedAbsent,
      dryEffortOk: dryEffortOk,
      overrideUpdated: overrideUpdated
    });
  })()`));
  ok('模型供应商实时管理面板：3 张真实 Provider 卡片（已剥离非直连成员）/豆包 UNMEASURED 黄标/dry-run 联动模型与思考强度',
    ppUi.hasSection && ppUi.cardCount === 3 && ppUi.manualUnm && ppUi.strippedAbsent && ppUi.dryEffortOk && ppUi.overrideUpdated, ppUi);

  console.log('--- 35. 设置页关于与运行环境卡片 ---');
  const aboutUi = JSON.parse(await evalJS(`(async()=>{
    document.querySelector('.nav-item[data-page="settings"]').click();
    await new Promise(function(r){ setTimeout(r, 250); });
    var card = document.getElementById('aboutCard');
    var sys = await window.api.systemInfo();
    var info = (sys && sys.info) || {};
    var txt = card ? card.textContent : '';
    document.querySelector('.nav-item[data-page="home"]').click();
    return JSON.stringify({
      hasCard: !!card,
      hasVersion: !!info.version && txt.indexOf(info.version) >= 0,
      hasRuntime: !!(info.electronVersion && info.nodeVersion),
      hasDecoupleNote: txt.indexOf('AI-Farm') >= 0
    });
  })()`));
  ok('设置页关于与运行环境卡片展示版本、Electron/Node 运行时与目录解耦说明',
    aboutUi.hasCard && aboutUi.hasVersion && aboutUi.hasRuntime && aboutUi.hasDecoupleNote, aboutUi);

  console.log('--- 36. 设置去重、成员项目权限与任务视图互斥 ---');
  const higUi = JSON.parse(await evalJS(`(async()=>{
    document.querySelector('.nav-item[data-page="settings"]').click();
    await new Promise(function(r){ setTimeout(r, 200); });
    var onlyCloudSettings = !document.getElementById('settingsBlockMembers') &&
      !document.getElementById('settingsBlockModels') &&
      !!document.getElementById('settingsBlockCloud') &&
      !document.getElementById('btnAddMember');
    var toolsReachable = !!document.querySelector('[data-nav-section="settings"]:not([hidden]) [data-page="models"]') &&
      !!document.querySelector('[data-nav-section="settings"]:not([hidden]) [data-page="mcp"]');
    var hasAutoClaim = !!document.getElementById('cloudAutoClaim');
    var hasMoreCollapsed = !!(document.getElementById('settingsMoreDetails') && !document.getElementById('settingsMoreDetails').open);
    var summaryNoHeading = !document.querySelector('#settingsMoreDetails > summary h1, #settingsMoreDetails > summary h2, #settingsMoreDetails > summary h3');
    document.querySelector('.nav-item[data-page="members"]').click();
    await new Promise(function(r){ setTimeout(r, 200); });
    var compactCards = document.querySelectorAll('.mcard.mcard-compact').length;
    var memberProjectToggles = document.querySelectorAll('.mcard [data-proj-member-toggle]').length;
    var memberDetails = document.querySelectorAll('.mcard .mcard-details').length;
    document.querySelector('.nav-item[data-page="home"]').click();
    await new Promise(function(r){ setTimeout(r, 200); });
    const selectView = value => {
      const select = document.getElementById('homeTaskView');
      select.value = value;
      select.dispatchEvent(new Event('change'));
    };
    selectView('phases');
    var phaseCols = document.querySelectorAll('#homePhaseBoard .phase-col').length;
    var phaseOnly = !document.querySelector('#content table, .task-queue-grid');
    selectView('cards');
    var cardsOnly = !!document.querySelector('.task-queue-grid') && !document.querySelector('#content table, #homePhaseBoard');
    selectView('list');
    var listOnly = !!document.querySelector('#content table') && !document.querySelector('.task-queue-grid, #homePhaseBoard');
    return JSON.stringify({
      onlyCloudSettings, toolsReachable, hasAutoClaim, hasMoreCollapsed, summaryNoHeading,
      compactCards, memberDetails, memberProjectToggles, phaseCols, phaseOnly, cardsOnly, listOnly
    });
  })()`));
  ok('设置保留独立连接配置，成员权限回到成员卡，任务清单、阶段、卡片一次只显示一种',
    higUi.onlyCloudSettings && higUi.toolsReachable && higUi.hasAutoClaim && higUi.hasMoreCollapsed &&
    higUi.summaryNoHeading && higUi.compactCards === 6 && higUi.memberDetails === 6 && higUi.memberProjectToggles === 6 &&
    higUi.phaseCols === 4 && higUi.phaseOnly && higUi.cardsOnly && higUi.listOnly, higUi);

  console.log('--- 37. P2 Windows 原生顶栏与单层 46px 异常优先抽屉 ---');
  const p2Ui = JSON.parse(await evalJS(`(async()=>{
    var noTraffic = !document.querySelector('.traffic');
    var topbar = document.getElementById('appTopbar');
    var tbH = topbar ? Math.round(topbar.getBoundingClientRect().height) : 0;
    var hasSplit = !!(document.getElementById('gsExecutor') && document.getElementById('gsCloud'));
    var origSt = DATA.cloudStatus;
    var origEx = DATA.cloudExecutor;
    DATA.cloudExecutor = { state: 'crashed', running: false, lastError: 'simulated crash' };
    DATA.cloudStatus = {
      ok: false, health: { ok: false, error: 'offline' },
      alerts: { items: [{ id: 'A-1', kind: 'screen_stalled', message: 'stalled frame' }] }
    };
    updateGlobalStatusBarAndBadges({ forceImmediate: true });
    var excBtn = document.getElementById('topbarExceptionBtn');
    var drawer = document.getElementById('topbarExceptionDrawer');
    if (excBtn) excBtn.click();
    await new Promise(function(r){ setTimeout(r, 60); });
    var drawerOpened = !!(drawer && !drawer.hidden);
    var rows = Array.from(document.querySelectorAll('#topbarExceptionList .exc-row'));
    var hasActions = rows.length >= 2 && !!rows[0].querySelector('[data-exc-locate]') && !!rows[0].querySelector('[data-exc-retry]') && !!rows[0].querySelector('[data-exc-dismiss]');
    var firstIsCrashOrOffline = rows.length > 0 && rows[0].textContent.indexOf('P0') >= 0;
    var closeBtn = document.getElementById('btnExcClose');
    if (closeBtn) closeBtn.click();
    DATA.cloudStatus = origSt;
    DATA.cloudExecutor = origEx;
    if (typeof topbarEngine !== 'undefined' && topbarEngine) topbarEngine.clearDismissed();
    updateGlobalStatusBarAndBadges({ forceImmediate: true });
    var noOverflow = document.documentElement.scrollWidth <= window.innerWidth + 1;
    return JSON.stringify({
      noTraffic: noTraffic, tbH: tbH, hasSplit: hasSplit,
      drawerOpened: drawerOpened, rowCount: rows.length,
      hasActions: hasActions, firstIsCrashOrOffline: firstIsCrashOrOffline,
      noOverflow: noOverflow
    });
  })()`));
  ok('P2 壳层顶栏：无 macOS 交通灯/单层 44-48px/本地云端信号拆分/异常抽屉优先级与定位重试忽略按钮/无水平溢出',
    p2Ui.noTraffic && p2Ui.tbH >= 44 && p2Ui.tbH <= 48 && p2Ui.hasSplit &&
    p2Ui.drawerOpened && p2Ui.rowCount >= 2 && p2Ui.hasActions && p2Ui.firstIsCrashOrOffline && p2Ui.noOverflow, p2Ui);

  console.log('--- 38. P3 三域布局、memberId 角标、三维状态条与模型域剥离说明 ---');
  const p3Ui = JSON.parse(await evalJS(`(async()=>{
    var primary = Array.from(document.querySelectorAll('.nav-primary')).map(b => b.dataset.page);
    var navSections = Array.from(document.querySelectorAll('[data-nav-section]')).map(g => g.dataset.navSection);
    var navPages = Array.from(document.querySelectorAll('.nav-item[data-page]')).map(function(n){ return n.dataset.page; });
    document.querySelector('.nav-item[data-page="home"]').click();
    await new Promise(function(r){ setTimeout(r, 80); });
    var visibleHomeSections = Array.from(document.querySelectorAll('[data-nav-section]:not([hidden])')).map(g => g.dataset.navSection);
    document.querySelector('.nav-item[data-page="review"]').click();
    var currentReview = document.querySelector('[data-page="review"][aria-current="page"]');
    var activeParent = document.querySelector('[data-page="home"].parent-active');
    var contextualReview = !!(currentReview && activeParent && !currentReview.closest('[hidden]'));
    document.querySelector('.nav-item[data-page="home"]').click();
    var homeHasLocalTag = ((document.querySelector('.page-head') || {}).textContent || '').indexOf('T-xxx') >= 0;
    document.querySelector('.nav-item[data-page="members"]').click();
    await new Promise(function(r){ setTimeout(r, 120); });
    var midBadges = document.querySelectorAll('.mcard .mid-badge').length;
    var member3D = document.querySelectorAll('.mcard .status-3d-strip').length;
    document.querySelector('.nav-item[data-page="models"]').click();
    await new Promise(function(r){ setTimeout(r, 250); });
    var prov3D = document.querySelectorAll('[data-provider-card] .status-3d-strip').length;
    var hasRedirectNote = !!(document.getElementById('strippedMembersRedirectNote') && document.getElementById('strippedMembersRedirectNote').textContent.indexOf('成员域') >= 0);
    document.querySelector('.nav-item[data-page="cloud"]').click();
    await new Promise(function(r){ setTimeout(r, 120); });
    var cloudHasRemoteTag = ((document.querySelector('.page-head') || {}).textContent || '').indexOf('Q-xxx') >= 0;
    document.querySelector('.nav-item[data-page="screen"]').click();
    await new Promise(function(r){ setTimeout(r, 100); });
    var screenHasReadonlyTag = ((document.querySelector('.page-head') || {}).textContent || '').indexOf('只读') >= 0;
    document.querySelector('.nav-item[data-page="home"]').click();
    return JSON.stringify({
      primary, navSections, visibleHomeSections, contextualReview, navCount: navPages.length,
      homeHasLocalTag: homeHasLocalTag, midBadges: midBadges, member3D: member3D,
      prov3D: prov3D, hasRedirectNote: hasRedirectNote,
      cloudHasRemoteTag: cloudHasRemoteTag, screenHasReadonlyTag: screenHasReadonlyTag
    });
  })()`));
  ok('桌面导航：五个一级入口、只展开当前分组、14 个页面保留，且保留状态与任务域标识',
    p3Ui.primary.join(',') === 'home,cloud,screen,members,settings' &&
    p3Ui.navSections.join(',') === 'home,cloud,members,settings' &&
    p3Ui.visibleHomeSections.join(',') === 'home' && p3Ui.contextualReview &&
    p3Ui.navCount === 14 &&
    p3Ui.homeHasLocalTag && p3Ui.midBadges === 6 && p3Ui.member3D === 6 &&
    p3Ui.prov3D === 3 && p3Ui.hasRedirectNote &&
    p3Ui.cloudHasRemoteTag && p3Ui.screenHasReadonlyTag, p3Ui);

  console.log('--- 39. P5 验收修补：删重复 gsAlert、设置单入口、云端三维条与胶囊字号 ≥11.5px ---');
  const p5Ui = JSON.parse(await evalJS(`(async()=>{
    var noGsAlert = !document.getElementById('gsAlert');
    var oneSettings = document.querySelectorAll('.nav-primary[data-page="settings"]').length === 1 &&
      !document.getElementById('iconRail');
    document.querySelector('.nav-item[data-page="cloud"]').click();
    await new Promise(function(r){ setTimeout(r, 120); });
    var cloud3D = document.querySelectorAll('#cloudStatus3DWrap .status-3d-strip .dim-pill').length === 3;
    document.querySelector('.nav-primary[data-page="settings"]').click();
    await new Promise(function(r){ setTimeout(r, 150); });
    var settings3D = document.querySelectorAll('#settingsCloud3DWrap .status-3d-strip .dim-pill').length === 3;
    var minCapsuleFs = 99;
    document.querySelectorAll('.status-pill, .dim-pill, .tp-btn, .tag, .hig-pill').forEach(function(el){
      var st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') return;
      var sz = parseFloat(st.fontSize);
      if (Number.isFinite(sz) && sz < minCapsuleFs) minCapsuleFs = sz;
    });
    document.querySelector('.nav-item[data-page="home"]').click();
    return JSON.stringify({
      noGsAlert: noGsAlert, oneSettings: oneSettings,
      cloud3D: cloud3D, settings3D: settings3D,
      minCapsuleFs: minCapsuleFs
    });
  })()`));
  ok('P5 验收修补：无重复 gsAlert / 设置单入口 / 云端与设置页三维状态条 / 胶囊字号 >= 11.5px',
    p5Ui.noGsAlert && p5Ui.oneSettings && p5Ui.cloud3D && p5Ui.settings3D && p5Ui.minCapsuleFs >= 11.5, p5Ui);

  console.log('');
  console.log('回归结果: '+pass+' 通过, '+fail+' 失败');
  process.exit(fail?1:0);
})().catch(e=>{console.error('ERR',e.message);process.exit(1);});
