import { planCustomBuybackPages, type LayoutTemplateRow, type PreparedCardRow } from '@haraka/shared';
import { planTokyoGalleryPages } from '../jobs/generate';
import { planTokyoPelekaPostalPages } from '../lib/tokyo-peleka-postal-render';
import { planStorePickup } from '../lib/store-market-pickup';

const layouts = [30, 9, 1, 6, 4].map(n => ({id:String(n), slug:'box_'+n, total_slots:n,
  priority:1,is_active:true,kind:'store',store:'manman-akihabara',franchise:'Pokemon'} as LayoutTemplateRow));

test.each([[1,[1]], [2,[1,1]], [3,[4]], [4,[4]], [5,[6]], [6,[6]], [7,[9]], [9,[9]],
  [10,[30]], [30,[30]], [31,[30,1]], [32,[30,1,1]], [33,[30,4]], [62,[30,30,1,1]]] as [number,number[]][])(
  '%i BOX products retain order and exact membership across every Tokyo sheet', (n, slots) => {
    const cards = Array.from({length:n}, (_,i)=>({id:'card-'+i,card_name:'商品'+i,price_high:n-i,grade:'BOX',
      franchise:'Pokemon',tag:'BOX'} as PreparedCardRow));
    const ids = cards.map(c=>c.id);
    const offers = cards.map(card=>({card,category:'BOX',franchise:'Pokemon' as const,price:card.price_high!,reference:1,boxPriceLowEnabled:false}));
    const normal = planTokyoGalleryPages([...cards].reverse(),layouts);
    const postal = planTokyoPelekaPostalPages([...cards].reverse(),layouts.map(l=>({...l,kind:'postal'})),[]);
    const pickup = planStorePickup(offers.reverse(), layouts);
    for (const pages of [normal,postal]) {
      expect(pages.map(p=>Number(p.layoutTemplateId))).toEqual(slots);
      expect(pages.flatMap(p=>p.cardIds)).toEqual(ids);
    }
    expect(pickup.map(p=>p.layout.total_slots)).toEqual(slots);
    expect(pickup.flatMap(p=>p.items.map(o=>o.card.id))).toEqual(ids);
    const custom = planCustomBuybackPages([...ids].reverse(),layouts,'box','manman-akihabara')!;
    expect(custom.map(p=>p.layout.total_slots)).toEqual(slots);
    expect(custom.flatMap(p=>p.itemIds)).toEqual([...ids].reverse());
  });

test('other stores keep their current custom two-product packing',()=>{
  expect(planCustomBuybackPages(['a','b'],layouts,'box','oripark')?.map(p=>p.layout.total_slots)).toEqual([4]);
});
