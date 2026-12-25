import {it, expect, vi, afterEach} from 'vitest';
import {isDemoContactMobile, whatsappNumber, reminder} from '../shared/reminders';
import {sendReminder} from '../server/whatsapp';
import {changeLanguage, t} from '../src/lib/language';

const due = {customer_mobile:'98765 43210', customer_name:'A & B',group_name:'Group A',month_number:7,
  balance_paise:123450, due_date:'2026-12-15'};
afterEach(()=>{vi.unstubAllGlobals(); vi.unstubAllEnvs()});
it('uses the selected customer and balance in either language',()=>{
  expect(whatsappNumber('+91-98765-43210')).toBe('919876543210');
  expect(whatsappNumber('123')).toBe('');
  expect(isDemoContactMobile('0000010001')).toBe(true);
  expect(isDemoContactMobile('0000020091')).toBe(true);
  expect(isDemoContactMobile('9876543210')).toBe(false);
  expect(whatsappNumber('0000020091')).toBe('');
  expect(reminder({...due, customer_mobile:'0000020091'}, false).url).toBe('');
  const draft = reminder(due,false);
  expect(draft.url).toMatch(/^https:\/\/wa.me\/919876543210/);
  const text = new URL(draft.url).searchParams.get('text') || '';
  expect(text.startsWith('Greetings from Alaiamman Chit Fund!')).toBe(true);
  expect(text).toContain('A & B');
  expect(text).toContain('Group A, Month 7');
  expect(text).toContain('15-12-2026');
  expect(text.match(/Greetings from Alaiamman Chit Fund!/g)).toHaveLength(1);
  expect(draft.text).toContain('1,234.50');
  expect(reminder(due,true).text).toContain('7ஆம்');
  expect(reminder({...due,balance_paise:0},false).url).toBe('');
});
it('submits the five template parameters without contacting a real customer',async()=>{
  vi.stubEnv('WHATSAPP_PHONE_ID','123').stubEnv('WHATSAPP_TOKEN','test').stubEnv('WHATSAPP_TEMPLATE','dues');
  const send=vi.fn().mockResolvedValue(Response.json({messages:[{id:'mock'}]}));
  vi.stubGlobal('fetch',send);
  await sendReminder(due,true);
  const payload=JSON.parse(send.mock.calls[0][1].body);
  expect(payload.to).toBe('919876543210');
  expect(payload.template.language.code).toBe('ta');
  expect(payload.template.components[0].parameters.map((x:{text:string})=>x.text)).toEqual(reminder(due,true).values);
});
it('switches between English and Tamil and remembers the preference',()=>{
  const setItem=vi.fn();
  vi.stubGlobal('document',{documentElement:{}});vi.stubGlobal('localStorage',{setItem});
  changeLanguage('ta');
  expect(setItem).toHaveBeenCalledWith('chitflow.language','ta');
  expect(t('Settings')).toBe('அமைப்புகள்');
  expect(t('Partially paid')).toBe('பகுதி செலுத்தியது');
  expect(t('Group & month')).toBe('குழு மற்றும் மாதம்');
  changeLanguage('en');
  expect(t('Settings')).toBe('Settings');
});
