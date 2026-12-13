import assert from 'node:assert/strict';
import test from 'node:test';
import { noticeDefaults, parseNoticeSchedule } from './companyNoticeSchedules.ts';
test('all defaults are valid and do not enable mail automatically',()=>{
  for(const s of noticeDefaults){assert.deepEqual(parseNoticeSchedule(s),s);assert.equal(s.enabled,false);}
});
test('time and recipients are constrained by notice type',()=>{
  const close=noticeDefaults[0],pay=noticeDefaults[2];
  assert.equal(parseNoticeSchedule({...close,audience:'owner'})?.audience,'owner');
  for(const time of ['24:00','8:00','09:62',null])assert.equal(parseNoticeSchedule({...close,time}),null);
  assert.equal(parseNoticeSchedule({...close,cadence:'event'}),null);
  assert.equal(parseNoticeSchedule({...pay,time:'09:00'}),null);
  assert.equal(parseNoticeSchedule({...close,audience:'customers'}),null);
  assert.equal(parseNoticeSchedule({...close,companyId:'other'}),null);
  assert.equal(parseNoticeSchedule({...close,to:'fixture@example.test'}),null);
});
