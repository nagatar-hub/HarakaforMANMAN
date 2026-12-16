import { planPickupSummaries } from '../lib/pickup-summary.js';
import type { PickupPlan } from '../lib/store-market-pickup.js';

const layouts = ['store_20','box_30'].flatMap((slug,i) => ['Pokemon','ONE PIECE'].map(franchise => ({
  slug, total_slots:i ? 30 : 16, kind:'store', store:'manman-akihabara', franchise, is_active:true, layout_config:{},
} as PickupPlan['layout'])));
function plan(start:number, count:number, grade='PSA10', franchise='Pokemon', boxPriceLowEnabled=false) {
  return {franchise,grade,boxPriceLowEnabled,items:Array.from({length:count},(_,i)=>({card:{id:String(start+i),price_high:i+1}}))} as PickupPlan;
}

test.each([0,1,19,20,21,40,41,103])('%i件を通常の掲載順に20点ずつまとめる', n=>{
  const plans = Array.from({length:Math.ceil(n/4)},(_,i)=>plan(i*4,Math.min(4,n-i*4)));
  const summary=planPickupSummaries(plans,layouts);
  expect(summary).toHaveLength(Math.ceil(n/20));
  expect(summary.flatMap(p=>p.items)).toEqual(plans.flatMap(p=>p.items));
  for(const [i,page] of summary.entries()){
    expect(page.items).toHaveLength(Math.min(20,n-i*20));
    expect(page.layout.total_slots).toBe(20);
    expect(page.layout.grid_cols*page.layout.layout_config.rows.length).toBe(20);
  }
});
test('タイトル・BOX・価格欄の違いは混ぜず、重複商品は公開しない',()=>{
  const plans=[plan(0,4),plan(4,3,'BOX'),plan(7,2,'BOX','Pokemon',true),plan(9,1,'PSA10','ONE PIECE'),plan(10,1)];
  expect(planPickupSummaries(plans,layouts).map(p=>p.items.length)).toEqual([5,3,2,1]);
  expect(()=>planPickupSummaries([plan(0,1),plan(0,1)],layouts)).toThrow('重複');
});
