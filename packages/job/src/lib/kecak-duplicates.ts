import type { SupabaseClient } from '@supabase/supabase-js';

type Candidate = {id:number;code:string;aliases:string[];name:string;sources:string[]};
type Card = {source_shinsoku_id?:string|null;list_no:string|null;card_name:string;grade:string|null};
type Origin = {source:string;id:string;name:string};
const norm=(x:string|null)=>(x??'').normalize('NFKC').replace(/\s/g,'').toUpperCase();

// Tokyo can carry both a KECAK and a separate Shinsoku ID for one printing.
// Suppress only a known alternative when the actual price-bearing KECAK row exists.
export function duplicateSources(removed:Candidate[], cards:Card[], origins:Map<string,Origin[]>, names:Map<string,string>) {
  const duplicates=new Set<string>();
  for(const p of removed) {
    const aliases=[p.name,...p.aliases].map(norm);
    const matching=cards.filter(c=>c.grade==='PSA10' && c.source_shinsoku_id && norm(c.list_no)===norm(p.code));
    const winners=matching.filter(c=>origins.get(c.source_shinsoku_id!)?.some(o=>o.source==='kecak'
      && (p.sources.includes('kecak:'+o.id) || aliases.includes(norm(o.name)) || aliases.includes(norm(names.get(o.id)??'')))));
    if(winners.length!==1)continue;
    for(const row of matching) {
      const id=row.source_shinsoku_id!;
      if(row!==winners[0] && p.sources.includes(id) && origins.has(id) && !origins.get(id)!.some(o=>o.source==='kecak'))duplicates.add(id);
    }
  }
  return duplicates;
}

export async function loadKecakDuplicates(db:SupabaseClient,date:string,runId:string,snapshotId:string,cards:Card[]) {
  const {data}=await db.from('haraka_ask_publications').select('products,kecak_edition')
    .eq('store','manman-akihabara').eq('business_date',date).maybeSingle().throwOnError();
  const edition=data?.kecak_edition;
  if(!edition || edition.runId!==runId)return new Set<string>();
  const kept=new Set(edition.products.map((p:Candidate)=>p.id));
  const removed:Candidate[]=data.products.filter((p:Candidate)=>!kept.has(p.id));
  if(!removed.length)return new Set<string>();
  const codes=removed.map(p=>p.code);
  const {data:products}=await db.from('tokyo_buyback_product').select('id,origins').eq('snapshot_id',snapshotId)
    .eq('product_type','psa').in('model_number',codes).throwOnError();
  const {data:orders}=await db.from('order_list_item').select('excel_product_id,list_no,db_card(card_name,list_no)')
    .eq('import_id',edition.importId).eq('match_status','matched').eq('franchise','Pokemon').eq('grade','PSA10').in('list_no',codes).throwOnError();
  const names=new Map<string,string>();
  for(const o of orders??[]) {
    const master=o.db_card as unknown as {card_name:string;list_no:string}|null;
    if(master && norm(master.list_no)===norm(o.list_no))names.set(o.excel_product_id,master.card_name);
  }
  return duplicateSources(removed,cards,new Map((products??[]).map(p=>[p.id,p.origins])),names);
}
