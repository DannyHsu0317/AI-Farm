const {evalJS}=require('./cdp.js');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  let pass=0,fail=0;
  const ok=(n,c,x)=>{ if(c){pass++;console.log('  OK  '+n);} else {fail++;console.log('  FAIL '+n+(x!==undefined?' :: '+JSON.stringify(x):''));} };

  console.log('--- 多分辨率适配 ---');
  // 改窗口尺寸，验证无横向溢出、无文字裁剪
  for(const [w,h] of [[1040,660],[1280,720],[1400,860],[1920,1080]]){
    await evalJS(`window.resizeTo(${w},${h})`).catch(()=>{});
    await sleep(500);
    const r=await evalJS(`(function(){
      var doc=document.documentElement;
      var bodyFS=getComputedStyle(document.body).fontSize;
      var h1=getComputedStyle(document.querySelector('.page-head h1')).fontSize;
      var navic=getComputedStyle(document.querySelector('.navic')).width;
      var mimg=document.querySelector('.mcard .mimg');
      var clipped=0;
      document.querySelectorAll('.mcard .kv').forEach(function(k){ if(k.scrollWidth>k.clientWidth+2) clipped++; });
      var narrowCells=[].slice.call(document.querySelectorAll('td,th')).filter(function(e){return e.getBoundingClientRect().width<28;}).length;
      return JSON.stringify({
        overflowX: doc.scrollWidth>doc.clientWidth,
        bodyFS: bodyFS, h1: h1, navic: navic,
        mimg: mimg?getComputedStyle(mimg).width:'n/a',
        clippedKv: clipped, narrowCells: narrowCells,
        innerW: innerWidth
      });
    })()`);
    const j=JSON.parse(r);
    ok('宽度'+w+' 无横向溢出', j.overflowX===false, j);
    ok('宽度'+w+' 成员卡文字未裁剪', j.clippedKv===0, j);
    ok('宽度'+w+' 无过窄单元格', j.narrowCells===0, j);
  }

  console.log('--- 字号层级一致性 ---');
  // 切到成员页，成员名与键值行才存在
  await evalJS(`document.querySelector('.nav-item[data-page="members"]').click()`);
  await sleep(700);
  const fs=await evalJS(`(function(){
    var g=function(s){var e=document.querySelector(s);return e?parseFloat(getComputedStyle(e).fontSize):0;};
    return JSON.stringify({
      body:g('body'), h1:g('.page-head h1'), sec:g('.sec-title h2'),
      name:g('.mcard .mn'), body2:g('.kv'), xs:g('.hint'), badge:g('.nav-item .badge'),
      modalH3:g('.modal h3'), mono:g('.mono')
    });
  })()`);
  const f=JSON.parse(fs);
  // 层级：主标题(24) > 成员名(15) > 键值行(12.5) > 次要说明(11.5) > 角标(10)
  ok('字号层级递减', f.h1>f.name && f.name>f.body2 && f.body2>f.xs && f.xs>f.badge, f);
  ok('键值行比正文小（次要信息）', f.body2<f.body, f);
  ok('角标最小', f.badge<=f.xs, f);

  console.log('--- 主题色一致性 ---');
  const cl=await evalJS(`(function(){
    var a=document.querySelector('.nav-item.active');
    var b=document.querySelector('.btn.primary');
    return JSON.stringify({
      activeBg:getComputedStyle(a).backgroundColor,
      activeColor:getComputedStyle(a).color,
      primaryBg:b?getComputedStyle(b).backgroundColor:'',
      accent:getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      accentFill:getComputedStyle(document.documentElement).getPropertyValue('--accent-fill').trim()
    });
  })()`);
  const c=JSON.parse(cl);
  ok('选中项使用系统蓝淡底而非旧橄榄绿', c.activeBg.indexOf('0, 113, 227')>=0 || c.activeBg.indexOf('10, 132, 255')>=0, c);
  ok('主按钮使用系统蓝', c.primaryBg.indexOf('0, 113, 227')>=0 || c.primaryBg.indexOf('10, 120, 230')>=0 || c.primaryBg.indexOf('10, 132, 255')>=0, c);

  console.log('--- 图标与头像渲染完整性 ---');
  const im=await evalJS(`(function(){
    var out={};
    ['.navic','.mcard .mimg','.page-head .page-ic','.ui-icon'].forEach(function(sel){
      var e=document.querySelector(sel);
      out[sel]= e?getComputedStyle(e).width+'/'+getComputedStyle(e).height:'n/a';
    });
    var broken=[].slice.call(document.images).filter(function(i){return !i.complete||i.naturalWidth===0;}).length;
    var naiwaImgs=document.querySelectorAll('img[src*="assets/naiwa"]').length;
    var neutralAvatars=document.querySelectorAll('.member-avatar[data-avatar-kind="neutral"]').length;
    out.broken=broken; out.total=document.images.length; out.naiwaImgs=naiwaImgs; out.neutralAvatars=neutralAvatars;
    return JSON.stringify(out);
  })()`);
  const imj=JSON.parse(im);
  console.log('  图标尺寸:', im);
  ok('零破图且主窗口零 assets/naiwa 图片', imj.broken===0 && imj.naiwaImgs===0, imj);
  ok('成员页渲染中性头像组件', imj.neutralAvatars>=1, imj);

  console.log('');
  console.log('视觉一致性: '+pass+' 通过, '+fail+' 失败');
  process.exit(fail?1:0);
})().catch(e=>{console.error('ERR',e.message);process.exit(1);});
