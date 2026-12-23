import { describe, expect, it } from 'vitest';
import {
  businessNow,
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYY,
  shiftYearMonth,
} from '../shared/businessDate';

describe('IST (UTC+05:30) Business Date Consistency (AUD-06)', () => {
  it('returns the correct IST business date before 05:30 IST (previous UTC calendar day)', () => {
    // 00:01 IST on 2026-12-15 === 18:31 UTC on 2026-12-14
    const at0001Ist = new Date('2026-12-14T18:31:00.000Z');
    expect(businessNow(at0001Ist)).toEqual({ date: '2026-12-15', time: '00:01' });

    // 02:30 IST on 2026-12-15 === 21:00 UTC on 2026-12-14
    const at0230Ist = new Date('2026-12-14T21:00:00.000Z');
    expect(businessNow(at0230Ist)).toEqual({ date: '2026-12-15', time: '02:30' });

    // 05:29 IST on 2026-12-15 === 23:59 UTC on 2026-12-14
    const at0529Ist = new Date('2026-12-14T23:59:00.000Z');
    expect(businessNow(at0529Ist)).toEqual({ date: '2026-12-15', time: '05:29' });
  });

  it('matches same UTC calendar date starting at 05:30 IST and during daytime IST', () => {
    // 05:30 IST on 2026-12-15 === 00:00 UTC on 2026-12-15
    const at0530Ist = new Date('2026-12-15T00:00:00.000Z');
    expect(businessNow(at0530Ist)).toEqual({ date: '2026-12-15', time: '05:30' });

    // 14:45 IST on 2026-12-15 === 09:15 UTC on 2026-12-15
    const daytimeIst = new Date('2026-12-15T09:15:00.000Z');
    expect(businessNow(daytimeIst)).toEqual({ date: '2026-12-15', time: '14:45' });
  });

  it('handles month-end and year-end transitions accurately in IST', () => {
    // 30 Apr 2026 23:59 IST === 30 Apr 2026 18:29 UTC
    expect(businessNow(new Date('2026-04-30T18:29:00.000Z'))).toEqual({
      date: '2026-04-30',
      time: '23:59',
    });
    // 01 May 2026 00:01 IST === 30 Apr 2026 18:31 UTC
    expect(businessNow(new Date('2026-04-30T18:31:00.000Z'))).toEqual({
      date: '2026-05-01',
      time: '00:01',
    });

    // 31 Dec 2026 23:59 IST === 31 Dec 2026 18:29 UTC
    expect(businessNow(new Date('2026-12-31T18:29:00.000Z'))).toEqual({
      date: '2026-12-31',
      time: '23:59',
    });
    // 01 Jan 2027 00:01 IST === 31 Dec 2026 18:31 UTC
    expect(businessNow(new Date('2026-12-31T18:31:00.000Z'))).toEqual({
      date: '2027-01-01',
      time: '00:01',
    });
  });

  it('preserves DD-MM-YYYY user display and month shifting across year boundaries', () => {
    expect(formatDateDDMMYYYY('2026-12-15')).toBe('15-12-2026');
    expect(formatDateDDMMYYYY(new Date('2026-12-31T18:31:00.000Z'))).toBe('01-01-2027');
    expect(formatDateTimeDDMMYYYY('2026-12-31T18:31:00.000Z')).toBe('01-01-2027 00:01');
    expect(shiftYearMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftYearMonth('2026-12', 1)).toBe('2027-01');
  });
});
