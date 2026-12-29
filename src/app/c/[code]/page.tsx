import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CheckInFlow } from '@/components/attendance/check-in-flow';
import { CHECK_IN_CODE } from '@/lib/attendance-link';

export const metadata: Metadata = { title: 'تسجيل الحضور' };

/** Opened by the phone's own camera. Rendering is read-only, so link previews record nothing. */
export default async function ScannedCodePage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  if (!CHECK_IN_CODE.test(code)) notFound();
  return <CheckInFlow code={code} />;
}
