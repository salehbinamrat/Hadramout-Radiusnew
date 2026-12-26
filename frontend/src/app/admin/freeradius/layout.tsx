import type { ReactNode } from 'react';
import FreeRadiusNavTabs from '@/components/freeradius/FreeRadiusNavTabs';

export default function FreeRadiusLayout({ children }: { children: ReactNode }) {
  return (
    <div className="w-full">
      <FreeRadiusNavTabs />
      {children}
    </div>
  );
}
