/* Read-only presentation of one server-calculated custody statement. */
window.TuoguanStatement = (() => {
  const money = cents => formatMoney(Number(cents || 0) / 100);
  const pair = (label, actual, gift) => ({ label, value: formatActualGift(actual / 100, gift / 100), parts: [actual / 100, gift / 100] });
  function cards(s) {
    const result = [pair('期初实际/赠送余额',s.opening_actual,s.opening_gift), {label:'期间托管消费',value:money(s.fee),negative:s.fee<0},pair('期间实际/赠送消费',s.actual_consumption,s.gift_consumption),pair('期间实际/赠送充值',s.actual_recharge,s.gift_recharge),pair('期末实际/赠送余额',s.actual_balance,s.gift_balance)];
    if(s.refund)result.push(pair('期间实际/赠送退款',s.actual_refund,s.gift_refund));
    return result;
  }
  function calendarInfo(month) {
    const [y,m]=month.split('-').map(Number), first=(new Date(Date.UTC(y,m-1,1)).getUTCDay()+6)%7, days=new Date(Date.UTC(y,m,0)).getUTCDate();
    return {first,days,height:66+Math.ceil((first+days)/7)*60};
  }
  function pages(report) {
    if(report.range.empty || !report.summary)return [];
    const note=[report.summary.unpaid_balance?'期末欠费 '+money(report.summary.unpaid_balance):'',report.summary.prior_debt_gift_offset?'赠送抵扣此前欠费 '+money(report.summary.prior_debt_gift_offset):'',report.summary.adjustment?'期间账户调整 '+money(report.summary.adjustment):''].filter(Boolean).join('；');
    const blocks=[{type:'metrics',height:100+(note?26:0),note}];
    const records=report.records || [];
    for(let i=0;i<Math.max(1,records.length);i+=24)blocks.push({type:'funds',rows:records.slice(i,i+24),continued:i>0,height:78+Math.max(1,Math.min(24,records.length-i))*38});
    for(const month of report.months)blocks.push({type:'month',month,height:calendarInfo(month).height});
    const maxHeight=2600, result=[];
    let current={blocks:[],height:148};
    for(const block of blocks){if(current.blocks.length&&current.height+block.height+32>maxHeight){result.push(current);current={blocks:[],height:148};}current.blocks.push(block);current.height+=block.height;}
    result.push(current);return result.map(p=>({...p,height:p.height+32}));
  }
  function drawCalendar(ctx, colors, report, month, y) {
    const {first,days,height}=calendarInfo(month), x=56, w=1048/7, byDate=new Map(report.attendance.map(r=>[r.date,r]));
    drawShotSectionTitle(ctx,colors,month.slice(0,4)+'年'+Number(month.slice(5))+'月',x,y+24,1048);
    ctx.font='14px Microsoft YaHei';ctx.textAlign='center';ctx.textBaseline='middle';
    ['周一','周二','周三','周四','周五','周六','周日'].forEach((v,i)=>{ctx.fillStyle=colors.muted;ctx.fillText(v,x+w*(i+.5),y+48);});
    for(let d=1;d<=days;d++){
      const date=month+'-'+String(d).padStart(2,'0'),index=first+d-1,left=x+(index%7)*w,top=y+62+Math.floor(index/7)*60;
      const inside=date>=report.range.start&&date<=report.range.end,raw=inside?byDate.get(date)?.status:'',status=raw==='停课'?'放假':raw;
      const tone=status==='出勤'?DEFAULT_COURSE_STATUS_COLORS['已上']:status==='请假'?DEFAULT_COURSE_STATUS_COLORS['待上']:status==='放假'?DEFAULT_COURSE_STATUS_COLORS['请假']:null;
      ctx.fillStyle=tone?.background||colors.card;ctx.strokeStyle=colors.line;shotRoundRect(ctx,left+2,top,w-4,56,6);ctx.fill();ctx.stroke();
      ctx.fillStyle=inside?(tone?.color||colors.muted):'#a4acb8';ctx.font='14px Microsoft YaHei';ctx.fillText(String(d),left+w/2,top+16);
      ctx.fillText(inside?(status==='不适用'||!status?'-':status==='未登记'?'异常/空白':status):'',left+w/2,top+39);
    }
    return height;
  }
  function canvas(report, page, index, count) {
    // Shared shot palette stays readable independently of the application's theme.
    const colors=courseNoticeShotPalette(), {canvas,ctx}=setupShotCanvas(1160,page.height,colors,Math.min(2,window.devicePixelRatio||1)), x=56,width=1048;
    ctx.textAlign='center';ctx.textBaseline='alphabetic';ctx.fillStyle=colors.brandDark;ctx.font='800 26px Microsoft YaHei';ctx.fillText('黎明教育 · 托管费用核对单',580,62);
    ctx.font='15px Microsoft YaHei';ctx.fillStyle=colors.muted;
    const grade=report.grades.length?report.grades.join('、'):'当前年级 '+report.student.grade;
    ctx.fillText('学生：'+report.student.name+' / 年级：'+grade,580,90,width);
    const generated=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium'}).format(new Date());
    ctx.fillText(report.range.start+' 至 '+report.range.end+' / 生成：'+generated+' / 第'+(index+1)+'/'+count+'张',580,116,width);
    let y=148;
    for(const block of page.blocks){
      if(block.type==='metrics'){
        drawShotMetricCards(ctx,colors,cards(report.summary),x,y,width);
        if(block.note){ctx.fillStyle=colors.muted;ctx.textAlign='left';ctx.font='14px Microsoft YaHei';ctx.fillText(block.note,x,y+102,width);}
      } else if(block.type==='funds'){
        drawShotSectionTitle(ctx,colors,'期间充值与退款'+(block.continued?'（续）':''),x,y+22,width);
        drawShotTable(ctx,colors,[{label:'日期',value:r=>r.date},{label:'类型',value:r=>r.kind},{label:'实际/赠送金额',value:r=>formatActualGift(r.actual_amount/100,r.gift_amount/100),parts:r=>[{value:money(r.actual_amount),negative:r.actual_amount<0},{value:'/'},{value:money(r.gift_amount),negative:r.gift_amount<0}]},{label:'支付方式',value:r=>r.method||'-'}],block.rows,x,y+38,[190,120,430,308],{rowHeight:38,headHeight:40,emptyText:'期间暂无充值记录',fullText:true});
      } else drawCalendar(ctx,colors,report,block.month,y);
      y+=block.height;
    }
    return canvas;
  }
  function preview(report) {
    const snapshot=structuredClone(report), plan=pages(snapshot);
    if(!plan.length)return showToast('暂无可生成的托管账单');
    const dialog=CourseDetails.dialog('托管账单图片', '<div class="tg-statement-preview"><p class="tg-statement-page-label"></p><div class="tg-actions"><button class="btn" data-shot-prev>上一张</button><button class="btn" data-shot-next>下一张</button><button class="btn primary tg-statement-preview-copy">复制本张</button><button class="btn" data-shot-download>下载本张</button></div><img alt="托管费用核对单预览"></div>');
    let index=0,current;
    const el=dialog.element;
    const filename=()=> '黎明教育_'+imageFilenamePart(snapshot.student.name)+'_'+snapshot.range.start+'_'+snapshot.range.end+'_托管账单_'+(index+1)+'.png';
    function render(){current=canvas(snapshot,plan[index],index,plan.length);el.querySelector('img').src=current.toDataURL();el.querySelector('.tg-statement-page-label').textContent='第 '+(index+1)+' / '+plan.length+' 张'+(plan.length>1?'，请逐张复制或下载，内容未截断。':'');el.querySelector('[data-shot-prev]').disabled=index===0;el.querySelector('[data-shot-next]').disabled=index===plan.length-1;}
    el.querySelector('[data-shot-prev]').onclick=()=>{index--;render();};el.querySelector('[data-shot-next]').onclick=()=>{index++;render();};
    el.querySelector('.tg-statement-preview-copy').onclick=async e=>{const button=e.currentTarget;button.disabled=true;try{await copyOrDownloadCanvasPng(current,filename());}catch(error){showToast(error.message,'error');}finally{button.disabled=false;}};
    el.querySelector('[data-shot-download]').onclick=async()=>{await downloadCanvasPng(current,filename());showToast('图片已下载');};
    render();
  }
  return { pages, canvas, preview, canvases:report=>{const plan=pages(report);return plan.map((p,i)=>canvas(report,p,i,plan.length));} };
})();
