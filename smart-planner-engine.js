(function(root){
'use strict';
const VERSION=2;
const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));
const num=(v,d=0)=>Number.isFinite(Number(v))?Number(v):d;
function toMinutes(value){const m=/^(\d{2}):(\d{2})$/.exec(String(value||''));return m&&+m[1]<24&&+m[2]<60?+m[1]*60 + +m[2]:null}
function clock(value){const n=((Math.round(num(value))%1440)+1440)%1440;return String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0')}
function dateKey(date){return date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0')+'-'+String(date.getDate()).padStart(2,'0')}
function baseDate(key){const p=String(key||dateKey(new Date())).split('-').map(Number);return new Date(p[0],p[1]-1,p[2],0,0,0,0)}
function minuteAt(date,minute){return baseDate(date).getTime()+num(minute)*60000}
function nowMinute(date,now=Date.now()){return (now-baseDate(date).getTime())/60000}
function eventId(e){return String(e.id||e.timerId||'')}
function sortEvents(events){return events.sort((a,b)=>num(a.start)-num(b.start)||num(a.end)-num(b.end)||eventId(a).localeCompare(eventId(b)))}
function ensure(p){
 p.tasks=Array.isArray(p.tasks)?p.tasks:[];
 p.schedule=Array.isArray(p.schedule)?p.schedule:[];
 p.unscheduled=Array.isArray(p.unscheduled)?p.unscheduled:[];
 p.schedule.forEach((e,i)=>{
  if(!e.id)e.id=e.timerId|| (e.type==='task'?'task:'+e.taskId+':'+num(e.segmentIndex):e.type+':'+num(e.start)+':'+i);
  e.timerId=e.id;
  if(!Number.isFinite(Number(e.plannedStart)))e.plannedStart=num(e.start);
  if(!Number.isFinite(Number(e.plannedEnd)))e.plannedEnd=num(e.end);
  if(!Number.isFinite(Number(e.start)))e.start=num(e.plannedStart);
  if(!Number.isFinite(Number(e.end)))e.end=num(e.plannedEnd);
 });
 p.tasks.forEach(t=>{if(!Array.isArray(t.doneSegments))t.doneSegments=[]});
 if(!p.scheduleId)p.scheduleId='sp-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8);
 return p;
}
function makeState(p){
 return {version:VERSION,scheduleId:p.scheduleId,status:'idle',activeEventId:null,deadlineAt:0,remainingMs:0,waitUntil:0,waitRemainingMs:0,pausedMode:'countdown',overtimeSince:0,overtimeElapsedMs:0,overtimeLimitMs:0,completedEventIds:[],skippedEventIds:[],notice:''};
}
function pending(p,state){
 ensure(p);state=state||makeState(p);
 const done=state.completedEventIds||[],skipped=state.skippedEventIds||[];
 return sortEvents(p.schedule.filter(e=>{
  if(e.timerOverflow||e.autoSkipped||done.includes(eventId(e))||skipped.includes(eventId(e)))return false;
  if(e.type==='task'){const t=p.tasks.find(x=>x.id===e.taskId);return !!t&&!((t.doneSegments||[])[num(e.segmentIndex)]);}
  return true;
 }));
}
function taskFor(p,e){return e&&e.type==='task'?p.tasks.find(t=>t.id===e.taskId):null}
function duration(e){return Math.max(0,num(e.durationOverride,num(e.plannedEnd)-num(e.plannedStart)))}
function markTaskDone(p,e,now,date){
 const t=taskFor(p,e);if(!t)return 0;
 t.doneSegments=Array.isArray(t.doneSegments)?t.doneSegments:[];
 const i=num(e.segmentIndex);t.doneSegments[i]=true;
 const late=Math.max(0,Math.ceil((now-minuteAt(date,e.plannedEnd))/60000));
 e.start=num(e.plannedStart);e.end=num(e.plannedEnd);
 e.completedAt=new Date(now).toISOString();e.actualEndAt=now;e.lateMinutes=late;e.timerOverflow=false;
 const blocks=p.schedule.filter(x=>x.type==='task'&&x.taskId===t.id);
 t.done=blocks.length>0&&!p.unscheduled.includes(t.id)&&blocks.every(x=>!!t.doneSegments[num(x.segmentIndex)]);
 return late;
}
function markNonTaskDone(state,e,now){state.completedEventIds=state.completedEventIds||[];if(!state.completedEventIds.includes(eventId(e)))state.completedEventIds.push(eventId(e));e.completedAt=new Date(now).toISOString();e.actualEndAt=now}
function reflow(p,state,fromId,anchor,includeFrom=false){
 ensure(p);state=state||makeState(p);
 const events=[...p.schedule].sort((a,b)=>num(a.plannedStart)-num(b.plannedStart)||num(a.plannedEnd)-num(b.plannedEnd)||eventId(a).localeCompare(eventId(b))),idx=events.findIndex(e=>eventId(e)===fromId);
 if(idx<0)return {changed:false,overflow:[]};
 const first=includeFrom?idx:idx+1;
 let cursor=num(anchor),absorbed=0;
 const completed=state.completedEventIds||[],skipped=state.skippedEventIds||[];
 const meals=events.filter(e=>e.type==='meal');
 const changed=[];
 for(let i=first;i<events.length;i++){
  const e=events[i],id=eventId(e),t=taskFor(p,e);
  const isSkipped=skipped.includes(id),isDone=completed.includes(id)||(e.type==='task'&&!!(t?.doneSegments||[])[num(e.segmentIndex)]);
  if(isSkipped)continue;
  if(isDone){
   const actualEnd=e.actualEndAt?nowMinute(p.scheduleDate,Number(e.actualEndAt)):num(e.end);
   cursor=Math.max(cursor,actualEnd);continue;
  }
  e.timerOverflow=false;e.autoSkipped=false;
  const ps=num(e.plannedStart),pe=num(e.plannedEnd),dur=duration(e);
  if(e.type==='meal'){
   e.start=ps;e.end=pe;
   if(pe<=cursor){state.completedEventIds=state.completedEventIds||[];if(!completed.includes(id))state.completedEventIds.push(id);e.autoSkipped=true;continue}
   cursor=Math.max(cursor,pe);changed.push(e);continue;
  }
  if(e.type==='break'){
   const delay=Math.max(0,cursor-ps),remaining=Math.max(0,dur-delay);
   absorbed+=Math.min(dur,delay);
   e.start=Math.max(ps,cursor);e.end=e.start+remaining;
   if(remaining<=0){state.completedEventIds=state.completedEventIds||[];if(!completed.includes(id))state.completedEventIds.push(id);e.autoSkipped=true;continue}
   cursor=e.end;changed.push(e);continue;
  }
  let nextStart=Math.max(ps,cursor),nextEnd=nextStart+dur;
  const conflict=meals.find(m=>num(m.start)<nextEnd&&num(m.end)>nextStart&&num(m.plannedStart)>=num(events[idx].plannedStart));
  if(conflict){nextStart=Math.max(nextStart,num(conflict.plannedEnd));nextEnd=nextStart+dur}
  e.start=nextStart;e.end=nextEnd;
  if(t&&t.deadline){const deadline=toMinutes(t.deadline);let d=deadline;if(d!==null&&toMinutes(p.start)!==null&&d<toMinutes(p.start))d+=1440;e.deadlineLate=d!==null&&e.end>d}
  cursor=e.end;changed.push(e);
 }
 const start=toMinutes(p.start),rawEnd=toMinutes(p.end);
 const adjustedEnd=rawEnd===null?null:(rawEnd<=start?rawEnd+1440:rawEnd);
 let baseEnd=p.scheduleBaseEnd!==undefined&&p.scheduleBaseEnd!==null&&Number.isFinite(Number(p.scheduleBaseEnd))?Number(p.scheduleBaseEnd):(adjustedEnd===null?null:adjustedEnd-Math.max(0,num(p.scheduleExtendedMinutes)));
 if(baseEnd===null)return {changed:true,absorbed,overflow:[]};
 const maxEnd=baseEnd+30;
 let last=events.reduce((m,e)=>Math.max(m,num(e.end)),baseEnd);
 if(last>maxEnd){
  let excess=last-maxEnd;
  const low=events.filter(e=>e.type==='task'&&num(taskFor(p,e)?.priority,2)===1&&!((taskFor(p,e)?.doneSegments||[])[num(e.segmentIndex)])&&num(e.start)>=num(events[idx].start)).sort((a,b)=>num(b.end)-num(a.end));
  for(const e of low){
   if(excess<=0)break;
   const old=duration(e),cut=Math.min(excess,Math.max(0,old-5));
   if(cut>0&&num(e.end)>=last){e.durationOverride=old-cut;e.end=e.start+e.durationOverride;excess-=cut;last-=cut}
  }
  if(excess>0){
   const later=events.filter(e=>e.type==='task'&&!((taskFor(p,e)?.doneSegments||[])[num(e.segmentIndex)])&&num(e.start)>=num(events[idx].start)).sort((a,b)=>num(b.start)-num(a.start));
   later.forEach(e=>{if(num(e.start)>=maxEnd||num(e.end)>maxEnd){e.timerOverflow=true;const t=taskFor(p,e);if(t&&!p.unscheduled.includes(t.id))p.unscheduled.push(t.id)}});
  }
 }
 last=events.filter(e=>!e.timerOverflow).reduce((m,e)=>Math.max(m,num(e.end)),baseEnd);
 p.scheduleExtendedMinutes=clamp(last-baseEnd,0,30);
 p.end=clock(Math.min(maxEnd,Math.max(baseEnd,last)));
 const baseUnscheduled=Array.isArray(p.buildUnscheduled)?p.buildUnscheduled:(p.unscheduled||[]).filter(id=>!events.some(e=>e.type==='task'&&e.taskId===id));
 p.unscheduled=[...new Set(baseUnscheduled.concat(p.tasks.filter(t=>events.some(e=>e.type==='task'&&e.taskId===t.id&&e.timerOverflow)).map(t=>t.id)))];
 p.scheduleOverflowMinutes=Math.max(0,events.filter(e=>e.timerOverflow).reduce((m,e)=>m+duration(e),0));
 p.scheduleAdjustments=(absorbed?Math.round(absorbed)+' min recovered from breaks · ':'')+(p.scheduleExtendedMinutes?'schedule extended '+Math.round(p.scheduleExtendedMinutes)+' min (30-min cap)':'Schedule adjusted');
 return {changed:true,absorbed,overflow:events.filter(e=>e.timerOverflow)};
}
function nextEvent(p,state){return pending(p,state)[0]||null}
function keepPaused(state,e,now,date){
 if(!e){state.status='completed';return state}
 const startAt=minuteAt(date,e.start),endAt=minuteAt(date,e.end),future=startAt>now;
 state.status='paused';state.pausedMode=future?'waiting':'countdown';
 state.waitUntil=0;state.waitRemainingMs=future?startAt-now:0;
 state.remainingMs=Math.max(0,endAt-Math.max(now,startAt));state.deadlineAt=0;
 state.overtimeSince=0;state.overtimeElapsedMs=0;state.overtimeLimitMs=0;
 return state;
}
function setActive(state,e,now,run,date){
 state.activeEventId=e?eventId(e):null;
 if(!e){state.status='completed';state.deadlineAt=0;state.remainingMs=0;state.waitUntil=0;state.waitRemainingMs=0;state.notice='Schedule completed.';return}
 const startAt=minuteAt(date,e.start),endAt=minuteAt(date,e.end),durationMs=Math.max(0,duration(e)*60000);
 state.remainingMs=durationMs;state.deadlineAt=0;state.waitUntil=0;state.waitRemainingMs=0;
 if(run&&startAt>now){
  state.status='waiting';state.waitUntil=startAt;state.waitRemainingMs=startAt-now;state.deadlineAt=endAt;
 }else{
  state.status=run?'running':'idle';
  state.deadlineAt=run?now+durationMs:0;
 }
 state.pausedMode='countdown';state.overtimeSince=0;state.overtimeElapsedMs=0;state.overtimeLimitMs=0;
}
function overtimeLimit(p,e,state){
 const ev=sortEvents(p.schedule).filter(x=>num(x.start)>=num(e.start)&&x.type==='break'&&!((state.completedEventIds||[]).includes(eventId(x)))&&!((state.skippedEventIds||[]).includes(eventId(x))));
 return ev.reduce((n,x)=>n+duration(x),30)*60000;
}
function reflowAfter(p,state,e,now,date,includeFrom=false){
 const anchor=nowMinute(date,now);
 reflow(p,state,eventId(e),anchor,includeFrom);
 const next=nextEvent(p,state);
 setActive(state,next,now,false,date);
 return next;
}
function start(p,state,now,date){
 ensure(p);state=state||makeState(p);
 if(state.scheduleId!==p.scheduleId)state=makeState(p);
 if(state.status==='paused'){
  const pausedEvent=p.schedule.find(x=>eventId(x)===state.activeEventId);
  if(pausedEvent&&pending(p,state).some(x=>eventId(x)===eventId(pausedEvent))){
   if(state.pausedMode==='overtime'){state.overtimeSince=now-num(state.overtimeElapsedMs);state.status='overtime';return state}
   if(state.pausedMode==='waiting'){
    const resumeAt=now+Math.max(0,num(state.waitRemainingMs));
    reflow(p,state,eventId(pausedEvent),nowMinute(date,resumeAt),true);
    const next=nextEvent(p,state);setActive(state,next,now,!!next,date);return state;
   }
   state.deadlineAt=now+Math.max(0,num(state.remainingMs));state.status='running';return state;
  }
  setActive(state,nextEvent(p,state),now,false,date);
 }
 if(state.status==='running'||state.status==='overtime')return state;
 let e=p.schedule.find(x=>eventId(x)===state.activeEventId);
 if(!e||!pending(p,state).some(x=>eventId(x)===eventId(e)))e=nextEvent(p,state);
 if(!e){setActive(state,null,now,false,date);return state}
 const currentMinute=nowMinute(date,now);
 if(currentMinute>num(e.start)){reflow(p,state,eventId(e),currentMinute,true);e=nextEvent(p,state)}
 if(!e){setActive(state,null,now,false,date);return state}
 setActive(state,e,now,true,date);return state;
}
function pause(p,state,now){
 if(state.status==='running'){state.remainingMs=Math.max(0,num(state.deadlineAt)-now);state.deadlineAt=0;state.status='paused';state.pausedMode='countdown'}
 else if(state.status==='overtime'){state.overtimeElapsedMs=Math.max(0,now-num(state.overtimeSince));state.overtimeSince=0;state.status='paused';state.pausedMode='overtime'}
 else if(state.status==='waiting'){state.waitRemainingMs=Math.max(0,num(state.waitUntil)-now);state.waitUntil=0;state.status='paused';state.pausedMode='waiting'}
 return state;
}
function complete(p,state,eventIdValue,now,date){
 ensure(p);const e=p.schedule.find(x=>eventId(x)===eventIdValue);if(!e)return state;
 if(e.type==='task')markTaskDone(p,e,now,date);else markNonTaskDone(state,e,now);
 const wasActive=state.activeEventId===eventId(e),wasRunning=state.status==='running'||state.status==='overtime'||state.status==='waiting';
 const wasPaused=state.status==='paused';
 const activeBefore=p.schedule.find(x=>eventId(x)===state.activeEventId);
 const preserveActive=!wasActive&&activeBefore&&num(activeBefore.plannedStart)>=num(e.plannedStart)&&
  (state.status==='running'||state.status==='overtime'||(state.status==='paused'&&state.pausedMode!=='waiting'));
 if(preserveActive){
  const anchor=state.status==='overtime'||(state.status==='paused'&&state.pausedMode==='overtime')?nowMinute(date,now):Math.max(nowMinute(date,now),num(activeBefore.end));
  reflow(p,state,eventId(activeBefore),anchor,false);
 }else reflow(p,state,eventId(e),nowMinute(date,now),false);
 const n=nextEvent(p,state);
 if(wasActive){
  setActive(state,n,now,wasRunning&&!!n,date);
  // Completing a paused active block must not silently resume the next block.
  if(wasPaused&&n){
   const startAt=minuteAt(date,n.start),endAt=minuteAt(date,n.end),future=startAt>now;
   state.status='paused';state.pausedMode=future?'waiting':'countdown';
   state.waitUntil=0;state.waitRemainingMs=future?startAt-now:0;
   state.remainingMs=Math.max(0,endAt-Math.max(now,startAt));state.deadlineAt=0;
   state.overtimeSince=0;state.overtimeElapsedMs=0;state.overtimeLimitMs=0;
  }
 } 
 else if(state.activeEventId&&!pending(p,state).some(x=>eventId(x)===state.activeEventId)){setActive(state,n,now,false,date)}
 else if(state.status==='running'||state.status==='overtime'||state.status==='waiting'||(state.status==='paused'&&state.pausedMode==='waiting')){
  const active=p.schedule.find(x=>eventId(x)===state.activeEventId);
  if(active&&num(active.plannedStart)>=num(e.plannedStart)){
   const activeStartAt=minuteAt(date,active.start),activeEndAt=minuteAt(date,active.end);
   if(state.status==='waiting'){
    if(activeStartAt<=now){state.status='running';state.waitUntil=0;state.waitRemainingMs=0;state.deadlineAt=now+Math.max(0,activeEndAt-activeStartAt)}
    else{state.waitUntil=activeStartAt;state.waitRemainingMs=activeStartAt-now;state.deadlineAt=activeEndAt}
   }else if(state.status==='paused'&&state.pausedMode==='waiting'){
    state.waitRemainingMs=Math.max(0,activeStartAt-now);state.remainingMs=Math.max(0,activeEndAt-activeStartAt);state.deadlineAt=activeStartAt+state.remainingMs;
   }
  }
 }
 state.notice=e.type==='task'?(num(e.lateMinutes)>0?num(e.lateMinutes)+' min late':'Completed'):'Block completed';
 return state;
}
function skip(p,state,now,date){
 const e=p.schedule.find(x=>eventId(x)===state.activeEventId);if(!e)return state;
 const wasPaused=state.status==='paused';
 state.skippedEventIds=state.skippedEventIds||[];if(!state.skippedEventIds.includes(eventId(e)))state.skippedEventIds.push(eventId(e));
 reflow(p,state,eventId(e),nowMinute(date,now),false);
 const n=nextEvent(p,state);setActive(state,n,now,!wasPaused&&!!n,date);
 if(wasPaused&&n)keepPaused(state,n,now,date);
 state.notice='Skipped without marking done.';return state;
}
function undo(p,state,eventIdValue,now,date){
 const e=p.schedule.find(x=>eventId(x)===eventIdValue),t=taskFor(p,e);if(!e||!t)return state;
 const wasRunning=['running','overtime','waiting'].includes(state.status),wasPaused=state.status==='paused';
 t.doneSegments=t.doneSegments||[];t.doneSegments[num(e.segmentIndex)]=false;
 t.done=!p.unscheduled.includes(t.id)&&(p.schedule.filter(x=>x.type==='task'&&x.taskId===t.id).length>0)&&p.schedule.filter(x=>x.type==='task'&&x.taskId===t.id).every(x=>!!t.doneSegments[num(x.segmentIndex)]);
 delete e.completedAt;delete e.actualEndAt;delete e.lateMinutes;
 state.completedEventIds=(state.completedEventIds||[]).filter(x=>x!==eventId(e));
 const anchor=Math.max(nowMinute(date,now),num(e.plannedStart));
 reflow(p,state,eventId(e),anchor,true);
 const n=nextEvent(p,state);setActive(state,n,now,wasRunning&&!!n,date);
 if(wasPaused&&n)keepPaused(state,n,now,date);
 state.notice='Completion undone.';return state;
}
function undoTask(p,state,taskId,now,date){
 ensure(p);const t=p.tasks.find(x=>x.id===taskId);if(!t)return state;
 const blocks=sortEvents(p.schedule.filter(e=>e.type==='task'&&e.taskId===taskId));
 if(!blocks.length)return state;
 const wasRunning=['running','overtime','waiting'].includes(state.status),wasPaused=state.status==='paused';
 t.doneSegments=t.doneSegments||[];
 blocks.forEach(e=>{t.doneSegments[num(e.segmentIndex)]=false;delete e.completedAt;delete e.actualEndAt;delete e.lateMinutes;delete e.durationOverride;});
 t.done=false;
 const ids=blocks.map(eventId);
 state.completedEventIds=(state.completedEventIds||[]).filter(id=>!ids.includes(id));
 state.skippedEventIds=(state.skippedEventIds||[]).filter(id=>!ids.includes(id));
 reflow(p,state,ids[0],Math.max(nowMinute(date,now),num(blocks[0].plannedStart)),true);
 const n=nextEvent(p,state);setActive(state,n,now,wasRunning&&!!n,date);
 if(wasPaused&&n)keepPaused(state,n,now,date);
 state.notice='Task reopened.';return state;
}
function tick(p,state,now,date){
 ensure(p);
 if(['running','overtime','waiting'].includes(state.status)){
  const active=p.schedule.find(x=>eventId(x)===state.activeEventId);
  if(!active||!pending(p,state).some(x=>eventId(x)===state.activeEventId)){setActive(state,nextEvent(p,state),now,false,date);return state}
 }
 if(state.status==='waiting'){
  if(now<num(state.waitUntil))return state;
  state.status='running';state.waitUntil=0;state.waitRemainingMs=0;
 }
 if(state.status==='running'){
  if(now<num(state.deadlineAt))return state;
  const e=p.schedule.find(x=>eventId(x)===state.activeEventId);
  if(!e||!pending(p,state).some(x=>eventId(x)===state.activeEventId)){setActive(state,nextEvent(p,state),now,false,date);return state}
  if(e.type==='task'){
   state.status='overtime';state.overtimeSince=num(state.deadlineAt);state.overtimeElapsedMs=Math.max(0,now-state.overtimeSince);state.overtimeLimitMs=overtimeLimit(p,e,state);
   if(state.overtimeElapsedMs>=state.overtimeLimitMs)return skip(p,state,now,date);
   state.notice='Time is up · Extra time';return state;
  }
  return complete(p,state,eventId(e),now,date);
 }
 if(state.status==='overtime'){
  state.overtimeElapsedMs=Math.max(0,now-num(state.overtimeSince));
  if(state.overtimeElapsedMs>=num(state.overtimeLimitMs))return skip(p,state,now,date);
 }
 return state;
}
function recover(p,state,now,date){if(!state||state.scheduleId!==p.scheduleId)return makeState(p);return tick(p,state,now,date)}
function build(p,date,now=Date.now()){
 const start=toMinutes(p.start),rawEnd=toMinutes(p.end);
 if(start===null||rawEnd===null||start===rawEnd)throw new Error('Set a valid planning window.');
 const baseEnd=rawEnd<=start?rawEnd+1440:rawEnd,maxEnd=baseEnd+30;
 if(baseEnd-start<30)throw new Error('Your planning window must be at least 30 minutes.');
 const meals=[];
 [['Lunch',p.lunchAt,p.lunchMinutes],['Dinner',p.dinnerAt,p.dinnerMinutes]].forEach(([title,at,len0])=>{
  const m=toMinutes(at),len=Math.max(0,num(len0));if(m===null||!len)return;
  const a=m<start?m+1440:m;if(a>=start&&a<maxEnd&&a+len<=maxEnd)meals.push({id:'meal:'+title.toLowerCase(),title,start:a,end:a+len,type:'meal'});
 });
 meals.sort((a,b)=>a.start-b.start);
 for(let i=1;i<meals.length;i++)if(meals[i-1].end>meals[i].start)throw new Error('Lunch and dinner overlap.');
 const tasks=[...p.tasks].sort((a,b)=>p.customOrder?num(a.order)-num(b.order):num(b.priority,2)-num(a.priority,2)||(a.deadline||'99:99').localeCompare(b.deadline||'99:99')||num(a.createdAt)-num(b.createdAt));
 const events=[...meals],counts={},unscheduled=[];let cursor=start,work=0;
 const restEvery=Math.max(0,num(p.restEvery)),restLength=Math.max(0,num(p.restMinutes));
 for(const t of tasks){
  let remaining=Math.max(5,num(t.duration,60)),first=true,guard=0;
  while(remaining>0&&cursor<maxEnd&&guard++<200){
   const meal=meals.find(m=>cursor>=m.start&&cursor<m.end);if(meal){cursor=meal.end;continue}
   const nextMeal=meals.find(m=>m.start>=cursor),gapEnd=Math.min(maxEnd,nextMeal?nextMeal.start:maxEnd),gap=gapEnd-cursor;
   if(gap<=0){cursor=nextMeal?nextMeal.end:maxEnd;continue}
   if(restEvery>0&&restLength>0&&work>=restEvery){
    if(gap>=restLength){events.push({id:'break:'+cursor,title:'Short break',start:cursor,end:cursor+restLength,type:'break'});cursor+=restLength;work=0;continue}
    cursor=nextMeal?nextMeal.end:maxEnd;continue;
   }
   if(!t.split){
    if(remaining>gap){cursor=nextMeal?nextMeal.end:maxEnd;continue}
    const end=cursor+remaining,idx=counts[t.id]||0;
    const deadline=t.deadline?toMinutes(t.deadline):null,deadlineAt=deadline===null?null:(deadline<start?deadline+1440:deadline);
    events.push({id:'task:'+t.id+':'+idx,title:t.name,start:cursor,end,type:'task',taskId:t.id,segmentIndex:idx,firstSegment:first,deadlineLate:deadlineAt!==null&&end>deadlineAt});
    counts[t.id]=idx+1;cursor=end;work+=remaining;remaining=0;first=false;
   }else{
    const capacity=restEvery>0&&restLength>0?Math.max(1,restEvery-work):gap;
    const chunk=Math.min(remaining,gap,capacity);if(chunk<=0){work=restEvery;continue}
    const idx=counts[t.id]||0,end=cursor+chunk;
    const deadline=t.deadline?toMinutes(t.deadline):null,deadlineAt=deadline===null?null:(deadline<start?deadline+1440:deadline);
    events.push({id:'task:'+t.id+':'+idx,title:t.name+' '+(idx+1),start:cursor,end,type:'task',taskId:t.id,segmentIndex:idx,firstSegment:first,deadlineLate:deadlineAt!==null&&end>deadlineAt});
    counts[t.id]=idx+1;cursor=end;remaining-=chunk;work+=chunk;first=false;
   }
  }
  if(remaining>0)unscheduled.push(t.id);
 }
 p.tasks.forEach(t=>{
  const count=counts[t.id]||0,hadArray=Array.isArray(t.doneSegments),old=hadArray?t.doneSegments:[],preserveAll=!!t.done&&old.length<count;
  t.doneSegments=Array.from({length:count},(_,i)=>!hadArray?!!t.done:preserveAll?true:!!old[i]);
  t.done=count>0&&!unscheduled.includes(t.id)&&t.doneSegments.length===count&&t.doneSegments.every(Boolean);
 });
 events.forEach(e=>{e.plannedStart=e.start;e.plannedEnd=e.end;e.timerId=e.id});
 p.schedule=sortEvents(events);p.unscheduled=unscheduled;p.buildUnscheduled=unscheduled.slice();p.scheduleDate=date;p.scheduleId='sp-'+now.toString(36)+'-'+Math.random().toString(36).slice(2,8);
 p.scheduleBaseEnd=baseEnd;p.scheduleOverflowMinutes=0;
 const finalEnd=Math.min(maxEnd,Math.max(baseEnd,events.reduce((m,e)=>Math.max(m,e.end),baseEnd)));
 p.scheduleExtendedMinutes=Math.max(0,finalEnd-baseEnd);p.end=clock(finalEnd);
 p.scheduleAdjustments=(p.scheduleExtendedMinutes?'Extended by '+p.scheduleExtendedMinutes+' min (30-min cap). ':'')+(unscheduled.length?unscheduled.length+' task(s) could not fit in the selected time window.':'Schedule built.');
 return p;
}
function formatLate(e){return Math.max(0,num(e.lateMinutes))}
function shouldTick(status){return ['waiting','running','overtime'].includes(status)}
const api={VERSION,shouldTick,toMinutes,clock,dateKey,minuteAt,nowMinute,ensure,makeState,pending,eventId,build,reflow,markTaskDone,complete,undo,undoTask,skip,start,pause,tick,recover,formatLate,nextEvent};
root.SmartPlannerEngine=api;
if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof globalThis!=='undefined'?globalThis:this);