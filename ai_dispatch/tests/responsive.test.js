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

  console.log('--- 主题色一致性与渲染态 WCAG AA 对比度 ---');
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
  ok('主按钮使用系统蓝', c.primaryBg.indexOf('0, 102, 204')>=0 || c.primaryBg.indexOf('0, 113, 227')>=0 || c.primaryBg.indexOf('10, 120, 230')>=0 || c.primaryBg.indexOf('10, 132, 255')>=0, c);

  // 在真实 Chromium 中测量浅色 / 深色模式计算后前景与 Alpha 合成背景对比度
  const measureContrastJS = `(function(){
    function parse(s){
      var m=String(s||'').match(/rgba?\\((\\d+(?:\\.\\d+)?),\\s*(\\d+(?:\\.\\d+)?),\\s*(\\d+(?:\\.\\d+)?)(?:,\\s*(\\d+(?:\\.\\d+)?))?\\)/);
      if(!m) return null;
      return {r:+m[1],g:+m[2],b:+m[3],a:m[4]===undefined?1:+m[4]};
    }
    function blend(f,b){ var a=f.a; return {r:f.r*a+b.r*(1-a),g:f.g*a+b.g*(1-a),b:f.b*a+b.b*(1-a),a:1}; }
    function bgOf(el){
      var chain=[];
      var cur=el;
      while(cur && cur!==document.documentElement){
        var c=parse(getComputedStyle(cur).backgroundColor);
        if(c && c.a>0) chain.push(c);
        cur=cur.parentElement;
      }
      var base=parse(getComputedStyle(document.body).backgroundColor)||{r:255,g:255,b:255,a:1};
      for(var i=chain.length-1;i>=0;i--) base=blend(chain[i],base);
      return base;
    }
    function lum(c){
      function ch(v){var s=v/255;return s<=0.03928?s/12.92:Math.pow((s+0.055)/1.055,2.4);}
      return 0.2126*ch(c.r)+0.7152*ch(c.g)+0.0722*ch(c.b);
    }
    function cr(f,b){ var l1=lum(f),l2=lum(b); return (Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05); }
    var probe=document.createElement('div');
    probe.style.cssText='position:fixed;left:-9999px;top:0;background:var(--card-bg);padding:8px;display:flex;gap:6px';
    probe.innerHTML='<span class="tag blue">蓝</span><span class="tag green">绿</span><span class="tag red">红</span><span class="tag orange">橙</span><span class="tag yellow">黄</span><span class="tag purple">紫</span><span class="dim-pill dim-pass"><span class="dim-k">配置</span><span class="dim-v">PASS</span></span>';
    document.body.appendChild(probe);
    var targets=[
      ['primary', document.querySelector('.btn.primary')],
      ['activeNav', document.querySelector('.nav-item.active')],
      ['tagBlue', probe.querySelector('.tag.blue')],
      ['tagGreen', probe.querySelector('.tag.green')],
      ['tagRed', probe.querySelector('.tag.red')],
      ['tagOrange', probe.querySelector('.tag.orange')],
      ['tagYellow', probe.querySelector('.tag.yellow')],
      ['tagPurple', probe.querySelector('.tag.purple')],
      ['dimPass', probe.querySelector('.dim-pill.dim-pass')],
      ['dimPassKey', probe.querySelector('.dim-pill.dim-pass .dim-k')]
    ];
    var out={};
    targets.forEach(function(pair){
      var el=pair[1];
      if(!el){ out[pair[0]]=0; return; }
      var bg=bgOf(el);
      var fg=parse(getComputedStyle(el).color);
      if(fg && fg.a<1) fg=blend(fg,bg);
      out[pair[0]]=fg?Number(cr(fg,bg).toFixed(2)):0;
    });
    probe.remove();
    return JSON.stringify(out);
  })()`;
  const origTheme = await evalJS(`localStorage.getItem('nb-theme')||'system'`);
  for (const mode of ['light', 'dark']) {
    await evalJS(`setTheme('${mode}')`);
    await sleep(250);
    const ratios = JSON.parse(await evalJS(measureContrastJS));
    const low = Object.entries(ratios).filter(([, v]) => v < 4.5);
    ok(`真实渲染 ${mode} 主题全部核心控件/标签对比度 >= 4.5:1`, low.length === 0, { ratios, low });
  }
  await evalJS(`setTheme(${JSON.stringify(origTheme)})`);
  await sleep(150);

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
