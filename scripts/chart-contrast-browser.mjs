export async function installChartDrawAudit(context) {
  await context.addInitScript(() => {
    const records = new WeakMap();
    window.errorChartDraws = records;
    const state = (ctx) => {
      if (!records.has(ctx.canvas)) records.set(ctx.canvas, {text: [], strokes: [], markers: [], fills: [], lastArc: null, pathPoints: 0});
      return records.get(ctx.canvas);
    };
    // Chart.js 3 caches line geometry in Path2D; context-only hooks miss it.
    const paths=new WeakMap();
    for(const name of ["moveTo","lineTo","arc"]) {
      const original=Path2D.prototype[name];
      Path2D.prototype[name]=function(...args){const r=paths.get(this)||{points:0,arc:false};r.points++;r.arc ||= name==="arc";paths.set(this,r);return original.apply(this,args);};
    }
    const proto = CanvasRenderingContext2D.prototype;
    const text = proto.fillText, stroke = proto.stroke, fill = proto.fill, arc = proto.arc, begin = proto.beginPath, clear = proto.clearRect, move = proto.moveTo, line = proto.lineTo;
    proto.clearRect = function(...args) {records.set(this.canvas,{text:[],strokes:[],markers:[],fills:[],lastArc:null,pathPoints:0});return clear.apply(this,args);};
    proto.fillText = function(value, x, y, ...rest) {
      const r=state(this); r.text.push({text: String(value), color: this.fillStyle, alpha: this.globalAlpha, font: this.font, x, y});
      if(r.text.length>2000)r.text.splice(0,1000);
      return text.call(this,value,x,y,...rest);
    };
    proto.stroke = function(...args) {const r=state(this);const path=paths.get(args[0]);r.strokes.push({color:this.strokeStyle,alpha:this.globalAlpha,width:this.lineWidth,points:path?.points??r.pathPoints,arc:path?.arc??!!r.lastArc});if(r.strokes.length>2000)r.strokes.splice(0,1000);return stroke.apply(this,args);};
    proto.beginPath = function(...args) {const r=state(this);r.lastArc=null;r.pathPoints=0;return begin.apply(this,args);};
    proto.moveTo = function(...args) {state(this).pathPoints++;return move.apply(this,args);};
    proto.lineTo = function(...args) {state(this).pathPoints++;return line.apply(this,args);};
    proto.arc = function(x,y,radius,...args) {state(this).lastArc={x,y,radius};return arc.call(this,x,y,radius,...args);};
    proto.fill = function(...args) {const r=state(this);r.fills.push({color:this.fillStyle,alpha:this.globalAlpha,marker:!!r.lastArc});if(r.lastArc)r.markers.push({...r.lastArc,color:this.fillStyle,alpha:this.globalAlpha});if(r.markers.length>1000)r.markers.splice(0,500);return fill.apply(this,args);};
  });
}

export async function readChartDrawAudit(page) {
  return page.evaluate(() => {
    const rgba=(value)=>{const c=document.createElement("canvas");c.width=c.height=1;const ctx=c.getContext("2d");ctx.fillStyle=value;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].map((v,i)=>i===3?v/255:v);};
    const over=(fg,bg)=>{const a=fg[3]+bg[3]*(1-fg[3]);return a?[...fg.slice(0,3).map((v,i)=>(v*fg[3]+bg[i]*bg[3]*(1-fg[3]))/a),a]:[0,0,0,0];};
    const surface=(el)=>{const nodes=[];for(let n=el;n;n=n.parentElement)nodes.unshift(n);return nodes.reduce((bg,n)=>over(rgba(getComputedStyle(n).backgroundColor),bg),[255,255,255,1]);};
    const luminance=(rgb)=>rgb.slice(0,3).map(v=>{const x=v/255;return x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4;}).reduce((sum,x,i)=>sum+x*[0.2126,0.7152,0.0722][i],0);
    const ratio=(fg,bg,alpha=1)=>{const c=rgba(fg);c[3]*=alpha;const a=luminance(over(c,bg)),b=luminance(bg);return(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);};
    return [...document.querySelectorAll(".error-history canvas")].map((canvas,index)=>{
      const r=window.errorChartDraws.get(canvas)||{text:[],strokes:[],markers:[]};const bg=surface(canvas);
      const body=getComputedStyle(document.body),root=getComputedStyle(document.documentElement);
      let cssOpacity=1;const filters=[];
      for(let node=canvas;node;node=node.parentElement){const style=getComputedStyle(node);cssOpacity*=Number(style.opacity);if(style.filter!=="none")filters.push(style.filter);}
      const unique=(rows,key)=>[...new Map(rows.map(row=>[key(row),row])).values()];
      return {index,theme:document.documentElement.dataset.theme,bodyText:body.color,bodyBackground:body.backgroundColor,
        bodyColorVariable:root.getPropertyValue("--body-color").trim(),bodyTextVariable:root.getPropertyValue("--body-text-color").trim(),surface:bg,cssOpacity,filters,
        text:unique(r.text,x=>x.text+":"+x.color).map(x=>({...x,contrast:ratio(x.color,bg,x.alpha)})),
        strokes:unique(r.strokes,x=>x.color+":"+x.width+":"+x.points+":"+x.arc).map(x=>({...x,contrast:ratio(x.color,bg,x.alpha)})),
        fills:unique(r.fills||[],x=>x.color+":"+x.alpha+":"+x.marker).map(x=>({...x,rgba:rgba(x.color)})),
        markers:unique(r.markers,x=>x.x+":"+x.y+":"+x.color).map(x=>({...x,rgba:rgba(x.color),contrast:ratio(x.color,bg,x.alpha)}))};
    });
  });
}

