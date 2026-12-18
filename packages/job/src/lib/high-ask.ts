import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchMetadataAccessToken, runCloudRunJob } from './cloud-run.js';

type AskProduct = { id:number; name:string; code:string; sources:string[]; aliases:string[] };
type Input = { franchise:string; grade?:string|null; productType?:string; sourceId?:string; source_shinsoku_id?:string|null;
  card_name?:string; name?:string; list_no?:string|null; modelNumber?:string|null; excel_product_id?:string|null };
const norm=(v:string|null|undefined)=>(v??'').normalize('NFKC').trim().toUpperCase();
export function matchesAsk(products:AskProduct[],c:Input) {
  if(c.franchise!=='Pokemon'||(c.productType??c.grade)!=='PSA10')return false;
  const code=norm(c.list_no??c.modelNumber), name=norm(c.card_name??c.name);
  const source=c.sourceId??(c.excel_product_id?'kecak:'+c.excel_product_id:'');
  return products.some(p=>(source && p.sources.includes(source)) ||
    (!!c.source_shinsoku_id && p.sources.includes(c.source_shinsoku_id)) ||
    (code && code===norm(p.code) && p.aliases.some(n=>norm(n)===name)));
}

type AskEdition = {runId:string; importId:string; products:AskProduct[];
  pages:{kind:string;card_ids:string[];status:string;image_url:string}[]};
export function validateAsk(edition:AskEdition) {
  const ids = edition.products.map(p=>'ask:'+p.id);
  if(new Set(ids).size!==ids.length || edition.pages.some(p=>!['store','postal'].includes(p.kind)||p.status!=='generated'||!p.image_url))
    throw Error('ASK表の構成不一致');
  for (const kind of ['store','postal']) {
    const pages=edition.pages.filter(p=>p.kind===kind);
    if(pages.length*2!==edition.pages.length || pages.some(p=>!p.card_ids.length)
      || JSON.stringify(pages.flatMap(p=>p.card_ids))!==JSON.stringify(ids)) throw Error('ASK掲載内容不一致');
  }
}

// Both channels must reference the same immutable run snapshot. Never remove
// a priced listing when the corresponding ASK images or intake are unavailable.
export async function attachAsk(db:SupabaseClient, store:string, runId:string,date:string,
    credentials:()=>Promise<[string,string]>, launch=true):Promise<AskProduct[]> {
  if(date!==new Date(Date.now()+9*3600000).toISOString().slice(0,10))return [];
  const previous=await db.from('haraka_ask_runs').select('products').eq('run_id',runId).maybeSingle();
  if(previous.error)throw Error(previous.error.message);
  if(previous.data)return previous.data.products;
  const run=await db.from('run').select('order_list_import_id').eq('id',runId).eq('store',store).single();
  const importId=run.data?.order_list_import_id;
  if(run.error||!importId)throw Error('ASK照合用のKECAK取込がありません');
  async function read() {
    const {data,error}=await db.from('haraka_ask_publications').select('kecak_edition')
      .eq('store',store).eq('business_date',date).maybeSingle();
    if(error||!data)throw Error(error?.message??'当日のASK表が未準備です');
    const result:AskEdition|undefined=data.kecak_edition;
    return result?.runId===runId && result.importId===importId ? result : undefined;
  }
  let data=await read();
  if(!data && launch) {
    await runCloudRunJob({projectId:process.env.GCP_PROJECT_ID || 'spectre-tomstocks-20260227',
      region:'asia-northeast1',jobName:'haraka-ask-refresh',taskCount:1,tokenFetcher:fetchMetadataAccessToken,
      containerOverrides:[{env:[{name:'ASK_RUN_ID',value:runId}]}]});
  }
  for(let i=0;!data && i<60;i++){
    await new Promise(resolve=>setTimeout(resolve,2000));
    data=await read();
  }
  if(!data)throw Error('KECAK照合済みのASK表が未準備です');
  validateAsk(data);
  const {products}=data;
  const [endpoint,token]=await credentials();
  if(!endpoint||!token)throw Error('Peleka連携設定なし');
  const res=await fetch(endpoint.replace(/\/$/,'')+'/ask',{method:'POST',redirect:'error',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({store,date,products}),signal:AbortSignal.timeout(18000)});
  if(!res.ok||(await res.json() as {count:number}).count!==products.length)throw Error('ASK受付同期失敗 '+res.status);
  const save=await db.from('haraka_ask_runs').upsert({store,business_date:date,run_id:runId,products,pages:data.pages},
    {onConflict:'run_id',ignoreDuplicates:true});
  if(save.error)throw Error(save.error.message);
  console.log('[ASK]',store,runId,date,products.length,data.pages.length);
  return products;
}
