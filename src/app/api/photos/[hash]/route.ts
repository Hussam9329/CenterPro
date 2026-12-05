import { NextResponse } from 'next/server';
import { createInitialData } from '@/lib/mock-data';
import type { DemoData } from '@/lib/types';
import { requireIdentity, withReadState } from '@/server/auth';
import { loadCollections } from '@/server/db/repository';
import { ApiError, apiRoute } from '@/server/http';
import { projectData } from '@/server/projection';
import { photoHashes, readPhoto } from '@/server/photos';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(request: Request, context: { params: Promise<{ hash: string }> }) {
  return apiRoute(async () => {
    const { hash } = await context.params;
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new ApiError(404, 'الصورة غير موجودة.');
    await withReadState(request, ['departments'], async state => {
      const identity = requireIdentity(state);
      // A guessed content hash is not access. Apply exactly the same record
      // projection as /api/state before allowing this binary resource. Photo
      // slots live on employees (visible by employees, departments and the
      // account's permissions) and on archived months, so only those are read:
      // a page of avatars no longer reads the whole document once per photo.
      const base: DemoData = { ...createInitialData(), ...state.data };
      if (photoHashes(projectData(base, identity.actor)).has(hash)) return;
      // Former employees' photos appear only inside archived months.
      const { months } = await loadCollections(state.tx, ['months']);
      if (!photoHashes(projectData({ ...base, months }, identity.actor)).has(hash)) throw new ApiError(404, 'الصورة غير موجودة.');
    });
    const photo = await readPhoto(hash);
    if (!photo) throw new ApiError(404, 'الصورة غير موجودة.');
    return new NextResponse(new Uint8Array(photo.bytes), { headers: {
      'Content-Type': photo.contentType,
      'Content-Length': String(photo.bytes.byteLength),
      'Cache-Control': 'private, no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      Vary: 'Cookie',
    } });
  });
}