export async function assertChartDrawContrast(page, assert, expectedTheme) {
  await page.waitForFunction(() => {
    const panel=document.querySelector(".error-history"), canvases=[...panel.querySelectorAll("canvas")];
    const c=document.createElement("canvas").getContext("2d");c.fillStyle=getComputedStyle(panel).color;const expected=c.fillStyle;
    return canvases.length===2 && canvases.every(canvas=>{
      const r=window.errorChartDraws.get(canvas);
      return r && r.text.length>0 && r.markers.length>0 && r.text.every(t=>t.color===expected && t.alpha>=0.999);
    });
  },null,{timeout:5000});
  const charts=await readChartDrawAudit(page);
  for(const chart of charts) {
    assert.equal(chart.theme,expectedTheme);
    assert.equal(chart.cssOpacity,1,"no unmeasured CSS opacity on the chart surface");
    assert.deepEqual(chart.filters,[],"no unmeasured CSS filter on the chart surface");
    assert.ok(chart.text.length>0);assert.ok(chart.markers.length>0);
    assert.ok(chart.text.some(t=>t.text.includes("PT")),"actual x-axis labels were drawn");
    assert.ok(chart.text.some(t=>/^\d/.test(t.text)),"actual y-axis labels were drawn");
    if(chart.index===0) {
      assert.ok(chart.text.some(t=>t.text==="Server 5xx (%)"));assert.ok(chart.text.some(t=>t.text==="Throttles 429 (%)"));
      assert.ok(chart.markers.some(p=>p.rgba[0]>p.rgba[1]+20 && p.rgba[2]>p.rgba[1]),"red 5xx role");
      assert.ok(chart.markers.some(p=>p.rgba[0]>=p.rgba[1] && p.rgba[1]>p.rgba[2]+20),"amber 429 role");
    } else assert.ok(chart.markers.every(p=>Math.max(...p.rgba.slice(0,3))-Math.min(...p.rgba.slice(0,3))<20),"neutral browser role");
    for(const t of chart.text) assert.ok(t.contrast>=4.5,`chart ${chart.index} text ${t.text}: ${t.contrast}`);
    for(const p of chart.markers) assert.ok(p.contrast>=3,`chart ${chart.index} marker ${p.color}: ${p.contrast}`);
    const seriesPaths=chart.strokes.filter(s=>s.points>=3 && !s.arc);
    assert.ok(seriesPaths.length>0,"actual multi-point series paths were painted");
    for(const line of seriesPaths) assert.ok(line.contrast>=3,`chart ${chart.index} series stroke ${line.color}: ${line.contrast}`);
    for(const line of chart.strokes.filter(s=>!s.color.startsWith("rgba") && s.alpha>=0.999)) assert.ok(line.contrast>=3,`chart ${chart.index} stroke ${line.color}: ${line.contrast}`);
  }
  return charts;
}

export async function assertChartTooltipContrast(page, assert, expectedTheme) {
  const results=[];
  for(let index=0;index<2;index++) {
    const canvas=page.locator(".error-history canvas").nth(index);
    await canvas.scrollIntoViewIfNeeded();
    await page.mouse.move(1,1);await page.clock.runFor(500);
    const point=await canvas.evaluate(canvas=>window.errorChartDraws.get(canvas).markers.filter(p=>p.radius>=1 && p.x>5 && p.y>5).sort((a,b)=>a.y-b.y)[0]);
    assert.ok(point,"real painted data marker to hover");
    const box=await canvas.boundingBox();await page.mouse.move(box.x+point.x,box.y+point.y);
    await page.clock.runFor(500);
    await page.waitForFunction(i=>{
      const canvas=document.querySelectorAll(".error-history canvas")[i],r=window.errorChartDraws.get(canvas);
      return r.text.some(t=>(t.text.includes("requests (rolling 15 min)") || t.text.includes("browser events (untrusted;")) && t.alpha>=0.999);
    },index,{timeout:5000});
    const charts=await assertChartDrawContrast(page,assert,expectedTheme),chart=charts[index];
    assert.ok(chart.fills.some(f=>!f.marker && f.alpha>=0.999 && f.rgba[3]>=0.999 && f.rgba.slice(0,3).every((v,i)=>Math.abs(v-chart.surface[i])<1)),"actual opaque tooltip surface matches its contrast reference");
    results.push(chart);
  }
  await page.mouse.move(1,1);await page.clock.runFor(500);
  return results;
}
