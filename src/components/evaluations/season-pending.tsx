import { EmptyState } from '@/components/ui';

/** Shown to correctors until the season has its first archived drive, instead of zeros. */
export function SeasonPending() {
  return <EmptyState title="نقاطك ورتبتك بالموسم تطلع بعد ما ينسد أول درايف" description="شغلك محسوب، وتفاصيل درايفك الحالي بصفحة التقييمات."/>;
}
