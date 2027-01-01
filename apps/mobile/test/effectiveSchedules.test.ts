import { UserId, type DateKey, type RoleTemplate } from '@nforce/core';
import { describe, expect, it } from 'vitest';
import { createMockApi } from '@/data/mockApi';
import { computeLedger, suggestedGaps } from '@/data/hourLedger';

const userId = UserId('u_jordan');
const pattern={start:'10:00', end:'19:00',restDays:[6,7]};
function example(){
 let role:RoleTemplate='staff', time=new Date('2026-11-24T02:00:00Z');
 const app=createMockApi({now:()=>time, getPersona:()=>role, latencyMs:0});
 const as=(r:RoleTemplate)=>{role=r;};
 const at=(t:string)=>{time=new Date('2026-11-24T'+t+':00+08:00');};
 const view=async(from:DateKey='2026-11-24')=>{
   as('supervisor');
   return computeLedger(await app.workingHours({userId,from,to:from}))[0]!;
 };
 const payLunch=async()=>{
   as('owner');
   const config=await app.hoursSettings();
   return app.saveHoursSettings(config.version,{...config.rule,unpaid:[]});
 };
 return {app,as,at,view,payLunch};
}
describe('effective schedule history',()=>{
 it('a new weekly pattern does not alter yesterday, a shift in progress, or locked days',async()=>{
   const {app,as,view}=example();
   const before=await view('2026-11-23'),today=await view(),closed=await view('2026-11-09');
   expect(before.values.deductible).toBe(1);
   as('manager'); await app.publishSchedule(userId,pattern);
   expect((await view('2026-11-23')).values).toEqual(before.values);
   expect((await view()).inputs.schedule).toEqual(today.inputs.schedule);
   expect(await view('2026-11-09')).toEqual(closed);
   expect((await view('2026-11-25')).inputs.schedule?.start).toBe('2026-11-25T02:00:00.000Z');
 });
 it('applies a dated pattern only from the requested work date, including later revisions',async()=>{
   const {app,as,view}=example();
   as('manager');
   await app.publishSchedule(userId,{...pattern,effectiveFrom:'2026-11-26'});
   await app.publishSchedule(userId,{...pattern,start:'11:00',end:'20:00',effectiveFrom:'2026-11-27'});
   expect((await view('2026-11-25')).inputs.schedule?.start).toBe('2026-11-25T01:00:00.000Z');
   expect((await view('2026-11-26')).inputs.schedule?.start).toBe('2026-11-26T02:00:00.000Z');
   expect((await view('2026-11-27')).inputs.schedule?.start).toBe('2026-11-27T03:00:00.000Z');
   as('manager');
   for(const effectiveFrom of ['2026-11-01','2026-11-24','2026-11-25','2027-11-28'] as const)
     await expect(app.publishSchedule(userId,{...pattern,effectiveFrom})).rejects.toMatchObject({code:'invalid'});
 });
 it('paid lunch after an early departure does not create an extra hour of deductions',async()=>{
  const {app,view,at,payLunch}=example();
  at('12:00');await app.clock('clock_out','close-early-001');
  at('18:30');const previous=await view();
  expect(previous.values.deductible).toBe(300);
  const saved=await payLunch();
  expect((await view()).values).toEqual(previous.values);
  expect(saved.effective).toBe('2026-11-25');
  expect((await view('2026-11-25')).values.schedule).toBe(540);
 });
 it('preserves a recorded lunch allowance after clock-out',async()=>{
  const {app,view,at,payLunch}=example();
  at('12:00');await app.tagActivity('lunch','lunch-old-day');
  at('13:00');await app.clock('break_end','return-old-day');
  at('18:00');await app.clock('clock_out','close-old-day');
  at('18:30');const previous=await view();
  await payLunch();
  expect((await view()).values).toEqual(previous.values);
  expect(previous.values).toMatchObject({lunch:60,unpaidExcess:0,schedule:480});
 });
 it('reserves the chosen meal at local time across midnight, forbids times outside duty',async()=>{
   const {app,as,view}=example();as('manager');
   const night={start:'22:00',end:'07:00',restDays:[6,7],mealStart:'01:00',mealMinutes:30};
   await expect(app.publishSchedule(userId,{...night,mealStart:'06:45'})).rejects.toMatchObject({code:'invalid'});
   await app.publishSchedule(userId,night);
   const next=await view('2026-11-25');
   expect(next.values.schedule).toBe(510);
   expect(next.inputs.schedule?.mealStart).toBe('2026-11-25T17:00:00.000Z');
   const gaps=suggestedGaps(next.inputs,'2026-11-27T00:00:00Z');
   expect(gaps.map(s=>[s.start,s.end])).toEqual([
    ['2026-11-25T14:00:00.000Z','2026-11-25T17:00:00.000Z'],
    ['2026-11-25T17:30:00.000Z','2026-11-25T23:00:00.000Z']
   ]);
 });
});
