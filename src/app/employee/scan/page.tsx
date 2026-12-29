'use client';

import Link from 'next/link';
import { Camera, CameraOff, CircleAlert, LoaderCircle, QrCode, ScanLine } from 'lucide-react';
import { Badge, Button, Card, Field, PageHeader, Select } from '@/components/ui';
import { duration, time } from '@/lib/format';
import { CheckInDialog } from '@/components/attendance/check-in-dialog';
import { useAttendanceScanner, type Scenario } from '@/components/attendance/use-attendance-scanner';
import styles from '@/components/attendance/attendance.module.css';

export default function EmployeeScanPage() {
  const {
    video, cameraActive, starting, cameraError, hint, sending, scenario, setScenario, result,
    attendance, backend, stopCamera, activateCamera, simulate, closeResult,
  } = useAttendanceScanner();
  const target = sending ? 'جاري تسجيل حضورك' : hint || (cameraActive ? 'ضع الرمز داخل الإطار' : 'جاري تشغيل الكاميرا');

  return <div className={`page-stack ${styles.scannerPage}`}>
    <PageHeader title="تسجيل الحضور" />
    {backend !== 'neon' && <div className={styles.previewNotice}><Badge tone="brand">معاينة تجريبية</Badge><span>الكاميرا تقرأ الرمز فعلياً؛ النتيجة محاكاة محلية ولا تمثل حضوراً حقيقياً.</span></div>}
    <p className={styles.scannerTip}><QrCode size={20} aria-hidden="true" /><span>الأسهل: افتح كاميرا تلفونك العادية ووجهها على الرمز.</span></p>
    <div className={styles.scannerViewport}>
      <video ref={video} muted autoPlay playsInline aria-label="معاينة الكاميرا لمسح رمز الحضور" className={cameraActive || starting ? styles.videoVisible : styles.videoHidden} />
      <div className={styles.scanTarget} role="status">{(cameraActive || starting) && <>{sending ? <LoaderCircle className="spin" size={36} /> : <ScanLine size={36} />}<span>{target}</span></>}</div>
      {!cameraActive && !starting && <div className={styles.cameraPlaceholder}><QrCode size={52} /><p>الكاميرا متوقفة</p></div>}
      <div className={styles.cameraControls}>{cameraActive ? <Button variant="secondary" onClick={stopCamera}><CameraOff size={18} />إيقاف الكاميرا</Button> : <Button onClick={() => { void activateCamera(); }} loading={starting}><Camera size={18} />{starting ? 'جاري تشغيل الكاميرا' : 'تشغيل الكاميرا'}</Button>}</div>
    </div>
    {cameraError && <div className="notice notice-warning" role="alert"><CircleAlert size={20} /><span>{cameraError}</span></div>}
    {attendance?.status === 'PRESENT' && <Card title={backend === 'neon' ? 'حضورك مسجل' : 'حضورك مسجل في المعاينة'}><div className="detail-grid"><div className="detail-item"><span className="muted">وقت الحضور</span><strong dir="ltr">{attendance.checkIn ? time(attendance.checkIn) : '—'}</strong></div><div className="detail-item"><span className="muted">التأخير</span><strong>{duration(attendance.latenessSeconds)}</strong></div></div><Link className="button-link" href="/employee/attendance">عرض سجل حضوري</Link></Card>}
    {backend !== 'neon' && <details className={styles.demoControls}><summary>تجربة حالات الواجهة</summary><p className="muted">للمراجعة دون كاميرا. النجاح يحدّث سجل موظفك التجريبي إذا كان مؤهلاً؛ بقية الخيارات تعرض رسائل فقط.</p><Field label="حالة التجربة"><Select value={scenario} onChange={event => setScenario(event.target.value as Scenario)}><option value="SUCCESS">تسجيل حضور تجريبي</option><option value="EXPIRED">رمز منتهي الصلاحية</option><option value="NO_OPEN_DAY">لا يوجد يوم مفتوح</option><option value="EXEMPT">موظف مستثنى</option><option value="ARCHIVED_MONTH">شهر مؤرشف</option><option value="NETWORK">انقطاع الاتصال</option></Select></Field><Button variant="secondary" onClick={() => { void simulate(); }}>تجربة الحالة</Button></details>}
    <p className={styles.scannerFootnote}>لا يتطلب التسجيل مشاركة الموقع أو الاتصال بشبكة Wi-Fi محددة.</p>
    <CheckInDialog result={result} onDone={closeResult} />
  </div>;
}
