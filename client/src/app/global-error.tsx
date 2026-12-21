'use client';

import React from 'react';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body style={{ background: '#F7F7F2', fontFamily: 'system-ui, sans-serif', margin: 0 }}>
        <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ maxWidth: 420, width: '100%', background: '#FFFFFF', border: '1px solid #E6E8E1', borderRadius: 16, padding: 32, textAlign: 'center' }}>
            <h1 style={{ fontSize: 20, fontWeight: 800, color: '#17251F', margin: '0 0 8px' }}>
              ReviewForge encountered a critical error
            </h1>
            <p style={{ fontSize: 13, color: '#747D75', margin: '0 0 20px' }}>
              {error?.message ? 'Please retry loading the application.' : 'Unexpected client error.'}
            </p>
            <button
              type="button"
              onClick={reset}
              style={{ background: '#17251F', color: '#FFFFFF', border: 'none', borderRadius: 8, padding: '10px 18px', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
            >
              Reload Application
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
