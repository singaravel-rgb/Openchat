'use client';

import { useEffect, useState } from 'react';

interface AuthenticatedImageProps {
  src: string;
  alt: string;
  className?: string;
  onLoaded?: (blobUrl: string) => void;
}

/**
 * Fetches an authenticated image using the Bearer token in localStorage
 * and renders it via a blob URL. Falls back to showing the exact HTTP error
 * rather than a silent broken image icon if loading fails.
 */
export function AuthenticatedImage({ src, alt, className = '', onLoaded }: AuthenticatedImageProps) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    if (!src) {
      setLoading(false);
      setErrorMsg('No image URL');
      return;
    }

    // Data/blob URLs can be rendered directly
    if (src.startsWith('data:') || src.startsWith('blob:')) {
      setBlobUrl(src);
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMsg(null);

    // Strip any ?token= query param when fetching with Bearer header
    let fetchUrl = src;
    try {
      const base = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
      const parsed = new URL(src, base);
      parsed.searchParams.delete('token');
      fetchUrl = parsed.pathname + (parsed.search ? parsed.search : '');
    } catch {
      fetchUrl = src;
    }

    const token = typeof window !== 'undefined' ? window.localStorage.getItem('access_token') : null;
    const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};

    fetch(fetchUrl, { headers })
      .then(async (res) => {
        if (!res.ok) {
          let detail = '';
          try {
            const json = await res.json();
            detail = json?.detail || '';
          } catch {
            // ignore non-json
          }
          throw new Error(detail ? `HTTP ${res.status}: ${detail}` : `HTTP ${res.status}`);
        }
        const contentType = res.headers.get('content-type') || '';
        if (!contentType.startsWith('image/') && contentType !== 'application/octet-stream') {
          throw new Error(`Unexpected type: ${contentType || 'unknown'}`);
        }
        return res.blob();
      })
      .then((blob) => {
        if (!active) return;
        createdUrl = URL.createObjectURL(blob);
        setBlobUrl(createdUrl);
        setLoading(false);
        if (onLoaded) onLoaded(createdUrl);
      })
      .catch((err) => {
        if (!active) return;
        setErrorMsg(err instanceof Error ? err.message : 'Failed to load image');
        setLoading(false);
      });

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [src]);

  if (loading) {
    return (
      <div className="flex h-24 w-40 items-center justify-center rounded bg-slate-200/60 text-[11px] text-slate-500 animate-pulse dark:bg-slate-700/60 dark:text-slate-300">
        Loading image…
      </div>
    );
  }

  if (errorMsg || !blobUrl) {
    return (
      <div className="flex flex-col gap-0.5 rounded bg-black/10 px-2.5 py-2 text-[11px] text-current/90">
        <span className="font-medium">Image preview unavailable</span>
        {errorMsg && <span className="opacity-80">{errorMsg}</span>}
      </div>
    );
  }

  return <img src={blobUrl} alt={alt} className={className} />;
}
