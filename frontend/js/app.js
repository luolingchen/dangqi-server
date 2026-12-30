(function(){
  "use strict";
  var store = window.__dangqi_cloud.store;
  function applyRemoteTheme(){
    try{
      var t=localStorage.getItem('wb_dangqi_theme');
      if(t==='warm'||t==='light'||t==='dark'){ document.documentElement.setAttribute('data-theme', t); updateThemeBtn(); }
    }catch(e){}
  }
  window.__dangqi_cloud.hooks.onPull = function(){ load(); applyRemoteTheme(); renderAll(); updateThemeBtn(); };
  var KEY='wb_dangqi_events', CAT_KEY='wb_dangqi_categories', CL_KEY='wb_dangqi_clients', PJ_KEY='wb_dangqi_projects';
  var CFG_META_KEY='wb_dangqi_cfg_lww';   // 配置类 LWW 时间戳：{categories:{added:{name:ts},deleted:{name:ts}},clients:…,projects:…}
  var cfgMeta={categories:{added:{},deleted:{}},clients:{added:{},deleted:{}},projects:{added:{},deleted:{}}};
  var events=[];
  var TRASH_KEY='wb_dangqi_trash', DELETED_KEY='wb_dangqi_deleted_ids';
  var trash=[];        // 软删除待恢复：[{...event, deletedAt}]（随快照跨端同步）
  var deletedIds=[];   // 永久删除 tombstone（{id, deletedAt}），用于云端跨端同步
  var RESTORED_KEY='wb_dangqi_restored_ids';
  var restoredIds=[];  // 从回收站恢复的记录（{id, restoredAt}）：restoredAt >= deletedAt 时覆盖 tombstone，跨端生效
  var TRASH_TTL=30*24*60*60*1000; // 回收站保留 30 天
  var categories=['拍摄','商演','会议','租赁'];
  var clientOptions=['温德姆','晨溪宴','吾悦星悦','直单客户'];
  var projectOptions=['婚礼跟拍','订婚','寿宴/生日宴'];
  var viewYear, viewMonth; // month 0-indexed
  var calAnim='';          // 切月方向动效：'' | 'prev' | 'next'
  var chartMode=(function(){ try{ return localStorage.getItem('wb_dangqi_chart_mode')==='real'?'real':'contract'; }catch(e){ return 'contract'; } })(); // 柱状图口径：'contract' 合同额(已收/未收) | 'real' 实收
  var editingId=null, formDate=null, formPayments=[];
  var WK=['一','二','三','四','五','六','日'];

  function todayStr(){
    var d=new Date();
    return pad(d.getFullYear())+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
  }
  function pad(n){return n<10?'0'+n:''+n;}
  function ymd(y,m,d){return y+'-'+pad(m+1)+'-'+pad(d);}
  function daysInMonth(y,m){return new Date(y,m+1,0).getDate();}
  // 纯文本金额（toast / confirm / 属性 / textContent / SVG 文本）：'¥12,000'
  function fmtMoneyText(n){
    var v=Number(n)||0;
    var s=v.toLocaleString('zh-CN',{minimumFractionDigits:0,maximumFractionDigits:2});
    return '¥'+s;
  }
  // HTML 金额：¥ 符号用 <span class="cur"> 略缩小一号，数字更突出（仅用于 innerHTML 场景）
  function fmtMoney(n){ return '<span class="cur">¥</span>'+fmtMoneyText(n).slice(1); }
  // 客户缩略名（日历角标用）：去掉称谓后缀后取前 2 个字（王女士→王，欧阳女士→欧阳，星河文化传媒→星河）
  function abbrClient(name){
    var s=String(name==null?'':name).replace(/\s+/g,'');
    if(!s)return '未名';
    var m=s.match(/^(.{1,2}?)(女士|先生|小姐|老师|师傅|老板|经理|总监|总)$/);
    if(m)s=m[1];
    return s.slice(0,2);
  }
  function fmtDateShort(s){
    // 走 normDate 归一化：脏数据（null/缺失/非法）不再抛 TypeError 中断整页渲染
    var n=normDate(s);
    if(!n)return '未设日期';
    var p=n.split('-');
    return p[1]+'月'+p[2]+'日';
  }

  // ---------- 存储 ----------
  function load(){
    try{
      var raw=localStorage.getItem(KEY);
      // 首次进入保持干净：不预置任何演示档期，界面为空台账（等用户自己新建/登录拉取）
      if(raw){events=JSON.parse(raw); if(!Array.isArray(events))events=[];}
      else {events=[];}
      events.forEach(migrateEvent);
    }catch(e){events=[];}
    try{
      var c=localStorage.getItem(CAT_KEY);
      if(c){var arr=JSON.parse(c); if(Array.isArray(arr)&&arr.length)categories=arr;}
    }catch(e){}
    try{
      var cl=localStorage.getItem(CL_KEY);
      if(cl){var a=JSON.parse(cl); if(Array.isArray(a)&&a.length)clientOptions=a;}
    }catch(e){}
    try{
      var pj=localStorage.getItem(PJ_KEY);
      if(pj){var a2=JSON.parse(pj); if(Array.isArray(a2)&&a2.length)projectOptions=a2;}
    }catch(e){}
    try{ var t=localStorage.getItem(TRASH_KEY); if(t){trash=JSON.parse(t); if(!Array.isArray(trash))trash=[];} }catch(e){}
    try{ var d=localStorage.getItem(DELETED_KEY); if(d){deletedIds=JSON.parse(d); if(!Array.isArray(deletedIds))deletedIds=[];} }catch(e){}
    try{ var rr=localStorage.getItem(RESTORED_KEY); if(rr){restoredIds=JSON.parse(rr); if(!Array.isArray(restoredIds))restoredIds=[];} }catch(e){}
    try{
      var cm=JSON.parse(localStorage.getItem(CFG_META_KEY)||'null');
      if(cm&&typeof cm==='object'){
        ['categories','clients','projects'].forEach(function(k){
          var src=(cm[k]&&typeof cm[k]==='object')?cm[k]:{};
          cfgMeta[k]={added:(src.added&&typeof src.added==='object')?src.added:{},deleted:(src.deleted&&typeof src.deleted==='object')?src.deleted:{}};
        });
      }
    }catch(e){}
    if(purgeTrashExpired()){ try{localStorage.setItem(TRASH_KEY,JSON.stringify(trash));}catch(e){} }
  }
  // 配置类 LWW 时间戳：新增/重命名写 added，删除写 deleted（重命名 = 旧名 deleted + 新名 added）
  function cfgStampAdded(type,name){ if(!name)return; if(!cfgMeta[type])cfgMeta[type]={added:{},deleted:{}}; cfgMeta[type].added[name]=Date.now(); }
  function cfgStampDeleted(type,name){ if(!name)return; if(!cfgMeta[type])cfgMeta[type]={added:{},deleted:{}}; cfgMeta[type].deleted[name]=Date.now(); }
  var _saveErrAt=0;
  function save(){
    try{
      localStorage.setItem(KEY,JSON.stringify(events));
      localStorage.setItem(CAT_KEY,JSON.stringify(categories));
      localStorage.setItem(CL_KEY,JSON.stringify(clientOptions));
      localStorage.setItem(PJ_KEY,JSON.stringify(projectOptions));
      localStorage.setItem(TRASH_KEY,JSON.stringify(trash));
      localStorage.setItem(DELETED_KEY,JSON.stringify(deletedIds));
      localStorage.setItem(RESTORED_KEY,JSON.stringify(restoredIds));
      localStorage.setItem(CFG_META_KEY,JSON.stringify(cfgMeta));
    }catch(err){
      // 隐私模式 / 配额耗尽：不再静默半写，也不让异常冒泡打断调用方（弹窗仍能正常收尾）
      notifySaveError(err);
      return false;
    }
    if(typeof store!=='undefined' && store && store.schedulePush) store.schedulePush();
    return true;
  }
  // 本地写入失败提示（8 秒节流，避免连续操作刷屏）
  function notifySaveError(err){
    var t=Date.now();
    if(t-_saveErrAt<8000)return;
    _saveErrAt=t;
    var quota=!!(err&&(err.name==='QuotaExceededError'||err.name==='NS_ERROR_DOM_QUOTA_REACHED'||err.code===22||err.code===1014));
    toast(quota?'本地存储已满，本次改动可能未保存，请立即「导出 JSON」备份':'浏览器禁止本地存储（无痕模式？），改动未保存，请立即「导出 JSON」备份','error');
  }
  // 注：首次进入不再预置演示档期（旧版 seed() 已移除），新用户进来是空台账
  function uid(){return 'e'+Date.now().toString(36)+Math.random().toString(36).slice(2,7);}
  function now(){return new Date().toISOString();}
  // 收款模型：payments 为多次收款记录；received 为已收合计；remaining 为待收
  function paymentsOf(e){return Array.isArray(e.payments)?e.payments:[];}
  function received(e){var s=0;paymentsOf(e).forEach(function(p){s+=Number(p.amount)||0;});return s;}
  function remaining(e){var a=Number(e.amount)||0;return Math.max(0,a-received(e));}
  function isFullySettled(e){var a=Number(e.amount)||0;if(a>0)return received(e)>=a;return received(e)>0;}
  function lastPay(e){var p=paymentsOf(e);return p.length?p[p.length-1]:null;}
  function settledAmt(e){return received(e);}
  // 收款口径（2026-12 调整）：只要还没收齐都算「待收款」——新建档期合同金额为 0 时同样显示待收款，
  // 后续在日历/台账/待办里点「收款」输入金额即可（0 金额档期收到任意金额后 isFullySettled 即为 true → 已收齐）。
  function needsCollect(e){return !isFullySettled(e);}
  // 状态短文案：已收齐 / 待收款
  function statusText(e){return isFullySettled(e)?'已收齐':'待收款';}
  // 带金额的待收文案（HTML）：未结且合同金额>0 → 「待收 ¥X」；合同金额为 0 → 「待收款」
  function pendingShortText(e){
    if(isFullySettled(e)) return '已收齐';
    return remaining(e)>0 ? ('待收 '+fmtMoney(remaining(e))) : '待收款';
  }
  // 同上，纯文本版（Canvas / 属性 / 文本节点）
  function pendingShortTextPlain(e){
    if(isFullySettled(e)) return '已收齐';
    return remaining(e)>0 ? ('待收 '+fmtMoneyText(remaining(e))) : '待收款';
  }
  // 约定回款日：缺省（旧数据）回退到拍摄日，保证升级前后逾期口径一致
  function dueDateOf(e){return normDate(e.dueDate)||normDate(e.date)||'';}
  function migrateEvent(e){
    if(!Array.isArray(e.payments)){
      if(e.isSettled){e.payments=[{amount:Number(e.settleAmount!=null?e.settleAmount:e.amount)||0,date:e.settleDate||e.date||todayStr()}];}
      else {e.payments=[];}
    }
    e.isSettled=isFullySettled(e);
    if(e.isSettled && !e.settleDate){var lp=lastPay(e);if(lp)e.settleDate=lp.date;}
    if(!normDate(e.dueDate)) e.dueDate=normDate(e.date)||'';
    return e;
  }

  // ---------- 工具 ----------
  function byDate(){
    var m={};
    events.forEach(function(e){(m[e.date]=m[e.date]||[]).push(e);});
    return m;
  }
  function parseDate(s){var p=String(s==null?'':s).split('-');return new Date(+p[0]||1970,+p[1]-1||0,+p[2]||1);}
  // 日期归一化：非法/缺失一律返回 ''；杜绝 parseDate(undefined) 抛错中断 renderAll 造成整页白屏
  function normDate(v){
    if(v==null)return '';
    var m=String(v).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if(!m)return '';
    var y=+m[1],mo=+m[2],d=+m[3];
    if(mo<1||mo>12||d<1||d>31)return '';
    var dt=new Date(y,mo-1,d);
    if(dt.getFullYear()!==y||dt.getMonth()!==mo-1||dt.getDate()!==d)return '';
    return y+'-'+(mo<10?'0':'')+mo+'-'+(d<10?'0':'')+d;
  }

  // 公历转农历（支持 1900-2100）
  (function(){
    var lunarInfo=[
      0x04bd8,0x04ae0,0x0a570,0x054d5,0x0d260,0x0d950,0x16554,0x056a0,0x09ad0,0x055d2,
      0x04ae0,0x0a5b6,0x0a4d0,0x0d250,0x1d255,0x0b540,0x0d6a0,0x0ada2,0x095b0,0x14977,
      0x04970,0x0a4b0,0x0b4b5,0x06a50,0x06d40,0x1ab54,0x02b60,0x09570,0x052f2,0x04970,
      0x06566,0x0d4a0,0x0ea50,0x06e95,0x05ad0,0x02b60,0x186e3,0x092e0,0x1c8d7,0x0c950,
      0x0d4a0,0x1d8a6,0x0b550,0x056a0,0x1a5b4,0x025d0,0x092d0,0x0d2b2,0x0a950,0x0b557,
      0x06ca0,0x0b550,0x15355,0x04da0,0x0a5d0,0x14573,0x052d0,0x0a9a8,0x0e950,0x06aa0,
      0x0aea6,0x0ab50,0x04b60,0x0aae4,0x0a570,0x05260,0x0f263,0x0d950,0x05b57,0x056a0,
      0x096d0,0x04dd5,0x04ad0,0x0a4d0,0x0d4d4,0x0d250,0x0d558,0x0b540,0x0b5a0,0x195a6,
      0x095b0,0x049b0,0x0a974,0x0a4b0,0x0b27a,0x06a50,0x06d40,0x0af46,0x0ab60,0x09570,
      0x04af5,0x04970,0x064b0,0x074a3,0x0ea50,0x06b58,0x055c0,0x0ab60,0x096d5,0x092e0,
      0x0c960,0x0d954,0x0d4a0,0x0da50,0x07552,0x056a0,0x0abb7,0x025d0,0x092d0,0x0cab5,
      0x0a950,0x0b4a0,0x0baa4,0x0ad50,0x055d9,0x04ba0,0x0a5b0,0x15176,0x052b0,0x0a930,
      0x07954,0x06aa0,0x0ad50,0x05b52,0x04b60,0x0a6e6,0x0a4e0,0x0d260,0x0ea65,0x0d530,
      0x05aa0,0x076a3,0x096d0,0x04bd7,0x04ad0,0x0a4d0,0x1d0b6,0x0d250,0x0d520,0x0dd45,
      0x0b5a0,0x056d0,0x055b2,0x049b0,0x0a577,0x0a4b0,0x0aa50,0x1b255,0x06d20,0x0ada0
    ];
    window.solarToLunar=function(y,m,d){
      if(y<1900||y>2100)return null;
      var base=new Date(1900,0,31);
      var target=new Date(y,m-1,d);
      var offset=Math.floor((target-base)/86400000);
      var i=1900, leap=0, temp=0;
      for(i=1900;i<2100&&offset>0;i++){
        temp=lYearDays(i);
        offset-=temp;
      }
      if(offset<0){offset+=temp; i--;}
      var year=i;
      leap=leapMonth(i);
      var isLeap=false;
      for(i=1;i<13&&offset>0;i++){
        if(leap>0&&i===leap+1&&isLeap===false){ i--; isLeap=true; temp=leapDays(year); }
        else{ temp=monthDays(year,i); }
        if(isLeap===true&&i===leap+1)isLeap=false;
        offset-=temp;
      }
      if(offset===0&&leap>0&&i===leap+1){
        if(isLeap){isLeap=false;} else {isLeap=true; i--;}
      }
      if(offset<0){offset+=temp; i--;}
      var month=i, day=offset+1;
      var cnNums=['零','一','二','三','四','五','六','七','八','九','十','十一','十二'];
      var cnDays=['初一','初二','初三','初四','初五','初六','初七','初八','初九','初十','十一','十二','十三','十四','十五','十六','十七','十八','十九','二十','廿一','廿二','廿三','廿四','廿五','廿六','廿七','廿八','廿九','三十'];
      var mText=cnNums[month]+'月';
      if(isLeap)mText='闰'+mText;
      return {year:year, month:month, day:day, text:mText+cnDays[day-1]};
    };
    function lYearDays(y){var i,sum=348;for(i=0x8000;i>0x8;i>>=1)sum+=(lunarInfo[y-1900]&i)?1:0;return sum+leapDays(y);}
    function leapDays(y){if(leapMonth(y))return ((lunarInfo[y-1900]&0x10000)?30:29); return 0;}
    function leapMonth(y){return lunarInfo[y-1900]&0xf;}
    function monthDays(y,m){return (lunarInfo[y-1900]&(0x10000>>m))?30:29;}
  })();

  // ---------- 今天要处理 ----------
  function renderToday(){
    var box=document.getElementById('today-list');
    var t=todayStr();
    var td=parseDate(t);
    var over=[],tod=[],soon=[];
    events.forEach(function(e){
      // 「今天要处理 / 临近未结」只统计有待收金额的档期：0 金额的待收款档期不按逾期/到期推送（需收款时到月历/台账里收）
      if(!needsCollect(e) || remaining(e)<=0)return;
      var due=dueDateOf(e); if(!due)return;
      var d=parseDate(due);
      if(due<t) over.push(e);
      else if(due===t) tod.push(e);
      else { var diff=Math.round((d-td)/86400000); if(diff<=7) soon.push(e); }
    });
    function item(e,cls){
      var rec=received(e), rem=remaining(e);
      var amtHtml='<div class="ti-amt c-amber">'+fmtMoney(rem)+'</div>';
      if(rec>0) amtHtml+='<div class="ti-sub">已收 '+fmtMoney(rec)+'</div>';
      var due=dueDateOf(e);
      var dueMeta=(due && due!==normDate(e.date))?' · 回款 '+fmtDateShort(due):'';
      return '<div class="titem '+cls+'">'+
        '<div class="ti-main"><div class="ti-title">'+esc(e.project)+'</div>'+
        '<div class="ti-meta">'+fmtDateShort(e.date)+' · '+esc(e.client)+' · '+esc(e.category)+dueMeta+'</div></div>'+
        amtHtml+
        '<button class="tbtn" data-collect="'+e.id+'">收款</button></div>';
    }
    var html='';
    if(over.length){
      html+='<div class="tgroup collapsible'+(overdueCollapsed?' collapsed':'')+'">'
        +'<div class="tlabel toggle" data-toggle-over><span><span class="dot over"></span>逾期未完成（'+over.length+'）</span>'
        +'<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></div>'
        +'<div class="tgroup-body">'+over.map(function(e){return item(e,'over');}).join('')+'</div>'
        +'</div>';
    }
    if(tod.length){
      html+='<div class="tgroup collapsible'+(todayCollapsed?' collapsed':'')+'">'
        +'<div class="tlabel toggle" data-toggle-tod><span><span class="dot tod"></span>今天待办（'+tod.length+'）</span>'
        +'<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></div>'
        +'<div class="tgroup-body">'+tod.map(function(e){return item(e,'tod');}).join('')+'</div>'
        +'</div>';
    }
    if(soon.length){
      html+='<div class="tgroup collapsible'+(soonCollapsed?' collapsed':'')+'">'
        +'<div class="tlabel toggle" data-toggle-soon><span><span class="dot soon"></span>7天内将到期（'+soon.length+'）</span>'
        +'<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></div>'
        +'<div class="tgroup-body">'+soon.map(function(e){return item(e,'soon');}).join('')+'</div>'
        +'</div>';
    }
    if(!over.length&&!tod.length&&!soon.length){
      html='<div class="empty-hint">暂无待处理档期，点下方月历日期可新建。</div>';
    }
    box.innerHTML=html;

    // 摘要条（一行）
    var tbox=document.getElementById('today-box');
    var sumText=document.getElementById('today-sum-text');
    var sumAmt=document.getElementById('today-sum-amt');
    var pending=over.concat(tod,soon);
    if(!pending.length){
      tbox.setAttribute('data-empty','1');
      tbox.classList.remove('open');
      document.getElementById('today-toggle').setAttribute('aria-expanded','false');
      sumText.textContent='今天要处理 · 暂无待办';
      sumAmt.textContent='';
    }else{
      tbox.removeAttribute('data-empty');
      var seg=[];
      if(over.length) seg.push('<b class="c-red">逾期 '+over.length+'</b>');
      if(tod.length) seg.push('<b class="c-accent">今日 '+tod.length+'</b>');
      if(soon.length) seg.push('<b class="c-amber">7日内 '+soon.length+'</b>');
      sumText.innerHTML=seg.join(' · ');
      sumAmt.textContent='待收 '+fmtMoneyText(pending.reduce(function(s,e){return s+remaining(e);},0));
    }
    var sumBtn=document.getElementById('today-toggle');
    if(sumBtn&&!sumBtn.dataset.bound){
      sumBtn.dataset.bound='1';
      sumBtn.onclick=function(){
        var tb=document.getElementById('today-box');
        if(tb.getAttribute('data-empty')==='1')return;
        var on=tb.classList.toggle('open');
        sumBtn.setAttribute('aria-expanded',on?'true':'false');
      };
    }
    var btns=box.querySelectorAll('[data-collect]');
    btns.forEach(function(b){b.onclick=function(){openCollect(b.getAttribute('data-collect'));};});
    var tog=box.querySelector('[data-toggle-over]');
    if(tog) tog.onclick=function(){overdueCollapsed=!overdueCollapsed;tog.closest('.tgroup').classList.toggle('collapsed');};
    var togT=box.querySelector('[data-toggle-tod]');
    if(togT) togT.onclick=function(){todayCollapsed=!todayCollapsed;togT.closest('.tgroup').classList.toggle('collapsed');};
    var togS=box.querySelector('[data-toggle-soon]');
    if(togS) togS.onclick=function(){soonCollapsed=!soonCollapsed;togS.closest('.tgroup').classList.toggle('collapsed');};
  }
  var overdueCollapsed=true, todayCollapsed=true, soonCollapsed=true;
  var settleTargetId=null;
  function openCollect(id){
    var e=events.find(function(x){return x.id===id;});
    if(!e)return;
    settleTargetId=id;
    var rec=received(e), rem=remaining(e);
    document.getElementById('settle-info').innerHTML=
      '<div class="si-row"><span>项目</span><b>'+esc(e.project)+'</b></div>'+
      '<div class="si-row"><span>客户</span><b>'+esc(e.client)+'</b></div>'+
      (dueDateOf(e)!==normDate(e.date)?'<div class="si-row"><span>约定回款日</span><b>'+dueDateOf(e)+'</b></div>':'')+
      '<div class="si-row"><span>合同金额</span><b class="c-amber">'+fmtMoney(e.amount)+'</b></div>'+
      '<div class="si-row"><span>已收</span><b class="c-green">'+fmtMoney(rec)+'</b></div>'+
      '<div class="si-row"><span>待收</span><b class="c-amber">'+(rem>0?fmtMoney(rem):'待收款（金额未定）')+'</b></div>';
    var inp=document.getElementById('settle-amount-input');
    inp.value=(rem>0?rem:'');
    inp.placeholder=rem>0?'0.00':'请输入本次收款金额';
    inp.classList.remove('invalid');
    document.getElementById('settle-amount-err').style.display='none';
    document.getElementById('settle-date-input').value=todayStr();
    openOverlay('settle-mask','#settle-amount-input');
    document.getElementById('settle-mask').style.display='flex';
    setTimeout(function(){inp.focus();},50);
  }
  function closeSettleModal(){closeOverlay('settle-mask');document.getElementById('settle-mask').style.display='none';settleTargetId=null;}
  function confirmSettle(){
    var e=events.find(function(x){return x.id===settleTargetId;});
    if(!e)return;
    var amt=Number(document.getElementById('settle-amount-input').value);
    var err=document.getElementById('settle-amount-err');
    if(!(amt>0)){err.style.display='block';return;}
    var date=document.getElementById('settle-date-input').value||todayStr();
    e.payments.push({amount:amt,date:date});
    e.settleDate=e.isSettled?e.settleDate:date;
    e.isSettled=isFullySettled(e);
    if(e.isSettled)e.settleDate=lastPay(e)?lastPay(e).date:e.settleDate;
    e.updatedAt=now();
    save();closeSettleModal();renderAll();
    toast('已收款 '+fmtMoneyText(amt));
  }

  // ---------- 日历 ----------
  function renderCalHead(){
    document.getElementById('ym-label').textContent=viewYear+'年'+pad(viewMonth+1)+'月';
    var pt=document.getElementById('print-title-cal');
    if(pt) pt.textContent=viewYear+'年'+pad(viewMonth+1)+'月 日程表 · 档期记录工作台';
  }
  // 农历格文字：初一显示月份名（如「冬月」「闰四月」），其余显示日名（初二…三十）
  function lunarCell(y,m,d){
    try{
      var lu=solarToLunar(y,m,d);
      if(!lu) return {label:'', first:false, full:''};
      if(lu.day===1) return {label:lu.text.replace(/初一$/,''), first:true, full:lu.text};
      return {label:lu.text.slice(-2), first:false, full:lu.text};
    }catch(e){ return {label:'', first:false, full:''}; }
  }
  function renderCal(){
    var wk=document.getElementById('weekdays');
    wk.innerHTML=WK.map(function(w){return '<div>'+w+'</div>';}).join('');
    var grid=document.getElementById('cal-grid');
    var first=new Date(viewYear,viewMonth,1);
    var startDay=(first.getDay()+6)%7; // Monday=0
    var daysIn=new Date(viewYear,viewMonth+1,0).getDate();
    var prevDays=new Date(viewYear,viewMonth,0).getDate();
    var cells=[];
    for(var i=startDay-1;i>=0;i--) cells.push({d:prevDays-i,m:viewMonth-1,other:true});
    for(var d=1;d<=daysIn;d++) cells.push({d:d,m:viewMonth,other:false});
    var tail=7-(cells.length%7); if(tail===7)tail=0;
    for(var k=1;k<=tail;k++) cells.push({d:k,m:viewMonth+1,other:true});
    var map=byDate();
    var t=todayStr();
    var html='';
    var ctip0=document.getElementById('cal-tip'); if(ctip0) ctip0.hidden=true;
    cells.forEach(function(c){
      var m=c.m, y=viewYear;
      if(m<0){m=11;y--;} if(m>11){m=0;y++;}
      var dateStr=ymd(y,m,c.d);
      var isToday=dateStr===t;
      var cls='cell'+(c.other?' other':'')+(isToday?' today':'');
      var evs=(!c.other&&map[dateStr])?map[dateStr]:null;
      // 同格双显：上排公历大字（保持原字号居中）+ 下排农历小字（初一显示月份名）
      var lu=lunarCell(y,m+1,c.d);
      var inner='<span class="cell-date" title="公历 '+dateStr+(lu.full?(' · 农历 '+lu.full):'')+'">'+
        '<span class="dnum">'+c.d+'</span>'+
        (lu.label?('<span class="lunar-txt'+(lu.first?' lunar-first':'')+'">'+esc(lu.label)+'</span>'):'')+
        '</span>';
      if(evs){
        // 只有「真正收齐」才标绿；合同金额为 0（待收款）或尚有未结款的，一律按「有档期」暖橙色显示
        var allSettled=evs.every(function(e){return isFullySettled(e);});
        cls+=(allSettled?' all-settled':' has-events');
        var dayAmt=0;
        evs.forEach(function(e){dayAmt+=e.amount;});
        var maxA=maxDayAmount(viewYear,viewMonth);
        var density=maxA?Math.min(1,dayAmt/maxA):0;
        var heatCls = density===0?'':(density<0.34?'h-green':(density<0.67?'h-amber':'h-red'));
        // 角标 = 客户缩略名（多人时最多显示前两个，用 / 连接，超出用 … 省略；title 里放完整名单）
        var custNames=evs.map(function(e){return abbrClient(e.client);});
        var custLabel=custNames.slice(0,2).join('/')+(custNames.length>2?'…':'');
        inner+='<span class="cust-tag" title="'+esc(evs.map(function(e){return (e.client||'')+' · '+(e.project||'');}).join('；'))+'">'+esc(custLabel)+'</span>';
        if(density>0) inner+='<div class="heat-bar"><span class="'+heatCls+'" style="width:'+Math.round(density*100)+'%"></span></div>';
      }
      var ariaText=(m+1)+'月'+c.d+'日'+(isToday?' 今天':'')+(lu.full?' 农历'+lu.full:'')+(evs?('，'+evs.length+' 条档期'):'')+(c.other?'（非本月）':'');
      html+='<div class="'+cls+'" tabindex="0" role="button" aria-label="'+esc(ariaText)+'" data-date="'+dateStr+'" data-other="'+c.other+'">'+inner+'</div>';
    });
    grid.innerHTML=html;
    // 空状态：还没有任何档期时显示引导卡（仍保留月历可点选日期）
    var ce=document.getElementById('cal-empty');
    if(ce) ce.hidden=events.length>0;
    // 切月方向动效
    if(calAnim){
      var dir=calAnim; calAnim='';
      grid.classList.remove('cal-in-next','cal-in-prev');
      void grid.offsetWidth;
      grid.classList.add(dir==='next'?'cal-in-next':'cal-in-prev');
      grid.addEventListener('animationend',function h(){ grid.classList.remove('cal-in-next','cal-in-prev'); grid.removeEventListener('animationend',h); });
    }
    grid.querySelectorAll('.cell').forEach(function(cell){
      if(cell.getAttribute('data-other')==='true'){
        // 非本月空格子：点击跳转到对应月份（视觉提示为可交互）
        cell.onclick=function(){
          var p=cell.getAttribute('data-date').split('-');
          viewYear=+p[0]; viewMonth=(+p[1])-1;
          renderAll();
        };
        cell.onkeydown=function(ev){if(ev.key==='Enter'){var p=cell.getAttribute('data-date').split('-');viewYear=+p[0];viewMonth=(+p[1])-1;renderAll();}};
        return;
      }
      cell.onclick=function(){openDrawer(cell.getAttribute('data-date'));};
      cell.onkeydown=function(ev){if(ev.key==='Enter')openDrawer(cell.getAttribute('data-date'));};
    });
  }

  // ---------- 统计 ----------
  function maxDayAmount(y,m){var max=0;var sum={};events.forEach(function(e){var d=parseDate(e.date);if(d.getFullYear()===y&&d.getMonth()===m){sum[e.date]=(sum[e.date]||0)+e.amount;if(sum[e.date]>max)max=sum[e.date];}});return max;}
  // 口径：total = 应收（合同额口径，保留 max(合同额, 实收) 以兼容「只填收款不填金额」的旧单）；
  //       settled = 实收（已到账）；real 与 settled 同值，显式字段名供卡片 headline 使用（用户拍板：收入按实收口径）
  function monthStats(y,m){
    var total=0,settled=0,un=0,cnt=0,cntSettled=0,cntUn=0;
    events.forEach(function(e){
      var d=parseDate(e.date);
      if(d.getFullYear()===y&&d.getMonth()===m){
        cnt++;
        var amt=Math.max(Number(e.amount)||0, received(e));
        total+=amt; settled+=received(e); un+=Math.max(0,amt-received(e));
        if(needsCollect(e)) cntUn++; else cntSettled++;
      }
    });
    return {cnt:cnt,total:total,settled:settled,real:settled,un:un,cntSettled:cntSettled,cntUn:cntUn,rate:total?Math.round(settled/total*100):0};
  }
  function yearStats(y){
    var total=0,settled=0,un=0;
    events.forEach(function(e){
      var d=parseDate(e.date);
      if(d.getFullYear()===y){var amt=Math.max(Number(e.amount)||0, received(e)); total+=amt; settled+=received(e); un+=Math.max(0,amt-received(e));}
    });
    return {total:total,settled:settled,real:settled,un:un};
  }
  function globalStats(){
    var total=0,settled=0,un=0;
    events.forEach(function(e){var amt=Math.max(Number(e.amount)||0, received(e)); total+=amt; settled+=received(e); un+=Math.max(0,amt-received(e));});
    return {cnt:events.length,total:total,settled:settled,real:settled,un:un};
  }
  function renderStats(){
    var ms=monthStats(viewYear,viewMonth);
    var ys=yearStats(viewYear);
    var gs=globalStats();
    var rate=gs.total?Math.round(gs.settled/gs.total*100):0;
    var pm=viewMonth===0?monthStats(viewYear-1,11):monthStats(viewYear,viewMonth-1);
    var py=yearStats(viewYear-1);
    var g=document.getElementById('stats-grid');
    // 分层：2 张主卡（当月实收 / 当年实收，带环比/同比）+ 4 张次卡（保持 #stats-grid 直接子元素均为 .stat）
    g.innerHTML=
      statCard('当月实收',fmtMoney(ms.real),'合同 <span>'+fmtMoney(ms.total)+'</span> · 未结 <span class="c-amber">'+fmtMoney(ms.un)+'</span>', '', 'stat-main', deltaHtml(ms.real,pm.real,'上月'))+
      statCard(viewYear+'年实收',fmtMoney(ys.real),'合同 <span>'+fmtMoney(ys.total)+'</span> · 未结 <span class="c-amber">'+fmtMoney(ys.un)+'</span>', '', 'stat-main', deltaHtml(ys.real,py.real,'去年'))+
      statCard('当月档期',ms.cnt+' 条','当月 '+viewYear+'年'+pad(viewMonth+1)+'月 · 已结 '+ms.cntSettled+' / 待收 '+ms.cntUn)+
      statCard('累计实收',fmtMoney(gs.real),'合同 <span>'+fmtMoney(gs.total)+'</span> · 未结 <span class="c-amber">'+fmtMoney(gs.un)+'</span>')+
      statCard('累计结账率',rate+'%','实收 / 应收',rate>=70?'c-green':'c-amber')+
      statCard('当年档期数',yearCnt(viewYear)+' 条',viewYear+'年');
    var yl=document.getElementById('stat-year-label');
    if(yl) yl.textContent=viewYear+'年';
    // 空状态：没有任何档期时只显示引导卡，隐藏 0 值卡片与空图表
    var hasData=events.length>0;
    var se=document.getElementById('stat-empty'); if(se) se.hidden=hasData;
    g.style.display=hasData?'':'none';
    document.querySelectorAll('#panel-stat .chart-card').forEach(function(c){ c.style.display=hasData?'':'none'; });
    renderChart();
    renderMonthCounts();
    renderUnsettled();
  }

  // ---------- 未结账单（统计页：跨全部年份列出所有未收齐档期，含合同金额 0 的「金额未定」） ----------
  var ugCollapsed={over:false,soon:false,tbd:false}, ugExpanded={over:false,soon:false,tbd:false};
  var UG_PREVIEW=5, UG_COLLAPSE_AFTER=15;
  // 未结账单数据：只列截至今天（含今天）已到期/已发生的未收齐档期；分三组并排序（页面与导出图片共用）
  function unsettledData(){
    var t=todayStr();
    var over=[],soon=[],tbd=[];
    events.forEach(function(e){
      if(!needsCollect(e)) return;              // 已收齐不列
      if(remaining(e)<=0){
        // 合同金额 0 的待收款 → 金额未定；档期日期在未来的不显示
        if(normDate(e.date)>t) return;
        tbd.push(e); return;
      }
      var due=dueDateOf(e);
      if(due>t) return;                         // 只列截至今天（含今天）已到期的：未来回款日不显示
      if(due<t) over.push(e); else soon.push(e); // due===today → 今天到期
    });
    over.sort(function(a,b){ return overdueDays(b)-overdueDays(a); });
    soon.sort(function(a,b){ var da=dueDateOf(a), db=dueDateOf(b); return da<db?-1:(da>db?1:0); });
    tbd.sort(function(a,b){ return normDate(a.date)<normDate(b.date)?-1:(normDate(a.date)>normDate(b.date)?1:0); });
    var sumOver=0,sumSoon=0;
    over.forEach(function(e){sumOver+=remaining(e);});
    soon.forEach(function(e){sumSoon+=remaining(e);});
    var cnt=over.length+soon.length+tbd.length;
    var metaText=cnt?('共 '+cnt+' 笔 · 待收 '+fmtMoneyText(sumOver+sumSoon)+(tbd.length?' · 另有 '+tbd.length+' 笔金额未定':'')):'';
    return {over:over,soon:soon,tbd:tbd,sumOver:sumOver,sumSoon:sumSoon,cnt:cnt,metaText:metaText};
  }
  function renderUnsettled(){
    var card=document.getElementById('unsettled-card'); if(!card) return;
    var box=document.getElementById('unsettled-list'), meta=document.getElementById('unsettled-meta');
    var exBtn=document.getElementById('ug-export');
    if(!events.length){ card.style.display='none'; box.innerHTML=''; if(meta) meta.textContent=''; if(exBtn) exBtn.hidden=true; return; }
    card.style.display='';
    var ud=unsettledData();
    var over=ud.over, soon=ud.soon, tbd=ud.tbd, sumOver=ud.sumOver, sumSoon=ud.sumSoon, cnt=ud.cnt;
    if(exBtn) exBtn.hidden=!cnt;
    if(!cnt){
      meta.textContent='';
      box.innerHTML='<div class="ug-empty">截至今天没有未结账单</div>';
      return;
    }
    meta.textContent=ud.metaText;
    // 精简行：只显示 日期 · 客户 · 金额（+ 收款按钮）
    // 日期：已逾期/待收款组看约定回款日，金额未定组看档期日期；金额：待收余额，0 元档期显示「金额未定」
    // 项目 / 档期 / 合同 / 已收 / 待收 等完整信息放进行 title（悬停提示）与 aria-label / 编辑表单
    function rowHtml(e,kind){
      var dd=normDate(e.date), due=dueDateOf(e), rec=received(e), rem=remaining(e);
      var headDate=(kind==='tbd')?dd:due;
      var amt=kind==='tbd'
        ? '<span class="ug-amt tbd">金额未定</span>'
        : '<span class="ug-amt c-amber">'+fmtMoney(rem)+'</span>';
      var tip=e.client+' · '+e.project+' · 档期 '+(dd||'—')+' · 回款 '+(due||'—')+' · 合同 '+fmtMoneyText(e.amount)+' · 已收 '+fmtMoneyText(rec)+' · '+(kind==='tbd'?'金额未定':'待收 '+fmtMoneyText(rem));
      var aria='编辑 '+e.client+' '+e.project+(kind==='tbd'?'（金额未定）':('，待收 '+fmtMoneyText(rem)));
      return '<div class="ug-row" data-uid="'+e.id+'" tabindex="0" role="button" aria-label="'+esc(aria)+'" title="'+esc(tip)+'">'+
        '<span class="ug-date">'+esc(headDate||'—')+'</span>'+
        '<span class="ug-client">'+esc(e.client)+'</span>'+
        amt+
        '<button class="ug-collect" type="button" data-ug-collect="'+e.id+'">收款</button>'+
      '</div>';
    }
    function groupHtml(key,name,dotCls,list,sub){
      var collapsed=!!ugCollapsed[key];
      var expanded=!!ugExpanded[key];
      var showAll=list.length<=UG_COLLAPSE_AFTER;
      var limit=(showAll||expanded)?list.length:UG_PREVIEW;
      var rows=list.slice(0,limit).map(function(e){return rowHtml(e,key);}).join('');
      var more='';
      if(!showAll) more='<button class="ug-more" type="button" data-ug-more="'+key+'">'+(expanded?'收起（只看前 '+UG_PREVIEW+' 条）':'展开全部 '+list.length+' 条')+'</button>';
      return '<div class="ug-group'+(collapsed?' collapsed':'')+'" data-ug-group-wrap="'+key+'">'+
        '<button class="ug-head" type="button" data-ug-group="'+key+'" aria-expanded="'+(collapsed?'false':'true')+'">'+
          '<span class="ug-dot '+dotCls+'"></span><span class="ug-name">'+name+'</span><span class="ug-sub">'+sub+'</span>'+
          '<svg class="ug-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>'+
        '</button>'+
        '<div class="ug-body">'+rows+more+'</div>'+
      '</div>';
    }
    var html='';
    if(over.length) html+=groupHtml('over','已逾期','over',over,over.length+' 笔 · 待收 '+fmtMoneyText(sumOver));
    if(soon.length) html+=groupHtml('soon','今天到期','soon',soon,soon.length+' 笔 · 待收 '+fmtMoneyText(sumSoon));
    if(tbd.length) html+=groupHtml('tbd','金额未定','tbd',tbd,tbd.length+' 笔 · 合同 ¥0');
    box.innerHTML=html;
    box.querySelectorAll('[data-ug-group]').forEach(function(b){
      b.onclick=function(){ var k=b.getAttribute('data-ug-group'); ugCollapsed[k]=!ugCollapsed[k]; renderUnsettled(); };
    });
    box.querySelectorAll('[data-ug-more]').forEach(function(b){
      b.onclick=function(ev){ ev.stopPropagation(); var k=b.getAttribute('data-ug-more'); ugExpanded[k]=!ugExpanded[k]; renderUnsettled(); };
    });
    box.querySelectorAll('.ug-row').forEach(function(row){
      var id=row.getAttribute('data-uid');
      row.onclick=function(){ openForm(id); };
      row.onkeydown=function(ev){ if(ev.key==='Enter'||ev.key===' '){ ev.preventDefault(); openForm(id); } };
    });
    box.querySelectorAll('[data-ug-collect]').forEach(function(b){
      b.onclick=function(ev){ ev.stopPropagation(); openCollect(b.getAttribute('data-ug-collect')); };
    });
  }
  function renderMonthCounts(){
    var data=[]; var max=0;
    for(var m=0;m<12;m++){
      var s=monthStats(viewYear,m);
      data.push(s); if(s.cnt>max)max=s.cnt;
    }
    if(max===0)max=1;
    document.getElementById('mc-title').textContent=viewYear+'年 每月单数（已收齐/待收）';
    var W=680,H=260,padL=44,padB=26,padT=34,padR=10;
    var plotW=W-padL-padR, plotH=H-padT-padB;
    var bw=plotW/12*0.6, gap=plotW/12;
    var cntAll=0; data.forEach(function(s){cntAll+=s.cnt;});
    var svg='<svg viewBox="0 0 '+W+' '+H+'" width="100%" style="display:block;" role="img" aria-label="'+esc(viewYear+'年每月单数柱状图，全年共 '+cntAll+' 单')+'">';
    // y grid
    var steps=4;
    for(var i=0;i<=steps;i++){
      var val=max*i/steps;
      var y=padT+plotH-(val/max)*plotH;
      svg+='<line x1="'+padL+'" y1="'+y+'" x2="'+(W-padR)+'" y2="'+y+'" stroke="#2a2f3a" stroke-width="1"/>';
      svg+='<text x="'+(padL-6)+'" y="'+(y+4)+'" fill="#6b7280" font-size="11" text-anchor="end">'+Math.round(val)+'</text>';
    }
    for(var m2=0;m2<12;m2++){
      var s2=data[m2];
      var x=padL+gap*m2+(gap-bw)/2;
      var hS=(s2.cntSettled/max)*plotH, hU=(s2.cntUn/max)*plotH;
      var yBase=padT+plotH;
      if(hS>0) svg+='<rect x="'+x+'" y="'+(yBase-hS-hU)+'" width="'+bw+'" height="'+hS+'" rx="2" fill="#34d399"/>';
      if(hU>0) svg+='<rect x="'+x+'" y="'+(yBase-hU)+'" width="'+bw+'" height="'+hU+'" rx="2" fill="#fbbf24"/>';
      svg+='<text x="'+(x+bw/2)+'" y="'+(yBase+16)+'" fill="#9aa3b2" font-size="12" text-anchor="middle">'+(m2+1)+'月</text>';
      if(s2.cnt>0) svg+='<text x="'+(x+bw/2)+'" y="'+(yBase-hS-hU-8)+'" fill="#e6e9ef" font-weight="700" font-size="13" text-anchor="middle">'+s2.cnt+'</text>';
      svg+='<rect x="'+(padL+gap*m2)+'" y="'+padT+'" width="'+gap+'" height="'+plotH+'" fill="transparent" data-tip="'+esc(viewYear+'年'+(m2+1)+'月 · '+s2.cnt+' 单（已收齐 '+s2.cntSettled+' · 待收 '+s2.cntUn+'）')+'"/>';
    }
    svg+='</svg>';
    document.getElementById('month-counts').innerHTML=svg;
  }
  function yearCnt(y){var n=0;events.forEach(function(e){if(parseDate(e.date).getFullYear()===y)n++;});return n;}
  function statCard(label,val,sub,valCls,cls,delta){
    return '<div class="stat'+(cls?' '+cls:'')+'"><div class="s-label">'+label+'</div><div class="s-val '+(valCls||'')+'">'+val+'</div>'+
      (delta?('<div class="s-delta">'+delta+'</div>'):'')+
      '<div class="s-sub">'+sub+'</div></div>';
  }
  // 环比/同比：prev<=0 时不做百分比（避免除以 0），只提示新增或持平
  function deltaHtml(cur,prev,label){
    if(prev<=0){
      if(cur>0) return '<span class="delta up">新增</span><span class="delta-lbl">'+label+'为 0，首次有进账</span>';
      return '<span class="delta flat">持平</span><span class="delta-lbl">'+label+'为 0</span>';
    }
    var d=(cur-prev)/prev*100;
    if(Math.abs(d)<0.05) return '<span class="delta flat">持平</span><span class="delta-lbl">与'+label+'相同</span>';
    var up=d>0;
    return '<span class="delta '+(up?'up':'down')+'">'+(up?'▲':'▼')+' '+Math.abs(d).toFixed(1)+'%</span><span class="delta-lbl">较'+label+'</span>';
  }
  // 柱状图：支持「合同额 / 实收」两种口径切换（chartMode）
  function renderChart(){
    var isReal=chartMode==='real';
    var data=[]; var max=0, aSum=0, rSum=0;
    for(var m=0;m<12;m++){
      var s=monthStats(viewYear,m);
      data.push(s); aSum+=s.total; rSum+=s.settled;
      var v=isReal?s.settled:s.total; if(v>max)max=v;
    }
    if(max===0)max=1;
    document.getElementById('chart-title').textContent=isReal?(viewYear+'年 按月实收'):(viewYear+'年 按月合同额（已收/未收）');
    // 同步切换按钮状态与图例
    document.querySelectorAll('#chart-mode button').forEach(function(b){ var on=b.getAttribute('data-cm')===chartMode; b.classList.toggle('on',on); b.setAttribute('aria-pressed',on?'true':'false'); });
    var lgu=document.getElementById('legend-un'); if(lgu) lgu.style.display=isReal?'none':'';
    var W=680,H=260,padL=44,padB=26,padT=34,padR=10;
    var plotW=W-padL-padR, plotH=H-padT-padB;
    var bw=plotW/12*0.6, gap=plotW/12;
    var aria=isReal?(viewYear+'年按月实收柱状图，全年实收 '+fmtMoneyText(rSum)):(viewYear+'年按月合同额柱状图，全年合同 '+fmtMoneyText(aSum)+'，已收 '+fmtMoneyText(rSum));
    var svg='<svg viewBox="0 0 '+W+' '+H+'" width="100%" style="display:block;" role="img" aria-label="'+esc(aria)+'">';
    // y grid
    var steps=4;
    for(var i=0;i<=steps;i++){
      var val=max*i/steps;
      var y=padT+plotH-(val/max)*plotH;
      svg+='<line x1="'+padL+'" y1="'+y+'" x2="'+(W-padR)+'" y2="'+y+'" stroke="#2a2f3a" stroke-width="1"/>';
      svg+='<text x="'+(padL-6)+'" y="'+(y+4)+'" fill="#6b7280" font-size="11" text-anchor="end">'+shortNum(val)+'</text>';
    }
    for(var m2=0;m2<12;m2++){
      var s2=data[m2];
      var x=padL+gap*m2+(gap-bw)/2;
      var yBase=padT+plotH;
      var tipTxt;
      if(isReal){
        // 实收口径：只画已到账的单色柱，柱顶标注实收额
        var hR=s2.settled>0?(s2.settled/max)*plotH:0;
        if(hR>0) svg+='<rect x="'+x+'" y="'+(yBase-hR)+'" width="'+bw+'" height="'+hR+'" rx="2" fill="#34d399"/>';
        svg+='<text x="'+(x+bw/2)+'" y="'+(yBase+16)+'" fill="#9aa3b2" font-size="12" text-anchor="middle">'+(m2+1)+'月</text>';
        if(s2.settled>0) svg+='<text x="'+(x+bw/2)+'" y="'+(yBase-hR-8)+'" fill="#e6e9ef" font-weight="700" font-size="12" text-anchor="middle">'+fmtMoneyText(s2.settled).slice(1)+'</text>';
        tipTxt=viewYear+'年'+(m2+1)+'月 · 实收 '+fmtMoneyText(s2.settled)+'（合同 '+fmtMoneyText(s2.total)+' · 未收 '+fmtMoneyText(s2.un)+'）';
      }else{
        // 合同额口径：绿色=已收，琥珀色=未收，堆叠到合同总额
        var tot2=s2.total, rec2=Math.min(s2.settled,tot2);
        var hS=tot2>0?(rec2/max)*plotH:0, hU=tot2>0?((tot2-rec2)/max)*plotH:0;
        if(hS>0) svg+='<rect x="'+x+'" y="'+(yBase-hS-hU)+'" width="'+bw+'" height="'+hS+'" rx="2" fill="#34d399"/>';
        if(hU>0) svg+='<rect x="'+x+'" y="'+(yBase-hU)+'" width="'+bw+'" height="'+hU+'" rx="2" fill="#fbbf24"/>';
        svg+='<text x="'+(x+bw/2)+'" y="'+(yBase+16)+'" fill="#9aa3b2" font-size="12" text-anchor="middle">'+(m2+1)+'月</text>';
        if(s2.total>0) svg+='<text x="'+(x+bw/2)+'" y="'+(yBase-hS-hU-8)+'" fill="#e6e9ef" font-weight="700" font-size="12" text-anchor="middle">'+fmtMoneyText(s2.total).slice(1)+'</text>';
        tipTxt=viewYear+'年'+(m2+1)+'月 · 合同 '+fmtMoneyText(s2.total)+' · 已收 '+fmtMoneyText(s2.settled)+' · 未收 '+fmtMoneyText(s2.un);
      }
      svg+='<rect x="'+(padL+gap*m2)+'" y="'+padT+'" width="'+gap+'" height="'+plotH+'" fill="transparent" data-tip="'+esc(tipTxt)+'"/>';
    }
    svg+='</svg>';
    document.getElementById('chart').innerHTML=svg;
  }
  function shortNum(v){ if(v>=10000)return (v/10000).toFixed(1)+'万'; if(v>=1000)return (v/1000).toFixed(1)+'k'; return ''+Math.round(v);}

  // ---------- 台账 ----------
  function fillFilterOptions(){
    var catSel=document.getElementById('f-category');
    var cur=catSel.value;
    catSel.innerHTML='<option value="">全部类型</option>'+categories.map(function(c){return '<option value="'+esc(c)+'">'+esc(c)+'</option>';}).join('');
    if(categories.indexOf(cur)<0)cur='';
    catSel.value=cur;
    var yearSel=document.getElementById('f-year');
    var years={}; events.forEach(function(e){years[parseDate(e.date).getFullYear()]=1;});
    var ykeys=Object.keys(years).sort();
    var ycur=yearSel.value;
    yearSel.innerHTML='<option value="">全部年份</option>'+ykeys.map(function(y){return '<option value="'+y+'">'+y+'年</option>';}).join('');
    yearSel.value=ycur;
  }
  function clearLedgerFilters(){
    document.getElementById('f-keyword').value='';
    document.getElementById('f-category').value='';
    document.getElementById('f-year').value='';
    document.getElementById('f-status').value='';
    document.querySelectorAll('#f-chips button').forEach(function(x){ var on=(x.getAttribute('data-fst')||'')===''; x.classList.toggle('on',on); x.setAttribute('aria-pressed',on?'true':'false'); });
    renderLedger();
  }
  // 逾期天数：仅对「有明确待收金额」的档期计算，按约定回款日（没填则按档期日期），未到期返回 0
  function overdueDays(e){
    if(!needsCollect(e) || remaining(e)<=0) return 0;
    var due=normDate(e.dueDate)||normDate(e.date); if(!due) return 0;
    var t=todayStr(); if(due>=t) return 0;
    return Math.round((parseDate(t)-parseDate(due))/86400000);
  }
  function renderLedger(){
    var kw=document.getElementById('f-keyword').value.trim().toLowerCase();
    var cat=document.getElementById('f-category').value;
    var st=document.getElementById('f-status').value;
    var yr=document.getElementById('f-year').value;
    var list=events.filter(function(e){
      if(kw && (e.client+' '+e.project+' '+(e.note||'')).toLowerCase().indexOf(kw)<0) return false;
      if(cat && e.category!==cat) return false;
      if(st==='settled' && !isFullySettled(e)) return false;
      if(st==='unsettled' && !needsCollect(e)) return false;
      if(yr && ''+parseDate(e.date).getFullYear()!==yr) return false;
      return true;
    });
    list.sort(function(a,b){return a.date<b.date?-1:(a.date>b.date?1:0);});
    var box=document.getElementById('ledger-cards');
    if(!list.length){
      if(!events.length){
        box.innerHTML='<div class="lg-empty"><div class="le-title">还没有档期记录</div><div class="le-sub">新建第一条档期后，台账会自动汇总到这里</div><button class="btn primary" type="button" data-empty-new>＋ 新建第一条档期</button></div>';
      }else{
        box.innerHTML='<div class="lg-empty"><div class="le-title">没有符合筛选条件的档期</div><div class="le-sub">试试换个关键词，或清除筛选条件</div><button class="btn ghost" type="button" data-clear-filters>清除全部筛选</button></div>';
        var cf=box.querySelector('[data-clear-filters]'); if(cf) cf.onclick=clearLedgerFilters;
      }
    }
    else{
      box.innerHTML=list.map(function(e){
        var settled=isFullySettled(e);
        var payCount=paymentsOf(e).length;
        // 已收齐=绿；待收款（含合同金额为 0）=橙
        var badge=settled?'<span class="badge-st s">已收齐</span>':'<span class="badge-st u">待收款</span>';
        var dd=normDate(e.date);
        var p=dd?dd.split('-'):['','',''];
        var dayLabel=dd?(''+(+p[2])):'—';
        var monthLabel=dd?((+p[1])+'月'):'';
        var yearLabel=dd?p[0]:'';
        var wkLabel=dd?WEEK_CN[new Date(+p[0],+p[1]-1,+p[2]).getDay()]:'';
        var od=overdueDays(e);
        var overdueTag=od>0?' <span class="lg-overdue">逾期 '+od+' 天</span>':'';
        var rec=fmtMoney(received(e));
        var rem=fmtMoney(remaining(e));
        var payLines=paymentsOf(e).map(function(pay){return fmtMoney(pay.amount)+'（'+(pay.date||'-')+'）';}).join('、');
        var payCell=payCount?'<div class="lg-cell full"><div class="lbl">收款记录（'+payCount+' 笔）</div><div class="val multi">'+payLines+'</div></div>':'';
        var noteCell=e.note?'<div class="lg-cell full"><div class="lbl">备注</div><div class="val multi">'+esc(e.note)+'</div></div>':'';
        return '<div class="lg-card">'+
          '<div class="lg-head">'+
            '<div class="lg-date"><div class="d">'+dayLabel+'</div><div class="m">'+monthLabel+'</div><div class="w">'+wkLabel+'</div><div class="y">'+yearLabel+'</div></div>'+
            '<div class="lg-main"><div class="lg-title"><span class="tt">'+esc(e.project)+'</span>'+badge+'</div>'+
            '<div class="lg-sub">'+esc(e.client)+' <span class="cat-chip">'+esc(e.category)+'</span></div></div>'+
            '<div class="lg-amt-wrap">'+
              '<div class="lg-amt'+(settled?'':' c-amber')+'">'+fmtMoney(e.amount)+'</div>'+
              '<div class="lg-amt-sub '+(settled?'c-green':'c-amber')+'">'+pendingShortText(e)+(remaining(e)>0?overdueTag:'')+'</div>'+
            '</div>'+
            '<svg class="lg-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>'+
          '</div>'+
          '<div class="lg-body">'+
            '<div class="lg-grid">'+
              '<div class="lg-cell"><div class="lbl">合同金额</div><div class="val'+(settled?'':' c-amber')+'">'+fmtMoney(e.amount)+'</div></div>'+
              '<div class="lg-cell"><div class="lbl">已收</div><div class="val c-green">'+rec+'</div></div>'+
              '<div class="lg-cell"><div class="lbl">待收</div><div class="val c-amber">'+((settled||remaining(e)<=0)?'—':rem)+'</div></div>'+
              '<div class="lg-cell"><div class="lbl">结账状态</div><div class="val'+(settled?'':' c-amber')+'">'+statusText(e)+'</div></div>'+
              ((normDate(e.dueDate)&&normDate(e.dueDate)!==dd)?'<div class="lg-cell"><div class="lbl">约定回款日</div><div class="val">'+normDate(e.dueDate)+overdueTag+'</div></div>':'')+
              (e.settleDate?'<div class="lg-cell"><div class="lbl">收齐日期</div><div class="val">'+e.settleDate+'</div></div>':'')+
              (fmtDateTime(e.createdAt)?'<div class="lg-cell"><div class="lbl">添加时间</div><div class="val">'+fmtDateTime(e.createdAt)+'</div></div>':'')+
              payCell+noteCell+
            '</div>'+
            '<div class="lg-acts">'+
              (settled?'':'<button class="collect" data-collect="'+e.id+'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>收款</button>')+
              '<button class="edit" data-edit="'+e.id+'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4z"/></svg>编辑</button>'+
              '<button class="del" data-del="'+e.id+'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>删除</button>'+
            '</div>'+
          '</div>'+
        '</div>';
      }).join('');
      // 卡片点击展开/收起
      box.querySelectorAll('.lg-head').forEach(function(h){
        h.onclick=function(){
          var c=h.parentNode;
          var open=c.classList.toggle('open');
          h.setAttribute('aria-expanded',open?'true':'false');
        };
        h.setAttribute('role','button');
        h.setAttribute('aria-expanded','false');
        // 手机端：左滑展开卡片操作按钮，右滑收起
        (function(h){
          var sx=0,sy=0;
          h.addEventListener('touchstart',function(ev){ if(!ev.touches||ev.touches.length!==1)return; sx=ev.touches[0].clientX; sy=ev.touches[0].clientY; },{passive:true});
          h.addEventListener('touchend',function(ev){
            if(!ev.changedTouches||ev.changedTouches.length!==1)return;
            var dx=ev.changedTouches[0].clientX-sx, dy=ev.changedTouches[0].clientY-sy;
            if(Math.abs(dx)<56||Math.abs(dy)>40) return;
            var c=h.parentNode; var open=c.classList.contains('open');
            if(dx<0&&!open){ c.classList.add('open'); h.setAttribute('aria-expanded','true'); }
            else if(dx>0&&open){ c.classList.remove('open'); h.setAttribute('aria-expanded','false'); }
          },{passive:true});
        })(h);
      });
      // 操作按钮（阻止冒泡避免触发折叠）
      box.querySelectorAll('[data-collect]').forEach(function(b){b.onclick=function(ev){ev.stopPropagation();openCollect(b.getAttribute('data-collect'));};});
      box.querySelectorAll('[data-edit]').forEach(function(b){b.onclick=function(ev){ev.stopPropagation();openForm(b.getAttribute('data-edit'));};});
      box.querySelectorAll('[data-del]').forEach(function(b){b.onclick=function(ev){ev.stopPropagation();askDelete(b.getAttribute('data-del'));};});
    }
    // 合计行：当前结果条数 + 合同合计 + 待收合计
    var sumTotal=0, sumRec=0, sumUn=0;
    list.forEach(function(e){ var amt=Math.max(Number(e.amount)||0, received(e)); sumTotal+=amt; sumRec+=received(e); sumUn+=Math.max(0,amt-received(e)); });
    document.getElementById('ledger-count').innerHTML='共 <b>'+list.length+'</b> 条 · 合同 <b>'+fmtMoney(sumTotal)+'</b> · 已收 <b class="c-green">'+fmtMoney(sumRec)+'</b> · 待收 <b class="c-amber">'+fmtMoney(sumUn)+'</b>';
  }

  // ---------- 抽屉 ----------
  function openDrawer(date){
    var p=date.split('-');
    var lunar=solarToLunar(+p[0],+p[1],+p[2]);
    var lunarText=lunar?'农历'+lunar.text:'—';
    document.getElementById('drawer-date').textContent=date+'（'+lunarText+'）';
    var map=byDate();
    var evs=(map[date]||[]).slice().sort(function(a,b){return (isFullySettled(b)?1:0)-(isFullySettled(a)?1:0);});
    // 抽屉头部汇总：几场 · 合同合计 · 待收合计
    var sumEl=document.getElementById('drawer-sum');
    if(sumEl){
      if(evs.length){
        var sumT=0,sumU=0,pendN=0;
        evs.forEach(function(e){ sumT+=Math.max(Number(e.amount)||0, received(e)); if(needsCollect(e)){sumU+=remaining(e);pendN++;} });
        sumEl.hidden=false;
        sumEl.textContent=evs.length+' 场 · 合同 '+fmtMoneyText(sumT)+(sumU>0?' · 待收 '+fmtMoneyText(sumU):(pendN>0?' · 待收款 '+pendN+' 笔':' · 已全部收齐'));
      } else { sumEl.hidden=true; sumEl.textContent=''; }
    }
    var body=document.getElementById('drawer-body');
    var html='';
    if(evs.length){
      evs.forEach(function(e){
        var rec=received(e), rem=remaining(e), full=isFullySettled(e);
        var payLine= paymentsOf(e).length? ('<div class="de-meta">收款 '+(paymentsOf(e).map(function(p){return fmtMoney(p.amount)+'('+(p.date||'-')+')';}).join('、'))+'</div>') : '';
        var dueShow=normDate(e.dueDate)&&normDate(e.dueDate)!==normDate(e.date)?('<span>约定回款：'+normDate(e.dueDate)+'</span>'):'';
        html+='<div class="day-ev">'+
          '<div class="de-top"><div><div class="de-title">'+esc(e.project)+'</div><div class="de-client">'+esc(e.client)+'</div></div>'+
          '<span class="badge-st '+(full?'s':'u')+'">'+statusText(e)+'</span></div>'+
          '<div class="de-meta"><span>类型：'+esc(e.category)+'</span><span>合同金额：'+fmtMoney(e.amount)+'</span>'+
          '<span class="c-green">已收：'+fmtMoney(rec)+'</span>'+(needsCollect(e)&&rem>0?'<span class="c-amber">待收：'+fmtMoney(rem)+'</span>':'')+'</div>'+
          (dueShow?'<div class="de-meta">'+dueShow+'</div>':'')+
          payLine+
          (e.settleDate?'<div class="de-meta">收齐日：'+e.settleDate+'</div>':'')+
          (e.note?'<div class="de-meta">备注：'+esc(e.note)+'</div>':'')+
          (fmtDateTime(e.createdAt)?'<div class="de-meta"><span class="de-added">添加于 '+fmtDateTime(e.createdAt)+'</span></div>':'')+
          '<div class="de-acts">'+
            (needsCollect(e)?'<button data-collect="'+e.id+'">收款</button>':'')+
            '<button data-edit="'+e.id+'">编辑</button><button class="del" data-del="'+e.id+'">删除</button></div>'+
        '</div>';
      });
    }else{
      html='<div class="day-empty">这一天还没有档期</div>';
    }
    html+='<button class="btn primary" id="drawer-new" style="width:100%;margin-top:4px;">+ 新建档期</button>';
    body.innerHTML=html;
    body.querySelectorAll('[data-collect]').forEach(function(b){b.onclick=function(){closeDrawer();openCollect(b.getAttribute('data-collect'));};});
    body.querySelectorAll('[data-edit]').forEach(function(b){b.onclick=function(){openForm(b.getAttribute('data-edit'));};});
    body.querySelectorAll('[data-del]').forEach(function(b){b.onclick=function(){askDelete(b.getAttribute('data-del'));};});
    document.getElementById('drawer-new').onclick=function(){openForm(null,date);};
    openOverlay('drawer-mask');
    document.getElementById('drawer-mask').style.display='flex';
    document.getElementById('drawer').classList.add('open');
  }
  function closeDrawer(){
    document.getElementById('drawer').classList.remove('open');
    closeOverlay('drawer-mask');
    setTimeout(function(){document.getElementById('drawer-mask').style.display='none';},250);
  }

  // ---------- 表单 ----------
  function fillQuickLists(){
    document.getElementById('client-list').innerHTML=clientOptions.map(function(c){return '<option value="'+esc(c)+'">';}).join('');
    document.getElementById('project-list').innerHTML=projectOptions.map(function(c){return '<option value="'+esc(c)+'">';}).join('');
  }
  // 日期按钮显示：主行「12月28日 周一」，副行「农历十一月初九」
  var WEEK_CN=['周日','周一','周二','周三','周四','周五','周六'];
  // 记录添加时间：ISO → 本地「YYYY-MM-DD HH:mm」（无效/缺失返回空串，调用处按空隐藏）
  function fmtDateTime(v){
    if(!v) return '';
    var d=new Date(v); if(isNaN(d.getTime())) return '';
    return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+' '+pad(d.getHours())+':'+pad(d.getMinutes());
  }
  function fmtDateInfo(v){
    var d=normDate(v); if(!d) return null;
    var p=d.split('-'); var dt=new Date(+p[0],+p[1]-1,+p[2]);
    var lu=solarToLunar(+p[0],+p[1],+p[2]);
    return { date:d, main:(+p[1])+'月'+(+p[2])+'日 '+WEEK_CN[dt.getDay()], lunar: lu?('农历'+lu.text):'' };
  }
  function syncFormDates(){
    var dv=normDate(document.getElementById('f-date').value);
    var info=fmtDateInfo(dv);
    var t=document.getElementById('f-date-text'), s=document.getElementById('f-date-lunar');
    if(t) t.textContent=info?info.main:'选择日期';
    if(s) s.textContent=info?info.lunar:'';
    var due=normDate(document.getElementById('f-due').value);
    var dinfo=fmtDateInfo(due);
    var dt=document.getElementById('f-due-text'), ds=document.getElementById('f-due-lunar');
    if(dt) dt.textContent=dinfo?dinfo.main:'同档期日期';
    if(ds) ds.textContent=dinfo?((dv&&due===dv)?'同档期日期':dinfo.lunar):'';
  }
  function openForm(id,date){
    editingId=id||null;
    formDate=date||null;
    pendingSaveCommit=null;
    clearErrors();
    var catList=document.getElementById('cat-list');
    catList.innerHTML=categories.map(function(c){return '<option value="'+esc(c)+'">';}).join('');
    fillQuickLists();
    var dateEl=document.getElementById('f-date'), dueEl=document.getElementById('f-due');
    if(id){
      var e=events.find(function(x){return x.id===id;});
      if(!e)return;
      document.getElementById('form-title').textContent='编辑档期';
      document.getElementById('f-client').value=e.client;
      document.getElementById('f-project').value=e.project;
      document.getElementById('f-cat').value=e.category;
      document.getElementById('f-amount').value=e.amount;
      document.getElementById('f-note').value=e.note||'';
      formDate=e.date;
      var dv=normDate(e.date)||todayStr();
      dateEl.value=dv;
      dueEl.value=normDate(e.dueDate)||dv;
      formPayments=paymentsOf(e).map(function(p){return {amount:(p.amount!=null?p.amount:''),date:p.date||''};});
    }else{
      document.getElementById('form-title').textContent='新建档期';
      document.getElementById('f-client').value='';
      document.getElementById('f-project').value='婚礼跟拍';
      document.getElementById('f-cat').value=categories[0]||'';
      document.getElementById('f-amount').value='';
      document.getElementById('f-note').value='';
      var ndv=normDate(date)||todayStr();
      dateEl.value=ndv;
      dueEl.value=ndv;
      formPayments=[];
    }
    // 约定回款日默认跟随档期日期：用户没单独改过回款日时，改日期会同步带动回款日
    dateEl.oninput=dateEl.onchange=function(){
      var nv=normDate(dateEl.value);
      if(nv && (!dueEl.value || dueEl.value===formPrevDate)) dueEl.value=nv;
      formPrevDate=nv||dateEl.value;
      syncFormDates();
    };
    dueEl.oninput=dueEl.onchange=function(){ syncFormDates(); };
    formPrevDate=dateEl.value;
    renderPayments();
    syncFormDates();
    openOverlay('form-mask','#f-client');
    document.getElementById('form-mask').style.display='flex';
    document.getElementById('f-client').focus();
  }
  var formPrevDate='';
  function renderPayments(){
    var box=document.getElementById('payments-list');
    if(!formPayments.length){box.innerHTML='<div class="pay-empty">暂无收款记录</div>';}
    else{
      box.innerHTML=formPayments.map(function(p,i){
        return '<div class="pay-row">'+
          '<input type="number" class="pay-amt" data-i="'+i+'" inputmode="decimal" step="0.01" min="0" placeholder="金额" value="'+(p.amount!==''&&p.amount!=null?p.amount:'')+'">'+
          '<input type="date" class="pay-date" data-i="'+i+'" value="'+(p.date||'')+'">'+
          '<button type="button" class="pay-del" data-i="'+i+'" title="删除">×</button>'+
        '</div>';
      }).join('');
      box.querySelectorAll('.pay-amt').forEach(function(inp){inp.oninput=function(){formPayments[+inp.dataset.i].amount=inp.value===''?'':Number(inp.value);updatePayTotal();};});
      box.querySelectorAll('.pay-date').forEach(function(inp){inp.oninput=function(){formPayments[+inp.dataset.i].date=inp.value;};});
      box.querySelectorAll('.pay-del').forEach(function(b){b.onclick=function(){formPayments.splice(+b.dataset.i,1);renderPayments();};});
    }
    updatePayTotal();
  }
  function updatePayTotal(){
    var rec=formPayments.reduce(function(s,p){return s+(Number(p.amount)||0);},0);
    var amt=Number(document.getElementById('f-amount').value)||0;
    var rem=Math.max(0,amt-rec);
    document.getElementById('pay-total').innerHTML='已收 <b class="c-green">'+fmtMoney(rec)+'</b> · 剩余 <b class="c-amber">'+fmtMoney(rem)+'</b>'+(amt>0&&rem<=0?' · <span class="c-green">已收齐</span>':'');
    // 表单实时小结：已收 / 待收 / 结账状态
    var sum=document.getElementById('form-sum');
    if(sum){
      var badge, cls;
      if(amt>0 && rec>=amt){ badge='已收齐'; cls='s'; }
      else if(amt<=0 && rec>0){ badge='已收齐'; cls='s'; }
      else { badge='待收款'; cls='u'; }
      sum.innerHTML='<span>已收 <b class="c-green">'+fmtMoney(rec)+'</b></span><span>·</span><span>待收 <b class="'+(rem>0?'c-amber':'')+'">'+fmtMoney(rem)+'</b></span><span class="fs-badge '+cls+'">'+badge+'</span>';
    }
  }
  function closeForm(){closeOverlay('form-mask');document.getElementById('form-mask').style.display='none';editingId=null;formPayments=[];pendingSaveCommit=null;}
  function clearErrors(){['date','client','project','amount'].forEach(function(k){document.getElementById('e-'+k).style.display='none';});}
  function saveForm(){
    clearErrors();
    var dateVal=normDate(document.getElementById('f-date').value);
    var client=document.getElementById('f-client').value.trim();
    var project=document.getElementById('f-project').value.trim();
    var cat=document.getElementById('f-cat').value.trim()||'其他';
    var amtRaw=document.getElementById('f-amount').value.trim();
    var amount=amtRaw===''?0:parseFloat(amtRaw);
    var note=document.getElementById('f-note').value.trim();
    var dueVal=normDate(document.getElementById('f-due').value)||dateVal;
    var ok=true;
    if(!dateVal){document.getElementById('e-date').style.display='block';ok=false;}
    if(!client){document.getElementById('e-client').style.display='block';ok=false;}
    if(!project){document.getElementById('e-project').style.display='block';ok=false;}
    if(amtRaw!=='' && !(amount>=0)){document.getElementById('e-amount').style.display='block';ok=false;}
    if(!ok)return;
    var commit=function(){
      if(categories.indexOf(cat)<0){categories.push(cat); cfgStampAdded('categories',cat);}
      var payments=formPayments.filter(function(p){return Number(p.amount)>0;}).map(function(p){return {amount:Number(p.amount),date:p.date||todayStr()};});
      var wasEdit=!!editingId;
      if(editingId){
        var e=events.find(function(x){return x.id===editingId;});
        if(e){
          e.date=dateVal;e.dueDate=dueVal;
          e.client=client;e.project=project;e.category=cat;e.amount=amount;e.payments=payments;
          e.isSettled=isFullySettled(e);e.settleDate=e.isSettled?(lastPay(e)?lastPay(e).date:e.settleDate||''):'';
          e.note=note;e.updatedAt=now();
        }
      }else{
        var ne={id:uid(),date:dateVal,dueDate:dueVal,client:client,project:project,category:cat,amount:amount,payments:payments,note:note,createdAt:now(),updatedAt:now()};
        migrateEvent(ne); events.push(ne);
      }
      save();closeForm();closeDrawer();renderAll();
      toast(wasEdit?'已保存修改':'已新建档期');
    };
    // 同日冲突软提示：这一天已有别的档期（编辑时排除自身）→ 先确认，确认后照常保存
    var conflicts=events.filter(function(x){return x.date===dateVal && x.id!==editingId;});
    if(conflicts.length){
      var lines=conflicts.map(function(x){return '· '+x.client+' · '+x.project+' '+fmtMoneyText(x.amount);}).join('\n');
      pendingSaveCommit=commit;
      showConfirm('同日已有档期','该日期（'+dateVal+'）已有 '+conflicts.length+' 条档期：\n'+lines+'\n\n确定仍然保存到这一天吗？','仍然保存');
      return;
    }
    commit();
  }

  // ---------- 删除 / 清空 确认 ----------
  var pendingDelete=null, pendingClear=false, pendingSaveCommit=null;
  // 每次删除都写新的 deletedAt（已有旧 tombstone 也更新）：这样「恢复后再删除」的新时间戳 > restoredAt，删除重新生效
  function addDeletedId(id){
    var ts=Date.now(), found=false;
    deletedIds.forEach(function(d){ if((d.id||d)===id){ d.id=id; d.deletedAt=ts; found=true; } });
    if(!found) deletedIds.push({id:id, deletedAt:ts});
  }
  function moveToTrash(ev){
    var t=Object.assign({},ev); t.deletedAt=Date.now();
    trash.push(t);
    events=events.filter(function(e){return e.id!==ev.id;});
    addDeletedId(ev.id);
  }
  function purgeTrashExpired(){
    var before=trash.length;
    trash=trash.filter(function(t){return (Date.now()-(t.deletedAt||0))<TRASH_TTL;});
    return trash.length!==before;
  }
  function askDelete(id){pendingDelete=id;pendingClear=false;showConfirm('删除档期','确定删除这条档期记录吗？将移入回收站，30 天内可在「回收站」恢复。');}
  function askClear(){pendingClear=true;showConfirm('清空所有数据','将删除全部 '+events.length+' 条档期记录（仅保留类型 / 客户 / 项目库设置，收入统计将清零）。此操作不可撤销。\n点击「继续」后，还需再次输入口令才能执行。','继续');}
  function showConfirm(title,text,okLabel){
    document.getElementById('confirm-title').textContent=title;
    document.getElementById('confirm-text').textContent=text;
    document.getElementById('confirm-ok').textContent=okLabel||'确认';
    openOverlay('confirm-mask','#confirm-ok');
    document.getElementById('confirm-mask').style.display='flex';
  }
  function closeConfirm(){closeOverlay('confirm-mask');document.getElementById('confirm-mask').style.display='none';document.getElementById('confirm-ok').textContent='确认';pendingDelete=null;pendingClear=false;pendingSaveCommit=null;pendingCatDelete=pendingClientDel=pendingProjectDel=null;}
  function doConfirm(){
    if(pendingDelete){
      var dv=events.find(function(x){return x.id===pendingDelete;});
      if(dv) moveToTrash(dv);
      save();closeConfirm();closeDrawer();renderAll();updateTrashBadge();
      toast('已移入回收站');
    }else if(pendingSaveCommit){
      var fn=pendingSaveCommit; pendingSaveCommit=null; closeConfirm(); fn();
    }else if(pendingClear){
      closeConfirm();openClearFinal();
    }else if(pendingCatDelete!=null){
      var old=categories[pendingCatDelete];
      if(categories.indexOf('其他')<0){categories.push('其他'); cfgStampAdded('categories','其他');}
      events.forEach(function(e){if(e.category===old)e.category='其他';});
      categories.splice(pendingCatDelete,1);
      cfgStampDeleted('categories',old);
      save();closeConfirm();renderCatManage();fillFilterOptions();renderAll();
    }else if(pendingClientDel!=null){
      var oldCl=clientOptions[pendingClientDel];
      clientOptions.splice(pendingClientDel,1);
      cfgStampDeleted('clients',oldCl);
      save();closeConfirm();renderCatManage();fillQuickLists();
    }else if(pendingProjectDel!=null){
      var oldPj=projectOptions[pendingProjectDel];
      projectOptions.splice(pendingProjectDel,1);
      cfgStampDeleted('projects',oldPj);
      save();closeConfirm();renderCatManage();fillQuickLists();
    }
  }
  // 清空二次确认（输入口令）
  function openClearFinal(){
    document.getElementById('clear-count').textContent=events.length;
    var ci=document.getElementById('clear-input');
    ci.value='';
    document.getElementById('clear-final').disabled=true;
    openOverlay('clear-mask','#clear-input');
    document.getElementById('clear-mask').style.display='flex';
    setTimeout(function(){ci.focus();},50);
  }
  function onClearInput(){
    var v=document.getElementById('clear-input').value.trim();
    document.getElementById('clear-final').disabled=(v!=='确认清空');
  }
  function closeClearFinal(){closeOverlay('clear-mask');document.getElementById('clear-mask').style.display='none';}
  function doFinalClear(){
    events.forEach(function(e){ var t=Object.assign({},e); t.deletedAt=Date.now(); trash.push(t); addDeletedId(e.id); });
    events=[];
    save();closeClearFinal();closeDrawer();renderAll();updateTrashBadge();
    toast('已清空全部数据');
  }
  // 记录「恢复」时间戳（跨端同步用）：restoredAt >= deletedAt 即覆盖 tombstone；deletedIds 里的旧 tombstone 保留不动
  function markRestored(id){
    var ts=Date.now();
    restoredIds=restoredIds.filter(function(x){return x.id!==id;});
    restoredIds.push({id:id, restoredAt:ts});
    return ts;
  }
  function updateTrashBadge(){
    var b=document.getElementById('trash-badge');
    if(!b) return;
    var n=trash.length;
    b.textContent=n;
    b.style.display=n?'inline-flex':'none';
  }
  function renderTrash(){
    var list=document.getElementById('trash-list');
    var empty=document.getElementById('trash-empty');
    if(!list) return;
    if(!trash.length){ list.innerHTML=''; empty.style.display='block'; return; }
    empty.style.display='none';
    list.innerHTML=trash.map(function(t){
      var days=Math.max(0,Math.ceil((TRASH_TTL-(Date.now()-(t.deletedAt||0)))/86400000));
      return '<div class="trash-item" data-id="'+t.id+'">'+
        '<div class="ti-main"><div class="ti-title">'+esc(t.client||'未命名')+' · '+esc(t.project||'')+'</div>'+
        '<div class="ti-sub">'+t.date+' · '+fmtMoney(t.amount)+' · '+days+' 天后清除</div></div>'+
        '<div class="ti-acts"><button class="restore" data-restore="'+t.id+'">恢复</button>'+
        '<button data-purge="'+t.id+'">彻底删除</button></div></div>';
    }).join('');
  }
  function openTrash(){ renderTrash(); var m=document.getElementById('trash-mask'); if(m){openOverlay('trash-mask');m.style.display='flex';} }
  function closeTrash(){ closeOverlay('trash-mask'); var m=document.getElementById('trash-mask'); if(m)m.style.display='none'; }
  function restoreFromTrash(id){
    var idx=trash.findIndex(function(t){return t.id===id;});
    if(idx<0) return;
    var t=trash[idx];
    var r=Object.assign({},t); delete r.deletedAt;
    var ts=markRestored(id);
    r.updatedAt=new Date(ts).toISOString();           // 让恢复后的事件比其它端旧副本更新
    events.push(r); trash.splice(idx,1);
    save();renderAll();updateTrashBadge();renderTrash();
    toast('已恢复档期');
  }
  function purgeFromTrash(id){
    trash=trash.filter(function(t){return t.id!==id;});
    // 彻底删除：把 tombstone 的 deletedAt 推到最新（> 任何 restoredAt），并确保事件不在册；其它端的回收站条目会被合并规则剔除
    events=events.filter(function(e){return e.id!==id;});
    addDeletedId(id);
    save();renderAll();updateTrashBadge();renderTrash();
    toast('已彻底删除');
  }

  // ---------- 导入导出 ----------
  function exportJSON(){
    var data={app:'dangqi-workbench',version:1,exportedAt:now(),categories:categories,events:events};
    var blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});
    download(blob,'档期数据-'+todayStr()+'.json');
    toast('已导出 JSON 备份');
  }
  function importJSON(file){
    var r=new FileReader();
    r.onload=function(){
      try{
        var data=JSON.parse(r.result);
        var arr=(data&&Array.isArray(data.events))?data.events:(Array.isArray(data)?data:null);
        if(!Array.isArray(arr))throw new Error('格式不正确：未找到档期数组');
        var skipped=0;
        var inc=arr.map(function(e){
          if(!e||typeof e!=='object'){skipped++;return null;}
          // 日期必须合法：非法日期会一路传到 renderAll → parseDate 抛错 → 整页白屏
          var d=normDate(e.date);
          if(!d){skipped++;return null;}
          var ev={id:e.id||uid(),date:d,dueDate:normDate(e.dueDate)||d,client:e.client||'',project:e.project||'',category:e.category||'其他',amount:Number(e.amount)||0,settleDate:normDate(e.settleDate),note:e.note||'',createdAt:e.createdAt||now(),updatedAt:e.updatedAt||now()};
          if(Array.isArray(e.payments)){ev.payments=e.payments.map(function(p){return {amount:Number(p&&p.amount)||0,date:normDate(p&&p.date)};});}
          else {ev.payments=[];}
          return migrateEvent(ev);
        }).filter(function(x){return !!x;});
        if(!inc.length)throw new Error('没有可导入的有效档期（原有 '+arr.length+' 条，日期均无效或缺失）');
        // 合并预览：按 id 对齐，导入覆盖同 id，本地独有保留（不再整盘覆盖）
        var map={};
        events.forEach(function(e){ map[e.id]=e; });
        var add=0,upd=0;
        inc.forEach(function(ie){ if(map[ie.id]) upd++; else add++; });
        var keep=events.length-upd;
        if(!confirm('导入将以「合并」方式处理，不会清空本地数据：\n新增 '+add+' 条 · 更新 '+upd+' 条 · 保留本地 '+keep+' 条。'+(skipped?('\n⚠ 另有 '+skipped+' 条日期缺失或非法，将被跳过。'):'')+'\n确定继续？')) return;
        inc.forEach(function(ie){ map[ie.id]=ie; });
        events=Object.keys(map).map(function(k){return map[k];});
        if(Array.isArray(data.categories)&&data.categories.length){categories=data.categories; categories.forEach(function(c){cfgStampAdded('categories',c);});}
        save();renderAll();
        toast('导入完成：新增 '+add+'、更新 '+upd+'，本地保留 '+keep+(skipped?('；跳过 '+skipped+' 条日期无效'):''));
      }catch(err){alert('导入失败：'+err.message);}
    };
    r.readAsText(file);
  }
  function exportCSV(){
    var kw=document.getElementById('f-keyword').value.trim().toLowerCase();
    var cat=document.getElementById('f-category').value;
    var st=document.getElementById('f-status').value;
    var yr=document.getElementById('f-year').value;
    var list=events.filter(function(e){
      if(kw && (e.client+e.project).toLowerCase().indexOf(kw)<0) return false;
      if(cat && e.category!==cat) return false;
      if(st==='settled' && !e.isSettled) return false;
      if(st==='unsettled' && e.isSettled) return false;
      if(yr && ''+parseDate(e.date).getFullYear()!==yr) return false;
      return true;
    });
    list.sort(function(a,b){return a.date<b.date?-1:(a.date>b.date?1:0);});
    var rows=[['日期','约定回款日','客户','项目','类型','合同金额','已收金额','待收金额','收款笔数','结账状态','收齐日期','备注']];
    list.forEach(function(e){rows.push([e.date,dueDateOf(e),e.client,e.project,e.category,e.amount,received(e),remaining(e),paymentsOf(e).length,statusText(e),(isFullySettled(e)?(e.settleDate||''):''),e.note||'']);});
    var csv='\ufeff'+rows.map(function(r){return r.map(csvCell).join(',');}).join('\r\n');
    download(new Blob([csv],{type:'text/csv;charset=utf-8'}),'档期台账-'+todayStr()+'.csv');
    toast('已导出 CSV');
  }
  function csvCell(v){v=''+(v==null?'':v);if(/[",\r\n]/.test(v))return '"'+v.replace(/"/g,'""')+'"';return v;}
  function download(blob,name){
    var url=URL.createObjectURL(blob);
    var a=document.createElement('a');a.href=url;a.download=name;a.click();
    setTimeout(function(){URL.revokeObjectURL(url);},1000);
  }

  function esc(s){return (''+s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}

  // ---------- Toast 通知 ----------
  var ICON_TOAST_OK='<svg class="t-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>';
  var ICON_TOAST_ERR='<svg class="t-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/></svg>';
  // ---------- 弹窗无障碍与焦点管理 ----------
  var _focusStack=[];
  function openOverlay(maskId,focusSel){
    var mask=document.getElementById(maskId);
    if(!mask)return;
    _focusStack.push({mask:mask,prev:document.activeElement});
    mask.setAttribute('role','dialog');
    mask.setAttribute('aria-modal','true');
    if(focusSel){
      setTimeout(function(){
        var el=mask.querySelector(focusSel);
        if(el)el.focus();
      },40);
    }
  }
  function closeOverlay(maskId){
    var mask=document.getElementById(maskId);
    for(var i=_focusStack.length-1;i>=0;i--){
      if(_focusStack[i].mask===mask){
        var prev=_focusStack[i].prev;
        _focusStack.splice(i,1);
        if(prev&&prev.focus&&document.contains(prev)){try{prev.focus();}catch(e){}}
        return;
      }
    }
  }

  function toast(msg,type){
    try{
      var root=document.getElementById('toast-root');
      if(!root){root=document.createElement('div');root.id='toast-root';document.body.appendChild(root);}
      var el=document.createElement('div');
      el.className='toast '+(type==='error'?'err':'ok');
      el.innerHTML=(type==='error'?ICON_TOAST_ERR:ICON_TOAST_OK)+'<span>'+esc(msg)+'</span>';
      root.appendChild(el);
      requestAnimationFrame(function(){requestAnimationFrame(function(){el.classList.add('show');});});
      setTimeout(function(){
        el.classList.remove('show');
        setTimeout(function(){if(el.parentNode)el.parentNode.removeChild(el);},260);
      },2000);
    }catch(e){}
  }
  // 暴露给云端同步模块（独立 IIFE 作用域）调用
  window.showToast = toast;

  function checkBackupTip(){
    var b=document.getElementById('backup-banner');
    if(events.length>=30){
      document.getElementById('banner-text').textContent='数据已积累 '+events.length+' 条，建议点击上方「数据备份」展开后导出 JSON，防止丢失。';
      b.classList.remove('hide');
    }else b.classList.add('hide');
  }

  // 月历右栏底部：本月小结（实收 / 未结 / 单数 + 查看统计 / 打印日程）
  function renderSideSummary(){
    var box=document.getElementById('side-summary'); if(!box) return;
    var ms=monthStats(viewYear,viewMonth);
    // 接下来 3 条近期档期（今天及以后）
    var today=todayStr();
    var up=events.filter(function(e){return normDate(e.date)>=today;}).sort(function(a,b){return a.date<b.date?-1:(a.date>b.date?1:0);}).slice(0,3);
    var nextHtml='<div class="ss-next"><div class="ss-next-t">接下来</div>'+
      (up.length? up.map(function(e){ return '<div class="ss-next-row"><span class="d">'+esc(fmtDateShort(e.date))+'</span><span class="c" title="'+esc(e.client+' · '+e.project)+'">'+esc(e.client)+' · '+esc(e.project)+'</span></div>'; }).join('') : '<div class="ss-next-empty">近期暂无档期</div>')+
      '</div>';
    box.innerHTML='<div class="ss-title"><span>'+viewYear+'年'+(pad(viewMonth+1))+'月 小结</span></div>'+
      '<div class="ss-grid">'+
        '<div class="ss-cell"><div class="k">实收</div><div class="v">'+fmtMoney(ms.real)+'</div></div>'+
        '<div class="ss-cell"><div class="k">未结</div><div class="v'+(ms.un>0?' c-amber':'')+'">'+fmtMoney(ms.un)+'</div></div>'+
        '<div class="ss-cell"><div class="k">档期</div><div class="v">'+ms.cnt+' 单</div></div>'+
      '</div>'+
      nextHtml+
      '<div class="ss-acts"><button class="btn ghost" type="button" id="ss-to-stat">查看统计</button><button class="btn ghost" type="button" id="ss-print">打印日程</button></div>';
    var b1=document.getElementById('ss-to-stat'); if(b1) b1.onclick=function(){ switchTab('stat'); };
    var b2=document.getElementById('ss-print'); if(b2) b2.onclick=function(){ openPrintPreview(); };
  }

  // ---------- 打印日程（预览弹层 / 打印·另存 PDF / 导出 PNG 图片） ----------
  // 微信、QQ 等内置浏览器和部分手机壳里 window.print() 会静默失效，所以先给一个 WYSIWYG 预览：
  //   · 桌面 / 标准浏览器：点「打印 / 另存为 PDF」走系统打印（只打印预览里的 .print-sheet）
  //   · 不支持打印的环境：点「导出图片」用 Canvas 生成高清 PNG，长按保存或下载后打印
  var printCtx={y:0,m:0}, printImgUrl='';
  function monthEventsSorted(y,m){
    return events.filter(function(e){var d=parseDate(e.date);return d.getFullYear()===y&&d.getMonth()===m;}).sort(function(a,b){
      if(a.date!==b.date) return a.date<b.date?-1:1;
      var ca=a.createdAt||'', cb=b.createdAt||'';
      return ca<cb?-1:(ca>cb?1:0);
    });
  }
  // 与月历一致的 7 列网格（周一起始，补齐前后月，带真实年月日）
  function monthGridCells(y,m){
    var first=new Date(y,m,1), startDay=(first.getDay()+6)%7;
    var daysIn=new Date(y,m+1,0).getDate(), prevDays=new Date(y,m,0).getDate();
    var raw=[];
    for(var i=startDay-1;i>=0;i--) raw.push({d:prevDays-i,m:m-1,y:y,other:true});
    for(var d=1;d<=daysIn;d++) raw.push({d:d,m:m,y:y,other:false});
    var tail=7-(raw.length%7); if(tail===7)tail=0;
    for(var k=1;k<=tail;k++) raw.push({d:k,m:m+1,y:y,other:true});
    return raw.map(function(c){
      var mm=c.m, yy=c.y; if(mm<0){mm=11;yy--;} if(mm>11){mm=0;yy++;}
      return {d:c.d,m:mm,y:yy,other:c.other,date:ymd(yy,mm,c.d)};
    });
  }
  function weekdayOf(dateStr){
    if(!dateStr) return '';
    var p=dateStr.split('-');
    return WEEK_CN[new Date(+p[0],+p[1]-1,+p[2]).getDay()];
  }
  function printSheetSummary(y,m){
    var st=monthStats(y,m);
    return st.cnt+' 场 · 合同 '+fmtMoneyText(st.total)+' · 已收 '+fmtMoneyText(st.real)+' · 待收 '+fmtMoneyText(st.un);
  }
  function buildPrintSheetHTML(y,m){
    var list=monthEventsSorted(y,m);
    var map={}; list.forEach(function(e){var d=normDate(e.date); if(d){(map[d]=map[d]||[]).push(e);} });
    var cells=monthGridCells(y,m);
    var grid=WK.map(function(w){return '<div class="ps-wd">周'+w+'</div>';}).join('');
    cells.forEach(function(c){
      var lu=lunarCell(c.y,c.m+1,c.d);
      var evs=c.other?[]:(map[c.date]||[]);
      var evHtml=evs.map(function(e){
        return '<div class="ps-ev"><b>'+esc(e.client)+'</b> '+esc(e.project)+'<span class="amt"> · '+fmtMoneyText(e.amount)+'</span></div>';
      }).join('');
      grid+='<div class="ps-day'+(c.other?' other':'')+(evs.length?' has-ev':'')+'"><div class="ps-d"><span>'+c.d+'</span><span class="ps-l">'+esc(lu.label||'')+'</span></div>'+(evs.length?'<div class="ps-cnt">'+evs.length+' 场</div>':'')+evHtml+'</div>';
    });
    var rows=list.map(function(e){
      var dd=normDate(e.date);
      var sig=pendingShortText(e);
      return '<div class="ps-row"><span class="d">'+(dd?dd.slice(5)+' '+weekdayOf(dd):'—')+'</span>'+
        '<span class="m"><b>'+esc(e.client)+'</b> · '+esc(e.project)+' · '+esc(e.category)+'</span>'+
        '<span class="a">合同 '+fmtMoneyText(e.amount)+' · 已收 '+fmtMoneyText(received(e))+' · '+sig+'</span></div>';
    }).join('');
    return '<div class="ps-head"><div class="ps-title">'+y+'年'+(m+1)+'月 日程表</div><div class="ps-sub">档期记录工作台 · '+printSheetSummary(y,m)+'</div></div>'+
      '<div class="ps-grid">'+grid+'</div>'+
      '<div class="ps-list"><div class="ps-list-t">本月档期明细（'+list.length+' 条）</div>'+(list.length?rows:'<div class="ps-empty">本月暂无档期记录</div>')+'</div>'+
      '<div class="ps-foot">打印时间 '+fmtDateTime(new Date().toISOString())+'</div>';
  }
  function openPrintPreview(){
    printCtx={y:viewYear,m:viewMonth};
    document.getElementById('print-mtitle').textContent='打印预览 · '+viewYear+'年'+(viewMonth+1)+'月 日程表';
    document.getElementById('print-sheet').innerHTML=buildPrintSheetHTML(viewYear,viewMonth);
    openOverlay('print-mask','#print-go');
    document.getElementById('print-mask').style.display='flex';
  }
  function closePrintPreview(){
    var m=document.getElementById('print-mask'); if(!m||m.style.display==='none') return;
    closeOverlay('print-mask'); m.style.display='none';
  }
  function doPrintSheet(){
    if(typeof window.print!=='function'){ toast('当前浏览器不支持直接打印，请改用「导出图片」','error'); return; }
    document.body.classList.add('print-preview-open');
    var after=function(){ document.body.classList.remove('print-preview-open'); };
    window.addEventListener('afterprint',after,{once:true});
    try{ window.print(); }
    catch(e){ after(); toast('调起打印失败，请改用「导出图片」','error'); return; }
    setTimeout(after,500); // 兜底：个别浏览器 afterprint 触发时机不稳定
  }
  // Canvas 工具：文本截断加省略号 / 圆角矩形
  function fitText(ctx,text,maxW){
    if(ctx.measureText(text).width<=maxW) return text;
    var t=text;
    while(t.length>1 && ctx.measureText(t+'…').width>maxW) t=t.slice(0,-1);
    return t+'…';
  }
  function roundedRect(ctx,x,y,w,h,r){
    ctx.beginPath();
    ctx.moveTo(x+r,y); ctx.lineTo(x+w-r,y); ctx.quadraticCurveTo(x+w,y,x+w,y+r);
    ctx.lineTo(x+w,y+h-r); ctx.quadraticCurveTo(x+w,y+h,x+w-r,y+h);
    ctx.lineTo(x+r,y+h); ctx.quadraticCurveTo(x,y+h,x,y+h-r);
    ctx.lineTo(x,y+r); ctx.quadraticCurveTo(x,y,x+r,y); ctx.closePath();
  }
  // 生成高清 PNG（1240px 宽）：标题+月历网格（含农历、每天档期）+ 本月明细 + 页脚
  function renderPrintImage(){
    var y=printCtx.y, m=printCtx.m;
    var list=monthEventsSorted(y,m);
    var map={}; list.forEach(function(e){var d=normDate(e.date); if(d){(map[d]=map[d]||[]).push(e);} });
    var cells=monthGridCells(y,m);
    var rows=Math.ceil(cells.length/7);
    var W=1240, padX=56, colW=(W-padX*2)/7;
    var yTitle=72, yGridTop=166, wdH=42, rowH=176;
    var gridBottom=yGridTop+wdH+rows*rowH;
    var listTop=gridBottom+54, rowH2=38;
    var H=listTop+36+Math.max(1,list.length)*rowH2+66;
    var cv=document.createElement('canvas'); cv.width=W; cv.height=H;
    var ctx=cv.getContext('2d');
    var SANS='"Microsoft YaHei","PingFang SC","Noto Sans CJK SC","Heiti SC",sans-serif';
    ctx.fillStyle='#fff'; ctx.fillRect(0,0,W,H);
    ctx.textBaseline='alphabetic'; ctx.textAlign='left';
    // 标题区
    ctx.fillStyle='#111'; ctx.font='800 40px '+SANS; ctx.fillText(y+'年'+(m+1)+'月 日程表', padX, yTitle);
    ctx.fillStyle='#444'; ctx.font='400 20px '+SANS; ctx.fillText('档期记录工作台 · '+printSheetSummary(y,m), padX, yTitle+38);
    ctx.strokeStyle='#111'; ctx.lineWidth=3; ctx.beginPath(); ctx.moveTo(padX,yGridTop-22); ctx.lineTo(W-padX,yGridTop-22); ctx.stroke();
    // 星期表头
    ctx.fillStyle='#f0f0f0'; ctx.fillRect(padX,yGridTop,W-padX*2,wdH);
    ctx.fillStyle='#111'; ctx.font='700 19px '+SANS; ctx.textAlign='center';
    WK.forEach(function(w,i){ ctx.fillText('周'+w, padX+colW*i+colW/2, yGridTop+28); });
    ctx.textAlign='left';
    // 日期格
    cells.forEach(function(c,idx){
      var r=Math.floor(idx/7), col=idx%7;
      var x=padX+col*colW, yy=yGridTop+wdH+r*rowH;
      ctx.fillStyle=c.other?'#fafafa':'#ffffff'; ctx.fillRect(x,yy,colW,rowH);
      ctx.strokeStyle='#b5b5b5'; ctx.lineWidth=1; ctx.strokeRect(x+0.5,yy+0.5,colW,rowH);
      var lu=lunarCell(c.y,c.m+1,c.d);
      ctx.fillStyle=c.other?'#9a9a9a':'#111'; ctx.font='700 25px '+SANS;
      ctx.fillText(''+c.d, x+10, yy+31);
      var dw=ctx.measureText(''+c.d).width;
      if(lu.label){ ctx.font='400 15px '+SANS; ctx.fillStyle=c.other?'#aaaaaa':'#555'; ctx.fillText(lu.label, x+10+dw+10, yy+30); }
      if(!c.other){
        // 每天最多画 2 条档期卡片（浅灰圆角块：客户·项目 / 金额·状态），其余折叠为「+N 条（见明细）」
        var evs=map[c.date]||[], maxEv=2, by=yy+42;
        evs.slice(0,maxEv).forEach(function(e){
          var bx=x+6, bw2=colW-12, bh=42;
          ctx.fillStyle='#f0f0f0'; roundedRect(ctx,bx,by,bw2,bh,5); ctx.fill();
          // 第一行：客户（粗体）+ · 项目（常规，超长省略）
          ctx.font='700 14px '+SANS; ctx.fillStyle='#111';
          var cw=ctx.measureText(e.client).width;
          var clientShow=fitText(ctx, e.client, bw2-12);
          ctx.fillText(clientShow, bx+6, by+17);
          if(clientShow===e.client){
            var rest=' · '+e.project, rw=bw2-12-cw-2;
            if(rw>26){ ctx.font='400 14px '+SANS; ctx.fillStyle='#333'; ctx.fillText(fitText(ctx, rest, rw), bx+6+cw, by+17); }
          }
          // 第二行：金额 + 状态
          var sig2=pendingShortTextPlain(e);
          ctx.font='700 13px '+SANS; ctx.fillStyle='#444';
          ctx.fillText(fitText(ctx, fmtMoneyText(e.amount)+' · '+sig2, bw2-12), bx+6, by+35);
          by+=46;
        });
        if(evs.length>maxEv){ ctx.font='400 13px '+SANS; ctx.fillStyle='#666'; ctx.fillText('+'+(evs.length-maxEv)+' 条（见明细）', x+9, by+10); }
      }
    });
    // 明细列表
    ctx.fillStyle='#111'; ctx.font='800 24px '+SANS; ctx.fillText('本月档期明细（'+list.length+' 条）', padX, listTop);
    var ly=listTop+38;
    if(!list.length){ ctx.fillStyle='#555'; ctx.font='400 19px '+SANS; ctx.fillText('本月暂无档期记录', padX, ly+16); }
    var rightW=390, midW=W-padX*2-130-rightW-24;
    list.forEach(function(e){
      var dd=normDate(e.date);
      ctx.fillStyle='#111'; ctx.font='700 18px '+SANS; ctx.fillText(dd?(dd.slice(5)+' '+weekdayOf(dd)):'—', padX, ly+24);
      ctx.font='400 18px '+SANS; ctx.fillStyle='#222';
      ctx.fillText(fitText(ctx, e.client+' · '+e.project+' · '+e.category, midW), padX+130, ly+24);
      var sig=pendingShortTextPlain(e);
      ctx.textAlign='right'; ctx.font='700 18px '+SANS; ctx.fillStyle='#111';
      ctx.fillText('合同 '+fmtMoneyText(e.amount)+' · '+sig, W-padX, ly+24);
      ctx.textAlign='left';
      ctx.strokeStyle='#d5d5d5'; ctx.lineWidth=1; ctx.setLineDash([4,4]); ctx.beginPath(); ctx.moveTo(padX,ly+rowH2-8); ctx.lineTo(W-padX,ly+rowH2-8); ctx.stroke(); ctx.setLineDash([]);
      ly+=rowH2;
    });
    // 页脚
    ctx.fillStyle='#777'; ctx.font='400 15px '+SANS; ctx.textAlign='right';
    ctx.fillText('打印时间 '+fmtDateTime(new Date().toISOString())+' · 档期记录工作台', W-padX, H-26);
    ctx.textAlign='left';
    return cv;
  }
  // 图片预览弹层通用逻辑（日程表图片 / 未结账单图片共用：手机长按保存、桌面下载）
  function showPrintImage(blob, title, filename, tip){
    if(printImgUrl){ try{ URL.revokeObjectURL(printImgUrl); }catch(e){} }
    printImgUrl=URL.createObjectURL(blob);
    var img=document.getElementById('print-img-el'); img.src=printImgUrl; img.alt=title+'（长按保存或下载）';
    var t=document.getElementById('print-img-title'); if(t) t.textContent=title;
    var tp=document.getElementById('print-img-tip'); if(tp) tp.textContent=tip;
    var dl=document.getElementById('print-img-dl');
    dl.href=printImgUrl; dl.setAttribute('download', filename);
    openOverlay('print-img-mask','#print-img-dl');
    document.getElementById('print-img-mask').style.display='flex';
  }
  function openPrintImage(){
    var cv;
    try{ cv=renderPrintImage(); }catch(e){ toast('生成图片失败，请改用打印','error'); return; }
    cv.toBlob(function(blob){
      if(!blob){ toast('生成图片失败，请改用打印','error'); return; }
      showPrintImage(blob,'日程表图片',printCtx.y+'年'+(printCtx.m+1)+'月-日程表.png','手机端长按图片可保存到相册；桌面端点「下载图片」，也可直接打印图片。');
    },'image/png');
  }
  function closePrintImage(){
    var m=document.getElementById('print-img-mask'); if(!m||m.style.display==='none') return;
    closeOverlay('print-img-mask'); m.style.display='none';
  }

  // ---------- 未结账单导出图片（分享用，1080px 宽 PNG；导出当前全部未结账单，不受页面折叠/前 5 条限制） ----------
  function renderUnsettledImage(){
    var ud=unsettledData();
    var W=1080, padX=56;
    var SANS='"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif';
    var groups=[];
    if(ud.over.length) groups.push({name:'已逾期', dot:'#c0392b', sub:ud.over.length+' 笔 · 待收 '+fmtMoneyText(ud.sumOver), list:ud.over, tbd:false});
    if(ud.soon.length) groups.push({name:'今天到期', dot:'#b7791f', sub:ud.soon.length+' 笔 · 待收 '+fmtMoneyText(ud.sumSoon), list:ud.soon, tbd:false});
    if(ud.tbd.length) groups.push({name:'金额未定', dot:'#9a9a9a', sub:ud.tbd.length+' 笔 · 合同 ¥0', list:ud.tbd, tbd:true});
    var headH=152, gHeadH=58, rowH=54, gGap=20, footH=62;
    var bodyH=0; groups.forEach(function(g){ bodyH+=gHeadH+g.list.length*rowH+gGap; });
    var H=headH+bodyH+footH;
    var cv=document.createElement('canvas'); cv.width=W; cv.height=H;
    var ctx=cv.getContext('2d');
    ctx.fillStyle='#fff'; ctx.fillRect(0,0,W,H); ctx.textBaseline='alphabetic';
    // 标题与汇总
    ctx.fillStyle='#111'; ctx.font='800 42px '+SANS; ctx.fillText('未结账单', padX, 72);
    ctx.fillStyle='#555'; ctx.font='400 20px '+SANS; ctx.fillText('截至今天 · 全部年份 · '+ud.metaText, padX, 110);
    ctx.strokeStyle='#111'; ctx.lineWidth=3; ctx.beginPath(); ctx.moveTo(padX,132); ctx.lineTo(W-padX,132); ctx.stroke();
    var y=headH;
    groups.forEach(function(g){
      // 分组头：色点 + 组名 + 小计 + 虚线
      ctx.fillStyle=g.dot; ctx.beginPath(); ctx.arc(padX+7, y+24, 7, 0, Math.PI*2); ctx.fill();
      ctx.fillStyle='#111'; ctx.font='700 25px '+SANS; ctx.fillText(g.name, padX+26, y+33);
      var nw=ctx.measureText(g.name).width;
      ctx.fillStyle='#666'; ctx.font='400 17px '+SANS; ctx.fillText(g.sub, padX+26+nw+14, y+32);
      ctx.strokeStyle='#d0d0d0'; ctx.lineWidth=1; ctx.setLineDash([5,5]); ctx.beginPath(); ctx.moveTo(padX,y+46); ctx.lineTo(W-padX,y+46); ctx.stroke(); ctx.setLineDash([]);
      var ry=y+46;
      g.list.forEach(function(e,idx){
        var dd=normDate(e.date), due=dueDateOf(e);
        var dateStr=g.tbd?(dd||'—'):(due||'—');
        ctx.font='400 19px '+SANS; ctx.fillStyle='#555'; ctx.fillText(dateStr, padX, ry+34);
        ctx.font='500 21px '+SANS; ctx.fillStyle='#111';
        ctx.fillText(fitText(ctx, e.client||'', W-padX*2-172-190), padX+172, ry+34);
        var amtStr=g.tbd?'金额未定':fmtMoneyText(remaining(e));
        ctx.textAlign='right';
        if(g.tbd){ ctx.font='500 18px '+SANS; ctx.fillStyle='#777'; }
        else { ctx.font='700 21px '+SANS; ctx.fillStyle='#a85c08'; }
        ctx.fillText(amtStr, W-padX, ry+34);
        ctx.textAlign='left';
        if(idx<g.list.length-1){ ctx.strokeStyle='#ececec'; ctx.lineWidth=1; ctx.setLineDash([4,4]); ctx.beginPath(); ctx.moveTo(padX,ry+52); ctx.lineTo(W-padX,ry+52); ctx.stroke(); ctx.setLineDash([]); }
        ry+=rowH;
      });
      y=ry+gGap;
    });
    // 页脚
    ctx.fillStyle='#888'; ctx.font='400 15px '+SANS; ctx.textAlign='right';
    ctx.fillText('生成时间 '+fmtDateTime(new Date().toISOString())+' · 档期记录工作台', W-padX, H-26);
    ctx.textAlign='left';
    return cv;
  }
  function exportUnsettledImage(){
    var ud=unsettledData();
    if(!ud.cnt){ toast('截至今天没有未结账单'); return; }
    var cv;
    try{ cv=renderUnsettledImage(); }catch(e){ toast('生成图片失败','error'); return; }
    cv.toBlob(function(blob){
      if(!blob){ toast('生成图片失败','error'); return; }
      showPrintImage(blob,'未结账单图片','未结账单-'+todayStr()+'.png','手机端长按图片可保存到相册或直接转发；桌面端点「下载图片」后分享。图片包含当前全部未结账单（不受页面折叠/前 5 条限制）。');
    },'image/png');
  }

  function renderAll(){
    updateTrashBadge();
    renderToday();
    renderCalHead();
    renderCal();
    renderStats();
    renderRemind();
    renderSideSummary();
    renderTopClients();
    fillFilterOptions();
    renderLedger();
    checkBackupTip();
  }

  // ---------- 临近未结提醒 ----------
  function renderRemind(){
    var t=todayStr(); var td=parseDate(t);
    var overAmt=0,overCnt=0,soonAmt=0,soonCnt=0;
    events.forEach(function(e){
      if(!needsCollect(e) || remaining(e)<=0)return; // 只提醒有明确待收金额的档期（0 金额待收款不按逾期/到期提醒）
      var due=dueDateOf(e); if(!due)return;
      if(due<t){overCnt++;overAmt+=remaining(e);}
      else{var diff=Math.round((parseDate(due)-td)/86400000); if(diff<=30){soonCnt++;soonAmt+=remaining(e);}}
    });
    var box=document.getElementById('remind-box');
    if(overCnt===0&&soonCnt===0){box.innerHTML='<div class="remind-ok">全部已结，暂无从收回的款项</div>';return;}
    box.innerHTML=
      '<div class="remind-item over"><div><div class="ri-label">逾期未结</div><div class="ri-sub">'+overCnt+' 笔未收回</div></div><div class="ri-amt">'+fmtMoney(overAmt)+'</div></div>'+
      '<div class="remind-item soon"><div><div class="ri-label">30天内待结</div><div class="ri-sub">'+soonCnt+' 笔将到期</div></div><div class="ri-amt">'+fmtMoney(soonAmt)+'</div></div>';
  }

  // ---------- 客户 Top 排行 ----------
  function renderTopClients(){
    var map={};
    events.forEach(function(e){
      var c=map[e.client]||(map[e.client]={total:0,settled:0,un:0,cnt:0});
      c.total+=e.amount; c.cnt++; c.settled+=received(e); c.un+=remaining(e);
    });
    var arr=Object.keys(map).map(function(k){return {name:k,o:map[k]};});
    arr.sort(function(a,b){return b.o.total-a.o.total;});
    arr=arr.slice(0,5);
    var box=document.getElementById('top-clients');
    if(!arr.length){box.innerHTML='<div class="empty-hint">暂无客户数据，先去月历建档期吧</div>';return;}
    var max=arr[0].o.total||1;
    box.innerHTML=arr.map(function(it){
      var o=it.o; var pct=Math.max(4,Math.round(o.total/max*100));
      var ps=o.total?Math.round(o.settled/o.total*100):0;
      return '<div class="tc-row" data-tip="'+esc(it.name+' · 合同 '+fmtMoneyText(o.total)+' · 已收 '+fmtMoneyText(o.settled)+' · 未收 '+fmtMoneyText(o.un))+'">'+
        '<div class="tc-head"><span class="tc-name">'+esc(it.name)+'</span><span class="tc-amt">'+fmtMoney(o.total)+'</span></div>'+
        '<div class="tc-bar"><div class="tc-fill" style="width:'+pct+'%"><div class="tc-settle" style="width:'+ps+'%"></div></div></div>'+
        '<div class="tc-sub">'+o.cnt+' 笔 · 已结 '+fmtMoney(o.settled)+' / 未结 '+fmtMoney(o.un)+'</div>'+
      '</div>';
    }).join('');
  }

  // ---------- 资料库管理（类型 / 客户 / 项目） ----------
  var pendingCatDelete=null, pendingClientDel=null, pendingProjectDel=null;
  function openCatModal(){
    renderCatManage();
    openOverlay('cat-mask','#cat-new');
    document.getElementById('cat-mask').style.display='flex';
    document.getElementById('cat-new').focus();
  }
  function closeCatModal(){
    closeOverlay('cat-mask');
    document.getElementById('cat-mask').style.display='none';
    pendingCatDelete=pendingClientDel=pendingProjectDel=null;
  }
  function renderCatManage(){
    // 类型
    var list=document.getElementById('cat-list-manage');
    list.innerHTML=categories.map(function(c,i){
      return '<div class="cat-row"><span>'+esc(c)+'</span><div class="cr-acts"><button data-rename="'+i+'">重命名</button><button class="del" data-delcat="'+i+'">删除</button></div></div>';
    }).join('');
    list.querySelectorAll('[data-rename]').forEach(function(b){b.onclick=function(){renameCategory(+b.getAttribute('data-rename'));};});
    list.querySelectorAll('[data-delcat]').forEach(function(b){b.onclick=function(){askCatDelete(+b.getAttribute('data-delcat'));};});
    // 客户
    var cl=document.getElementById('client-list-manage');
    cl.innerHTML=clientOptions.map(function(c,i){
      return '<div class="cat-row"><span>'+esc(c)+'</span><div class="cr-acts"><button data-crename="'+i+'">重命名</button><button class="del" data-cdel="'+i+'">删除</button></div></div>';
    }).join('');
    cl.querySelectorAll('[data-crename]').forEach(function(b){b.onclick=function(){renameClient(+b.getAttribute('data-crename'));};});
    cl.querySelectorAll('[data-cdel]').forEach(function(b){b.onclick=function(){askClientDel(+b.getAttribute('data-cdel'));};});
    // 项目
    var pj=document.getElementById('project-list-manage');
    pj.innerHTML=projectOptions.map(function(c,i){
      return '<div class="cat-row"><span>'+esc(c)+'</span><div class="cr-acts"><button data-prename="'+i+'">重命名</button><button class="del" data-pdel="'+i+'">删除</button></div></div>';
    }).join('');
    pj.querySelectorAll('[data-prename]').forEach(function(b){b.onclick=function(){renameProject(+b.getAttribute('data-prename'));};});
    pj.querySelectorAll('[data-pdel]').forEach(function(b){b.onclick=function(){askProjectDel(+b.getAttribute('data-pdel'));};});
  }
  function addCategory(){
    var inp=document.getElementById('cat-new');
    var v=inp.value.trim();
    if(!v)return;
    if(categories.indexOf(v)>=0){toast('该类型已存在','error');return;}
    categories.push(v); cfgStampAdded('categories',v); inp.value=''; save(); renderCatManage(); fillFilterOptions(); renderLedger();
    toast('已添加类型「'+v+'」');
  }
  function renameCategory(i){
    var old=categories[i];
    var nn=prompt('将「'+old+'」重命名为：',old);
    if(nn==null)return; nn=nn.trim();
    if(!nn)return;
    if(categories.indexOf(nn)>=0&&nn!==old){alert('该类型名称已存在');return;}
    categories[i]=nn;
    cfgStampDeleted('categories',old); cfgStampAdded('categories',nn);
    events.forEach(function(e){if(e.category===old)e.category=nn;});
    save(); renderCatManage(); fillFilterOptions(); renderAll();
  }
  function askCatDelete(i){
    if(categories.length<=1){alert('至少保留一个类型');return;}
    pendingCatDelete=i;
    showConfirm('删除类型','确定删除「'+categories[i]+'」？该类型下的 '+countCat(categories[i])+' 条档期将改为「其他」。');
  }
  function countCat(c){var n=0;events.forEach(function(e){if(e.category===c)n++;});return n;}
  // 客户库
  function addClient(){
    var inp=document.getElementById('client-new');
    var v=inp.value.trim();
    if(!v)return;
    if(clientOptions.indexOf(v)>=0){toast('该客户已存在','error');return;}
    clientOptions.push(v); cfgStampAdded('clients',v); inp.value=''; save(); renderCatManage(); fillQuickLists();
    toast('已添加客户「'+v+'」');
  }
  function renameClient(i){
    var old=clientOptions[i];
    var nn=prompt('将「'+old+'」重命名为：',old);
    if(nn==null)return; nn=nn.trim();
    if(!nn)return;
    if(clientOptions.indexOf(nn)>=0&&nn!==old){alert('该客户已存在');return;}
    clientOptions[i]=nn;
    cfgStampDeleted('clients',old); cfgStampAdded('clients',nn);
    events.forEach(function(e){if(e.client===old)e.client=nn;});
    save(); renderCatManage(); fillQuickLists(); renderAll();
  }
  function askClientDel(i){
    if(clientOptions.length<=1){alert('至少保留一个客户');return;}
    pendingClientDel=i;
    showConfirm('删除客户','确定从客户库删除「'+clientOptions[i]+'」？已使用该客户的档期记录文字保持不变。');
  }
  // 项目库
  function addProject(){
    var inp=document.getElementById('project-new');
    var v=inp.value.trim();
    if(!v)return;
    if(projectOptions.indexOf(v)>=0){toast('该项目已存在','error');return;}
    projectOptions.push(v); cfgStampAdded('projects',v); inp.value=''; save(); renderCatManage(); fillQuickLists();
    toast('已添加项目「'+v+'」');
  }
  function renameProject(i){
    var old=projectOptions[i];
    var nn=prompt('将「'+old+'」重命名为：',old);
    if(nn==null)return; nn=nn.trim();
    if(!nn)return;
    if(projectOptions.indexOf(nn)>=0&&nn!==old){alert('该项目已存在');return;}
    projectOptions[i]=nn;
    cfgStampDeleted('projects',old); cfgStampAdded('projects',nn);
    events.forEach(function(e){if(e.project===old)e.project=nn;});
    save(); renderCatManage(); fillQuickLists(); renderAll();
  }
  function askProjectDel(i){
    if(projectOptions.length<=1){alert('至少保留一个项目');return;}
    pendingProjectDel=i;
    showConfirm('删除项目','确定从项目库删除「'+projectOptions[i]+'」？已使用该项目的档期记录文字保持不变。');
  }

  // ---------- 事件绑定 ----------
  // ---------- 明暗主题 ----------
  var ICON_SUN='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  var ICON_MOON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/></svg>';
  var ICON_EYE='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
  var ICON_AUTO='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" stroke="none"/></svg>';
  // 四态循环：护眼米黄 → 纯白 → 暗色 → 跟随系统 → 护眼米黄
  var THEMES=[
    {id:'warm',  label:'护眼米黄', icon:ICON_EYE,  next:'纯白模式'},
    {id:'light', label:'纯白',     icon:ICON_SUN,  next:'暗色模式'},
    {id:'dark',  label:'暗色',     icon:ICON_MOON, next:'跟随系统'},
    {id:'auto',  label:'跟随系统', icon:ICON_AUTO, next:'护眼米黄模式'}
  ];
  function effectiveTheme(t){
    if(t==='auto'){ try{ return (window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches)?'dark':'warm'; }catch(e){ return 'warm'; } }
    return (t==='warm'||t==='light'||t==='dark')?t:'warm';
  }
  // 当前主题偏好（可能是 auto）；实际渲染主题见 data-theme 属性
  function currentTheme(){
    try{ var t=localStorage.getItem('wb_dangqi_theme'); if(t==='warm'||t==='light'||t==='dark'||t==='auto') return t; }catch(e){}
    var a=document.documentElement.getAttribute('data-theme');
    return (a==='warm'||a==='light'||a==='dark')?a:'warm';
  }
  function themeMeta(id){
    for(var i=0;i<THEMES.length;i++){ if(THEMES[i].id===id) return THEMES[i]; }
    return THEMES[0];
  }
  function updateThemeBtn(){
    var btn=document.getElementById('btn-theme');
    if(!btn)return;
    var meta=themeMeta(currentTheme());
    btn.innerHTML=meta.icon;
    btn.title='切换为'+meta.next;
    btn.setAttribute('aria-label','切换主题（当前：'+meta.label+'）');
    // 状态栏 / 地址栏主题色跟随实际渲染主题：暗色 = 中性黑，其余 = 品牌棕金
    var tmeta=document.querySelector('meta[name="theme-color"]');
    if(tmeta) tmeta.setAttribute('content', effectiveTheme(currentTheme())==='dark'?'#0f1013':'#a6631c');
  }
  function applyTheme(t){
    if(t!=='warm'&&t!=='light'&&t!=='dark'&&t!=='auto') t='warm';
    document.documentElement.setAttribute('data-theme',effectiveTheme(t));
    if(window.__dangqiTheme && window.__dangqiTheme.write) window.__dangqiTheme.write(t);
    else { try{ localStorage.setItem('wb_dangqi_theme',t); }catch(e){} }
    updateThemeBtn();
  }
  function toggleTheme(){
    var cur=currentTheme(), idx=0;
    for(var i=0;i<THEMES.length;i++){ if(THEMES[i].id===cur) idx=i; }
    applyTheme(THEMES[(idx+1)%THEMES.length].id);
    if(typeof store!=='undefined' && store && store.schedulePush) store.schedulePush();
  }
  // 跟随系统：系统深浅色切换时，若当前偏好为 auto 立即跟随
  try{
    var _mqDark=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)');
    var _onSchemeChange=function(){ if(currentTheme()==='auto'){ document.documentElement.setAttribute('data-theme',effectiveTheme('auto')); updateThemeBtn(); } };
    if(_mqDark){ if(_mqDark.addEventListener) _mqDark.addEventListener('change',_onSchemeChange); else if(_mqDark.addListener) _mqDark.addListener(_onSchemeChange); }
  }catch(e){}
  function openCloudModal(){
    if(window.__dangqi_cloud) window.__dangqi_cloud.updateCloudUI();
    openOverlay('cloud-mask');
    document.getElementById('cloud-mask').style.display='flex';
  }
  function closeCloudModal(){ closeOverlay('cloud-mask'); document.getElementById('cloud-mask').style.display='none'; }

  function bind(){
    // tabs
    document.querySelectorAll('.nav button').forEach(function(b){
      b.setAttribute('role','tab');
      b.onclick=function(){
        document.querySelectorAll('.nav button').forEach(function(x){x.classList.remove('active');x.setAttribute('aria-selected','false');});
        b.classList.add('active');
        b.setAttribute('aria-selected','true');
        document.querySelectorAll('.panel').forEach(function(p){p.classList.remove('active');});
        document.getElementById('panel-'+b.getAttribute('data-tab')).classList.add('active');
      };
    });
    // 柱状图口径切换：合同额 / 实收（记住上次选择）
    document.querySelectorAll('#chart-mode button').forEach(function(b){
      b.onclick=function(){
        var m=b.getAttribute('data-cm'); if(m===chartMode) return;
        chartMode=m; try{ localStorage.setItem('wb_dangqi_chart_mode',m); }catch(e){}
        renderChart();
      };
    });
    // calendar nav（« » 年度翻页已移除：年月标题可点开滚轮选择器，一次跳任意年月）
    document.getElementById('prev-month').onclick=function(){calAnim='prev';viewMonth--;if(viewMonth<0){viewMonth=11;viewYear--;}renderAll();};
    document.getElementById('next-month').onclick=function(){calAnim='next';viewMonth++;if(viewMonth>11){viewMonth=0;viewYear++;}renderAll();};
    // 手机端：在月历网格上左右滑动切月
    (function(){
      var g=document.getElementById('cal-grid'); var sx=0,sy=0,st=0;
      g.addEventListener('touchstart',function(e){ if(!e.touches||e.touches.length!==1)return; sx=e.touches[0].clientX; sy=e.touches[0].clientY; st=Date.now(); },{passive:true});
      g.addEventListener('touchend',function(e){
        if(!e.changedTouches||e.changedTouches.length!==1)return;
        if(Date.now()-st>600) return;
        var dx=e.changedTouches[0].clientX-sx, dy=e.changedTouches[0].clientY-sy;
        if(Math.abs(dx)<60||Math.abs(dy)>50) return;
        if(dx<0){ calAnim='next'; viewMonth++; if(viewMonth>11){viewMonth=0;viewYear++;} }
        else { calAnim='prev'; viewMonth--; if(viewMonth<0){viewMonth=11;viewYear--;} }
        renderAll();
      },{passive:true});
    })();
    // 月历悬停浮卡（桌面）：当天场数 · 合同合计 · 待收合计 + 明细
    (function(){
      var grid=document.getElementById('cal-grid'), tip=document.getElementById('cal-tip');
      if(!grid||!tip) return;
      function hideTip(){ tip.hidden=true; }
      grid.addEventListener('mouseleave',hideTip);
      grid.addEventListener('click',hideTip);
      grid.addEventListener('mouseover',function(ev){
        var cell=ev.target&&ev.target.closest?ev.target.closest('.cell.has-events,.cell.all-settled'):null;
        if(!cell){ hideTip(); return; }
        var ds=cell.getAttribute('data-date'); if(!ds||(tip.getAttribute('data-for')===ds&&!tip.hidden)) return;
        var list=byDate()[ds]||[]; if(!list.length){ hideTip(); return; }
        var tot=0,un=0,pendN=0,rows='';
        list.forEach(function(e){
          var amt=Math.max(Number(e.amount)||0, received(e)); tot+=amt;
          if(needsCollect(e)){un+=remaining(e);pendN++;}
          var st=isFullySettled(e);
          rows+='<div class="ct-row"><span class="ct-c">'+esc(e.client)+'</span><span class="ct-p">'+esc(e.project)+'</span><span class="ct-a '+(st?'c-green':'c-amber')+'">'+fmtMoney(e.amount)+'</span></div>';
        });
        var info=fmtDateInfo(ds);
        tip.innerHTML='<div class="ct-h"><b>'+esc(info?info.main:ds)+'</b><span>'+esc(info?info.lunar:'')+'</span></div>'+
          '<div class="ct-sum">'+list.length+' 场 · 合同 '+fmtMoney(tot)+(un>0?' · 待收 '+fmtMoney(un):(pendN>0?' · 待收款 '+pendN+' 笔':' · 已全部收齐'))+'</div>'+rows;
        tip.setAttribute('data-for',ds);
        tip.hidden=false;
        var r=cell.getBoundingClientRect(), tw=tip.offsetWidth, th=tip.offsetHeight;
        var left=Math.min(Math.max(8,r.left+r.width/2-tw/2), window.innerWidth-tw-8);
        var top=r.bottom+8; if(top+th>window.innerHeight-8) top=Math.max(8,r.top-th-8);
        tip.style.left=Math.round(left)+'px'; tip.style.top=Math.round(top)+'px';
      });
    })();
    // 图表悬停提示（柱状图 / 每月单数 / 客户 Top5）
    (function(){
      var tip=document.getElementById('chart-tip'); if(!tip) return;
      function hide(){ tip.hidden=true; }
      ['chart','month-counts','top-clients'].forEach(function(id){
        var box=document.getElementById(id); if(!box) return;
        box.addEventListener('mouseleave',hide);
        box.addEventListener('mousemove',function(ev){
          var t=ev.target&&ev.target.closest?ev.target.closest('[data-tip]'):null;
          if(!t){ hide(); return; }
          var txt=t.getAttribute('data-tip');
          if(tip.textContent!==txt){ tip.textContent=txt; tip.hidden=false; }
          var tw=tip.offsetWidth, th=tip.offsetHeight;
          var left=Math.min(Math.max(8,ev.clientX+14), window.innerWidth-tw-8);
          var top=ev.clientY-th-12; if(top<8) top=ev.clientY+16;
          tip.style.left=Math.round(left)+'px'; tip.style.top=Math.round(top)+'px';
        });
      });
      window.addEventListener('scroll',hide,{passive:true});
    })();
    var ymEl=document.getElementById('ym-label');
    ymEl.onclick=function(){openWheelPicker('jump');};
    ymEl.onkeydown=function(ev){if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();openWheelPicker('jump');}};
    document.getElementById('btn-today').onclick=function(){var d=new Date();viewYear=d.getFullYear();viewMonth=d.getMonth();renderAll();switchTab('cal');};
    // backup
    document.getElementById('btn-export').onclick=exportJSON;
    document.getElementById('btn-import').onclick=function(){document.getElementById('file-input').click();};
    document.getElementById('file-input').onchange=function(e){if(e.target.files[0])importJSON(e.target.files[0]);e.target.value='';};
    document.getElementById('btn-csv').onclick=exportCSV;
    document.getElementById('btn-clear').onclick=askClear;
    document.getElementById('btn-trash').onclick=openTrash;
    document.getElementById('trash-close').onclick=closeTrash;
    document.getElementById('trash-mask').onclick=function(e){if(e.target.id==='trash-mask')closeTrash();};
    document.getElementById('trash-list').addEventListener('click',function(e){
      var rid=e.target.getAttribute('data-restore');
      var pid=e.target.getAttribute('data-purge');
      if(rid) restoreFromTrash(rid);
      else if(pid) purgeFromTrash(pid);
    });
    // drawer
    document.getElementById('drawer-close').onclick=closeDrawer;
    document.getElementById('drawer-mask').onclick=function(e){if(e.target.id==='drawer-mask')closeDrawer();};
    // 打印预览 / 导出图片
    document.getElementById('print-close').onclick=closePrintPreview;
    document.getElementById('print-cancel').onclick=closePrintPreview;
    document.getElementById('print-mask').onclick=function(e){if(e.target.id==='print-mask')closePrintPreview();};
    document.getElementById('print-go').onclick=doPrintSheet;
    document.getElementById('print-img').onclick=openPrintImage;
    var ugEx=document.getElementById('ug-export'); if(ugEx) ugEx.onclick=exportUnsettledImage;
    document.getElementById('print-img-close').onclick=closePrintImage;
    document.getElementById('print-img-mask').onclick=function(e){if(e.target.id==='print-img-mask')closePrintImage();};
    // form
    document.getElementById('form-close').onclick=closeForm;
    document.getElementById('form-cancel').onclick=closeForm;
    document.getElementById('form-save').onclick=saveForm;
    document.getElementById('btn-add-payment').onclick=function(){formPayments.push({amount:'',date:todayStr()});renderPayments();};
    document.getElementById('f-amount').addEventListener('input',updatePayTotal);
    document.getElementById('form-mask').onclick=function(e){if(e.target.id==='form-mask')closeForm();};
    // 带农历的自绘日期按钮 → 打开滚轮选择器
    document.getElementById('f-date-btn').onclick=function(){ openWheelPicker('f-date',document.getElementById('f-date').value); };
    document.getElementById('f-due-btn').onclick=function(){ openWheelPicker('f-due',document.getElementById('f-due').value||document.getElementById('f-date').value); };
    // 空状态按钮统一委托（月历 / 统计 / 台账里的「新建第一条档期」）
    document.addEventListener('click',function(e){
      var t=e.target&&e.target.closest?e.target.closest('[data-empty-new]'):null;
      if(t){ e.preventDefault(); openForm(null,todayStr()); }
    });
    // confirm
    document.getElementById('confirm-close').onclick=closeConfirm;
    document.getElementById('confirm-cancel').onclick=closeConfirm;
    document.getElementById('confirm-ok').onclick=doConfirm;
    document.getElementById('confirm-mask').onclick=function(e){if(e.target.id==='confirm-mask')closeConfirm();};
    // settle（标记已结）
    document.getElementById('settle-close').onclick=closeSettleModal;
    document.getElementById('settle-cancel').onclick=closeSettleModal;
    document.getElementById('settle-ok').onclick=confirmSettle;
    document.getElementById('settle-mask').onclick=function(e){if(e.target.id==='settle-mask')closeSettleModal();};
    // 清空二次确认
    document.getElementById('clear-close').onclick=closeClearFinal;
    document.getElementById('clear-cancel').onclick=closeClearFinal;
    document.getElementById('clear-final').onclick=doFinalClear;
    document.getElementById('clear-input').addEventListener('input',onClearInput);
    document.getElementById('clear-mask').onclick=function(e){if(e.target.id==='clear-mask')closeClearFinal();};
    // filters：搜索框 / 下拉监听 + 状态 chips
    ['f-keyword','f-category','f-year'].forEach(function(id){
      document.getElementById(id).addEventListener('input',renderLedger);
      document.getElementById(id).addEventListener('change',renderLedger);
    });
    document.querySelectorAll('#f-chips button').forEach(function(b){
      b.onclick=function(){
        document.getElementById('f-status').value=b.getAttribute('data-fst')||'';
        document.querySelectorAll('#f-chips button').forEach(function(x){ var on=(x===b); x.classList.toggle('on',on); x.setAttribute('aria-pressed',on?'true':'false'); });
        renderLedger();
      };
    });
    // 滚轮日期选择器
    var WHEEL_ITEM_H=36;
    function buildWheel(colId,start,end,padZero){
      var items=document.getElementById(colId).querySelector('.wheel-items');
      items.innerHTML='';
      for(var i=start;i<=end;i++){
        var v=padZero?pad(i):String(i);
        var d=document.createElement('div');
        d.className='wheel-item'; d.dataset.value=String(i); d.textContent=v;
        items.appendChild(d);
      }
    }
    function wheelIdx(colEl){return Math.round(colEl.scrollTop/WHEEL_ITEM_H);}
    function wheelSelected(colEl){
      var items=colEl.querySelectorAll('.wheel-item');
      var idx=wheelIdx(colEl); if(idx<0||idx>=items.length)return null;
      return +items[idx].dataset.value;
    }
    function setWheelValue(colEl,value){
      var items=colEl.querySelectorAll('.wheel-item');
      items.forEach(function(it,i){
        var on=(+it.dataset.value===value);
        it.classList.toggle('active',on);
        if(on){ wheelSuppress=true; colEl.scrollTop=i*WHEEL_ITEM_H; setTimeout(function(){wheelSuppress=false;},40); }
      });
    }
    function updateWheelActive(colEl){
      var idx=wheelIdx(colEl);
      colEl.querySelectorAll('.wheel-item').forEach(function(it,i){it.classList.toggle('active',i===idx);});
    }
    function syncDayWheel(){
      var y=wheelSelected(document.getElementById('wheel-year'));
      var m=wheelSelected(document.getElementById('wheel-month'));
      if(y==null||m==null)return;
      var dayCol=document.getElementById('wheel-day');
      var max=daysInMonth(y,m-1);
      var curDay=wheelSelected(dayCol)||1; if(curDay>max)curDay=max;
      buildWheel('wheel-day',1,max,true);
      setWheelValue(dayCol,curDay);
    }
    var wheelSuppress=false;
    function attachWheel(colId,onSettle){
      var col=document.getElementById(colId);
      var t=null;
      col.addEventListener('scroll',function(){
        updateWheelActive(col);
        if(wheelSuppress)return;
        clearTimeout(t); t=setTimeout(function(){ if(onSettle)onSettle(); },120);
      },{passive:true});
    }
    attachWheel('wheel-year',function(){ syncDayWheel(); updateWheelPreview(); });
    attachWheel('wheel-month',function(){ syncDayWheel(); updateWheelPreview(); });
    attachWheel('wheel-day',updateWheelPreview);

    // 滚轮模式：'jump' 日历头部点年月只切年月；'create' 快速跳转并建档期；'f-date'/'f-due' 回填表单日期（带公历+农历预览）
    var wheelTarget='create';
    var WHEEL_TITLES={jump:'跳转年月',create:'选择日期','f-date':'选择档期日期','f-due':'选择约定回款日'};
    function wheelDateStr(){
      var y=wheelSelected(document.getElementById('wheel-year'));
      var m=wheelSelected(document.getElementById('wheel-month'));
      var d=wheelSelected(document.getElementById('wheel-day'));
      if(y==null||m==null||d==null) return '';
      return y+'-'+pad(m)+'-'+pad(d);
    }
    function updateWheelPreview(){
      var el=document.getElementById('wheel-preview'); if(!el) return;
      var ds=wheelDateStr(); if(!ds){ el.innerHTML=''; return; }
      var info=fmtDateInfo(ds);
      el.innerHTML='<b>'+info.main+'</b> · '+(info.lunar||'');
    }
    // 快捷日期：今天 / 明天 / 本周六 / 下周六（周一为一周开始）
    function weekdayPick(today, which){
      var p=today.split('-'); var t=new Date(+p[0],+p[1]-1,+p[2]);
      var dow=(t.getDay()+6)%7; // 周一=0
      function addDays(n){ var x=new Date(t.getFullYear(),t.getMonth(),t.getDate()+n); return x.getFullYear()+'-'+pad(x.getMonth()+1)+'-'+pad(x.getDate()); }
      if(which==='today') return today;
      if(which==='tomorrow') return addDays(1);
      var monOff=-dow;
      var sat=addDays(monOff+5);
      if(which==='sat'){ if(sat<today) sat=addDays(monOff+12); return sat; }
      if(which==='nextsat') return addDays(monOff+12);
      return today;
    }
    function setWheelDate(ds){
      var p=ds.split('-');
      setWheelValue(document.getElementById('wheel-year'),+p[0]);
      setWheelValue(document.getElementById('wheel-month'),+p[1]);
      syncDayWheel();
      setWheelValue(document.getElementById('wheel-day'),+p[2]);
      updateWheelPreview();
    }
    function openWheelPicker(mode,initDate){
      if(mode!=='jump'&&mode!=='create'&&mode!=='f-date'&&mode!=='f-due') mode='create';
      wheelTarget=mode;
      var now=new Date();
      var y,m,d;
      var init=normDate(initDate);
      if(init){ var ip=init.split('-'); y=+ip[0]; m=+ip[1]; d=+ip[2]; }
      else if(mode==='jump'){ y=viewYear||now.getFullYear(); m=(viewMonth!=null?viewMonth:now.getMonth())+1; d=Math.min(now.getDate(),daysInMonth(y,m-1)); }
      else { y=now.getFullYear(); m=now.getMonth()+1; d=now.getDate(); }
      var baseY=now.getFullYear();
      buildWheel('wheel-year',Math.min(baseY,y)-10,Math.max(baseY,y)+10,false);
      buildWheel('wheel-month',1,12,true);
      buildWheel('wheel-day',1,daysInMonth(y,m-1),true);
      setWheelValue(document.getElementById('wheel-year'),y);
      setWheelValue(document.getElementById('wheel-month'),m);
      setWheelValue(document.getElementById('wheel-day'),Math.min(d,daysInMonth(y,m-1)));
      var wt=document.getElementById('wheel-title'); if(wt) wt.textContent=WHEEL_TITLES[wheelTarget]||'选择日期';
      updateWheelPreview();
      document.getElementById('wheel-mask').classList.add('show');
      document.getElementById('wheel-drawer').classList.add('show');
    }
    function closeWheelPicker(){
      document.getElementById('wheel-drawer').classList.remove('show');
      document.getElementById('wheel-mask').classList.remove('show');
    }
    function confirmWheel(){
      var dateStr=wheelDateStr();
      if(!dateStr) return;
      closeWheelPicker();
      if(wheelTarget==='f-date'||wheelTarget==='f-due'){
        var el=document.getElementById(wheelTarget);
        el.value=dateStr;
        el.dispatchEvent(new Event('input',{bubbles:true}));
        el.dispatchEvent(new Event('change',{bubbles:true}));
        syncFormDates();
        return;
      }
      var p=dateStr.split('-'); var y=+p[0], m=+p[1], d=+p[2];
      viewYear=y; viewMonth=m-1;
      renderAll();
      if(wheelTarget==='create'){
        openDrawer(dateStr);
        document.getElementById('jump-trigger-text').textContent=y+'/'+pad(m)+'/'+pad(d);
      }
    }
    document.getElementById('jump-trigger').onclick=function(){ openWheelPicker('create'); };
    document.getElementById('wheel-mask').onclick=closeWheelPicker;
    document.getElementById('wheel-cancel').onclick=closeWheelPicker;
    document.getElementById('wheel-ok').onclick=confirmWheel;
    // 滚轮顶部的快捷日期 chips
    document.querySelectorAll('#wheel-quick button').forEach(function(b){
      b.onclick=function(){ setWheelDate(weekdayPick(todayStr(), b.getAttribute('data-wq'))); };
    });

    // 统计页年份切换（与月历共用 viewYear：切年后日历/统计同步；月份保持不变）
    document.getElementById('stat-prev-year').onclick=function(){viewYear--;renderAll();};
    document.getElementById('stat-next-year').onclick=function(){viewYear++;renderAll();};
    // 标签管理
    document.getElementById('btn-manage-cat').onclick=openCatModal;
    document.getElementById('btn-theme').onclick=toggleTheme;
    // 存储与同步
    document.getElementById('btn-cloud').onclick=openCloudModal;
    document.getElementById('cloud-close').onclick=closeCloudModal;
    document.getElementById('cloud-mask').onclick=function(e){if(e.target.id==='cloud-mask')closeCloudModal();};
    document.getElementById('cloud-mode-toggle').onclick=function(){
      var cloud=window.__dangqi_cloud;
      var next=cloud.store.mode==='local'?'cloud':'local';
      cloud.setMode(next); cloud.store.mode=next; cloud.updateCloudUI();
    };
    document.getElementById('cloud-login').onclick=function(){
      var email=document.getElementById('cloud-email').value.trim();
      var pwd=document.getElementById('cloud-pwd').value;
      if(!email||!pwd){ window.__dangqi_cloud.notifyCloud('请输入邮箱和密码','error'); return; }
      window.__dangqi_cloud.signIn(email,pwd).then(function(){ window.__dangqi_cloud.syncNow(); });
    };
    document.getElementById('cloud-register').onclick=function(){
      var email=document.getElementById('cloud-email').value.trim();
      var pwd=document.getElementById('cloud-pwd').value;
      if(!email||!pwd){ window.__dangqi_cloud.notifyCloud('请输入邮箱和密码','error'); return; }
      window.__dangqi_cloud.signUp(email,pwd);
    };
    document.getElementById('cloud-logout').onclick=function(){ window.__dangqi_cloud.signOut(); };
    document.getElementById('cloud-sync-now').onclick=function(){ window.__dangqi_cloud.syncNow(); };
    document.getElementById('cat-close').onclick=closeCatModal;
    document.getElementById('cat-mask').onclick=function(e){if(e.target.id==='cat-mask')closeCatModal();};
    document.getElementById('cat-add-btn').onclick=addCategory;
    document.getElementById('cat-new').addEventListener('keydown',function(e){if(e.key==='Enter')addCategory();});
    // 备份折叠
    document.getElementById('bk-toggle').onclick=function(){document.getElementById('backup-section').classList.toggle('collapsed');};
    // 客户/项目库
    document.getElementById('client-add-btn').onclick=addClient;
    document.getElementById('client-new').addEventListener('keydown',function(e){if(e.key==='Enter')addClient();});
    document.getElementById('project-add-btn').onclick=addProject;
    document.getElementById('project-new').addEventListener('keydown',function(e){if(e.key==='Enter')addProject();});
    // esc 关闭
    document.addEventListener('keydown',function(e){if(e.key==='Escape'){closeForm();closeConfirm();closeCatModal();closeDrawer();closeSettleModal();closeClearFinal();closeWheelPicker();closeCloudModal();closePrintImage();closePrintPreview();}});
  }
  function switchTab(t){document.querySelectorAll('.nav button').forEach(function(x){var on=x.getAttribute('data-tab')===t;x.classList.toggle('active',on);x.setAttribute('aria-selected',on?'true':'false');});document.querySelectorAll('.panel').forEach(function(p){p.classList.toggle('active',p.id==='panel-'+t);});}

  // ---------- 启动 ----------
  function init(){
    var d=new Date();viewYear=d.getFullYear();viewMonth=d.getMonth();
    load();bind();fillQuickLists();updateThemeBtn();renderAll();
    document.querySelectorAll('.nav button').forEach(function(b){
      b.setAttribute('aria-selected',b.classList.contains('active')?'true':'false');
    });
    if(window.__dangqi_cloud) window.__dangqi_cloud.restoreSession();
    // 离线提示条：断网时顶部细条常驻（改动仍写本机，联网后自动同步）；pointer-events:none 不挡任何点击
    function updateOfflineBar(){ var b=document.getElementById('offline-bar'); if(b) b.hidden=navigator.onLine!==false; }
    window.addEventListener('online',updateOfflineBar);
    window.addEventListener('offline',updateOfflineBar);
    updateOfflineBar();
    // 版本标识（排查「是不是旧缓存」：控制台 & 备份区底部都有）
    console.info('[档期记录工作台] 前端版本 v17 · 缓存 dangqi-shell-v17');
    document.documentElement.setAttribute('data-app-ver', 'v17');
    var av=document.getElementById('app-ver'); if(av) av.textContent='前端版本 v17 · 缓存 dangqi-shell-v17';
  }
  init();
})();
