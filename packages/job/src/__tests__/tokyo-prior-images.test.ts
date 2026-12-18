import { createClient } from '@supabase/supabase-js';
import { fillPriorTokyoImages } from '../lib/tokyo-prior-images';
import { matchesAsk } from '../lib/high-ask';

const face = 'https://fexadnveyuqduiujewrc.supabase.co/storage/v1/object/public/cards/a.jpg';
const source = 'https://storage.googleapis.com/shinsoku-tcg-public/items/IAP42/v1/face.jpg';
const current = { card_name:'ミュウV SA', grade:'PSA10', source_shinsoku_id:'IAP42',
  franchise:'Pokemon', list_no:'106/100', image_url:null, alt_image_url:null };
async function replay(changes = {}, previous = {}, other = false, published = true) {
  const first = { ...current, ...changes };
  const cards = other ? [first, { ...current, card_name:'ミュウV', image_url:face }] : [first];
  const snapshot = { snapshot:{ store:'manman-akihabara', id:'now' }, products:[{
    id:'IAP42', name:first.card_name, model_number:first.list_no, franchise:'Pokemon', image_url:source,
    product_type:'psa', origins:[{source:'shinsoku',id:'IAP42'}] }] };
  const rows:Record<string,object[]> = {
    run:[{id:'yesterday',tokyo_snapshot_id:'old'}],
    generated_page:[{card_ids: published ? ['published'] : []}],
    prepared_card:[{...current,id:'published',card_name:'ミュウV(SA)',image_url:face}],
    tokyo_buyback_product:[{id:'IAP42',name:'ミュウV(SA)',model_number:'106/100',image_url:source,...previous}],
  };
  const db = createClient('https://local.invalid','stub',{global:{fetch:async input =>
    Response.json(rows[new URL(String(input)).pathname.split('/').at(-1)!])}});
  await fillPriorTokyoImages(db, snapshot as unknown as Parameters<typeof fillPriorTokyoImages>[1],
    cards as unknown as Parameters<typeof fillPriorTokyoImages>[2]);
  return first.image_url;
}
it('accepts punctuation changes only for a verified published item',async()=>{
  expect(await replay()).toBe(face);
  expect(await replay({}, {}, false, false)).toBeNull();
  expect(await replay({card_name:'ミュウV ミラー'})).toBeNull();
  expect(await replay({list_no:'107/100'})).toBeNull();
  expect(await replay({}, {image_url:source+'2'})).toBeNull();
  expect(await replay({}, {id:'IAP43'})).toBeNull();
  expect(await replay({image_url:'existing'})).toBe('existing');
  expect(await replay({}, {}, true)).toBeNull();
});
it('keeps renamed ASK sources off ordinary pages',()=>{
  expect(matchesAsk([{id:1,name:'ミュウV(SA)',code:'106/100',sources:['IAP42'],aliases:[]}],current)).toBe(true);
});
