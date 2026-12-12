import { createClient } from '@supabase/supabase-js';
import {
  COMPILATION_LEASE_MS, evaluateTokyoDelivery, TOKYO_PICKUP_FAILED_MESSAGE, tokyoBusinessDate,
  type Database, type TokyoDeliveryInput,
} from '@haraka/shared';
import { verifyTokyoDelivery } from '../lib/tokyo-delivery.js';

const runId = '19fd58d6-b8ca-4112-8b9f-ef8263585df4';
const editionId = 'e188826d-74a2-4d9e-847e-aa258d248bdd';
const requestId = '7e3a7a09-1ec6-4b1f-807c-ef862f663cb1';
const now = Date.now();
const at = new Date(now).toISOString();
const pages = ['store','postal'].map(kind => ({id:kind, run_id:runId, kind, status:'generated', image_key:'normal/'+kind+'.png'}));
function fixture() {
  return {now, pages, run:{id:runId, status:'completed', order_list_import_id:'order', generate_done_at:at},
    edition:{id:editionId, run_id:runId, manifest:{runId, editionId, orderListImportId:'order',
      storePageVersions:{store:'normal/store.png'}, delivery:{storePages:1,postalPages:1,sheetsFailed:false},
      pages:[{ids:['a','b','c'], file:'one.png',videoFile:'one.mp4'},{ids:['d'],file:'two.png'}]},
    reference_prices:{a:{price:200},b:{price:400},c:{price:100},d:{price:300}},
    compilation_status:'ready', compilation_started_at:at,
    tiktok:{videoFile:'video.mp4',coverFile:'cover.png',videoCredit:'credit',highestCardId:'b',highestPrice:400,
      cardIds:['c','a','d','b'],videoStorage:{partSize:4,bytes:6}}},
  } satisfies TokyoDeliveryInput;
}

test('only the current edition can complete the technical run, including the single-card page in the compilation', () => {
  const data = fixture();
  expect(evaluateTokyoDelivery(data)).toEqual({status:'ready',reason:'complete'});
  expect(evaluateTokyoDelivery({...data,edition:null}).status).toBe('pending');
  expect(evaluateTokyoDelivery({...data,edition:null,now:now+3600000}).status).toBe('failed');
  const failedRun = {...data.run,progress_message:TOKYO_PICKUP_FAILED_MESSAGE};
  expect(evaluateTokyoDelivery({...data,run:failedRun,edition:null}).status).toBe('failed');
  expect(evaluateTokyoDelivery({...data,run:failedRun}).status).toBe('ready');
  data.edition.manifest.orderListImportId = 'previous';
  expect(evaluateTokyoDelivery(data).reason).toBe('edition');
});

test.each(['queued','running'])('old files cannot pass during a new %s request; expired leases fail',status => {
  const data=fixture();
  data.edition.compilation_status=status;
  expect(evaluateTokyoDelivery(data).status).toBe('pending');
  expect(evaluateTokyoDelivery({...data,now:now+COMPILATION_LEASE_MS}).reason).toBe('compilation_timeout');
});

test.each([
  ['missing card', ['c','a','b']], ['duplicate', ['c','a','a','b']],
  ['wrong card',['c','a','x','b']], ['unsorted',['a','c','d','b']],
] as const)('rejects %s in an otherwise ready compilation', (_label,ids) => {
  const data = fixture();
  data.edition.tiktok.cardIds = [...ids];
  expect(evaluateTokyoDelivery(data).reason).toBe('compilation_items');
});

test('a failed postal snapshot stays incomplete, while a confirmed empty catalogue or refresh can succeed', () => {
  const data=fixture();
  const manifest=data.edition.manifest;
  const withoutPostal = {...data,pages:pages.slice(0,1)};
  const partial = {...withoutPostal, edition:{...data.edition,manifest:{...manifest,delivery:{...manifest.delivery,postalPages:null}}}};
  expect(evaluateTokyoDelivery(partial).reason).toBe('postal');
  expect(evaluateTokyoDelivery({...partial,pages}).status).toBe('ready');
  expect(evaluateTokyoDelivery({...data, edition:{...data.edition,manifest:{...manifest,
    delivery:{...manifest.delivery,postalPages:null,postalPartial:true}}}}).reason).toBe('postal');
  expect(evaluateTokyoDelivery({...partial,postalRefresh:{status:'running',page_count:null}}).status).toBe('pending');
  expect(evaluateTokyoDelivery({...partial,pages,postalRefresh:{status:'succeeded',page_count:1}}).status).toBe('ready');
  manifest.delivery.postalPages=0;
  expect(evaluateTokyoDelivery(withoutPostal).status).toBe('ready');
  const zero = {...withoutPostal,edition:{...data.edition,manifest:{...manifest,pages:[]},compilation_status:null,tiktok:null}};
  expect(evaluateTokyoDelivery(zero).status).toBe('ready');
});

