'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { AlertTriangle, RotateCcw, Home } from 'lucide-react';
import { Button } from '@/components/ui/button';

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('ReviewForge runtime error:', error);
  }, [error]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#F7F7F2] px-4 py-12">
      <div className="max-w-md w-full bg-white border border-[#E6E8E1] rounded-2xl p-8 text-center shadow-sm space-y-4">
        <div className="w-12 h-12 rounded-2xl bg-red-50 border border-red-200 text-red-700 flex items-center justify-center mx-auto">
          <AlertTriangle className="w-6 h-6" />
        </div>
        <h1 className="text-xl font-extrabold text-[#17251F]">Something went wrong</h1>
        <p className="text-xs text-[#747D75] leading-relaxed">
          An unexpected error occurred while rendering this view. Your saved data in MongoDB is safe.
        </p>
        {error?.digest && (
          <div className="text-[10px] font-mono text-[#747D75] bg-[#FAFBF8] border border-[#E6E8E1] rounded-lg px-2 py-1">
            Error Ref: {error.digest}
          </div>
        )}
        <div className="flex items-center justify-center gap-2 pt-2">
          <Button variant="primary" size="sm" leftIcon={<RotateCcw className="w-3.5 h-3.5" />} onClick={reset}>
            Try Again
          </Button>
          <Link href="/dashboard">
            <Button variant="secondary" size="sm" leftIcon={<Home className="w-3.5 h-3.5" />}>
              Dashboard
            </Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
