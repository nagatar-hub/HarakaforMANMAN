import type { SupabaseClient } from '@supabase/supabase-js';

type AskProduct = { id:number; name:string; code:string; sources:string[]; aliases:string[] };
type Input = { franchise:string; grade?:string|null; productType?:string; sourceId?:string;
  card_name?:string; name?:string; list_no?:string|null; modelNumber?:string|null; excel_product_id?:string|null };
const norm=(v:string|null|undefined)=>(v??'').normalize('NFKC').trim().toUpperCase();
export function matchesAsk(products:AskProduct[],c:Input) {
  if(c.franchise!=='Pokemon'||(c.productType??c.grade)!=='PSA10')return false;
  const code=norm(c.list_no??c.modelNumber), name=norm(c.card_name??c.name);
  const source=c.sourceId??(c.excel_product_id?'kecak:'+c.excel_product_id:'');
  return products.some(p=>(source && p.sources.includes(source)) ||
    (code && code===norm(p.code) && p.aliases.some(n=>norm(n)===name)));
}

// Both channels must reference the same immutable run snapshot. Never remove
// a priced listing when the corresponding ASK images or intake are unavailable.
export async function attachAsk(db:SupabaseClient, store:string, runId:string,date:string,
    credentials:()=>Promise<[string,string]>):Promise<AskProduct[]> {
  if(date!==new Date(Date.now()+9*3600000).toISOString().slice(0,10))return [];
  const previous=await db.from('haraka_ask_runs').select('products').eq('run_id',runId).maybeSingle();
  if(previous.error)throw Error(previous.error.message);
  if(previous.data)return previous.data.products;
  const {data,error}=await db.from('haraka_ask_publications').select('products,pages')
    .eq('store',store).eq('business_date',date).maybeSingle();
  if(error||!data?.products?.length||!data.pages?.length)throw Error(error?.message??'当日のASK表が未準備です');
  const products:AskProduct[]=data.products;
  for(const kind of ['store','postal']){
    const pages=data.pages.filter((p:{kind:string})=>p.kind===kind);
    if(!pages.length||pages.length*2!==data.pages.length)throw Error('ASK表の枚数不一致');
  }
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
