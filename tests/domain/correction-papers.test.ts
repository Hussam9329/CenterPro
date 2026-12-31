import { describe, expect, it } from 'vitest';
import { linkCorrectors, papersByEmployee, suggestCorrectionExam } from '@/lib/evaluations/correction-papers';

const option = (name: string, date: string | null, id = name) => ({ ids: [id], name, date });
const corrector = (key: string, name: string, papers = 5) => ({ key, name, papers });

describe('choosing the Correction exam', () => {
  const options = [option('الفصل الثالث - الامتحان السابع (ش)', '2026-12-30'), option('الفصل الرابع - فاينل (ص)', '2026-12-26', 'summer'), option('الفصل الثالث - الامتحان السادس (ش)', '2026-12-26', 'winter')];
  it('ignores punctuation and letter forms, and prefers the name over the date', () => {
    expect(suggestCorrectionExam({ name: 'الفصل الثالث – الإمتحان السابع ( ش )', date: '2026-12-26' }, options)).toBe(options[0]);
  });
  it('uses the day only when one exam was created on it', () => {
    expect(suggestCorrectionExam({ name: 'امتحان الأربعاء', date: '2026-12-30' }, options)).toBe(options[0]);
    expect(suggestCorrectionExam({ name: 'امتحان السبت', date: '2026-12-26' }, options)).toBeUndefined();
    expect(suggestCorrectionExam({ name: 'امتحان آخر', date: '2026-12-01' }, options)).toBeUndefined();
  });
  it('separates repeated names by day', () => {
    const repeated = [option('فاينل', '2026-10-01', 'old'), option('فاينل', '2026-12-01', 'new')];
    expect(suggestCorrectionExam({ name: 'فاينل', date: '2026-10-01' }, repeated)?.ids).toEqual(['old']);
    expect(suggestCorrectionExam({ name: 'فاينل', date: '2026-11-01' }, repeated)).toBeUndefined();
  });
});

describe('matching correctors to employees', () => {
  it('matches spelling variants exactly and longer names as a guess', () => {
    const links = linkCorrectors([corrector('1', 'اية محمد عبدالرزاق'), corrector('2', 'هبة محمد'), corrector('3', 'علي خالد')], [{ id: 'A', name: 'آية محمد عبد الرزاق' }, { id: 'B', name: 'هبه محمد جاسم' }, { id: 'C', name: 'علي حسن خالد' }]);
    expect(links).toEqual({ 1: { employeeId: 'A', exact: true }, 2: { employeeId: 'B', exact: false }, 3: { employeeId: 'C', exact: false } });
  });
  it('leaves names that fit two people, or one first name, to the user', () => {
    const employees = [{ id: 'A', name: 'علي محمد حسن' }, { id: 'B', name: 'علي محمد جاسم' }, { id: 'C', name: 'مريم عصام' }];
    expect(linkCorrectors([corrector('1', 'علي محمد'), corrector('2', 'مريم')], employees)).toEqual({});
    expect(linkCorrectors([corrector('1', 'علي محمد'), corrector('2', 'علي حسن')], [employees[0]])).toEqual({});
  });
  it('uses a remembered choice first and ignores people who left', () => {
    const employees = [{ id: 'A', name: 'نور حيدر' }, { id: 'B', name: 'سارة علي' }];
    expect(linkCorrectors([corrector('1', 'نور حيدر')], employees, { 1: 'B' })).toEqual({ 1: { employeeId: 'B', exact: true } });
    expect(linkCorrectors([corrector('1', 'نور حيدر')], employees, { 1: 'GONE' })).toEqual({ 1: { employeeId: 'A', exact: true } });
  });
  it('adds up two accounts of one person and skips zero and unlinked ones', () => {
    expect([...papersByEmployee([corrector('1', 'أ', 10), corrector('2', 'أ', 7), corrector('3', 'ب', 0), corrector('4', 'ج', 9)], { 1: 'A', 2: 'A', 3: 'B' })]).toEqual([['A', 17]]);
  });
});
