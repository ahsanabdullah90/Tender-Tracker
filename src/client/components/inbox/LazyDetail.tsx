import { Suspense, type ComponentProps } from 'react';
import { LoadingRegion, Skeleton } from '../../ui';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import type { Detail as DetailType } from './Detail';

type DetailProps = ComponentProps<typeof DetailType>;

/** The tender panel loads on first open, keeping its sections out of the start-up bundle. */
const LazyDetailPanel = lazyWithRetry<DetailProps>(() => import('./Detail').then(m => ({ default: m.Detail })));

export function Detail(props: DetailProps) {
  return (
    <Suspense
      fallback={
        <LoadingRegion label="Loading tender…" className="p-6">
          <Skeleton className="h-6 w-1/3" />
        </LoadingRegion>
      }
    >
      <LazyDetailPanel {...props} />
    </Suspense>
  );
}
