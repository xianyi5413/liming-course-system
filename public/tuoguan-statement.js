/* Read-only presentation of one server-calculated custody statement. */
window.TuoguanStatement = (() => {
  // Product safeguards for a readable single image, not browser maximum sizes.
  const WIDTH = 1160, MAX_HEIGHT = 12000, MAX_EDGE = 16384, MAX_PIXELS = 16 * 1024 * 1024, MAX_BYTES = 16 * 1024 * 1024;
  const tooLong = () => Object.assign(new Error('图片过长，请缩小日期范围后复制'), { code: 'IMAGE_TOO_LONG' });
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
  function layout(report) {
    if(report.range.empty || !report.summary)return null;
    const note=[report.summary.unpaid_balance?'期末欠费 '+money(report.summary.unpaid_balance):'',report.summary.prior_debt_gift_offset?'赠送抵扣此前欠费 '+money(report.summary.prior_debt_gift_offset):'',report.summary.adjustment?'期间账户调整 '+money(report.summary.adjustment):''].filter(Boolean).join('；');
    const blocks=[{type:'metrics',height:100+(note?26:0),note}];
    const records=report.records || [];
    blocks.push({type:'funds',rows:records,height:78+Math.max(1,records.length)*38});
    for(const month of report.months)blocks.push({type:'month',month,height:calendarInfo(month).height});
    const height=180+blocks.reduce((sum,block)=>sum+block.height,0);
    if(height>MAX_HEIGHT)throw tooLong();
    const ratio=Math.min(Math.max(1,window.devicePixelRatio||1),2,MAX_EDGE/Math.max(WIDTH,height),Math.sqrt(MAX_PIXELS/(WIDTH*height)));
    if(ratio<1)throw tooLong();
    return {blocks,height,ratio};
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
  function canvas(report, page=layout(report)) {
    // Shared shot palette stays readable independently of the application's theme.
    const colors=courseNoticeShotPalette(), {canvas,ctx}=setupShotCanvas(WIDTH,page.height,colors,page.ratio), x=56,width=1048;
    ctx.textAlign='center';ctx.textBaseline='alphabetic';ctx.fillStyle=colors.brandDark;ctx.font='800 26px Microsoft YaHei';ctx.fillText('黎明教育 · 托管费用核对单',580,62);
    ctx.font='15px Microsoft YaHei';ctx.fillStyle=colors.muted;
    const grade=report.grades.length?report.grades.join('、'):'当前年级 '+report.student.grade;
    ctx.fillText('学生：'+report.student.name+' / 年级：'+grade,580,90,width);
    const generated=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium'}).format(new Date());
    ctx.fillText(report.range.start+' 至 '+report.range.end+' / 生成：'+generated,580,116,width);
    let y=148;
    for(const block of page.blocks){
      if(block.type==='metrics'){
        drawShotMetricCards(ctx,colors,cards(report.summary),x,y,width);
        if(block.note){ctx.fillStyle=colors.muted;ctx.textAlign='left';ctx.font='14px Microsoft YaHei';ctx.fillText(block.note,x,y+102,width);}
      } else if(block.type==='funds'){
        drawShotSectionTitle(ctx,colors,'期间充值与退款',x,y+22,width);
        drawShotTable(ctx,colors,[{label:'日期',value:r=>r.date},{label:'类型',value:r=>r.kind},{label:'实际/赠送金额',value:r=>formatActualGift(r.actual_amount/100,r.gift_amount/100),parts:r=>[{value:money(r.actual_amount),negative:r.actual_amount<0},{value:'/'},{value:money(r.gift_amount),negative:r.gift_amount<0}]},{label:'支付方式',value:r=>r.method||'-'}],block.rows,x,y+38,[190,120,430,308],{rowHeight:38,headHeight:40,emptyText:'期间暂无充值记录',fullText:true});
      } else drawCalendar(ctx,colors,report,block.month,y);
      y+=block.height;
    }
    return canvas;
  }
  async function copy(report, {signal,isCurrent=()=>true}={}) {
    let bitmap, imageError, finished=false;
    const active=()=>!finished&&!signal?.aborted&&isCurrent();
    const release=()=>{if(bitmap){bitmap.width=bitmap.height=1;bitmap=null;}};
    if(!active())return false;
    if(!navigator.clipboard?.write || typeof ClipboardItem==='undefined' || ClipboardItem.supports?.('image/png')===false){
      showToast('当前浏览器不支持图片复制','error');return false;
    }
    try {
      const snapshot=structuredClone(report),plan=layout(snapshot);
      if(!plan)throw new Error('没有账单数据');
      signal?.addEventListener('abort',release,{once:true});
      // Pass a promised PNG to ClipboardItem so write() starts in the click's
      // activation, before asynchronous Canvas conversion finishes.
      const png=Promise.resolve().then(async()=>{
        if(!active())throw new DOMException('已关闭详情','AbortError');
        bitmap=canvas(snapshot,plan);
        try {
          const blob=await canvasBlob(bitmap);
          if(!active())throw new DOMException('已关闭详情','AbortError');
          if(blob.size>MAX_BYTES)throw tooLong();
          return blob;
        } finally { release(); }
      }).catch(error=>{imageError=error;throw error;});
      // A browser may reject write() without consuming the promised image.
      png.catch(()=>{});
      await navigator.clipboard.write([new ClipboardItem({'image/png':png})]);
      if(active())showToast('图片已复制');
      return true;
    } catch(error) {
      if(active())showToast((imageError||error).code==='IMAGE_TOO_LONG'?'图片过长，请缩小日期范围后复制':'图片复制失败，请重试','error');
      return false;
    } finally {
      finished=true;release();signal?.removeEventListener('abort',release);
    }
  }
  return { layout, canvas, copy };
})();
