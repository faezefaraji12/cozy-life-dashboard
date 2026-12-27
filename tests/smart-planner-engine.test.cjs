'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const E=require('../smart-planner-engine.js');
const DATE='2026-12-27';
const at=(h,m)=>new Date(2026,11,27,h,m,0,0).getTime();
const fmt=n=>E.clock(n);
function planner(tasks,overrides={}){
 return {start:'19:00',end:'22:00',lunchAt:'15:00',lunchMinutes:0,dinnerAt:'20:00',dinnerMinutes:0,restEvery:0,restMinutes:0,tasks:tasks.map((t,i)=>({id:'t'+i,name:'Task '+i,duration:30,priority:2,...t})),...overrides};
}
test('manual completion preserves completed slots and shifts unfinished tasks to the real clock',()=>{
 const p=planner([{duration:20},{duration:35},{duration:35},{duration:25}]);
 E.build(p,DATE,at(18,0));const state=E.makeState(p);
 E.complete(p,state,'task:t0:0',at(19,20),DATE);
 E.complete(p,state,'task:t1:0',at(19,55),DATE);
 E.reflow(p,state,'task:t1:0',E.nowMinute(DATE,at(21,0)));
 assert.deepEqual(p.schedule.slice(0,2).map(e=>[fmt(e.start),fmt(e.end)]),[['19:00','19:20'],['19:20','19:55']]);
 assert.deepEqual(p.schedule.slice(2).map(e=>[fmt(e.start),fmt(e.end)]),[['21:00','21:35'],['21:35','22:00']]);
});
test('two tasks checked late keep their original slots while the next task starts now',()=>{
 const p=planner([{duration:20},{duration:35},{duration:35},{duration:25}]);
 E.build(p,DATE,at(18,0));const state=E.makeState(p);
 E.complete(p,state,'task:t0:0',at(21,0),DATE);
 E.complete(p,state,'task:t1:0',at(21,0),DATE);
 assert.deepEqual(p.schedule.slice(0,2).map(e=>[fmt(e.start),fmt(e.end)]),[['19:00','19:20'],['19:20','19:55']]);
 assert.deepEqual(p.schedule.slice(2).map(e=>[fmt(e.start),fmt(e.end)]),[['21:00','21:35'],['21:35','22:00']]);
 assert.deepEqual(p.schedule.slice(0,2).map(e=>e.lateMinutes),[100,65]);
});
test('late minutes are calculated from the original planned end',()=>{
 const p=planner([{duration:30}]);E.build(p,DATE,at(18,0));const state=E.makeState(p);
 E.complete(p,state,'task:t0:0',at(20,0),DATE);
 assert.equal(p.schedule[0].lateMinutes,30);
 assert.equal(p.schedule[0].completedAt,new Date(at(20,0)).toISOString());
});
test('split=false remains one continuous block even when a rest threshold is reached',()=>{
 const p=planner([{duration:60,split:false},{duration:20,split:false}],{restEvery:30,restMinutes:10});
 E.build(p,DATE,at(18,0));
 assert.equal(p.schedule.filter(e=>e.type==='task'&&e.taskId==='t0').length,1);
 assert.equal(p.schedule.find(e=>e.type==='task'&&e.taskId==='t0').end-p.schedule.find(e=>e.type==='task'&&e.taskId==='t0').start,60);
 assert.ok(p.schedule.some(e=>e.type==='break'));
});
test('split=true creates segments around breaks',()=>{
 const p=planner([{duration:60,split:true}],{restEvery:30,restMinutes:10});
 E.build(p,DATE,at(18,0));
 assert.deepEqual(p.schedule.map(e=>e.type),['task','break','task']);
 assert.deepEqual(p.schedule.filter(e=>e.type==='task').map(e=>e.end-e.start),[30,30]);
});
test('late work absorbs flexible breaks but does not move fixed meals',()=>{
 const p=planner([{duration:30},{duration:30}],{end:'22:00',restEvery:30,restMinutes:15,dinnerAt:'20:30',dinnerMinutes:15});
 E.build(p,DATE,at(18,0));const state=E.makeState(p);
 const first=p.schedule.find(e=>e.id==='task:t0:0');
 E.complete(p,state,first.id,at(19,45),DATE);
 const br=p.schedule.find(e=>e.type==='break');
 assert.equal(br.end-br.start,0);
 assert.ok(state.completedEventIds.includes(br.id));
 const q=planner([{duration:30},{duration:30}],{dinnerAt:'20:30',dinnerMinutes:15});
 E.build(q,DATE,at(18,0));const st=E.makeState(q);
 E.complete(q,st,'task:t0:0',at(20,10),DATE);
 const meal=q.schedule.find(e=>e.type==='meal');
 const second=q.schedule.find(e=>e.id==='task:t1:0');
 assert.deepEqual([fmt(meal.start),fmt(meal.end)],['20:30','20:45']);
 assert.equal(fmt(second.start),'20:45');
});
test('pause and resume preserve remaining countdown time',()=>{
 const p=planner([{duration:30}]);E.build(p,DATE,at(18,0));const state=E.makeState(p);
 E.start(p,state,at(19,0),DATE);E.pause(p,state,at(19,10));
 assert.equal(state.status,'paused');assert.equal(state.remainingMs,20*60000);
 E.start(p,state,at(19,40),DATE);
 assert.equal(state.status,'running');assert.equal(state.deadlineAt,at(20,0));
});
test('starting before the first block waits until its scheduled start',()=>{
 const p=planner([{duration:30}],{start:'20:00',end:'21:00'});
 E.build(p,DATE,at(19,0));const state=E.makeState(p);
 E.start(p,state,at(19,30),DATE);
 assert.equal(state.status,'waiting');
 assert.equal(state.waitUntil,at(20,0));
 assert.equal(state.deadlineAt,at(20,30));
 E.tick(p,state,at(19,59),DATE);assert.equal(state.status,'waiting');
 E.tick(p,state,at(20,0),DATE);assert.equal(state.status,'running');
});
test('pausing a future block freezes both its wait and work duration',()=>{
 const p=planner([{duration:30}],{start:'20:00',end:'21:00'});
 E.build(p,DATE,at(19,0));const state=E.makeState(p);
 E.start(p,state,at(19,30),DATE);E.pause(p,state,at(19,40));
 assert.equal(state.pausedMode,'waiting');assert.equal(state.waitRemainingMs,20*60000);
 E.start(p,state,at(19,50),DATE);
 assert.equal(state.status,'waiting');
 assert.equal(state.waitUntil,at(20,10));
 assert.equal(state.deadlineAt,at(20,40));
 assert.equal(fmt(p.schedule[0].start),'20:10');
});
test('completing an earlier task recalculates a paused waiting block',()=>{
 const p=planner([{duration:30},{duration:30}],{restEvery:30,restMinutes:30});
 E.build(p,DATE,at(18,0));const state=E.makeState(p);
 state.activeEventId='task:t1:0';E.start(p,state,at(19,50),DATE);
 assert.equal(state.status,'waiting');
 E.pause(p,state,at(19,55));
 E.complete(p,state,'task:t0:0',at(20,5),DATE);
 assert.equal(state.status,'paused');
 assert.equal(state.waitRemainingMs,0);
 assert.equal(fmt(p.schedule.find(e=>e.id==='task:t1:0').start),'20:05');
 E.start(p,state,at(20,10),DATE);
 assert.equal(state.status,'running');
 assert.equal(state.waitUntil,0);
 assert.equal(state.deadlineAt,at(20,40));
 assert.equal(fmt(p.schedule.find(e=>e.id==='task:t1:0').start),'20:10');
});
test('overtime does not mark a task done and auto-skip keeps it unchecked',()=>{
 const p=planner([{duration:30},{duration:30}],{end:'20:00'});E.build(p,DATE,at(18,0));const state=E.makeState(p);
 E.start(p,state,at(19,0),DATE);E.tick(p,state,at(19,31),DATE);
 assert.equal(state.status,'overtime');assert.equal(p.tasks[0].doneSegments[0],false);
 E.tick(p,state,at(20,2),DATE);
 assert.ok(state.skippedEventIds.includes('task:t0:0'));
 assert.equal(p.tasks[0].doneSegments[0],false);
});
test('reflow keeps the remaining time on an already-running later task',()=>{
 const p=planner([{duration:30},{duration:30},{duration:30}]);
 E.build(p,DATE,at(18,0));const state=E.makeState(p);
 state.activeEventId='task:t1:0';
 E.start(p,state,at(19,30),DATE);
 E.complete(p,state,'task:t0:0',at(19,45),DATE);
 assert.equal(state.activeEventId,'task:t1:0');
 assert.equal(fmt(p.schedule.find(e=>e.id==='task:t1:0').start),'19:30');
 assert.equal(fmt(p.schedule.find(e=>e.id==='task:t2:0').start),'20:00');
 assert.equal(state.deadlineAt,at(20,0));
});
test('checking an earlier task does not stretch an already-running task',()=>{
 const p=planner([{duration:30},{duration:30},{duration:30}]);
 E.build(p,DATE,at(18,0));const state=E.makeState(p);
 state.activeEventId='task:t1:0';E.start(p,state,at(19,30),DATE);
 E.complete(p,state,'task:t0:0',at(19,45),DATE);
 const active=p.schedule.find(e=>e.id==='task:t1:0'),next=p.schedule.find(e=>e.id==='task:t2:0');
 assert.deepEqual([fmt(active.start),fmt(active.end)],['19:30','20:00']);
 assert.equal(state.deadlineAt,at(20,0));
 assert.equal(fmt(next.start),'20:00');
});
test('a paused task completed elsewhere is not resumed as the active timer',()=>{
 const p=planner([{duration:30},{duration:30}]);
 E.build(p,DATE,at(18,0));const state=E.makeState(p);
 E.start(p,state,at(19,0),DATE);E.pause(p,state,at(19,10));
 p.tasks[0].doneSegments[0]=true;
 E.start(p,state,at(19,20),DATE);
 assert.equal(state.activeEventId,'task:t1:0');
 assert.equal(state.status,'waiting');
 assert.equal(state.waitUntil,at(19,30));
});
test('undoing a completed task reopens it at the current time',()=>{
 const p=planner([{duration:30},{duration:30}]);E.build(p,DATE,at(18,0));const state=E.makeState(p);
 E.complete(p,state,'task:t0:0',at(20,0),DATE);E.undo(p,state,'task:t0:0',at(20,5),DATE);
 assert.equal(p.tasks[0].doneSegments[0],false);
 assert.deepEqual(p.schedule.slice(0,2).map(e=>[fmt(e.start),fmt(e.end)]),[['20:05','20:35'],['20:35','21:05']]);
});
test('low-priority time is reduced only as a last resort to respect the 30-minute cap',()=>{
 const p=planner([{duration:30,priority:2},{duration:30,priority:2},{duration:30,priority:1}],{end:'21:00'});
 E.build(p,DATE,at(18,0));const state=E.makeState(p);
 E.complete(p,state,'task:t0:0',at(20,45),DATE);
 const normal=p.schedule.find(e=>e.id==='task:t1:0'),low=p.schedule.find(e=>e.id==='task:t2:0');
 assert.equal(normal.durationOverride,undefined);
 assert.equal(low.durationOverride,15);
 assert.equal(fmt(low.end),'21:30');
});
test('schedule builder uses no more than the 30-minute extension window',()=>{
 const p=planner([{duration:60},{duration:60},{duration:30}],{end:'21:00'});
 E.build(p,DATE,at(18,0));
 assert.equal(p.scheduleExtendedMinutes,30);
 assert.equal(p.end,'21:30');
 assert.equal(p.unscheduled.length,0);
 const tooLong=planner([{duration:60},{duration:60},{duration:60}],{end:'21:00'});
 E.build(tooLong,DATE,at(18,0));
 assert.ok(tooLong.unscheduled.includes('t2'));
});
test('overnight schedules use minutes beyond midnight without losing the date boundary',()=>{
 const p=planner([{duration:60},{duration:90}],{start:'23:00',end:'02:00'});
 E.build(p,DATE,at(22,0));
 assert.equal(p.schedule[0].start,1380);assert.equal(p.schedule[0].end,1440);
 assert.equal(p.schedule[1].start,1440);assert.equal(p.schedule[1].end,1530);
 assert.equal(E.minuteAt(DATE,1440),new Date(2026,11,28,0,0,0,0).getTime());
});

