import type { Metadata } from 'next';
import { CheckInFlow } from '@/components/attendance/check-in-flow';

export const metadata: Metadata = { title: 'تسجيل الحضور' };

/** Completes a scan that needed signing in first; the scan itself is in an httpOnly cookie. */
export default function ResumeCheckInPage() { return <CheckInFlow code={null} />; }
