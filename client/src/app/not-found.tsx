import Link from 'next/link';
import { ArrowLeft, Compass } from 'lucide-react';
import { Button } from '@/components/ui/button';

export default function NotFoundPage() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-[#F7F7F2] px-4 py-12">
      <div className="max-w-md w-full bg-white border border-[#E6E8E1] rounded-2xl p-8 text-center shadow-sm space-y-4">
        <div className="w-12 h-12 rounded-2xl bg-[#EEF9D1] border border-[#D6EFA0] text-[#17251F] flex items-center justify-center mx-auto">
          <Compass className="w-6 h-6" />
        </div>
        <div className="text-xs font-bold uppercase tracking-widest text-[#747D75]">404 • Page Not Found</div>
        <h1 className="text-2xl font-extrabold text-[#17251F]">We couldn&apos;t find that page</h1>
        <p className="text-xs text-[#747D75] leading-relaxed">
          The page you&apos;re looking for may have moved or does not exist. Use the links below to return to ReviewForge.
        </p>
        <div className="flex items-center justify-center gap-2 pt-2">
          <Link href="/">
            <Button variant="primary" size="sm" leftIcon={<ArrowLeft className="w-3.5 h-3.5" />}>
              Home
            </Button>
          </Link>
          <Link href="/login">
            <Button variant="secondary" size="sm">Sign In</Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