test('timer tick gate includes waiting so scheduled countdowns can begin',()=>{
 assert.equal(E.shouldTick('waiting'),true);
 assert.equal(E.shouldTick('running'),true);
 assert.equal(E.shouldTick('overtime'),true);
 assert.equal(E.shouldTick('paused'),false);
 assert.equal(E.shouldTick('idle'),false);
});

test('manually completing the active block while paused keeps the next block paused',()=>{
 const p=planner([{duration:30},{duration:30}],{start:'19:00',end:'21:00'});
 E.build(p,DATE,at(18,0));const state=E.makeState(p);
 E.start(p,state,at(19,0),DATE);E.pause(p,state,at(19,10));
 assert.equal(state.status,'paused');
 E.complete(p,state,'task:t0:0',at(19,10),DATE);
 assert.equal(state.status,'paused');
 assert.equal(state.activeEventId,'task:t1:0');
 assert.equal(state.pausedMode,'waiting');
 assert.equal(state.waitRemainingMs,20*60000);
 assert.equal(state.remainingMs,30*60000);
 assert.equal(state.deadlineAt,0);
});

test('undoing an earlier completed task while another is running keeps the timer running on the reopened task',()=>{
 const p=planner([{duration:30},{duration:30},{duration:30}]);E.build(p,DATE,at(18,0));const state=E.makeState(p);
 E.complete(p,state,'task:t0:0',at(19,30),DATE);
 E.start(p,state,at(19,30),DATE);
 assert.equal(state.activeEventId,'task:t1:0');assert.equal(state.status,'running');
 E.undo(p,state,'task:t0:0',at(19,45),DATE);
 assert.equal(state.activeEventId,'task:t0:0');assert.equal(state.status,'running');
 assert.equal(state.deadlineAt,at(20,15));
});
test('undoing an earlier task while the timer is paused keeps the reopened task paused',()=>{
 const p=planner([{duration:30},{duration:30}]);E.build(p,DATE,at(18,0));const state=E.makeState(p);
 E.complete(p,state,'task:t0:0',at(19,30),DATE);
 E.start(p,state,at(19,30),DATE);E.pause(p,state,at(19,40));
 E.undo(p,state,'task:t0:0',at(19,45),DATE);
 assert.equal(state.activeEventId,'task:t0:0');assert.equal(state.status,'paused');
 assert.equal(state.pausedMode,'countdown');assert.equal(state.deadlineAt,0);
 assert.equal(state.remainingMs,30*60000);
});
test('skipping a task while paused does not automatically resume the next task',()=>{
 const p=planner([{duration:30},{duration:30}]);E.build(p,DATE,at(18,0));const state=E.makeState(p);
 E.start(p,state,at(19,0),DATE);E.pause(p,state,at(19,10));
 E.skip(p,state,at(19,10),DATE);
 assert.equal(state.activeEventId,'task:t1:0');assert.equal(state.status,'paused');
 assert.equal(state.pausedMode,'waiting');assert.equal(state.waitRemainingMs,20*60000);
 assert.equal(state.deadlineAt,0);
});
