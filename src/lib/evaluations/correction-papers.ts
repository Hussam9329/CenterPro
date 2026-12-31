import type { Employee } from '../types';

/** One exam in Correction. The same exam exists once per course there, so it carries several ids. */
export interface CorrectionExam { ids: string[]; name: string; date: string | null }
export interface CorrectionCorrector { key: string; name: string; papers: number }
export interface CorrectionPapers { exams: CorrectionExam[]; correctors: CorrectionCorrector[] | null }

/** Compares Arabic names the way people type them: hamza, taa marbuta, tatweel and vowel marks do not matter. */
function plainArabic(value: string): string {
  return value.normalize('NFKC').replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
}
export function examKey(name: string): string { return plainArabic(name).replace(/ /g, ''); }
function nameParts(name: string): string[] {
  // «عبد الرزاق» and «عبدالرزاق» are the same name.
  return plainArabic(name).replace(/(^| )عبد (?=\S)/g, '$1عبد').split(' ').filter(Boolean);
}

/** The exam to start from: the same name, else the only exam created that day. Never a guess between two. */
export function suggestCorrectionExam(exam: { name: string; date: string }, options: readonly CorrectionExam[]): CorrectionExam | undefined {
  const named = options.filter(item => examKey(item.name) === examKey(exam.name));
  if (named.length === 1) return named[0];
  const sameDay = (named.length ? named : options).filter(item => item.date === exam.date);
  return sameDay.length === 1 ? sameDay[0] : undefined;
}

type Match = 'exact' | 'partial' | null;
function compareNames(left: string, right: string): Match {
  const a = nameParts(left); const b = nameParts(right);
  if (!a.length || !b.length) return null;
  if (a.join('') === b.join('')) return 'exact';
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  if (short.length < 2 || short[0] !== long[0]) return null;
  let position = 0;
  for (const part of long) if (part === short[position]) position += 1;
  return position === short.length ? 'partial' : null;
}

export interface CorrectorLink { employeeId: string; exact: boolean }
/** Links accounts to employees by name. Anything that fits two people is left for the user to choose. */
export function linkCorrectors(correctors: readonly CorrectionCorrector[], employees: readonly Pick<Employee, 'id' | 'name'>[], remembered: Readonly<Record<string, string>> = {}): Record<string, CorrectorLink> {
  const links: Record<string, CorrectorLink> = {};
  const taken = new Set<string>();
  const link = (key: string, employeeId: string, exact: boolean) => { links[key] = { employeeId, exact }; taken.add(employeeId); };
  for (const item of correctors) {
    const employeeId = Object.hasOwn(remembered, item.key) ? remembered[item.key] : undefined;
    if (employeeId && employees.some(employee => employee.id === employeeId)) link(item.key, employeeId, true);
  }
  for (const wanted of ['exact', 'partial'] as const) {
    const open = correctors.filter(item => !links[item.key]);
    const free = employees.filter(employee => !taken.has(employee.id));
    for (const item of open) {
      const people = free.filter(employee => compareNames(item.name, employee.name) === wanted);
      if (people.length !== 1) continue;
      if (open.filter(other => compareNames(other.name, people[0].name) === wanted).length === 1) link(item.key, people[0].id, wanted === 'exact');
    }
  }
  return links;
}

/** Papers per employee; two accounts of one person add up. */
export function papersByEmployee(correctors: readonly CorrectionCorrector[], links: Readonly<Record<string, string>>): Map<string, number> {
  const totals = new Map<string, number>();
  for (const item of correctors) {
    const employeeId = links[item.key];
    if (employeeId && item.papers > 0) totals.set(employeeId, (totals.get(employeeId) ?? 0) + item.papers);
  }
  return totals;
}