test('manual edition without initial delivery hints still checks current print and required video', () => {
  const data=fixture();
  const { delivery: _unused,...manual }=data.edition.manifest;
  const edited={...data,edition:{...data.edition,manifest:manual}};
  expect(evaluateTokyoDelivery(edited).status).toBe('ready');
  delete manual.pages[0].videoFile;
  expect(evaluateTokyoDelivery(edited).reason).toBe('pickup_video');
  manual.storePageVersions.store='previous';
  expect(evaluateTokyoDelivery(edited).reason).toBe('store_version');
});

afterEach(() => jest.restoreAllMocks());

test.each(['ready','missing-part','missing-page','new-run','new-request','manual-edit','pickup-failed','unavailable'] as const)(
  'job reads actual delivery objects and ignores superseded requests: %s', async scenario => {
    const data=fixture();
    const info=jest.spyOn(console,'log').mockImplementation(()=>{});
    const error=jest.spyOn(console,'error').mockImplementation(()=>{});
    let writes=0;
    let reads=0;
    const fetcher: typeof fetch = async (url,init) => {
      const req=new Request(url,init);
      const {pathname,searchParams}=new URL(req.url);
      if (pathname.endsWith('/order_list_import')) {
        expect(searchParams.get('business_date')).toBe('eq.'+tokyoBusinessDate());
        expect(searchParams.get('store')).toBe('eq.manman-akihabara');
        return Response.json([{id:'order'}]);
      }
      if (pathname.endsWith('/run')) {
        if (req.method==='PATCH') {
          writes++;
          expect(await req.json()).toEqual({progress_message:TOKYO_PICKUP_FAILED_MESSAGE});
          expect(searchParams.get('id')).toBe('eq.'+runId);
          expect(searchParams.get('order_list_import_id')).toBe('eq.order');
          expect(searchParams.get('generate_done_at')).toBe('eq.'+at);
          expect(searchParams.get('status')).toBe('eq.completed');
          return new Response(null,{status:204});
        }
        return Response.json([{...data.run,id:scenario==='new-run'?'new':runId,started_at:at}]);
      }
      if (pathname.endsWith('/tokyo_store_pickup_edition')) return Response.json(
        scenario==='pickup-failed'?[]:[{...data.edition,compilation_id:scenario==='new-request'?'new':requestId}]);
      if (pathname.endsWith('/tokyo_peleka_postal_refresh')) return Response.json([]);
      if (pathname.endsWith('/generated_page')) {
        reads++;
        return Response.json(scenario==='manual-edit' && reads>1?[{...pages[0],image_key:'changed'},pages[1]]:pages,
          {headers:{'Content-Range':'0-1/2'}});
      }
      expect(pathname).toContain('/storage/v1/object/list/haraka-images');
      if (scenario==='unavailable') return Response.json({message:'do not log raw responses'},{status:400});
      const {prefix}=await req.json() as {prefix:string};
      const files = prefix==='normal'?['store.png','postal.png']:
        prefix.endsWith('.parts')?['0','1']:['0.png','0.mp4','1.png','cover.png'];
      return Response.json(files.filter(name=>!(scenario==='missing-part' && name==='1' || scenario==='missing-page' && name==='0.mp4'))
        .map(name=>({name,metadata:{size:name==='1'?2:4}})));
    };
    const db = createClient<Database>('https://example.test','test',{global:{fetch:fetcher}});
    const result = await verifyTokyoDelivery(db,runId,scenario==='pickup-failed'?undefined:editionId,requestId);
    expect(writes).toBe(Number(scenario==='pickup-failed'));
    if (scenario==='ready') {
      expect(result?.status).toBe('ready');
      expect(info).toHaveBeenCalledWith('[tokyo-delivery] '+runId+' ready complete');
      expect(error).not.toHaveBeenCalled();
    } else if (scenario==='new-run' || scenario==='new-request' || scenario==='manual-edit') {
      expect(result).toBeUndefined();
      expect(error).not.toHaveBeenCalled();
      expect(info).not.toHaveBeenCalled();
    } else {
      const reason=scenario==='pickup-failed'?'pickup':scenario==='unavailable'?'verification':'storage';
      expect(error).toHaveBeenCalledWith('[tokyo-delivery] '+runId+' failed '+reason);
      expect(info).not.toHaveBeenCalled();
    }
  });
