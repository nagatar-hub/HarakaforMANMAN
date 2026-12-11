import { createClient } from '@supabase/supabase-js';
import { COMPILATION_PART_BYTES, type Database } from '@haraka/shared';
import { encodePickupInputs, runPickupCompilation } from '../jobs/render-pickup-compilation.js';
import * as videos from '../lib/store-pickup-video.js';

jest.mock('../lib/store.js', () => ({ STORE_NAME: 'manman-akihabara' }));
afterEach(() => jest.restoreAllMocks());

test.each(['published', 'large', 'part-failed', 'missing-image', 'cover-only', 'already-running'] as const)(
  'まとめ動画の受付・掲載全件の照合・2成果物の公開 %s', async scenario => {
    const request = 'request';
    const printed = [
      {id:'b',image:Buffer.from('BOX'),price:5000,reference:4000},
      {id:'c',image:Buffer.from('another franchise'),price:3000,reference:2000,cardBack:Buffer.from('custom back')},
    ];
    const at = '2026-12-11T03:00:00Z';
    const split = scenario === 'large' || scenario === 'part-failed';
    const video = split ? Buffer.concat([Buffer.alloc(COMPILATION_PART_BYTES,42),Buffer.from('tail')]) : Buffer.from('MP4');
    const savedParts: Buffer[] = [];
    const render = jest.spyOn(videos,'renderPickupCompilation').mockResolvedValue({
      cardIds:['c','b'],highestCardId:'b',highestPrice:5000,cover:Buffer.from('cover'),video,
    });
    const writes: Record<string, unknown>[] = [];
    const uploads: string[] = [];
    const fetcher: typeof fetch = async (resource,init) => {
      const req = new Request(resource,init),url = new URL(req.url);
      if (url.pathname.endsWith('/tokyo_store_pickup_edition')) {
        expect(req.method).toBe('PATCH');
        expect(url.searchParams.get('compilation_id')).toBe('eq.'+request);
        const patch = await req.json() as Record<string,unknown>;
        writes.push(patch);
        if (patch.compilation_status === 'running') {
          expect(url.searchParams.get('compilation_status')).toBe('eq.queued');
          return Response.json(scenario === 'already-running' ? [] : [{run_id:'run', checked_at:at,
            manifest:{sourceDate:'2026-12-10',compilationInputs:true,pages:[{ids:['b']},{ids:['c']}]},
            reference_prices:Object.fromEntries(printed.map(({id,price,reference})=>[id,{price,reference}]))}]);
        }
        expect(url.searchParams.get('compilation_status')).toBe('eq.running');
        return patch.compilation_status === 'ready' ? Response.json({id:'edition'}) : new Response(null,{status:204});
      }
      if (req.method === 'GET') {
        expect(url.pathname).toContain('/tokyo-pickup-compilation-inputs/edition/');
        const index = url.pathname.endsWith('/0.json') ? 0 : 1;
        const bytes = encodePickupInputs(scenario === 'missing-image' && index ? [] : [printed[index]]);
        return new Response(new Uint8Array(bytes));
      }
      expect(url.pathname).toContain('/haraka-images/stores/manman-akihabara/store-pickups/edition/tiktok-');
      uploads.push(url.pathname);
      if (url.pathname.includes('.parts/')) {
        savedParts.push(Buffer.from(await req.arrayBuffer()));
        if (scenario === 'part-failed' && url.pathname.endsWith('/1')) return Response.json({message:'upload failed'},{status:400});
      }
      if (scenario === 'cover-only' && url.pathname.endsWith('.mp4')) return Response.json({message:'upload failed'},{status:400});
      return Response.json({Key:url.pathname});
    };
    const db = createClient<Database>('https://example.test','test',{global:{fetch:fetcher}});
    const work=runPickupCompilation(db,'edition',request);
    if (scenario==='missing-image' || scenario==='cover-only' || scenario==='part-failed') {
      await expect(work).rejects.toBeDefined();
      expect(writes.at(-1)).toEqual({compilation_status:'failed'});
      expect(writes.some(patch=>'tiktok' in patch)).toBe(false);
    } else await work;
    if (scenario==='published') {
      expect(render).toHaveBeenCalledWith(printed,at,'2026-12-10');
      expect(uploads).toHaveLength(2);
      expect(writes.at(-1)).toMatchObject({compilation_status:'ready',tiktok:{cardIds:['c','b'],highestCardId:'b'}});
    } else if (split) {
      expect(Buffer.concat(savedParts)).toEqual(video);
      expect(savedParts.map(p=>p.length)).toEqual([COMPILATION_PART_BYTES,4]);
      if (scenario === 'large') expect(writes.at(-1)).toMatchObject({compilation_status:'ready',
        tiktok:{videoStorage:{bytes:video.length,partSize:COMPILATION_PART_BYTES}}});
    } else if (scenario !== 'cover-only') {
      expect(render).not.toHaveBeenCalled();
      expect(uploads).toEqual([]);
    }
  });
